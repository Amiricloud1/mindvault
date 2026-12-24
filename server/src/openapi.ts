import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../db/client';
import { payments } from '../db/schema';
import { eq } from 'drizzle-orm';
import { createHash, createPublicKey, verify as cryptoVerify, KeyObject } from 'crypto';
import { logger } from '../lib/logger';

const router = Router();

const SIGNATURE_ALG = 'ed25519';

/**
 * Canonical JSON serialization: keys sorted lexicographically, no whitespace.
 * Deterministic across runtimes so signatures can be verified offline.
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalize).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(obj[k])).join(',') + '}';
}

export interface ReceiptPayload {
  paymentId: string;
  resourceId: string;
  payer: string;
  recipient: string;
  amountStroops: string;
  txHash: string;
  settledAt: string;
}

export interface SignedReceipt extends ReceiptPayload {
  signature: string;
  signerPublicKey: string;
  signatureAlg: string;
}

function getSigningKey(): { privateKey: KeyObject; publicKey: KeyObject } {
  const raw = process.env.PLATFORM_SIGNING_KEY;
  if (!raw) {
    throw new Error('PLATFORM_SIGNING_KEY is not configured');
  }
  // Accept either a PEM private key or a base64-encoded 32-byte seed.
  if (raw.includes('BEGIN')) {
    const privateKey = createPrivateKeyFromPem(raw);
    const publicKey = createPublicKey(privateKey);
    return { privateKey, publicKey };
  }
  const seed = Buffer.from(raw, 'base64');
  const privateKey = createPrivateKeyFromSeed(seed);
  const publicKey = createPublicKey(privateKey);
  return { privateKey, publicKey };
}

function createPrivateKeyFromPem(pem: string): KeyObject {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createPrivateKey } = require('crypto');
  return createPrivateKey(pem);
}

function createPrivateKeyFromSeed(seed: Buffer): KeyObject {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createPrivateKey } = require('crypto');
  // PKCS#8 wrapper for a raw Ed25519 seed.
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  const der = Buffer.concat([prefix, seed]);
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

function signPayload(payload: ReceiptPayload): { signature: string; signerPublicKey: string } {
  const { privateKey, publicKey } = getSigningKey();
  const message = Buffer.from(canonicalize(payload), 'utf8');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { sign } = require('crypto');
  const sig = sign(null, message, privateKey);
  const pubDer = publicKey.export({ format: 'der', type: 'spki' });
  return {
    signature: sig.toString('base64'),
    signerPublicKey: pubDer.toString('base64'),
  };
}

/**
 * Offline verification helper. Verifies that the signature is valid for the
 * canonicalized receipt fields and that no field has been tampered with.
 */
export function verifyReceipt(receipt: SignedReceipt): boolean {
  try {
    const { signature, signerPublicKey, signatureAlg, ...payload } = receipt;
    if (signatureAlg !== SIGNATURE_ALG) return false;
    const pubDer = Buffer.from(signerPublicKey, 'base64');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { createPublicKey, verify } = require('crypto');
    const publicKey = createPublicKey({ key: pubDer, format: 'der', type: 'spki' });
    const message = Buffer.from(canonicalize(payload), 'utf8');
    const sig = Buffer.from(signature, 'base64');
    return verify(null, message, publicKey, sig);
  } catch {
    return false;
  }
}

const verifyReceiptSchema = z.object({
  paymentId: z.string(),
  resourceId: z.string(),
  payer: z.string(),
  recipient: z.string(),
  amountStroops: z.string(),
  txHash: z.string(),
  settledAt: z.string(),
  signature: z.string(),
  signerPublicKey: z.string(),
  signatureAlg: z.string(),
});

