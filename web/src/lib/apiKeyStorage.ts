/**
 * Safe publisher API key handling helpers (#378).
 *
 * Keeps raw publisher API keys in memory or `sessionStorage` by default and
 * never writes them to `localStorage` without explicit user opt-in.
 */

const STORAGE_KEY = "mindvault_publisher_api_key";

let inMemoryApiKey: string | null = null;

/** Masks an API key for shoulder-surfing-safe display. */
export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) {
    return "••••••••";
  }
  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-4);
  return `${prefix}••••••••${suffix}`;
}

/**
 * Loads the publisher API key from in-memory state first, falling back to
 * `sessionStorage`. Never reads from `localStorage` unless explicitly opted in.
 */
export function loadPublisherApiKey(options?: { allowLocalStorage?: boolean }): string | null {
  if (inMemoryApiKey) return inMemoryApiKey;
  try {
    const sessionVal = globalThis.sessionStorage?.getItem(STORAGE_KEY);
    if (sessionVal) {
      inMemoryApiKey = sessionVal;
      return sessionVal;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  if (options?.allowLocalStorage) {
    try {
      const localVal = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (localVal) {
        inMemoryApiKey = localVal;
        return localVal;
      }
    } catch {
      // Ignore storage access errors.
    }
  }
  return null;
}

/**
 * Saves the publisher API key in memory and `sessionStorage` by default.
 * Only writes to `localStorage` when `persistToLocalStorage` is explicitly true.
 */
export function savePublisherApiKey(
  apiKey: string,
  options?: { persistToLocalStorage?: boolean; persistToSessionStorage?: boolean },
): void {
  inMemoryApiKey = apiKey;
  const useSession = options?.persistToSessionStorage ?? true;
  if (useSession) {
    try {
      globalThis.sessionStorage?.setItem(STORAGE_KEY, apiKey);
    } catch {
      // Ignore storage quota/access errors.
    }
  }
  if (options?.persistToLocalStorage) {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, apiKey);
    } catch {
      // Ignore storage quota/access errors.
    }
  } else {
    try {
      globalThis.localStorage?.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage access errors.
    }
  }
}

/** Clears the publisher API key from memory, `sessionStorage`, and `localStorage`. */
export function clearPublisherApiKey(): void {
  inMemoryApiKey = null;
  try {
    globalThis.sessionStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Ignore.
  }
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Ignore.
  }
}

/**
 * Copies a secret to the clipboard and schedules an optional auto-clear timer.
 * Returns a cleanup function that cancels the pending clear timer.
 */
export async function copySecretWithAutoClear(
  secret: string,
  clearAfterMs = 30_000,
): Promise<() => void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(secret);
  }
  if (clearAfterMs <= 0) {
    return () => {};
  }
  const timer = setTimeout(() => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText("").catch(() => {
        // Clipboard clearing may require document focus; ignore errors.
      });
    }
  }, clearAfterMs);
  return () => clearTimeout(timer);
}
