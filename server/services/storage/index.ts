/**
 * Storage Provider implementations — BunnyCDN, S3-compatible, local fallback
 * All operations run server-side only. Secrets never leave the backend.
 *
 * Two execution modes:
 *   1. Workspace-resolved   — uploadFile / downloadFile / deleteFile.
 *      Resolves the workspace's active attachment storage provider from
 *      provider_configs.
 *   2. Explicit-config      — uploadWithConfig / downloadWithConfig /
 *      deleteWithConfig. Caller passes a fully-resolved StorageConfig.
 *      Used by feature-scoped resolvers (e.g. privacy export storage).
 *      No allowed-types/MIME check is enforced here because the artifact
 *      shape is fixed by the caller (e.g. application/zip).
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { checkOutboundUrl } from '../../../shared/net/hostGuard.js';
import { assertOwnerScopedKey, assertSafeObjectKey, assertSafeStorageKey, isFolderLikeKey, isKnownLegacyStorageKey, LEGACY_USER_AVATAR_PATTERN, ownerRoot, StorageKeyError, type StorageOwner } from './keys.js';
import { providerRequest, readBytes, readErrorText, readText } from './providerRequest.js';
import { withOwnerWriteLease } from './writerLease.js';
import {
  readStoragePool, readinessAtStake, replicaEntries, persistReplicaSync, markReplicaDirty, markReplicationUncertain,
} from './pool.js';

export type { StorageOwner };

export interface StorageConfig {
  provider: string;
  // BunnyCDN
  apiKey?: string;
  storageZone?: string;
  region?: string;
  cdnUrl?: string;
  // S3-compatible
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket?: string;
  s3Region?: string;
  endpoint?: string;
  // Local
  localPath?: string;
  publicUrl?: string;
  // Limits
  maxFileSizeMB?: number;
  /**
   * Set when the endpoint came from a workspace (its privacy-export storage
   * override, services/privacy/storageResolver.ts) and not from the
   * platform. Its S3 requests never follow a redirect: an https endpoint that
   * answers 3xx could otherwise send the server to an address inside its own
   * network and hand the body back to the caller. And its answers are read
   * within the limits of `answerLimits`.
   */
  untrustedEndpoint?: boolean;
  /**
   * What is stored here is only ever read through the backend (privacy
   * exports), never linked to: the local disk needs no public_url for it.
   */
  privateOnly?: boolean;
}

/** The bytes a provider handler actually needs — never carries ownership context. */
export interface ProviderUploadRequest {
  fileKey: string;
  data: Buffer;
  contentType: string;
}

export interface UploadRequest extends ProviderUploadRequest {
  workspaceId: string;
  /**
   * Rarely needed: known legacy shapes (see ./keys.js's
   * isKnownLegacyStorageKey) already pass automatically. Set this only for
   * a one-off case that doesn't warrant a new shared pattern — never to
   * route around enforcement for a key shape a real caller will reuse.
   */
  allowLegacyKey?: boolean;
  /**
   * The files of a mail only, received or being written: a mail carries files
   * of every type, so a type outside ALLOWED_TYPES is kept too, stored as
   * `application/octet-stream` (its own type is the mail row's to remember).
   * So is a mail's SVG, which may hold scripts.
   */
  anyFileType?: boolean;
}

export interface OwnerUploadRequest extends ProviderUploadRequest {
  owner: StorageOwner;
  allowLegacyKey?: boolean;
  anyFileType?: boolean;
}

export interface StorageResult {
  success: boolean;
  url?: string;
  fileKey?: string;
  error?: string;
  /** HTTP status of a failed provider call, when there was one (e.g. 403 for a refused credential). */
  httpStatus?: number;
  /** The key names no object of this owner: asking again will not change the answer. */
  invalidKey?: boolean;
  /**
   * Per-replica outcome when the write was mirrored (see replicateUpload).
   * A failed mirror never fails the operation — the primary already holds
   * the object — but it is reported so an operator can re-sync.
   */
  mirrors?: MirrorOutcome[];
  /**
   * The vendor the upload was sent to (the primary resolved for the owner).
   * Set by uploadForOwner, so a caller can record where the object went.
   */
  provider?: string;
}

/** Result of mirroring one object to one replica vendor. */
export interface MirrorOutcome {
  provider: string;
  success: boolean;
  error?: string;
}

export interface ListResult {
  success: boolean;
  keys?: string[];
  /**
   * Opaque continuation token for a provider that supports true pagination
   * (currently only S3-compatible, via ListObjectsV2's continuation token).
   * `null` means the listing is complete. local/BunnyCDN always return the
   * complete result in one call (recursive walk on our side) and so always
   * report `null` here — see listWithConfig()'s doc comment.
   */
  nextCursor?: string | null;
  error?: string;
  /** HTTP status of a failed provider call, when there was one (e.g. 403 for a refused credential). */
  httpStatus?: number;
}

/**
 * Ownership enforcement for every owner-resolved operation (uploadForOwner /
 * downloadForOwner / deleteForOwner / getFileUrlForOwner, and — via the
 * workspace-only wrappers below — uploadFile / downloadFile /
 * downloadFileRange / deleteFile / getFileUrl).
 *
 * Fail closed: `fileKey` must be scoped to the given owner exactly
 * (`workspace/<id>/...`, `users/<id>/...`, or `platform/...`) — a
 * mismatched id, or a key under any other root (avatars/, branding/,
 * email-attachments/, etc.), is rejected here, in the service layer,
 * regardless of what a route-level validator already checked. This closes
 * the internal-caller loophole documented in
 * docs/STORAGE_ARCHITECTURE_AUDIT.md §1: route-level checks are
 * defense-in-depth, not the only guard.
 *
 * The one exception is a short, explicit, centrally-reviewed list of
 * pre-canonicalization key shapes (./keys.js's isKnownLegacyStorageKey for
 * workspace owners; LEGACY_USER_AVATAR_PATTERN for user owners) — this lets
 * the still-migrating producers (account avatar, workspace branding,
 * LiveKit recordings, pre-migration email attachment rows) keep working
 * without every one of their call sites carrying its own bypass. Legacy
 * keys still go through assertSafeStorageKey — traversal/injection
 * protection is never skipped, only the ownership-prefix requirement is.
 */
function enforceOwnerScope(owner: StorageOwner, fileKey: string, allowLegacyKey?: boolean): string | null {
  try {
    assertOwnerScopedKey(owner, fileKey);
    return null;
  } catch (err) {
    const autoLegacyOk =
      owner.kind === 'workspace'
        ? isKnownLegacyStorageKey(fileKey)
        : owner.kind === 'user' && LEGACY_USER_AVATAR_PATTERN.test(fileKey);
    if (allowLegacyKey || autoLegacyOk) {
      try {
        assertSafeObjectKey(fileKey);
        return null;
      } catch (err2) {
        return err2 instanceof StorageKeyError ? err2.message : 'Invalid file key';
      }
    }
    return err instanceof StorageKeyError ? err.message : 'Invalid file key';
  }
}

function enforceWorkspaceScope(workspaceId: string, fileKey: string, allowLegacyKey?: boolean): string | null {
  return enforceOwnerScope({ kind: 'workspace', workspaceId }, fileKey, allowLegacyKey);
}

/**
 * Fail-closed writability check for every workspace-owned write barrier
 * consumer (uploadForOwner, uploadWithConfigForOwner,
 * livekitProvider.ts's startRecording). A workspace-owned write may
 * proceed ONLY when the workspace row exists AND is explicitly
 * `status = 'active'` — every other outcome rejects the write:
 *
 *   - status === 'active'         -> true (write allowed)
 *   - status === 'deleting'       -> false
 *   - any other/unknown status    -> false
 *   - workspace row missing       -> false
 *   - DB error                    -> false
 *   - thrown exception            -> false
 *
 * Third corrective pass, P0: the prior `isWorkspaceDeleting()` asked the
 * wrong question. It returned `true` (reject) only when the row said
 * 'deleting', which meant a MISSING row resolved to `false` ("not
 * deleting" -> allowed) — exactly backwards for the race this guards
 * against. `admin_delete_workspace()` (server/services/workspaceDeletion/
 * worker.ts's db_cleanup step) hard-deletes the workspace row itself as
 * its LAST action, strictly after storage cleanup has already been
 * verified empty. A producer that started before deletion (a privacy
 * export mid-ZIP-build, say) and only reaches its write call AFTER that
 * row is gone would, under the old "missing -> allowed" semantics, sail
 * straight through and create `workspace/<alreadyDeletedId>/...` — an
 * orphan created after deletion had already fully completed, not before
 * it. Asking "is this workspace explicitly writable right now" instead of
 * "is it explicitly marked deleting" closes that gap: nothing about a
 * missing row, an error, or an unrecognized status is ever treated as
 * permission to write.
 */
export async function isWorkspaceWritable(serverConfig: ServerConfig, workspaceId: string): Promise<boolean> {
  try {
    const sb = getServiceClient(serverConfig);
    const { data, error } = await sb.from('workspaces').select('status').eq('id', workspaceId).maybeSingle();
    if (error || !data) return false;
    return (data as { status?: string }).status === 'active';
  } catch {
    return false;
  }
}

/**
 * User-level counterpart to isWorkspaceWritable() — third corrective pass,
 * P0: the prior code had NO write barrier at all for `users/<id>/...`
 * writes, so a user-subject privacy export (or a future user-owned
 * producer) that started before an account deletion began could still
 * write a new object after `user_deletion_jobs`' own final verification
 * pass had already confirmed the scope empty, or even after
 * `admin_delete_user` had hard-deleted the profile row. Uses the SAME
 * `user_deletion_jobs` lifecycle table server/services/userDeletion/
 * worker.ts already maintains as the single source of truth — not a
 * separate in-memory flag — so it's correct across process restarts and
 * multiple worker instances exactly like the workspace equivalent.
 *
 * Fails closed:
 *   - profile row missing        -> false
 *   - an ACTIVE user_deletion_jobs row exists for this user (status in
 *     collecting_workspaces/awaiting_workspace_deletions/purging_user)
 *                                 -> false
 *   - DB error on either lookup  -> false
 *   - thrown exception           -> false
 *   - otherwise                  -> true
 */
export async function isUserWritable(serverConfig: ServerConfig, userId: string): Promise<boolean> {
  try {
    const sb = getServiceClient(serverConfig);
    const [profileResult, activeJobResult] = await Promise.all([
      sb.from('profiles').select('id').eq('id', userId).maybeSingle(),
      sb
        .from('user_deletion_jobs')
        .select('id')
        .eq('user_id', userId)
        .in('status', ['collecting_workspaces', 'awaiting_workspace_deletions', 'purging_user'])
        .limit(1)
        .maybeSingle(),
    ]);
    if (profileResult.error || activeJobResult.error) return false;
    if (!profileResult.data) return false;
    if (activeJobResult.data) return false;
    return true;
  } catch {
    return false;
  }
}

// ─── Allowed file types ──────────────────────────────────────────

// No page, script or stylesheet: the public address of an object is opened in
// a browser, and no caller stores one as such.
const ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml',
  'application/pdf', 'text/plain', 'application/json',
  'video/mp4', 'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/aac',
  'application/zip', 'application/gzip',
  // AI Agent file ingestion (Pass E4-A/B)
  'text/markdown', 'text/x-markdown', 'application/x-markdown',
  'text/csv', 'application/csv', 'application/vnd.ms-excel',
]);

const UNTYPED_FILE = 'application/octet-stream';

const MAX_FILE_SIZE_DEFAULT = 50 * 1024 * 1024; // 50MB

function validateFile(req: OwnerUploadRequest, maxSizeMB?: number): string | null {
  const maxBytes = (maxSizeMB || 50) * 1024 * 1024;
  if (req.data.length > maxBytes) return `File too large (max ${maxSizeMB || 50}MB)`;
  if (!req.anyFileType && !ALLOWED_TYPES.has(req.contentType)) return `File type not allowed: ${req.contentType}`;
  return null;
}

