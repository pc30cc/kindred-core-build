/**
 * geo_ip_cache — the place of an address, keyed by ip_hash.
 *
 * Sits in front of the live MaxMind reader and the configured provider.
 * The point of this table is to keep IP→geo lookups cheap when the same
 * IP is observed across many visitor sessions / workspaces.
 *
 * Keys: ip_hash (utils/clientIp.ts hashIp, never the raw IP).
 * TTL controlled by map_geo_settings.geo.cache_ttl_seconds.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';

export interface CachedGeo {
  source: string;
  country_code: string | null;
  country_name: string | null;
  region: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: string | null;
  accuracy_level: string | null;
  is_fallback: boolean;
}

export async function readIpCache(
  config: ServerConfig,
  ipHash: string,
): Promise<CachedGeo | null> {
  if (!ipHash) return null;
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('geo_ip_cache')
    .select('source, country_code, country_name, region, city, latitude, longitude, timezone, accuracy_level, is_fallback, expires_at')
    .eq('ip_hash', ipHash)
    .maybeSingle();
  if (!data) return null;
  if (data.expires_at && new Date(data.expires_at as any).getTime() < Date.now()) return null;
  return {
    source: data.source,
    country_code: data.country_code,
    country_name: data.country_name,
    region: data.region,
    city: data.city,
    latitude: data.latitude,
    longitude: data.longitude,
    timezone: data.timezone,
    accuracy_level: data.accuracy_level,
    is_fallback: !!data.is_fallback,
  };
}

export async function writeIpCache(
  config: ServerConfig,
  ipHash: string,
  geo: CachedGeo,
  ttlSeconds: number,
): Promise<void> {
  if (!ipHash) return;
  const sb = getServiceClient(config);
  const expires_at = new Date(Date.now() + Math.max(60, ttlSeconds) * 1000).toISOString();
  await sb.from('geo_ip_cache').upsert(
    {
      ip_hash: ipHash,
      source: geo.source,
      country_code: geo.country_code,
      country_name: geo.country_name,
      region: geo.region,
      city: geo.city,
      latitude: geo.latitude,
      longitude: geo.longitude,
      timezone: geo.timezone,
      accuracy_level: geo.accuracy_level,
      is_fallback: geo.is_fallback,
      resolved_at: new Date().toISOString(),
      expires_at,
    },
    { onConflict: 'ip_hash' },
  );
}

const PURGE_BATCH = 1000;
/** Under a ticker lease's two minutes; what is left waits for the next call. */
const MAX_PURGE_MS = 60 * 1000;

/**
 * Removes the rows past their expiry, which nothing reads any more, batch by
 * batch: this cache's, and those earlier versions left in visitor_geo_cache.
 * Answers how many went. ./rawIpRetention.ts calls it every six hours, Super
 * Admin → Map & Geo → "Purge expired cache rows" on demand.
 */
export async function purgeExpiredIpCache(config: ServerConfig): Promise<number> {
  const sb = getServiceClient(config);
  const before = new Date().toISOString();
  const until = Date.now() + MAX_PURGE_MS;
  let removed = 0;
  for (const table of ['geo_ip_cache', 'visitor_geo_cache']) {
    let batch = -1;
    while (batch !== 0 && Date.now() < until) {
      const { count, error } = await sb
        .from(table)
        .delete({ count: 'exact' })
        .lt('expires_at', before)
        .order('expires_at', { ascending: true })
        .limit(PURGE_BATCH);
      if (error) throw new Error(`Failed to purge ${table}: ${error.message}`);
      batch = count ?? 0;
      removed += batch;
    }
  }
  return removed;
}
