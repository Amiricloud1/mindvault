import { config } from "../../config.js";
import { rootLogger } from "../logger.js";
import { MemorySlidingWindowStore, RedisSlidingWindowStore } from "./stores.js";
import type { RateLimitStore } from "./types.js";

let sharedStore: RateLimitStore | null = null;

/**
 * Wraps a Redis-backed store so that if Redis becomes unreachable the limiter
 * degrades gracefully to a bounded in-memory store instead of failing closed.
 */
class CircuitBrokenRateLimitStore implements RateLimitStore {
  private readonly fallback: MemorySlidingWindowStore;
  private degraded = false;

  constructor(private readonly primary: RedisSlidingWindowStore) {
    this.fallback = new MemorySlidingWindowStore();
  }

  private markDegraded(err: unknown): void {
    if (!this.degraded) {
      this.degraded = true;
      rootLogger.warn(
        { event: "rate_limit_store_degraded", backend: "memory", err },
        "Redis rate-limit store unreachable; falling back to bounded memory store",
      );
    }
  }

  private markHealthy(): void {
    if (this.degraded) {
      this.degraded = false;
      rootLogger.info(
        { event: "rate_limit_store_recovered", backend: "redis" },
        "Redis rate-limit store recovered",
      );
    }
  }

  async consume(key: string, limit: number, windowMs: number) {
    try {
      const result = await this.primary.consume(key, limit, windowMs);
      this.markHealthy();
      return result;
    } catch (err) {
      this.markDegraded(err);
      return this.fallback.consume(key, limit, windowMs);
    }
  }

  async close(): Promise<void> {
    await this.primary.close?.();
    await this.fallback.close?.();
  }
}

export function createRateLimitStore(): RateLimitStore {
  if (config.REDIS_URL) {
    rootLogger.info(
      { event: "rate_limit_store", backend: "redis" },
      "using Redis rate-limit store",
    );
    return new CircuitBrokenRateLimitStore(
      new RedisSlidingWindowStore(config.REDIS_URL),
    );
  }

  rootLogger.info(
    { event: "rate_limit_store", backend: "memory" },
    "using in-memory rate-limit store",
  );
  return new MemorySlidingWindowStore();
}

/** Shared store instance used by all limiters in this process. */
export function getRateLimitStore(): RateLimitStore {
  if (!sharedStore) {
    sharedStore = createRateLimitStore();
  }
  return sharedStore;
}

export async function closeRateLimitStore(): Promise<void> {
  if (sharedStore?.close) {
    await sharedStore.close();
  }
  sharedStore = null;
}

export type { RateLimitStore, RateLimitConsumeResult } from "./types.js";
export { MemorySlidingWindowStore, RedisSlidingWindowStore } from "./stores.js";
