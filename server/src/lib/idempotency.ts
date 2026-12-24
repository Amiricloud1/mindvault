import { and, eq, gt } from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { idempotencyKeys } from "../db/schema.js";

// Idempotency support for publish (issues #114, #344).
// Records are persisted in Postgres so retries and concurrent requests behave
// consistently across server restarts and multiple instances.

export interface IdempotentResult {
  status: number;
  body: unknown;
}

export type IdempotencyRecord =
  | { inProgress: true }
  | { inProgress: false; result: IdempotentResult };

export interface IdempotencyStore {
  get(key: string): Promise<IdempotencyRecord | undefined>;
  set(key: string, record: IdempotencyRecord): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

// Keys are scoped per publisher so one publisher's key can't collide with or
// read another's result.
export function idempotencyCacheKey(publisherId: string, key: string): string {
  return `${publisherId}:${key}`;
}

function extractPublisherId(scopedKey: string): string {
  const idx = scopedKey.indexOf(":");
  return idx === -1 ? scopedKey : scopedKey.slice(0, idx);
}

const postgresStore: IdempotencyStore = {
  async get(key: string): Promise<IdempotencyRecord | undefined> {
    const now = new Date();
    const row = await db
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.key, key), gt(idempotencyKeys.expiresAt, now)))
      .then((rows) => rows[0] ?? null);

    if (!row) return undefined;
    if (row.inProgress) return { inProgress: true };
    return {
      inProgress: false,
      result: {
        status: row.status ?? 200,
        body: row.body,
      },
    };
  },

  async set(key: string, record: IdempotencyRecord): Promise<void> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.IDEMPOTENCY_TTL_MS);
    const publisherId = extractPublisherId(key);

    await db
      .insert(idempotencyKeys)
      .values({
        key,
        publisherId,
        inProgress: record.inProgress,
        status: record.inProgress ? null : record.result.status,
        body: record.inProgress ? null : (record.result.body as Record<string, unknown>),
        expiresAt,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: idempotencyKeys.key,
        set: {
          inProgress: record.inProgress,
          status: record.inProgress ? null : record.result.status,
          body: record.inProgress ? null : (record.result.body as Record<string, unknown>),
          expiresAt,
          updatedAt: now,
        },
      });
  },

  async delete(key: string): Promise<void> {
    await db.delete(idempotencyKeys).where(eq(idempotencyKeys.key, key));
  },

  async clear(): Promise<void> {
    await db.delete(idempotencyKeys);
  },
};

export function getIdempotencyStore(): IdempotencyStore {
  return postgresStore;
}
