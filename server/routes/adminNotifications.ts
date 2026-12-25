/**
 * SUPER ADMIN → NOTIFICATIONS.
 *
 * Mounted under adminRouter, so `/api/admin/*` is already gated by
 * `requirePlatformAdmin` before any handler here runs.
 *
 * Scope boundary that shapes this whole file: the FCM service account lives
 * in the server environment and is NEVER readable or writable from here. The
 * transport-status endpoint reports whether credentials are present and which
 * Firebase project they point at — nothing more. Everything an admin can edit
 * is POLICY (defaults, APNs semantics, categories, copy), which is why it can
 * safely live in a database row.
 *
 * The test send deliberately targets ONLY the calling admin's own registered
 * devices. An endpoint that could push arbitrary copy to another operator's
 * phone would be a broadcast weapon, not a diagnostic.
 *
 * The policy is the running edition's (one row per edition, migration 257;
 * server/services/editionSettings.ts): reads and writes answer 503 while the
 * edition cannot be told.
 */
import { Router } from 'express';
import type { Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { readRows } from '../lib/pagedRows.js';
import { requirePlatformAdmin } from '../lib/workspaceAuth.js';
import { getFcmCredentials, isPushConfigured, sendFcmMessage } from '../services/push/fcm.js';
import { listActiveDevices } from '../services/push/devices.js';
import { PUSH_EVENT_TYPES } from '../services/push/recipients.js';
import { isApnsConfigured, nativeBundleId, sendApnsAlert } from '../services/push/apns.js';
import { isVoipConfigured, getApnsCredentials } from '../services/push/apnsVoip.js';
import { ringTestDevice } from '../services/push/callRing.js';
import { dispatchLogStats, purgeDispatchLog } from '../services/push/logRetention.js';
import { insertAuditLogRows } from '../services/auditLog.js';
import {
  loadPushPlatformSettings,
  invalidatePushPlatformSettingsCache,
  normalizePushSettings,
  renderTemplate,
  pushPlatformDefaults,
} from '../services/push/platformSettings.js';
import { pushBrandTokens } from '../services/push/dispatch.js';
import { getPlatformEdition } from '../services/platformRegion.js';
import { readEditionSettingsRow, respondEditionUnavailable, saveEditionSettingsRow } from '../services/editionSettings.js';
import { isValidTimeZone } from '../../shared/callbackSlots.js';

export const adminNotificationsRouter = Router();

function serverConfigOf(req: Request): ServerConfig {
  return (req as unknown as Request & { serverConfig: ServerConfig }).serverConfig;
}

const HHMM = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const actionSchema = z.object({
  id: z.string().trim().min(1).max(40).regex(/^[A-Z0-9_]+$/),
  titles: z.record(z.string().trim().max(60)),
  foreground: z.boolean(),
  destructive: z.boolean(),
  textInput: z.boolean(),
});

const categorySchema = z.object({
  id: z.string().trim().min(1).max(40).regex(/^[A-Z0-9_]+$/),
  // Every event dispatch looks a category up by: the shipped categories, which
  // GET answers and the page may send back, name more than the messages'.
  eventTypes: boundedArray(z.enum(PUSH_EVENT_TYPES), PUSH_EVENT_TYPES.length, 1),
  // iOS shows at most four actions on an expanded banner.
  actions: boundedArray(actionSchema, 4),
});

const templateSchema = z.object({
  title: z.record(z.string().max(120)),
  body: z.record(z.string().max(300)),
  privateTitle: z.record(z.string().max(120)).optional(),
  privateBody: z.record(z.string().max(300)).optional(),
});

const settingsSchema = z.object({
  push_enabled: z.boolean().optional(),

  default_scope: z.enum(['all', 'assigned', 'mentions', 'none']).optional(),
  default_preview: z.boolean().optional(),
  default_internal_notes: z.boolean().optional(),
  default_sound: z.boolean().optional(),
  default_quiet_hours_enabled: z.boolean().optional(),
  default_quiet_hours_start: HHMM.optional(),
  default_quiet_hours_end: HHMM.optional(),
  default_quiet_hours_timezone: z.string().trim().max(100)
    // Quiet hours in a zone nobody can read would never mute anyone.
    .refine((zone) => zone === '' || isValidTimeZone(zone), 'Unknown time zone').nullable().optional(),
  mention_bypasses_quiet_hours: z.boolean().optional(),

  apns_priority: z.union([z.literal(1), z.literal(5), z.literal(10)]).optional(),
  apns_ttl_seconds: z.coerce.number().int().min(0).max(2_419_200).optional(),
  interruption_level: z.enum(['passive', 'active', 'time-sensitive', 'critical']).optional(),
  relevance_score: z.coerce.number().min(0).max(1).optional(),
  mutable_content: z.boolean().optional(),
  thread_id_strategy: z.enum(['conversation', 'workspace', 'none']).optional(),
  collapse_enabled: z.boolean().optional(),
  badge_enabled: z.boolean().optional(),
  sound_name: z.string().trim().min(1).max(60).optional(),
  critical_alerts_enabled: z.boolean().optional(),
  critical_alert_volume: z.coerce.number().min(0).max(1).optional(),
  provisional_authorization: z.boolean().optional(),
  android_channel_id: z.string().trim().min(1).max(60).optional(),

  throttle_per_user_per_minute: z.coerce.number().int().min(1).max(600).optional(),
  dispatch_log_retention_days: z.coerce.number().int().min(1).max(365).optional(),
  dispatch_log_auto_purge: z.boolean().optional(),

  categories: boundedArray(categorySchema, 10).optional(),
  templates: z.record(templateSchema).optional(),
});

/**
 * Transport health. `projectId` is the only credential-derived value exposed
 * — it is a public Firebase identifier, not a secret, and without it an
 * operator cannot tell a misconfigured project from a missing one.
 */
function transportStatus() {
  const creds = getFcmCredentials();
  const apns = getApnsCredentials();
  return {
    configured: isPushConfigured(),
    projectId: creds?.projectId ?? null,
    // The service-account address confirms WHICH credential is loaded without
    // revealing anything usable: the private key stays in the environment.
    clientEmailMasked: creds?.clientEmail ? maskEmail(creds.clientEmail) : null,
    // Alerts to iPhones go straight to Apple. `configured` above is Firebase.
    apns: { configured: isApnsConfigured() },
    // Calls ride a second, independent transport. A green FCM status says
    // nothing about whether a phone will ring, so the two are reported apart.
    voip: {
      configured: isVoipConfigured(),
      bundleId: apns?.bundleId ?? null,
      keyId: apns?.keyId ?? null,
      environment: apns ? (apns.sandbox ? 'sandbox' : 'production') : null,
    },
  };
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  const head = local.slice(0, 3);
  return `${head}${'*'.repeat(Math.max(3, local.length - 3))}@${domain}`;
}

adminNotificationsRouter.get('/settings', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  try {
    const config = serverConfigOf(req);
    // The running edition's row. The shipped templates follow the edition
    // too: WebYar's in Iran (as always), the platform's own `{{brand}}` in
    // the International edition.
    const edition = await getPlatformEdition(config);
    const row = await readEditionSettingsRow(config, 'push_platform_settings', edition);
    const settings = row ? normalizePushSettings(row, edition) : { ...pushPlatformDefaults(edition) };
    return res.json({ settings, transport: transportStatus(), provisioned: Boolean(row) });
  } catch (err) {
    if (respondEditionUnavailable(res, err)) return;
    return res.status(500).json({ error: (err as Error).message });
  }
});

