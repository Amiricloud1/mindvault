export const DEFAULT_MAX_FILE_SIZE_MB = 50;
export const MAX_FILE_SIZE_BYTES = DEFAULT_MAX_FILE_SIZE_MB * 1024 * 1024;
export const DEFAULT_HASH_CHUNK_BYTES = 2 * 1024 * 1024;

export const ALLOWED_UPLOAD_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "text/plain",
  "text/markdown",
  "application/json",
  "application/zip",
  "video/mp4",
  "audio/mpeg",
] as const;

export const ACCEPT_FILE_TYPES = [
  ...ALLOWED_UPLOAD_MIME_TYPES,
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".zip",
  ".mp4",
  ".mp3",
].join(",");

const EXTENSION_MIME_MAP: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".zip": "application/zip",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
};

export interface UploadProgressEvent {
  loaded: number;
  total: number;
  percent: number;
}

export type FileValidationResult =
  | { ok: true; mimeType: string }
  | { ok: false; code: "empty" | "too_large" | "unsupported_type"; error: string };

export function normalizeMimeType(mime: string): string {
  const m = (mime ?? "").toLowerCase().split(";")[0].trim();
  if (m === "image/jpg") return "image/jpeg";
  if (m === "application/x-zip-compressed") return "application/zip";
  if (m === "audio/mp3") return "audio/mpeg";
  return m;
}

export function inferMimeTypeFromName(filename: string): string {
  const lower = (filename ?? "").toLowerCase().trim();
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx === -1) return "";
  return EXTENSION_MIME_MAP[lower.slice(dotIdx)] ?? "";
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function validateUploadFile(
  file: File,
  options: { maxSizeBytes?: number; allowedMimeTypes?: readonly string[] } = {},
): FileValidationResult {
  const maxSizeBytes = options.maxSizeBytes ?? MAX_FILE_SIZE_BYTES;
  const allowed = new Set(
    (options.allowedMimeTypes ?? ALLOWED_UPLOAD_MIME_TYPES).map((m) => normalizeMimeType(m)),
  );

  if (file.size <= 0) {
    return {
      ok: false,
      code: "empty",
      error: "Selected file is empty (0 bytes). Please choose a non-empty file.",
    };
  }

  if (file.size > maxSizeBytes) {
    const maxMb = Math.round((maxSizeBytes / (1024 * 1024)) * 10) / 10;
    return {
      ok: false,
      code: "too_large",
      error: `File exceeds the maximum allowed size of ${maxMb} MB (${formatFileSize(file.size)} selected).`,
    };
  }

  const declared = normalizeMimeType(file.type);
  const resolved = declared || inferMimeTypeFromName(file.name);

  if (!resolved || !allowed.has(resolved)) {
    return {
      ok: false,
      code: "unsupported_type",
      error: `Unsupported file type${resolved ? ` (${resolved})` : ""}. Allowed formats: PDF, PNG, JPEG, GIF, WebP, TXT, Markdown, JSON, ZIP, MP4, MP3.`,
    };
  }

  return { ok: true, mimeType: resolved };
}

export function createAbortError(message = "Upload cancelled"): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    "name" in err &&
    (err as { name?: string }).name === "AbortError"
  );
}

function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file bytes"));
    reader.readAsArrayBuffer(blob);
  });
}

function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Computes a file's SHA-256 hex digest using Web Crypto `crypto.subtle.digest`,
 * reading the file in slices so large uploads can report progress and respect
 * cancellation via AbortSignal.
 */
