import { Router, type Router as RouterType } from "express";
import { eq, desc } from "drizzle-orm";
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { db } from "../db/client.js";
import { payments } from "../db/schema.js";
import { resolvePaymentStroops } from "../utils/usdc.js";

const router: RouterType = Router();

const SIGNATURE_ALG = "ed25519";

interface ReceiptPayload {
  paymentId: string;
  resourceId: string;
  payer: string;
  recipient: string;
  amountStroops: string;
  txHash: string;
  settledAt: string;
}

interface SignedReceipt extends ReceiptPayload {
  signature: string;
  signerPublicKey: string;
  signatureAlg: string;
}

function loadSigningKey(): KeyObject {
  const raw = process.env.RECEIPT_SIGNING_KEY;
  if (!raw) {
    throw new Error("RECEIPT_SIGNING_KEY is not configured");
  }
  // Accept either a PEM string or a base64-encoded 32-byte Ed25519 seed.
  if (raw.includes("BEGIN")) {
    return createPrivateKey(raw);
  }
  const seed = Buffer.from(raw, "base64");
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  return createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed]),
    format: "der",
    type: "pkcs8",
  });
}

function canonicalize(payload: ReceiptPayload): string {
  // Deterministic key ordering so signatures are reproducible across runtimes.
  return JSON.stringify({
    paymentId: payload.paymentId,
    resourceId: payload.resourceId,
    payer: payload.payer,
    recipient: payload.recipient,
    amountStroops: payload.amountStroops,
    txHash: payload.txHash,
    settledAt: payload.settledAt,
  });
}

function signReceipt(payload: ReceiptPayload): SignedReceipt {
  const privateKey = loadSigningKey();
  const publicKey = createPublicKey(privateKey);
  const signature = sign(null, Buffer.from(canonicalize(payload), "utf8"), privateKey);
  return {
    ...payload,
    signature: signature.toString("base64"),
    signerPublicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    signatureAlg: SIGNATURE_ALG,
  };
}

/**
 * Offline helper: verify a signed receipt's Ed25519 signature and payload integrity.
 * Returns true only when the signature is valid over the canonicalized fields.
 */
export function verifyReceipt(receipt: SignedReceipt): boolean {
  try {
    if (receipt.signatureAlg !== SIGNATURE_ALG) return false;
    const publicKey = createPublicKey({
      key: Buffer.from(receipt.signerPublicKey, "base64"),
      format: "der",
      type: "spki",
    });
    const payload: ReceiptPayload = {
      paymentId: receipt.paymentId,
      resourceId: receipt.resourceId,
      payer: receipt.payer,
      recipient: receipt.recipient,
      amountStroops: receipt.amountStroops,
      txHash: receipt.txHash,
      settledAt: receipt.settledAt,
    };
    return verify(
      null,
      Buffer.from(canonicalize(payload), "utf8"),
      publicKey,
      Buffer.from(receipt.signature, "base64"),
    );
  } catch {
    return false;
  }
}

// GET /payments/:id/receipt — signed payment receipt endpoint
router.get("/payments/:id/receipt", async (req, res) => {
  const id = req.params.id as string;
  const payment = await db
    .select({
      id: payments.id,
      resourceId: payments.resourceId,
      amount: payments.amount,
      amountStroops: payments.amountStroops,
      payerAddress: payments.payerAddress,
      recipientAddress: payments.recipientAddress,
      paidAt: payments.paidAt,
    })
    .from(payments)
    .where(eq(payments.id, id))
    .then((rows) => rows[0] ?? null);

  if (!payment) {
    res.status(404).json({ error: "Receipt not found" });
    return;
  }

  const payload: ReceiptPayload = {
    paymentId: payment.id,
    resourceId: payment.resourceId,
    payer: payment.payerAddress,
    recipient: payment.recipientAddress,
    amountStroops: resolvePaymentStroops(payment).toString(),
    txHash: (payment as { txHash?: string | null }).txHash ?? "",
    settledAt: payment.paidAt ? new Date(payment.paidAt).toISOString() : "",
  };

  const signed = signReceipt(payload);

  res.json({
    ...payment,
    amountStroops: payload.amountStroops,
    ...signed,
  });
});

// POST /payments/receipts/verify — verify a signed receipt
router.post("/payments/receipts/verify", (req, res) => {
  const receipt = req.body as SignedReceipt | undefined;
  if (!receipt || typeof receipt !== "object") {
    res.status(400).json({ valid: false, error: "Receipt payload required" });
    return;
  }
  const valid = verifyReceipt(receipt);
  res.json({ valid });
});

// GET /buyers/:address/payments — buyer payment history
router.get("/buyers/:address/payments", async (req, res) => {
  const address = req.params.address as string;
  const buyerPayments = await db
    .select({
      id: payments.id,
      resourceId: payments.resourceId,
      amount: payments.amount,
      amountStroops: payments.amountStroops,
      payerAddress: payments.payerAddress,
      recipientAddress: payments.recipientAddress,
      paidAt: payments.paidAt,
    })
    .from(payments)
    .where(eq(payments.payerAddress, address))
    .orderBy(desc(payments.paidAt));

  res.json(
    buyerPayments.map((payment) => ({
      ...payment,
      amountStroops: resolvePaymentStroops(payment).toString(),
    })),
  );
});

export default router;
