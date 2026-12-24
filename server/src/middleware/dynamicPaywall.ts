import type { Request, Response, NextFunction } from "express";
import { paymentMiddleware } from "@x402/express";
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { resources } from "../db/schema.js";
import type { RoutesConfig } from "@x402/core/server";
import { getLogger } from "../lib/logger.js";
import { network, sharedX402ResourceServer } from "../lib/x402.js";
import { getResource } from "../services/registryClient.js";
import { getOnChainPrice, normalizeUsdcPrice } from "../lib/stellarRegistry.js";
import { stroopsToUsdc } from "../utils/usdc.js";

interface CacheEntry {
  mw: ReturnType<typeof paymentMiddleware>;
  expiresAt: number;
  resourceId: string;
}

const CACHE_TTL_MS = 60_000; // 1 minute
const CACHE_MAX_ENTRIES = 500;

// Bounded LRU/TTL cache of middleware instances keyed by (resourceId, price, creatorWallet).
// Map preserves insertion order, so the first key is the least-recently-used entry.
const middlewareCache = new Map<string, CacheEntry>();

let cacheHits = 0;
let cacheMisses = 0;
let cacheEvictions = 0;

/** Snapshot of paywall cache counters for metrics exposure. */
export function getPaywallCacheStats(): {
  hits: number;
  misses: number;
  evictions: number;
  size: number;
} {
  return {
    hits: cacheHits,
    misses: cacheMisses,
    evictions: cacheEvictions,
    size: middlewareCache.size,
  };
}

/**
 * Proactively invalidate all cached middleware entries for a resource.
 * Call after price, ownership, or listing mutations so the next request
 * rebuilds the paywall immediately instead of waiting for the TTL.
 */
export function invalidatePaywallCache(resourceId: string): void {
  for (const [key, entry] of middlewareCache) {
    if (entry.resourceId === resourceId) {
      middlewareCache.delete(key);
    }
  }
}

/** Test helper — clear cached payment middleware instances between test cases. */
export function __resetDynamicPaywallCache(): void {
  middlewareCache.clear();
  cacheHits = 0;
  cacheMisses = 0;
  cacheEvictions = 0;
}

function evictIfNeeded(): void {
  while (middlewareCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = middlewareCache.keys().next().value;
    if (oldestKey === undefined) break;
    middlewareCache.delete(oldestKey);
    cacheEvictions++;
  }
}

/**
 * Detect a circuit-breaker open error surfaced by registryClient so the
 * paywall can fail fast with 503 + Retry-After instead of a generic error.
 */
function getCircuitRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const e = err as { code?: string; retryAfterMs?: number; cause?: unknown };
  if (e.code === "CIRCUIT_OPEN" && typeof e.retryAfterMs === "number") {
    return e.retryAfterMs;
  }
  if (e.cause) return getCircuitRetryAfterMs(e.cause);
  return null;
}

export async function dynamicPaywall(req: Request, res: Response, next: NextFunction) {
  // Resumed downloads validated by downloadTokenAuth bypass the x402 paywall
  // so interrupted buyers can finish streaming without repaying (#356).
  if ((req as any).downloadToken && (req as any).resource) {
    next();
    return;
  }

  const resourceId = req.params.id as string;

  const resource = await db
    .select()
    .from(resources)
    .where(eq(resources.id, resourceId))
    .then((rows) => rows[0] ?? null);

  if (!resource) {
    res.status(404).json({ error: "Resource not found" });
    return;
  }

  if (!resource.listed) {
    res.status(404).json({ error: "Resource not listed" });
    return;
  }

  // Validate the DB price against the on-chain registry before serving a 402.
  // If they disagree we refuse the request rather than charge the wrong amount.
  let onChainPrice: string;
  let onChainCreator: string;
  try {
    const onChain = await getOnChainPrice(resourceId);
    onChainPrice = onChain.price;
    onChainCreator = onChain.creator;
  } catch (err) {
    const retryAfterMs = getCircuitRetryAfterMs(err);
    if (retryAfterMs !== null) {
      const retryAfterSec = Math.max(1, Math.ceil(retryAfterMs / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(503).json({
        error: "circuit_open",
        message: "Upstream registry temporarily unavailable. Please retry shortly.",
        resourceId,
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    const cause =
      err instanceof Error && err.cause instanceof Error ? err.cause.message : undefined;
    getLogger().error(
      {
        event: "paywall_chain_lookup_failed",
        resourceId,
        error: message,
        cause,
      },
      "on-chain price lookup failed",
    );
    res.status(503).json({
      error: "chain_unavailable",
      message: "Unable to verify resource price. Please try again later.",
      resourceId,
    });
    return;
  }

  const dbPriceNormalized = normalizeUsdcPrice(resource.price);
  if (dbPriceNormalized !== onChainPrice) {
    getLogger().warn(
      {
        event: "paywall_price_mismatch",
        resourceId,
        dbPrice: resource.price,
        chainPrice: onChainPrice,
        publisherWallet: resource.walletAddress,
        onChainCreator,
      },
      "price mismatch between database and on-chain registry",
    );
    res.status(409).json({
      error: "price_mismatch",
      message:
        "Resource price is temporarily unavailable due to a configuration issue. Please try again later.",
      resourceId,
    });
    return;
  }

  // Attach resource to request for the delivery handler
  (req as any).resource = resource;

  // Try to get on-chain price if resource is registered
  let finalPrice = resource.price;
  if (resource.onchainStatus === "registered") {
    try {
      const onchainResource = await getResource(resourceId);
      if (onchainResource) {
        // Convert from stroops (7 decimals) to USDC string using exact integer arithmetic
        const onchainPriceUsdc = stroopsToUsdc(BigInt(onchainResource.price));
        finalPrice = onchainPriceUsdc;
      }
    } catch (error) {
      const retryAfterMs = getCircuitRetryAfterMs(error);
      if (retryAfterMs !== null) {
        const retryAfterSec = Math.max(1, Math.ceil(retryAfterMs / 1000));
        res.setHeader("Retry-After", String(retryAfterSec));
        res.status(503).json({
          error: "circuit_open",
          message: "Upstream registry temporarily unavailable. Please retry shortly.",
          resourceId,
          retryAfterSeconds: retryAfterSec,
        });
        return;
      }
      getLogger().warn(
        { event: "paywall_onchain_price_fallback", resourceId, err: error },
        "failed to fetch on-chain price; using database price",
      );
      // Fall back to database price
    }
  }

  // Check cache keyed by (resourceId, price, creatorWallet)
  const cacheKey = `${resourceId}:${finalPrice}:${resource.walletAddress}`;
  const cached = middlewareCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    cacheHits++;
    // Refresh LRU position by re-inserting at the end
    middlewareCache.delete(cacheKey);
    middlewareCache.set(cacheKey, cached);
    return cached.mw(req, res, next);
  }
  cacheMisses++;
  if (cached) {
    // Expired entry — drop it before rebuilding
    middlewareCache.delete(cacheKey);
  }

  // Build route config for this specific resource
  const routePath = `GET /resources/${resourceId}`;
  const routes: RoutesConfig = {
    [routePath]: {
      accepts: {
        scheme: "exact" as const,
        network,
        payTo: resource.walletAddress,
        price: finalPrice,
      },
      description: resource.title,
    },
  };

  const mw = paymentMiddleware(routes, sharedX402ResourceServer);

  // Enforce the entry cap before inserting the new middleware
  evictIfNeeded();

  // Cache it with the final price key
  middlewareCache.set(cacheKey, {
    mw,
    expiresAt: Date.now() + CACHE_TTL_MS,
    resourceId,
  });

  return mw(req, res, next);
}
