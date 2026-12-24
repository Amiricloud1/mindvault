import * as Sentry from "@sentry/react";

const SENSITIVE_KEYS = [
  "password",
  "secret",
  "key",
  "token",
  "authorization",
  "x-api-key",
  "x-signature",
  "x-payment",
  "x402",
  "signedxdr",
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

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    tracesSampleRate: import.meta.env.PROD ? 0.2 : 1.0,
    integrations: [Sentry.browserTracingIntegration()],
    beforeBreadcrumb(breadcrumb) {
      return scrubSentryBreadcrumb(breadcrumb);
    },
    beforeSend(event) {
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