export async function computeFileSha256(
  file: File,
  options: {
    chunkSize?: number;
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  const { chunkSize = DEFAULT_HASH_CHUNK_BYTES, onProgress, signal } = options;

  if (signal?.aborted) {
    throw createAbortError("Hash calculation cancelled");
  }

  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
    throw new Error("Web Crypto API is unavailable in this browser context");
  }

  const totalSize = file.size;
  let fullBytes: Uint8Array;

  if (totalSize <= chunkSize) {
    const buf = await readBlobAsArrayBuffer(file);
    if (signal?.aborted) throw createAbortError("Hash calculation cancelled");
    fullBytes = new Uint8Array(buf);
    onProgress?.(50);
  } else {
    fullBytes = new Uint8Array(totalSize);
    let offset = 0;
    while (offset < totalSize) {
      if (signal?.aborted) throw createAbortError("Hash calculation cancelled");
      const end = Math.min(offset + chunkSize, totalSize);
      const chunkBuf = await readBlobAsArrayBuffer(file.slice(offset, end));
      if (signal?.aborted) throw createAbortError("Hash calculation cancelled");
      fullBytes.set(new Uint8Array(chunkBuf), offset);
      offset = end;
      onProgress?.(Math.min(95, Math.round((offset / totalSize) * 95)));
    }
  }

  const digestInput: ArrayBuffer =
    fullBytes.byteOffset === 0 && fullBytes.byteLength === fullBytes.buffer.byteLength
      ? (fullBytes.buffer as ArrayBuffer)
      : (fullBytes.slice().buffer as ArrayBuffer);

  const digest = await globalThis.crypto.subtle.digest("SHA-256", digestInput);
  if (signal?.aborted) throw createAbortError("Hash calculation cancelled");

  onProgress?.(100);
  return bufferToHex(digest);
}

/**
 * Builds a deterministic idempotency key for a file upload attempt so retries /
 * resumed submissions avoid duplicate resource creation on the server.
 */
export function buildUploadIdempotencyKey(
  sha256: string | null,
  file: File,
  title: string,
  price: string,
): string {
  const hashPart = sha256 ? sha256.slice(0, 24) : `${file.name}-${file.size}-${file.lastModified}`;
  const cleanTitle = title.trim().slice(0, 32).replace(/[^a-zA-Z0-9_-]/g, "_");
  return `upload-${hashPart}-${cleanTitle}-${price.trim()}`;
}

export interface UploadXhrOptions {
  apiKey: string;
  signal?: AbortSignal;
  onProgress?: (progress: UploadProgressEvent) => void;
  idempotencyKey?: string;
}

/**
 * Sends a multipart FormData upload via XMLHttpRequest with real upload
 * progress telemetry, idempotency-key support for safe resumes, and clean
 * AbortSignal cancellation.
 */
export function uploadFormDataWithProgress(
  url: string,
  formData: FormData,
  options: UploadXhrOptions,
): Promise<unknown> {
  const { apiKey, signal, onProgress, idempotencyKey } = options;

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError("Upload cancelled"));
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.setRequestHeader("x-api-key", apiKey);
    if (idempotencyKey) {
      xhr.setRequestHeader("Idempotency-Key", idempotencyKey);
    }

    const handleAbortSignal = () => {
      xhr.abort();
    };
    signal?.addEventListener("abort", handleAbortSignal, { once: true });

    const cleanup = () => {
      signal?.removeEventListener("abort", handleAbortSignal);
    };

    xhr.upload.addEventListener("progress", (event) => {
      if (!onProgress) return;
      const total = event.lengthComputable && event.total > 0 ? event.total : event.loaded;
      const percent = total > 0 ? Math.min(100, Math.round((event.loaded / total) * 100)) : 0;
      onProgress({ loaded: event.loaded, total, percent });
    });

    xhr.addEventListener("load", () => {
      cleanup();
      let parsed: any = null;
      try {
        parsed = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        parsed = null;
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.({ loaded: 1, total: 1, percent: 100 });
        resolve(parsed);
      } else {
        const message =
          parsed?.error && typeof parsed.error === "string"
            ? parsed.error
            : parsed?.message && typeof parsed.message === "string"
              ? parsed.message
              : "Failed to publish resource";
        reject(new Error(message));
      }
    });

    xhr.addEventListener("abort", () => {
      cleanup();
      reject(createAbortError("Upload cancelled"));
    });

    xhr.addEventListener("error", () => {
      cleanup();
      reject(new Error("Network error during upload"));
    });

    xhr.send(formData);
  });
}
