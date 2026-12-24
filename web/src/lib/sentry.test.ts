import { describe, it, expect } from "vitest";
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