router.get('/:id/receipt', async (req: Request, res: Response) => {
  try {
    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, req.params.id))
      .limit(1);

    if (!payment) {
      return res.status(404).json({ error: 'Payment not found' });
    }
    // ── Publishers ──────────────────────────────────────────────────────────
    "/publishers/challenge": {
      get: {
        tags: ["Publishers"],
        summary: "Issue a Stellar wallet ownership challenge",
        operationId: "getPublisherWalletChallenge",
        parameters: [
          {
            name: "walletAddress",
            in: "query",
            required: true,
            schema: { type: "string" },
            description: "Stellar wallet address to verify",
          },
        ],
        responses: {
          "200": {
            description: "Challenge issued",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    challenge: { type: "string" },
                    expiresAt: { type: "string", format: "date-time" },
                  },
                },
              },
            },
          },
          "400": {
            description: "Invalid wallet address",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/publishers": {
      post: {
        tags: ["Publishers"],
        summary: "Register a new publisher",
        operationId: "registerPublisher",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/PublisherRegisterRequest" },
            },
          },
        },
        responses: {
          "201": {
            description: "Publisher created — API key shown once",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/PublisherRegisterResponse" },
              },
            },
          },
          "400": {
            description: "Validation error",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
          "409": {
            description: "Email already registered",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/publishers/wallet/{address}": {
      get: {
        tags: ["Publishers"],
        summary: "Look up publisher by wallet address",
        operationId: "getPublisherByWallet",
        parameters: [
          {
            name: "address",
            in: "path",
            required: true,
            schema: { type: "string" },
            description: "Stellar wallet address",
          },
        ],
        responses: {
          "200": {
            description: "Publisher found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Publisher" } } },
          },
          "404": {
            description: "Not found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/publishers/me": {
      get: {
        tags: ["Publishers"],
        summary: "Get own publisher profile",
        operationId: "getMyProfile",
        security: [{ ApiKeyAuth: [] }],
        responses: {
          "200": {
            description: "Own profile",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Publisher" } } },
          },
          "401": {
            description: "Missing or invalid API key",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/publishers/me/api-key/rotate": {
      post: {
        tags: ["Publishers"],
        summary: "Rotate own publisher API key",
        operationId: "rotateMyApiKey",
        security: [{ ApiKeyAuth: [] }],
        responses: {
          "200": {
            description: "New API key issued",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    apiKey: { type: "string" },
                    rotatedAt: { type: "string", format: "date-time" },
                  },
                },
              },
            },
          },
          "401": {
            description: "Missing or invalid API key",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/publishers/me/api-key/revoke": {
      post: {
        tags: ["Publishers"],
        summary: "Revoke own publisher API key",
        operationId: "revokeMyApiKey",
        security: [{ ApiKeyAuth: [] }],
        responses: {
          "200": {
            description: "API key revoked",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    revoked: { type: "boolean" },
                    revokedAt: { type: "string", format: "date-time" },
                  },
                },
              },
            },
          },
          "401": {
            description: "Missing or invalid API key",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/publishers/me/resources": {
      get: {
        tags: ["Publishers"],
        summary: "List own resources",
        operationId: "getMyResources",
        security: [{ ApiKeyAuth: [] }],
        responses: {
          "200": {
            description: "Array of resources",
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/Resource" } },
              },
            },
          },
          "401": {
            description: "Unauthorized",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/publishers/me/analytics": {
      get: {
        tags: ["Publishers"],
        summary: "Earnings and stats for own resources",
        operationId: "getMyAnalytics",
        security: [{ ApiKeyAuth: [] }],
        responses: {
          "200": {
            description: "Analytics summary",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    summary: {
                      type: "object",
                      properties: {
                        totalEarned: { type: "string" },
                        currency: { type: "string" },
                        totalSales: { type: "integer" },
                        totalResources: { type: "integer" },
                        listedResources: { type: "integer" },
                        verification: {
                          type: "object",
                          properties: {
                            verified: { type: "integer" },
                            rejected: { type: "integer" },
                            pending: { type: "integer" },
                          },
                        },
                      },
                    },
                    resources: { type: "array", items: { $ref: "#/components/schemas/Resource" } },
                  },
                },
              },
            },
          },
          "401": {
            description: "Unauthorized",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/publishers/leaderboard": {
      get: {
        tags: ["Publishers"],
        summary: "Public creator leaderboard sorted by earnings",
        operationId: "getLeaderboard",
        responses: {
          "200": {
            description: "Leaderboard array",
            content: {
              "application/json": {
                schema: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      name: { type: "string" },
                      walletAddress: { type: "string" },
                      joinedAt: { type: "string", format: "date-time" },
                      totalResources: { type: "integer" },
                      listedResources: { type: "integer" },
                      verifiedResources: { type: "integer" },
                      totalSales: { type: "integer" },
                      totalEarned: { type: "string" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },

    const payload: ReceiptPayload = {
      paymentId: payment.id,
      resourceId: payment.resourceId,
      payer: payment.payer,
      recipient: payment.recipient,
      amountStroops: String(payment.amountStroops),
      txHash: payment.txHash,
      settledAt: payment.settledAt instanceof Date
        ? payment.settledAt.toISOString()
        : String(payment.settledAt),
    };

    const { signature, signerPublicKey } = signPayload(payload);

    const receipt: SignedReceipt = {
      ...payload,
      signature,
      signerPublicKey,
      signatureAlg: SIGNATURE_ALG,
    };

    return res.json(receipt);
  } catch (err) {
    logger.error({ err }, 'Failed to generate payment receipt');
    return res.status(500).json({ error: 'Failed to generate receipt' });
  }
});

router.post('/receipts/verify', (req: Request, res: Response) => {
  const parsed = verifyReceiptSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ valid: false, error: 'Invalid receipt payload' });
  }
  const valid = verifyReceipt(parsed.data as SignedReceipt);
  return res.json({ valid });
});

export default router;
