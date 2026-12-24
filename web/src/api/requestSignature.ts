/**
 * HMAC-SHA256 request signing for publisher mutations.
 * Mirrors server/src/utils/requestSignature.ts — keep in sync when changing the scheme.
 */

export const EMPTY_BODY_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Generates a cryptographically random 128-bit hex nonce for replay protection.
 */
export function generateRequestNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Canonicalizes a query string by sorting parameters deterministically by
 * `(key, value)` in UTF-16 code-unit order and re-encoding via URLSearchParams.
 * Mirrors `server/src/utils/requestSignature.ts#canonicalizeQueryString`.
 */
export function canonicalizeQueryString(query: string): string {
  const trimmed = query.startsWith("?") ? query.slice(1) : query;
  if (!trimmed) {
    return "";
  }
  const entries = Array.from(new URLSearchParams(trimmed).entries());
  entries.sort(([kA, vA], [kB, vB]) => {
    if (kA !== kB) {
      return kA < kB ? -1 : 1;
    }
    if (vA !== vB) {
      return vA < vB ? -1 : 1;
    }
    return 0;
  });
  const sorted = new URLSearchParams();
  for (const [k, v] of entries) {
    sorted.append(k, v);
  }
  return sorted.toString();
}

/**
 * Path and canonically sorted query string from the request URL (no scheme/host/fragment).
 * Mirrors `server/src/utils/requestSignature.ts#canonicalizeRequestPath`.
 */
export function canonicalizeRequestPath(originalUrl: string): string {
  const hashIndex = originalUrl.indexOf("#");
  const withoutHash = hashIndex === -1 ? originalUrl : originalUrl.slice(0, hashIndex);
  const queryIndex = withoutHash.indexOf("?");
  if (queryIndex === -1) {
    return withoutHash;
  }
  const pathname = withoutHash.slice(0, queryIndex);
  const canonicalQuery = canonicalizeQueryString(withoutHash.slice(queryIndex + 1));
  return canonicalQuery ? `${pathname}?${canonicalQuery}` : pathname;
}

export function buildCanonicalString(params: {
  method: string;
  path: string;
  timestamp: string;
  bodyHash: string;
  nonce?: string;
  idempotencyKey?: string;
}): string {
  const canonicalPath = canonicalizeRequestPath(params.path);
  const parts = [params.method.toUpperCase(), canonicalPath, params.timestamp];
  if (params.nonce !== undefined && params.nonce !== "") {
    parts.push(params.nonce);
  }
  parts.push(params.bodyHash);
  if (params.idempotencyKey) {
    parts.push(params.idempotencyKey);
  }
  return parts.join("\n");
}

export async function hashRequestBody(body: string): Promise<string> {
  return sha256Hex(body);
}

export async function signPublisherRequestHeaders(params: {
  apiKey: string;
  method: string;
  path: string;
  body?: string;
  timestamp?: string;
  nonce?: string;
  idempotencyKey?: string;
}): Promise<Record<string, string>> {
  const timestamp = params.timestamp ?? Math.floor(Date.now() / 1000).toString();
  const nonce = params.nonce ?? generateRequestNonce();
  const bodyHash = params.body ? await hashRequestBody(params.body) : EMPTY_BODY_HASH;
  const canonical = buildCanonicalString({
    method: params.method,
    path: params.path,
    timestamp,
    nonce,
    bodyHash,
    idempotencyKey: params.idempotencyKey,
  });
  const signature = await hmacSha256Hex(params.apiKey, canonical);
  const headers: Record<string, string> = {
    "X-Timestamp": timestamp,
    "X-Signature": signature,
  };
  if (nonce) {
    headers["X-Nonce"] = nonce;
  }
  return headers;
}

/** Authenticated JSON fetch with canonical request signing headers. */
export async function signedPublisherFetch(
  url: string,
  apiKey: string,
  init: RequestInit = {},
): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const body = typeof init.body === "string" ? init.body : undefined;
  const parsedUrl = new URL(url, globalThis.location?.origin ?? "http://localhost");
  const path = canonicalizeRequestPath(parsedUrl.pathname + parsedUrl.search);
  const idempotencyKey =
    init.headers instanceof Headers
      ? (init.headers.get("Idempotency-Key") ?? undefined)
      : (init.headers as Record<string, string> | undefined)?.["Idempotency-Key"];

  const signatureHeaders = await signPublisherRequestHeaders({
    apiKey,
    method,
    path,
    body: method === "GET" || method === "DELETE" || method === "HEAD" ? undefined : body,
    idempotencyKey,
  });

  const headers = new Headers(init.headers);
  headers.set("x-api-key", apiKey);
  if (body) {
    headers.set("Content-Type", "application/json");
  }
  headers.set("X-Timestamp", signatureHeaders["X-Timestamp"]);
  headers.set("X-Signature", signatureHeaders["X-Signature"]);
  if (signatureHeaders["X-Nonce"]) {
    headers.set("X-Nonce", signatureHeaders["X-Nonce"]);
  }

  return fetch(url, { ...init, headers });
}
