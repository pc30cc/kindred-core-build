/**
 * Platform admin: Map & Geo control surface.
 *
 * Endpoints (all require global admin role):
 *   GET  /api/admin/map-geo/settings           — read merged settings
 *   PUT  /api/admin/map-geo/settings           — patch settings (deep-merge)
 *   GET  /api/admin/map-geo/health             — MaxMind DB + tile config status
 *   POST /api/admin/map-geo/test-resolve       — resolve a test IP locally
 *   POST /api/admin/map-geo/maxmind/run-update — run a real update now
 *   POST /api/admin/map-geo/cache/purge        — purge expired ip_cache rows
 *
 * No external geo or tile vendor is contacted by default. The "Run update"
 * action contacts download.maxmind.com ONLY when the operator has entered
 * their own MaxMind credentials; it downloads to a temp file, validates it and
 * atomically replaces the live .mmdb. Operators who prefer host-side
 * `geoipupdate` can simply leave auto-update off — the mounted file is
 * hot-reloaded either way.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { recordAudit } from '../services/auditLog.js';
import { getServiceClient } from '../supabase.js';
import { getMapGeoSettings, patchMapGeoSettings, type MapGeoSettings } from '../services/geo/settings.js';
import { checkMaxmindLocalHealth, lookupMaxmindLocal } from '../services/geo/maxmindLocal.js';
import { purgeExpiredIpCache } from '../services/geo/ipCache.js';
import { RAW_IP_RETENTION_MAX_DAYS } from '../services/geo/rawIpRetention.js';
import { resolveMapTilesConfig } from '../services/maptiles/index.js';
import { runMaxmindUpdateNow, MIN_INTERVAL_HOURS } from '../services/geo/maxmindUpdater.js';
import { requirePlatformAdmin, serverConfigOf } from '../lib/workspaceAuth.js';
import { hashIp } from '../utils/clientIp.js';
import { tileAddressProblem, type FieldProblem } from '../../shared/platformFields.js';
import { refusedFieldsOf } from '../lib/refusedFields.js';

export const mapGeoRouter = Router();

type AdminRequest = Request & { adminUser?: { id: string } };

function adminIdOf(req: Request): string {
  return (req as AdminRequest).adminUser?.id ?? '';
}

function errorMessage(err: unknown, fallback: string): string {
  return (err instanceof Error && err.message) || fallback;
}

async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const userId = await requirePlatformAdmin(req, res);
  if (!userId) return;
  (req as AdminRequest).adminUser = { id: userId };
  next();
}

mapGeoRouter.use(requireAdmin);

// ─── GET settings ────────────────────────────────────────────────
mapGeoRouter.get('/settings', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const settings = await getMapGeoSettings(config);
    // Never expose the license key in API reads — return a redacted marker.
    const safe = {
      ...settings,
      maxmind_update: {
        ...settings.maxmind_update,
        license_key: settings.maxmind_update.license_key ? '••••••••' : '',
      },
    };
    res.json({ settings: safe });
  } catch (err) {
    res.status(500).json({ error: errorMessage(err, 'Failed to load settings') });
  }
});

// ─── PUT settings (deep-merge patch) ─────────────────────────────
const settingsPatchSchema = z.object({
  geo: z.object({
    enabled: z.boolean().optional(),
    default_provider: z.string().optional(),
    allow_centroid_fallback: z.boolean().optional(),
    raw_ip_retention_days: z.number().int().min(0).max(RAW_IP_RETENTION_MAX_DAYS).optional(),
    auto_enrich_on_session_create: z.boolean().optional(),
    cache_ttl_seconds: z.number().int().min(60).optional(),
  }).partial().optional(),
  maxmind_local: z.object({
    enabled: z.boolean().optional(),
    db_path: z.string().optional(),
    auto_reload: z.boolean().optional(),
    cache_ttl_seconds: z.number().int().min(60).optional(),
  }).partial().optional(),
  maxmind_update: z.object({
    mode: z.enum(['manual', 'auto']).optional(),
    account_id: z.string().optional(),
    license_key: z.string().optional(),
    edition_id: z.string().optional(),
    interval_hours: z.number().int().min(1).max(8760).optional(),
  }).partial().optional(),
  tiles: z.object({
    provider: z.string().optional(),
    // An address no map can draw is refused (tilesProblems); an empty one is "not configured".
    url_template: z.string().optional(),
    attribution: z.string().optional(),
    min_zoom: z.number().int().min(0).max(24).optional(),
    max_zoom: z.number().int().min(0).max(24).optional(),
    subdomains: z.string().optional(),
  }).partial().optional(),
  behavior: z.object({
    default_center_mode: z.enum(['auto', 'fixed']).optional(),
    default_center_lat: z.number().min(-90).max(90).optional(),
    default_center_lng: z.number().min(-180).max(180).optional(),
    default_zoom: z.number().int().min(0).max(22).optional(),
  }).partial().optional(),
  display: z.object({
    height_px: z.number().int().min(240).max(2000).optional(),
    fill_viewport: z.boolean().optional(),
  }).partial().optional(),
  presence: z.object({
    heartbeat_interval_ms: z.number().int().min(5_000).max(3_600_000).optional(),
    live_refresh_ms: z.number().int().min(2_000).max(3_600_000).optional(),
    stale_after_ms: z.number().int().min(15_000).max(3_600_000).optional(),
  }).partial().optional(),
}).strict();

/** What is wrong with the tiles of a save; what is left as it is stored is not asked again. */
function tilesProblems(tiles: { url_template?: string; min_zoom?: number; max_zoom?: number }, stored: MapGeoSettings['tiles']): FieldProblem[] {
  const next = { ...stored, ...tiles };
  const address = next.url_template === stored.url_template ? null : tileAddressProblem(next.url_template);
  const zoomed = next.min_zoom !== stored.min_zoom || next.max_zoom !== stored.max_zoom;
  return [
    ...(address ? [{ field: 'tiles.url_template', code: address }] : []),
    ...(zoomed && next.min_zoom > next.max_zoom ? [{ field: 'tiles.min_zoom', code: 'zoom_order' as const }] : []),
  ];
}

