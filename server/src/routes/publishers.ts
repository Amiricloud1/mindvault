import { Router, type Router as RouterType } from "express";
import { apiKeyAuth } from "../middleware/apiKeyAuth.js";
import { validate } from "../middleware/validate.js";
import { publisherRegisterSchema } from "../schemas/requests.js";
import {
  registerPublisher,
  getPublisherResources,
  rotatePublisherApiKey,
  revokePublisherApiKey,
} from "../services/publisherService.js";
import {
  getPublisherAnalytics,
  getPublisherLeaderboard,
} from "../services/publisherAnalyticsService.js";
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { publishers } from "../db/schema.js";
import {
  issueWalletChallenge,
  verifyAndConsumeWalletChallenge,
} from "../lib/walletChallenge.js";

const router: RouterType = Router();

// GET /publishers/challenge — issue a single-use Stellar wallet ownership challenge
router.get("/publishers/challenge", (req, res) => {
  const walletAddress = req.query.walletAddress;
  if (typeof walletAddress !== "string" || !walletAddress.trim()) {
    res.status(400).json({ error: "walletAddress query parameter is required" });
    return;
  }

  try {
    const result = issueWalletChallenge(walletAddress.trim());
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message ?? "Invalid walletAddress" });
  }
});

// POST /publishers — register a new publisher (public, requires wallet signature challenge)
router.post("/publishers", validate(publisherRegisterSchema), async (req, res) => {
  const { name, email, walletAddress, challenge, signature } = req.body;
  const verified = verifyAndConsumeWalletChallenge({
    walletAddress,
    challenge,
    signature,
  });
  if (!verified.ok) {
    res.status(401).json({ error: verified.error });
    return;
  }

  try {
    const { publisher, apiKey } = await registerPublisher({ name, email, walletAddress });
    res.status(201).json({
      id: publisher.id,
      name: publisher.name,
      email: publisher.email,
      walletAddress: publisher.walletAddress,
      apiKey, // shown once — store it securely
      createdAt: publisher.createdAt,
    });
  } catch (err: any) {
    if (err.message?.includes("unique")) {
      res.status(409).json({ error: "Email already registered" });
      return;
    }
    throw err;
  }
});

// GET /publishers/wallet/:address — look up publisher by wallet (public, no email PII)
router.get("/publishers/wallet/:address", async (req, res) => {
  const address = req.params.address as string;
  const publisher = await db
    .select({
      id: publishers.id,
      name: publishers.name,
      walletAddress: publishers.walletAddress,
      createdAt: publishers.createdAt,
    })
    .from(publishers)
    .where(eq(publishers.walletAddress, address))
    .then((rows) => rows[0] ?? null);

  if (!publisher) {
    res.status(404).json({ error: "No publisher found for this wallet" });
    return;
  }

  res.json(publisher);
});

// GET /publishers/me — own profile (authenticated)
router.get("/publishers/me", apiKeyAuth, async (req, res) => {
  const pub = req.publisher!;
  res.json({
    id: pub.id,
    name: pub.name,
    email: pub.email,
    walletAddress: pub.walletAddress,
    createdAt: pub.createdAt,
  });
});

// POST /publishers/me/api-key/rotate — rotate own API key (authenticated)
router.post("/publishers/me/api-key/rotate", apiKeyAuth, async (req, res) => {
  const rotated = await rotatePublisherApiKey(req.publisher!.id);
  if (!rotated) {
    res.status(404).json({ error: "Publisher not found" });
    return;
  }
  res.json(rotated);
});

// POST /publishers/me/api-key/revoke — revoke own API key (authenticated)
router.post("/publishers/me/api-key/revoke", apiKeyAuth, async (req, res) => {
  const revoked = await revokePublisherApiKey(req.publisher!.id);
  if (!revoked) {
    res.status(404).json({ error: "Publisher not found" });
    return;
  }
  res.json(revoked);
});

// GET /publishers/me/resources — own resources (authenticated)
router.get("/publishers/me/resources", apiKeyAuth, async (req, res) => {
  const resources = await getPublisherResources(req.publisher!.id);
  res.json(resources);
});

// GET /publishers/me/analytics — earnings and stats (authenticated)
router.get("/publishers/me/analytics", apiKeyAuth, async (req, res) => {
  const analytics = await getPublisherAnalytics({
    id: req.publisher!.id,
    walletAddress: req.publisher!.walletAddress,
  });

  res.json(analytics);
});

// GET /publishers/leaderboard — public creator leaderboard
router.get("/publishers/leaderboard", async (_req, res) => {
  const leaderboard = await getPublisherLeaderboard();
  res.json(leaderboard);
});

export default router;
