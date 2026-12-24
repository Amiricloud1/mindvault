import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const queryMock = vi.fn();
const releaseMock = vi.fn();
const connectMock = vi.fn();
const endMock = vi.fn();

vi.mock('../db/pool', () => ({
  pool: {
    query: (...args: unknown[]) => queryMock(...args),
    connect: (...args: unknown[]) => connectMock(...args),
    end: (...args: unknown[]) => endMock(...args),
  },
}));

import {
  computeBackoffMs,
  MAX_RETRIES,
  runRetryTick,
  startRetryPendingWorker,
  stopRetryPendingWorker,
} from './retryPendingWorker';

function makeClient(rows: unknown[]) {
  return {
    query: vi.fn().mockResolvedValue({ rows }),
    release: releaseMock,
  };
}

describe('retryPendingWorker', () => {
  beforeEach(() => {
    queryMock.mockReset();
    releaseMock.mockReset();
    connectMock.mockReset();
    endMock.mockReset();
  });

  afterEach(async () => {
    await stopRetryPendingWorker();
  });

  it('computes jittered exponential backoff within bounds', () => {
    const base = computeBackoffMs(1, { baseMs: 1000, maxMs: 60000, jitterRatio: 0.2, random: () => 0.5 });
    expect(base).toBe(1000);

    const second = computeBackoffMs(2, { baseMs: 1000, maxMs: 60000, jitterRatio: 0.2, random: () => 0.5 });
    expect(second).toBe(2000);

    const capped = computeBackoffMs(20, { baseMs: 1000, maxMs: 60000, jitterRatio: 0.2, random: () => 0.5 });
    expect(capped).toBe(60000);

    const low = computeBackoffMs(3, { baseMs: 1000, maxMs: 60000, jitterRatio: 0.2, random: () => 0 });
    const high = computeBackoffMs(3, { baseMs: 1000, maxMs: 60000, jitterRatio: 0.2, random: () => 1 });
    expect(low).toBeLessThan(high);
    expect(low).toBeGreaterThanOrEqual(3200);
    expect(high).toBeLessThanOrEqual(4800);
  });

  it('claims rows with FOR UPDATE SKIP LOCKED so concurrent ticks do not overlap', async () => {
    const client = makeClient([]);
    connectMock.mockResolvedValue(client);

    await runRetryTick();

    expect(connectMock).toHaveBeenCalledTimes(1);
    const claimSql = String(client.query.mock.calls[0][0]);
    expect(claimSql).toMatch(/FOR UPDATE SKIP LOCKED/i);
    expect(claimSql).toMatch(/next_retry_at/i);
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it('dead-letters items that exceed MAX_RETRIES with a structured error code', async () => {
    const row = {
      id: 'reg-1',
      retry_count: MAX_RETRIES,
      attempts: MAX_RETRIES,
    };
    const client = makeClient([row]);
    connectMock.mockResolvedValue(client);

    const submit = vi.fn().mockRejectedValue(new Error('rpc timeout'));

    await runRetryTick({ submit });

    const updateCall = client.query.mock.calls.find(([sql]) =>
      /UPDATE/i.test(String(sql)) && /failed/i.test(String(sql)),
    );
    expect(updateCall).toBeDefined();
    expect(String(updateCall![0])).toMatch(/last_error_code/i);
    expect(submit).not.toHaveBeenCalled();
  });

  it('schedules a backoff retry when an attempt fails below MAX_RETRIES', async () => {
    const row = { id: 'reg-2', retry_count: 0, attempts: 0 };
    const client = makeClient([row]);
    connectMock.mockResolvedValue(client);

    const submit = vi.fn().mockRejectedValue(new Error('rpc timeout'));

    await runRetryTick({ submit });

    expect(submit).toHaveBeenCalledTimes(1);
    const updateCall = client.query.mock.calls.find(([sql]) =>
      /UPDATE/i.test(String(sql)) && /next_retry_at/i.test(String(sql)),
    );
    expect(updateCall).toBeDefined();
  });

  it('drains an active tick before shutdown completes', async () => {
    let resolveTick: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      resolveTick = resolve;
    });

    const client = makeClient([]);
    client.query.mockImplementation(async () => {
      await pending;
      return { rows: [] };
    });
    connectMock.mockResolvedValue(client);

    startRetryPendingWorker({ intervalMs: 10_000 });

    const stopPromise = stopRetryPendingWorker();
    let stopped = false;
    stopPromise.then(() => {
      stopped = true;
    });

    await Promise.resolve();
    expect(stopped).toBe(false);

    resolveTick?.();
    await stopPromise;
    expect(stopped).toBe(true);
  });
});
