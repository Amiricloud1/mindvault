import * as Sentry from "@sentry/react";
import type { Breadcrumb, Event } from "@sentry/react";

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

/** Stellar secret key: S followed by 55 uppercase base-32 chars */
const STELLAR_SECRET_RE = /S[A-Z2-7]{55}/g;

/** MindVault API keys: mv_ prefix */
const MV_API_KEY_RE = /mv_[A-Za-z0-9_-]+/g;

/** Signed XDR blobs (base-64, ≥ 60 chars) used in X-PAYMENT / Authorization */
const SIGNED_XDR_RE = /[A-Za-z0-9+/]{60,}={0,2}/g;

/**
 * Sensitive header / field names whose *values* must be redacted regardless
 * of their content.
 */
const SENSITIVE_KEY_FRAGMENTS = [
  "password",
  "secret",
  "mnemonic",
  "privatekey",
  "seedphrase",
  "token",
  "authorization",
  "x-api-key",
  "x-signature",
  "x-payment",
  "x402",
  "signedxdr",
  "signedpayload",
  "apikey",
  "api_key",
];

export const REDACTED = "[REDACTED]";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase().replace(/[-_]/g, "");
  return SENSITIVE_KEY_FRAGMENTS.some((fragment) => lower.includes(fragment.replace(/[-_]/g, "")));
}

/**
 * Scrub known secret patterns from a string value.
 * Returns the original string if nothing matches, or a replaced version.
 */
function scrubString(value: string): string {
  return value
    .replace(STELLAR_SECRET_RE, REDACTED)
    .replace(MV_API_KEY_RE, REDACTED)
    .replace(SIGNED_XDR_RE, (match) => {
      // Only replace base-64 blobs that look like XDR (long enough to be real)
      return match.length >= 60 ? REDACTED : match;
    });
}

/**
 * Recursively walk an arbitrary value and:
 *   1. Redact the whole value when the parent key is sensitive.
 *   2. Scrub known secret patterns from string values.
 *   3. Recurse into plain objects and arrays.
 *
 * Returns a new structure; never mutates the input.
 */
export function scrubValue(value: unknown, parentKey?: string): unknown {
  if (parentKey !== undefined && isSensitiveKey(parentKey)) {
    return REDACTED;
  }

  if (typeof value === "string") {
    return scrubString(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => scrubValue(item));
  }

  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      result[k] = scrubValue(v, k);
    }
    return result;
  }

  return value;
}

/**
 * Scrub a Sentry event in-place.  All mutable fields are walked through
 * scrubValue so sensitive data never leaves the browser.
 */
export function scrubEvent(event: Event): Event {
  // Request headers
  if (event.request?.headers) {
    event.request.headers = scrubValue(event.request.headers) as Record<string, string>;
  }

  // Request body / data
  if (event.request?.data !== undefined) {
    event.request.data = scrubValue(event.request.data);
  }

  // Query string
  if (event.request?.query_string !== undefined) {
    if (typeof event.request.query_string === "string") {
      event.request.query_string = scrubString(event.request.query_string);
    }
  }

  // Extra context
  if (event.extra) {
    event.extra = scrubValue(event.extra) as typeof event.extra;
  }

  // Tags (values only – keys are diagnostic)
  if (event.tags) {
    const tags: Record<string, string> = {};
    for (const [k, v] of Object.entries(event.tags)) {
      tags[k] = typeof v === "string" ? scrubString(v) : String(v ?? "");
    }
    event.tags = tags;
  }

  // Exception values – message and value fields can contain stack / payloads
  if (event.exception?.values) {
    for (const ex of event.exception.values) {
      if (ex.value) ex.value = scrubString(ex.value);
    }
  }

  // Breadcrumbs
  if (event.breadcrumbs?.values) {
    for (const bc of event.breadcrumbs.values) {
      if (bc.message) bc.message = scrubString(bc.message);
      if (bc.data && typeof bc.data === "object") {
        bc.data = scrubValue(bc.data) as Record<string, unknown>;
      }
    }
  }

  // User – strip email to protect PII
  if (event.user?.email) {
    delete event.user.email;
  }

  return event;
}

/**
 * Scrub a single breadcrumb before it is queued.
 */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  if (breadcrumb.message) {
    breadcrumb.message = scrubString(breadcrumb.message);
  }
  if (breadcrumb.data && typeof breadcrumb.data === "object") {
    breadcrumb.data = scrubValue(breadcrumb.data) as Record<string, unknown>;
  }
  return breadcrumb;
}

// ---------------------------------------------------------------------------
// Initialiser
// ---------------------------------------------------------------------------
];

