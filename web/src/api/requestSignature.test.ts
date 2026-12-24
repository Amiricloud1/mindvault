import { describe, it, expect, vi, afterEach } from "vitest";
import {
  EMPTY_BODY_HASH,
  canonicalizeQueryString,
  canonicalizeRequestPath,
  buildCanonicalString,
  hashRequestBody,
  signPublisherRequestHeaders,
  signedPublisherFetch,
} from "./requestSignature.js";

describe("requestSignature (#378)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("canonicalizeQueryString & canonicalizeRequestPath", () => {
    it("sorts query parameters deterministically by key and value", () => {
      expect(canonicalizeQueryString("z=1&a=2&a=1&b=3")).toBe("a=1&a=2&b=3&z=1");
      expect(canonicalizeQueryString("?b=2&a=1")).toBe("a=1&b=2");
      expect(canonicalizeQueryString("")).toBe("");
    });

    it("strips URL fragments and canonicalizes query params on request paths", () => {
      expect(canonicalizeRequestPath("/resources?sort=newest&limit=20#section")).toBe(
        "/resources?limit=20&sort=newest",
      );
      expect(canonicalizeRequestPath("/resources/abc#top")).toBe("/resources/abc");
      expect(canonicalizeRequestPath("/resources?")).toBe("/resources");
    });
  });

  describe("buildCanonicalString", () => {
    it("matches server canonical format: METHOD, canonical path, timestamp, nonce, bodyHash, idempotencyKey", () => {
      const canonical = buildCanonicalString({
        method: "post",
        path: "/resources?z=2&a=1",
        timestamp: "1700000000",
        nonce: "nonce-123",
        bodyHash: EMPTY_BODY_HASH,
        idempotencyKey: "idem-456",
      });

      expect(canonical).toBe(
        [
          "POST",
          "/resources?a=1&z=2",
          "1700000000",
          "nonce-123",
          EMPTY_BODY_HASH,
          "idem-456",
        ].join("\n"),
      );
    });

    it("omits nonce and idempotencyKey lines when not provided", () => {
      const canonical = buildCanonicalString({
        method: "GET",
        path: "/resources?b=2&a=1",
        timestamp: "1700000000",
        bodyHash: EMPTY_BODY_HASH,
      });

      expect(canonical).toBe(["GET", "/resources?a=1&b=2", "1700000000", EMPTY_BODY_HASH].join("\n"));
    });
  });

  describe("signPublisherRequestHeaders", () => {
    it("is deterministic for identical inputs across GET, POST, and DELETE with query params", async () => {
      const apiKey = "mv_live_test_secret_key_123456";
      const timestamp = "1700000000";
      const nonce = "0123456789abcdef0123456789abcdef";

      const getA = await signPublisherRequestHeaders({
        apiKey,
        method: "GET",
        path: "/resources?b=2&a=1",
        timestamp,
        nonce,
      });
      const getB = await signPublisherRequestHeaders({
        apiKey,
        method: "GET",
        path: "/resources?a=1&b=2",
        timestamp,
        nonce,
      });
      expect(getA["X-Signature"]).toBe(getB["X-Signature"]);
      expect(getA["X-Timestamp"]).toBe(timestamp);
      expect(getA["X-Nonce"]).toBe(nonce);
      expect(getA["X-Signature"]).toMatch(/^[0-9a-f]{64}$/);

      const body = JSON.stringify({ price: "1.50" });
      const postA = await signPublisherRequestHeaders({
        apiKey,
        method: "POST",
        path: "/resources/res-1/price?dryRun=false&force=true",
        body,
        timestamp,
        nonce,
      });
      const postB = await signPublisherRequestHeaders({
        apiKey,
        method: "POST",
        path: "/resources/res-1/price?force=true&dryRun=false",
        body,
        timestamp,
        nonce,
      });
      expect(postA["X-Signature"]).toBe(postB["X-Signature"]);
      expect(postA["X-Signature"]).not.toBe(getA["X-Signature"]);

      const delA = await signPublisherRequestHeaders({
        apiKey,
        method: "DELETE",
        path: "/resources/res-1?reason=cleanup&hard=false",
        timestamp,
        nonce,
      });
      const delB = await signPublisherRequestHeaders({
        apiKey,
        method: "DELETE",
        path: "/resources/res-1?hard=false&reason=cleanup",
        timestamp,
        nonce,
      });
      expect(delA["X-Signature"]).toBe(delB["X-Signature"]);
    });

    it("hashes request body with SHA-256", async () => {
      const hash = await hashRequestBody("");
      expect(hash).toBe(EMPTY_BODY_HASH);
    });
  });

  describe("signedPublisherFetch", () => {
    it("attaches x-api-key, X-Timestamp, X-Nonce, and X-Signature headers", async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })));
      vi.stubGlobal("fetch", fetchMock);

      await signedPublisherFetch("https://api.mindvault.test/resources?b=2&a=1", "mv_live_abc123456789", {
        method: "POST",
        body: JSON.stringify({ title: "Guide" }),
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const headers = init.headers as Headers;
      expect(headers.get("x-api-key")).toBe("mv_live_abc123456789");
      expect(headers.get("X-Timestamp")).toMatch(/^\d+$/);
      expect(headers.get("X-Nonce")).toMatch(/^[0-9a-f]{32}$/);
      expect(headers.get("X-Signature")).toMatch(/^[0-9a-f]{64}$/);
      expect(headers.get("Content-Type")).toBe("application/json");
    });
  });
});
