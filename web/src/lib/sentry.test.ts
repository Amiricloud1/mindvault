import { describe, it, expect } from "vitest";
import { scrubValue, scrubEvent, scrubBreadcrumb, REDACTED } from "./sentry";
import type { Event, Breadcrumb } from "@sentry/react";

// ---------------------------------------------------------------------------
// scrubValue – unit tests
// ---------------------------------------------------------------------------

describe("scrubValue", () => {
  describe("Stellar secret key redaction", () => {
    // Stellar secret keys are exactly 56 chars: S + 55 uppercase base-32 chars.
    const STELLAR_SECRET = "SCZANGBA5XTTZ22VXHJP5UIQCLM5BQKOBZUIWZ7UJYRCPF5QAABBCD5X";

    it("redacts a bare Stellar secret in a string value", () => {
      expect(scrubValue(STELLAR_SECRET)).toBe(REDACTED);
    });

    it("redacts a Stellar secret embedded mid-string", () => {
      const value = `key=${STELLAR_SECRET}&foo=bar`;
      expect(scrubValue(value)).toBe(`key=${REDACTED}&foo=bar`);
    });

    it("does not redact a public Stellar key (G…)", () => {
      const pub = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGFXMGKDCZQC1LHXZQXBKQ";
      expect(scrubValue(pub)).toBe(pub);
    });
  });

  describe("MindVault API key redaction", () => {
    it("redacts an mv_ prefixed API key", () => {
      const apiKey = "mv_live_abc123XYZ";
      expect(scrubValue(apiKey)).toBe(REDACTED);
    });

    it("redacts mv_ key inside a longer string", () => {
      const value = "Authorization: Bearer mv_test_secretkey99";
      expect(scrubValue(value)).toContain(REDACTED);
    });
  });

  describe("sensitive key redaction", () => {
    it("redacts value when parent key is 'secret'", () => {
      expect(scrubValue("any-value", "secret")).toBe(REDACTED);
    });

    it("redacts value when parent key is 'authorization'", () => {
      expect(scrubValue("Bearer token123", "authorization")).toBe(REDACTED);
    });

    it("redacts value when parent key is 'x-payment'", () => {
      expect(scrubValue("signed-payload-data", "x-payment")).toBe(REDACTED);
    });

    it("redacts value when parent key is 'password'", () => {
      expect(scrubValue("hunter2", "password")).toBe(REDACTED);
    });

    it("redacts value when parent key contains 'token' (case-insensitive)", () => {
      expect(scrubValue("tok_abc", "accessToken")).toBe(REDACTED);
    });
  });

  describe("non-sensitive fields", () => {
    it("leaves route strings intact", () => {
      expect(scrubValue("/dashboard/catalog", "route")).toBe("/dashboard/catalog");
    });

    it("leaves network name intact", () => {
      expect(scrubValue("mainnet", "network")).toBe("mainnet");
    });

    it("leaves numeric error codes intact", () => {
      expect(scrubValue(404, "errorCode")).toBe(404);
    });

    it("leaves boolean values intact", () => {
      expect(scrubValue(true, "isLoading")).toBe(true);
    });

    it("leaves null intact", () => {
      expect(scrubValue(null, "data")).toBeNull();
    });
  });

  describe("nested object redaction", () => {
    it("redacts nested sensitive keys", () => {
      const input = {
        user: { name: "Alice", password: "s3cr3t" },
        route: "/home",
      };
      const result = scrubValue(input) as typeof input;
      expect(result.user.name).toBe("Alice");
      expect(result.user.password).toBe(REDACTED);
      expect(result.route).toBe("/home");
    });

    it("redacts deeply nested Stellar secrets", () => {
      const secret = "SCZANGBA5XTTZ22VXHJP5UIQCLM5BQKOBZUIWZ7UJYRCPF5QAABBCD5X";
      const input = {
        level1: {
          level2: {
            payload: secret,
          },
        },
        keep: "this",
      };
      const result = scrubValue(input) as {
        level1: { level2: { payload: string } };
        keep: string;
      };
      expect(result.level1.level2.payload).toBe(REDACTED);
      expect(result.keep).toBe("this");
    });

    it("redacts sensitive keys inside arrays", () => {
      const input = [{ token: "abc" }, { name: "Bob" }];
      const result = scrubValue(input) as Array<Record<string, unknown>>;
      expect(result[0].token).toBe(REDACTED);
      expect(result[1].name).toBe("Bob");
    });
  });
});

// ---------------------------------------------------------------------------
// scrubEvent – integration tests
// ---------------------------------------------------------------------------

