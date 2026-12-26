/**
 * ADMIN USER MANAGEMENT ROUTES
 * Password reset, password change, block/unblock users.
 * All require global admin role verified via service client.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { z } from 'zod';
import { issueRecoveryEmail } from '../services/auth-email.js';
import { forgetLoginFailures } from '../middleware/security.js';
import { blockedAccountsChanged } from '../services/auth/blockedAccounts.js';
import { afterAccountBlocked } from '../services/auth/afterAccountBlocked.js';
import { redactEmailLogRows } from '../services/email/redactLogMetadata.js';
import { deleteFile, deleteForOwner } from '../services/storage/index.js';
import { adminWidgetRouter } from './adminWidget.js';
import { adminMetricsRouter } from './adminMetrics.js';
import { adminMonitoringRouter } from './adminMonitoring.js';
import { adminAlertsRouter } from './adminAlerts.js';
import { adminPerfRouter } from './adminPerf.js';
import { adminAutoActionsRouter } from './adminAutoActions.js';
import { adminReliabilityRouter } from './adminReliability.js';
import { adminEnforcementRouter } from './adminEnforcement.js';
import { adminCallsRouter } from './adminCalls.js';
import { adminAdvancedRoutingRouter } from './adminAdvancedRouting.js';
import { adminSmsProvidersRouter } from './adminSmsProviders.js';
import { adminStorageProvidersRouter } from './adminStorageProviders.js';
import { adminEmailProvidersRouter } from './adminEmailProviders.js';
import { adminSeoBacklinksProviderRouter } from './adminSeoBacklinksProvider.js';
import { adminSeoKeywordsProviderRouter } from './adminSeoKeywordsProvider.js';
import { adminSeoRankTrackingProviderRouter } from './adminSeoRankTrackingProvider.js';
import { adminSeoPerformanceProviderRouter } from './adminSeoPerformanceProvider.js';
import { adminSeoGscProviderRouter } from './adminSeoGscProvider.js';
import { adminSeoExplorerProviderRouter } from './adminSeoExplorerProvider.js';
import { adminPhoneVerificationRouter } from './adminPhoneVerification.js';
import { adminVerificationRouter } from './adminVerification.js';
import { adminSecurityRouter } from './adminSecurity.js';
import { adminManagementRouter } from './adminManagement.js';
import { adminDatabaseRouter } from './adminDatabase.js';
import { adminRetentionRouter } from './adminRetention.js';
import { adminBackupRouter } from './adminBackup.js';
import { adminMobileAppRouter } from './adminMobileApp.js';
import { adminSimpleBillingRouter } from './adminSimpleBilling.js';
import { adminPlatformSupportRouter } from './adminPlatformSupport.js';
import { adminWidgetBridgeRouter } from './adminWidgetBridge.js';
import { adminDesktopAppRouter } from './adminDesktopApp.js';
import { adminMacosAppRouter } from './adminMacosApp.js';
import { adminNotificationsRouter } from './adminNotifications.js';
import { adminNotificationEmailRouter } from './adminNotificationEmail.js';
import { adminWidgetCatalogRouter } from './adminWidgetCatalog.js';
import { adminVisitorLanguagesRouter } from './adminVisitorLanguages.js';
import { adminWidgetBookingRouter } from './adminWidgetBooking.js';
import { adminAiModelsRouter } from './adminAiModels.js';
import { normalizePhoneForEdition } from '../services/phoneVerification/phone.js';
import { getPlatformEditionOrNull } from '../services/platformRegion.js';
import { requirePlatformAdmin } from '../lib/workspaceAuth.js';
import { ilikeExact } from '../utils/ilike.js';
import { storeWebsite, websiteEdit } from '../services/ownerWebsite.js';
import { findIdentityById } from '../services/auth/identity.js';
import { hashPassword, InvalidPasswordError } from '../services/auth/password.js';
import { issueImpersonationToken } from '../services/auth/impersonation.js';
import { disconnectMember } from '../services/realtime/memberConnections.js';
import { takeMemberOutOfCalls } from '../services/calls/memberCalls.js';
import { recordAudit } from '../services/auditLog.js';
import { operatorLocaleOf } from '../services/operatorLocale.js';
import { maskEmail } from '../services/visitorTranscript.js';
import { refusedFieldsOf } from '../lib/refusedFields.js';

export const adminRouter = Router();

/**
 * Everything the admin middlewares attach to a request. Handlers read it
 * through `ctx(req)` instead of casting at each call site.
 */
