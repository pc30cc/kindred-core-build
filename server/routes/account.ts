/**
 * ACCOUNT ROUTES — self-service for the currently authenticated user.
 *
 * Auth: first-party session cookie (server/lib/workspaceAuth.ts).
 * Storage: the account avatar is a global, user-owned asset — it is
 *   uploaded through the owner-resolved storage primitives
 *   (uploadForOwner/deleteForOwner with owner: {kind:'user', userId}),
 *   which resolve the platform-wide default provider (no dependency on
 *   any workspace membership). Object key convention:
 *   `users/<userId>/avatar/<uuid>.<ext>` (server/services/storage/keys.ts's
 *   userAvatarKey()). See docs/STORAGE_ARCHITECTURE_AUDIT.md §4/§9.
 *
 *   Workspace icon/branding is workspace-owned, uploaded through
 *   uploadForOwner/deleteForOwner with owner:{kind:'workspace', workspaceId},
 *   under the canonical `workspace/<workspaceId>/branding/<uuid>-<name>`
 *   shape (workspaceBrandingKey()). The pre-migration `branding/<workspaceId>/...`
 *   shape (no `workspace/` root) remains a registered legacy pattern in
 *   server/services/storage/keys.ts for READS/CLEANUP of icons uploaded
 *   before this migration only — no producer writes it anymore.
 *
 * Backward compatibility: this router is purely additive; existing
 * profile reads via Supabase RLS continue to work.
 */

import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { uploadFile, deleteFile, uploadForOwner, deleteForOwner } from '../services/storage/index.js';
import { createStorageUrlResolver, hydrateUserAvatars } from '../services/storage/urlResolver.js';
import { userAvatarKey, workspaceBrandingKey } from '../services/storage/keys.js';
import { resolveVisitorGeo } from '../services/geo/index.js';
import { hashIp, getClientIp } from '../utils/clientIp.js';
import { issueVerificationEmail } from '../services/auth-email.js';
import { takeAuthLinkQuota } from '../services/auth/linkQuota.js';
import { requireUser as requireSessionUser, authorizeWorkspaceAccessFor } from '../lib/workspaceAuth.js';
import { storageUploadAllowed } from '../services/billing/planStops.js';
import { findIdentityById } from '../services/auth/identity.js';
import { hashPassword, verifyPassword, InvalidPasswordError } from '../services/auth/password.js';
import { forgetLoginFailures } from '../middleware/security.js';
import { SESSION_COOKIE_NAME, validateSessionToken, revokeSession, revokeAllSessions, listActiveSessions } from '../services/auth/sessions.js';
import { runInBackground } from '../services/jobs/background.js';
import { endTeamCallsOfMember } from '../services/calls/teamCallLifecycle.js';
import { readSessionToken } from '../lib/sessionTransport.js';
import { disableOtherDevices } from '../services/push/devices.js';
import { storeWebsite, websiteEdit } from '../services/ownerWebsite.js';
import { disconnectMember } from '../services/realtime/memberConnections.js';

export const accountRouter = Router();

// ── Shared request/row shapes ───────────────────────────────────────
// Express's base Request has no knowledge of the fields this router's own
// middleware attaches — declared here instead of scattering `as any`.

interface AuthUser {
  id: string;
  email: string | null;
  phone: string | null;
  email_confirmed_at: string | null;
  created_at: string;
  user_metadata: { full_name: string | null };
}

type AuthedRequest = Request & {
  serverConfig: ServerConfig;
  authUser: AuthUser;
  currentSessionId?: string | null;
};

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

// ── Auth middleware ───────────────────────────────────────────────
// Builds a `req.authUser` shaped like the old Supabase Auth user object
// (id/email/phone/email_confirmed_at/user_metadata.full_name) so downstream
// handlers below didn't need individual rewrites — but every field now
// comes from `profiles`/`user_credentials`, not `auth.users`.
async function requireUser(req: Request, res: Response, next: NextFunction) {
  const authedReq = req as AuthedRequest;
  const config = authedReq.serverConfig;
  // DB lookups below can throw (e.g. findIdentityById on a DB error). Keep
  // them inside try/catch — but NOT next(), which runs the downstream
  // handlers synchronously and must not have their errors caught here.
  try {
    const userId = await requireSessionUser(req, res);
    if (!userId) return;
    const identity = await findIdentityById(config, userId);
    if (!identity) {
      res.status(401).json({ error: 'Account not found' });
      return;
    }
    authedReq.authUser = {
      id: identity.id,
      email: identity.email,
      phone: identity.phone,
      email_confirmed_at: identity.emailVerifiedAt,
      created_at: identity.createdAt,
      user_metadata: { full_name: identity.fullName },
    };
    // Cheap second read of the already-validated cookie to expose the
    // first-party sessionId to route handlers (Active Sessions UI) without
    // widening requireSessionUser's return type for its ~15 other callers.
    // Never re-derived from a JWT payload — this is the same server-side
    // validateSessionToken() every other authenticated route already trusts.
    const session = await validateSessionToken(config, readSessionToken(req).token);
    authedReq.currentSessionId = session?.sessionId ?? null;
  } catch (err) {
    console.error('[account] auth lookup failed:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Internal server error' });
    return;
  }
  next();
}

accountRouter.use(requireUser);

// ── Helper: get user's primary workspace ──────────────────────────
// Only used now as a fallback for cleaning up pre-migration avatar objects
// (see cleanupPreviousAvatar) — new avatar uploads no longer depend on
// workspace membership at all.
async function getUserPrimaryWorkspaceId(config: ServerConfig, userId: string): Promise<string | null> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('workspace_members')
    .select('workspace_id, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  return (data as { workspace_id?: string } | null)?.workspace_id ?? null;
}

