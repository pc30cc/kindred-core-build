// @vitest-environment node
/**
 * What the browser is told about the brand before anyone signs in, while the
 * database cannot be read: GET /api/manifest.webmanifest
 * (server/routes/manifest.ts) and GET /api/platform/public/boot.js
 * (server/routes/platformPublic.ts).
 *
 * A failed read is no answer about the brand, so nothing built on it may be
 * kept by a browser or a shared cache: the manifest is refused (the browser
 * keeps the one it has, never an app named "App" with a generic icon), and
 * the empty boot script, which the page needs in any case, is not stored.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { WEBYAR_BRAND } from '../../../shared/webyarBrand';

const h = vi.hoisted(() => ({ failing: new Set<string>() }));

const ROWS: Record<string, unknown> = {
  platform_settings: { region_mode: 'iran', active_locales: ['fa'], default_locale: 'fa', site_mode: 'single_language' },
  platform_branding: {},
  platform_branding_localized: [{ locale: 'fa', platform_name: 'وب‌یار', meta_description: 'گفتگوی آنلاین' }],
  platform_domains: { public_base_url: 'https://example.com' },
};

vi.mock('../../../server/supabase.js', () => {
  // The client answers a failed query with `{ data: null, error }`.
  const answer = (table: string) => (h.failing.has(table) || h.failing.has('*')
    ? { data: null, error: { message: 'terminating connection due to administrator command' } }
    : { data: ROWS[table] ?? null, error: null });
  const builder = (table: string): object => new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (r: unknown) => unknown) => Promise.resolve(answer(table)).then(resolve);
      return () => builder(table);
    },
  });
  return { getServiceClient: () => ({ from: builder, rpc: async () => answer('rpc') }) };
});

const { manifestRouter } = await import('../../../server/routes/manifest.js');
const { platformPublicRouter } = await import('../../../server/routes/platformPublic.js');
const { __resetPlatformRegionCache, invalidatePlatformRegionCache } = await import('../../../server/services/platformRegion.js');
const { __resetPlatformPublicConfigForTests, invalidatePlatformPublicConfig } = await import('../../../server/services/platformPublicConfig.js');

const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'k' } }); next(); });
app.use('/api/manifest.webmanifest', manifestRouter);
app.use('/api/platform/public', platformPublicRouter);

beforeEach(() => {
  h.failing.clear();
  __resetPlatformRegionCache();
  __resetPlatformPublicConfigForTests();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('the manifest while the branding cannot be read', () => {
  it.each(['*', 'platform_branding', 'platform_branding_localized'])('is refused and not stored (%s)', async (table) => {
    h.failing.add(table);
    const res = await request(app).get('/api/manifest.webmanifest?locale=fa');
    expect(res.status).toBe(503);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.text).not.toContain('"App"');

    h.failing.clear();
    __resetPlatformRegionCache();
    const back = await request(app).get('/api/manifest.webmanifest?locale=fa');
    expect(back.status).toBe(200);
    expect(back.headers['cache-control']).toBe('public, max-age=300');
    expect(JSON.parse(back.text)).toMatchObject({ name: 'وب‌یار', icons: [{ src: WEBYAR_BRAND.pwa192 }, {}, {}] });
  });

  it('without the edition it still answers, but the icons of an unknown edition are not stored', async () => {
    h.failing.add('platform_settings');
    const res = await request(app).get('/api/manifest.webmanifest?locale=fa');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text).name).toBe('وب‌یار');
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('the manifest while the uploaded symbol cannot be read', () => {
  it('shows the kit\'s icons, and they are not stored', async () => {
    ROWS.platform_branding = { symbol_storage_key: 'platform/brand/symbol.svg' };
    try {
      expect((await request(app).get('/api/manifest.webmanifest?locale=fa')).status).toBe(200); // the edition is known from here on
      invalidatePlatformRegionCache();
      invalidatePlatformPublicConfig();
      h.failing.add('platform_settings');
      const res = await request(app).get('/api/manifest.webmanifest?locale=fa');
      expect(res.status).toBe(200);
      expect(JSON.parse(res.text).icons[0].src).toBe(WEBYAR_BRAND.pwa192);
      expect(res.headers['cache-control']).toBe('no-store');
    } finally {
      ROWS.platform_branding = {};
    }
  });
});

describe('boot.js while the configuration cannot be read', () => {
  it('is an empty boot object the browser does not keep', async () => {
    h.failing.add('*');
    const res = await request(app).get('/api/platform/public/boot.js');
    expect(res.status).toBe(200);
    expect(res.text).toBe('window.__PLATFORM_BOOT__={};');
    expect(res.headers['cache-control']).toBe('no-store');

    h.failing.clear();
    const back = await request(app).get('/api/platform/public/boot.js');
    expect(back.text).toContain('"edition":"iran"');
    expect(back.headers['cache-control']).toBe('public, max-age=60');
  });
});