interface AdminRequestContext {
  serverConfig: ServerConfig;
  adminUser?: { id: string };
}

function ctx(req: Request): AdminRequestContext {
  return req as Request & AdminRequestContext;
}

/** Message of an unknown throwable, for a JSON error body: a body that is not valid is no sentence (zod's is JSON). */
function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof z.ZodError) return fallback;
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * What a Super Admin did to somebody's account, for the audit log: who, whom
 * and what. Never a password, a token or a whole e-mail address (the row
 * outlives the account). The action has already happened, so a row that could
 * not be written is logged and changes nothing.
 */
async function auditOnUser(
  req: Request,
  action: 'login_as' | 'blocked' | 'unblocked' | 'password_set' | 'email_changed' | 'email_verified' | 'email_unverified',
  userId: string,
  change: { old_value?: Record<string, unknown>; new_value?: Record<string, unknown> } = {},
): Promise<void> {
  const { serverConfig: config, adminUser } = ctx(req);
  await recordAudit(config, getServiceClient(config), {
    workspace_id: null,
    user_id: adminUser?.id ?? null,
    action: `admin.user.${action}`,
    entity_type: 'user',
    entity_id: userId,
    ip_address: req.ip?.slice(0, 64) || null,
    ...change,
  });
}

/**
 * Resolve the canonical app base URL without falling back to `localhost`.
 * Order: platform_domains.app_base_url → APP_BASE_URL env →
 *        first non-wildcard CORS origin → request origin → null.
 * Callers MUST handle a null result (multi-domain deploys without a
 * configured app base must not silently link visitors to localhost).
 */
export async function resolveAppBaseUrl(config: ServerConfig, req: Request): Promise<string | null> {
  const sb = getServiceClient(config);
  const { data: domains } = await sb
    .from('platform_domains')
    .select('app_base_url')
    .limit(1)
    .maybeSingle();

  const fromDb = domains?.app_base_url?.trim();
  if (fromDb) return fromDb.replace(/\/+$/, '');

  const fromEnv = process.env.APP_BASE_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');

  const explicitOrigin = (config.corsOrigins || []).find((o) => o && o !== '*');
  if (explicitOrigin) return explicitOrigin.replace(/\/+$/, '');

  // Last resort: request-derived origin. Honors X-Forwarded-* set by trust proxy.
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  if (proto && host) return `${proto}://${host}`;

  return null;
}

// Middleware: verify caller is a global admin
async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const userId = await requirePlatformAdmin(req, res);
  if (!userId) return;
  ctx(req).adminUser = { id: userId };
  next();
}

adminRouter.use(requireAdmin);

// Widget diagnostics (server-side URL test for super admin)
adminRouter.use('/widget', adminWidgetRouter);

// Security dashboard — audit events / IP blocklist (super admin only)
adminRouter.use('/security', adminSecurityRouter);

// Users / workspaces / roles / feature flags / audit logs / provider &
// runtime config (super admin only)
adminRouter.use('/management', adminManagementRouter);

// Database maintenance — backup / restore / purge (super admin only)
adminRouter.use('/database', adminDatabaseRouter);

// Central data retention policies + SEO storage diagnostics (super admin only)
adminRouter.use('/retention', adminRetentionRouter);

// Backup & disaster recovery diagnostics (super admin only, read-focused)
adminRouter.use('/backup', adminBackupRouter);

// Native app (iOS) identity, build, privacy and App Store readiness
adminRouter.use('/mobile-app', adminMobileAppRouter);
adminRouter.use('/simple-billing', adminSimpleBillingRouter);
adminRouter.use('/platform-support', adminPlatformSupportRouter);
adminRouter.use('/widget-bridge', adminWidgetBridgeRouter);
adminRouter.use('/desktop-app', adminDesktopAppRouter);
adminRouter.use('/macos-app', adminMacosAppRouter);

// Platform-wide push/notification policy, categories, copy and diagnostics
adminRouter.use('/notifications', adminNotificationsRouter);
adminRouter.use('/notification-email', adminNotificationEmailRouter);

