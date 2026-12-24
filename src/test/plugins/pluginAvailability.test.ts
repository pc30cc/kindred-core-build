// @vitest-environment node
/**
 * Whether a workspace can set a plugin up and, if not, the one reason it is
 * told (server/services/plugins/availability.ts), the list the panel and the
 * native apps read (catalog.ts), and the reading of the switches (pause.ts).
 * Only the plan's answer, the edition and the locks switch are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config.js';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const world = vi.hoisted(() => ({
  db: null as unknown,
  edition: 'iran' as 'iran' | 'international' | null,
  /** Plan keys the workspace has; `unreadable` ones could not be read. */
  plan: new Set<string>(),
  unreadable: new Set<string>(),
  asked: [] as string[],
  locks: true,
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(world.db as FakeServiceDb) }));
vi.mock('../../../server/services/platformRegion.js', () => ({ getPlatformEditionOrNull: async () => world.edition }));
vi.mock('../../../server/services/billing/planStops.js', () => ({
  planStopsActive: async (config: ServerConfig) => config.selfHostBillingUnlimited !== true && world.locks,
  isProviderStopped: async () => false,
  planLockedBody: () => ({ error: 'plan_locked', upgrade_required: true }),
}));
vi.mock('../../../server/middleware/featureGating.js', () => {
  const check = async (_url: string, _key: string, _ws: string, key: string, options?: { selfHostBillingUnlimited?: boolean }) => {
    world.asked.push(key);
    if (options?.selfHostBillingUnlimited) return { allowed: true };
    if (world.unreadable.has(key)) return { allowed: false, reason: 'rpc_error' };
    return { allowed: world.plan.has(key), reason: 'not_in_plan' };
  };
  return { checkChannelAccess: check, checkModuleAccess: check };
});

const { isPluginConfigured, resolvePluginAvailability } = await import('../../../server/services/plugins/availability.js');
const { listPluginCatalog } = await import('../../../server/services/plugins/catalog.js');
const { clearPluginPauseCache, channelStopReason, isPluginPaused } = await import('../../../server/services/plugins/pause.js');
const { setInstallationStatus } = await import('../../../server/services/plugins/state.js');
const { PLUGIN_REGISTRY } = await import('../../../server/plugins/registry.js');

const WS = 'ws-1';
const config = {
  pluginSecretsMasterKey: 'a'.repeat(64),
  channelsWebhookSigningKey: 'b'.repeat(64),
  publicChannelsBaseUrl: 'https://channels.test.local',
} as ServerConfig;
const ALL_KEYS = ['telegram', 'bale', 'whatsapp', 'instagram', 'x', 'gmail', 'yahoomail', 'email_inbox', 'commerce'];

let db: FakeServiceDb;
const rows = (table: string): Row[] => (db.tables[table] ??= []);
const platform = (pluginId: string, patch: Row) => rows('plugin_platform_state').push({
  plugin_id: pluginId, enabled: true, marketplace_visible: true, installable: true, maintenance_mode: false,
  featured: false, sort_order: 100, rollout_status: 'public', ...patch,
});
const reasonFor = async (pluginId: string, using = config) => {
  const answer = await resolvePluginAvailability(using, WS, pluginId);
  return answer.ok === false ? answer.reason : null;
};
const item = async (pluginId: string, using = config) =>
  (await listPluginCatalog(using, WS)).find((entry) => entry.id === pluginId);

function connect(pluginId: string, provider = pluginId): void {
  rows('workspace_plugin_installations').push({ id: `inst-${pluginId}`, workspace_id: WS, plugin_id: pluginId, instance_key: 'default', status: 'installed', settings: {} });
  rows('channel_integrations').push({
    id: `int-${pluginId}`, workspace_id: WS, installation_id: `inst-${pluginId}`, provider, status: 'connected', external_account_id: '1',
    username: 'sample', display_name: 'Sample', webhook_verified_at: '2026-01-01T00:00:00Z', last_inbound_at: null, last_outbound_at: null,
    last_error_code: null, last_error_at: null, metadata: {}, created_at: '2026-01-01T00:00:00Z',
  });
}

beforeEach(() => {
  db = createFakeServiceDb();
  Object.assign(world, { db, edition: 'iran', plan: new Set(ALL_KEYS), unreadable: new Set(), asked: [], locks: true });
  clearPluginPauseCache();
  vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'client');
  vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'secret');
  vi.stubEnv('GOOGLE_GMAIL_OAUTH_REDIRECT_URI', 'https://api.test.local/callback');
  vi.stubEnv('GMAIL_PUBSUB_TOPIC', 'projects/p/topics/t');
});
afterEach(() => vi.unstubAllEnvs());