/**
 * Fifth corrective pass, P0: `writerLease.ts`'s `hasActiveOwnerWriteLeases`
 * only trusts a lease as genuinely gone once a RECONCILIATION GRACE
 * PERIOD (600s) has passed beyond its nominal expiry — long enough to
 * guarantee the write that lease covered can no longer land bytes. That
 * guarantee is only real if every network provider call this module
 * makes has a HARD ceiling — without one, `fetch()` can hang past any
 * assumed bound on a stalled connection, and the whole reconciliation
 * argument collapses. Every provider PUT (s3Upload/bunnyUpload) races
 * against this timeout via AbortController; a call that exceeds it is
 * aborted and reported as a failed upload, never left to hang
 * indefinitely. 120s comfortably covers this project's MAX_FILE_SIZE
 * ceilings (see categoryPolicy.ts) even on a slow connection, with the
 * reconciliation grace period (600s) leaving ~5x headroom on top of that
 * for heartbeat-interval slack and DB round-trip latency.
 */
const PROVIDER_UPLOAD_TIMEOUT_MS = 120_000;

/** How long a provider may take for an answer other than an upload's, and how much of it is read. */
interface AnswerLimits {
  /** A delete, or one page of a listing. */
  metadataMs: number;
  listingBytes: number;
  downloadMs: number;
  /** A download whose caller states no length of its own (`maxBytes`). */
  downloadBytes: number;
}

const MB = 1024 * 1024;

/**
 * The platform's own storage: every call ends, and a file is read at whatever
 * length it was stored (recordings and database backups are long).
 */
const PLATFORM_ANSWERS: AnswerLimits = {
  metadataMs: 60_000, listingBytes: 256 * MB, downloadMs: 30 * 60_000, downloadBytes: Infinity,
};

/**
 * A storage a workspace runs itself (`untrustedEndpoint`): its answers are
 * whatever that host sends, and one process serves everyone, so they are read
 * up to what a real answer needs and no further.
 */
const WORKSPACE_ANSWERS: AnswerLimits = {
  metadataMs: 15_000, listingBytes: 8 * MB, downloadMs: 5 * 60_000, downloadBytes: 500 * MB,
};

function answerLimits(config: StorageConfig): AnswerLimits {
  return config.untrustedEndpoint ? WORKSPACE_ANSWERS : PLATFORM_ANSWERS;
}

/**
 * The URL of one object (or, for a listing, one folder) at a provider: always
 * `<base>/<key>`, with every character that means something else in a URL
 * (or that a parser drops) escaped, so it stays part of the name. Dot segments
 * cannot be escaped, a parser resolves them: the URL that will really be
 * requested is checked, whoever the caller is, so that a request never reaches
 * another object than the one whose key was checked.
 */
export function storageObjectUrl(base: string, key: string): string {
  const root = new URL(`${base}/`);
  const url = new URL(`${base}/${key.replace(/[^\w./~!$&'()*+,;=:@-]/gu, encodeURIComponent)}`);
  if (url.host !== root.host || decodedPath(url.pathname) !== `${decodedPath(root.pathname)}${key}`) {
    throw new StorageKeyError('Storage key does not name a single object');
  }
  return url.href;
}

function decodedPath(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join('/');
}

/** The same rule for the local provider: the file (or, for a listing, the folder) is `<base>/<key>`. */
function localObjectPath(config: StorageConfig, key: string): string {
  const base = path.resolve(config.localPath || '/tmp/storage');
  const segments = key.split('/').filter((segment) => segment !== '');
  const resolved = path.resolve(base, ...segments);
  if (resolved !== [base, ...segments].join(path.sep)) {
    throw new StorageKeyError('Storage key does not name a single object');
  }
  return resolved;
}

// ─── BunnyCDN Storage ────────────────────────────────────────────

async function bunnyUpload(config: StorageConfig, req: ProviderUploadRequest): Promise<StorageResult> {
  const regionPrefix = config.region && config.region !== 'de' ? `${config.region}.` : '';
  const baseUrl = `https://${regionPrefix}storage.bunnycdn.com/${config.storageZone}`;

  const failure = await providerRequest(storageObjectUrl(baseUrl, req.fileKey), {
    method: 'PUT',
    headers: {
      'AccessKey': config.apiKey!,
      'Content-Type': 'application/octet-stream',
    },
    // `Buffer` is accepted by fetch at runtime, but the ambient `BodyInit`
    // typing in this project only admits a concrete `ArrayBuffer` (not a
    // `Uint8Array<ArrayBufferLike>`). Copy the exact same bytes into a fresh
    // `ArrayBuffer` so the payload is byte-identical and the type checks.
    body: new Uint8Array(req.data).buffer,
  }, PROVIDER_UPLOAD_TIMEOUT_MS, (res) => (res.ok ? null : `BunnyCDN upload failed: ${`${res.status} ${res.statusText}`.trim()}`));

  if (failure) return { success: false, error: failure };

  // Same derivation as bunnyGetUrl() below, `publicBase()` included. Without
  // it an operator-typed `cdn_url` with no scheme produced a URL that is not
  // a URL, and the value a caller PERSISTED at upload time could differ from
  // the one derived for the same key at read time.
  const cdnBase = bunnyCdnBase(config);
  return { success: true, url: `${cdnBase}/${req.fileKey}`, fileKey: req.fileKey };
}

/** What a delete answered. */
function deleteOutcome(res: Response): StorageResult {
  return { success: res.ok, error: res.ok ? undefined : `Delete failed: ${res.statusText}`, httpStatus: res.ok ? undefined : res.status };
}

async function bunnyDelete(config: StorageConfig, fileKey: string): Promise<StorageResult> {
  // Bunny deletes a path ending in `/` recursively: a folder-like key (the
  // empty key included, which is the zone's root) is never sent, whoever
  // the caller is (routes, workers, replicas, stored keys read back).
  if (typeof fileKey !== 'string' || isFolderLikeKey(fileKey)) {
    return { success: false, error: 'Refusing to delete a folder: the key must name a file' };
  }
  const regionPrefix = config.region && config.region !== 'de' ? `${config.region}.` : '';
  const baseUrl = `https://${regionPrefix}storage.bunnycdn.com/${config.storageZone}`;

  return providerRequest(storageObjectUrl(baseUrl, fileKey), {
    method: 'DELETE',
    headers: { 'AccessKey': config.apiKey! },
  }, answerLimits(config).metadataMs, deleteOutcome);
}

/**
 * The public base a Bunny object is served from: the operator's pull zone
 * when one is configured, otherwise the storage zone's default hostname.
 *
 * Shared by the upload and the read path on purpose. They used to derive it
 * separately and only one of them normalized the scheme.
 */
function bunnyCdnBase(config: StorageConfig): string {
  return config.cdnUrl ? publicBase(config.cdnUrl) : `https://${config.storageZone}.b-cdn.net`;
}

function bunnyGetUrl(config: StorageConfig, fileKey: string): string {
  return `${bunnyCdnBase(config)}/${fileKey}`;
}

interface BunnyListEntry {
  ObjectName: string;
  IsDirectory: boolean;
}

/**
 * Bunny Storage's listing endpoint is per-directory only (one level, no
 * recursion, no continuation token) — so a full-prefix listing has to walk
 * subdirectories itself. Returns every object key under `prefix` in one
 * call; there is no cursor to hand back for this provider (see
 * listForOwner()'s doc comment for why that's an accepted limitation).
 */