// Chat widget template catalog of the running edition: enabled templates,
// display names, order, option defaults, the default (super admin only)
adminRouter.use('/widget-catalog', adminWidgetCatalogRouter);
// The languages visitors may read the widgets in, per edition (super admin only)
adminRouter.use('/visitor-languages', adminVisitorLanguagesRouter);
// The page the platform's own widget opens for "book a time", per edition (super admin only)
adminRouter.use('/widget-booking', adminWidgetBookingRouter);

// Phase 3 — observability (super admin only)
adminRouter.use('/metrics', adminMetricsRouter);
adminRouter.use('/monitoring', adminMonitoringRouter);

// Phase 4 — alerting & anomaly detection (super admin only)
adminRouter.use('/alerts', adminAlertsRouter);

// Phase 5A — performance / latency observability (super admin only)
adminRouter.use('/perf', adminPerfRouter);

// Phase 5C — self-healing / auto-actions (super admin only)
adminRouter.use('/auto-actions', adminAutoActionsRouter);

// Phase 7 — SLA / reliability / business / workspace health (super admin only)
adminRouter.use('/reliability', adminReliabilityRouter);

// Phase 7.5 — SLA enforcement (SLO breaches, rules, actions, kill switch)
adminRouter.use('/enforcement', adminEnforcementRouter);

// Phase 8A — Voice/Video control plane (super admin only).
adminRouter.use('/calls', adminCallsRouter);

// Global Advanced Routing — owner fallback / general-pool policy applied to
// all workspaces. Lives inside super-admin Widget Settings UI.
adminRouter.use('/advanced-routing', adminAdvancedRoutingRouter);

// Phase 6-S3A — platform SMS provider (Kavenegar). Credential is stored in a
// service-role-only table and never returned to the browser.
adminRouter.use('/providers/sms', adminSmsProvidersRouter);

// Storage provider pool — several vendors at once, one primary, the rest
// mirrored (super admin only; credentials never leave the server).
adminRouter.use('/providers/storage', adminStorageProvidersRouter);

// The platform's email providers (default and notification slots), their
// tests and the suppression list (super admin only; secrets never leave the
// server, every change is audited).
adminRouter.use('/providers/email', adminEmailProvidersRouter);

// The platform's AI providers (keys encrypted, never sent back), the model
// catalog and its prices, the routing chain and its health (super admin
// only; docs/operations/AI_MODELS.md).
adminRouter.use('/ai', adminAiModelsRouter);

// SEO Backlinks / Keyword Research / Rank Tracking — platform data
// providers (DataForSEO). Same singleton-credential shape as the SMS
// provider above; each module can point at a different vendor.
adminRouter.use('/providers/seo-backlinks', adminSeoBacklinksProviderRouter);
adminRouter.use('/providers/seo-keywords', adminSeoKeywordsProviderRouter);
adminRouter.use('/providers/seo-rank-tracking', adminSeoRankTrackingProviderRouter);
adminRouter.use('/providers/seo-performance', adminSeoPerformanceProviderRouter);
// GSC Insights (env-var OAuth client, no stored credential) and Site
// Explorer (reuses the backlinks/keywords credentials above) — status +
// platform-wide adoption stats only, no config to save here.
adminRouter.use('/providers/seo-gsc', adminSeoGscProviderRouter);
adminRouter.use('/providers/seo-site-explorer', adminSeoExplorerProviderRouter);

// Phase 6-S3B — per-user phone verification (status / resend / manual verify).
// Mounted inside the admin router so `requireAdmin` runs first.
adminRouter.use('/users', adminPhoneVerificationRouter);

// Generic Verification Core — Super Admin settings/audit/readiness for the
// dormant OTP/proof engine (server/services/verification/). Every purpose
// stays effectively disabled regardless of what this surface stores — see
// database/migrations/099_generic_verification_admin_settings.sql.
adminRouter.use('/verification', adminVerificationRouter);

// ─── Send Password Reset Link ────────────────────────────────────
const resetLinkSchema = z.object({
  email: z.string().email(),
});