mapGeoRouter.put('/settings', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = settingsPatchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid settings', fields: refusedFieldsOf(parsed.error) });
    const patch = parsed.data;
    const refused = patch.tiles ? tilesProblems(patch.tiles, (await getMapGeoSettings(config)).tiles) : [];
    if (refused.length) return res.status(400).json({ error: 'Invalid settings', fields: refused });
    // If client sends the redacted marker, drop it so we don't overwrite the real key.
    if (patch.maxmind_update?.license_key === '••••••••') {
      delete patch.maxmind_update.license_key;
    }
    const merged = await patchMapGeoSettings(config, patch);
    // Audit
    const sb = getServiceClient(config);
    await recordAudit(config, sb, {
      action: 'map_geo.settings.update',
      entity_type: 'app_runtime_config',
      entity_id: null,
      user_id: adminIdOf(req),
      workspace_id: null,
      new_value: { keys: Object.keys(patch) },
    });
    const safe = {
      ...merged,
      maxmind_update: { ...merged.maxmind_update, license_key: merged.maxmind_update.license_key ? '••••••••' : '' },
    };
    res.json({ settings: safe });
  } catch (err) {
    // What was asked for is checked above: what fails here is ours.
    res.status(500).json({ error: errorMessage(err, 'Failed to save settings') });
  }
});

