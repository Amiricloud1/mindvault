import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  CACHE_PREFIX,
  DEFAULT_MAX_AGE_MS,
  SCHEMA_VERSION,
  canonicalizeCacheKey,
  fetchCatalogWithCache,
} from "./catalogCache.js";
import { fetchCatalog } from "../api/resources.js";

vi.mock("../api/resources.js", () => ({
  fetchCatalog: vi.fn(),
}));

describe("canonicalizeCacheKey", () => {
  it("produces identical keys regardless of property order", () => {
    const keyA = canonicalizeCacheKey({
      search: "stellar",
      resourceType: "file",
      minPrice: "1",
    });
    const keyB = canonicalizeCacheKey({
      minPrice: "1",
      search: "stellar",
      resourceType: "file",
    });

    expect(keyA).toBe(keyB);
    expect(keyA.startsWith(`${CACHE_PREFIX}v${SCHEMA_VERSION}:`)).toBe(true);
  });

  it("trims string values and ignores empty or default filter values", () => {
    const keyA = canonicalizeCacheKey({
      search: "  stellar  ",
      minPrice: "  ",
      maxPrice: "",
      verificationStatus: "all",
      resourceType: "all",
    });
    const keyB = canonicalizeCacheKey({ search: "stellar" });

    expect(keyA).toBe(keyB);
    expect(canonicalizeCacheKey(undefined)).toBe(
      canonicalizeCacheKey({
        search: "",
        minPrice: "",
        maxPrice: "",
        verificationStatus: "all",
        resourceType: "all",
      }),
    );
  });
});

describe("fetchCatalogWithCache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns fresh data when the network request succeeds", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([{ id: "1", title: "A" }]);

    const result = await fetchCatalogWithCache({ search: "test" });

    expect(result.stale).toBe(false);
    expect(result.data).toEqual([{ id: "1", title: "A" }]);
    expect(result.syncedAt).toBeInstanceOf(Date);
  });

  it("returns cached data with stale=true when the network fails for equivalent canonical filters", async () => {
    vi.mocked(fetchCatalog)
      .mockResolvedValueOnce([{ id: "1", title: "A" }])
      .mockRejectedValueOnce(new Error("Network down"));

    await fetchCatalogWithCache({ search: "  stellar ", resourceType: "file" });
    const result = await fetchCatalogWithCache({ resourceType: "file", search: "stellar" });

    expect(result.stale).toBe(true);
    expect(result.data).toEqual([{ id: "1", title: "A" }]);
    expect(result.syncedAt).toBeInstanceOf(Date);
  });

  it("rethrows when there is no cache and the network fails", async () => {
    vi.mocked(fetchCatalog).mockRejectedValue(new Error("Network down"));

    await expect(fetchCatalogWithCache()).rejects.toThrow("Network down");
  });

  it("discards expired cache entries exceeding max TTL", async () => {
    const startTime = 1_700_000_000_000;
    let currentTime = startTime;

    vi.mocked(fetchCatalog)
      .mockResolvedValueOnce([{ id: "1", title: "Stale Item" }])
      .mockRejectedValueOnce(new Error("Offline"));

    await fetchCatalogWithCache({ search: "ttl" }, { now: () => currentTime });

    // Advance clock past DEFAULT_MAX_AGE_MS
    currentTime = startTime + DEFAULT_MAX_AGE_MS + 1;

    await expect(
      fetchCatalogWithCache({ search: "ttl" }, { now: () => currentTime }),
    ).rejects.toThrow("Offline");

    // Expired entry should have been removed from sessionStorage
    expect(sessionStorage.getItem(canonicalizeCacheKey({ search: "ttl" }))).toBeNull();
  });

  it("discards cache entries with a mismatched schema version", async () => {
    const key = canonicalizeCacheKey({ search: "ver" });
    sessionStorage.setItem(
      key,
      JSON.stringify({
        version: SCHEMA_VERSION + 99,
        data: [{ id: "old" }],
        at: Date.now(),
        lastAccessedAt: Date.now(),
      }),
    );

    vi.mocked(fetchCatalog).mockRejectedValueOnce(new Error("Offline"));

    await expect(fetchCatalogWithCache({ search: "ver" })).rejects.toThrow("Offline");
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it("discards corrupt JSON or invalid payload shapes without crashing", async () => {
    const corruptKey = canonicalizeCacheKey({ search: "corrupt" });
    sessionStorage.setItem(corruptKey, "{not-valid-json");

    vi.mocked(fetchCatalog).mockRejectedValueOnce(new Error("Offline"));
    await expect(fetchCatalogWithCache({ search: "corrupt" })).rejects.toThrow("Offline");
    expect(sessionStorage.getItem(corruptKey)).toBeNull();

    const badShapeKey = canonicalizeCacheKey({ search: "bad-shape" });
    sessionStorage.setItem(
      badShapeKey,
      JSON.stringify({ version: SCHEMA_VERSION, data: "not-an-array", at: Date.now() }),
    );

    vi.mocked(fetchCatalog).mockRejectedValueOnce(new Error("Offline"));
    await expect(fetchCatalogWithCache({ search: "bad-shape" })).rejects.toThrow("Offline");
    expect(sessionStorage.getItem(badShapeKey)).toBeNull();
  });

  it("evicts oldest mindvault-catalog:* entries on QuotaExceededError and retries cleanly", async () => {
    const oldestKey = canonicalizeCacheKey({ search: "oldest" });
    const newerKey = canonicalizeCacheKey({ search: "newer" });
    const nonCatalogKey = "user-theme";

    sessionStorage.setItem(nonCatalogKey, "dark");
    sessionStorage.setItem(
      oldestKey,
      JSON.stringify({
        version: SCHEMA_VERSION,
        data: [{ id: "old" }],
        at: 1000,
        lastAccessedAt: 1000,
      }),
    );
    sessionStorage.setItem(
      newerKey,
      JSON.stringify({
        version: SCHEMA_VERSION,
        data: [{ id: "new" }],
        at: 2000,
        lastAccessedAt: 2000,
      }),
    );

    const originalSetItem = Storage.prototype.setItem;
    let firstWrite = true;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (firstWrite && key === canonicalizeCacheKey({ search: "fresh" })) {
        firstWrite = false;
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
      return originalSetItem.call(this, key, value);
    });

    vi.mocked(fetchCatalog).mockResolvedValueOnce([{ id: "fresh-1" }]);

    const result = await fetchCatalogWithCache({ search: "fresh" });

    expect(result.stale).toBe(false);
    expect(result.data).toEqual([{ id: "fresh-1" }]);
    // Oldest catalog entry was evicted; newer catalog entry and unrelated keys remain
    expect(sessionStorage.getItem(oldestKey)).toBeNull();
    expect(sessionStorage.getItem(newerKey)).not.toBeNull();
    expect(sessionStorage.getItem(nonCatalogKey)).toBe("dark");
    expect(sessionStorage.getItem(canonicalizeCacheKey({ search: "fresh" }))).not.toBeNull();
  });

  it("does not throw if storage remains full after evicting all catalog entries", async () => {
    sessionStorage.setItem(
      canonicalizeCacheKey({ search: "a" }),
      JSON.stringify({ version: SCHEMA_VERSION, data: [], at: 1000, lastAccessedAt: 1000 }),
    );

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    vi.mocked(fetchCatalog).mockResolvedValueOnce([{ id: "1" }]);

    const result = await fetchCatalogWithCache({ search: "huge" });
    expect(result.stale).toBe(false);
    expect(result.data).toEqual([{ id: "1" }]);
  });
});