/** Matches raw MindVault/publisher API keys or secret query parameters in strings. */
const API_KEY_VALUE_PATTERNS = [
  /\bmv_(?:live|test)?_?[A-Za-z0-9_-]{8,}\b/g,
  /([?&](?:api[_-]?key|x-api-key|token|secret)=)([^&#\s]+)/gi,
  /(x-api-key\s*[:=]\s*)([^\s,;]+)/gi,
];

export function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_KEYS.some((sensitive) => lower.includes(sensitive));
}

export function scrubSensitiveString(input: string): string {
  let result = input;
  for (const pattern of API_KEY_VALUE_PATTERNS) {
    result = result.replace(pattern, (...args) => {
      // Patterns with a prefix capture group keep the prefix and redact the value.
      if (args.length >= 4 && typeof args[1] === "string" && typeof args[2] === "string") {
        return `${args[1]}[Filtered]`;
      }
      return "[Filtered]";
    });
  }
  return result;
}

export function scrubRecord(record: Record<string, unknown>): Record<string, unknown> {
  const scrubbed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (isSensitiveKey(key)) {
      scrubbed[key] = "[Filtered]";
    } else if (typeof value === "string") {
      scrubbed[key] = scrubSensitiveString(value);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      scrubbed[key] = scrubRecord(value as Record<string, unknown>);
    } else {
      scrubbed[key] = value;
    }
  }
  return scrubbed;
}

export function scrubSentryBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb {
  const next: Sentry.Breadcrumb = { ...breadcrumb };
  if (typeof next.message === "string") {
    next.message = scrubSensitiveString(next.message);
  }
  if (next.data && typeof next.data === "object") {
    next.data = scrubRecord(next.data as Record<string, unknown>);
  }
  return next;
}

export function scrubSentryEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  // Scrub request headers
  if (event.request?.headers) {
    event.request.headers = scrubRecord(
      event.request.headers as Record<string, unknown>,
    ) as Record<string, string>;
  }

  // Scrub request URL
  if (typeof event.request?.url === "string") {
    event.request.url = scrubSensitiveString(event.request.url);
  }

  // Scrub request data (body)
  if (event.request?.data && typeof event.request.data === "object") {
    event.request.data = scrubRecord(event.request.data as Record<string, unknown>);
  } else if (typeof event.request?.data === "string") {
    event.request.data = scrubSensitiveString(event.request.data);
  }

  // Scrub extra data
  if (event.extra) {
    event.extra = scrubRecord(event.extra as Record<string, unknown>);
  }

  // Scrub breadcrumbs
  const breadcrumbs = event.breadcrumbs;
  if (Array.isArray(breadcrumbs)) {
    event.breadcrumbs = breadcrumbs.map(scrubSentryBreadcrumb);
  } else if (breadcrumbs && typeof breadcrumbs === "object" && "values" in breadcrumbs) {
    const values = (breadcrumbs as { values?: Sentry.Breadcrumb[] }).values;
    if (Array.isArray(values)) {
      (breadcrumbs as { values: Sentry.Breadcrumb[] }).values = values.map(scrubSentryBreadcrumb);
    }
  }

  return event;
}

export function initSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN;
  if (!dsn) return;

  // Respect the user's Do Not Track preference or an explicit opt-out env var.
  const doNotTrack =
    navigator.doNotTrack === "1" ||
    (window as Window & { doNotTrack?: string }).doNotTrack === "yes" ||
    import.meta.env.VITE_SENTRY_OPT_OUT === "true";
  if (doNotTrack) return;

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    tracesSampleRate: import.meta.env.PROD ? 0.2 : 1.0,
    integrations: [Sentry.browserTracingIntegration()],
    beforeBreadcrumb(breadcrumb) {
      return scrubSentryBreadcrumb(breadcrumb);
    },
    beforeSend(event) {
      return scrubEvent(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubBreadcrumb(breadcrumb);
      return scrubSentryEvent(event);
    },
  });
}

/**
 * Reports an error to Sentry with structured context. Safe to call when Sentry
 * is not initialized (the SDK becomes a no-op), so callers never need to guard.
 */
export function captureException(
  error: unknown,
  context: {
    incidentId?: string;
    componentStack?: string | null;
    tags?: Record<string, string>;
  } = {},
): void {
  Sentry.withScope((scope) => {
    if (context.incidentId) scope.setTag("incident_id", context.incidentId);
    for (const [key, value] of Object.entries(context.tags ?? {})) {
      scope.setTag(key, value);
    }
    if (context.componentStack) {
      scope.setContext("react", { componentStack: context.componentStack });
    }
    Sentry.captureException(error);
  });
}
