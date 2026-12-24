// @vitest-environment node
/**
 * A platform admin's successful write leaves one row in the change trail:
 * the handler's own, or the general one that names the request and its fields
 * and never holds a value. Reads, refusals, failures, tests and dry runs
 * leave none, and a row that cannot be written costs the change nothing.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { Router, type Request } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const db = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, workspaces: [] as string[], fail: false }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async () => ({ data: true, error: null }),
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        if (db.fail) throw new Error('no connection');
        if (table === 'audit_logs') db.rows.push(row);
        return { error: null };
      },
      select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => ({ data: db.workspaces.includes(id) ? { id } : null, error: null }) }) }),
    }),
  }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async () => ({ sessionId: 's', userId: ADMIN, email: 'a@example.com' }),
}));
const ADMIN = '11111111-1111-4111-8111-111111111111';
const WS = '22222222-2222-4222-8222-222222222222';
const PERSON = '33333333-3333-4333-8333-333333333333';

const { requirePlatformAdmin } = await import('../../../server/lib/workspaceAuth.js');
const { recordAdminChange, withChangeInProgress } = await import('../../../server/services/auditLog.js');
const { getServiceClient } = await import('../../../server/supabase.js');

const config = { corsOrigins: [] } as never;
const app = express();
app.set('trust proxy', true);
app.use((req, _res, next) => { (req as Request & { serverConfig?: unknown }).serverConfig = config; next(); });
app.use(express.json());
app.use((req, _res, next) => withChangeInProgress(req, next));
const gate = Router();
gate.use(async (req, res, next) => { if (await requirePlatformAdmin(req, res)) next(); });
const inner = Router();
const ok = async (req: Request, res: express.Response) => {
  if (!(await requirePlatformAdmin(req, res))) return; // asked twice, as many handlers do
  res.json({ ok: true });
};
inner.get('/:providerName', ok);
inner.put('/:providerName', ok);
inner.post('/:providerName/test', ok);
gate.use('/providers/storage', inner);
gate.put('/users/:userId/phone', ok);
gate.delete('/providers/email/suppressions/:address', ok);
gate.patch('/users/:userId/profile', (_req, res) => { res.status(409).json({ error: 'no' }); });
gate.post('/retention/run-all', ok);
gate.delete('/management/workspaces/:workspaceId', ok);
gate.post('/something/new', ok);
gate.post('/something/slow', async (_req, res) => { await new Promise((r) => setTimeout(r, 150)); res.json({ ok: true }); });
gate.put('/simple-billing/settings', async (req, res) => {
  await recordAdminChange(config, getServiceClient(config), {
    actorId: ADMIN, action: 'admin.billing_settings.updated', entityType: 'billing_settings', before: { a: 1 }, after: { a: 2 },
  });
  res.json({});
});
app.use('/api/admin', gate);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

async function send(method: string, path: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: 'Bearer t', 'x-forwarded-for': '203.0.113.9' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await res.text();
  await new Promise((r) => setTimeout(r, 20));
  return res.status;
}

beforeEach(() => { db.rows = []; db.workspaces = [WS]; db.fail = false; });

describe('the change trail', () => {
  it('a write leaves one row: who, from where, which route, the names of the fields and no value', async () => {
    const values = ['very-secret-key', 'hidden-password', 'a private text', 'someone@example.com'];
    expect(await send('PUT', '/providers/storage/s3', {
      enabled: true, note: values[2], config: { access_key_id: values[0], secret: values[1] }, [values[3]]: 1,
    })).toBe(200);
    expect(db.rows).toEqual([{
      workspace_id: null, user_id: ADMIN, action: 'admin.storage_provider.changed', entity_type: 'admin.providers', entity_id: null,
      old_value: null, ip_address: '203.0.113.9',
      new_value: {
        method: 'PUT', route: '/api/admin/providers/storage/:providerName', ids: { providerName: 's3' },
        fields: ['enabled', 'note', 'config.access_key_id', 'config.secret'],
      },
    }]);
    for (const value of values) expect(JSON.stringify(db.rows)).not.toContain(value);
  });

  it('names the person and the workspace the request is about', async () => {
    await send('PUT', `/users/${PERSON}/phone`, { phone: '+98912' });
    await send('POST', '/something/new', { workspace_id: WS, user_id: PERSON });
    expect(db.rows).toMatchObject([
      { action: 'admin.user_phone.changed', entity_id: PERSON, workspace_id: null },
      { action: 'admin.other.changed', entity_type: 'admin.other', entity_id: PERSON, workspace_id: WS },
    ]);
  });

  it('a workspace being deleted, or one that is gone, stays named without taking the row along', async () => {
    await send('DELETE', `/management/workspaces/${WS}`);
    db.workspaces = [];
    await send('POST', '/something/new', { workspace_id: WS });
    expect(db.rows).toMatchObject([
      { workspace_id: null, entity_id: WS, new_value: { ids: { workspaceId: WS } } },
      { workspace_id: null, new_value: { workspace_id: WS } },
    ]);
  });

  it('a change whose browser left before the answer is in it too', async () => {
    const left = new AbortController();
    const sent = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/something/slow`, {
      method: 'POST', headers: { authorization: 'Bearer t' }, signal: left.signal,
    }).catch(() => 'left');
    setTimeout(() => left.abort(), 60);
    expect(await sent).toBe('left');
    await vi.waitFor(() => expect(db.rows).toMatchObject([{ action: 'admin.other.changed', user_id: ADMIN }]));
  });

  it('an address in the path is not kept', async () => {
    await send('DELETE', '/providers/email/suppressions/someone%40example.com');
    expect(db.rows).toHaveLength(1);
    expect(JSON.stringify(db.rows)).not.toContain('someone');
  });

  it('a handler that wrote its own row is not doubled', async () => {
    await send('PUT', '/simple-billing/settings', { a: 2 });
    expect(db.rows.map((r) => r.action)).toEqual(['admin.billing_settings.updated']);
  });

  it.each([
    ['a read', 'GET', '/providers/storage/s3', undefined, 200],
    ['a test of a connection', 'POST', '/providers/storage/s3/test', {}, 200],
    ['a dry run', 'POST', '/retention/run-all', { dryRun: true }, 200],
    ['a refusal', 'PATCH', `/users/${PERSON}/profile`, { full_name: 'x' }, 409],
  ])('%s leaves none', async (_what, method, path, body, status) => {
    expect(await send(method, path, body)).toBe(status);
    expect(db.rows).toEqual([]);
  });

  it('the word of a dry run means nothing on a route that has none', async () => {
    await send('PUT', `/users/${PERSON}/phone`, { phone: '+98912', dryRun: true });
    await send('POST', '/retention/run-all', { dryRun: false });
    expect(db.rows).toMatchObject([
      { action: 'admin.user_phone.changed', entity_id: PERSON },
      { action: 'admin.retention_cleanup.started' },
    ]);
  });

  it('a row that cannot be written costs the change nothing', async () => {
    db.fail = true;
    expect(await send('PUT', '/providers/storage/s3', {})).toBe(200);
  });
});