adminRouter.post('/send-reset-link', async (req, res) => {
  try {
    const { email } = resetLinkSchema.parse(req.body);
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);

    // Fully self-hosted recovery: custom token table + configured email provider.
    // Supabase's built-in reset mailer is never used.
    const normalizedEmail = email.trim().toLowerCase();

    const { data: profile, error: profileError } = await sb
      .from('profiles')
      .select('id, email, full_name, preferred_locale, signup_locale')
      .eq('email', normalizedEmail)
      .maybeSingle();

    if (profileError) {
      return res.status(500).json({ error: profileError.message });
    }
    if (!profile?.id) {
      return res.status(404).json({ error: 'user_not_found' });
    }

    const result = await issueRecoveryEmail(config, {
      userId: profile.id,
      email: profile.email || normalizedEmail,
      fullName: profile.full_name ?? null,
      locale: await operatorLocaleOf(config, profile),
    });

    if (!result.success) {
      return res.status(502).json({ error: result.error || 'Failed to send reset email' });
    }

    res.json({ success: true });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to send reset link') });
  }
});

// ─── Admin Change Password ───────────────────────────────────────
const changePasswordSchema = z.object({
  userId: z.string().uuid(),
  newPassword: z.string().min(8).max(255),
});

adminRouter.post('/change-password', async (req, res) => {
  try {
    const { userId, newPassword } = changePasswordSchema.parse(req.body);
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);

    let passwordHash: string;
    try {
      passwordHash = await hashPassword(newPassword);
    } catch (err) {
      if (err instanceof InvalidPasswordError) {
        return res.status(400).json({ error: err.message });
      }
      throw err;
    }

    // Password write + full session revocation (the old password, and any
    // session it protected, must stop working everywhere immediately) in
    // one atomic service_role-only call — a DB failure partway through
    // must never leave the password changed with old sessions still live.
    // Also covers a migrated user with no user_credentials row yet.
    const { error } = await sb.rpc('admin_set_password_and_revoke_sessions', {
      _user_id: userId,
      _new_password_hash: passwordHash,
    });
    if (error) {
      return res.status(500).json({ error: error.message });
    }
    void disconnectMember(config, userId);
    // The person can use it at once. The password is saved already, so a
    // failed look-up only leaves the lock to end by itself.
    const person = await findIdentityById(config, userId).catch(() => null);
    forgetLoginFailures(person?.email);
    await auditOnUser(req, 'password_set', userId);

    res.json({ success: true });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to change password') });
  }
});

// ─── Block / Unblock User ────────────────────────────────────────
const blockSchema = z.object({
  userId: z.string().uuid(),
  blocked: z.boolean(),
});

adminRouter.post('/block-user', async (req, res) => {
  try {
    const { userId, blocked } = blockSchema.parse(req.body);
    // Nobody blocks their own account: it would sign them out for good.
    if (blocked && userId === ctx(req).adminUser?.id) {
      return res.status(409).json({ error: 'cannot_block_self', code: 'cannot_block_self' });
    }
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);

    // Status flip + (when blocking) full session revocation in one atomic
    // service_role-only call — a DB failure partway through must never
    // leave the account marked disabled with a session still usable.
    // Unblocking does not revoke sessions (see 034's own comment).
    const { error } = await sb.rpc('admin_set_user_block_status', {
      _user_id: userId,
      _blocked: blocked,
    });
    // The last admin who can sign in is never blocked (443b).
    if (error?.message?.includes('last_platform_admin')) {
      return res.status(409).json({ error: 'last_platform_admin', code: 'last_platform_admin' });
    }
    if (error) {
      return res.status(500).json({ error: error.message });
    }
    blockedAccountsChanged();
    if (blocked) {
      // Nobody waits on the workspaces: their chats go back to routing after
      // the answer, as after a suspension.
      void afterAccountBlocked(config, userId);
      void disconnectMember(config, userId);
      void takeMemberOutOfCalls(config, userId, null);
    }
    await auditOnUser(req, blocked ? 'blocked' : 'unblocked', userId);

    res.json({ success: true, blocked });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to update user') });
  }
});

// ─── Get User Auth Status (banned, confirmed, etc.) ──────────────
const userStatusSchema = z.object({
  userId: z.string().uuid(),
});

