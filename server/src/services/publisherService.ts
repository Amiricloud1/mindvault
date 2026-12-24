import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { publishers, resources } from "../db/schema.js";
import { generateApiKey, hashApiKey } from "../utils/crypto.js";

export async function registerPublisher(data: {
  name: string;
  email: string;
  walletAddress: string;
}) {
  const apiKey = generateApiKey();
  const apiKeyHash = hashApiKey(apiKey);

  const [publisher] = await db
    .insert(publishers)
    .values({
      name: data.name,
      email: data.email,
      walletAddress: data.walletAddress,
      apiKeyHash,
    })
    .returning();

  return { publisher, apiKey };
}

export async function getPublisherById(id: string) {
  return db
    .select()
    .from(publishers)
    .where(eq(publishers.id, id))
    .then((rows) => rows[0] ?? null);
}

export async function getPublisherResources(publisherId: string) {
  return db.select().from(resources).where(eq(resources.publisherId, publisherId));
}

export async function rotatePublisherApiKey(publisherId: string) {
  const apiKey = generateApiKey();
  const apiKeyHash = hashApiKey(apiKey);
  const rotatedAt = new Date();

  const [updated] = await db
    .update(publishers)
    .set({ apiKeyHash, apiKeyRevokedAt: null })
    .where(eq(publishers.id, publisherId))
    .returning();

  return updated ? { apiKey, rotatedAt } : null;
}

export async function revokePublisherApiKey(publisherId: string) {
  const revokedAt = new Date();
  const [updated] = await db
    .update(publishers)
    .set({ apiKeyRevokedAt: revokedAt })
    .where(eq(publishers.id, publisherId))
    .returning();

  return updated ? { revoked: true, revokedAt } : null;
}
