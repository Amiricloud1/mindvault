import { randomBytes } from "node:crypto";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { createTtlCache } from "./ttlCache.js";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

interface ChallengeEntry {
  walletAddress: string;
  challenge: string;
}

const challengeStore = createTtlCache<ChallengeEntry>({
  defaultTtlMs: CHALLENGE_TTL_MS,
  cacheName: "wallet_challenges",
});

/** Issue a single-use Stellar wallet ownership challenge for registration. */
export function issueWalletChallenge(walletAddress: string): {
  challenge: string;
  expiresAt: string;
} {
  if (!StrKey.isValidEd25519PublicKey(walletAddress)) {
    throw new Error("Invalid Stellar public key");
  }

  const nonce = randomBytes(24).toString("hex");
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
  const challenge = `mindvault:register:${walletAddress}:${nonce}:${expiresAt}`;

  challengeStore.set(challenge, { walletAddress, challenge });
  return { challenge, expiresAt };
}

/**
 * Verify and consume a single-use Stellar wallet ownership signature.
 * Accepts base64- or hex-encoded Ed25519 signatures over the UTF-8 challenge.
 */
export function verifyAndConsumeWalletChallenge(params: {
  walletAddress: string;
  challenge: string;
  signature: string;
}): { ok: true } | { ok: false; error: string } {
  const { walletAddress, challenge, signature } = params;

  if (!StrKey.isValidEd25519PublicKey(walletAddress)) {
    return { ok: false, error: "Invalid Stellar wallet address" };
  }

  const entry = challengeStore.get(challenge);
  if (!entry || entry.walletAddress !== walletAddress) {
    return { ok: false, error: "Invalid or expired wallet challenge" };
  }

  let signatureBytes: Buffer;
  const trimmed = signature.trim();
  if (/^[0-9a-fA-F]{128}$/.test(trimmed)) {
    signatureBytes = Buffer.from(trimmed, "hex");
  } else {
    signatureBytes = Buffer.from(trimmed, "base64");
  }

  if (signatureBytes.length !== 64) {
    return { ok: false, error: "Invalid Stellar signature encoding" };
  }

  try {
    const keypair = Keypair.fromPublicKey(walletAddress);
    const valid = keypair.verify(Buffer.from(challenge, "utf8"), signatureBytes);
    if (!valid) {
      return { ok: false, error: "Wallet ownership signature verification failed" };
    }
  } catch {
    return { ok: false, error: "Wallet ownership signature verification failed" };
  }

  challengeStore.delete(challenge);
  return { ok: true };
}

export function clearWalletChallenges(): void {
  challengeStore.clear();
}