describe('why a plugin cannot be set up', () => {
  it('nothing stops one the edition, the platform and the plan all have', async () => {
    for (const id of ['telegram', 'bale', 'whatsapp', 'instagram', 'x', 'woocommerce', 'whmcs', 'opencart']) {
      expect(await reasonFor(id), id).toBeNull();
    }
  });

  it('the edition comes first, then the platform, then the plan', async () => {
    expect(await reasonFor('nothing')).toBe('unknown_plugin');
    world.plan = new Set();
    world.edition = 'international';
    platform('bale', { enabled: false });
    expect(await reasonFor('bale')).toBe('not_available_in_edition');
    world.edition = 'iran';
    expect(await reasonFor('bale')).toBe('disabled_by_platform');
    // The plan is not even asked while the platform says no.
    expect(world.asked).toEqual([]);
    expect(await reasonFor('telegram')).toBe('plan_locked');
  });

  it.each([
    [{ rollout_status: 'coming_soon' }, 'coming_soon'],
    [{ enabled: false, maintenance_mode: true }, 'disabled_by_platform'],
    [{ maintenance_mode: true }, 'maintenance_mode'],
    [{ installable: false }, 'not_installable'],
  ])('the platform’s own switches: %j', async (patch, reason) => {
    platform('telegram', patch);
    expect(await reasonFor('telegram')).toBe(reason);
  });

  it('a set-up the platform never finished is said, not offered', async () => {
    expect(await reasonFor('telegram', { ...config, publicChannelsBaseUrl: '' })).toBe('not_configured');
    expect(await reasonFor('telegram', { ...config, channelsWebhookSigningKey: '' })).toBe('not_configured');
    expect(await reasonFor('woocommerce', { ...config, pluginSecretsMasterKey: '' })).toBe('not_configured');
    // Only the messengers go through the public address of the channels service.
    expect(isPluginConfigured({ ...config, publicChannelsBaseUrl: '' }, 'woocommerce')).toBe(true);
    vi.stubEnv('GMAIL_PUBSUB_TOPIC', '');
    expect(isPluginConfigured(config, 'gmail')).toBe(false);
  });

  it('a mailbox needs the mailbox page as well', async () => {
    world.plan.delete('email_inbox');
    expect(await reasonFor('gmail')).toBe('plan_locked');
  });

  it('a plan that could not be read is not called a plan without it', async () => {
    world.unreadable.add('telegram');
    expect(await reasonFor('telegram')).toBe('plan_unreadable');
  });

  it('an install without plan limits has every plugin', async () => {
    world.plan = new Set();
    const unlimited = { ...config, selfHostBillingUnlimited: true };
    for (const id of ['telegram', 'gmail', 'opencart']) expect(await reasonFor(id, unlimited), id).toBeNull();
    connect('telegram');
    expect(await item('telegram', unlimited)).toMatchObject({ state: 'active', planAllowed: true, stopped: false, blockedReason: null });
  });
});

