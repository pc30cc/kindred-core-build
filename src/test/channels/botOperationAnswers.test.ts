// @vitest-environment node
/**
 * What the panel is told about a bot operation the worker has not finished:
 * how it went on, for this workspace's own operations only; and the command
 * menu published with the branding is the saved settings', whoever asks.
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb } from '../commerce/support/fakeSupabase';

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER_WS = '22222222-2222-4222-8222-222222222222';
const OP = '33333333-3333-4333-8333-333333333333';
const db = createFakeDb();
const synced = vi.hoisted(() => [] as unknown[]);

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client, getAnonClient: () => db.client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u1', isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => ['tr', 'en', 'fa'],
}));
vi.mock('../../../server/services/channels/telegram/setup.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/channels/telegram/setup.js')>()),
  requestTelegramProfileSync: async (_c: unknown, _i: string, patch: unknown) => {
    synced.push(patch);
    db.tables.channel_provider_operations = [{ id: OP, workspace_id: WS, integration_id: 'int-1', provider: 'telegram', status: 'succeeded', result: { applied: [] } }];
    return { id: OP };
  },
}));

const { pluginsRouter } = await import('../../../server/routes/plugins.js');

function app() {
  const a = express();
  a.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = {}; next(); });
  a.use(express.json());
  a.use('/api/plugins', pluginsRouter);
  return a;
}
const ask = (workspaceId: string) =>
  request(app()).get(`/api/plugins/operations/${OP}`).query({ workspace_id: workspaceId });

beforeEach(() => {
  synced.length = 0;
  db.tables = {
    channel_provider_operations: [
      { id: OP, workspace_id: WS, provider: 'telegram', operation: 'connect', status: 'failed', error_code: 'invalid_token', error_message: 'Unauthorized', request: { snapshot: {} } },
    ],
    channel_worker_heartbeats: [{ worker_id: 'w-1', last_seen_at: new Date().toISOString() }],
    workspace_plugin_installations: [{
      id: 'inst-1', workspace_id: WS, plugin_id: 'telegram', instance_key: 'default', status: 'installed',
      settings: { menu: { faqEnabled: false, guidesEnabled: true }, commandLocales: { tr: { start: 'Başlat', guides: 'Rehber' }, en: { start: 'Start' } } },
    }],
  };
});

describe('an operation that was still pending', () => {
  it('tells how it ended, and nothing else of the row', async () => {
    const res = await ask(WS);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: OP, operation: 'connect', status: 'failed', errorCode: 'invalid_token' });
  });
  it('is not found for another workspace', async () => {
    expect((await ask(OTHER_WS)).status).toBe(404);
  });
});

describe('the command menu published with the branding', () => {
  it('is the saved one, in the platform’s first language, whatever list came along', async () => {
    const res = await request(app()).post('/api/plugins/bot/telegram/profile').send({
      workspace_id: WS, name: 'Shop', commands: [{ command: 'faq', description: '' }, { command: 'start', description: 'Start' }],
    });
    expect(res.status).toBe(200);
    expect(synced).toHaveLength(1);
    const { name, commands } = synced[0] as { name: string; commands: { command: string; description: string }[] };
    expect(name).toBe('Shop');
    expect(commands.map((c) => c.command)).toEqual(['start', 'new', 'guides']);
    expect(commands.find((c) => c.command === 'start')?.description).toBe('Başlat');
  });
});
