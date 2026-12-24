/**
 * Storage API Routes — server-side only, all secrets stay on backend
 */

import { Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import {
  uploadFile,
  deleteFile,
  getFileUrl,
  testStorageConnection,
  resolveStorageConfig,
  type StorageConfig,
} from '../services/storage/index.js';
import { assertWorkspaceScopedKey, StorageKeyError } from '../services/storage/keys.js';
import { imageTypeOfBytes } from '../services/storage/imageBytes.js';
import { logSecurityEvent } from '../middleware/security.js';
import { requireLimit } from '../middleware/featureGating.js';
import { setTrustedGateWorkspaceId } from '../middleware/gateWorkspace.js';
import { usageFnForLimit } from '../services/billing/usageResolvers.js';
import { getServiceClient } from '../supabase.js';
import { isGlobalAdmin } from '../middleware/adminBypass.js';
import { authorizeWorkspaceAccess, requirePlatformAdmin, serverConfigOf } from '../lib/workspaceAuth.js';

export const storageRouter = Router();

// Max upload size enforced at route level
const MAX_UPLOAD_SIZE = 50 * 1024 * 1024; // 50MB

// ─── Auth / Authorization ────────────────────────────────────────
//
// Identity is derived from the first-party session cookie
// (server/lib/workspaceAuth.ts) and workspace membership is verified
// server-side before the service-role client (which bypasses RLS) is ever
// used.
//
// There is no internal server-to-server caller of these HTTP routes — in-process
// callers (conversation attachments, recordings, AI file ingestion) import the
// storage service directly.

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type StorageAuth = { userId: string; isAdmin: boolean; role: string | null };

/**
 * Resolves the caller from the session cookie and verifies membership of
 * `workspaceId`. Writes the response and returns null when the caller is
 * rejected. Never echoes tokens or internal details back to the client.
 */
async function authorizeStorageAccess(
  req: Parameters<Parameters<typeof storageRouter.post>[1]>[0],
  res: Parameters<Parameters<typeof storageRouter.post>[1]>[1],
  _config: ServerConfig,
  workspaceId: string,
  opts: { ownerOrAdmin?: boolean } = {},
): Promise<StorageAuth | null> {
  if (!UUID_RE.test(workspaceId)) {
    res.status(400).json({ error: 'Invalid workspaceId' });
    return null;
  }
  return authorizeWorkspaceAccess(req, res, workspaceId, { manage: opts.ownerOrAdmin });
}

/**
 * Membership alone is not enough when the object key is client-supplied: it
 * must name one file under the caller's own workspace prefix. The rule itself
 * is the storage service's (services/storage/keys.ts), which checks it again.
 */
function workspaceKeyError(workspaceId: string, fileKey: unknown): string | null {
  try {
    assertWorkspaceScopedKey(workspaceId, fileKey);
    return null;
  } catch (err) {
    return err instanceof StorageKeyError ? err.message : 'Invalid file key';
  }
}

/** What this route stores: the pictures its one caller, a channel's bot avatar, may be. */
const UPLOAD_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/**
 * POST /api/storage/upload
 * Upload a picture (base64 JSON) through the resolved storage provider.
 *
 * The key names where it goes, a stored file included, so this takes what a
 * delete takes: the owner or an admin. A CDN serves an object by its key's
 * ending, so the type and the ending both come from the bytes; the answer's
 * `fileKey` and `url` are the ones stored.
 */
storageRouter.post('/upload', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const { workspaceId, fileKey, data } = req.body;
    if (!workspaceId || !fileKey || !data) {
      return res.status(400).json({ error: 'workspaceId, fileKey, and data (base64) are required' });
    }

    const auth = await authorizeStorageAccess(req, res, config, workspaceId, { ownerOrAdmin: true });
    if (!auth) return;

    // Validate file key (traversal + workspace-prefix scoping)
    const keyError = workspaceKeyError(workspaceId, fileKey);
    if (keyError) return res.status(400).json({ error: keyError });

    const buffer = Buffer.from(data, 'base64');
    if (buffer.length > MAX_UPLOAD_SIZE) {
      return res.status(413).json({ error: `File too large (max ${MAX_UPLOAD_SIZE / 1024 / 1024}MB)` });
    }
    const image = imageTypeOfBytes(buffer);
    if (!image || !UPLOAD_IMAGE_MIMES.has(image.mime)) {
      return res.status(415).json({ success: false, error: 'unsupported_image_type' });
    }

    // ── storage_mb cap enforcement ──
    // Forward-correct only: counter reflects traffic since the canonical
    // producer trigger went live; existing workspaces may start undercounted
    // (accepted tradeoff — see docs/STORAGE_LIMIT_POLICY.md). Delegates
    // entirely to the shared resolver — no route-local storage math.
    // Evaluate the cap on the workspace authorized above, not raw body fields.
    setTrustedGateWorkspaceId(req, workspaceId);
    const limitMw = requireLimit('storage_mb', usageFnForLimit('storage_mb'));
    let proceeded = false;
    await limitMw(req, res, () => { proceeded = true; });
    if (!proceeded) return; // middleware already wrote 403/400

    const result = await uploadFile(config, {
      workspaceId,
      fileKey: `${String(fileKey).replace(/\.[^./]*$/, '')}.${image.ext}`,
      data: buffer,
      contentType: image.mime,
    });

    return res.status(result.success ? 200 : 500).json(result);
  } catch (err: unknown) {
    console.error('[storage] Upload error:', errMessage(err));
    return res.status(500).json({ success: false, error: 'Upload failed' });
  }
});