describe('the list', () => {
  it('has every plugin of the edition, asks each plan key once, and names the keys a plan needs', async () => {
    const list = await listPluginCatalog(config, WS);
    expect(list.map((entry) => entry.id).sort()).toEqual(PLUGIN_REGISTRY.map((def) => def.id).sort());
    expect(world.asked.length).toBe(new Set(world.asked).size);
    expect(list.find((entry) => entry.id === 'gmail')?.planKeys).toEqual({ channel: 'gmail', modules: ['email_inbox'] });
    expect(list.find((entry) => entry.id === 'whmcs')?.planKeys).toEqual({ channel: null, modules: ['commerce'] });
    world.edition = 'international';
    expect(await item('bale')).toBeUndefined();
  });

  it('a hidden plugin stays with whoever has it connected', async () => {
    platform('telegram', { marketplace_visible: false });
    platform('instagram', { rollout_status: 'hidden' });
    connect('telegram');
    expect(await item('telegram')).toMatchObject({ state: 'active' });
    expect(await item('instagram')).toBeUndefined();
  });

  it('what is connected and no longer in the plan is stopped only while the locks are on', async () => {
    connect('telegram');
    world.plan.delete('telegram');
    expect(await item('telegram')).toMatchObject({ state: 'stopped', stopped: true, planAllowed: false, blockedReason: 'plan_locked' });
    world.locks = false;
    expect(await item('telegram')).toMatchObject({ state: 'active', stopped: false, planAllowed: false, blockedReason: 'plan_locked' });
  });

  it('a mailbox without the mailbox page is stopped, however the plan sells the mailbox', async () => {
    connect('yahoomail', 'yahoo');
    world.plan.delete('email_inbox');
    world.locks = false;
    expect(await item('yahoomail')).toMatchObject({ state: 'stopped', planAllowed: true });
  });

  it.each([[{ enabled: false }], [{ maintenance_mode: true }], [{ policy: { aiEnabled: false } }]])(
    'says that the assistant is kept from the stores that answer it live, and from no other: %j',
    async (patch) => {
      for (const id of ['opencart', 'whmcs', 'woocommerce', 'telegram']) {
        platform(id, patch);
        if (id === 'telegram') connect(id);
        else rows('commerce_connections').push({ id, workspace_id: WS, installation_id: `inst-${id}`, provider_type: id, store_id: null, health: 'connected', revoked_at: null });
      }
      const list = await listPluginCatalog(config, WS);
      expect(list.filter((entry) => entry.readsHeld).map((entry) => entry.id).sort()).toEqual(['opencart', 'whmcs']);
      rows('commerce_connections').length = 0;
      expect((await listPluginCatalog(config, WS)).some((entry) => entry.readsHeld)).toBe(false);
    },
  );

  it('an unreadable plan stops nothing that works', async () => {
    connect('telegram');
    world.unreadable.add('telegram');
    expect(await item('telegram')).toMatchObject({ state: 'active', blockedReason: 'plan_unreadable' });
  });

  it('says what is wrong with an account, a step left open at the provider included', async () => {
    connect('whatsapp');
    const integration = rows('channel_integrations')[0];
    integration.username = '+98 912 000 0000';
    integration.metadata = { webhook_confirmed_at: '2026-01-01T00:00:00Z', setup_warning: 'number_not_registered', setup_warning_at: '2026-01-02T00:00:00Z', access_token: 'never-shown' };
    const entry = await item('whatsapp');
    expect(entry).toMatchObject({
      state: 'attention',
      accounts: [{ label: '+98 912 000 0000', name: 'Sample', paused: false, problem: 'number_not_registered' }],
    });
    expect(JSON.stringify(entry)).not.toContain('never-shown');
  });

  it('a store’s row left behind is not a set-up under way; a messenger’s is', async () => {
    for (const id of ['woocommerce', 'telegram']) {
      rows('workspace_plugin_installations').push({ id, workspace_id: WS, plugin_id: id, instance_key: 'default', status: 'installed', settings: {} });
    }
    expect(await item('woocommerce')).toMatchObject({ state: 'available', installed: true, accounts: [] });
    expect(await item('telegram')).toMatchObject({ state: 'setup', installed: true, accounts: [] });
  });

  it('shows nothing of another workspace', async () => {
    connect('telegram');
    for (const table of ['workspace_plugin_installations', 'channel_integrations']) rows(table)[0].workspace_id = 'ws-2';
    expect(await item('telegram')).toMatchObject({ state: 'available', installed: false, accounts: [] });
  });
});

describe('reading the switches', () => {
  it('a change is seen at once, and by every name the provider has', async () => {
    connect('yahoomail', 'yahoo');
    expect(await channelStopReason(config, WS, 'yahoo')).toBeNull();
    await setInstallationStatus(config, 'inst-yahoomail', 'disabled');
    expect(await channelStopReason(config, WS, 'yahoo')).toBe('plugin_paused');
    expect(await channelStopReason(config, WS, 'yahoomail')).toBe('plugin_paused');
    expect(await isPluginPaused(config, 'ws-2', 'yahoo')).toBe(false);
    expect(await isPluginPaused(config, WS, null)).toBe(false);
  });

  it('one read serves everyone who asks meanwhile, and one begun before a change is not kept', async () => {
    connect('telegram');
    const asked = () => db.reads.filter((table) => table === 'workspace_plugin_installations').length;
    const early = [isPluginPaused(config, WS, 'telegram'), isPluginPaused(config, WS, 'telegram')];
    rows('workspace_plugin_installations')[0].status = 'disabled';
    clearPluginPauseCache(WS);
    await Promise.all(early);
    expect(asked()).toBe(1);
    expect(await isPluginPaused(config, WS, 'telegram')).toBe(true);
    await isPluginPaused(config, WS, 'telegram');
    expect(asked()).toBe(2);
  });

  it('a read that fails switches nothing off and is not remembered', async () => {
    connect('telegram');
    rows('workspace_plugin_installations')[0].status = 'disabled';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    db.failing.add('workspace_plugin_installations');
    expect(await isPluginPaused(config, WS, 'telegram')).toBe(false);
    db.failing.clear();
    expect(await isPluginPaused(config, WS, 'telegram')).toBe(true);
    warn.mockRestore();
  });
});
