import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock the Soroban RPC client so we can control latency and failures.
const rpcMock = {
  getLedgerEntries: vi.fn(),
  simulateTransaction: vi.fn(),
};

vi.mock('@stellar/stellar-sdk', async () => {
  const actual = await vi.importActual<any>('@stellar/stellar-sdk');
  return {
    ...actual,
    SorobanRpc: {
      ...actual.SorobanRpc,
      Server: vi.fn().mockImplementation(() => rpcMock),
    },
  };
});

import {
  RegistryClient,
  registryClient,
  resetRegistryClientState,
  getCircuitBreakerState,
  registryRpcMetrics,
} from './registryClient';

describe('registryClient single-flight, TTL cache and circuit breaker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rpcMock.getLedgerEntries.mockReset();
    rpcMock.simulateTransaction.mockReset();
    resetRegistryClientState();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('coalesces 100 concurrent count() calls into a single RPC call', async () => {
    rpcMock.getLedgerEntries.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ entries: [{ val: { u32: () => 42 } }] }), 10),
        ),
    );

    const calls = Array.from({ length: 100 }, () => registryClient.count());
    await vi.advanceTimersByTimeAsync(20);
    const results = await Promise.all(calls);

    expect(results.every((r) => r === 42)).toBe(true);
    expect(rpcMock.getLedgerEntries).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent getResource() lookups for the same id', async () => {
    rpcMock.getLedgerEntries.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ entries: [{ val: { u32: () => 7 } }] }), 10),
        ),
    );

    const calls = Array.from({ length: 100 }, () => registryClient.getResource('res-1'));
    await vi.advanceTimersByTimeAsync(20);
    await Promise.all(calls);

    expect(rpcMock.getLedgerEntries).toHaveBeenCalledTimes(1);
  });

  it('serves repeated reads from the TTL cache', async () => {
    rpcMock.getLedgerEntries.mockResolvedValue({ entries: [{ val: { u32: () => 5 } }] });

    await registryClient.count();
    await registryClient.count();
    await registryClient.count();

    expect(rpcMock.getLedgerEntries).toHaveBeenCalledTimes(1);

    // Advance past the TTL and confirm a fresh RPC call is made.
    await vi.advanceTimersByTimeAsync(60_000);
    await registryClient.count();
    expect(rpcMock.getLedgerEntries).toHaveBeenCalledTimes(2);
  });

  it('trips the circuit breaker after repeated failures and recovers on a half-open probe', async () => {
    rpcMock.getLedgerEntries.mockRejectedValue(new Error('rpc down'));

    // Drive enough failures to open the breaker.
    for (let i = 0; i < 5; i++) {
      await expect(registryClient.count()).rejects.toThrow();
    }

    expect(getCircuitBreakerState()).toBe('open');
    expect(registryRpcMetrics.circuitState.get()).toBe(1);

    // While open, calls fail fast without hitting the RPC.
    const before = rpcMock.getLedgerEntries.mock.calls.length;
    await expect(registryClient.count()).rejects.toMatchObject({ status: 503 });
    expect(rpcMock.getLedgerEntries.mock.calls.length).toBe(before);

    // Advance past the backoff window so the breaker moves to half-open.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getCircuitBreakerState()).toBe('half-open');

    // A successful probe closes the breaker.
    rpcMock.getLedgerEntries.mockResolvedValue({ entries: [{ val: { u32: () => 9 } }] });
    await expect(registryClient.count()).resolves.toBe(9);
    expect(getCircuitBreakerState()).toBe('closed');
    expect(registryRpcMetrics.circuitState.get()).toBe(0);
  });

  it('increments failure and success metric counters', async () => {
    const failuresBefore = registryRpcMetrics.rpcFailures.get();
    rpcMock.getLedgerEntries.mockRejectedValueOnce(new Error('boom'));
    await expect(registryClient.count()).rejects.toThrow();
    expect(registryRpcMetrics.rpcFailures.get()).toBe(failuresBefore + 1);

    const successesBefore = registryRpcMetrics.rpcSuccesses.get();
    rpcMock.getLedgerEntries.mockResolvedValueOnce({ entries: [{ val: { u32: () => 1 } }] });
    await registryClient.count();
    expect(registryRpcMetrics.rpcSuccesses.get()).toBe(successesBefore + 1);
  });
});
