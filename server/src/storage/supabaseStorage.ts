import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { createClient } from "@supabase/supabase-js";
import { config } from "../config.js";
import { logger } from "../lib/logger.js";
import { storageCleanupFailuresTotal } from "../lib/metrics.js";

const supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_KEY);
const bucket = config.SUPABASE_STORAGE_BUCKET;

export class StorageDownloadError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "StorageDownloadError";
    this.status = status;
  }
}

export interface StreamFileOptions {
  /** Raw HTTP `Range` request header (e.g. `bytes=0-1048575`). */
  rangeHeader?: string;
  /** Optional `If-None-Match` ETag header for conditional requests. */
  ifNoneMatch?: string;
  /** AbortSignal tied to client disconnect for immediate upstream cancellation. */
  signal?: AbortSignal;
  /** Injectable fetch implementation for unit tests. */
  fetchImpl?: typeof fetch;
}

export interface FileStreamResult {
  status: 200 | 206 | 304 | 416;
  stream: Readable | null;
  mimeType: string;
  contentLength?: number;
  contentRange?: string;
  etag?: string;
  acceptRanges: string;
}

/**
 * Build the authenticated Supabase Storage object URL with each path segment encoded.
 */
export function createStorageObjectUrl(
  supabaseUrl: string,
  storageBucket: string,
  storagePath: string,
): string {
  const baseUrl = supabaseUrl.replace(/\/+$/, "");
  const encodedPath = storagePath
    .replace(/^\/+/, "")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${baseUrl}/storage/v1/object/${encodeURIComponent(storageBucket)}/${encodedPath}`;
}

export async function uploadFile(
  resourceId: string,
  fileBuffer: Buffer,
  filename: string,
  mimeType: string,
): Promise<string> {
  const storagePath = `${resourceId}/${filename}`;

  const { error } = await supabase.storage.from(bucket).upload(storagePath, fileBuffer, {
    contentType: mimeType,
    upsert: false,
  });

  if (error) throw new Error(`Upload failed: ${error.message}`);

  return storagePath;
}

export async function downloadFile(
  storagePath: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const { data, error } = await supabase.storage.from(bucket).download(storagePath);

  if (error) throw new Error(`Download failed: ${error.message}`);

  const buffer = Buffer.from(await data.arrayBuffer());
  const mimeType = data.type || "application/octet-stream";

  return { buffer, mimeType };
}

/**
 * Stream a file directly from Supabase Storage without buffering the payload
 * into the Node heap. Supports HTTP `Range` (`206 Partial Content` / `416`),
 * `ETag` / `If-None-Match` (`304`), and explicit `AbortSignal` cleanup on
 * client disconnect.
 */
export async function streamFile(
  storagePath: string,
  options: StreamFileOptions = {},
): Promise<FileStreamResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const url = createStorageObjectUrl(config.SUPABASE_URL, bucket, storagePath);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.SUPABASE_SERVICE_KEY}`,
    apikey: config.SUPABASE_SERVICE_KEY,
  };

  if (options.rangeHeader) {
    headers.Range = options.rangeHeader;
  }
  if (options.ifNoneMatch) {
    headers["If-None-Match"] = options.ifNoneMatch;
  }

  const response = await fetchFn(url, {
    method: "GET",
    headers,
    signal: options.signal,
  });

  const mimeType = response.headers.get("content-type") || "application/octet-stream";
  const etag = response.headers.get("etag") ?? undefined;
  const contentRange = response.headers.get("content-range") ?? undefined;
  const acceptRanges = response.headers.get("accept-ranges") || "bytes";
  const rawLength = response.headers.get("content-length");
  const parsedLength = rawLength !== null ? Number(rawLength) : undefined;
  const contentLength =
    parsedLength !== undefined && Number.isSafeInteger(parsedLength) && parsedLength >= 0
      ? parsedLength
      : undefined;

  if (response.status === 304 || response.status === 416) {
    await response.body?.cancel().catch(() => undefined);
    return {
      status: response.status,
      stream: null,
      mimeType,
      contentLength,
      contentRange,
      etag,
      acceptRanges,
    };
  }

  if (response.status !== 200 && response.status !== 206) {
    await response.body?.cancel().catch(() => undefined);
    throw new StorageDownloadError(
      `Download failed with status ${response.status}`,
      response.status,
    );
  }

  const nodeStream = response.body
    ? Readable.fromWeb(response.body as unknown as NodeWebReadableStream)
    : Readable.from([]);

  if (options.signal) {
    const onAbort = () => {
      if (!nodeStream.destroyed) {
        const abortReason =
          options.signal?.reason instanceof Error
            ? options.signal.reason
            : Object.assign(new Error("Download aborted by client"), { name: "AbortError" });
        nodeStream.destroy(abortReason);
      }
    };

    if (options.signal.aborted) {
      onAbort();
    } else {
      options.signal.addEventListener("abort", onAbort, { once: true });
      const detach = () => {
        options.signal?.removeEventListener("abort", onAbort);
      };
      nodeStream.once("close", detach);
      nodeStream.once("end", detach);
      nodeStream.once("error", detach);
    }
  }

  return {
    status: response.status,
    stream: nodeStream,
    mimeType,
    contentLength,
    contentRange,
    etag,
    acceptRanges,
  };
}