adminNotificationsRouter.put('/settings', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json({ error: 'Invalid input', issues: parsed.error.issues.map((i) => i.path.join('.')) });
  }
  const config = serverConfigOf(req);
  const payload = { ...parsed.data, updated_at: new Date().toISOString() };
  try {
    // Never written into a guessed edition: unknown answers 503.
    const edition = await getPlatformEdition(config);
    const existing = await readEditionSettingsRow(config, 'push_platform_settings', edition);
    const { data, error } = await saveEditionSettingsRow(config, 'push_platform_settings', edition, existing, payload);
    if (error) return res.status(500).json({ error: error.message });
    // Dispatch memoizes the policy for 30s — drop it so the next notification
    // already uses what was just saved.
    invalidatePushPlatformSettingsCache();
    return res.json({
      success: true,
      settings: normalizePushSettings(data as Record<string, unknown>, edition),
    });
  } catch (err) {
    if (respondEditionUnavailable(res, err)) return;
    return res.status(500).json({ error: (err as Error).message });
  }
});

/** Device fleet: how many phones can actually receive a notification. */
adminNotificationsRouter.get('/devices', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const sb = getServiceClient(serverConfigOf(req));
  try {
    // The whole fleet, page by page: the data layer caps a read at
    // DATABASE_MAX_ROWS, which would undercount every number below.
    const { data, error } = await readRows<Record<string, unknown>>((from, to) => sb
      .from('mobile_push_devices')
      .select('id, platform, enabled, permission_status, app_version, last_seen_at, disabled_reason')
      .order('id', { ascending: true })
      .range(from, to));
    if (error) return res.status(500).json({ error: error.message });
    const rows = data as unknown as {
      platform: string;
      enabled: boolean;
      permission_status: string | null;
      app_version: string | null;
      last_seen_at: string;
      disabled_reason: string | null;
    }[];
    const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
    const byVersion: Record<string, number> = {};
    for (const row of rows) {
      if (!row.enabled) continue;
      const version = row.app_version ?? 'unknown';
      byVersion[version] = (byVersion[version] ?? 0) + 1;
    }
    return res.json({
      total: rows.length,
      enabled: rows.filter((r) => r.enabled).length,
      ios: rows.filter((r) => r.enabled && r.platform === 'ios').length,
      android: rows.filter((r) => r.enabled && r.platform === 'android').length,
      denied: rows.filter((r) => r.permission_status === 'denied').length,
      activeLast7d: rows.filter((r) => r.enabled && Date.parse(r.last_seen_at) >= weekAgo).length,
      byVersion,
    });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

const logQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: z.enum(['all', 'sent', 'failed', 'attempted']).default('all'),
});