// ── GET /api/account/me ───────────────────────────────────────────
accountRouter.get('/me', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    const sb = getServiceClient(config);

    const { data: profile } = await sb
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle();

    return res.json({
      id: user.id,
      email: user.email,
      email_confirmed_at: user.email_confirmed_at ?? null,
      phone: user.phone ?? null,
      created_at: user.created_at,
      // The row holds only the avatar's storage key; the link is derived for
      // whichever provider is primary right now.
      profile: (await hydrateUserAvatars(config, profile ? [profile] : []))[0] ?? null,
    });
  } catch (err: unknown) {
    return res.status(500).json({ error: errorMessage(err, 'Failed to load account') });
  }
});

// ── PATCH /api/account/me ─────────────────────────────────────────
const updateProfileSchema = z.object({
  full_name: z.string().trim().max(120).nullable().optional(),
  first_name: z.string().trim().max(60).optional(),
  last_name: z.string().trim().max(60).optional(),
  preferred_locale: z.string().trim().min(2).max(10).nullable().optional(),
  company_name: z.string().trim().max(120).nullable().optional(),
  website_domain: z.string().trim().max(255).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
});

accountRouter.patch('/me', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors });
    }
    // The website is fixed once registered (owner, 2026-10-28;
    // services/ownerWebsite.ts): the same one again saves, any other value
    // (null and '' included) is refused; until a workspace holds it, it may
    // be set or replaced, checked as at signup, never cleared.
    const website = await websiteEdit(config, user.id, parsed.data.website_domain);
    if (website.ok === false) return res.status(website.status).json({ error: website.code, code: website.code });
    const sb = getServiceClient(config);
    if (website.write) await storeWebsite(config, user.id, website.write);

    // Compose full_name from first/last if provided explicitly
    const updates: Record<string, unknown> = {};
    if (parsed.data.first_name !== undefined || parsed.data.last_name !== undefined) {
      const first = (parsed.data.first_name ?? '').trim();
      const last = (parsed.data.last_name ?? '').trim();
      const combined = [first, last].filter(Boolean).join(' ').trim();
      if (combined) updates.full_name = combined;
    }
    for (const k of ['full_name', 'preferred_locale', 'company_name'] as const) {
      if (parsed.data[k] !== undefined) updates[k] = parsed.data[k];
    }

    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date().toISOString();
      const { error: profileErr } = await sb
        .from('profiles')
        .update(updates)
        .eq('id', user.id);
      if (profileErr) {
        return res.status(500).json({ error: profileErr.message });
      }
    }

    if (parsed.data.phone !== undefined) {
      const { error: phoneErr } = await sb
        .from('profiles')
        .update({ phone: parsed.data.phone || null })
        .eq('id', user.id);
      if (phoneErr) {
        return res.status(400).json({ error: phoneErr.message });
      }
    }
    // The name shows in the widget's team stack.
    publishCacheInvalidation([`user:${user.id}`]);

    const { data: profile } = await sb
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle();

    return res.json({ success: true, profile: (await hydrateUserAvatars(config, profile ? [profile] : []))[0] ?? null });
  } catch (err: unknown) {
    return res.status(500).json({ error: errorMessage(err, 'Failed to update profile') });
  }
});

// ── POST /api/account/avatar ──────────────────────────────────────
const avatarSchema = z.object({
  data: z.string().min(10), // base64
  contentType: z.string().regex(/^image\/(png|jpe?g|webp|gif)$/i),
  fileName: z.string().max(160).optional(),
});

function extFromContentType(ct: string): string {
  const m = ct.toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  return 'jpg';
}

interface ProfileRow {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  avatar_storage_key: string | null;
  updated_at: string;
  [key: string]: unknown;
}