export async function deleteFile(storagePath: string): Promise<void> {
  const { error } = await supabase.storage.from(bucket).remove([storagePath]);

  if (error) throw new Error(`Delete failed: ${error.message}`);
}

/**
 * Best-effort storage cleanup used for compensating rollbacks and resource
 * deletions. Failures are logged with the structured object key and counted
 * via Prometheus so orphaned blobs can be tracked and reconciled.
 */
export async function deleteFileSafely(
  storagePath: string,
  context: { reason: string; resourceId?: string } = { reason: "unknown" },
): Promise<boolean> {
  try {
    await deleteFile(storagePath);
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(
      { storagePath, bucket, reason: context.reason, resourceId: context.resourceId, err: message },
      "Storage cleanup failed",
    );
    storageCleanupFailuresTotal.inc({ reason: context.reason });
    return false;
  }
}

/**
 * Run a publish step (upload + DB write) with compensating cleanup: if the
 * callback throws after the object was uploaded, the blob is removed.
 */
export async function withCompensatingUpload<T>(
  storagePath: string,
  publish: () => Promise<T>,
  context: { reason?: string; resourceId?: string } = {},
): Promise<T> {
  try {
    return await publish();
  } catch (err) {
    await deleteFileSafely(storagePath, {
      reason: context.reason ?? "publish_failed",
      resourceId: context.resourceId,
    });
    throw err;
  }
}

export interface StorageObjectInfo {
  name: string;
  path: string;
}

/**
 * List every object in the storage bucket (recursively) so reconciliation can
 * compare against referenced `resources` rows.
 */
export async function listAllStorageObjects(prefix = ""): Promise<StorageObjectInfo[]> {
  const results: StorageObjectInfo[] = [];
  const pageSize = 1000;
  let offset = 0;

  for (;;) {
    const { data, error } = await supabase.storage.from(bucket).list(prefix, {
      limit: pageSize,
      offset,
      sortBy: { column: "name", order: "asc" },
    });

    if (error) throw new Error(`List failed: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const entry of data) {
      const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      // Supabase returns folder placeholders with null id/metadata.
      const isFolder = !entry.id && !entry.metadata;
      if (isFolder) {
        const nested = await listAllStorageObjects(fullPath);
        results.push(...nested);
      } else {
        results.push({ name: entry.name, path: fullPath });
      }
    }

    if (data.length < pageSize) break;
    offset += pageSize;
  }

  return results;
}

/**
 * Periodic reconciliation: detect storage blobs not referenced by any
 * `resources` row and delete them. Returns the list of orphaned paths found.
 */
export async function reconcileOrphanedBlobs(
  referencedPaths: Set<string>,
  options: { dryRun?: boolean } = {},
): Promise<string[]> {
  const objects = await listAllStorageObjects();
  const orphans: string[] = [];

  for (const object of objects) {
    if (referencedPaths.has(object.path)) continue;
    orphans.push(object.path);
    if (!options.dryRun) {
      await deleteFileSafely(object.path, { reason: "orphan_reconcile" });
    }
  }

  if (orphans.length > 0) {
    logger.warn({ count: orphans.length, dryRun: !!options.dryRun }, "Orphaned storage blobs detected");
  }

  return orphans;
}
