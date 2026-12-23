/**
 * The raw visitor IP is kept for its retention period, then removed.
 *
 * A workspace may keep its visitors' raw IP (widget_settings.store_raw_ip,
 * off by default). How long is the platform's setting: Super Admin → Map &
 * Geo → "Raw IP retention (days)" (geo.raw_ip_retention_days, 0..365; 0 keeps
 * none past the next pass). Six hours apart one replica (the lease) clears
 * what is older, through visitor_raw_ip_clear_expired() (migration 327):
 * the session's ip_raw, and the copies on the contact and on the merge's
 * record. The rows themselves, the ip_hash and the resolved country and city
 * stay.
 *
 * Removing is final, so nothing is removed on a guess: a pass whose settings
 * cannot be read, or whose period is not a whole number of days in range,
 * does nothing. Turning geo enrichment off does not stop it: the period is
 * about what was stored. The lease only spares duplicate work; two passes at
 * once clear each row once. Before migration 327 a pass is a no-op.
 *
 * The places of addresses past their expiry (geo_ip_cache and the older
 * visitor_geo_cache) are removed in the same rounds.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { acquireTickerLease, releaseTickerLease } from '../observability/tickerLease.js';
import { purgeExpiredIpCache } from './ipCache.js';
import { getMapGeoSettings } from './settings.js';

export const RAW_IP_RETENTION_MAX_DAYS = 365;

const LEASE_NAME = 'visitor_raw_ip_retention';
const CACHE_LEASE_NAME = 'geo_cache_expiry';
const RUN_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const BOOT_DELAY_MS = 15 * 60 * 1000;       // 15 minutes after boot
const BATCH = 1000;
/** Under the lease's two minutes; what is left waits for the next pass. */
const MAX_PASS_MS = 90 * 1000;

export type RawIpRetentionPass =
  | { status: 'done' | 'partial'; days: number; cleared: number }
  | { status: 'skipped'; reason: 'settings_unreadable' | 'invalid_period' | 'not_migrated' | 'leased' | 'failed' };

let started = false;

const skipped = (reason: Extract<RawIpRetentionPass, { status: 'skipped' }>['reason']): RawIpRetentionPass =>
  ({ status: 'skipped', reason });

/** One pass. Never throws. */
export async function clearExpiredRawIps(config: ServerConfig): Promise<RawIpRetentionPass> {
  let days: unknown;
  try {
    days = (await getMapGeoSettings(config)).geo.raw_ip_retention_days;
  } catch {
    return skipped('settings_unreadable');
  }
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > RAW_IP_RETENTION_MAX_DAYS) {
    console.warn('[raw-ip-retention] the retention period is not a number of days between 0 and 365: nothing removed');
    return skipped('invalid_period');
  }

  try {
    if (!(await acquireTickerLease(config, LEASE_NAME))) return skipped('leased');
  } catch {
    return skipped('leased');
  }
  try {
    const sb = getServiceClient(config);
    const until = Date.now() + MAX_PASS_MS;
    let cleared = 0;
    while (Date.now() < until) {
      const { data, error } = await sb.rpc('visitor_raw_ip_clear_expired', { p_retention_days: days, p_batch: BATCH });
      if (error) {
        // Before migration 327 (42883; PGRST202 through the data layer).
        const code = String((error as { code?: string | null }).code ?? '');
        if (code === '42883' || code === 'PGRST202') return skipped('not_migrated');
        console.warn('[raw-ip-retention] pass failed:', error.message);
        return skipped('failed');
      }
      const row = (Array.isArray(data) ? data[0] : data) as { sessions?: number; contacts?: number; merges?: number } | null;
      const batch = (row?.sessions ?? 0) + (row?.contacts ?? 0) + (row?.merges ?? 0);
      cleared += batch;
      if (batch === 0) {
        if (cleared > 0) console.info(`[raw-ip-retention] removed ${cleared} raw IPs older than ${days} days`);
        return { status: 'done', days, cleared };
      }
    }
    console.info(`[raw-ip-retention] removed ${cleared} raw IPs older than ${days} days; the rest on the next pass`);
    return { status: 'partial', days, cleared };
  } catch (err) {
    console.warn('[raw-ip-retention] pass failed:', err instanceof Error ? err.message : err);
    return skipped('failed');
  } finally {
    await releaseTickerLease(config, LEASE_NAME);
  }
}

/** The geo caches' expired rows: how many went, or null when another replica has the pass or it failed. Never throws. */
export async function clearExpiredGeoCaches(config: ServerConfig): Promise<number | null> {
  try {
    if (!(await acquireTickerLease(config, CACHE_LEASE_NAME))) return null;
  } catch {
    return null;
  }
  try {
    const removed = await purgeExpiredIpCache(config);
    if (removed > 0) console.info(`[geo-cache] removed ${removed} expired rows`);
    return removed;
  } catch (err) {
    console.warn('[geo-cache] pass failed:', err instanceof Error ? err.message : err);
    return null;
  } finally {
    await releaseTickerLease(config, CACHE_LEASE_NAME);
  }
}

export function startRawIpRetention(config: ServerConfig): void {
  if (started) return;
  started = true;
  const run = () => { void clearExpiredRawIps(config).then(() => clearExpiredGeoCaches(config)); };
  const boot = setTimeout(() => {
    run();
    const id = setInterval(run, RUN_INTERVAL_MS);
    id.unref?.();
  }, BOOT_DELAY_MS);
  boot.unref?.();
}