describe("scrubEvent", () => {
  it("redacts Authorization header", () => {
    const event: Event = {
      request: {
        headers: { Authorization: "Bearer mv_live_secretkey", "Content-Type": "application/json" },
      },
    };
    const result = scrubEvent(event);
    expect(result.request!.headers!["Authorization"]).toBe(REDACTED);
    expect(result.request!.headers!["Content-Type"]).toBe("application/json");
  });

  it("redacts X-PAYMENT header", () => {
    const event: Event = {
      request: {
        headers: { "x-payment": "signedXdrPayloadHere" },
      },
    };
    const result = scrubEvent(event);
    expect(result.request!.headers!["x-payment"]).toBe(REDACTED);
  });

  it("redacts Stellar secret in request body", () => {
    const secret = "SCZANGBA5XTTZ22VXHJP5UIQCLM5BQKOBZUIWZ7UJYRCPF5QAABBCD5XY";
    const event: Event = {
      request: {
        data: { secretKey: secret, amount: 100 },
      },
    };
    const result = scrubEvent(event);
    const data = result.request!.data as Record<string, unknown>;
    expect(data.secretKey).toBe(REDACTED);
    expect(data.amount).toBe(100);
  });

  it("redacts Stellar secret embedded in exception value", () => {
    const secret = "SCZANGBA5XTTZ22VXHJP5UIQCLM5BQKOBZUIWZ7UJYRCPF5QAABBCD5X";
    const event: Event = {
      exception: {
        values: [{ type: "Error", value: `Failed to sign with key ${secret}` }],
      },
    };
    const result = scrubEvent(event);
    expect(result.exception!.values![0].value).toContain(REDACTED);
    expect(result.exception!.values![0].value).not.toContain(secret);
  });

  it("redacts sensitive extra fields", () => {
    const event: Event = {
      extra: { apiKey: "mv_test_12345", route: "/catalog" },
    };
    const result = scrubEvent(event);
    expect(result.extra!.apiKey).toBe(REDACTED);
    expect(result.extra!.route).toBe("/catalog");
  });

  it("strips user email to protect PII", () => {
    const event: Event = {
      user: { id: "u_123", email: "alice@example.com" },
    };
    const result = scrubEvent(event);
    expect(result.user!.email).toBeUndefined();
    expect(result.user!.id).toBe("u_123");
  });

  it("preserves non-sensitive diagnostic fields", () => {
    const event: Event = {
      tags: { network: "testnet", errorCode: "402" },
      extra: { route: "/buy", catalogItemId: "item-42" },
    };
    const result = scrubEvent(event);
    expect(result.tags!.network).toBe("testnet");
    expect(result.tags!.errorCode).toBe("402");
    expect(result.extra!.route).toBe("/buy");
    expect(result.extra!.catalogItemId).toBe("item-42");
  });

  it("redacts breadcrumbs within the event", () => {
    const secret = "SCZANGBA5XTTZ22VXHJP5UIQCLM5BQKOBZUIWZ7UJYRCPF5QAABBCD5X";
    const event: Event = {
      breadcrumbs: {
        values: [
          {
            message: `Signing with ${secret}`,
            data: { authorization: "Bearer tok_xyz", status: 200 },
          },
        ],
      },
    };
    const result = scrubEvent(event);
    const bc = result.breadcrumbs!.values![0];
    expect(bc.message).toContain(REDACTED);
    expect(bc.message).not.toContain(secret);
    expect(bc.data!.authorization).toBe(REDACTED);
    expect(bc.data!.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// scrubBreadcrumb – standalone tests
// ---------------------------------------------------------------------------

describe("scrubBreadcrumb", () => {
  it("redacts Stellar secret in breadcrumb message", () => {
    const secret = "SCZANGBA5XTTZ22VXHJP5UIQCLM5BQKOBZUIWZ7UJYRCPF5QAABBCD5X";
    const bc: Breadcrumb = { message: `Payment auth: ${secret}` };
    const result = scrubBreadcrumb(bc);
    expect(result!.message).toContain(REDACTED);
    expect(result!.message).not.toContain(secret);
  });

  it("redacts mv_ API key in breadcrumb data", () => {
    const bc: Breadcrumb = {
      message: "API call",
      data: { key: "mv_live_abc123", endpoint: "/buy" },
    };
    const result = scrubBreadcrumb(bc);
    expect(result!.data!.key).toBe(REDACTED);
    expect(result!.data!.endpoint).toBe("/buy");
  });

  it("redacts sensitive keys in nested breadcrumb data", () => {
    const bc: Breadcrumb = {
      data: {
        "x-payment": "signedPayload",
        headers: { authorization: "Bearer secret", "content-type": "application/json" },
      },
    };
    const result = scrubBreadcrumb(bc);
    expect(result!.data!["x-payment"]).toBe(REDACTED);
    const headers = result!.data!.headers as Record<string, unknown>;
    expect(headers.authorization).toBe(REDACTED);
    expect(headers["content-type"]).toBe("application/json");
  });

  it("returns null-safe — does not crash on empty breadcrumb", () => {
    const bc: Breadcrumb = {};
    expect(() => scrubBreadcrumb(bc)).not.toThrow();
    expect(scrubBreadcrumb(bc)).toEqual({});
import type * as Sentry from "@sentry/react";
import {
  isSensitiveKey,
  scrubSensitiveString,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
} from "./sentry.js";

describe("sentry PII & API key scrubbing (#378)", () => {
  it("identifies sensitive header and field keys", () => {
    expect(isSensitiveKey("x-api-key")).toBe(true);
    expect(isSensitiveKey("apiKey")).toBe(true);
    expect(isSensitiveKey("X-Signature")).toBe(true);
    expect(isSensitiveKey("Authorization")).toBe(true);
    expect(isSensitiveKey("signedXdr")).toBe(true);
    expect(isSensitiveKey("resourceId")).toBe(false);
  });

  it("redacts raw MindVault API key values and query params in strings", () => {
    expect(scrubSensitiveString("Using key mv_live_9f8e7d6c5b4a3210 for publish")).toBe(
      "Using key [Filtered] for publish",
    );
    expect(
      scrubSensitiveString("https://api.mindvault.test/resources?api_key=secret123&limit=20"),
    ).toBe("https://api.mindvault.test/resources?api_key=[Filtered]&limit=20");
    expect(scrubSensitiveString("x-api-key: raw_key_value_999")).toBe("x-api-key: [Filtered]");
  });

  it("scrubs API keys from Sentry breadcrumbs (message, data keys, and nested URLs)", () => {
    const breadcrumb: Sentry.Breadcrumb = {
      category: "fetch",
      message: "POST /resources with mv_live_supersecret12345",
      data: {
        url: "https://api.mindvault.test/resources?x-api-key=abc123&sort=newest",
        "x-api-key": "mv_live_supersecret12345",
        apiKey: "mv_live_supersecret12345",
        status_code: 200,
      },
    };

    const scrubbed = scrubSentryBreadcrumb(breadcrumb);
    expect(scrubbed.message).toBe("POST /resources with [Filtered]");
    expect(scrubbed.data?.["x-api-key"]).toBe("[Filtered]");
    expect(scrubbed.data?.apiKey).toBe("[Filtered]");
    expect(scrubbed.data?.url).toBe(
      "https://api.mindvault.test/resources?x-api-key=[Filtered]&sort=newest",
    );
    expect(scrubbed.data?.status_code).toBe(200);
  });

  it("scrubs API keys from Sentry events (headers, body, extra, and breadcrumbs)", () => {
    const event = {
      request: {
        url: "https://api.mindvault.test/resources?apiKey=secret_val",
        headers: {
          "x-api-key": "mv_live_secret987654321",
          "X-Signature": "deadbeef",
          "content-type": "application/json",
        },
        data: {
          apiKey: "mv_live_secret987654321",
          title: "Safe Title",
        },
      },
      extra: {
        publisherApiKey: "mv_live_secret987654321",
        note: "Key mv_test_abcdef123456 leaked",
      },
      breadcrumbs: [
        {
          category: "xhr",
          data: {
            "x-api-key": "mv_live_secret987654321",
          },
        },
      ],
    } as unknown as Sentry.ErrorEvent;

    const scrubbed = scrubSentryEvent(event);
    expect(scrubbed.request?.url).toBe("https://api.mindvault.test/resources?apiKey=[Filtered]");
    expect(scrubbed.request?.headers?.["x-api-key"]).toBe("[Filtered]");
    expect(scrubbed.request?.headers?.["X-Signature"]).toBe("[Filtered]");
    expect(scrubbed.request?.headers?.["content-type"]).toBe("application/json");
    expect((scrubbed.request?.data as Record<string, unknown>)?.apiKey).toBe("[Filtered]");
    expect((scrubbed.request?.data as Record<string, unknown>)?.title).toBe("Safe Title");
    expect(scrubbed.extra?.publisherApiKey).toBe("[Filtered]");
    expect(scrubbed.extra?.note).toBe("Key [Filtered] leaked");
    expect((scrubbed.breadcrumbs as Sentry.Breadcrumb[])[0].data?.["x-api-key"]).toBe(
      "[Filtered]",
    );
  });
});
