import { describe, it, expect, vi, afterEach } from "vitest";
import { MemorySlidingWindowStore, RedisSlidingWindowStore, createRateLimitStore } from "./stores.js";

describe("MemorySlidingWindowStore", () => {
  it("allows requests up to the limit within the window", async () => {
    const now = 1_000_000;
    const store = new MemorySlidingWindowStore(() => now);
    const limit = 3;
    const windowMs = 60_000;

    for (let i = 0; i < limit; i++) {
      const result = await store.consume("user:1", limit, windowMs);
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(limit - i - 1);
    }

    const blocked = await store.consume("user:1", limit, windowMs);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("smooths fixed-window boundary bursts", async () => {
    let now = 0;
    const store = new MemorySlidingWindowStore(() => now);
    const limit = 5;
    const windowMs = 60_000;

    // Fill the limit just before a fixed-window rollover (t = 59s).
    now = 59_000;
    for (let i = 0; i < limit; i++) {
      expect((await store.consume("ip:1", limit, windowMs)).allowed).toBe(true);
    }

    // At the next second a fixed window would allow another full burst.
    now = 60_000;
    const blocked = await store.consume("ip:1", limit, windowMs);
    expect(blocked.allowed).toBe(false);

    // Once the oldest events fall out of the sliding window, traffic resumes.
    now = 120_001;
    expect((await store.consume("ip:1", limit, windowMs)).allowed).toBe(true);
  });

  it("tracks keys independently", async () => {
    const store = new MemorySlidingWindowStore();
    const limit = 2;
    const windowMs = 60_000;

    expect((await store.consume("a", limit, windowMs)).allowed).toBe(true);
    expect((await store.consume("a", limit, windowMs)).allowed).toBe(true);
    expect((await store.consume("a", limit, windowMs)).allowed).toBe(false);
    expect((await store.consume("b", limit, windowMs)).allowed).toBe(true);
  });

  it("expires old timestamps as the window slides", async () => {
    let now = 0;
    const store = new MemorySlidingWindowStore(() => now);
    const limit = 2;
    const windowMs = 10_000;

    expect((await store.consume("k", limit, windowMs)).allowed).toBe(true);
    now = 5_000;
    expect((await store.consume("k", limit, windowMs)).allowed).toBe(true);
    expect((await store.consume("k", limit, windowMs)).allowed).toBe(false);

    now = 10_001;
    expect((await store.consume("k", limit, windowMs)).allowed).toBe(true);
  });

  it("prunes expired keys and enforces a hard cap on tracked keys", async () => {
    let now = 0;
    const store = new MemorySlidingWindowStore(() => now, { maxKeys: 2, pruneIntervalMs: 0 });
    const windowMs = 10_000;

    await store.consume("k1", 1, windowMs);
    await store.consume("k2", 1, windowMs);
    await store.consume("k3", 1, windowMs);

    expect(store.size()).toBeLessThanOrEqual(2);

    // Advance past the window so all keys are stale and get pruned.
    now = 20_000;
    store.prune();
    expect(store.size()).toBe(0);
  });

  it("reports accurate Retry-After seconds when blocked", async () => {
    let now = 0;
    const store = new MemorySlidingWindowStore(() => now);
    const limit = 1;
    const windowMs = 30_000;

    expect((await store.consume("r", limit, windowMs)).allowed).toBe(true);
    now = 10_000;
    const blocked = await store.consume("r", limit, windowMs);
    expect(blocked.allowed).toBe(false);
    // Oldest event at t=0 expires at t=30_000, so 20s remain.
    expect(blocked.retryAfterSeconds).toBe(20);
  });
});

describe("RedisSlidingWindowStore", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeFakeRedis() {
    const evalMock = vi.fn();
    return {
      eval: evalMock,
      quit: vi.fn().mockResolvedValue(undefined),
      on: vi.fn(),
    };
  }

  it("delegates consume to the Lua script and parses the result", async () => {
    const redis = makeFakeRedis();
    redis.eval.mockResolvedValue([1, 2, 0]);
    const store = new RedisSlidingWindowStore(redis as never, { keyPrefix: "rl:" });

    const result = await store.consume("ip:1", 5, 60_000);
    expect(result).toEqual({ allowed: true, remaining: 2, retryAfterSeconds: 0 });
    expect(redis.eval).toHaveBeenCalledTimes(1);
    const [script, numKeys, key] = redis.eval.mock.calls[0];
    expect(typeof script).toBe("string");
    expect(numKeys).toBe(1);
    expect(key).toBe("rl:ip:1");
  });

  it("returns accurate Retry-After when the Lua script blocks", async () => {
    const redis = makeFakeRedis();
    redis.eval.mockResolvedValue([0, 0, 12]);
    const store = new RedisSlidingWindowStore(redis as never);

    const result = await store.consume("wallet:1", 1, 60_000);
    expect(result).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 12 });
  });

  it("falls back to the bounded memory store when Redis is unreachable", async () => {
    const redis = makeFakeRedis();
    redis.eval.mockRejectedValue(new Error("ECONNREFUSED"));
    const fallback = new MemorySlidingWindowStore(() => 0, { maxKeys: 10 });
    const store = new RedisSlidingWindowStore(redis as never, { fallback });

    const first = await store.consume("ip:2", 1, 60_000);
    expect(first.allowed).toBe(true);
    const second = await store.consume("ip:2", 1, 60_000);
    expect(second.allowed).toBe(false);
    expect(second.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe("createRateLimitStore", () => {
  it("returns a memory store when REDIS_URL is not configured", () => {
    const store = createRateLimitStore({ redisUrl: undefined });
    expect(store).toBeInstanceOf(MemorySlidingWindowStore);
  });
});