async function bunnyList(config: StorageConfig, prefix: string): Promise<ListResult> {
  const regionPrefix = config.region && config.region !== 'de' ? `${config.region}.` : '';
  const baseUrl = `https://${regionPrefix}storage.bunnycdn.com/${config.storageZone}`;
  const keys: string[] = [];
  const dirsToWalk = [prefix.endsWith('/') ? prefix : `${prefix}/`];
  const MAX_DIRS = 5000; // guard against a pathological/looping directory structure
  let walked = 0;

  while (dirsToWalk.length > 0) {
    if (++walked > MAX_DIRS) {
      return { success: false, error: `bunnyList exceeded ${MAX_DIRS} directory walks under ${prefix}` };
    }
    const dir = dirsToWalk.shift()!;
    const { metadataMs, listingBytes } = answerLimits(config);
    let page: { ok: boolean; status: number; statusText: string; body: string | null };
    try {
      page = await providerRequest(storageObjectUrl(baseUrl, dir), {
        method: 'GET',
        headers: { AccessKey: config.apiKey!, Accept: 'application/json' },
      }, metadataMs, async (res) => ({
        ok: res.ok, status: res.status, statusText: res.statusText, body: res.ok ? await readText(res, listingBytes) : null,
      }));
    } catch (err) {
      return { success: false, error: `BunnyCDN list failed: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (!page.ok) {
      if (page.status === 404) continue; // empty/nonexistent directory — nothing under it
      return { success: false, error: `BunnyCDN list failed: ${page.status} ${page.statusText}`, httpStatus: page.status };
    }
    // An answer that is not a JSON array is a failure, never "empty": the
    // scope cleanup marks a scope verified empty on an empty listing.
    let entries: BunnyListEntry[] | null = null;
    try {
      entries = page.body === null ? null : JSON.parse(page.body) as BunnyListEntry[];
    } catch { /* not JSON: refused below */ }
    if (!Array.isArray(entries)) {
      return { success: false, error: `BunnyCDN list failed: unreadable listing for ${dir}` };
    }
    for (const entry of entries) {
      if (!entry || typeof entry.ObjectName !== 'string' || entry.ObjectName === '') {
        return { success: false, error: `BunnyCDN list failed: unreadable entry under ${dir}` };
      }
      const childPath = `${dir}${entry.ObjectName}`;
      if (entry.IsDirectory) dirsToWalk.push(`${childPath}/`);
      else keys.push(childPath);
    }
  }
  return { success: true, keys, nextCursor: null };
}

// ─── S3-Compatible Storage ───────────────────────────────────────

function getS3Endpoint(config: StorageConfig): string {
  if (config.endpoint) return config.endpoint;
  return `https://s3.${config.s3Region || 'us-east-1'}.amazonaws.com`;
}

/**
 * The base every object URL hangs off — endpoint plus bucket, EXCEPT when the
 * endpoint already carries the bucket.
 *
 * S3-compatible services accept two address styles: path style
 * (`https://s3.region.host/bucket/key`) and virtual-host style
 * (`https://bucket.s3.region.host/key`). ArvanCloud's own documentation shows
 * the virtual-host form, so an operator naturally pastes that into the
 * endpoint field — and if the driver then also prepends the bucket, every
 * object lands under a duplicated `bucket/` segment: the same file that is
 * `workspace/<id>/…` on every other provider becomes
 * `bucket/workspace/<id>/…` here. That breaks reads after a promotion and
 * hides the objects from every prefix-scoped check, owner deletion included.
 *
 * So the bucket is appended only when the endpoint does not already name it.
 */
function s3BucketBase(config: StorageConfig): string {
  const endpoint = getS3Endpoint(config);
  const bucket = config.bucket;
  if (!bucket) return endpoint;
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    const name = bucket.toLowerCase();
    if (host === name || host.startsWith(`${name}.`)) return endpoint;
  } catch {
    // An unparseable endpoint falls through to path style — the historical
    // behavior, and the only safe assumption when the host is unknown.
  }
  return `${endpoint}/${bucket}`;
}

/**
 * The redirect rule of every S3 request: a workspace's own endpoint
 * (`untrustedEndpoint`) is never followed to another address — a 3xx answer
 * fails the request like any other non-2xx — while the platform's own
 * storage keeps fetch's default.
 */
function s3RedirectPolicy(config: StorageConfig): Pick<RequestInit, 'redirect'> {
  return config.untrustedEndpoint ? { redirect: 'manual' } : {};
}

/**
 * A CDN/public base an operator typed without a scheme (`cdn.example.com`)
 * is not a URL — anything rendering it would treat it as a relative path.
 */
function publicBase(base: string): string {
  return /^https?:\/\//i.test(base) ? base : `https://${base}`;
}

/** RFC 3986 percent-encoding, as SigV4 requires (encodeURIComponent leaves !'()* bare). */
function sigV4Encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * SigV4 canonical query string: every name and value RFC 3986-encoded, then
 * sorted by name (and value). The server rebuilds this from the request it
 * receives, so the order the URL happened to be written in must not matter.
 * Signing `parsed.search` verbatim — the previous behaviour — only matched
 * when the parameters were already sorted, which ListObjectsV2's
 * `list-type, prefix, max-keys` is not: every S3 list was rejected with
 * 403 SignatureDoesNotMatch, and since workspace/account deletion lists each
 * storage scope before deleting, no deletion touching an S3 scope could finish.
 */
export function sigV4CanonicalQuery(search: string): string {
  const pairs: Array<[string, string]> = [];
  for (const [name, value] of new URLSearchParams(search)) pairs.push([sigV4Encode(name), sigV4Encode(value)]);
  pairs.sort(([an, av], [bn, bv]) => (an < bn ? -1 : an > bn ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  return pairs.map(([name, value]) => `${name}=${value}`).join('&');
}

/** SigV4 canonical URI for S3: each path segment encoded exactly once (S3 does not normalise paths). */
function sigV4CanonicalPath(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => {
      try {
        return sigV4Encode(decodeURIComponent(segment));
      } catch {
        return segment;
      }
    })
    .join('/');
}

/** Builds a query string exactly as it will be signed, so what is sent and what is signed cannot drift. */
function s3QueryString(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([name, value]) => `${sigV4Encode(name)}=${sigV4Encode(value)}`)
    .join('&');
}

export function signS3Request(
  method: string,
  url: string,
  config: StorageConfig,
  contentType?: string,
  body?: Buffer
): Record<string, string> {
  const now = new Date();
  const dateStr = now.toISOString().replace(/[:-]|\.\d{3}/g, '').slice(0, 8);
  const timeStr = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const region = config.s3Region || 'us-east-1';
  const parsed = new URL(url);

  const headers: Record<string, string> = {
    'Host': parsed.host,
    'x-amz-date': timeStr,
    'x-amz-content-sha256': body
      ? crypto.createHash('sha256').update(body).digest('hex')
      : 'UNSIGNED-PAYLOAD',
  };
  if (contentType) headers['Content-Type'] = contentType;

  // Simplified SigV4 — for production, use AWS SDK or a proper signing lib
  const credential = `${config.accessKeyId}/${dateStr}/${region}/s3/aws4_request`;
  const signedHeaders = Object.keys(headers).sort().join(';').toLowerCase();

  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map(k => `${k.toLowerCase()}:${headers[k]}`)
    .join('\n') + '\n';

  const canonicalRequest = [
    method,
    sigV4CanonicalPath(parsed.pathname),
    sigV4CanonicalQuery(parsed.search),
    canonicalHeaders,
    signedHeaders,
    headers['x-amz-content-sha256'],
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    timeStr,
    `${dateStr}/${region}/s3/aws4_request`,
    crypto.createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n');

  const kDate = crypto.createHmac('sha256', `AWS4${config.secretAccessKey}`).update(dateStr).digest();
  const kRegion = crypto.createHmac('sha256', kDate).update(region).digest();
  const kService = crypto.createHmac('sha256', kRegion).update('s3').digest();
  const kSigning = crypto.createHmac('sha256', kService).update('aws4_request').digest();
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  headers['Authorization'] = `AWS4-HMAC-SHA256 Credential=${credential}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return headers;
}

async function s3Upload(config: StorageConfig, req: ProviderUploadRequest): Promise<StorageResult> {
  const url = storageObjectUrl(s3BucketBase(config), req.fileKey);
  const headers = signS3Request('PUT', url, config, req.contentType, req.data);

  const failure = await providerRequest(url, {
    method: 'PUT',
    ...s3RedirectPolicy(config),
    headers: { ...headers, 'Content-Type': req.contentType },
    // Same as bunnyUpload: an `ArrayBuffer` holding the identical bytes that
    // were just signed above, purely to satisfy `BodyInit` typing.
    body: new Uint8Array(req.data).buffer,
  }, PROVIDER_UPLOAD_TIMEOUT_MS, async (res) => (res.ok ? null : `S3 upload failed: ${res.status} ${await readErrorText(res)}`));

  if (failure) return { success: false, error: failure };

  const publicUrl = config.cdnUrl
    ? `${publicBase(config.cdnUrl)}/${req.fileKey}`
    : `${s3BucketBase(config)}/${req.fileKey}`;

  return { success: true, url: publicUrl, fileKey: req.fileKey };
}

async function s3Delete(config: StorageConfig, fileKey: string): Promise<StorageResult> {
  const url = storageObjectUrl(s3BucketBase(config), fileKey);
  const headers = signS3Request('DELETE', url, config);

  return providerRequest(url, { method: 'DELETE', headers, ...s3RedirectPolicy(config) }, answerLimits(config).metadataMs, deleteOutcome);
}

function s3GetUrl(config: StorageConfig, fileKey: string): string {
  if (config.cdnUrl) return `${publicBase(config.cdnUrl)}/${fileKey}`;
  return `${s3BucketBase(config)}/${fileKey}`;
}

/**
 * R2's S3 host answers signed requests only, whatever the bucket's settings: a
 * link exists only over the bucket's own public address. Without one there is
 * no URL, which also keeps such an entry out of the primary slot
 * (describeUrlCapability).
 */
function r2GetUrl(config: StorageConfig, fileKey: string): string | null {
  return config.cdnUrl ? s3GetUrl(config, fileKey) : null;
}

/** Minimal ListObjectsV2 XML extraction — no XML parser dependency in this project, and the response shape is fixed/well-known enough for a targeted regex to be reliable. The values hold no "<" (XML writes it `&lt;`), so a tag that never closes is read once. */
function extractXmlTags(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}

async function s3List(config: StorageConfig, prefix: string, cursor?: string): Promise<ListResult> {
  const params: Record<string, string> = { 'list-type': '2', prefix, 'max-keys': '1000' };
  if (cursor) params['continuation-token'] = cursor;
  const url = `${s3BucketBase(config)}?${s3QueryString(params)}`;
  const headers = signS3Request('GET', url, config);

  const { metadataMs, listingBytes } = answerLimits(config);
  let page: ListResult | { xml: string };
  try {
    page = await providerRequest(url, { method: 'GET', headers, ...s3RedirectPolicy(config) }, metadataMs, async (res) => {
      if (!res.ok) return { success: false, error: `S3 list failed: ${res.status} ${await readErrorText(res)}`, httpStatus: res.status };
      const xml = await readText(res, listingBytes);
      return xml === null ? { success: false, error: 'S3 list failed: the answer is longer than a listing can be' } : { xml };
    });
  } catch (err) {
    return { success: false, error: `S3 list failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!('xml' in page)) return page;
  const { xml } = page;
  const keys = extractXmlTags(xml, 'Key');
  const isTruncated = extractXmlTags(xml, 'IsTruncated')[0] === 'true';
  const nextToken = extractXmlTags(xml, 'NextContinuationToken')[0];
  return { success: true, keys, nextCursor: isTruncated && nextToken ? nextToken : null };
}

// ─── Local Storage (dev fallback) ────────────────────────────────

function ensureLocalDir(dir: string) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

async function localUpload(config: StorageConfig, req: ProviderUploadRequest): Promise<StorageResult> {
  const filePath = localObjectPath(config, req.fileKey);
  ensureLocalDir(path.dirname(filePath));
  fs.writeFileSync(filePath, req.data);
  const base = (config.publicUrl || '').trim().replace(/\/+$/, '');
  if (!base && config.privateOnly) return { success: true, fileKey: req.fileKey };
  if (!base) {
    // Fail loud rather than silently link visitors to localhost on a
    // production deploy. The local provider must be configured with a
    // public_url that's reachable from the browser.
    return {
      success: false,
      error: 'local_storage_public_url_unconfigured',
    };
  }
  return { success: true, url: `${base}/${req.fileKey}`, fileKey: req.fileKey };
}

async function localDelete(config: StorageConfig, fileKey: string): Promise<StorageResult> {
  const filePath = localObjectPath(config, fileKey);
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (!isAbsent(err)) return { success: false, error: `Delete failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { success: true };
}

/** Nothing is at that path. Any other error leaves what is there unknown. */
function isAbsent(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function localGetUrl(config: StorageConfig, fileKey: string): string {
  const base = (config.publicUrl || '').trim().replace(/\/+$/, '');
  // Returning an empty path (rather than a localhost URL) ensures callers
  // that do not handle missing config will surface a broken link in dev
  // instead of silently pointing visitors at the operator's loopback.
  if (!base) return `/storage/${fileKey}`;
  // Typed without a scheme, it would be a relative path in every app.
  return `${publicBase(base)}/${fileKey}`;
}

async function localList(config: StorageConfig, prefix: string): Promise<ListResult> {
  const dirPath = localObjectPath(config, prefix);
  const keys: string[] = [];

  function walk(dir: string, relPrefix: string) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (isAbsent(err)) return; // directory doesn't exist — nothing under this prefix
      throw err;
    }
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else keys.push(`${prefix.replace(/\/$/, '')}/${rel}`);
    }
  }
  try {
    walk(dirPath, '');
  } catch (err) {
    return { success: false, error: `Local list failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { success: true, keys, nextCursor: null };
}

// ─── Download (server-side proxy fetch) ──────────────────────────
//
// Used by the widget attachment proxy route. Returns the raw bytes for a
// previously stored file. NEVER expose provider URLs to the visitor — this
// helper reads from the active provider on the backend so we can stream
// through an authenticated /api/widget/attachments/:id route.

export interface DownloadResult {
  success: boolean;
  data?: Buffer;
  error?: string;
}

// ─── Ranged Download (read-only, optional Range header) ──────────
//
// Used by the super-admin recording proxy to honor HTTP Range requests
// without pulling the entire artifact into memory when the client only
// needs a slice. The provider abstraction stays canonical: callers never
// see provider URLs or credentials. Behavior:
//
//   • rangeHeader undefined → full download (status 200)
//   • rangeHeader present + provider supports range → 206 with sliced bytes
//   • rangeHeader present + provider returns 200 → caller MUST treat as full
//
// This helper is intentionally read-only; it never mutates storage.

export interface RangedDownloadResult {
  success: boolean;
  status?: number;            // 200 (full) or 206 (partial)
  data?: Buffer;
  error?: string;
  contentLength?: number;     // length of returned body
  contentRange?: string;      // e.g. "bytes 0-1023/10485760"
  totalSize?: number;         // total object size when known
  acceptRanges?: boolean;     // provider confirmed range support
}

function parseSingleRange(range: string, totalSize?: number): { start: number; end?: number } | null {
  // Accept only the simple "bytes=START-END" / "bytes=START-" form.
  const m = /^bytes=(\d+)-(\d*)$/i.exec(range.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : undefined;
  if (!Number.isFinite(start) || start < 0) return null;
  if (end != null && (!Number.isFinite(end) || end < start)) return null;
  return { start, end };
}

const LONGER_THAN_EXPECTED = 'the stored file is longer than expected';

/** A provider's 200 (whole file) or 206 (slice). */
async function readRange(res: Response, maxBytes: number): Promise<RangedDownloadResult> {
  const buf = await readBytes(res, maxBytes);
  if (!buf) return { success: false, error: LONGER_THAN_EXPECTED };
  const cl = res.headers.get('content-length');
  return {
    success: true,
    status: res.status,
    data: buf,
    contentLength: cl ? Number(cl) : buf.length,
    contentRange: res.headers.get('content-range') || undefined,
    acceptRanges: res.status === 206 || /bytes/i.test(res.headers.get('accept-ranges') || ''),
  };
}

async function bunnyDownloadRange(
  config: StorageConfig,
  fileKey: string,
  rangeHeader?: string,
): Promise<RangedDownloadResult> {
  const regionPrefix = config.region && config.region !== 'de' ? `${config.region}.` : '';
  const baseUrl = `https://${regionPrefix}storage.bunnycdn.com/${config.storageZone}`;
  const headers: Record<string, string> = { 'AccessKey': config.apiKey! };
  if (rangeHeader) headers['Range'] = rangeHeader;
  const { downloadMs, downloadBytes } = answerLimits(config);
  return providerRequest(storageObjectUrl(baseUrl, fileKey), { method: 'GET', headers }, downloadMs, (res) => (
    res.ok ? readRange(res, downloadBytes) : { success: false, status: res.status, error: `BunnyCDN download failed: ${res.statusText}` }
  ));
}

async function s3DownloadRange(
  config: StorageConfig,
  fileKey: string,
  rangeHeader?: string,
): Promise<RangedDownloadResult> {
  const url = storageObjectUrl(s3BucketBase(config), fileKey);
  const baseHeaders = signS3Request('GET', url, config);
  const headers: Record<string, string> = { ...baseHeaders };
  if (rangeHeader) headers['Range'] = rangeHeader;
  const { downloadMs, downloadBytes } = answerLimits(config);
  return providerRequest(url, { method: 'GET', headers, ...s3RedirectPolicy(config) }, downloadMs, (res) => (
    res.ok ? readRange(res, downloadBytes) : { success: false, status: res.status, error: `S3 download failed: ${res.status}` }
  ));
}

async function localDownloadRange(
  config: StorageConfig,
  fileKey: string,
  rangeHeader?: string,
): Promise<RangedDownloadResult> {
  try {
    const filePath = localObjectPath(config, fileKey);
    const stat = fs.statSync(filePath);
    const total = stat.size;
    if (!rangeHeader) {
      const data = fs.readFileSync(filePath);
      return {
        success: true,
        status: 200,
        data,
        contentLength: data.length,
        totalSize: total,
        acceptRanges: true,
      };
    }
    const parsed = parseSingleRange(rangeHeader, total);
    if (!parsed) {
      // Unsatisfiable: return full body and let caller treat as 200.
      const data = fs.readFileSync(filePath);
      return { success: true, status: 200, data, contentLength: data.length, totalSize: total, acceptRanges: true };
    }
    const start = parsed.start;
    const end = Math.min(parsed.end ?? total - 1, total - 1);
    if (start >= total) {
      return { success: false, status: 416, error: 'range_not_satisfiable', totalSize: total };
    }
    const length = end - start + 1;
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      return {
        success: true,
        status: 206,
        data: buf,
        contentLength: length,
        contentRange: `bytes ${start}-${end}/${total}`,
        totalSize: total,
        acceptRanges: true,
      };
    } finally {
      fs.closeSync(fd);
    }
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const rangedDownloadHandlers: Record<string, (c: StorageConfig, k: string, r?: string) => Promise<RangedDownloadResult>> = {
  bunny_storage: bunnyDownloadRange,
  s3: s3DownloadRange,
  arvan_storage: s3DownloadRange,
  cloudflare_r2: s3DownloadRange,
  minio: s3DownloadRange,
  do_spaces: s3DownloadRange,
  gcs: s3DownloadRange,
  azure_blob: s3DownloadRange,
  local: localDownloadRange,
};

/**
 * Download a file's bytes through the active provider, optionally honoring
 * an HTTP Range header. Read-only. Used by the super-admin recording proxy
 * so large recordings stream as partial content instead of being fully
 * buffered. Callers MUST handle both 200 (full) and 206 (partial) results.
 */
export async function downloadFileRange(
  serverConfig: ServerConfig,
  workspaceId: string,
  fileKey: string,
  rangeHeader?: string,
  opts?: { allowLegacyKey?: boolean },
): Promise<RangedDownloadResult> {
  const scopeError = enforceWorkspaceScope(workspaceId, fileKey, opts?.allowLegacyKey);
  if (scopeError) return { success: false, error: scopeError };
  const { config: storageConfig, error: storageError } = await ownerStorage(serverConfig, { kind: 'workspace', workspaceId });
  if (!storageConfig) return { success: false, error: storageError };
  const handler = rangedDownloadHandlers[storageConfig.provider];
  if (!handler) return { success: false, error: `Unsupported provider: ${storageConfig.provider}` };
  return handler(storageConfig, fileKey, rangeHeader);
}

async function readFile(res: Response, maxBytes: number): Promise<DownloadResult> {
  const data = await readBytes(res, maxBytes);
  return data ? { success: true, data } : { success: false, error: LONGER_THAN_EXPECTED };
}

async function bunnyDownload(config: StorageConfig, fileKey: string, maxBytes?: number): Promise<DownloadResult> {
  const regionPrefix = config.region && config.region !== 'de' ? `${config.region}.` : '';
  const baseUrl = `https://${regionPrefix}storage.bunnycdn.com/${config.storageZone}`;
  const { downloadMs, downloadBytes } = answerLimits(config);
  return providerRequest(storageObjectUrl(baseUrl, fileKey), {
    method: 'GET',
    headers: { 'AccessKey': config.apiKey! },
  }, downloadMs, (res) => (
    res.ok ? readFile(res, maxBytes ?? downloadBytes) : { success: false, error: `BunnyCDN download failed: ${res.statusText}` }
  ));
}

async function s3Download(config: StorageConfig, fileKey: string, maxBytes?: number): Promise<DownloadResult> {
  const url = storageObjectUrl(s3BucketBase(config), fileKey);
  const headers = signS3Request('GET', url, config);
  const { downloadMs, downloadBytes } = answerLimits(config);
  return providerRequest(url, { method: 'GET', headers, ...s3RedirectPolicy(config) }, downloadMs, (res) => (
    res.ok ? readFile(res, maxBytes ?? downloadBytes) : { success: false, error: `S3 download failed: ${res.status}` }
  ));
}

async function localDownload(config: StorageConfig, fileKey: string): Promise<DownloadResult> {
  try {
    const filePath = localObjectPath(config, fileKey);
    const data = fs.readFileSync(filePath);
    return { success: true, data };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const downloadHandlers: Record<string, (config: StorageConfig, key: string, maxBytes?: number) => Promise<DownloadResult>> = {
  bunny_storage: bunnyDownload,
  s3: s3Download,
  arvan_storage: s3Download,
  cloudflare_r2: s3Download,
  minio: s3Download,
  do_spaces: s3Download,
  gcs: s3Download,
  azure_blob: s3Download,
  local: localDownload,
};

/**
 * Download a file's bytes through the active provider (backend-only).
 * Used by the widget attachment proxy route.
 */
export async function downloadFile(
  serverConfig: ServerConfig,
  workspaceId: string,
  fileKey: string,
  opts?: { allowLegacyKey?: boolean },
): Promise<DownloadResult> {
  return downloadForOwner(serverConfig, { kind: 'workspace', workspaceId }, fileKey, opts);
}

// ─── Provider Router ─────────────────────────────────────────────

const uploadHandlers: Record<string, (config: StorageConfig, req: ProviderUploadRequest) => Promise<StorageResult>> = {
  bunny_storage: bunnyUpload,
  s3: s3Upload,
  arvan_storage: s3Upload,
  cloudflare_r2: s3Upload,
  minio: s3Upload,
  do_spaces: s3Upload,
  gcs: s3Upload, // GCS has S3-compatible interop
  azure_blob: s3Upload,
  local: localUpload,
};

const deleteHandlers: Record<string, (config: StorageConfig, key: string) => Promise<StorageResult>> = {
  bunny_storage: bunnyDelete,
  s3: s3Delete,
  arvan_storage: s3Delete,
  cloudflare_r2: s3Delete,
  minio: s3Delete,
  do_spaces: s3Delete,
  local: localDelete,
};

// Deliberately narrower than uploadHandlers: gcs/azure_blob are mapped to
// s3Upload/s3Delete there as an optimistic "S3-compatible interop" best
// effort, but s3List() parses a specific XML dialect (ListObjectsV2) that
// isn't guaranteed to match those providers' native listing response
// shape. A destructive workflow (workspace deletion) silently trusting a
// wrong parse is worse than clearly failing with "unsupported provider" —
// see listForOwner()'s callers, which must treat an unsupported provider
// as "cannot verify complete cleanup", never as "nothing to delete".
const listHandlers: Record<string, (config: StorageConfig, prefix: string, cursor?: string) => Promise<ListResult>> = {
  bunny_storage: bunnyList,
  s3: s3List,
  arvan_storage: s3List,
  cloudflare_r2: s3List,
  minio: s3List,
  do_spaces: s3List,
  local: localList,
};

const urlHandlers: Record<string, (config: StorageConfig, key: string) => string | null> = {
  bunny_storage: bunnyGetUrl,
  s3: s3GetUrl,
  arvan_storage: s3GetUrl,
  cloudflare_r2: r2GetUrl,
  minio: s3GetUrl,
  do_spaces: s3GetUrl,
  local: localGetUrl,
};

/**
 * A storage setting that could not be read. It is unknown, never "not set":
 * the defaults for an unset one name another storage than the one that holds
 * the files.
 */
export class StorageConfigUnreadable extends Error {
  constructor(setting: string, detail: string) {
    super('The storage settings could not be read');
    console.error(`[storage] ${setting} lookup failed:`, detail);
  }
}

/**
 * Resolve storage config from DB for a workspace. Throws
 * StorageConfigUnreadable when the answer cannot be known.
 */
export async function resolveStorageConfig(serverConfig: ServerConfig, workspaceId: string): Promise<StorageConfig | null> {
  const sb = getServiceClient(serverConfig);

  // Both candidates are read at once: the workspace override wins when it
  // exists, the global default otherwise. Issued in parallel so the common
  // case (no override) costs one round-trip of latency, not two.
  //
  // .maybeSingle(), not .single(), for BOTH: "no override" and "no global
  // default configured" are normal states, and .single() answers 0 rows with
  // PostgREST 406 — one rejected transaction per call, on every conversation
  // list and message read that derives an attachment or avatar URL.
  const [wsResult, globalResult] = await Promise.all([
    sb
      .from('provider_configs')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('provider_type', 'storage')
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    sb
      .from('app_runtime_config')
      .select('value')
      .eq('key', 'default_storage_provider')
      .maybeSingle(),
  ]);

  // 1. Workspace override
  const { data: wsConfig, error: wsConfigError } = wsResult;
  if (wsConfigError) throw new StorageConfigUnreadable('provider_configs', wsConfigError.message);

  if (wsConfig?.config) {
    return mapDBConfigToStorage(wsConfig.provider_name, wsConfig.config as Record<string, unknown>);
  }

  // 2. Global default
  const { data: globalConfig, error: globalConfigError } = globalResult;
  if (globalConfigError) throw new StorageConfigUnreadable('default_storage_provider', globalConfigError.message);

  if (globalConfig?.value) {
    const { providerName, providerConfig } = splitProviderNameAndConfig(globalConfig.value);
    return mapDBConfigToStorage(providerName, providerConfig);
  }

  // 3. Nothing configured: local
  return { provider: 'local', localPath: '/tmp/storage' };
}

/**
 * Resolve the app-wide storage provider only (no workspace override).
 * Used for platform-owned assets such as global call-center ringback audio.
 * Null when none is set; throws StorageConfigUnreadable when it cannot be read.
 */
export async function resolveGlobalStorageConfig(serverConfig: ServerConfig): Promise<StorageConfig | null> {
  const sb = getServiceClient(serverConfig);
  const { data: globalConfig, error } = await sb
    .from('app_runtime_config')
    .select('value')
    .eq('key', 'default_storage_provider')
    .maybeSingle();

  if (error) throw new StorageConfigUnreadable('default_storage_provider', error.message);
  if (!globalConfig?.value) return null;
  const { providerName, providerConfig } = splitProviderNameAndConfig(globalConfig.value);
  return mapDBConfigToStorage(providerName, providerConfig);
}

/**
 * Resolve the storage provider for any StorageOwner. Workspace owners keep
 * their per-workspace override (resolveStorageConfig); user- and
 * platform-owned objects have no workspace to derive a provider from, so
 * they always use the app-wide default (resolveGlobalStorageConfig) — the
 * same provider platform-owned assets like call-center ringback audio
 * already use. No parallel provider-resolution path is introduced.
 */
export async function resolveStorageConfigForOwner(serverConfig: ServerConfig, owner: StorageOwner): Promise<StorageConfig | null> {
  if (owner.kind === 'workspace') return resolveStorageConfig(serverConfig, owner.workspaceId);
  return resolveGlobalStorageConfig(serverConfig);
}

/** The same for one operation on a file: without a storage it fails, and says why. */
async function ownerStorage(serverConfig: ServerConfig, owner: StorageOwner): Promise<{ config: StorageConfig; error?: undefined } | { config?: undefined; error: string }> {
  try {
    const config = await resolveStorageConfigForOwner(serverConfig, owner);
    return config ? { config } : { error: 'No storage provider configured' };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/**
 * Every storage vendor this backend can actually drive. The admin API
 * refuses to store credentials for anything outside this list, so a typo in
 * the UI can never produce a pool entry that silently never uploads.
 */
export const SUPPORTED_STORAGE_PROVIDERS = Object.keys(uploadHandlers);

/**
 * Build a StorageConfig from a raw stored config record — the same mapping
 * every resolver uses, exposed so the admin API can test a vendor's
 * credentials without duplicating the field aliases.
 */
export function storageConfigFromRecord(provider: string, config: Record<string, unknown>): StorageConfig {
  return mapDBConfigToStorage(provider, config);
}

/**
 * ArvanCloud Object Storage is Ceph RGW behind an S3-compatible API, one
 * endpoint per datacenter (https://s3.<region>.arvanstorage.ir). The region
 * id doubles as the SigV4 signing region, so both are derived from the same
 * value the operator picks in the UI.
 */
const ARVAN_DEFAULT_REGION = 'ir-thr-at1';

function arvanEndpoint(region?: string): string {
  return `https://s3.${region?.trim() || ARVAN_DEFAULT_REGION}.arvanstorage.ir`;
}

/** A name that is safe as one label of a host: an R2 account id, a Spaces region. */
const HOST_LABEL = /^[a-z0-9][a-z0-9-]*$/i;

/**
 * The S3 host of a vendor whose form asks for the account or the region, not
 * for an address: R2 has one host per account, Spaces one per region. Without
 * this both would fall through to Amazon's own host.
 */
function derivedS3Endpoint(provider: string, accountId?: string, region?: string): string | undefined {
  const account = accountId?.trim() ?? '';
  const place = region?.trim() ?? '';
  if (provider === 'cloudflare_r2' && HOST_LABEL.test(account)) return `https://${account}.r2.cloudflarestorage.com`;
  if (provider === 'do_spaces' && HOST_LABEL.test(place)) return `https://${place}.digitaloceanspaces.com`;
  return undefined;
}

/**
 * `app_runtime_config.value` is untyped jsonb — normalizes it into a
 * provider name + config object, whether the row stores
 * `{provider_name, config}` or the provider fields flattened at the top
 * level.
 */
function splitProviderNameAndConfig(value: unknown): { providerName: string; providerConfig: Record<string, unknown> } {
  const c = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const providerName = asString(c.provider_name) ?? asString(c.provider) ?? 'local';
  const providerConfig = c.config && typeof c.config === 'object' ? (c.config as Record<string, unknown>) : c;
  return { providerName, providerConfig };
}

function mapDBConfigToStorage(provider: string, c: Record<string, unknown>): StorageConfig {
  // Bunny Storage now ships with FTP-style fields in the admin UI
  // (username / hostname / connection_type / port / password). Map them
  // to the existing storage primitives so upload/delete handlers keep
  // working without provider-specific code paths.
  const bunnyApiKey = asString(c.api_key) ?? asString(c.password);
  const bunnyZone = asString(c.storage_zone) ?? asString(c.username);
  const bunnyEndpoint = asString(c.endpoint) ?? asString(c.hostname);
  const maxFileSize = c.max_file_size;
  const isArvan = provider === 'arvan_storage';
  const region = asString(c.region);
  // Arvan's endpoint is fully determined by the region; an explicit endpoint
  // is only an escape hatch for a datacenter this build predates.
  const endpoint = isArvan
    ? (asString(c.endpoint)?.trim() || arvanEndpoint(region))
    : bunnyEndpoint || (derivedS3Endpoint(provider, asString(c.account_id), region) ?? bunnyEndpoint);
  // R2 signs for the region `auto`.
  const defaultS3Region = isArvan ? ARVAN_DEFAULT_REGION : provider === 'cloudflare_r2' ? 'auto' : undefined;
  return {
    provider,
    apiKey: bunnyApiKey,
    storageZone: bunnyZone,
    region,
    cdnUrl: asString(c.cdn_url) ?? asString(c.cdn_endpoint) ?? asString(c.public_url),
    accessKeyId: asString(c.access_key_id) ?? asString(c.access_key),
    secretAccessKey: asString(c.secret_access_key) ?? asString(c.secret_key),
    bucket: asString(c.bucket) ?? asString(c.container),
    s3Region: region || (defaultS3Region ?? region),
    endpoint,
    localPath: asString(c.local_path) ?? asString(c.path),
    publicUrl: asString(c.public_url) ?? asString(c.publicUrl),
    maxFileSizeMB:
      typeof maxFileSize === 'number' || typeof maxFileSize === 'string'
        ? parseInt(String(maxFileSize), 10)
        : undefined,
  };
}

/**
 * The single writer path to `storage_usage_logs` — every route through
 * this module that should meter a byte against a workspace's storage_mb
 * quota (server/services/storage/categoryPolicy.ts decides which
 * categories those are) goes through this one function. Never insert into
 * storage_usage_logs anywhere else; the trigger
 * `trg_storage_usage_logs_apply` (docs/STORAGE_COUNTER_ARCHITECTURE.md) is
 * the only writer of `workspace_usage_counters.storage_bytes`, and this is
 * the only writer of the log rows that trigger reads.
 */
export async function logWorkspaceStorageUsage(
  serverConfig: ServerConfig,
  params: {
    workspaceId: string;
    providerName: string;
    operation: 'upload' | 'delete';
    fileKey: string;
    fileSize?: number | null;
    contentType?: string;
    success: boolean;
    errorMessage?: string;
  },
): Promise<void> {
  await getServiceClient(serverConfig).from('storage_usage_logs').insert({
    workspace_id: params.workspaceId,
    provider_name: params.providerName,
    operation: params.operation,
    file_key: params.fileKey,
    file_size: params.fileSize ?? null,
    content_type: params.contentType,
    success: params.success,
    error_message: params.errorMessage,
  });
}

function ownerLabel(owner: StorageOwner): string {
  if (owner.kind === 'workspace') return `workspace:${owner.workspaceId}`;
  if (owner.kind === 'user') return `user:${owner.userId}`;
  return 'platform';
}

/**
 * Structured, ops-facing telemetry for every owner-resolved storage
 * operation — one JSON line per call, covering ALL owner kinds (unlike
 * logWorkspaceStorageUsage, which is workspace-quota-only by design).
 * This is the gap docs/STORAGE_ARCHITECTURE_AUDIT.md's observability
 * requirement calls out: today a user-owned avatar upload/delete or any
 * listForOwner() call produces nothing a log aggregator can key off of.
 * Deliberately just a structured console line, not a new DB table or
 * external metrics dependency — matches every other background job in
 * this codebase (privacy expiry sweep, recording retention janitor).
 */
function logStorageOperation(params: {
  operation: 'upload' | 'delete' | 'list';
  owner: StorageOwner;
  provider: string;
  success: boolean;
  durationMs: number;
  error?: string;
}): void {
  console.log(JSON.stringify({
    component: 'storage',
    op: params.operation,
    owner: ownerLabel(params.owner),
    provider: params.provider,
    success: params.success,
    duration_ms: params.durationMs,
    error: params.error,
  }));
}

/**
 * Upload a file through the storage provider resolved for its owner.
 * Workspace-owned uploads participate in storage_usage_logs (the single
 * writer of workspace_usage_counters.storage_bytes); user- and
 * platform-owned uploads are not workspace quota, so they don't. See
 * server/services/storage/categoryPolicy.ts for the full per-category
 * breakdown, including categories that intentionally bypass this function
 * (privacy exports, platform ringback audio) and log through
 * logWorkspaceStorageUsage() directly instead.
 *
 * Fourth corrective pass, P0: a point-in-time isWorkspaceWritable()/
 * isUserWritable() read is not a write BARRIER — deletion can start in
 * the gap between that read returning `true` and the actual provider PUT
 * completing a moment later. For workspace/user owners, the entire
 * validate-through-provider-call sequence below now runs INSIDE an
 * owner_write_lease (server/services/storage/writerLease.ts,
 * acquireOwnerWriteLease()'s own atomic check-and-lease RPC replaces the
 * separate isWorkspaceWritable()/isUserWritable() call — same fail-closed
 * semantics, now with a durable, cross-process record that a write is
 * in flight), held until the provider call has definitively returned and
 * released only in a `finally`. A deletion worker that starts while this
 * lease is held will see it and wait before trusting any storage listing
 * — see workspaceDeletion/worker.ts's/userDeletion/worker.ts's own doc
 * comments for the wait-then-proceed ordering this makes safe.
 */
export async function uploadForOwner(
  serverConfig: ServerConfig,
  request: OwnerUploadRequest,
): Promise<StorageResult> {
  // What the primary and every replica are told the file is.
  const req: OwnerUploadRequest = request.anyFileType && (!ALLOWED_TYPES.has(request.contentType) || request.contentType === 'image/svg+xml')
    ? { ...request, contentType: UNTYPED_FILE }
    : request;
  const scopeError = enforceOwnerScope(req.owner, req.fileKey, req.allowLegacyKey);
  if (scopeError) return { success: false, error: scopeError };

  const doUpload = async (): Promise<StorageResult> => {
    const { config: storageConfig, error: storageError } = await ownerStorage(serverConfig, req.owner);
    if (!storageConfig) return { success: false, error: storageError };

    const validationError = validateFile(req, storageConfig.maxFileSizeMB);
    if (validationError) {
      return { success: false, error: validationError };
    }

    const handler = uploadHandlers[storageConfig.provider];
    if (!handler) {
      return { success: false, error: `Unsupported storage provider: ${storageConfig.provider}` };
    }

    const startedAt = Date.now();
    let result: StorageResult;
    try {
      result = { ...(await handler(storageConfig, req)), provider: storageConfig.provider };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (req.owner.kind === 'workspace') {
        await logWorkspaceStorageUsage(serverConfig, {
          workspaceId: req.owner.workspaceId,
          providerName: storageConfig.provider,
          operation: 'upload',
          fileKey: req.fileKey,
          success: false,
          errorMessage: message,
        });
      }
      logStorageOperation({ operation: 'upload', owner: req.owner, provider: storageConfig.provider, success: false, durationMs: Date.now() - startedAt, error: message });
      return { success: false, error: message };
    }

    if (req.owner.kind === 'workspace') {
      await logWorkspaceStorageUsage(serverConfig, {
        workspaceId: req.owner.workspaceId,
        providerName: storageConfig.provider,
        operation: 'upload',
        fileKey: req.fileKey,
        fileSize: req.data.length,
        contentType: req.contentType,
        success: result.success,
        errorMessage: result.error,
      });
    }
    logStorageOperation({ operation: 'upload', owner: req.owner, provider: storageConfig.provider, success: result.success, durationMs: Date.now() - startedAt, error: result.error });

    // Mirror to the enabled replicas. Never changes `result.success`: the
    // object is already on the primary, which is what serves every read.
    if (result.success) {
      const mirrors = await replicateUpload(serverConfig, req, storageConfig.provider);
      if (mirrors.length > 0) result = { ...result, mirrors };
    }

    return result;
  };

  if (req.owner.kind === 'workspace') {
    const leased = await withOwnerWriteLease(serverConfig, 'workspace', req.owner.workspaceId, 'upload', doUpload);
    if (!leased.ok) {
      return { success: false, error: leaseFailureMessage(leased.error, 'Workspace') };
    }
    return leased.result!;
  }

  if (req.owner.kind === 'user') {
    const leased = await withOwnerWriteLease(serverConfig, 'user', req.owner.userId, 'upload', doUpload);
    if (!leased.ok) {
      return { success: false, error: leaseFailureMessage(leased.error, 'Account') };
    }
    return leased.result!;
  }

  return doUpload();
}

/**
 * Fifth corrective pass: `withOwnerWriteLease`'s failure has two distinct
 * causes an operator/caller should be able to tell apart in logs/error
 * responses — acquisition was refused (not 'active' right now — deleting,
 * its row already purged, or its state couldn't be confirmed; see
 * acquireOwnerWriteLease()'s doc comment / 187's migration header) versus
 * the write itself completed but the lease covering it was lost partway
 * through (see withOwnerWriteLease()'s own doc comment) — the write's
 * actual disposition (landed or not) is unknown, and it's caught by
 * deletion's reconciliation-grace verification instead, not by this
 * response.
 */
function leaseFailureMessage(error: string | undefined, ownerNoun: 'Workspace' | 'Account'): string {
  const subject = ownerNoun === 'Workspace' ? 'the workspace' : 'the account';
  if (error === 'lease_lost_during_write') {
    return `Upload could not be confirmed safe — the write lease for ${subject} was lost mid-operation; treat this upload as failed and retry`;
  }
  return `${ownerNoun} is being deleted or is otherwise unavailable; uploads are disabled`;
}

/**
 * Upload a file through the resolved storage provider.
 * Thin workspace-owner wrapper over uploadForOwner.
 */
export async function uploadFile(
  serverConfig: ServerConfig,
  req: UploadRequest
): Promise<StorageResult> {
  return uploadForOwner(serverConfig, {
    owner: { kind: 'workspace', workspaceId: req.workspaceId },
    fileKey: req.fileKey,
    data: req.data,
    contentType: req.contentType,
    allowLegacyKey: req.allowLegacyKey,
    anyFileType: req.anyFileType,
  });
}

/**
 * List every object key under `prefixSuffix` (default: the owner's whole
 * root — `workspace/<id>/`, `users/<id>/`, or `platform/`) through the
 * storage provider resolved for that owner. Fail-closed the same way every
 * other *ForOwner primitive does: the resolved prefix is asserted
 * owner-scoped before any provider call, so a caller can never be tricked
 * into listing (and a workspace-deletion caller into subsequently
 * deleting) anything outside the owner's own root — most importantly,
 * `users/` and `platform/` can never be reached through a workspace owner
 * here, matching docs/STORAGE_ARCHITECTURE_AUDIT.md's requirement that
 * workspace deletion cleanup never touches those namespaces.
 */
export async function listForOwner(
  serverConfig: ServerConfig,
  owner: StorageOwner,
  prefixSuffix?: string,
  cursor?: string,
): Promise<ListResult> {
  const root = ownerRoot(owner);
  const prefix = prefixSuffix ? `${root}/${prefixSuffix.replace(/^\/+/, '')}` : `${root}/`;
  try {
    assertSafeStorageKey(prefix);
  } catch (err) {
    return { success: false, error: err instanceof StorageKeyError ? err.message : 'Invalid list prefix' };
  }
  if (!prefix.startsWith(`${root}/`)) {
    // Defense in depth against a prefixSuffix containing `../` or an
    // absolute-looking segment that could otherwise escape the owner's
    // root despite passing assertSafeStorageKey's generic traversal check.
    return { success: false, error: `Resolved list prefix escapes owner root: ${prefix}` };
  }

  const { config: storageConfig, error: storageError } = await ownerStorage(serverConfig, owner);
  if (!storageConfig) return { success: false, error: storageError };

  const handler = listHandlers[storageConfig.provider];
  if (!handler) return { success: false, error: `Unsupported provider for listing: ${storageConfig.provider}` };

  const startedAt = Date.now();
  const result = await handler(storageConfig, prefix, cursor);
  logStorageOperation({ operation: 'list', owner, provider: storageConfig.provider, success: result.success, durationMs: Date.now() - startedAt, error: result.error });
  return result;
}

/**
 * Delete a file through the storage provider resolved for its owner.
 */
export async function deleteForOwner(
  serverConfig: ServerConfig,
  owner: StorageOwner,
  fileKey: string,
  opts?: { allowLegacyKey?: boolean },
): Promise<StorageResult> {
  const scopeError = enforceOwnerScope(owner, fileKey, opts?.allowLegacyKey);
  if (scopeError) return { success: false, error: scopeError, invalidKey: true };

  const { config: storageConfig, error: storageError } = await ownerStorage(serverConfig, owner);
  if (!storageConfig) return { success: false, error: storageError };

  const handler = deleteHandlers[storageConfig.provider];
  if (!handler) return { success: false, error: `Unsupported provider: ${storageConfig.provider}` };

  const startedAt = Date.now();
  try {
    const result = await handler(storageConfig, fileKey);
    if (owner.kind === 'workspace') {
      const sb = getServiceClient(serverConfig);
      // Resolve freed bytes from the latest successful, sized log row of this
      // (workspace, file_key): an upload is still counted, a delete already
      // freed it (S3-type and local storage answer the delete of a key that is
      // gone with success). The canonical storage_bytes producer (DB trigger
      // on storage_usage_logs) decrements only when file_size is present, so
      // missing this lookup would silently leak counter occupancy. We never
      // guess sizes — if no prior upload row is found, file_size stays null
      // and the trigger correctly skips the decrement.
      let freedBytes: number | null = null;
      if (result.success) {
        const { data: prior } = await sb
          .from('storage_usage_logs')
          .select('operation, file_size')
          .eq('workspace_id', owner.workspaceId)
          .eq('file_key', fileKey)
          .in('operation', ['upload', 'delete'])
          .eq('success', true)
          .not('file_size', 'is', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const last = prior as { operation?: unknown; file_size?: unknown } | null;
        if (last?.operation === 'upload' && typeof last.file_size === 'number') {
          freedBytes = last.file_size;
        }
      }
      await logWorkspaceStorageUsage(serverConfig, {
        workspaceId: owner.workspaceId,
        providerName: storageConfig.provider,
        operation: 'delete',
        fileKey,
        fileSize: freedBytes,
        success: result.success,
        errorMessage: result.error,
      });
    }
    logStorageOperation({ operation: 'delete', owner, provider: storageConfig.provider, success: result.success, durationMs: Date.now() - startedAt, error: result.error });

    if (result.success) {
      const mirrors = await replicateDelete(serverConfig, fileKey, storageConfig.provider);
      if (mirrors.length > 0) return { ...result, mirrors };
    }
    return result;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logStorageOperation({ operation: 'delete', owner, provider: storageConfig.provider, success: false, durationMs: Date.now() - startedAt, error: message });
    return { success: false, error: message };
  }
}

/**
 * Delete a file through the resolved storage provider.
 * Thin workspace-owner wrapper over deleteForOwner.
 */
export async function deleteFile(
  serverConfig: ServerConfig,
  workspaceId: string,
  fileKey: string,
  opts?: { allowLegacyKey?: boolean },
): Promise<StorageResult> {
  return deleteForOwner(serverConfig, { kind: 'workspace', workspaceId }, fileKey, opts);
}

/**
 * Download a file's bytes through the storage provider resolved for its
 * owner (backend-only).
 */
export async function downloadForOwner(
  serverConfig: ServerConfig,
  owner: StorageOwner,
  fileKey: string,
  opts?: { allowLegacyKey?: boolean },
): Promise<DownloadResult> {
  const scopeError = enforceOwnerScope(owner, fileKey, opts?.allowLegacyKey);
  if (scopeError) return { success: false, error: scopeError };
  const { config: storageConfig, error: storageError } = await ownerStorage(serverConfig, owner);
  if (!storageConfig) return { success: false, error: storageError };
  const handler = downloadHandlers[storageConfig.provider];
  if (!handler) return { success: false, error: `Unsupported provider: ${storageConfig.provider}` };
  return handler(storageConfig, fileKey);
}

/**
 * Get public URL for a file through the storage provider resolved for its
 * owner.
 */
export async function getFileUrlForOwner(
  serverConfig: ServerConfig,
  owner: StorageOwner,
  fileKey: string,
  opts?: { allowLegacyKey?: boolean },
): Promise<string | null> {
  const scopeError = enforceOwnerScope(owner, fileKey, opts?.allowLegacyKey);
  if (scopeError) return null;

  const { config: storageConfig } = await ownerStorage(serverConfig, owner);
  if (!storageConfig) return null;
  const handler = urlHandlers[storageConfig.provider];
  if (!handler) return null;
  return handler(storageConfig, fileKey);
}

/**
 * Get public URL for a file.
 * Thin workspace-owner wrapper over getFileUrlForOwner.
 */
export async function getFileUrl(
  serverConfig: ServerConfig,
  workspaceId: string,
  fileKey: string,
  opts?: { allowLegacyKey?: boolean },
): Promise<string | null> {
  return getFileUrlForOwner(serverConfig, { kind: 'workspace', workspaceId }, fileKey, opts);
}

export function getFileUrlWithConfig(storageConfig: StorageConfig, fileKey: string): string | null {
  const handler = urlHandlers[storageConfig.provider];
  if (!handler) return null;
  return handler(storageConfig, fileKey);
}

// ─── Explicit-config helpers (feature-scoped resolvers use these) ────
//
// These bypass the workspace attachment-storage resolver and trust the
// caller's StorageConfig. They're used by privacy exports and any future
// feature that needs a dedicated provider policy. No file-type whitelist
// is enforced because the caller fully controls the upload (e.g. ZIP).

/**
 * Owner-aware counterpart to uploadWithConfig() — for a feature that needs
 * BOTH a dedicated provider-policy resolver (bypassing the generic
 * resolveStorageConfigForOwner) AND the standard owner-scope enforcement
 * and deletion write lock every other owned write gets via
 * uploadForOwner(). Second corrective pass, P0: privacy exports
 * previously called uploadWithConfig() directly, which enforces neither —
 * an in-flight privacy export could write a new object to a workspace OR
 * a user AFTER its deletion scope had already been swept, orphaning it
 * right before the DB purge. Third corrective pass, P0: extended to cover
 * user-owned exports too (isUserWritable, not just workspaces), and both
 * checks now fail closed on a missing owner row, not just an explicit
 * 'deleting' status. Fourth corrective pass, P0: the point-in-time check
 * itself was still a TOCTOU gap — replaced with an owner_write_lease
 * (writerLease.ts) held for the entire upload, not just checked before it
 * — see uploadForOwner()'s doc comment for the full rationale, identical
 * here. This is the single place either check lives; callers
 * (server/services/privacy/worker.ts) never duplicate it.
 */
export async function uploadWithConfigForOwner(
  serverConfig: ServerConfig,
  owner: StorageOwner,
  storageConfig: StorageConfig,
  req: ProviderUploadRequest & { allowLegacyKey?: boolean },
): Promise<StorageResult> {
  const scopeError = enforceOwnerScope(owner, req.fileKey, req.allowLegacyKey);
  if (scopeError) return { success: false, error: scopeError };

  const doUpload = () => uploadWithConfig(storageConfig, req);

  if (owner.kind === 'workspace') {
    const leased = await withOwnerWriteLease(serverConfig, 'workspace', owner.workspaceId, 'upload_with_config', doUpload);
    if (!leased.ok) {
      return { success: false, error: leaseFailureMessage(leased.error, 'Workspace') };
    }
    return leased.result!;
  }
  if (owner.kind === 'user') {
    const leased = await withOwnerWriteLease(serverConfig, 'user', owner.userId, 'upload_with_config', doUpload);
    if (!leased.ok) {
      return { success: false, error: leaseFailureMessage(leased.error, 'Account') };
    }
    return leased.result!;
  }

  return doUpload();
}

export async function uploadWithConfig(
  storageConfig: StorageConfig,
  req: ProviderUploadRequest & { workspaceId?: string; allowLegacyKey?: boolean },
): Promise<StorageResult> {
  const handler = uploadHandlers[storageConfig.provider];
  if (!handler) return { success: false, error: `Unsupported storage provider: ${storageConfig.provider}` };
  // Basic size guard only (no MIME whitelist — caller controls payload shape).
  const maxBytes = (storageConfig.maxFileSizeMB || 500) * 1024 * 1024;
  if (req.data.length > maxBytes) {
    return { success: false, error: `File too large (max ${storageConfig.maxFileSizeMB || 500}MB)` };
  }
  return handler(storageConfig, req);
}

/**
 * `maxBytes` is the length the caller knows the file has: an answer that goes
 * on after it is not the file, and is refused without being read further.
 */
export async function downloadWithConfig(
  storageConfig: StorageConfig,
  fileKey: string,
  opts?: { maxBytes?: number },
): Promise<DownloadResult> {
  const handler = downloadHandlers[storageConfig.provider];
  if (!handler) return { success: false, error: `Unsupported provider: ${storageConfig.provider}` };
  return handler(storageConfig, fileKey, opts?.maxBytes);
}

/**
 * Ranged download through an explicit, caller-resolved StorageConfig —
 * the explicit-config counterpart to downloadFileRange() (which resolves
 * the workspace's ordinary attachment provider). Used for object shapes
 * that physically live in a different provider account than the
 * workspace's default one, e.g. LiveKit call recordings
 * (server/services/calls/recordingStorageResolver.ts).
 */
export async function downloadRangeWithConfig(
  storageConfig: StorageConfig,
  fileKey: string,
  rangeHeader?: string,
): Promise<RangedDownloadResult> {
  const handler = rangedDownloadHandlers[storageConfig.provider];
  if (!handler) return { success: false, error: `Unsupported provider: ${storageConfig.provider}` };
  return handler(storageConfig, fileKey, rangeHeader);
}

export async function deleteWithConfig(
  storageConfig: StorageConfig,
  fileKey: string,
): Promise<StorageResult> {
  const handler = deleteHandlers[storageConfig.provider];
  if (!handler) return { success: false, error: `Unsupported provider: ${storageConfig.provider}` };
  return handler(storageConfig, fileKey);
}

export async function listWithConfig(
  storageConfig: StorageConfig,
  prefix: string,
  cursor?: string,
): Promise<ListResult> {
  const handler = listHandlers[storageConfig.provider];
  if (!handler) return { success: false, error: `Unsupported provider for listing: ${storageConfig.provider}` };
  return handler(storageConfig, prefix, cursor);
}

// ─── Replication: primary → enabled replicas ─────────────────────
//
// The platform can hold credentials for several vendors at once (see
// ./pool.ts). One is the primary — it alone serves reads and is the one
// `default_storage_provider` points at. Every other enabled vendor is a
// mirror: a successful primary write is copied there so the same object
// exists in more than one place.
//
// Mirroring is deliberately best-effort. The primary write has already
// succeeded and its result is what the caller gets; a replica that is down,
// misconfigured or out of quota is reported in `mirrors` and left for the
// operator to re-sync (syncStorageReplica), never turned into a user-facing
// upload failure.

/** Resolved mirror targets for the current pool, primary excluded. */
async function resolveReplicaConfigs(
  serverConfig: ServerConfig,
  primaryProvider: string,
): Promise<{ configs: StorageConfig[]; mirrorDeletes: boolean; unresolved?: string; behind?: string[]; onPrimary?: boolean }> {
  try {
    const pool = await readStoragePool(serverConfig);
    const targets = pool.replication.enabled
      ? replicaEntries(pool).filter((entry) => entry.name !== primaryProvider)
      : [];
    // A vendor that gets no copy (switched off, or no mirroring at all) but
    // was proven, or is being walked: a file of the primary leaves it behind.
    const onPrimary = primaryProvider === pool.primary;
    const behind = !onPrimary ? [] : Object.keys(pool.providers)
      .filter((name) => name !== primaryProvider && !targets.some((target) => target.name === name) && readinessAtStake(pool, name));
    return {
      configs: targets.map((entry) => mapDBConfigToStorage(entry.name, entry.config)),
      mirrorDeletes: pool.replication.enabled && pool.replication.mirrorDeletes,
      behind,
      onPrimary,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[storage] replica resolution failed', message);
    // The write landed on the primary but we never reached the replicas —
    // every one of them may now be missing this object, and none may be
    // trusted as promotable until a fresh walk proves otherwise. Recorded
    // server-side, without needing the pool read that just failed.
    return { configs: [], mirrorDeletes: false, unresolved: message };
  }
}

async function runMirror(
  operation: 'upload' | 'delete',
  config: StorageConfig,
  run: () => Promise<StorageResult>,
): Promise<MirrorOutcome> {
  try {
    const result = await run();
    if (!result.success) {
      console.warn(`[storage] mirror ${operation} failed on ${config.provider}: ${result.error ?? 'unknown error'}`);
    }
    return { provider: config.provider, success: result.success, error: result.error };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[storage] mirror ${operation} threw on ${config.provider}: ${message}`);
    return { provider: config.provider, success: false, error: message };
  }
}

/** Copy one just-written object to every enabled replica. */
async function replicateUpload(
  serverConfig: ServerConfig,
  req: ProviderUploadRequest,
  primaryProvider: string,
): Promise<MirrorOutcome[]> {
  const { configs, unresolved, behind = [] } = await resolveReplicaConfigs(serverConfig, primaryProvider);
  if (unresolved) {
    await markReplicationUncertain(serverConfig, `replication_unresolved: ${unresolved}`);
    return [];
  }
  for (const provider of behind) await markReplicaDirty(serverConfig, provider, 'not_mirrored');
  if (configs.length === 0) return [];

  const outcomes = await Promise.all(
    configs.map((config) => {
      const handler = uploadHandlers[config.provider];
      if (!handler) {
        return Promise.resolve<MirrorOutcome>({
          provider: config.provider,
          success: false,
          error: `Unsupported storage provider: ${config.provider}`,
        });
      }
      return runMirror('upload', config, () => handler(config, req));
    }),
  );

  // A mirror that missed this object is no longer a candidate for promotion.
  // Recorded durably here rather than merely reported in the response: the
  // browser is not part of this decision, and nothing else would notice.
  for (const outcome of outcomes) {
    if (!outcome.success) {
      await markReplicaDirty(serverConfig, outcome.provider, `mirror_upload_failed: ${outcome.error ?? 'unknown'}`);
    }
  }

  return outcomes;
}

/**
 * A file of the platform itself (a brand logo, a ringback sound): written to
 * the storage the caller resolved and copied to the mirrors like any other
 * upload. One that is too large to send twice (a database backup) says
 * `mirror: 'mark'`: the mirrors do not get it, and are marked as behind until
 * a full sync brings it.
 */
export async function uploadPlatformFile(
  serverConfig: ServerConfig,
  storageConfig: StorageConfig,
  req: ProviderUploadRequest & { mirror?: 'copy' | 'mark' },
): Promise<StorageResult> {
  const { mirror = 'copy', ...file } = req;
  const result = await uploadWithConfig(storageConfig, file);
  if (!result.success) return result;
  if (mirror === 'mark') {
    await markMirrorsBehind(serverConfig, storageConfig.provider);
    return result;
  }
  const mirrors = await replicateUpload(serverConfig, file, storageConfig.provider);
  return mirrors.length > 0 ? { ...result, mirrors } : result;
}

/** The primary holds a file no mirror was sent. On another vendor of the pool it takes nothing from a mirror. */
async function markMirrorsBehind(serverConfig: ServerConfig, provider: string): Promise<void> {
  const { configs, unresolved, behind = [], onPrimary } = await resolveReplicaConfigs(serverConfig, provider);
  if (unresolved) {
    await markReplicationUncertain(serverConfig, `replication_unresolved: ${unresolved}`);
    return;
  }
  if (!onPrimary) return;
  for (const name of [...configs.map((config) => config.provider), ...behind]) {
    await markReplicaDirty(serverConfig, name, 'not_mirrored');
  }
}

/** Deletes a file uploadPlatformFile wrote, from the mirrors too when the operator mirrors deletes. */
export async function deletePlatformFile(
  serverConfig: ServerConfig,
  storageConfig: StorageConfig,
  fileKey: string,
): Promise<StorageResult> {
  const result = await deleteWithConfig(storageConfig, fileKey);
  if (result.success) await replicateDelete(serverConfig, fileKey, storageConfig.provider);
  return result;
}

/**
 * Propagate a delete to the replicas — only when the operator asked for it.
 * With `mirrorDeletes` off a replica keeps objects the primary has dropped,
 * which is exactly what makes it usable as a backup.
 */
async function replicateDelete(
  serverConfig: ServerConfig,
  fileKey: string,
  primaryProvider: string,
): Promise<MirrorOutcome[]> {
  const { configs, mirrorDeletes } = await resolveReplicaConfigs(serverConfig, primaryProvider);
  if (!mirrorDeletes || configs.length === 0) return [];

  return Promise.all(
    configs.map((config) => {
      const handler = deleteHandlers[config.provider];
      if (!handler) {
        return Promise.resolve<MirrorOutcome>({
          provider: config.provider,
          success: false,
          error: `Unsupported storage provider: ${config.provider}`,
        });
      }
      return runMirror('delete', config, () => handler(config, fileKey));
    }),
  );
}

/**
 * One page of a back-fill walk.
 *
 * `batch` counts what THIS call did; `total` is the cumulative state of the
 * whole walk, which lives in the pool entry (never in the browser) so a
 * resumed or restarted session cannot invent progress it did not make.
 */
export interface ReplicaSyncReport {
  target: string;
  prefix: string;
  batch: { scanned: number; copied: number; skipped: number; failed: number };
  total: { scanned: number; copied: number; skipped: number; failed: number };
  errors: string[];
  /** Opaque resume token. `null` ONLY when the walk is genuinely exhausted. */
  nextCursor: string | null;
  /** True when nextCursor is null — the prefix has been fully walked. */
  done: boolean;
  /** Set when this walk completed the vendor's whole namespace with zero failures. */
  markedSynchronized: boolean;
}

/**
 * Resume position inside a walk.
 *
 * A provider page and a sync batch are NOT the same size: S3's
 * ListObjectsV2 hands back up to 1000 keys while a batch may copy 100, and
 * local/Bunny return the entire recursive listing in one page with no
 * continuation token at all. So a cursor has to address a position INSIDE
 * a page, not just the page:
 *
 *   p — the provider's own continuation token (null = first/only page)
 *   o — how many keys of that page have already been processed
 *
 * Keys are sorted before slicing, so the offset means the same thing on
 * every re-listing regardless of the order a provider walks its objects
 * in. Re-running a batch is harmless anyway: a key already present on the
 * target is skipped, and re-copying one writes identical bytes.
 */
interface ReplicaSyncCursor {
  p: string | null;
  o: number;
}

function encodeSyncCursor(cursor: ReplicaSyncCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeSyncCursor(raw: string | null | undefined): ReplicaSyncCursor {
  if (!raw) return { p: null, o: 0 };
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<ReplicaSyncCursor>;
    const offset = typeof parsed.o === 'number' && parsed.o >= 0 ? Math.floor(parsed.o) : 0;
    return { p: typeof parsed.p === 'string' && parsed.p ? parsed.p : null, o: offset };
  } catch {
    // An unreadable cursor restarts the walk rather than skipping objects.
    return { p: null, o: 0 };
  }
}

export interface ReplicaSyncOptions {
  target: string;
  prefix?: string;
  limit?: number;
  /** Ignore any stored progress and walk the prefix from the beginning. */
  restart?: boolean;
}

export interface ReplicaSyncResult {
  ok: boolean;
  report?: ReplicaSyncReport;
  error?: string;
}

const SYNC_DEFAULT_LIMIT = 100;
const SYNC_MAX_LIMIT = 500;
/** Pages of the TARGET listing consulted to decide what it already holds. Bounded: exceeding it only costs a re-copy, never a skipped object. */
const EXISTING_SCAN_MAX_PAGES = 10;

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf',
  txt: 'text/plain', csv: 'text/csv', json: 'application/json',
  zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav',
  ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
};

function contentTypeForKey(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  return CONTENT_TYPE_BY_EXT[ext] ?? 'application/octet-stream';
}

/**
 * Canonical form of a listed key. The local provider's recursive walk returns
 * a leading slash when the prefix is empty (`/workspace/…` rather than
 * `workspace/…`); copying that verbatim would write every object to the
 * replica under a key nothing else ever reads, and would hide it from any
 * prefix-scoped check. Normalizing here keeps both sides of the comparison —
 * and the key actually written — in the canonical shape.
 */
function canonicalListedKey(key: string): string {
  return key.replace(/^\/+/, '');
}

/** Keys the target already holds under `prefix`, over a bounded number of pages. */
async function listExistingKeys(config: StorageConfig, prefix: string): Promise<Set<string>> {
  const existing = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < EXISTING_SCAN_MAX_PAGES; page++) {
    const listed = await listWithConfig(config, prefix, cursor);
    if (!listed.success) break; // treat as "holds nothing known" — copies, never skips
    for (const key of listed.keys ?? []) existing.add(canonicalListedKey(key));
    if (!listed.nextCursor) break;
    cursor = listed.nextCursor;
  }
  return existing;
}

/**
 * Back-fill an existing replica from the primary — the catch-up
 * counterpart to mirror-on-write, for objects that predate the replica or
 * were written while it was unreachable.
 *
 * One call copies at most `limit` objects and then returns; the walk's
 * position and running totals are PERSISTED on the pool entry, so the
 * caller only has to ask for the next batch. That keeps a huge bucket from
 * tying up one request, survives a browser reload or a server restart, and
 * means promotion readiness is decided from state the server recorded
 * itself rather than a number a client sent back.
 */
export async function syncStorageReplica(
  serverConfig: ServerConfig,
  opts: ReplicaSyncOptions,
): Promise<ReplicaSyncResult> {
  const pool = await readStoragePool(serverConfig);
  if (!pool.primary) return { ok: false, error: 'No primary storage provider is configured' };
  if (opts.target === pool.primary) return { ok: false, error: 'The primary cannot be synced onto itself' };

  const targetEntry = pool.providers[opts.target];
  if (!targetEntry) return { ok: false, error: `Storage provider ${opts.target} is not configured` };

  const primaryConfig = mapDBConfigToStorage(pool.primary, pool.providers[pool.primary]?.config ?? {});
  const targetConfig = mapDBConfigToStorage(opts.target, targetEntry.config);

  // An unfinished walk this same primary started is what "continue" means.
  const stored = targetEntry.sync;
  const continuable = !opts.restart && !!stored && !stored.done && stored.from === pool.primary;

  // Asking to continue without naming a prefix resumes the walk that is
  // actually in flight. Silently defaulting to '' instead would abandon a
  // prefix-scoped walk halfway and start a whole-namespace one under the
  // same name — which is how a partial walk could end up claiming the
  // promotion readiness only a full one may grant.
  const requestedPrefix =
    opts.prefix !== undefined ? opts.prefix
      : continuable ? stored!.prefix
        : '';
  const prefix = requestedPrefix.replace(/^\/+/, '');
  if (prefix) {
    try {
      assertSafeStorageKey(prefix);
    } catch (err) {
      return { ok: false, error: err instanceof StorageKeyError ? err.message : 'Invalid sync prefix' };
    }
  }

  const limit = Math.min(Math.max(opts.limit ?? SYNC_DEFAULT_LIMIT, 1), SYNC_MAX_LIMIT);

  // Continue only when it is genuinely the same walk — a different prefix
  // starts over rather than resuming into an unrelated position.
  const resumable = continuable && stored!.prefix === prefix;

  const cursor = decodeSyncCursor(resumable ? stored!.cursor : null);
  const runningTotal = resumable
    ? { ...stored!.total }
    : { scanned: 0, copied: 0, skipped: 0, failed: 0 };
  // The whole walk — not this batch — is what readiness is judged against, so
  // a gap recorded at any point during it must invalidate the proof.
  const walkStartedAt = resumable ? stored!.startedAt : new Date().toISOString();

  const listed = await listWithConfig(primaryConfig, prefix, cursor.p ?? undefined);
  if (!listed.success) return { ok: false, error: listed.error ?? 'Listing the primary failed' };

  // Sorted so an offset into this page addresses the same key on any
  // re-listing, whatever order the provider walked its objects in.
  const pageKeys = (listed.keys ?? []).map(canonicalListedKey).sort();
  const batchKeys = pageKeys.slice(cursor.o, cursor.o + limit);

  const existing = await listExistingKeys(targetConfig, prefix);

  const batch = { scanned: batchKeys.length, copied: 0, skipped: 0, failed: 0 };
  const errors: string[] = [];

  for (const key of batchKeys) {
    if (existing.has(key)) {
      batch.skipped++;
      continue;
    }
    const downloaded = await downloadWithConfig(primaryConfig, key);
    if (!downloaded.success || !downloaded.data) {
      batch.failed++;
      if (errors.length < 10) errors.push(`${key}: ${downloaded.error ?? 'download failed'}`);
      continue;
    }
    // A file the primary holds is copied whatever its size, as a mirrored write
    // is: max_file_size limits what people upload.
    const uploaded = await uploadWithConfig({ ...targetConfig, maxFileSizeMB: Infinity }, {
      fileKey: key,
      data: downloaded.data,
      contentType: contentTypeForKey(key),
    });
    if (uploaded.success) {
      batch.copied++;
    } else {
      batch.failed++;
      if (errors.length < 10) errors.push(`${key}: ${uploaded.error ?? 'upload failed'}`);
    }
  }

  // Where the next batch starts: further into this page while keys remain,
  // otherwise the provider's next page, otherwise nowhere.
  const consumed = cursor.o + batchKeys.length;
  const nextCursor: ReplicaSyncCursor | null =
    consumed < pageKeys.length
      ? { p: cursor.p, o: consumed }
      : listed.nextCursor
        ? { p: listed.nextCursor, o: 0 }
        : null;

  const total = {
    scanned: runningTotal.scanned + batch.scanned,
    copied: runningTotal.copied + batch.copied,
    skipped: runningTotal.skipped + batch.skipped,
    failed: runningTotal.failed + batch.failed,
  };

  const done = nextCursor === null;
  // Promotion readiness is only earned by a completed walk of the vendor's
  // WHOLE namespace with nothing left unfixed — a prefix-scoped or partly
  // failed walk proves nothing about the objects it never looked at.
  const markedSynchronized = done && total.failed === 0 && prefix === '';

  // Persist through the targeted writer, not a whole-pool write: this batch
  // has been doing provider I/O for a while, and the pool snapshot it started
  // from may be stale. The RPC refuses if the vendor's credentials changed
  // under it, if the primary moved, or if a replication gap was recorded
  // since the walk began — so an old-config walk can never mark a new bucket
  // synchronized.
  const nextSync = {
    prefix,
    from: pool.primary,
    startedAt: walkStartedAt,
    cursor: nextCursor ? encodeSyncCursor(nextCursor) : null,
    total,
    done,
    updatedAt: new Date().toISOString(),
  };

  const persisted = await persistReplicaSync(serverConfig, {
    provider: opts.target,
    sync: nextSync,
    markSynced: markedSynchronized,
    expectedConfig: targetEntry.config,
    expectedPrimary: pool.primary,
    walkStartedAt,
  });

  if (!persisted.ok) {
    return {
      ok: false,
      error: persisted.error === 'config_changed'
        ? 'This vendor\u2019s settings changed while the sync was running — the walk was abandoned. Start it again.'
        : persisted.error === 'primary_changed'
          ? 'The primary changed while the sync was running — the walk was abandoned. Start it again.'
          : persisted.error === 'replication_gap_during_walk'
            ? 'A mirrored write failed while this sync was running, so the walk cannot prove the vendor is complete. Run it again.'
            : `Could not record sync progress: ${persisted.error}`,
    };
  }

  // The target misses a file the primary holds: whatever an earlier walk
  // proved is no longer so.
  if (batch.failed > 0) {
    await markReplicaDirty(serverConfig, opts.target, `sync_failed: ${errors[0] ?? 'unknown'}`.slice(0, 500));
  }

  return {
    ok: true,
    report: {
      target: opts.target,
      prefix,
      batch,
      total,
      errors,
      nextCursor: nextSync.cursor,
      done,
      markedSynchronized,
    },
  };
}

/**
 * Test storage connection with a real upload + delete.
 */
const BUNNY_REGION_RE = /^[a-z0-9]{1,10}$/i;
const BUNNY_ZONE_RE = /^[a-z0-9_-]{1,64}$/i;

/**
 * Why a "Test" may not send this config's request, or null. The test routes
 * take the endpoint from the Super Admin's form (/api/storage/test straight
 * from the request body) and answer with part of the response body, so the
 * address must be a public https host (checkOutboundUrl) and Bunny's region
 * and zone, which go into its host name and path, plain names.
 */
async function storageTestTargetError(config: StorageConfig): Promise<string | null> {
  if (config.provider === 'local') return null;
  if (config.provider === 'bunny_storage') {
    if (config.region && !BUNNY_REGION_RE.test(config.region)) return 'Invalid Bunny region';
    if (!config.storageZone || !BUNNY_ZONE_RE.test(config.storageZone)) return 'Invalid Bunny storage zone';
    return null;
  }
  const check = await checkOutboundUrl(getS3Endpoint(config));
  return check.ok ? null : `Storage endpoint refused: it must be a public https address (${(check as { reason?: string }).reason})`;
}

export async function testStorageConnection(config: StorageConfig): Promise<{
  success: boolean;
  latencyMs: number;
  error?: string;
}> {
  const testKey = `_test/${Date.now()}.txt`;
  const testData = Buffer.from('connectivity test');
  const start = Date.now();

  const handler = uploadHandlers[config.provider];
  const delHandler = deleteHandlers[config.provider];

  if (!handler) return { success: false, latencyMs: 0, error: `Unknown provider: ${config.provider}` };

  const targetError = await storageTestTargetError(config);
  if (targetError) return { success: false, latencyMs: 0, error: targetError };

  try {
    const result = await handler(config, {
      fileKey: testKey,
      data: testData,
      contentType: 'text/plain',
    });

    if (!result.success) return { success: false, latencyMs: Date.now() - start, error: result.error };

    // Cleanup
    if (delHandler) await delHandler(config, testKey);

    return { success: true, latencyMs: Date.now() - start };
  } catch (err: unknown) {
    return { success: false, latencyMs: Date.now() - start, error: err instanceof Error ? err.message : String(err) };
  }
}
