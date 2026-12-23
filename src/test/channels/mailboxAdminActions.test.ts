/**
 * The platform and workspace screens of a mailbox plugin (Gmail, Yahoo Mail):
 *   - "Force disconnect" of the Super Admin's runtime panel ends a mailbox as
 *     it ends a bot;
 *   - the activity log of the plugin `yahoomail` reads the rows its jobs and
 *     events are written with: the provider is called `yahoo` there.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createFakeDb, type FakeDb } from '../commerce/support/fakeSupabase';

const WS = '11111111-1111-4111-8111-111111111111';
let db: FakeDb;
const ended: unknown[][] = [];

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u1', isAdmin: false, role: 'owner' }),
  requirePlatformAdmin: async () => 'admin-1',
  serverConfigOf: () => ({}),
}));
vi.mock('../../../server/services/channels/gmail/oauth.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  disconnectGmail: async (_c: unknown, workspaceId: string) => { ended.push(['gmail', workspaceId]); },
}));
vi.mock('../../../server/services/channels/yahoo/oauth.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  disconnectYahoo: async (_c: unknown, workspaceId: string) => { ended.push(['yahoo', workspaceId]); },
}));
vi.mock('../../../server/services/channels/telegram/setup.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestTelegramDisconnect: async (_c: unknown, installationId: string, userId: string | null) => { ended.push(['bot', installationId, userId]); },
}));

const { pluginsRouter, adminPluginsRouter } = await import('../../../server/routes/plugins.js');
const app = express();
app.use(express.json());
app.use('/api/plugins/admin', adminPluginsRouter);
app.use('/api/plugins', pluginsRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

async function call(method: string, path: string) {
  const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plugins${path}`, { method });
  return { status: r.status, body: await r.json() as { ok?: boolean; error?: string; items?: { id: string }[] } };
}

const integration = (provider: string) => ({ id: `int-${provider}`, workspace_id: WS, installation_id: `inst-${provider}`, provider, status: 'connected' });
const at = '2026-10-01T00:00:00Z';
const job = (provider: string) => ({ id: `job-${provider}`, provider, job_type: 'poll', status: 'failed', attempt_count: 3, last_error: 'refused', created_at: at, updated_at: at, workspace_id: WS });
const event = (provider: string) => ({ id: `event-${provider}`, provider, status: 'processed', last_error: null, created_at: at, processed_at: at, workspace_id: WS });

beforeEach(() => {
  ended.length = 0;
  db = createFakeDb({
    channel_integrations: ['gmail', 'yahoo', 'telegram', 'unknown'].map(integration),
    channel_jobs: ['gmail', 'yahoo', 'telegram'].map(job),
    channel_inbound_events: ['gmail', 'yahoo', 'telegram'].map(event),
  });
});

describe('force disconnect', () => {
  it.each([
    ['gmail', ['gmail', WS]],
    ['yahoo', ['yahoo', WS]],
    ['telegram', ['bot', 'inst-telegram', 'admin-1']],
  ])('ends a %s integration', async (provider, expected) => {
    expect(await call('POST', `/admin/channels/integrations/int-${provider}/disconnect`)).toEqual({ status: 200, body: { ok: true } });
    expect(ended).toEqual([expected]);
  });

  it('refuses a provider it cannot end, and an unknown integration', async () => {
    expect((await call('POST', '/admin/channels/integrations/int-unknown/disconnect')).status).toBe(400);
    expect((await call('POST', '/admin/channels/integrations/int-none/disconnect')).status).toBe(404);
    expect(ended).toEqual([]);
  });
});

describe('the activity log', () => {
  const ids = (r: Awaited<ReturnType<typeof call>>) => (r.body.items ?? []).map((i) => i.id).sort();
  it.each([['yahoomail', 'yahoo'], ['gmail', 'gmail'], ['telegram', 'telegram']])('of %s shows its jobs and events', async (pluginId, provider) => {
    const own = [`event-${provider}`, `job-${provider}`];
    expect(ids(await call('GET', `/admin/${pluginId}/logs`))).toEqual(own);
    expect(ids(await call('GET', `/logs?workspace_id=${WS}&plugin_id=${pluginId}`))).toEqual(own);
  });
});
