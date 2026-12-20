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