adminRouter.post('/user-status', async (req, res) => {
  try {
    const { userId } = userStatusSchema.parse(req.body);
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);

    const identity = await findIdentityById(config, userId);
    if (!identity) {
      return res.status(400).json({ error: 'User not found' });
    }
    const { data: cred } = await sb
      .from('user_credentials')
      .select('last_login_at')
      .eq('user_id', userId)
      .maybeSingle();

    res.json({
      id: identity.id,
      email: identity.email,
      email_confirmed_at: identity.emailVerifiedAt,
      // Frontend checks `banned_until && new Date(banned_until) > now()`.
      // We track "disabled" as a status flag, not a duration, so a
      // far-future sentinel timestamp is the equivalent signal.
      banned_until: identity.status === 'disabled' ? '9999-12-31T00:00:00.000Z' : null,
      last_sign_in_at: cred?.last_login_at ?? null,
      created_at: identity.createdAt,
    });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to get user status') });
  }
});

// ─── Impersonate User ("login as user") ──────────────────────────
// Issues a one-time, 60s-lived token. The returned link opens the panel's
// /impersonate page, which redeems it with POST /api/auth/impersonate on the
// API host, so the session cookie lands where the panel sends its requests.
// Replaces the old Supabase Auth magic-link flow (see
// server/services/auth/impersonation.ts).
const impersonateSchema = z.object({
  userId: z.string().uuid(),
});

adminRouter.post('/impersonate', async (req, res) => {
  try {
    const { userId } = impersonateSchema.parse(req.body);
    const config: ServerConfig = ctx(req).serverConfig;

    const identity = await findIdentityById(config, userId);
    if (!identity) {
      return res.status(400).json({ error: 'User not found' });
    }

    const redirectBase = await resolveAppBaseUrl(config, req);
    if (!redirectBase) {
      return res.status(500).json({
        error: 'app_base_url_unconfigured',
        message: 'Configure platform_domains.app_base_url or APP_BASE_URL before impersonating.',
      });
    }

    const adminUserId = ctx(req).adminUser?.id as string;
    const rawToken = await issueImpersonationToken(config, userId, adminUserId);
    const url = `${redirectBase}/impersonate?token=${encodeURIComponent(rawToken)}`;
    await auditOnUser(req, 'login_as', userId);

    res.json({ url });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to impersonate user') });
  }
});

// ─── Remove a user's avatar (super admin) ────────────────────────
// Mirrors DELETE /api/account/avatar but acts on any user. The stored
// object is removed through the active storage provider, then the
// profile column is cleared.
adminRouter.delete('/users/:userId/avatar', async (req, res) => {
  try {
    const userId = z.string().uuid().parse(req.params.userId);
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);

    const { data: profile, error: profileError } = await sb
      .from('profiles')
      .select('avatar_url, avatar_storage_key')
      .eq('id', userId)
      .maybeSingle();
    if (profileError) return res.status(500).json({ error: profileError.message });
    if (!profile) return res.status(404).json({ error: 'user_not_found' });

    // The storage key is the record of the object. Only a row written before
    // that column existed (migration 177) still needs the legacy
    // `/avatars/<userId>/` marker recovered from the old URL.
    const storedKey = typeof profile.avatar_storage_key === 'string' ? profile.avatar_storage_key : null;
    if (storedKey) {
      await deleteForOwner(config, { kind: 'user', userId }, storedKey, { allowLegacyKey: true })
        .catch(() => undefined);
    } else {
      const prev = profile.avatar_url;
      if (prev && typeof prev === 'string') {
        const { data: membership } = await sb
          .from('workspace_members')
          .select('workspace_id')
          .eq('user_id', userId)
          .limit(1)
          .maybeSingle();
        const workspaceId = membership?.workspace_id;
        const marker = `/avatars/${userId}/`;
        const idx = prev.indexOf(marker);
        if (workspaceId && idx >= 0) {
          const oldKey = prev.slice(idx + 1);
          if (oldKey) await deleteFile(config, workspaceId, oldKey).catch(() => undefined);
        }
      }
    }

    const { error: updateError } = await sb
      .from('profiles')
      .update({ avatar_url: null, avatar_storage_key: null, updated_at: new Date().toISOString() })
      .eq('id', userId);
    if (updateError) return res.status(500).json({ error: updateError.message });
    publishCacheInvalidation([`user:${userId}`]);

    res.json({ success: true });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to remove avatar') });
  }
});

