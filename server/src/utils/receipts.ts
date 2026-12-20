import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";

export const RECEIPT_SIGNATURE_ALG = "ed25519";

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
  signatureAlg: typeof RECEIPT_SIGNATURE_ALG;
}

export interface ReceiptVerificationResult {
  valid: boolean;
  reason?: string;
}

const RECEIPT_FIELDS: ReadonlyArray<keyof ReceiptPayload> = [
  "paymentId",
  "resourceId",
  "payer",
  "recipient",
  "amountStroops",
  "txHash",
  "settledAt",
];

/**
 * Produce a deterministic canonical JSON representation of the receipt fields.
 * Keys are emitted in a fixed order with no whitespace so that signing and
 * verification always operate over identical bytes.
 */
export function canonicalizeReceipt(payload: ReceiptPayload): string {
  const ordered: Record<string, string> = {};
  for (const field of RECEIPT_FIELDS) {
    const value = payload[field];
    if (typeof value !== "string") {
      throw new Error(`Receipt field "${field}" must be a string`);
    }
    ordered[field] = value;
  }
  return JSON.stringify(ordered);
}

function loadPrivateKey(privateKeyPem: string): KeyObject {
  return createPrivateKey(privateKeyPem);
}

function loadPublicKey(publicKeyPem: string): KeyObject {
  return createPublicKey(publicKeyPem);
}

/**
 * Sign a receipt payload with the platform Ed25519 private key.
 * Returns the canonical payload plus signature metadata.
 */
export function signReceipt(
  payload: ReceiptPayload,
  privateKeyPem: string,
): SignedReceipt {
  const canonical = canonicalizeReceipt(payload);
  const privateKey = loadPrivateKey(privateKeyPem);
  const signature = sign(null, Buffer.from(canonical, "utf8"), privateKey);
  const publicKey = createPublicKey(privateKey);
  const signerPublicKey = publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64");

  return {
    ...payload,
    signature: signature.toString("base64"),
    signerPublicKey,
    signatureAlg: RECEIPT_SIGNATURE_ALG,
  };
}

/**
 * Offline verification helper. Verifies the Ed25519 signature over the
 * canonicalized receipt fields. Any tampering with a field or the signature
 * causes verification to fail.
 */
export function verifyReceipt(
  receipt: SignedReceipt,
  publicKeyPem?: string,
): ReceiptVerificationResult {
  if (receipt.signatureAlg !== RECEIPT_SIGNATURE_ALG) {
    return { valid: false, reason: "Unsupported signature algorithm" };
  }
  if (typeof receipt.signature !== "string" || receipt.signature.length === 0) {
    return { valid: false, reason: "Missing signature" };
  }

  let canonical: string;
  try {
    canonical = canonicalizeReceipt(receipt);
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : "Invalid receipt payload",
    };
  }

  let publicKey: KeyObject;
  try {
    if (publicKeyPem) {
      publicKey = loadPublicKey(publicKeyPem);
    } else if (typeof receipt.signerPublicKey === "string" && receipt.signerPublicKey.length > 0) {
      publicKey = createPublicKey({
        key: Buffer.from(receipt.signerPublicKey, "base64"),
        format: "der",
        type: "spki",
      });
    } else {
      return { valid: false, reason: "Missing signer public key" };
    }
  } catch {
    return { valid: false, reason: "Invalid signer public key" };
  }

  try {
    const ok = verify(
      null,
      Buffer.from(canonical, "utf8"),
      publicKey,
      Buffer.from(receipt.signature, "base64"),
    );
    return ok ? { valid: true } : { valid: false, reason: "Signature verification failed" };
  } catch {
    return { valid: false, reason: "Signature verification failed" };
  }
}