/**
 * POST /api/storage/delete
 * Delete a file from storage.
 */
storageRouter.post('/delete', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const { workspaceId, fileKey } = req.body;
    if (!workspaceId || !fileKey) {
      return res.status(400).json({ error: 'workspaceId and fileKey are required' });
    }

    // Destructive: require owner/admin (or global admin).
    const auth = await authorizeStorageAccess(req, res, config, workspaceId, { ownerOrAdmin: true });
    if (!auth) return;

    const keyError = workspaceKeyError(workspaceId, fileKey);
    if (keyError) return res.status(400).json({ error: keyError });

    const result = await deleteFile(config, workspaceId, fileKey);
    return res.json(result);
  } catch (err: unknown) {
    console.error('[storage] Delete error:', errMessage(err));
    return res.status(500).json({ success: false, error: 'Delete failed' });
  }
});

/**
 * GET /api/storage/url
 * Get public URL for a file.
 */
storageRouter.get('/url', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const workspaceId = req.query.workspaceId as string;
    const fileKey = req.query.fileKey as string;
    if (!workspaceId || !fileKey) {
      return res.status(400).json({ error: 'workspaceId and fileKey query params required' });
    }

    const auth = await authorizeStorageAccess(req, res, config, workspaceId);
    if (!auth) return;

    const keyError = workspaceKeyError(workspaceId, fileKey);
    if (keyError) return res.status(400).json({ error: keyError });

    const url = await getFileUrl(config, workspaceId, fileKey);
    return res.json({ url });
  } catch (err: unknown) {
    console.error('[storage] URL error:', errMessage(err));
    return res.status(500).json({ error: 'Failed to resolve file URL' });
  }
});

const testSchema = z.object({
  provider: z.string(),
  apiKey: z.string().optional(),
  storageZone: z.string().optional(),
  region: z.string().optional(),
  cdnUrl: z.string().optional(),
  accessKeyId: z.string().optional(),
  secretAccessKey: z.string().optional(),
  bucket: z.string().optional(),
  s3Region: z.string().optional(),
  endpoint: z.string().optional(),
});

/**
 * POST /api/storage/test
 * Test storage provider connection with real upload + delete.
 */
storageRouter.post('/test', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    // Accepts raw provider credentials and performs outbound requests —
    // platform-admin only. No workspace context, so membership does not apply.
    const adminId = await requirePlatformAdmin(req, res);
    if (!adminId) return;

    const parsed = testSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input' });
    }

    const result = await testStorageConnection(parsed.data as StorageConfig);
    return res.json(result);
  } catch (err: unknown) {
    console.error('[storage] Test error:', errMessage(err));
    return res.status(500).json({ success: false, error: 'Storage test failed' });
  }
});

/**
 * GET /api/storage/config/:workspaceId
 * Get resolved storage provider info (without secrets).
 */
storageRouter.get('/config/:workspaceId', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    // Exposes provider/bucket/CDN infrastructure metadata — owner/admin only.
    const auth = await authorizeStorageAccess(req, res, config, req.params.workspaceId, {
      ownerOrAdmin: true,
    });
    if (!auth) return;

    const storageConfig = await resolveStorageConfig(config, req.params.workspaceId);
    if (!storageConfig) {
      return res.json({ configured: false });
    }

    return res.json({
      configured: true,
      provider: storageConfig.provider,
      region: storageConfig.region || storageConfig.s3Region,
      bucket: storageConfig.bucket || storageConfig.storageZone,
      cdnUrl: storageConfig.cdnUrl,
      maxFileSizeMB: storageConfig.maxFileSizeMB || 50,
      // Never expose secrets
    });
  } catch (err: unknown) {
    console.error('[storage] Config error:', errMessage(err));
    return res.status(500).json({ error: 'Failed to resolve storage config' });
  }
});