// ─── Health ──────────────────────────────────────────────────────
mapGeoRouter.get('/health', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const settings = await getMapGeoSettings(config);
    const enabled = settings.maxmind_local.enabled;
    const dbPath = settings.maxmind_local.db_path;
    const dbHealth = enabled && dbPath
      ? await checkMaxmindLocalHealth(dbPath)
      : {
          ok: false,
          file_exists: false,
          readable: false,
          usable: false,
          error: enabled ? 'No database path configured' : 'MaxMind Local is disabled',
        };
    const upd = settings.maxmind_update;
    const autoUpdateEnabled = upd.mode === 'auto' && !!upd.account_id && !!upd.license_key;
    // Loud, explicit degradation signal — never let the admin believe geo is
    // city-accurate while we are silently serving centroids.
    const degraded = enabled && !dbHealth.ok;
    const tiles = await resolveMapTilesConfig(config, null);
    res.json({
      maxmind_local: {
        enabled,
        db_path: dbPath,
        ...dbHealth,
      },
      maxmind_update: {
        mode: upd.mode,
        enabled: autoUpdateEnabled,
        has_credentials: !!upd.account_id && !!upd.license_key,
        edition_id: upd.edition_id,
        interval_hours: Math.max(MIN_INTERVAL_HOURS, Number(upd.interval_hours) || MIN_INTERVAL_HOURS),
        min_interval_hours: MIN_INTERVAL_HOURS,
        last_run_at: upd.last_run_at,
        last_status: upd.last_status,
        last_error: upd.last_error,
      },
      degraded,
      degraded_reason: degraded
        ? 'MaxMind Local is enabled but the database file is unavailable. Geo resolution is currently using fallback sources.'
        : null,
      tiles: {
        configured: !!tiles.tile_url,
        health_status: tiles.health_status,
        resolved_provider: tiles.resolved_provider,
        fallback_reason: tiles.fallback_reason,
      },
    });
  } catch (err) {
    res.status(500).json({ error: errorMessage(err, 'Health check failed') });
  }
});

// ─── Test resolve ────────────────────────────────────────────────
const testSchema = z.object({ ip: z.string().min(1) });

mapGeoRouter.post('/test-resolve', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const { ip } = testSchema.parse(req.body);
    const settings = await getMapGeoSettings(config);
    if (!settings.maxmind_local.enabled || !settings.maxmind_local.db_path) {
      return res.json({ ok: false, error: 'maxmind_local disabled or no DB path' });
    }
    const result = await lookupMaxmindLocal(settings.maxmind_local.db_path, ip, {
      autoReload: settings.maxmind_local.auto_reload,
      fresh: true,
    });
    if (!result) return res.json({ ok: false, error: 'No data for this IP', ip_hash: hashIp(ip) });
    res.json({
      ok: true,
      provider: 'maxmind_local',
      ip_hash: hashIp(ip),
      ...result,
    });
  } catch (err) {
    res.status(400).json({ error: errorMessage(err, 'Test failed') });
  }
});

// ─── MaxMind manual update — guidance only (host-side cron is the recommended path) ──
mapGeoRouter.post('/maxmind/run-update', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const settings = await getMapGeoSettings(config);
  const sb = getServiceClient(config);
  await recordAudit(config, sb, {
    action: 'map_geo.maxmind.update_requested',
    entity_type: 'app_runtime_config',
    user_id: adminIdOf(req),
    workspace_id: null,
    new_value: { edition_id: settings.maxmind_update.edition_id },
  });

  // Runs the same code path as the ticker: leased, atomic, validated.
  // Credentials never appear in the response or the audit payload.
  const outcome = await runMaxmindUpdateNow(config);
  res.json({
    ok: outcome.ok,
    status: outcome.status,
    reason: outcome.reason ?? null,
    db_path: settings.maxmind_local.db_path,
    edition_id: settings.maxmind_update.edition_id,
    size_bytes: outcome.size_bytes ?? null,
  });
});

// ─── Cache purge ─────────────────────────────────────────────────
mapGeoRouter.post('/cache/purge', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const purged = await purgeExpiredIpCache(config);
    res.json({ ok: true, purged });
  } catch (err) {
    res.status(500).json({ error: errorMessage(err, 'Purge failed') });
  }
});