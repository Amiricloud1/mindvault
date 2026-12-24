import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  MemorySlidingWindowStore,
  RedisSlidingWindowStore,
  createRateLimitStore,
} from './stores';

describe('MemorySlidingWindowStore', () => {
  let store: MemorySlidingWindowStore;

  beforeEach(() => {
    store = new MemorySlidingWindowStore({ maxKeys: 3, windowMs: 1000 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows requests under the limit and reports accurate Retry-After', async () => {
    const now = 1_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const first = await store.increment('ip:1', 2, 1000);
    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(1);

    const second = await store.increment('ip:1', 2, 1000);
    expect(second.allowed).toBe(true);
    expect(second.remaining).toBe(0);

    const third = await store.increment('ip:1', 2, 1000);
    expect(third.allowed).toBe(false);
    expect(third.retryAfter).toBeGreaterThan(0);
    expect(third.retryAfter).toBeLessThanOrEqual(1);
  });

  it('prunes expired keys and enforces the max-key cap', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    await store.increment('ip:1', 5, 1000);
    await store.increment('ip:2', 5, 1000);
    await store.increment('ip:3', 5, 1000);
    await store.increment('ip:4', 5, 1000);

    expect(store.size()).toBeLessThanOrEqual(3);

    vi.advanceTimersByTime(2000);
    store.prune();
    expect(store.size()).toBe(0);
  });
});

describe('RedisSlidingWindowStore', () => {
  it('falls back to memory when Redis is unreachable', async () => {
    const fallback = new MemorySlidingWindowStore({ maxKeys: 10, windowMs: 1000 });
    const redis = new RedisSlidingWindowStore({
      url: 'redis://127.0.0.1:1',
      fallback,
      onDegraded: vi.fn(),
    });

    const result = await redis.increment('ip:1', 2, 1000);
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(1);
  });
});

describe('createRateLimitStore', () => {
  it('returns a memory store when REDIS_URL is not configured', () => {
    const store = createRateLimitStore({ redisUrl: undefined });
    expect(store).toBeInstanceOf(MemorySlidingWindowStore);
  });
});
