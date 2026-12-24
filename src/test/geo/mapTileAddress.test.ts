/**
 * A map tile address carries only the placeholders a map can fill: another
 * one is refused on save, and a stored one reads as "not configured".
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { unknownTilePlaceholders } from '../../../shared/mapTiles';

const geo = vi.hoisted(() => ({ url: '', patches: [] as unknown[] }));
vi.mock('../../../server/services/geo/settings.js', () => ({
  getMapGeoSettingsCached: async () => ({ tiles: { url_template: geo.url } }),
  getMapGeoSettings: async () => ({ tiles: { url_template: geo.url }, maxmind_update: {} }),
  patchMapGeoSettings: async (_c: unknown, patch: unknown) => { geo.patches.push(patch); return { maxmind_update: {} }; },
}));
vi.mock('../../../server/services/auditLog.js', () => ({ recordAudit: async () => undefined }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({}) }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({ requirePlatformAdmin: async () => true, serverConfigOf: () => ({}) }));

const { mapGeoRouter } = await import('../../../server/routes/mapGeo.js');
const { resolveMapTilesConfig } = await import('../../../server/services/maptiles/index.js');
const app = express().use(express.json()).use('/map', mapGeoRouter);
const save = (url_template: string) => request(app).put('/map/settings').send({ tiles: { url_template } });

beforeEach(() => { geo.url = ''; geo.patches = []; });

describe('a map tile address', () => {
  it('knows the placeholders a map fills', () => {
    expect(unknownTilePlaceholders('https://{s}.t.example/{z}/{x}/{y}{r}.png')).toEqual([]);
    expect(unknownTilePlaceholders('https://t.example/{z}/{x}/{-y}.png')).toEqual([]);
    expect(unknownTilePlaceholders('https://t.example/{z}/{x}/{y}.png?k={apikey}&v={ext}')).toEqual(['{apikey}', '{ext}']);
  });

  it('is saved when a map can draw it, or when it is empty', async () => {
    expect((await save('https://t.example/{z}/{x}/{y}.png')).status).toBe(200);
    expect((await save('')).status).toBe(200);
    expect((await save('https://t.example/{z}/{x}/{y}.png?k={apikey}')).status).toBe(400);
    expect(geo.patches).toHaveLength(2);
  });

  it('that cannot be drawn reads as not configured', async () => {
    geo.url = 'https://t.example/{z}/{x}/{y}.png?k={apikey}';
    expect(await resolveMapTilesConfig({} as never, null)).toMatchObject({ enabled: false, tile_url: null, fallback_no_map: true });
    geo.url = 'https://t.example/{z}/{x}/{y}.png';
    expect(await resolveMapTilesConfig({} as never, null)).toMatchObject({ enabled: true, tile_url: geo.url });
  });
});