/** Delivery diagnostics — the last N dispatches with their outcome. */
adminNotificationsRouter.get('/log', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = logQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid query' });
  const sb = getServiceClient(serverConfigOf(req));
  try {
    let query = sb
      .from('push_dispatch_log')
      .select(
        'id, workspace_id, user_id, conversation_id, notification_type, status, device_count, accepted_count, failed_count, error, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(parsed.data.limit);
    if (parsed.data.status !== 'all') query = query.eq('status', parsed.data.status);
    const { data, error } = await query;
    if (error) return res.status(500).json({ error: error.message });

    const rows = (data ?? []) as Record<string, unknown>[];
    const totals = rows.reduce<{ devices: number; accepted: number; failed: number }>(
      (acc, row) => ({
        devices: acc.devices + Number(row.device_count ?? 0),
        accepted: acc.accepted + Number(row.accepted_count ?? 0),
        failed: acc.failed + Number(row.failed_count ?? 0),
      }),
      { devices: 0, accepted: 0, failed: 0 },
    );
    return res.json({ entries: rows, totals });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

const statsQuerySchema = z.object({
  // "How many would go at N days", for a retention not saved yet.
  days: z.coerce.number().int().min(1).max(365).optional(),
});

/** What the notification log holds, and the last cleanup. */
adminNotificationsRouter.get('/log/stats', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = statsQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid query' });
  try {
    return res.json(await dispatchLogStats(serverConfigOf(req), parsed.data.days));
  } catch (err) {
    if (respondEditionUnavailable(res, err)) return;
    return res.status(500).json({ error: (err as Error).message });
  }
});

const purgeLimiter = rateLimit({
  windowMs: 60_000,
  max: 4,
  standardHeaders: true,
  legacyHeaders: false,
});

const purgeSchema = z.object({
  // Defaults to the saved retention; the screen sends what it shows.
  days: z.coerce.number().int().min(1).max(365).optional(),
});

/**
 * "Clean up now": removes every notification log row older than the
 * retention, for the iPhone and Android apps alike.
 */
adminNotificationsRouter.post('/log/purge', purgeLimiter, async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = purgeSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const config = serverConfigOf(req);
  try {
    // The retention and the record of the run are the running edition's:
    // nothing is removed while it cannot be told (503).
    await getPlatformEdition(config);
    const days = parsed.data.days ?? (await dispatchLogStats(config)).retentionDays;
    const removed = await purgeDispatchLog(config, days);
    // Deleting is recorded, whoever did it.
    await insertAuditLogRows(config, getServiceClient(config), {
      action: 'push.dispatch_log.purge',
      entity_type: 'push_dispatch_log',
      entity_id: null,
      user_id: actorId,
      workspace_id: null,
      old_value: null,
      new_value: { older_than_days: days, removed },
    }).then(() => {}, () => {});
    // The rows are gone: counts that cannot be read do not make the cleanup a failure.
    const stats = await dispatchLogStats(config, days).catch(() => null);
    return res.json({ success: true, removed, days, stats });
  } catch (err) {
    if (respondEditionUnavailable(res, err)) return;
    return res.status(500).json({ error: (err as Error).message });
  }
});

const testLimiter = rateLimit({
  windowMs: 60_000,
  max: 6,
  standardHeaders: true,
  legacyHeaders: false,
});

const testSchema = z.object({
  event_type: z.enum(['new_message', 'internal_note', 'mention']).default('new_message'),
  locale: z.string().trim().min(2).max(10).default('en'),
  preview: z.boolean().default(true),
});

/**
 * Sends one real notification through the real transport to the calling
 * admin's OWN devices, rendered with the saved templates. This is the only
 * way to prove the whole chain (credentials → APNs → device) end to end;
 * "configured" says nothing about whether a phone actually rings.
 */
const testRingSchema = z.object({
  channel: z.enum(['audio', 'video']).default('audio'),
  // Default: "<brand> test call" — "Webyar test call" in the Iranian edition.
  caller_name: z.string().min(1).max(60).optional(),
});

/**
 * POST /test-ring — rings the caller's own phone.
 *
 * Separate from /test because it exercises an entirely different path: on
 * iOS APNs direct rather than FCM, PushKit rather than a notification, and
 * CallKit rather than a banner; on Android a data-only FCM message the app
 * turns into a full-screen incoming call. A green result on one says nothing
 * about the other.
 */
adminNotificationsRouter.post('/test-ring', testLimiter, async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = testRingSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  // Either transport rings something: VoIP an iPhone, FCM an Android phone.
  if (!isVoipConfigured() && !isPushConfigured()) return res.status(409).json({ error: 'voip_not_configured' });

  const config = serverConfigOf(req);
  try {
    const callerName = parsed.data.caller_name
      ?? `${(await pushBrandTokens(config, 'en')).tokens.brandLatin} test call`.slice(0, 60);
    const result = await ringTestDevice(config, {
      userId: actorId,
      callerName,
      channel: parsed.data.channel,
    });
    if (!result.devices) return res.status(409).json({ error: 'no_voip_devices' });
    return res.json({ success: result.sent > 0, ...result });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

adminNotificationsRouter.post('/test', testLimiter, async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = testSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  // Either transport is a working deployment: the native iOS app is reached
  // over APNs directly and needs no Firebase at all.
  if (!isPushConfigured() && !isApnsConfigured()) return res.status(409).json({ error: 'push_not_configured' });

  const config = serverConfigOf(req);
  try {
    const policy = await loadPushPlatformSettings(config);
    const devices = await listActiveDevices(config, [actorId]);
    if (!devices.length) return res.status(409).json({ error: 'no_devices' });

    // The brand: "Webyar" in the Iranian edition, as always; the platform's
    // own name in the International one (shared/brand.ts).
    const { tokens: brand, edition } = await pushBrandTokens(config, parsed.data.locale);
    const { title, body } = renderTemplate(
      policy,
      parsed.data.event_type,
      // Templates are keyed by bare language: "fa-IR" is "fa".
      parsed.data.locale.toLowerCase().split(/[-_]/)[0],
      parsed.data.preview,
      { ...brand, sender: brand.brandLatin, preview: 'Test notification', count: '0', workspace: brand.brandLatin },
      edition,
    );

    let accepted = 0;
    const failures: { platform: string; status?: number; error?: string }[] = [];
    const apns = {
      priority: policy.apns_priority,
      ttlSeconds: policy.apns_ttl_seconds,
      interruptionLevel: policy.interruption_level,
      relevanceScore: policy.relevance_score,
      soundName: policy.sound_name,
      mutableContent: policy.mutable_content,
    };
    for (const device of devices) {
      // The same door the real dispatch uses for this device: a native iOS
      // registration is an APNs token, which Firebase cannot address.
      const message = {
        token: device.push_token,
        title: title || brand.brandLatin,
        body: body || 'Test notification',
        // `type: test` lets the app recognise a diagnostic and skip routing.
        data: { type: 'test' },
        sound: policy.default_sound,
        apns,
      };
      const outcome = device.transport === 'apns'
        ? await sendApnsAlert({ ...message, topic: nativeBundleId() })
        : await sendFcmMessage({ ...message, androidChannelId: policy.android_channel_id });
      if (outcome.ok) accepted += 1;
      else {
        failures.push({
          platform: device.platform,
          status: outcome.status,
          error: 'error' in outcome ? outcome.error : 'reason' in outcome ? outcome.reason : undefined,
        });
      }
    }
    return res.json({ success: accepted > 0, devices: devices.length, accepted, failures });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});