// ─── Sent messages (emails + SMS) for a user ─────────────────────

// ─── Edit a user's profile / identity (super admin) ──────────────
const adminProfilePatchSchema = z.object({
  full_name: z.string().trim().max(120).nullable().optional(),
  company_name: z.string().trim().max(160).nullable().optional(),
  website_domain: z.string().trim().max(255).nullable().optional(),
  preferred_locale: z.enum(['fa', 'en', 'tr']).nullable().optional(),
  email: z.string().trim().email().max(255).optional(),
});

adminRouter.patch('/users/:userId/profile', async (req, res) => {
  try {
    const userId = z.string().uuid().parse(req.params.userId);
    const parsed = adminProfilePatchSchema.safeParse(req.body ?? {});
    if (parsed.success === false) {
      const email = parsed.error.issues.some((issue) => issue.path[0] === 'email');
      return res.status(400).json(email ? { error: 'invalid_email', code: 'invalid_email' } : { error: 'Failed to update user', fields: refusedFieldsOf(parsed.error) });
    }
    const body = parsed.data;
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);

    // Same rule as PATCH /api/account/me (services/ownerWebsite.ts): a
    // registered website is fixed, for Super Admin too. The form sends the
    // whole row, so the same website saves; one no workspace holds yet (a
    // first-run provisioning that found it taken) may be replaced.
    const website = await websiteEdit(config, userId, body.website_domain);
    if (website.ok === false) return res.status(website.status).json({ error: website.code, code: website.code });
    if (website.write) await storeWebsite(config, userId, website.write);

    const patch: Record<string, unknown> = {};
    for (const key of ['full_name', 'company_name', 'preferred_locale'] as const) {
      if (key in body) patch[key] = (body as Record<string, unknown>)[key] || null;
    }

    if (Object.keys(patch).length > 0) {
      patch.updated_at = new Date().toISOString();
      const { error } = await sb.from('profiles').update(patch).eq('id', userId);
      if (error) return res.status(500).json({ error: error.message });
      publishCacheInvalidation([`user:${userId}`]);
    }

    // The canonical login email is an identity-boundary change, not an
    // ordinary field edit: it must invalidate everything issued against the
    // OLD address (unused reset/verify tokens, verified-state, sessions —
    // see admin_change_user_email, database/migrations/035) atomically, so
    // it runs through its own RPC rather than the plain field update above.
    if (body.email) {
      const { data, error } = await sb.rpc('admin_change_user_email', {
        _user_id: userId,
        _new_email: body.email,
      });
      if (error) {
        // Postgres 23505 = unique_violation: the normalized new email
        // already belongs to another profile (profiles_email_normalized_
        // unique_idx, 032/036) — a clean 409, not a raw DB error leak.
        if ((error as { code?: string }).code === '23505') {
          return res.status(409).json({ error: 'An account with this email already exists', code: 'email_in_use' });
        }
        return res.status(500).json({ error: error.message });
      }
      const result = Array.isArray(data) ? data[0] : data;
      // A changed address revoked their sessions.
      if (result?.changed) {
        void disconnectMember(config, userId);
        await auditOnUser(req, 'email_changed', userId, {
          old_value: { email: maskEmail(String(result.old_email ?? '')) },
          new_value: { email: maskEmail(String(result.new_email ?? '')) },
        });
      }
      return res.json({ success: true, email_changed: !!result?.changed });
    }

    res.json({ success: true });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to update user') });
  }
});

// ─── Force-confirm (or unconfirm) a user's email ─────────────────
adminRouter.post('/users/:userId/email-verification', async (req, res) => {
  try {
    const userId = z.string().uuid().parse(req.params.userId);
    const { verified } = z.object({ verified: z.boolean() }).parse(req.body ?? {});
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);

    const { error } = await sb.from('user_credentials').upsert(
      { user_id: userId, email_verified_at: verified ? new Date().toISOString() : null },
      { onConflict: 'user_id' },
    );
    if (error) return res.status(400).json({ error: error.message });
    await auditOnUser(req, verified ? 'email_verified' : 'email_unverified', userId);

    res.json({ success: true, verified });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to update email verification') });
  }
});