async function ensureProfileRow(config: ServerConfig, user: AuthUser): Promise<ProfileRow> {
  const sb = getServiceClient(config);
  const { data: profile, error } = await sb
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load profile row: ${error.message}`);
  }

  if (profile) return profile as ProfileRow;

  const seed = {
    id: user.id,
    email: user.email ?? '',
    full_name: user.user_metadata?.full_name?.trim() || null,
    avatar_url: null,
    updated_at: new Date().toISOString(),
  };

  const { data: inserted, error: insertError } = await sb
    .from('profiles')
    .upsert(seed, { onConflict: 'id' })
    .select('*')
    .maybeSingle();

  if (insertError) {
    throw new Error(`Failed to create profile row: ${insertError.message}`);
  }

  if (!inserted) {
    throw new Error('Profile row could not be created');
  }

  return inserted as ProfileRow;
}

/**
 * Best-effort delete of the previous avatar object.
 *
 * Rows written by the canonical uploader carry avatar_storage_key and are
 * deleted through the user-owned storage path (deleteForOwner) — no
 * workspace involved. Rows from before this migration only have the old
 * `avatars/<userId>/...` URL, which was originally written through
 * whichever workspace happened to be the user's primary membership at
 * upload time — so it must still be deleted the same way (allowLegacyKey)
 * until the object itself is replaced or backfilled.
 */
async function cleanupPreviousAvatar(
  config: ServerConfig,
  userId: string,
  prevProfile: Pick<ProfileRow, 'avatar_url' | 'avatar_storage_key'> | null,
): Promise<void> {
  const prevKey = prevProfile?.avatar_storage_key;
  if (prevKey) {
    await deleteForOwner(config, { kind: 'user', userId }, prevKey).catch(() => undefined);
    return;
  }

  const legacy = await legacyAvatarFile(config, userId, prevProfile?.avatar_url);
  if (legacy) await deleteFile(config, legacy.workspaceId, legacy.key, { allowLegacyKey: true }).catch(() => undefined);
}

/** The object of an avatar only its old `avatars/<userId>/...` URL names, and the workspace it was written through. */
async function legacyAvatarFile(
  config: ServerConfig,
  userId: string,
  avatarUrl: string | null | undefined,
): Promise<{ workspaceId: string; key: string } | null> {
  if (!avatarUrl) return null;
  const idx = avatarUrl.indexOf(`/avatars/${userId}/`);
  if (idx < 0) return null;
  const workspaceId = await getUserPrimaryWorkspaceId(config, userId);
  return workspaceId ? { workspaceId, key: avatarUrl.slice(idx + 1) } : null; // without the leading slash
}

accountRouter.post('/avatar', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    const parsed = avatarSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors });
    }

    const buffer = Buffer.from(parsed.data.data, 'base64');
    if (buffer.length === 0) {
      return res.status(400).json({ error: 'Empty file' });
    }
    if (buffer.length > 10 * 1024 * 1024) {
      return res.status(413).json({ error: 'Avatar must be smaller than 10 MB' });
    }

    const existingProfile = await ensureProfileRow(config, user);

    const ext = extFromContentType(parsed.data.contentType);
    const fileKey = userAvatarKey({ userId: user.id, ext });

    const result = await uploadForOwner(config, {
      owner: { kind: 'user', userId: user.id },
      fileKey,
      data: buffer,
      contentType: parsed.data.contentType,
    });

    if (!result.success || !result.url) {
      return res.status(500).json({ error: result.error || 'Upload failed' });
    }

    const sb = getServiceClient(config);

    await cleanupPreviousAvatar(config, user.id, existingProfile);

    // KEY ONLY. `avatar_url` is explicitly cleared rather than left alone:
    // a URL written under a previous primary must not survive next to the
    // key that replaces it, or a reader falling back to it would keep
    // serving the retired provider. The link the client gets back is
    // derived from the key through the same resolver every read path uses.
    const storedKey = result.fileKey ?? fileKey;
    const { data: savedProfile, error: saveError } = await sb
      .from('profiles')
      .update({
        avatar_url: null,
        avatar_storage_key: storedKey,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id)
      .select('id, avatar_storage_key')
      .maybeSingle();

    if (saveError) {
      console.error('[account] avatar persistence error:', saveError.message, { userId: user.id, fileKey });
      return res.status(500).json({ error: 'Avatar uploaded but profile update failed' });
    }

    if (!savedProfile?.id || !savedProfile.avatar_storage_key) {
      console.error('[account] avatar persistence missing row:', { userId: user.id, fileKey });
      return res.status(500).json({ error: 'Avatar uploaded but profile row was not updated' });
    }
    publishCacheInvalidation([`user:${user.id}`]);

    return res.json({
      success: true,
      url: await createStorageUrlResolver(config).user(user.id, savedProfile.avatar_storage_key),
      fileKey: result.fileKey,
      provider: 'resolved',
    });
  } catch (err: unknown) {
    console.error('[account] avatar upload error:', err);
    return res.status(500).json({ error: errorMessage(err, 'Avatar upload failed') });
  }
});

// ── DELETE /api/account/avatar ────────────────────────────────────
accountRouter.delete('/avatar', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    const sb = getServiceClient(config);

    const { data: prevProfile } = await sb
      .from('profiles')
      .select('avatar_url, avatar_storage_key')
      .eq('id', user.id)
      .maybeSingle();

    await cleanupPreviousAvatar(config, user.id, prevProfile as Pick<ProfileRow, 'avatar_url' | 'avatar_storage_key'> | null);

    await sb
      .from('profiles')
      .update({ avatar_url: null, avatar_storage_key: null, updated_at: new Date().toISOString() })
      .eq('id', user.id);
    publishCacheInvalidation([`user:${user.id}`]);

    return res.json({ success: true });
  } catch (err: unknown) {
    return res.status(500).json({ error: errorMessage(err, 'Failed to remove avatar') });
  }
});

// ── POST /api/account/change-password ─────────────────────────────
// Verifies the current password against the stored Argon2id hash, then
// writes the new one. First-party — no Supabase Auth involved.
//
// A session stolen before the change must not survive it: after a
// successful write, every OTHER active first-party session for this user
// is revoked (revoke_reason='password_changed') — the caller's own current
// session (req.currentSessionId, set by this router's requireUser above)
// is deliberately exempted so changing your password doesn't also log you
// out of the tab you did it from. The write and the revocation happen
// inside one `change_password_and_revoke_sessions` SECURITY DEFINER call
// (database/migrations/031_change_password_revoke_sessions.sql) so a
// failure partway through can never leave the password changed with the
// old sessions still live.
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(255),
  newPassword: z.string().min(8).max(255),
});

accountRouter.post('/change-password', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    const currentSessionId: string | null = (req as AuthedRequest).currentSessionId ?? null;
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'New password must be at least 8 characters' });
    }

    if (!user.email) {
      return res.status(400).json({ error: 'Account has no email' });
    }

    const sb = getServiceClient(config);
    const { data: cred, error: credErr } = await sb
      .from('user_credentials')
      .select('password_hash')
      .eq('user_id', user.id)
      .maybeSingle();
    if (credErr) {
      return res.status(500).json({ error: credErr.message });
    }
    if (!cred?.password_hash || !(await verifyPassword(cred.password_hash, parsed.data.currentPassword))) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    let newHash: string;
    try {
      newHash = await hashPassword(parsed.data.newPassword);
    } catch (err) {
      if (err instanceof InvalidPasswordError) {
        return res.status(400).json({ error: err.message });
      }
      throw err;
    }

    const { data: revokedCount, error: rpcErr } = await sb.rpc('change_password_and_revoke_sessions', {
      _user_id: user.id,
      _new_password_hash: newHash,
      _except_session_id: currentSessionId,
    });
    if (rpcErr) {
      return res.status(500).json({ error: rpcErr.message });
    }
    void disconnectMember(config, user.id);
    // Their other devices sign in again with the new password: none waits
    // for a lock the old one started.
    forgetLoginFailures(user.email);

    return res.json({ success: true, revoked_sessions: revokedCount ?? 0 });
  } catch (err: unknown) {
    return res.status(500).json({ error: errorMessage(err, 'Failed to change password') });
  }
});

// ── POST /api/account/resend-verification ─────────────────────────
// Authenticated re-send of the account verification email.
//
// Unlike the public /api/auth-email/resend-verification endpoint (which must
// stay enumeration-safe and therefore always answers 200), this route knows
// exactly who is asking, so it can report the REAL outcome back to the UI:
//   - 200 { sent: true }            → the email provider accepted it (with
//                                      `queued: true`: it is being retried)
//   - 200 { already_verified: true }→ nothing to do
//   - 429 { retry_after_seconds }   → one a minute, five an hour, counted
//                                      with the public form's and the
//                                      sign-up's (services/auth/linkQuota.ts)
//   - 502 { error: 'email_send_failed' } → provider rejected / not configured
//
// Delivery goes through the same self-hosted registry as signup
// (services/auth-email.ts → services/email → the active email provider),
// so no Supabase built-in mail is involved.
accountRouter.post('/resend-verification', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    const email: string | undefined = user?.email ?? undefined;
    if (!email) return res.status(400).json({ error: 'Account has no email' });

    // Canonical verification state, set by this router's own requireUser
    // middleware from identity.emailVerifiedAt (user_credentials) — NOT
    // `user_metadata.app_email_verified`, which this middleware never
    // populates (dead condition: an already-verified caller could hit this
    // every time and mint another token/email indefinitely).
    if (user?.email_confirmed_at) {
      return res.json({ success: true, already_verified: true });
    }

    const quota = await takeAuthLinkQuota(config, 'verify', user.id);
    if (quota.allowed === false) {
      return res.status(429).json({ error: 'too_many_requests', retry_after_seconds: quota.retryAfterSeconds });
    }

    const rawLocale = typeof req.body?.locale === 'string' ? req.body.locale : 'en';
    const locale = /^[a-zA-Z-]{2,5}$/.test(rawLocale) ? rawLocale : 'en';

    const result = await issueVerificationEmail(config, {
      userId: user.id,
      email,
      fullName: user?.user_metadata?.full_name || null,
      locale,
      ipAddress: getClientIp(req) || null,
    });

    if (!result.success) {
      console.error('[account] resend-verification failed:', result.error);
      return res.status(502).json({ error: 'email_send_failed' });
    }

    // `queued`: the provider did not take it at once, and the outbox tries
    // again for as long as the link works; it may take a few minutes.
    return res.json({ success: true, sent: true, email, ...(result.queued ? { queued: true } : {}) });
  } catch (err: unknown) {
    console.error('[account] resend-verification error:', errorMessage(err, String(err)));
    return res.status(500).json({ error: 'Failed to send verification email' });
  }
});

// ─── SECURITY: Active sessions + login history ───────────────────
//
// Reads the first-party `public.auth_sessions` table via service-role
// (see server/services/auth/sessions.ts for the full table shape and
// listActiveSessions()) — never Supabase's own `auth.sessions`, which this
// app's users don't populate under first-party auth. Columns read:
//   id, created_at, expires_at, ip_address, user_agent
//
// `login_attempts` (already in our schema) powers the recent login history.

/**
 * What to call a session, from the only thing it recorded about itself.
 *
 * This feeds one screen — Settings → Security, where an operator looks down
 * a list of their own sessions for one they do not recognise. Getting a label
 * wrong there is not cosmetic: "Desktop" against the phone in their hand is
 * the row they would revoke.
 */
export function parseUserAgent(ua: string | null): { browser: string; os: string; device: string } {
  if (!ua) return { browser: 'Unknown', os: 'Unknown', device: 'Unknown' };
  const lower = ua.toLowerCase();

  // The iPhone app first, because it is not a browser and says so only by
  // naming itself: `Webyar/1 CFNetwork/… Darwin/…` carries no
  // "iphone", no "mobile" and no "ios", so every rule below read it as a
  // desktop running an unknown browser. The operator's own phone was the top
  // row of that list, labelled Desktop. Builds from before the app's project
  // was renamed call themselves `WebyarNative/…`, and are still signed in.
  if (/^webyar(native)?\/\S+ cfnetwork\//.test(lower)) {
    return { browser: 'Webyar', os: 'iOS', device: 'Mobile' };
  }
  // RESPOK's build of the same app (the International edition's) names
  // itself the same way: `RESPOK/<build> CFNetwork/… Darwin/…`.
  if (/^respok\/\S+ cfnetwork\//.test(lower)) {
    return { browser: 'RESPOK', os: 'iOS', device: 'Mobile' };
  }
  // The Android apps name themselves too (`appUserAgent` in the app's
  // ApiClient.kt): `<brand>/<versionCode> (Android 15)`.
  if (/^webyar\/\S+ \(android\b/.test(lower)) {
    return { browser: 'Webyar', os: 'Android', device: 'Mobile' };
  }
  if (/^respok\/\S+ \(android\b/.test(lower)) {
    return { browser: 'RESPOK', os: 'Android', device: 'Mobile' };
  }
  // Their earlier versions sent only their HTTP library's default name, and
  // those sessions live for months. Nothing else signs in under it.
  if (lower === 'ktor-client') return { browser: 'Unknown', os: 'Android', device: 'Mobile' };

  let browser = 'Unknown';
  // The iOS builds first. Every browser on iOS is WebKit underneath and says
  // so — Firefox for iOS ships "FxiOS/… Safari/605.1.15" — so the generic
  // rules below answer "Safari" for all of them.
  if (lower.includes('edgios/') || lower.includes('edg/')) browser = 'Edge';
  else if (lower.includes('crios/')) browser = 'Chrome';
  else if (lower.includes('fxios/')) browser = 'Firefox';
  else if (lower.includes('opt/') || lower.includes('opr/') || lower.includes('opera')) browser = 'Opera';
  else if (lower.includes('chrome/') && !lower.includes('chromium')) browser = 'Chrome';
  else if (lower.includes('firefox/')) browser = 'Firefox';
  else if (lower.includes('safari/')) browser = 'Safari';

  let os = 'Unknown';
  // iOS BEFORE macOS. An iPhone announces "CPU iPhone OS 18_7 like Mac OS
  // X", which contains "mac os x" — so testing for the Mac first called
  // every iPhone a Mac, and the list read "Mobile · macOS · Safari".
  if (lower.includes('iphone') || lower.includes('ipad') || lower.includes('ipod')) os = 'iOS';
  else if (lower.includes('android')) os = 'Android';
  else if (lower.includes('windows nt')) os = 'Windows';
  else if (lower.includes('mac os x') || lower.includes('macintosh')) os = 'macOS';
  else if (lower.includes('linux')) os = 'Linux';

  // Tablet before mobile: an iPad's user agent carries "Mobile/15E148" too.
  let device = 'Unknown';
  if (lower.includes('ipad') || lower.includes('tablet')) device = 'Tablet';
  else if (lower.includes('mobile') || lower.includes('iphone') || lower.includes('android')) device = 'Mobile';
  // Only something we recognised as a computer is called one. A script, a
  // curl, anything unrecognised used to be filed under "Desktop", which put
  // it in the same row as any other unrecognised client — including, before
  // the rule above, the app itself.
  else if (os !== 'Unknown') device = 'Desktop';

  return { browser, os, device };
}

async function enrichIpForDisplay(config: ServerConfig, rawIp: string | null) {
  if (!rawIp) {
    return { ip_display: '', country: null as string | null, country_code: null as string | null, city: null as string | null, region: null as string | null };
  }
  try {
    const geo = await resolveVisitorGeo(config, null, {
      raw_ip: rawIp,
      ip_hash: hashIp(rawIp),
    });
    return {
      // Own-account security page: show the real address, not a masked one,
      // so the operator can match it with the resolved location.
      ip_display: rawIp,
      country: geo.country,
      country_code: geo.country_code,
      city: geo.city,
      region: geo.region,
    };
  } catch {
    return { ip_display: rawIp, country: null, country_code: null, city: null, region: null };
  }
}

/**
 * GET /api/account/security/sessions
 * Lists every active first-party session (`public.auth_sessions`, written
 * by createSession()) for the current user, enriched with parsed UA + geo
 * (best-effort). The current session id comes from the already-validated
 * gs_session cookie (req.currentSessionId, set by this router's own
 * requireUser middleware) — never from decoding a token payload.
 *
 * GoTrue-off closure: this used to describe/manage Supabase's own
 * `auth.sessions` (via account_list_auth_sessions), a table this app's
 * users never populate under first-party auth — the list was always empty
 * or stale. It's now backed by the actual session store `requireUser`
 * itself authenticates against.
 */
accountRouter.get('/security/sessions', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    const currentSessionId: string | null = (req as AuthedRequest).currentSessionId ?? null;

    const rows = await listActiveSessions(config, user.id);

    const enriched = await Promise.all(rows.map(async (row) => {
      const ua = parseUserAgent(row.user_agent as string | null);
      const geo = await enrichIpForDisplay(config, row.ip_address as string | null);
      return {
        id: row.id,
        is_current: currentSessionId ? row.id === currentSessionId : false,
        created_at: row.created_at,
        // auth_sessions is a fixed-TTL, non-sliding session store (see
        // sessions.ts's design note) — there is no separate "last active"
        // timestamp to report, so this intentionally mirrors created_at
        // rather than fabricating one.
        last_active_at: row.created_at,
        not_after: row.expires_at,
        user_agent_raw: row.user_agent,
        browser: ua.browser,
        os: ua.os,
        device: ua.device,
        ip: geo.ip_display,
        country: geo.country,
        country_code: geo.country_code,
        city: geo.city,
        region: geo.region,
      };
    }));

    return res.json({ sessions: enriched, current_session_id: currentSessionId });
  } catch (err: unknown) {
    console.error('[account/security] sessions error:', err);
    return res.status(500).json({ error: errorMessage(err, 'Failed to load sessions') });
  }
});

/**
 * DELETE /api/account/security/sessions/:id
 * Revoke a single session by id (or `?all=1` to revoke every OTHER active
 * session, keeping the caller's own current one alive).
 *
 * IDOR guard: revokeSession() itself has no ownership check (by design —
 * it's a generic primitive also used by logout/password-reset/admin-action
 * flows with their own already-verified target), so this route loads the
 * target row first and rejects (404, not 403 — no existence leak) if it
 * doesn't belong to the caller, before ever calling revokeSession().
 */
accountRouter.delete('/security/sessions/:id', async (req, res) => {
  try {
    const authedReq = req as unknown as AuthedRequest;
    const config = authedReq.serverConfig;
    const user = authedReq.authUser;
    const currentSessionId: string | null = authedReq.currentSessionId ?? null;
    const sessionId = String(req.params.id || '').trim();
    const all = req.query.all === '1' || req.query.all === 'true';

    if (!all && !sessionId) {
      return res.status(400).json({ error: 'Missing session id' });
    }

    if (all) {
      const revoked = await revokeAllSessions(config, user.id, 'logout', currentSessionId ?? undefined);
      // The phones signed out stop receiving notifications too: the database
      // turns off the devices whose session ended (migration 317). The iPhone
      // app also names its own device (`keep_device`, the id it registers for
      // push with), which covers a registration from before that link. Best
      // effort — the sign-out itself has already happened.
      const keepDevice = typeof req.query.keep_device === 'string' ? req.query.keep_device.trim().slice(0, 200) : '';
      const pushDevicesDisabled = keepDevice
        ? await disableOtherDevices(config, user.id, keepDevice).catch(() => 0)
        : 0;
      return res.json({ success: true, revoked, push_devices_disabled: pushDevicesDisabled });
    }

    const sb = getServiceClient(config);
    const { data: target } = await sb
      .from('auth_sessions')
      .select('id, user_id')
      .eq('id', sessionId)
      .maybeSingle();
    if (!target || (target as { user_id?: string }).user_id !== user.id) {
      return res.status(404).json({ error: 'Session not found' });
    }

    await revokeSession(config, sessionId, 'logout');
    void disconnectMember(config, user.id);
    return res.json({ success: true });
  } catch (err: unknown) {
    console.error('[account/security] revoke error:', err);
    return res.status(500).json({ error: errorMessage(err, 'Failed to revoke session') });
  }
});

/**
 * GET /api/account/security/login-history
 * Returns the most recent login attempts (success + failure) from the
 * `login_attempts` table, scoped to the caller's email.
 */
accountRouter.get('/security/login-history', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    if (!user.email) return res.json({ entries: [] });
    const sb = getServiceClient(config);

    const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 100);

    const { data, error } = await sb
      .from('login_attempts')
      .select('id, email, ip_address, success, created_at')
      .eq('email', user.email.trim().toLowerCase())
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      console.error('[account/security] login history error:', error.message);
      return res.status(500).json({ error: 'Failed to load login history' });
    }

    interface LoginAttemptRow {
      id: string;
      created_at: string;
      success: boolean;
      ip_address: string | null;
    }

    const entries = await Promise.all(((data ?? []) as LoginAttemptRow[]).map(async (row) => {
      const geo = await enrichIpForDisplay(config, row.ip_address);
      return {
        id: row.id,
        created_at: row.created_at,
        success: !!row.success,
        ip: geo.ip_display,
        country: geo.country,
        country_code: geo.country_code,
        city: geo.city,
        region: geo.region,
      };
    }));

    return res.json({ entries });
  } catch (err: unknown) {
    console.error('[account/security] login-history error:', err);
    return res.status(500).json({ error: errorMessage(err, 'Failed to load login history') });
  }
});

// ─── WORKSPACE ICON UPLOAD ──────────────────────────────────────
//
// Mirrors the (former) avatar upload flow but writes to the canonical
// workspace-scoped `workspace/<workspaceId>/branding/...` key
// (server/services/storage/keys.ts's workspaceBrandingKey()) and persists
// that KEY to `workspace_branding.logo_storage_key` — never a URL, which
// would name one vendor and stop being true on the next promotion. Caller must be a
// member of the workspace (any role) — verified by RLS via service-role
// lookup.
//
// Uploaded/deleted through uploadForOwner/deleteForOwner with
// owner:{kind:'workspace', workspaceId} — the SAME owner-scoped enforcement
// path every other workspace-owned producer uses, which also means a
// workspace mid-deletion correctly rejects new icon uploads (the fail-closed
// write-lock in isWorkspaceDeleting()). The legacy `branding/<workspaceId>/...`
// shape (no `workspace/` root) is still recognized for CLEANUP ONLY, so an
// icon uploaded before this migration is still found and deleted when
// replaced/removed; new uploads never produce that shape again.

const workspaceIconSchema = z.object({
  workspaceId: z.string().uuid(),
  data: z.string().min(10),
  // No SVG: the logo is shown in the widget, e-mails and the native apps, and
  // the CDN names the type by the key's extension. The panel draws an SVG to a
  // PNG before it uploads (src/lib/brandRaster.ts, prepareWorkspaceLogo).
  contentType: z.string().regex(/^image\/(png|jpe?g|webp|gif)$/i),
  fileName: z.string().max(160).optional(),
});

// The icon is the workspace's logo — the one the chat widget shows visitors —
// so changing or removing it is the same act as PATCH
// /api/workspaces/:id/branding: an owner or admin who is neither suspended
// nor past the plan's seat limit (authorizeWorkspaceAccess). A plain
// membership row used to be enough, which let a viewer, or a member the
// owner had suspended, replace the logo.

accountRouter.post('/workspace-icon', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    const parsed = workspaceIconSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors });
    }

    const { workspaceId, contentType } = parsed.data;
    // Also answers 403 seat_locked for a seat the plan paused (simple billing
    // phase 4). Storage over the limit takes no new file (the icon counts
    // toward storage_mb), only while billing locks are on.
    if (!(await authorizeWorkspaceAccessFor(req, res, user.id, workspaceId, { manage: true }))) return;

    const buffer = Buffer.from(parsed.data.data, 'base64');
    if (buffer.length === 0) return res.status(400).json({ error: 'Empty file' });
    if (buffer.length > 5 * 1024 * 1024) {
      return res.status(413).json({ error: 'Icon must be smaller than 5 MB' });
    }

    if (!(await storageUploadAllowed(config, workspaceId, res))) return;

    const ext = extFromContentType(contentType);
    const fileKey = workspaceBrandingKey({ workspaceId, fileName: `icon-${Date.now()}.${ext}` });

    const result = await uploadForOwner(config, {
      owner: { kind: 'workspace', workspaceId },
      fileKey,
      data: buffer,
      contentType,
    });
    if (!result.success || !result.url) {
      return res.status(500).json({ error: result.error || 'Upload failed' });
    }

    const sb = getServiceClient(config);

    // Best-effort cleanup of the previous icon. logo_storage_key (184) is
    // authoritative when present; only a row from before that column
    // existed falls back to parsing logo_url for the legacy
    // branding/<id>/... marker.
    const { data: prevBranding } = await sb
      .from('workspace_branding')
      .select('logo_url, logo_storage_key')
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    const prevKey = prevBranding?.logo_storage_key;
    if (prevKey && typeof prevKey === 'string') {
      if (prevKey !== fileKey) {
        await deleteForOwner(config, { kind: 'workspace', workspaceId }, prevKey).catch(() => undefined);
      }
    } else {
      const prev = prevBranding?.logo_url;
      if (prev && typeof prev === 'string') {
        const legacyMarker = `/branding/${workspaceId}/`;
        const legacyIdx = prev.indexOf(legacyMarker);
        if (legacyIdx >= 0) {
          const oldKey = prev.slice(legacyIdx + 1);
          if (oldKey) {
            await deleteFile(config, workspaceId, oldKey, { allowLegacyKey: true }).catch(() => undefined);
          }
        }
      }
    }

    const { error: saveError } = await sb
      .from('workspace_branding')
      // KEY ONLY — see the account-avatar route above for why the URL
      // column is cleared instead of being kept in step.
      .update({ logo_url: null, logo_storage_key: fileKey, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId);

    if (saveError) {
      console.error('[account] workspace icon persistence error:', saveError.message);
      return res.status(500).json({ error: 'Icon uploaded but workspace update failed' });
    }
    publishCacheInvalidation([`widget:${workspaceId}`]);

    return res.json({
      success: true,
      url: await createStorageUrlResolver(config).workspace(workspaceId, fileKey),
      fileKey: result.fileKey,
    });
  } catch (err: unknown) {
    console.error('[account] workspace icon upload error:', err);
    return res.status(500).json({ error: errorMessage(err, 'Workspace icon upload failed') });
  }
});

accountRouter.delete('/workspace-icon', async (req, res) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;
    const workspaceId = String(req.query.workspaceId || '').trim();
    if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
    if (!(await authorizeWorkspaceAccessFor(req, res, user.id, workspaceId, { manage: true }))) return;

    const sb = getServiceClient(config);
    const { data: prevBranding } = await sb
      .from('workspace_branding')
      .select('logo_url, logo_storage_key')
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    const prevKey = prevBranding?.logo_storage_key;
    if (prevKey && typeof prevKey === 'string') {
      await deleteForOwner(config, { kind: 'workspace', workspaceId }, prevKey).catch(() => undefined);
    } else {
      const prev = prevBranding?.logo_url;
      if (prev && typeof prev === 'string') {
        const legacyMarker = `/branding/${workspaceId}/`;
        const legacyIdx = prev.indexOf(legacyMarker);
        if (legacyIdx >= 0) {
          const oldKey = prev.slice(legacyIdx + 1);
          if (oldKey) await deleteFile(config, workspaceId, oldKey, { allowLegacyKey: true }).catch(() => undefined);
        }
      }
    }

    await sb
      .from('workspace_branding')
      .update({ logo_url: null, logo_storage_key: null, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId);
    publishCacheInvalidation([`widget:${workspaceId}`]);

    return res.json({ success: true });
  } catch (err: unknown) {
    return res.status(500).json({ error: errorMessage(err, 'Failed to remove workspace icon') });
  }
});

// ── Global provider defaults (non-secret selection metadata) ────────────
// Replaces the browser-direct `app_runtime_config` SELECT in
// src/providers/sync.ts. Only `default_<type>_provider` keys are exposed,
// and only the provider NAME — never the stored config/credentials.
accountRouter.get('/provider-defaults', async (req, res) => {
  const userId = await requireSessionUser(req, res);
  if (!userId) return;
  const config = (req as AuthedRequest).serverConfig;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('app_runtime_config')
    .select('key, value')
    .like('key', 'default_%_provider');
  if (error) return res.status(500).json({ error: error.message });
  const defaults: Record<string, string> = {};
  for (const row of (data ?? []) as Array<{ key: string; value: unknown }>) {
    const match = row.key.match(/^default_(\w+)_provider$/);
    if (!match) continue;
    // Auth is never DB-switchable — first-party gs_session auth is the sole
    // identity system; never surface a `default_auth_provider` row.
    if (match[1] === 'auth') continue;
    const name = (row.value as Record<string, unknown> | null)?.provider_name;
    if (typeof name === 'string' && name) defaults[match[1]] = name;
  }
  return res.json({ defaults });
});

/**
 * DELETE /api/account — the operator removes their own account.
 *
 * Apple requires this to be startable from inside the app (App Store Review
 * Guideline 5.1.1(v)); it is also simply the right thing for somebody who
 * hands their phone back at the end of a job.
 *
 * Three properties, all of them load-bearing:
 *
 * RE-AUTHENTICATION. The current password, checked against the same Argon2id
 * hash `change-password` checks. A signed-in phone left on a desk is not
 * consent to destroy an account.
 *
 * IT REFUSES FOR AN OWNER. `workspaces.owner_id` references `profiles` with
 * ON DELETE CASCADE, so deleting an owner's profile deletes their workspaces
 * — and with them every conversation, contact, invoice and colleague inside.
 * That is a company's data, not one operator's, and it is not something a
 * phone should be able to do behind a password field. The response names the
 * workspaces so the operator knows exactly what to hand over first.
 *
 * WHAT ACTUALLY GOES. Everything personal, in ONE transaction:
 * `delete_own_account` (migration 316) deletes the account's own rows —
 * credentials, sessions, push devices, workspace memberships with their
 * details and consents, preferences, roles, phone verifications — then the
 * profile, by the same list a Super Admin's deletion uses. A deletion that
 * fails changes nothing: the person keeps their account, their sessions and
 * their notifications, and can try again. What does NOT go is the work: a
 * reference to them (`conversations.assigned_to`, `canned_responses.created_by`,
 * …) is cleared, so a customer's thread and the team's saved replies survive
 * the operator who happened to write them, unattributed, and the audit log
 * keeps its rows as they were written (migration 316b).
 *
 * THEIR FILES (users/<id>/ in storage: the photo, the exports of their data)
 * go through a job that transaction leaves the deletion worker (migration
 * 317c, services/userDeletion/worker.ts), so a storage that is down for a
 * while only delays them.
 */
accountRouter.delete('/', async (req: Request, res: Response) => {
  try {
    const config = (req as AuthedRequest).serverConfig;
    const user = (req as AuthedRequest).authUser;

    const parsed = z.object({ password: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'password is required' });
    }

    const sb = getServiceClient(config);

    const { data: cred, error: credErr } = await sb
      .from('user_credentials')
      .select('password_hash')
      .eq('user_id', user.id)
      .maybeSingle();
    if (credErr) throw new Error(`user_credentials read failed: ${credErr.message}`);
    if (!cred?.password_hash || !(await verifyPassword(cred.password_hash, parsed.data.password))) {
      return res.status(400).json({ error: 'Password is incorrect' });
    }

    const ownedWorkspaces = async (): Promise<string[]> => {
      const { data: owned, error: ownedErr } = await sb
        .from('workspaces')
        .select('id, name')
        .eq('owner_id', user.id);
      if (ownedErr) throw new Error(`workspaces read failed: ${ownedErr.message}`);
      return ((owned ?? []) as Array<{ id: string; name: string }>).map((w) => w.name);
    };
    const workspaces = await ownedWorkspaces();
    if (workspaces.length) {
      return res.status(409).json({ error: 'owns_workspaces', workspaces });
    }

    // Their colleague calls end now, while the account the calls name still
    // exists: the colleague's phones stop ringing, or the colleague is not
    // left in an empty room (docs/operations/TEAM_CALLS.md). After the
    // password and owner checks, so a refused deletion never touches a call.
    // Best effort: a failed read never keeps an account somebody asked to
    // delete.
    try {
      await endTeamCallsOfMember(config, user.id);
    } catch (err) {
      console.warn('[account] delete: ending team calls failed', errorMessage(err, 'unknown'));
    }

    // A photo from before the key column is outside users/<id>/, and only
    // these rows say where it is.
    const { data: photo } = await sb.from('profiles').select('avatar_url').eq('id', user.id).maybeSingle();
    const legacyPhoto = await legacyAvatarFile(config, user.id, photo?.avatar_url);

    const { data, error: deleteErr } = await sb.rpc('delete_own_account', { _user_id: user.id });
    if (deleteErr) throw new Error(`delete_own_account failed: ${deleteErr.message}`);
    const result = data as { ok?: boolean; error?: string } | null;
    if (!result?.ok) {
      if (result?.error === 'owns_workspaces') {
        // One became theirs since the check above.
        return res.status(409).json({ error: 'owns_workspaces', workspaces: await ownedWorkspaces() });
      }
      if (result?.error === 'last_platform_admin') {
        return res.status(409).json({ error: 'last_platform_admin' });
      }
      // Already gone (a second tap): deleted is what was asked for.
      if (result?.error !== 'user_not_found') throw new Error(`delete_own_account refused: ${result?.error ?? 'unknown'}`);
    }

    // Their name leaves every widget's team stack now, on every process, and
    // no open connection of theirs outlives the account.
    publishCacheInvalidation([`user:${user.id}`]);
    void disconnectMember(config, user.id);
    if (legacyPhoto) {
      runInBackground('account-delete', () => deleteFile(config, legacyPhoto.workspaceId, legacyPhoto.key, { allowLegacyKey: true }));
    }
    return res.json({ deleted: true });
  } catch (err) {
    console.error('[account] delete failed:', errorMessage(err, 'unknown'));
    return res.status(500).json({ error: 'Failed to delete account' });
  }
});
