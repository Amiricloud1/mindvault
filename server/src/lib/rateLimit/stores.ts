import { randomBytes } from "node:crypto";
import type { RateLimitConsumeResult, RateLimitStore } from "./types.js";

function buildBlockedResult(
  limit: number,
  count: number,
  oldestTimestamp: number,
  windowMs: number,
  now: number,
): RateLimitConsumeResult {
  const resetAt = oldestTimestamp + windowMs;
  const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
  return {
    allowed: false,
    limit,
    remaining: 0,
    resetAt,
    retryAfterSeconds,
  };
}

function buildAllowedResult(
  limit: number,
  count: number,
  now: number,
  windowMs: number,
): RateLimitConsumeResult {
  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - count),
    resetAt: now + windowMs,
  };
}

/**
 * In-process sliding-window log. Each accepted request records a timestamp;
 * only events within the last `windowMs` count toward the limit.
 *
 * Bounded to prevent memory exhaustion under DDoS: expired keys are pruned
 * periodically and a hard cap on tracked keys is enforced.
 */
export class MemorySlidingWindowStore implements RateLimitStore {
  private readonly entries = new Map<string, number[]>();
  private readonly now: () => number;
  private readonly maxKeys: number;
  private readonly pruneIntervalMs: number;
  private lastPruneAt: number;

  constructor(
    now: () => number = () => Date.now(),
    options: { maxKeys?: number; pruneIntervalMs?: number } = {},
  ) {
    this.now = now;
    this.maxKeys = options.maxKeys ?? 10_000;
    this.pruneIntervalMs = options.pruneIntervalMs ?? 60_000;
    this.lastPruneAt = this.now();
  }

  private pruneExpired(now: number): void {
    if (now - this.lastPruneAt < this.pruneIntervalMs) {
      return;
    }
    this.lastPruneAt = now;
    for (const [key, timestamps] of this.entries) {
      const newest = timestamps[timestamps.length - 1];
      if (newest === undefined || newest <= now - this.pruneIntervalMs) {
        // Drop keys whose newest event is older than the prune interval; they
        // are stale for any reasonable window and would otherwise leak.
        const active = timestamps.filter((t) => t > now - this.pruneIntervalMs);
        if (active.length === 0) {
          this.entries.delete(key);
        } else {
          this.entries.set(key, active);
        }
      }
    }
  }

  private enforceCap(): void {
    if (this.entries.size <= this.maxKeys) {
      return;
    }
    // Evict oldest-inserted keys first (Map preserves insertion order).
    const overflow = this.entries.size - this.maxKeys;
    let removed = 0;
    for (const key of this.entries.keys()) {
      this.entries.delete(key);
      if (++removed >= overflow) {
        break;
      }
    }
  }

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitConsumeResult> {
    const now = this.now();
    this.pruneExpired(now);
    const windowStart = now - windowMs;
    const active = (this.entries.get(key) ?? []).filter((timestamp) => timestamp > windowStart);

    if (active.length >= limit) {
      this.entries.set(key, active);
      return buildBlockedResult(limit, active.length, active[0]!, windowMs, now);
    }

    active.push(now);
    this.entries.set(key, active);
    this.enforceCap();
    return buildAllowedResult(limit, active.length, now, windowMs);
  }

  /** Test helper — clear all counters. */
  clear(): void {
    this.entries.clear();
  }
}

/**
 * Redis-backed sliding-window log using a sorted set per key.
 * Safe for horizontally scaled deployments when REDIS_URL is configured.
 */
export class RedisSlidingWindowStore implements RateLimitStore {
  private client: import("redis").RedisClientType | null = null;
  private readonly connectPromise: Promise<void>;

  constructor(private readonly redisUrl: string) {
    this.connectPromise = this.init();
  }

  private async init(): Promise<void> {
    const { createClient } = await import("redis");
    this.client = createClient({ url: this.redisUrl });
    this.client.on("error", () => {
      // Connection errors are handled per consume call; avoid crashing the process.
    });
    await this.client.connect();
  }

  private consumeScript = `
    local window_start = tonumber(ARGV[1]) - tonumber(ARGV[2])
    redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, window_start)
    local current = redis.call('ZCARD', KEYS[1])
    if current >= tonumber(ARGV[3]) then
      local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
      local reset_at = tonumber(oldest[2]) + tonumber(ARGV[2])
      return {0, current, reset_at}
    end
    redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
    redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]))
    return {1, tonumber(ARGV[3]) - current - 1, tonumber(ARGV[1]) + tonumber(ARGV[2])}
  `;

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitConsumeResult> {
    await this.connectPromise;
    if (!this.client?.isOpen) {
      throw new Error("Redis rate-limit client is not connected");
    }

    const now = Date.now();
    const member = `${now}:${randomBytes(8).toString("hex")}`;
    const result = (await this.client.eval(this.consumeScript, {
      keys: [key],
      arguments: [String(now), String(windowMs), String(limit), member],
    })) as [number, number, number];

    const [allowedFlag, secondValue, resetAt] = result;
    if (allowedFlag === 1) {
      return {
        allowed: true,
        limit,
        remaining: Math.max(0, secondValue),
        resetAt,
      };
    }

    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    return {
      allowed: false,
      limit,
      remaining: 0,
      resetAt,
      retryAfterSeconds,
    };
  }

  async close(): Promise<void> {
    await this.connectPromise;
    if (this.client?.isOpen) {
      await this.client.quit();
    }
  }
}

/**
 * Circuit-broken wrapper that prefers Redis but falls back to a bounded
 * in-memory store when Redis is unreachable. Emits degraded readiness metrics
 * via the optional `onDegraded` callback.
 */
export class FallbackRateLimitStore implements RateLimitStore {
  private readonly memory: MemorySlidingWindowStore;
  private readonly redis: RedisSlidingWindowStore | null;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;
  private degraded = false;

  constructor(
    redisUrl: string | undefined,
    options: {
      now?: () => number;
      maxKeys?: number;
      pruneIntervalMs?: number;
      failureThreshold?: number;
      cooldownMs?: number;
      onDegraded?: (degraded: boolean) => void;
    } = {},
  ) {
    this.memory = new MemorySlidingWindowStore(options.now, {
      maxKeys: options.maxKeys,
      pruneIntervalMs: options.pruneIntervalMs,
    });
    this.redis = redisUrl ? new RedisSlidingWindowStore(redisUrl) : null;
    this.failureThreshold = options.failureThreshold ?? 3;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.onDegraded = options.onDegraded;
  }

  private readonly onDegraded?: (degraded: boolean) => void;

  private setDegraded(value: boolean): void {
    if (this.degraded === value) {
      return;
    }
    this.degraded = value;
    this.onDegraded?.(value);
  }

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitConsumeResult> {
    if (!this.redis) {
      return this.memory.consume(key, limit, windowMs);
    }

    const now = Date.now();
    if (now < this.circuitOpenUntil) {
      return this.memory.consume(key, limit, windowMs);
    }

    try {
      const result = await this.redis.consume(key, limit, windowMs);
      this.consecutiveFailures = 0;
      this.setDegraded(false);
      return result;
    } catch {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= this.failureThreshold) {
        this.circuitOpenUntil = now + this.cooldownMs;
        this.setDegraded(true);
      }
      return this.memory.consume(key, limit, windowMs);
    }
  }

  async close(): Promise<void> {
    await this.redis?.close();
  }
}
