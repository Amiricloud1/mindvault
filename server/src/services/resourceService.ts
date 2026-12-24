import { eq, and, desc, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { resources, publishers, verifications } from "../db/schema.js";
import { uploadFile, deleteFile } from "../storage/supabaseStorage.js";
import { hashFileResource, hashLinkResource } from "../utils/crypto.js";
import { createTtlCache } from "../lib/ttlCache.js";
import { config } from "../config.js";

// Short-lived cache for catalog/preview reads (issue #115). These endpoints are
// hit far more often than resources change, so a small TTL cuts repeated DB
// work while keeping newly published/delisted items fresh within seconds.
const CATALOG_KEY = "catalog";
const metaKey = (id: string) => `meta:${id}`;
const readCache = createTtlCache<unknown>({
  defaultTtlMs: config.CATALOG_CACHE_TTL_MS,
  cacheName: "catalog_read",
});

// Per-filter-combination catalog response cache (#316). Keyed by a normalized
// filter/sort/pagination key so identical queries skip the filter/sort/paginate
// recompute entirely. Bounded (FIFO) so high-cardinality inputs (price/search)
// can't grow keys unbounded.
const pageCache = createTtlCache<unknown>({
  defaultTtlMs: config.CATALOG_CACHE_TTL_MS,
  maxSize: config.CATALOG_CACHE_MAX_KEYS,
  cacheName: "catalog_page",
});

// Drop cached reads affected by a write. The catalog (the listed set) and every
// per-filter response are invalidated, since any write can change any filtered
// view; the specific resource's preview is dropped too when known.
function invalidateReads(resourceId?: string): void {
  readCache.delete(CATALOG_KEY);
  pageCache.clear();
  if (resourceId) readCache.delete(metaKey(resourceId));
}

/** Test helper — clear the read caches between cases. */
export function __resetCatalogCache(): void {
  readCache.clear();
  pageCache.clear();
}

export async function createFileResource(data: {
  publisherId: string;
  title: string;
  description?: string;
  price: string;
  walletAddress: string;
  fileBuffer: Buffer;
  filename: string;
  mimeType: string;
}) {
  const contentHash = hashFileResource(data.fileBuffer, data.title);

  const [resource] = await db
    .insert(resources)
    .values({
      publisherId: data.publisherId,
      title: data.title,
      description: data.description,
      price: data.price,
      walletAddress: data.walletAddress,
      resourceType: "file",
      mimeType: data.mimeType,
      contentHash,
    })
    .returning();

  const storagePath = await uploadFile(resource.id, data.fileBuffer, data.filename, data.mimeType);

  let thumbnailPath: string | undefined;
  if (data.mimeType.startsWith("image/")) {
    try {
      const sharp = (await import("sharp")).default;
      const thumbBuffer = await sharp(data.fileBuffer)
        .resize(400, 400, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      thumbnailPath = await uploadFile(
        resource.id,
        thumbBuffer,
        `thumb_${data.filename.replace(/\.[^.]+$/, "")}.jpg`,
        "image/jpeg",
      );
    } catch {
      // Thumbnail generation is non-blocking; the original upload already succeeded.
    }
  }

  const [updated] = await db
    .update(resources)
    .set({ storagePath, ...(thumbnailPath !== undefined && { thumbnailPath }) })
    .where(eq(resources.id, resource.id))
    .returning();

  invalidateReads(updated.id);
  return updated;
}

export async function createLinkResource(data: {
  publisherId: string;
  title: string;
  description?: string;
  price: string;
  walletAddress: string;
  externalUrl: string;
}) {
  const [resource] = await db
    .insert(resources)
    .values({
      publisherId: data.publisherId,
      title: data.title,
      description: data.description,
      price: data.price,
      walletAddress: data.walletAddress,
      resourceType: "link",
      externalUrl: data.externalUrl,
      contentHash: hashLinkResource(data.externalUrl, data.title),
    })
    .returning();

  invalidateReads(resource.id);
  return resource;
}

export async function getResourceById(id: string) {
  return db
    .select()
    .from(resources)
    .where(eq(resources.id, id))
    .then((rows) => rows[0] ?? null);
}

export async function saveResourceTags(id: string, tags: string[]): Promise<boolean> {
  const [resource] = await db
    .update(resources)
    .set({ tags })
    .where(eq(resources.id, id))
    .returning({ id: resources.id });

  if (!resource) return false;
  invalidateReads(id);
  return true;
}

export type CatalogSort = "newest" | "price_asc" | "price_desc" | "title";

export type CatalogListFilters = {
  verificationStatus?: "verified" | "pending" | "rejected";
  minPrice?: string;
  maxPrice?: string;
  search?: string;
  tag?: string;
  resourceType?: "file" | "link";
  owner?: string;
  sort?: CatalogSort;
  limit?: number;
  offset?: number;
  cursor?: string;
};

export type CatalogCursorPayload = {
  createdAt: Date;
  id: string;
};

export class InvalidCursorError extends Error {
  constructor(message = "Invalid pagination cursor") {
    super(message);
    this.name = "InvalidCursorError";
  }
}

export type CatalogPage<T> = {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  nextOffset: number | null;
  nextCursor: string | null;
  hasMore: boolean;
};

/** Encodes a deterministic keyset cursor `(createdAt, id)` as opaque base64url. */
export function encodeCatalogCursor(createdAt: Date | string, id: string): string {
  const iso = createdAt instanceof Date ? createdAt.toISOString() : new Date(createdAt).toISOString();
  return Buffer.from(JSON.stringify({ c: iso, i: id }), "utf8").toString("base64url");
}

/** Decodes and validates an opaque keyset cursor. Returns `null` if malformed. */
export function decodeCatalogCursor(cursor: string): CatalogCursorPayload | null {
  if (!cursor || typeof cursor !== "string") return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const { c, i } = parsed as { c?: unknown; i?: unknown };
    if (typeof c !== "string" || typeof i !== "string" || i.trim().length === 0) {
      return null;
    }
    const ts = Date.parse(c);
    if (Number.isNaN(ts)) return null;
    return { createdAt: new Date(ts), id: i };
  } catch {
    return null;
  }
}

/**
 * Builds Postgres `ts_rank` SQL expression using weighted `setweight` on
 * `search_vector` (title weight A > description weight B) (#349).
 */
export function buildFtsRankSql(searchQuery: string) {
  return sql<number>`ts_rank(${resources.searchVector}, plainto_tsquery('english', ${searchQuery}))`;
}

/**
 * Deterministic search relevance score mirroring Postgres weighted `ts_rank`
 * (weight A = 1.0 for title, weight B = 0.4 for description), with an exact
 * title match bonus so exact title hits always outrank description-only hits.
 */
export function computeSearchRank(
  title: string,
  description: string | null | undefined,
  search: string,
): number {
  const query = normalizeSearchTerm(search);
  if (!query) return 0;

  const normTitle = normalizeSearchTerm(title ?? "");
  const normDesc = normalizeSearchTerm(description ?? "");
  const terms = query.split(" ").filter(Boolean);

  let score = 0;
  if (normTitle === query) {
    score += 10.0;
  } else if (normTitle.includes(query)) {
    score += 3.0;
  }

  if (normDesc.includes(query)) {
    score += 0.8;
  }

  for (const term of terms) {
    if (normTitle.includes(term)) score += 1.0;
    if (normDesc.includes(term)) score += 0.4;
  }

  return score;
}

const CATALOG_DEFAULT_LIMIT = 20;
const PRICE_DECIMAL_RE = /^\d+(\.\d+)?$/;
const CATALOG_CURRENCY = "USDC";

/**
 * Search-term normalization matching `mcp/src/catalogSearchTerm.ts` so server
 * and client catalog filters fold Unicode and whitespace identically.
 */
function normalizeSearchTerm(value: string): string {
  return value.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
}

/**
 * Exact non-negative decimal string comparison (arbitrary fractional precision)
 * matching `mcp/src/catalogFilters.ts#compareDecimalStrings`.
 */
function compareDecimalStrings(a: string, b: string): number | null {
  const left = a.trim();
  const right = b.trim();
  if (!PRICE_DECIMAL_RE.test(left) || !PRICE_DECIMAL_RE.test(right)) return null;
  const [leftInt, leftFrac = ""] = left.split(".");
  const [rightInt, rightFrac = ""] = right.split(".");
  const intA = BigInt(leftInt);
  const intB = BigInt(rightInt);
  if (intA !== intB) return intA < intB ? -1 : 1;
  const maxFrac = Math.max(leftFrac.length, rightFrac.length);
  const fracA = leftFrac.padEnd(maxFrac, "0");
  const fracB = rightFrac.padEnd(maxFrac, "0");
  if (fracA === fracB) return 0;
  return fracA < fracB ? -1 : 1;
}

function isUsdcCurrency(currency: unknown): boolean {
  if (currency === undefined || currency === null) return true;
  if (typeof currency !== "string") return false;
  const normalized = currency.trim().toUpperCase();
  return normalized === "" || normalized === CATALOG_CURRENCY;
}

function comparePriceSort(a: string, b: string, direction: "asc" | "desc"): number {
  const aRaw = a.trim();
  const bRaw = b.trim();
  const aValid = PRICE_DECIMAL_RE.test(aRaw);
  const bValid = PRICE_DECIMAL_RE.test(bRaw);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  const cmp = compareDecimalStrings(aRaw, bRaw) ?? 0;
  return direction === "asc" ? cmp : -cmp;
}

function compareCreatedAtIdDesc(
  a: { createdAt?: Date | string; id?: string },
  b: { createdAt?: Date | string; id?: string },
): number {
  const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
  const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
  if (timeA !== timeB) return timeB - timeA;
  const idA = a.id ?? "";
  const idB = b.id ?? "";
  if (idA === idB) return 0;
  return idA > idB ? -1 : 1;
}

export function sortCatalogRows<
  T extends { price: string; title: string; createdAt?: Date | string; id?: string },
>(rows: T[], sort: CatalogSort): T[] {
  const sorted = [...rows];
  switch (sort) {
    case "price_asc":
      sorted.sort((a, b) => comparePriceSort(a.price, b.price, "asc") || compareCreatedAtIdDesc(a, b));
      break;
    case "price_desc":
      sorted.sort((a, b) => comparePriceSort(a.price, b.price, "desc") || compareCreatedAtIdDesc(a, b));
      break;
    case "title":
      sorted.sort((a, b) => a.title.localeCompare(b.title) || compareCreatedAtIdDesc(a, b));
      break;
    case "newest":
    default:
      sorted.sort(compareCreatedAtIdDesc);
      break;
  }
  return sorted;
}

function sortRows<T extends { price: string; title: string; createdAt: Date | string }>(
  rows: T[],
  sort: CatalogSort,
): T[] {
  return sortCatalogRows(rows, sort);
}

async function queryCatalog() {
  return db
    .select({
      id: resources.id,
      title: resources.title,
      description: resources.description,
      price: resources.price,
      resourceType: resources.resourceType,
      mimeType: resources.mimeType,
      thumbnailPath: resources.thumbnailPath,
      verificationStatus: resources.verificationStatus,
      publisherName: publishers.name,
      walletAddress: resources.walletAddress,
      tags: resources.tags,
      createdAt: resources.createdAt,
    })
    .from(resources)
    .innerJoin(publishers, eq(resources.publisherId, publishers.id))
    .where(eq(resources.listed, true))
    .orderBy(desc(resources.createdAt), desc(resources.id));
}

async function getCachedCatalogRows(): Promise<Awaited<ReturnType<typeof queryCatalog>>> {
  const cached = readCache.get(CATALOG_KEY);
  if (cached !== undefined) {
    return cached as Awaited<ReturnType<typeof queryCatalog>>;
  }
  const rows = await queryCatalog();
  readCache.set(CATALOG_KEY, rows);
  return rows;
}

export function applyCatalogFilters<
  T extends {
    title: string;
    description: string | null;
    price: string;
    currency?: string;
    verificationStatus: string;
    resourceType: string;
    publisherName: string;
    walletAddress: string;
    tags?: string[];
  },
>(rows: T[], filters?: CatalogListFilters): T[] {
  if (!filters) return rows;

  const search = filters.search ? normalizeSearchTerm(filters.search) : undefined;
  const tag = filters.tag?.trim().toLowerCase() || undefined;
  const owner = filters.owner?.trim().toLowerCase() || undefined;
  // Prices are stored as decimal strings (e.g. "0.50"); compare with exact
  // decimal precision and inclusively so "0.5", "0.50", and "0.5000000" match
  // identically across server and MCP client-side filtering.
  const min = filters.minPrice !== undefined ? filters.minPrice.trim() : undefined;
  const max = filters.maxPrice !== undefined ? filters.maxPrice.trim() : undefined;

  return rows.filter((r) => {
    if (search) {
      const title = normalizeSearchTerm(r.title ?? "");
      const description = normalizeSearchTerm(r.description ?? "");
      if (!title.includes(search) && !description.includes(search)) {
        return false;
      }
    }
    if (tag) {
      const rowTags = Array.isArray(r.tags) ? r.tags : [];
      if (!rowTags.some((t) => t.trim().toLowerCase() === tag)) {
        return false;
      }
    }
    if (min !== undefined || max !== undefined) {
      if (!isUsdcCurrency(r.currency)) return false;
      if (min !== undefined) {
        const cmp = compareDecimalStrings(r.price, min);
        if (cmp === null || cmp < 0) return false;
      }
      if (max !== undefined) {
        const cmp = compareDecimalStrings(r.price, max);
        if (cmp === null || cmp > 0) return false;
      }
    }
    if (filters.verificationStatus && r.verificationStatus !== filters.verificationStatus) {
      return false;
    }
    if (filters.resourceType && r.resourceType !== filters.resourceType) return false;
    if (
      owner &&
      !(
        r.publisherName?.toLowerCase().includes(owner) ||
        r.walletAddress?.toLowerCase().includes(owner)
      )
    ) {
      return false;
    }
    return true;
  });
}

// Normalized, order-stable cache key for a filter/sort/pagination combination
// (#316). Undefined fields are omitted and `search` is trimmed/lowercased so
// equivalent queries share an entry; keys are emitted in sorted order for
// determinism. `kind` separates the list vs. count views of the same filters.
function catalogCacheKey(kind: "list" | "count", filters?: CatalogListFilters): string {
  if (!filters) return `${kind}:all`;
  const norm: Record<string, string | number> = {};
  if (filters.verificationStatus) norm.vs = filters.verificationStatus;
  if (filters.minPrice !== undefined) norm.min = filters.minPrice;
  if (filters.maxPrice !== undefined) norm.max = filters.maxPrice;
  if (filters.search) {
    const q = filters.search.trim().toLowerCase();
    if (q) norm.q = q;
  }
  if (filters.tag) {
    const t = filters.tag.trim().toLowerCase();
    if (t) norm.tag = t;
  }
  if (filters.resourceType) norm.rt = filters.resourceType;
  if (filters.owner) {
    const o = filters.owner.trim().toLowerCase();
    if (o) norm.owner = o;
  }
  if (filters.sort) norm.sort = filters.sort;
  // Count ignores pagination (#162), so omit limit/offset/cursor from the count key so
  // all pages of the same filter share one cached total.
  if (kind === "list") {
    if (filters.limit !== undefined) norm.limit = filters.limit;
    if (filters.offset !== undefined) norm.offset = filters.offset;
    if (filters.cursor !== undefined) norm.cursor = filters.cursor;
  }
  return `${kind}:` + JSON.stringify(norm, Object.keys(norm).sort());
}

function applyCursorFilter<T extends { createdAt: Date | string; id: string }>(
  rows: T[],
  cursor: CatalogCursorPayload,
): T[] {
  const cursorTime = cursor.createdAt.getTime();
  return rows.filter((r) => {
    const rowTime = new Date(r.createdAt).getTime();
    if (rowTime < cursorTime) return true;
    if (rowTime === cursorTime && r.id < cursor.id) return true;
    return false;
  });
}

function orderCatalogResults<
  T extends { id: string; title: string; description: string | null; price: string; createdAt: Date | string },
>(rows: T[], filters?: CatalogListFilters): T[] {
  const search = filters?.search?.trim();
  // When searching without an explicit non-default sort, rank by FTS relevance
  // (title matches above description matches) with (createdAt DESC, id DESC) tie-breaker (#349).
  if (search && (!filters?.sort || filters.sort === "newest")) {
    return [...rows].sort((a, b) => {
      const rankDiff =
        computeSearchRank(b.title, b.description, search) -
        computeSearchRank(a.title, a.description, search);
      if (rankDiff !== 0) return rankDiff;
      return compareCreatedAtIdDesc(a, b);
    });
  }
  return sortRows(rows, filters?.sort ?? "newest");
}

export async function listCatalog(
  filters?: CatalogListFilters,
): Promise<Awaited<ReturnType<typeof queryCatalog>>> {
  const decodedCursor =
    filters?.cursor !== undefined ? decodeCatalogCursor(filters.cursor) : undefined;
  if (filters?.cursor !== undefined && !decodedCursor) {
    throw new InvalidCursorError();
  }

  const cacheKey = catalogCacheKey("list", filters);
  const cached = pageCache.get(cacheKey);
  if (cached !== undefined) {
    return cached as Awaited<ReturnType<typeof queryCatalog>>;
  }

  const rows = await getCachedCatalogRows();
  const filtered = applyCatalogFilters(rows, filters);

  const result = ((): Awaited<ReturnType<typeof queryCatalog>> => {
    const ordered = orderCatalogResults(filtered, filters);
    if (decodedCursor) {
      const afterCursor = applyCursorFilter(ordered, decodedCursor);
      const limit = filters?.limit ?? CATALOG_DEFAULT_LIMIT;
      return afterCursor.slice(0, limit);
    }
    if (!filters || (filters.limit === undefined && filters.offset === undefined)) return ordered;
    const offset = filters.offset ?? 0;
    const limit = filters.limit ?? CATALOG_DEFAULT_LIMIT;
    return ordered.slice(offset, offset + limit);
  })();

  pageCache.set(cacheKey, result);
  return result;
}

/**
 * Paginated catalog query supporting opaque keyset `cursor` pagination alongside
 * backward-compatible `limit`/`offset` and weighted FTS ranking (#349).
 */
export async function listCatalogPage(
  filters?: CatalogListFilters,
): Promise<CatalogPage<Awaited<ReturnType<typeof queryCatalog>>[number]>> {
  const decodedCursor =
    filters?.cursor !== undefined ? decodeCatalogCursor(filters.cursor) : undefined;
  if (filters?.cursor !== undefined && !decodedCursor) {
    throw new InvalidCursorError();
  }

  const limit = filters?.limit ?? CATALOG_DEFAULT_LIMIT;
  const offset = decodedCursor ? 0 : (filters?.offset ?? 0);

  const rows = await getCachedCatalogRows();
  const filtered = applyCatalogFilters(rows, filters);
  const total = filtered.length;
  const ordered = orderCatalogResults(filtered, filters);

  let items: Awaited<ReturnType<typeof queryCatalog>>;
  let hasMore: boolean;
  let nextOffset: number | null = null;

  if (decodedCursor) {
    const afterCursor = applyCursorFilter(ordered, decodedCursor);
    hasMore = afterCursor.length > limit;
    items = afterCursor.slice(0, limit);
  } else {
    items = ordered.slice(offset, offset + limit);
    hasMore = offset + items.length < total;
    nextOffset = hasMore ? offset + items.length : null;
  }

  const lastItem = items[items.length - 1];
  const nextCursor =
    hasMore && lastItem ? encodeCatalogCursor(lastItem.createdAt, lastItem.id) : null;

  return {
    items,
    total,
    limit,
    offset,
    nextOffset,
    nextCursor,
    hasMore,
  };
}

/** Total count of listed resources matching `filters`, ignoring limit/offset (#162). */
export async function countCatalog(filters?: CatalogListFilters): Promise<number> {
  const cacheKey = catalogCacheKey("count", filters);
  const cached = pageCache.get(cacheKey);
  if (cached !== undefined) return cached as number;

  const rows = await getCachedCatalogRows();
  const total = applyCatalogFilters(rows, filters).length;
  pageCache.set(cacheKey, total);
  return total;
}

async function queryResourceMeta(id: string) {
  return db
    .select({
      id: resources.id,
      title: resources.title,
      description: resources.description,
      price: resources.price,
      resourceType: resources.resourceType,
      mimeType: resources.mimeType,
      verificationStatus: resources.verificationStatus,
      publisherName: publishers.name,
      publisherWallet: resources.walletAddress,
      tags: resources.tags,
      thumbnailPath: resources.thumbnailPath,
      onchainStatus: resources.onchainStatus,
      onchainTxHash: resources.onchainTxHash,
      contentHash: resources.contentHash,
      createdAt: resources.createdAt,
    })
    .from(resources)
    .innerJoin(publishers, eq(resources.publisherId, publishers.id))
    .where(eq(resources.id, id))
    .then((rows) => rows[0] ?? null);
}

export async function getResourceMeta(
  id: string,
): Promise<Awaited<ReturnType<typeof queryResourceMeta>>> {
  const cached = readCache.get(metaKey(id));
  if (cached !== undefined) return cached as Awaited<ReturnType<typeof queryResourceMeta>>;

  const result = await queryResourceMeta(id);
  // Only cache hits; a 404 (null) stays uncached so a freshly created resource
  // becomes visible immediately.
  if (result) readCache.set(metaKey(id), result);
  return result;
}

/**
 * Delist a resource: flip `listed` to false in Postgres, drop stored files, and
 * (issue #218) sync the change on-chain so the vault registry's `listed` flag
 * matches the API.
 *
 * The on-chain delist is best-effort and never blocks the DB delist:
 *  - Resources that were never registered on-chain (`onchainStatus !==
 *    "registered"`) skip the chain call entirely and delist cleanly.
 *  - If the on-chain call fails, the DB delist still stands and the failure is
 *    logged for reconciliation rather than surfaced to the caller.
 *
 * `onChainDelist` is injectable so tests can assert both paths without touching
 * Soroban; it defaults to the real registry-signed delist.
 */
export async function delistResource(
  id: string,
  publisherId: string,
  // Injectable for tests. Left out, it lazily loads the real registry-signed
  // delist; the lazy import keeps `resourceService` free of a load-time Stellar
  // client so unrelated tests don't need to mock the registry.
  onChainDelist?: (resourceId: string) => Promise<{ success: boolean; error?: string }>,
) {
  const [resource] = await db
    .update(resources)
    .set({ listed: false })
    .where(and(eq(resources.id, id), eq(resources.publisherId, publisherId)))
    .returning();

  if (!resource) return null;

  invalidateReads(resource.id);

  if (resource.storagePath) {
    await deleteFile(resource.storagePath);
  }

  if (resource.thumbnailPath) {
    await deleteFile(resource.thumbnailPath);
  }

  // Only registered resources exist on-chain; anything else delists DB-only.
  if (resource.onchainStatus === "registered") {
    const { getLogger } = await import("../lib/logger.js");
    try {
      const delist = onChainDelist ?? (await import("./registryClient.js")).delistOnChain;
      const result = await delist(resource.id);
      if (!result.success) {
        getLogger().warn(
          { event: "delist_onchain_sync", resourceId: resource.id, error: result.error },
          "DB delist succeeded but on-chain delist failed; chain state may be stale",
        );
      }
    } catch (err) {
      getLogger().error(
        { event: "delist_onchain_sync", resourceId: resource.id, err },
        "unexpected error during on-chain delist sync",
      );
    }
  }

  return resource;
}

export async function getVerificationDetails(resourceId: string) {
  const resource = await db
    .select({
      id: resources.id,
      title: resources.title,
      verificationStatus: resources.verificationStatus,
      verificationId: resources.verificationId,
      listed: resources.listed,
      createdAt: resources.createdAt,
    })
    .from(resources)
    .where(eq(resources.id, resourceId))
    .then((rows) => rows[0] ?? null);

  if (!resource) return null;

  let verification = null;
  if (resource.verificationId) {
    verification = await db
      .select()
      .from(verifications)
      .where(eq(verifications.id, resource.verificationId))
      .then((rows) => rows[0] ?? null);
  }

  return {
    resourceId: resource.id,
    title: resource.title,
    status: resource.verificationStatus,
    listed: resource.listed,
    publishedAt: resource.createdAt,
    verification: verification
      ? {
          isOriginal: verification.isOriginal,
          confidence: verification.confidence,
          flags: verification.flags ? JSON.parse(verification.flags) : [],
          checkedAt: verification.checkedAt,
        }
      : null,
  };
}
