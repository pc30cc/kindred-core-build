// @vitest-environment node
/**
 * The settings the installed apps read (Windows, macOS, iPhone and Android)
 * and the push policy, one row per edition (migration 257), while the database cannot be read: a
 * failed read says nothing about the row, so the last one read stays in
 * force (a maintenance notice, a refused version), and it is read again
 * within seconds. The defaults are for an edition with no row, or while none
 * was read yet. The client answers a failed query with `{ data: null, error }`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config';

const h = vi.hoisted(() => ({ edition: 'iran' as 'iran' | 'international', row: null as Record<string, unknown> | null, fail: false, reads: 0 }));

vi.mock('../../../server/supabase.js', () => {
  const query: Record<string, unknown> = {
    maybeSingle: async () => {
      h.reads += 1;
      return h.fail ? { data: null, error: { message: 'terminating connection' } } : { data: h.row, error: null };
    },
  };
  for (const step of ['select', 'eq', 'order', 'limit']) query[step] = () => query;
  return { getServiceClient: () => ({ from: () => query }) };
});
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformEditionOrNull: async () => h.edition,
}));

const desktop = await import('../../../server/services/desktopApp/settings.js');
const macos = await import('../../../server/services/desktopApp/macosSettings.js');
const mobile = await import('../../../server/services/mobileApp/settings.js');
const push = await import('../../../server/services/push/platformSettings.js');

const CONFIG = {} as ServerConfig;
let now = 0;

beforeEach(() => {
  Object.assign(h, { edition: 'iran', row: null, fail: false, reads: 0 });
  now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  desktop.invalidateDesktopAppSettingsCache();
  macos.invalidateMacosAppSettingsCache();
  mobile.invalidateMobileAppSettingsCache();
  push.invalidatePushPlatformSettingsCache();
});
afterEach(() => vi.restoreAllMocks());

const LOADERS: Array<[string, () => Promise<object>, Record<string, unknown>, Record<string, unknown>]> = [
  ['Windows', () => desktop.loadDesktopAppSettings(CONFIG), { poll_interval_seconds: 45 }, { poll_interval_seconds: 60 }],
  ['macOS', () => macos.loadMacosAppSettings(CONFIG), { poll_interval_seconds: 45, maintenance_enabled: true }, { poll_interval_seconds: 60 }],
  ['iPhone and Android', () => mobile.loadMobileAppSettings(CONFIG), { android_maintenance_enabled: true, ios_default_language: 'tr' }, { ios_default_language: 'en' }],
  ['push', () => push.loadPushPlatformSettings(CONFIG), { push_enabled: false }, { push_enabled: true }],
];

describe.each(LOADERS)('%s settings, a failed read', (_app, load, saved, changed) => {
  it('keeps the row last read and reads again within seconds', async () => {
    h.row = { edition: 'iran', ...saved };
    const known = await load();
    expect(known).toMatchObject(saved);

    h.fail = true;
    now += 31_000;
    expect(await load()).toEqual(known);
    expect(h.reads).toBe(2);
    // Not a read per request meanwhile.
    expect(await load()).toEqual(known);
    expect(h.reads).toBe(2);

    h.fail = false;
    h.row = { edition: 'iran', ...changed };
    now += 5_001;
    expect(await load()).toMatchObject(changed);
  });

  it('answers the defaults when no row was read yet, and never the other edition\'s row', async () => {
    const defaults = await load(); // no row: the edition's defaults
    h.edition = 'international';
    h.row = { edition: 'international', ...saved };
    await load();

    h.edition = 'iran';
    h.fail = true;
    expect(await load()).toEqual(defaults);
    h.fail = false;
    h.row = { edition: 'iran', ...saved };
    now += 5_001;
    expect(await load()).toMatchObject(saved);
  });

  it('a row that is gone is not a failed read: the defaults', async () => {
    const defaults = await load();
    h.row = { edition: 'iran', ...saved };
    now += 31_000;
    expect(await load()).toMatchObject(saved);
    h.row = null;
    now += 31_000;
    expect(await load()).toEqual(defaults);
  });
});
