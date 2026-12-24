import { describe, it, expect, beforeAll } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  canonicalizeReceiptPayload,
  signReceiptPayload,
  verifyReceiptSignature,
  type ReceiptPayload,
} from "./payments";

const samplePayload: ReceiptPayload = {
  paymentId: "pay_123",
  resourceId: "res_456",
  payer: "GPAYER1234567890",
  recipient: "GRECIPIENT0987654321",
  amountStroops: "10000000",
  txHash: "abc123def456",
  settledAt: "2024-01-01T00:00:00.000Z",
};

describe("signed payment receipts", () => {
  let keypair: Keypair;

  beforeAll(() => {
    keypair = Keypair.random();
  });

  it("produces a deterministic signature over canonicalized fields", () => {
    const canonical = canonicalizeReceiptPayload(samplePayload);
    const sig1 = signReceiptPayload(samplePayload, keypair);
    const sig2 = signReceiptPayload(samplePayload, keypair);
    expect(sig1).toBe(sig2);
    expect(canonical).toContain('"paymentId":"pay_123"');
  });

  it("round-trips signing and verification", () => {
    const signature = signReceiptPayload(samplePayload, keypair);
    const result = verifyReceiptSignature(
      samplePayload,
      signature,
      keypair.publicKey(),
    );
    expect(result.valid).toBe(true);
  });

  it("detects tampering with any receipt field", () => {
    const signature = signReceiptPayload(samplePayload, keypair);
    const tampered: ReceiptPayload = {
      ...samplePayload,
      amountStroops: "99999999",
    };
    const result = verifyReceiptSignature(
      tampered,
      signature,
      keypair.publicKey(),
    );
    expect(result.valid).toBe(false);
  });

  it("rejects a signature from a different signer", () => {
    const signature = signReceiptPayload(samplePayload, keypair);
    const other = Keypair.random();
    const result = verifyReceiptSignature(
      samplePayload,
      signature,
      other.publicKey(),
    );
    expect(result.valid).toBe(false);
  });
});