// ─── Set / edit a user's phone number (super admin) ──────────────
// Storing a new number always resets verification: the admin must either
// send an SMS challenge or manually verify with a reason afterwards.
adminRouter.put('/users/:userId/phone', async (req, res) => {
  try {
    const userId = z.string().uuid().parse(req.params.userId);
    const typed = z
      .object({ phone: z.string().trim().min(4).max(32), country: z.string().trim().min(2).max(2).default('IR') })
      .safeParse(req.body ?? {});
    // As a number no country has: the panel has the words for it.
    if (!typed.success) return res.status(400).json({ error: 'phone_invalid' });
    const { phone, country } = typed.data;
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);

    const normalized = normalizePhoneForEdition(phone, await getPlatformEditionOrNull(config), country.toUpperCase());
    if (normalized.ok !== true) return res.status(400).json({ error: normalized.reason });

    const now = new Date().toISOString();
    const { error } = await sb.from('user_phone_verifications').upsert(
      {
        user_id: userId,
        phone_e164: normalized.e164,
        country_code: normalized.country,
        phone_verified_at: null,
        verification_method: null,
        verified_by_admin_id: null,
        manual_verification_reason: null,
        updated_at: now,
      },
      { onConflict: 'user_id' },
    );
    if (error) return res.status(500).json({ error: error.message });

    res.json({ success: true, phone: normalized.e164, country: normalized.country });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to save phone') });
  }
});

adminRouter.delete('/users/:userId/phone', async (req, res) => {
  try {
    const userId = z.string().uuid().parse(req.params.userId);
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);
    const { error } = await sb.from('user_phone_verifications').delete().eq('user_id', userId);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to remove phone') });
  }
});

// Emails come from `email_logs` (matched on the profile's email address),
// SMS from `phone_verification_challenges` (delivery metadata only — the
// code digest and full number are never returned).
adminRouter.get('/users/:userId/messages', async (req, res) => {
  try {
    const userId = z.string().uuid().parse(req.params.userId);
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const config: ServerConfig = ctx(req).serverConfig;
    const sb = getServiceClient(config);

    const { data: profile } = await sb
      .from('profiles')
      .select('email')
      .eq('id', userId)
      .maybeSingle();

    const email = profile?.email?.trim().toLowerCase() || null;

    const emailsQuery = email
      ? sb
          .from('email_logs')
          .select('id, template_slug, recipient_email, subject, status, provider_name, error_message, metadata, created_at, sent_at')
          .ilike('recipient_email', ilikeExact(email))
          .order('created_at', { ascending: false })
          .limit(limit)
      : null;

    const [emailsRes, smsRes] = await Promise.all([
      emailsQuery ?? Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
      sb
        .from('phone_verification_challenges')
        .select('id, purpose, delivery_status, provider_name, provider_message_id, created_by, sent_at, created_at, consumed_at, expires_at, phone_e164')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(limit),
    ]);

    if (emailsRes.error) return res.status(500).json({ error: emailsRes.error.message });
    if (smsRes.error) return res.status(500).json({ error: smsRes.error.message });

    const maskPhone = (p: string | null) => {
      if (!p) return null;
      const digits = p.replace(/[^\d+]/g, '');
      if (digits.length <= 5) return digits;
      return `${digits.slice(0, 4)}****${digits.slice(-3)}`;
    };

    res.json({
      // metadata may hold template data with reset/verify links or codes
      // (rows written before insert-side redaction) — never return it raw.
      emails: redactEmailLogRows(emailsRes.data as Record<string, unknown>[] | null),
      sms: (smsRes.data ?? []).map((s: Record<string, unknown>) => ({
        id: s.id,
        purpose: s.purpose,
        delivery_status: s.delivery_status,
        provider_name: s.provider_name,
        provider_message_id: s.provider_message_id,
        created_by: s.created_by,
        sent_at: s.sent_at,
        created_at: s.created_at,
        consumed_at: s.consumed_at,
        expires_at: s.expires_at,
        phone_masked: maskPhone((s.phone_e164 as string | null) ?? null),
      })),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: errorMessage(err, 'Failed to load messages') });
  }
});
