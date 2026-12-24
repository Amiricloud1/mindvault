import { and, eq, lte, or, isNull, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { resources } from "../db/schema.js";
import {
  NETWORK_PASSPHRASE,
  registryClient,
  registryKeypair,
  resourceExists,
} from "../services/registryClient.js";
import { getLogger } from "../lib/logger.js";
import { usdcToStroops } from "../utils/usdc.js";

const WORKER_INTERVAL_MS = 60_000;
const MAX_RETRY_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 30 * 60_000;
const CLAIM_BATCH_SIZE = 25;

let intervalHandle: ReturnType<typeof setInterval> | null = null;
let stopped = false;
let activeTick: Promise<void> | null = null;

function runTick(): void {
  if (stopped || activeTick) return;
  const run = tick().finally(() => {
    if (activeTick === run) {
      activeTick = null;
    }
  });
  activeTick = run;
}

export function startRetryPendingWorker(): void {
  if (intervalHandle) return;
  stopped = false;
  getLogger().info(
    { event: "retry_worker_start", intervalMs: WORKER_INTERVAL_MS },
    "starting retry-pending worker",
  );

  runTick();
  intervalHandle = setInterval(runTick, WORKER_INTERVAL_MS);
  intervalHandle.unref?.();
}

export async function stopRetryPendingWorker(): Promise<void> {
  stopped = true;
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
  if (activeTick) {
    await activeTick;
  }
}

export function computeBackoffMs(attempt: number, random: () => number = Math.random): number {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, attempt - 1));
  const jitter = exp * 0.2 * (random() * 2 - 1);
  return Math.max(0, Math.round(exp + jitter));
}

function errorCodeFor(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/timeout|timed out/i.test(message)) return "RPC_TIMEOUT";
  if (/network|fetch|econn|socket/i.test(message)) return "RPC_NETWORK_ERROR";
  if (/simulate|transaction/i.test(message)) return "TX_SUBMISSION_FAILED";
  return "REGISTRATION_RETRY_FAILED";
}

async function tick(): Promise<void> {
  try {
    const claimed = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(resources)
        .where(
          and(
            eq(resources.onchainStatus, "pending"),
            or(isNull(resources.nextRetryAt), lte(resources.nextRetryAt, sql`NOW()`)),
          ),
        )
        .orderBy(resources.nextRetryAt)
        .limit(CLAIM_BATCH_SIZE)
        .for("update", { skipLocked: true });

      if (rows.length === 0) return rows;

      const now = new Date();
      const leaseUntil = new Date(now.getTime() + WORKER_INTERVAL_MS);
      await tx
        .update(resources)
        .set({ nextRetryAt: leaseUntil })
        .where(sql`${resources.id} IN (${sql.join(rows.map((r) => sql`${r.id}`), sql`, `)})`);

      return rows;
    });

    if (claimed.length === 0) return;

    getLogger().info(
      { event: "retry_worker_tick", stuckCount: claimed.length },
      "claimed stuck resources to retry",
    );

    for (const resource of claimed) {
      if (stopped) break;
      await retryResource(resource);
    }
  } catch (err) {
    getLogger().error({ event: "retry_worker_tick_error", err }, "retry worker tick failed");
  }
}

async function retryResource(resource: typeof resources.$inferSelect): Promise<void> {
  const log = getLogger().child({ resourceId: resource.id });
  const attempts = (resource.retryCount ?? 0) + 1;

  try {
    const exists = await resourceExists(resource.id);
    if (exists) {
      log.info(
        { event: "retry_already_registered" },
        "resource already registered on-chain; updating DB",
      );
      await db
        .update(resources)
        .set({ onchainStatus: "registered", retryCount: attempts, lastErrorCode: null })
        .where(eq(resources.id, resource.id));
      return;
    }

    if (attempts > MAX_RETRY_ATTEMPTS) {
      log.warn(
        { event: "retry_exhausted", attempts: attempts - 1 },
        "max retry attempts exhausted; marking as failed",
      );
      await db
        .update(resources)
        .set({
          onchainStatus: "failed",
          retryCount: attempts,
          lastErrorCode: "MAX_RETRIES_EXCEEDED",
        })
        .where(eq(resources.id, resource.id));
      return;
    }

    log.info(
      { event: "retry_attempt", attempt: attempts, maxAttempts: MAX_RETRY_ATTEMPTS },
      "re-attempting on-chain registration",
    );

    const priceStroops = usdcToStroops(resource.price.trim());
    const metadata = JSON.stringify({
      title: resource.title,
      description: resource.description ?? "",
      contentHash: resource.contentHash,
    });

    const tx = await registryClient.register({
      creator: registryKeypair.publicKey(),
      id: resource.id,
      price: priceStroops,
      metadata,
      tags: [],
    });

    const { Transaction } = await import("@stellar/stellar-sdk");
    const sent = await tx.signAndSend({
      signTransaction: async (xdr: string) => {
        const stellarTx = new Transaction(xdr, NETWORK_PASSPHRASE);
        stellarTx.sign(registryKeypair);
        return { signedTxXdr: stellarTx.toXDR() };
      },
    });
    const txHash = sent?.sendTransactionResponse?.hash ?? "";

    await db
      .update(resources)
      .set({
        onchainStatus: "registered",
        retryCount: attempts,
        lastErrorCode: null,
        ...(txHash ? { onchainTxHash: txHash } : {}),
      })
      .where(eq(resources.id, resource.id));

    log.info(
      { event: "retry_success", txHash: txHash || undefined },
      "on-chain registration retry succeeded",
    );
  } catch (err: any) {
    const code = errorCodeFor(err);
    log.error(
      { event: "retry_error", err: err?.message ?? String(err), code },
      "on-chain registration retry failed",
    );

    if (attempts >= MAX_RETRY_ATTEMPTS) {
      log.warn(
        { event: "retry_exhausted_on_error", attempts, code },
        "max retry attempts exhausted after error; marking as failed",
      );
      await db
        .update(resources)
        .set({
          onchainStatus: "failed",
          retryCount: attempts,
          lastErrorCode: code,
        })
        .where(eq(resources.id, resource.id));
      return;
    }

    const backoffMs = computeBackoffMs(attempts);
    await db
      .update(resources)
      .set({
        retryCount: attempts,
        lastErrorCode: code,
        nextRetryAt: new Date(Date.now() + backoffMs),
      })
      .where(eq(resources.id, resource.id));
  }
}
