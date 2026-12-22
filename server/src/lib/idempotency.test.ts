import { describe, it, expect, beforeEach, vi } from "vitest";

type StoredRow = {
  key: string;
  publisherId: string;
  inProgress: boolean;
  status: number | null;
  body: unknown;
  expiresAt: Date;
};

const { rowsMap } = vi.hoisted(() => ({
  rowsMap: new Map<string, StoredRow>(),
}));

vi.mock("../config.js", () => ({ config: { IDEMPOTENCY_TTL_MS: 60_000 } }));

vi.mock("../db/schema.js", () => ({
  idempotencyKeys: {
    key: "idempotency_keys.key",
    expiresAt: "idempotency_keys.expires_at",
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: string, val: string) => ({ col, val, op: "eq" }),
  gt: (col: string, val: Date) => ({ col, val, op: "gt" }),
  and: (...conds: any[]) => ({ conds, op: "and" }),
}));

vi.mock("../db/client.js", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: (cond: any) => ({
          then: (cb: (rows: StoredRow[]) => any) => {
            const keyCond = cond?.conds?.find((c: any) => c.op === "eq");
            const gtCond = cond?.conds?.find((c: any) => c.op === "gt");
            const row = keyCond ? rowsMap.get(keyCond.val) : undefined;
            const valid = row && (!gtCond || row.expiresAt > gtCond.val);
            return Promise.resolve(cb(valid ? [row] : []));
          },
        }),
      }),
    }),
    insert: () => ({
      values: (vals: StoredRow) => ({
        onConflictDoUpdate: () => {
          rowsMap.set(vals.key, vals);
          return Promise.resolve();
        },
      }),
    }),
    delete: () => {
      const result = {
        where: (cond: any) => {
          if (cond?.op === "eq") {
            rowsMap.delete(cond.val);
          }
          return Promise.resolve();
        },
        then: (resolve: (v: unknown) => void) => {
          rowsMap.clear();
          resolve(undefined);
        },
      };
      return result;
    },
  },
}));

import { getIdempotencyStore, idempotencyCacheKey } from "./idempotency.js";

describe("idempotencyCacheKey", () => {
  it("scopes keys per publisher", () => {
    expect(idempotencyCacheKey("pub1", "abc")).toBe("pub1:abc");
    expect(idempotencyCacheKey("pub1", "abc")).not.toBe(idempotencyCacheKey("pub2", "abc"));
  });
});

describe("Postgres idempotency store", () => {
  beforeEach(async () => {
    await getIdempotencyStore().clear();
  });

  it("returns the original result on a repeat lookup", async () => {
    const store = getIdempotencyStore();
    const key = idempotencyCacheKey("pub1", "k1");

    await store.set(key, { inProgress: true });
    expect(await store.get(key)).toEqual({ inProgress: true });

    const result = { status: 201, body: { id: "r1", title: "Doc" } };
    await store.set(key, { inProgress: false, result });

    expect(await store.get(key)).toEqual({ inProgress: false, result });
  });

  it("isolates identical keys across different publishers", async () => {
    const store = getIdempotencyStore();
    await store.set(idempotencyCacheKey("pubA", "same"), {
      inProgress: false,
      result: { status: 201, body: { id: "A" } },
    });

    expect(await store.get(idempotencyCacheKey("pubB", "same"))).toBeUndefined();
  });

  it("allows releasing a key on failure", async () => {
    const store = getIdempotencyStore();
    const key = idempotencyCacheKey("pub3", "fail-key");

    await store.set(key, { inProgress: true });
    await store.delete(key);

    expect(await store.get(key)).toBeUndefined();
  });
});
