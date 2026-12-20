import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { Readable } from 'stream';
import { supabase } from '../lib/supabase';
import { db } from '../db';
import { resources } from '../db/schema';
import { eq } from 'drizzle-orm';
import { uploadGuards } from '../middleware/uploadGuards';
import { validateUpload } from '../lib/uploadValidation';

const router = Router();

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/**
 * Sniff the leading magic bytes of a buffer and return the detected MIME type,
 * or null when the payload does not match any supported signature.
 */
function sniffMimeType(header: Buffer): string | null {
  if (header.length >= 5 && header.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    header.length >= 4 &&
    header[0] === 0x50 &&
    header[1] === 0x4b &&
    (header[2] === 0x03 || header[2] === 0x05 || header[2] === 0x07) &&
    (header[3] === 0x04 || header[3] === 0x06 || header[3] === 0x08)
  ) {
    return 'application/zip';
  }
  // JSON: first non-whitespace byte must be '{' or '['
  for (let i = 0; i < header.length; i++) {
    const b = header[i];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    if (b === 0x7b || b === 0x5b) return 'application/json';
    break;
  }
  return null;
}

/**
 * Stream a request body through SHA-256 without buffering the whole payload
 * twice. Returns the digest, byte size, and the leading header bytes used for
 * magic-byte sniffing.
 */
async function hashStream(
  stream: Readable,
  maxBytes: number
): Promise<{ sha256: string; byteSize: number; header: Buffer }> {
  const hash = crypto.createHash('sha256');
  let byteSize = 0;
  const headerChunks: Buffer[] = [];
  let headerLen = 0;
  const HEADER_BYTES = 16;

  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    byteSize += buf.length;
    if (byteSize > maxBytes) {
      throw Object.assign(new Error('Payload too large'), { status: 413 });
    }
    hash.update(buf);
    if (headerLen < HEADER_BYTES) {
      const take = Math.min(HEADER_BYTES - headerLen, buf.length);
      headerChunks.push(buf.subarray(0, take));
      headerLen += take;
    }
  }

  return {
    sha256: hash.digest('hex'),
    byteSize,
    header: Buffer.concat(headerChunks),
  };
}

router.post('/resources', uploadGuards, async (req: Request, res: Response) => {
  try {
    const declaredType = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();

    // Buffer the request body once, then hash + sniff from the same buffer.
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_UPLOAD_BYTES) {
        return res.status(413).json({ error: 'Payload too large' });
      }
      chunks.push(buf);
    }
    const body = Buffer.concat(chunks);

    const sniffed = sniffMimeType(body.subarray(0, 16));
    if (!sniffed) {
      return res.status(415).json({ error: 'Unsupported Media Type' });
    }
    if (declaredType && declaredType !== 'application/octet-stream' && declaredType !== sniffed) {
      return res.status(415).json({ error: 'Unsupported Media Type' });
    }

    const validation = validateUpload({ mimeType: sniffed, byteSize: body.length });
    if (!validation.ok) {
      return res.status(validation.status ?? 415).json({ error: validation.error });
    }

    const contentSha256 = crypto.createHash('sha256').update(body).digest('hex');

    const objectPath = `resources/${contentSha256}`;
    const { error: storageError } = await supabase.storage
      .from('resources')
      .upload(objectPath, body, { contentType: sniffed, upsert: false });
    if (storageError) {
      return res.status(500).json({ error: storageError.message });
    }

    const [created] = await db
      .insert(resources)
      .values({
        mimeType: sniffed,
        byteSize: body.length,
        contentSha256,
        storagePath: objectPath,
      })
      .returning();

    return res.status(201).json({
      id: created.id,
      mimeType: created.mimeType,
      byteSize: created.byteSize,
      contentSha256: created.contentSha256,
    });
  } catch (err: any) {
    if (err?.status === 413) {
      return res.status(413).json({ error: 'Payload too large' });
    }
    return res.status(500).json({ error: 'Upload failed' });
  }
});

router.get('/resources/:id/meta', async (req: Request, res: Response) => {
  const { id } = req.params;
  const [row] = await db.select().from(resources).where(eq(resources.id, id)).limit(1);
  if (!row) {
    return res.status(404).json({ error: 'Not found' });
  }
  return res.json({
    id: row.id,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    contentSha256: row.contentSha256,
    storagePath: row.storagePath,
  });
});

export default router;
