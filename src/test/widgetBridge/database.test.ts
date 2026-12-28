// @vitest-environment node
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import request from 'supertest';
import { BridgeStore, type LeasedContact } from '../../../worker/widget-bridge/store.js';
import { sendNext, syncReplies } from '../../../worker/widget-bridge/index.js';
import { LiveView } from '../../../worker/widget-bridge/live.js';
import { PreviewStore } from '../../../worker/widget-bridge/preview.js';
import { internationalBridgeProviders } from '../../../shared/widgetBridge.js';
import type { BridgeAdapter } from '../../../worker/widget-bridge/adapters.js';
import type { Queryable } from '../../../server/db/postgrest/types.js';

const gate = vi.hoisted(() => ({ admin: true, owner: '', workspace: '', pool: null as unknown as Queryable }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  requirePlatformAdmin: async (_req: unknown, res: express.Response) => {
    if (!gate.admin) { res.status(403).json({ error: 'Not authorized' }); return null; }
    return gate.owner;
  },
  serverConfigOf: () => ({}),
}));
vi.mock('../../../server/services/platformOrigins.js', () => ({ mutationOrigins: () => ['https://app.example.com'] }));
vi.mock('../../../server/db/index.js', () => ({ directPool: () => ({
  query: async (_sql: string, values: unknown[]) => ({ rows: values[0] === gate.workspace && values[1] === gate.owner ? [{ id: gate.workspace }] : [], rowCount: 0 }),
}) }));
vi.mock('../../../server/services/widgetBridge/config.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../server/services/widgetBridge/config.js')>();
  return { ...original, bridgePool: () => gate.pool };
});
vi.mock('../../../shared/net/hostGuard.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../shared/net/hostGuard.js')>();
  return { ...original, checkOutboundUrl: async () => ({ ok: true }) };
});
import { adminWidgetBridgeRouter } from '../../../server/routes/adminWidgetBridge.js';
import { widgetBridgeLinkRouter } from '../../../server/routes/widgetBridgeLinks.js';

const owner = '00000000-0000-4000-8000-000000000001';
const workspace = '00000000-0000-4000-8000-000000000002';
const worker = '00000000-0000-4000-8000-000000000003';
const identity = { name: 'Super Admin', email: 'admin@example.com', phone: '+905551234567' };
let db: PGlite;
const app = express(); app.use(express.json()); app.use('/bridge', adminWidgetBridgeRouter); app.use('/r', widgetBridgeLinkRouter);
const api = (path: string) => `/bridge${path}${path.includes('?') ? '&' : '?'}workspaceId=${gate.workspace}`;
const adapter = (): BridgeAdapter => ({ prepare: vi.fn(async () => {}), send: vi.fn(async () => true), receive: vi.fn(async () => []) });
const store = () => new BridgeStore(gate.pool, process.env.WIDGET_BRIDGE_APP_ID || 'webyar', worker);

async function connected(): Promise<LeasedContact> {
  await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
  await request(app).post(api('/contacts')).send({ url: 'https://example.com', enabled: true }).expect(201);
  return (await store().claim())!;
}
function queue(contact: LeasedContact, body = 'Hello', id = randomUUID()) {
  return request(app).post(api(`/contacts/${contact.id}/messages`)).send({ body, clientMessageId: id });
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(readFileSync(new URL('../../../deploy/widget-bridge/schema.sql', import.meta.url), 'utf8'));
  gate.pool = { query: async <R>(sql: string, values?: unknown[]) => {
    const result = await db.query<R>(sql, values); return { rows: result.rows, rowCount: result.affectedRows || 0 };
  } };
}, 30000);
afterAll(async () => { await db?.close(); vi.unstubAllEnvs(); });
beforeEach(async () => {
  await db.exec('TRUNCATE widget_bridge_settings, widget_bridge_directory_sites, widget_bridge_directory_messages CASCADE');
  gate.admin = true; gate.owner = owner; gate.workspace = workspace;
  vi.stubEnv('WIDGET_BRIDGE_ENABLED', '1'); vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'webyar');
  vi.stubEnv('WIDGET_BRIDGE_DATABASE_URL', 'postgresql://bridge@bridge-db/widget_bridge');
  vi.stubEnv('WIDGET_BRIDGE_ENCRYPTION_KEY', 'e'.repeat(64)); vi.stubEnv('DATABASE_URL', 'postgresql://main@main-db/webyar');
});

describe('standalone bridge database and API', () => {
  it('creates only isolated bridge tables, no main-app records', async () => {
    const { rows } = await db.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
    expect(rows.map(row => row.tablename)).toEqual(['widget_bridge_batches','widget_bridge_contacts','widget_bridge_directory_messages','widget_bridge_directory_sites','widget_bridge_links','widget_bridge_live','widget_bridge_messages','widget_bridge_previews','widget_bridge_routes','widget_bridge_settings']);
  });
  it('keeps the sending route apart from the settings: changing it stops no campaign', async () => {
    await request(app).put(api('/route')).send({ route: 'mac' }).expect(409);
    const contact = await connected();
    await store().release(contact, null);
    expect((await request(app).get(api('/route')).expect(200)).body).toEqual({ route: 'auto', available: { iran: false, mac: false } });
    await request(app).put(api('/route')).send({ route: 'elsewhere' }).expect(400);
    await request(app).put(api('/route')).send({ route: 'mac' }).expect(200);
    await queue(contact).expect(202);
    // The Mac is not connected: the site waits, it is not failed.
    expect(await store().claim({ iran: true, mac: false })).toBeNull();
    await store().reportRoutes({ iran: true, mac: true });
    expect((await request(app).get(api('/route')).expect(200)).body).toEqual({ route: 'mac', available: { iran: true, mac: true } });
    const leased = await store().claim({ iran: false, mac: true });
    expect(leased?.egress_route).toBe('mac');
    // A report older than a minute counts as not connected.
    await db.query(`UPDATE widget_bridge_routes SET checked_at=now()-interval '2 minutes'`);
    expect((await request(app).get(api('/route')).expect(200)).body.available).toEqual({ iran: false, mac: false });
    await request(app).put(api('/route')).send({ route: 'auto' }).expect(200);
    const queued = await db.query<{ delivery: string }>('SELECT delivery FROM widget_bridge_messages');
    expect(queued.rows.map(row => row.delivery)).toEqual(['queued']);
  });
  it('rejects ordinary users before touching the bridge database', async () => {
    gate.admin = false;
    await request(app).get(api('/contacts')).expect(403);
    expect((await db.query('SELECT * FROM widget_bridge_settings')).rows).toHaveLength(0);
  });
  it('rejects a customer workspace even for a platform admin', async () => {
    await request(app).get(`/bridge/contacts?workspaceId=${randomUUID()}`).expect(403);
  });
  it('fails closed if configured with the main app database', async () => {
    vi.stubEnv('WIDGET_BRIDGE_DATABASE_URL', 'postgresql://other:password@main-db:5432/webyar?sslmode=require');
    const response = await request(app).get(api('/settings')).expect(503);
    expect(response.body.error).toBe('bridge_database_must_be_separate');
  });
  it('starts disabled and requires saving default details before adding a site', async () => {
    const initial = await request(app).get(api('/settings')).expect(200);
    expect(initial.body.settings.enabled).toBe(false);
    await request(app).post(api('/contacts')).send({ url: 'https://example.com' }).expect(409);
  });
  it('stores the site name as the contact and never exposes encrypted sessions', async () => {
    const contact = await connected();
    expect(contact.name).toBe('example.com');
    await db.query('UPDATE widget_bridge_contacts SET session_envelope=$1 WHERE id=$2', [{ ciphertext: 'private-cookie' }, contact.id]);
    const response = await request(app).get(api('/contacts')).expect(200);
    expect(JSON.stringify(response.body)).not.toContain('private-cookie');
    expect(response.body.contacts[0]).not.toHaveProperty('session_envelope');
  });
  it('isolates app, owner and workspace in the same shared database', async () => {
    const contact = await connected();
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'respok');
    expect((await request(app).get(api('/contacts')).expect(200)).body.contacts).toEqual([]);
    await request(app).patch(api(`/contacts/${contact.id}`)).send({ enabled: false }).expect(404);
    await request(app).post(api(`/contacts/${contact.id}/messages`)).send({ body: 'not mine', clientMessageId: randomUUID() }).expect(409);
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'webyar'); gate.owner = randomUUID();
    expect((await request(app).get(api('/contacts')).expect(200)).body.contacts).toEqual([]);
    gate.owner = owner; gate.workspace = randomUUID();
    expect((await request(app).get(api('/contacts')).expect(200)).body.contacts).toEqual([]);
  });
  it('queues only once for a retried message and rejects reusing its id with different content', async () => {
    const contact = await connected(); const id = randomUUID();
    const first = await queue(contact, 'Hello', id).expect(202);
    const again = await queue(contact, 'Hello', id).expect(202);
    expect(again.body.message.id).toBe(first.body.message.id);
    await queue(contact, 'Changed', id).expect(409);
    expect((await db.query('SELECT * FROM widget_bridge_messages')).rows).toHaveLength(1);
  });
  it('allows only one worker to claim a site and never claims another app’s sites', async () => {
    await connected();
    expect(await new BridgeStore(gate.pool, 'webyar', randomUUID()).claim()).toBeNull();
    expect(await new BridgeStore(gate.pool, 'respok', randomUUID()).claim()).toBeNull();
  });
  it('keeps a live session open unless another enabled site is waiting for capacity', async () => {
    await connected();
    expect(await store().hasWaiting()).toBe(false);
    await request(app).post(api('/contacts')).send({ url: 'https://waiting.example.com', enabled: true }).expect(201);
    expect(await store().hasWaiting()).toBe(true);
    await new BridgeStore(gate.pool, 'webyar', randomUUID()).claim();
    expect(await store().hasWaiting()).toBe(false);
  });
  it('pauses unsupported/verification-blocked forms instead of repeatedly submitting default details', async () => {
    const contact = await connected(); await queue(contact).expect(202);
    await store().release(contact, 'composer_unavailable'); await store().reap();
    expect(await store().claim()).toBeNull();
    const response = await request(app).get(api('/contacts')).expect(200);
    expect(response.body.contacts[0].enabled).toBe(false);
    expect(response.body.contacts[0].last_error).toBe('composer_unavailable');
    await queue(contact).expect(409);
    await request(app).patch(api(`/contacts/${contact.id}`)).send({ enabled: true }).expect(200);
    // Re-enabled, the site is visited again for its next message.
    expect(await store().claim()).toBeNull();
    await queue(contact).expect(202);
    expect((await store().claim())?.id).toBe(contact.id);
  });
  it('posts queued messages through the worker and receives replies without echoing or duplicates', async () => {
    const contact = await connected(); await queue(contact).expect(202);
    const remote = adapter(); const persist = vi.fn(async () => {});
    await sendNext(store(), contact, remote, persist);
    expect(remote.send).toHaveBeenCalledWith('Hello'); expect(persist).toHaveBeenCalledTimes(2);
    await store().receive(contact, [{ key: 'reply-1', body: 'Welcome' }]);
    await store().receive(contact, [{ key: 'reply-1', body: 'Welcome' }]);
    const response = await request(app).get(api(`/contacts/${contact.id}/messages`)).expect(200);
    expect(response.body.messages.map((m: { direction: string; delivery: string }) => [m.direction, m.delivery])).toEqual([
      ['outbound','sent'], ['inbound','received'],
    ]);
  });
  it('syncs a large rendered history across batches without silently losing replies beyond the first batch', async () => {
    const contact = await connected(); const remote = adapter();
    const replies = Array.from({ length: 305 }, (_, i) => ({ key: `history-${i}`, body: `History ${i}` }));
    remote.receive = async () => replies;
    const cache = new Map<string, string>();
    await syncReplies(store(), contact, remote, cache);
    await syncReplies(store(), contact, remote, cache);
    await syncReplies(store(), contact, remote, cache);
    const { rows } = await db.query<{ body: string }>('SELECT body FROM widget_bridge_messages ORDER BY created_at,id');
    expect(rows.map(row => row.body)).toEqual(replies.map(reply => reply.body));
  });
  it('does not dispatch if saving session continuity fails', async () => {
    const contact = await connected(); await queue(contact).expect(202); const remote = adapter();
    await sendNext(store(), contact, remote, async () => { throw new Error('database down'); });
    expect(remote.send).not.toHaveBeenCalled();
    expect((await db.query<{ delivery: string }>('SELECT delivery FROM widget_bridge_messages')).rows[0].delivery).toBe('failed');
  });
  it('does not repeat a send after an ambiguous browser failure', async () => {
    const contact = await connected(); await queue(contact).expect(202); const remote = adapter();
    remote.send = vi.fn(async () => { throw new Error('browser disconnected after click'); });
    await sendNext(store(), contact, remote, async () => {});
    await sendNext(store(), contact, remote, async () => {});
    expect(remote.send).toHaveBeenCalledTimes(1);
    expect((await db.query<{ delivery: string }>('SELECT delivery FROM widget_bridge_messages')).rows[0].delivery).toBe('uncertain');
  });
  it('recovers pre-dispatch work but never automatically retries dispatching work', async () => {
    const contact = await connected(); await queue(contact, 'Prepared').expect(202); await queue(contact, 'Dispatched').expect(202);
    await db.query("UPDATE widget_bridge_messages SET delivery=CASE WHEN body='Prepared' THEN 'preparing' ELSE 'dispatching' END");
    await store().recover(contact);
    const { rows } = await db.query<{ body: string; delivery: string }>('SELECT body,delivery FROM widget_bridge_messages ORDER BY body');
    expect(rows).toEqual([{ body: 'Dispatched', delivery: 'uncertain' }, { body: 'Prepared', delivery: 'queued' }]);
  });
  it('visits a site again for an inbox message a stopped worker left half way', async () => {
    const contact = await connected();
    await queue(contact, 'Prepared').expect(202);
    expect((await store().next(contact))!.body).toBe('Prepared');
    // The worker died here: its lease runs out and nobody asks for a reply check.
    await db.query("UPDATE widget_bridge_contacts SET lease_until=now()-interval '1 second'");
    await store().reap();
    const restarted = new BridgeStore(gate.pool, 'webyar', randomUUID());
    const again = (await restarted.claim())!; expect(again?.id).toBe(contact.id);
    await restarted.recover(again);
    const message = (await restarted.next(again))!; expect(message.body).toBe('Prepared');
    await restarted.dispatch(again, message);
    await db.query("UPDATE widget_bridge_contacts SET lease_until=now()-interval '1 second'");
    const last = (await store().claim())!; expect(last?.id).toBe(contact.id);
    await store().recover(last);
    expect((await db.query('SELECT delivery,error FROM widget_bridge_messages')).rows).toEqual([{ delivery: 'uncertain', error: 'worker_interrupted' }]);
  });
  it('a visit cut short while an inbox message was leaving states the unknown result at once', async () => {
    const contact = await connected(); await queue(contact).expect(202);
    const message = (await store().next(contact))!; await store().dispatch(contact, message);
    await store().release(contact, 'widget_connection_failed');
    expect((await db.query('SELECT delivery,error FROM widget_bridge_messages')).rows).toEqual([{ delivery: 'uncertain', error: 'widget_connection_failed' }]);
    // One whose visit failed before that keeps waiting for the next try.
    await db.query("UPDATE widget_bridge_contacts SET lease_owner=$1,lease_until=now()+interval '45 seconds'", [worker]);
    await queue(contact, 'Next').expect(202);
    await store().release(contact, 'widget_offline');
    expect((await db.query("SELECT delivery FROM widget_bridge_messages WHERE body='Next'")).rows).toEqual([{ delivery: 'queued' }]);
  });
  it('disable during form preparation fences the send and keeps history', async () => {
    const contact = await connected(); await queue(contact).expect(202); const remote = adapter();
    remote.prepare = vi.fn(async () => { await request(app).put(api('/settings')).send({ enabled: false, identity }).expect(200); });
    await sendNext(store(), contact, remote, async () => {});
    expect(remote.send).not.toHaveBeenCalled(); expect(await store().alive(contact)).toBe(false);
    expect((await db.query<{ delivery: string }>('SELECT delivery FROM widget_bridge_messages')).rows[0].delivery).toBe('cancelled');
    await queue(contact).expect(409);
  });
  it('deletes only after a live browser lease is released, then cascades bridge messages', async () => {
    const contact = await connected(); await queue(contact).expect(202);
    await request(app).delete(api(`/contacts/${contact.id}`)).expect(202);
    expect((await db.query('SELECT * FROM widget_bridge_contacts')).rows).toHaveLength(1);
    expect(await store().alive(contact)).toBe(false);
    await store().release(contact, null); await store().reap();
    expect((await db.query('SELECT * FROM widget_bridge_contacts')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM widget_bridge_messages')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM widget_bridge_settings')).rows).toHaveLength(1);
  });
  it('purges one app’s bridge data while leaving the other app’s inbox intact', async () => {
    const contact = await connected();
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'respok'); await connected();
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'webyar');
    await request(app).delete(api('/settings')).expect(202); await store().release(contact, null); await store().reap();
    expect((await request(app).get(api('/contacts')).expect(200)).body.contacts).toEqual([]);
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'respok');
    expect((await request(app).get(api('/contacts')).expect(200)).body.contacts).toHaveLength(1);
  });
  it('cannot add a new contact while a workspace purge is closing its sessions', async () => {
    const contact = await connected();
    await request(app).delete(api('/settings')).expect(202);
    await request(app).post(api('/contacts')).send({ url: 'https://another.example.com', enabled: true }).expect(409);
    await store().release(contact, null); await store().reap();
    expect((await db.query('SELECT * FROM widget_bridge_settings')).rows).toHaveLength(0);
  });
  it('reads thread history with a scoped keyset cursor', async () => {
    const contact = await connected();
    await store().receive(contact, Array.from({ length: 105 }, (_, i) => ({ key: `reply-${i}`, body: `Reply ${i}` })));
    const latest = await request(app).get(api(`/contacts/${contact.id}/messages`)).expect(200);
    expect(latest.body.messages).toHaveLength(100); expect(latest.body.hasMore).toBe(true);
    const earlier = await request(app).get(api(`/contacts/${contact.id}/messages?before=${latest.body.messages[0].id}`)).expect(200);
    expect(earlier.body.messages).toHaveLength(5);
    expect(new Set([...earlier.body.messages,...latest.body.messages].map(m => m.id)).size).toBe(105);
    expect([...earlier.body.messages,...latest.body.messages].map(m => m.body)).toEqual(
      Array.from({ length: 105 }, (_, i) => `Reply ${i}`),
    );
  });
});


describe('ordered site batches', () => {
  function batch(urls = ['https://first.example.com', 'https://second.example.com'], clientBatchId = randomUUID()) {
    return request(app).post(api('/batches')).send({ urls, body: 'Batch hello', clientBatchId });
  }
  it('deduplicates sites, preserves order across workers, and resumes after restart', async () => {
    await request(app).put(api('/settings')).send({ roundSize:2, intervalSeconds:5, enabled: true, identity, allowedProviders: ['goftino'] }).expect(200);
    const id = randomUUID();
    const urls = ['https://first.example.com', 'https://first.example.com/#duplicate', 'https://second.example.com'];
    await batch(urls,id).expect(202); await batch(urls,id).expect(202);
    await batch(['https://third.example.com']).expect(409);
    const first = (await store().claim())!; expect(first.name).toBe('first.example.com');
    expect(first.allowed_providers).toEqual(['goftino']);
    expect(await new BridgeStore(gate.pool,'webyar',randomUUID()).claim()).toBeNull();
    const message = (await store().next(first))!;
    await store().dispatch(first,message);
    expect(await new BridgeStore(gate.pool,'webyar',randomUUID()).claim()).toBeNull();
    await db.query("UPDATE widget_bridge_contacts SET lease_until=now()-interval '1 second' WHERE id=$1",[first.id]);
    const restarted = (await store().claim())!; await store().recover(restarted);
    expect(await new BridgeStore(gate.pool,'webyar',randomUUID()).claim()).toBeNull();
    await request(app).post(api(`/batches/${id}/continue`)).send({ reviewVersion:1 }).expect(200);
    await db.query("UPDATE widget_bridge_batches SET next_send_at=now()-interval '1 second' WHERE id=$1",[id]);
    const second = (await new BridgeStore(gate.pool,'webyar',randomUUID()).claim())!;
    expect(second.name).toBe('second.example.com');
    const progress = await request(app).get(api(`/batches/${id}`)).expect(200);
    expect(progress.body.items.map((x: { delivery: string }) => x.delivery)).toEqual(['uncertain','queued']);
    expect((await db.query('SELECT * FROM widget_bridge_messages')).rows).toHaveLength(2);
  });
  it('moves past a failed widget and cancels pending sends without touching normal contacts', async () => {
    await request(app).put(api('/settings')).send({ roundSize:2, intervalSeconds:5, enabled: true, identity }).expect(200);
    const id = randomUUID(); await batch(undefined,id).expect(202);
    const first = (await store().claim())!;
    await store().release(first,'provider_not_allowed');
    // Nothing was sent to the first site: the batch goes on, after its wait.
    expect((await db.query<{ status: string }>('SELECT status FROM widget_bridge_batches WHERE id=$1',[id])).rows[0].status).toBe('running');
    expect(await store().claim()).toBeNull();
    await db.query("UPDATE widget_bridge_batches SET next_send_at=now()-interval '1 second' WHERE id=$1",[id]);
    const second = (await store().claim())!; expect(second.name).toBe('second.example.com');
    const msg = (await store().next(second))!;
    await request(app).delete(api(`/batches/${id}`)).expect(200);
    expect(await store().dispatch(second,msg)).toBe(false);
    const items = (await request(app).get(api(`/batches/${id}`))).body.items;
    expect(items.map((x: { delivery: string }) => x.delivery)).toEqual(['failed','cancelled']);
    expect((await db.query('SELECT * FROM widget_bridge_contacts')).rows).toHaveLength(2);
  });
  it('skips disabled existing contacts, completes, and isolates purge by app', async () => {
    await request(app).put(api('/settings')).send({ roundSize:2, intervalSeconds:5, enabled: true, identity }).expect(200);
    await request(app).post(api('/contacts')).send({ url:'https://first.example.com',enabled:false }).expect(201);
    const id = randomUUID(); await batch(undefined,id).expect(202);
    const second = (await store().claim())!; const remote = adapter();
    await sendNext(store(),second,remote,async()=>{}); await store().release(second,null); await store().reap();
    const batches = (await request(app).get(api('/batches'))).body.batches;
    expect(batches[0]).toMatchObject({ status:'completed',sent:1,skipped:1,total:2 });
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
    expect((await request(app).get(api('/batches'))).body.batches).toEqual([]);
    await request(app).delete(api('/settings')).expect(202);
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','webyar');
    expect((await request(app).get(api('/batches'))).body.batches).toHaveLength(1);
    await request(app).delete(api('/settings')).expect(202);
    expect((await db.query('SELECT * FROM widget_bridge_batches')).rows).toHaveLength(0);
  });
  it('rejects unsafe lists and requires allowed providers; settings changes cancel batches', async () => {
    await request(app).put(api('/settings')).send({ enabled:true,identity,allowedProviders:[] }).expect(200);
    await batch().expect(409);
    await request(app).put(api('/settings')).send({ enabled:true,identity,allowedProviders:['crisp'] }).expect(200);
    await batch(['https://127.0.0.1']).expect(400);
    const id=randomUUID();await batch(undefined,id).expect(202);
    await request(app).put(api('/settings')).send({ enabled:true,identity,allowedProviders:['goftino'] }).expect(200);
    expect((await request(app).get(api('/batches'))).body.batches[0].status).toBe('cancelled');
    expect((await request(app).get(api(`/batches/${id}`))).body.items.every((x: {delivery:string})=>x.delivery==='cancelled')).toBe(true);
  });
});


describe('paced rounds and approval', () => {
  it('defaults to one site, enforces cooldown, and rejects stale approvals', async () => {
    await request(app).put(api('/settings')).send({ enabled:true,identity }).expect(200);
    const id=randomUUID();
    await request(app).post(api('/batches')).send({ clientBatchId:id,body:'One at a time',urls:['https://one.example.com','https://two.example.com','https://three.example.com'] }).expect(202);
    const first=(await store().claim())!;
    await sendNext(store(),first,adapter(),async()=>{});
    await store().reap();
    const progress=(await request(app).get(api('/batches'))).body.batches[0];
    expect(progress).toMatchObject({status:'paused',round_size:1,interval_seconds:30,approved_through:1,review_version:1,sent:1});
    expect(await store().claim()).toBeNull();
    await request(app).post(api(`/batches/${id}/continue`)).send({reviewVersion:1}).expect(200);
    await request(app).post(api(`/batches/${id}/continue`)).send({reviewVersion:1}).expect(409);
    expect(await store().claim()).toBeNull(); // approval cannot bypass cooldown
    await db.query("UPDATE widget_bridge_batches SET next_send_at=now()-interval '1 second' WHERE id=$1",[id]);
    const second=(await store().claim())!;expect(second.name).toBe('two.example.com');
    await sendNext(store(),second,adapter(),async()=>{});await store().reap();
    await request(app).post(api(`/batches/${id}/continue`)).send({reviewVersion:1}).expect(409);
    expect((await request(app).get(api('/batches'))).body.batches[0]).toMatchObject({status:'paused',review_version:2,sent:2});
    await request(app).delete(api(`/batches/${id}`)).expect(200);
    expect((await request(app).get(api(`/batches/${id}`))).body.items[2].delivery).toBe('cancelled');
  });
  it('allows configured rounds but stops immediately at an uncertain send', async () => {
    await request(app).put(api('/settings')).send({enabled:true,identity,roundSize:3,intervalSeconds:10}).expect(200);
    await request(app).post(api('/batches')).send({clientBatchId:randomUUID(),body:'Careful',urls:['https://one.example.com','https://two.example.com']}).expect(202);
    const first=(await store().claim())!; const remote=adapter();remote.send=async()=>false;
    await sendNext(store(),first,remote,async()=>{});
    expect((await request(app).get(api('/batches'))).body.batches[0]).toMatchObject({status:'paused',uncertain:1,pending:1});
    expect(await store().claim()).toBeNull();
    await request(app).put(api('/settings')).send({enabled:true,identity,roundSize:0,intervalSeconds:1}).expect(400);
    await request(app).put(api('/settings')).send({enabled:true,identity,roundSize:1,intervalSeconds:-1}).expect(400);
  });
  it('with no wait, the next site starts as soon as the widget confirms the send', async () => {
    await request(app).put(api('/settings')).send({enabled:true,identity,roundSize:3,intervalSeconds:0}).expect(200);
    await request(app).post(api('/batches')).send({clientBatchId:randomUUID(),body:'Fast',urls:['https://one.example.com','https://two.example.com','https://three.example.com']}).expect(202);
    const first=(await store().claim())!;
    await sendNext(store(),first,adapter(),async()=>{});
    expect(await store().yieldForBatch(first)).toBe(true);
    await store().release(first,null);
    expect((await store().claim())!.name).toBe('two.example.com');
  });
  it('an automatic batch goes through the whole list without approval, and a paused one can continue automatically', async () => {
    await request(app).put(api('/settings')).send({enabled:true,identity,roundSize:1,intervalSeconds:0}).expect(200);
    const urls=['https://a1.example.com','https://a2.example.com','https://a3.example.com'];
    const id=randomUUID();
    await request(app).post(api('/batches')).send({clientBatchId:id,body:'Auto',urls,auto:true}).expect(202);
    // A retry without the flag is another request.
    await request(app).post(api('/batches')).send({clientBatchId:id,body:'Auto',urls}).expect(409);
    for (const name of ['a1','a2','a3']) {
      const contact=(await store().claim())!; expect(contact.name).toBe(`${name}.example.com`);
      await sendNext(store(),contact,adapter(),async()=>{}); await store().release(contact,null); await store().reap();
    }
    expect((await request(app).get(api('/batches'))).body.batches[0]).toMatchObject({status:'completed',sent:3,round_size:3,approved_through:3});
    // A batch started one site per round pauses after the first site; continuing automatically finishes it.
    const manual=randomUUID();
    await request(app).post(api('/batches')).send({clientBatchId:manual,body:'Manual',urls:['https://b1.example.com','https://b2.example.com','https://b3.example.com']}).expect(202);
    const b1=(await store().claim())!; await sendNext(store(),b1,adapter(),async()=>{}); await store().release(b1,null); await store().reap();
    const paused=(await request(app).get(api('/batches'))).body.batches.find((b: { id: string }) => b.id===manual);
    expect(paused).toMatchObject({status:'paused',approved_through:1});
    await request(app).post(api(`/batches/${manual}/continue`)).send({reviewVersion:paused.review_version,auto:true}).expect(200);
    for (const name of ['b2','b3']) {
      const contact=(await store().claim())!; expect(contact.name).toBe(`${name}.example.com`);
      await sendNext(store(),contact,adapter(),async()=>{}); await store().release(contact,null); await store().reap();
    }
    expect((await request(app).get(api('/batches'))).body.batches.find((b: { id: string }) => b.id===manual)).toMatchObject({status:'completed',sent:3});
  });
  it('an automatic campaign notes an uncertain send and goes on, and pauses only after 25 failures in a row', async () => {
    await request(app).put(api('/settings')).send({enabled:true,identity,roundSize:1,intervalSeconds:0}).expect(200);
    const urls=['https://u.example.com','https://next.example.com',...Array.from({length:26},(_,n)=>`https://dead${n+1}.example.com`)];
    await request(app).post(api('/batches')).send({clientBatchId:randomUUID(),body:'Go',urls,auto:true}).expect(202);
    const status=async()=>(await request(app).get(api('/batches'))).body.batches[0];
    const u=(await store().claim())!; const remote=adapter(); remote.send=async()=>false;
    await sendNext(store(),u,remote,async()=>{}); await store().release(u,null);
    expect(await status()).toMatchObject({status:'running',uncertain:1});
    const next=(await store().claim())!; expect(next.name).toBe('next.example.com');
    await sendNext(store(),next,adapter(),async()=>{}); await store().release(next,null);
    for (let n=1;n<=25;n++) {
      expect((await status()).status).toBe('running');
      const dead=(await store().claim())!; expect(dead.name).toBe(`dead${n}.example.com`);
      await store().release(dead,'unsupported_widget');
    }
    expect(await status()).toMatchObject({status:'paused',sent:1,uncertain:1,failed:25,pending:1});
  });
  it('skips sites where nothing was sent and pauses after 5 failures in a row', async () => {
    await request(app).put(api('/settings')).send({enabled:true,identity,roundSize:10,intervalSeconds:0}).expect(200);
    const urls=['https://ok.example.com',...[1,2,3,4,5,6].map(n=>`https://dead${n}.example.com`)];
    await request(app).post(api('/batches')).send({clientBatchId:randomUUID(),body:'Go',urls}).expect(202);
    const ok=(await store().claim())!; await sendNext(store(),ok,adapter(),async()=>{}); await store().release(ok,null);
    const status=async()=>(await request(app).get(api('/batches'))).body.batches[0].status;
    for (let n=1;n<=5;n++) {
      expect(await status()).toBe('running');
      const dead=(await store().claim())!; expect(dead.name).toBe(`dead${n}.example.com`);
      await store().release(dead,n%2 ? 'widget_offline' : 'widget_connection_failed');
    }
    expect(await status()).toBe('paused');
    expect(await store().claim()).toBeNull();
    expect((await request(app).get(api('/batches'))).body.batches[0]).toMatchObject({sent:1,failed:5,pending:1});
  });
});

it.each([{ auto: false, brake: 5 }, { auto: true, brake: 25 }])('counts failures in a row anew once a person continued the campaign (auto: $auto)', async ({ auto, brake }) => {
  await request(app).put(api('/settings')).send({ enabled: true, identity, roundSize: 50, intervalSeconds: 0 }).expect(200);
  const id = randomUUID();
  await request(app).post(api('/batches')).send({ clientBatchId: id, body: 'Go', auto, urls: Array.from({ length: brake * 2 + 1 }, (_, n) => `https://dead${n + 1}.example.com`) }).expect(202);
  const campaign = async () => (await request(app).get(api('/live'))).body.campaign;
  const fail = async () => { const dead = (await store().claim())!; await store().release(dead, 'widget_offline'); await store().reap(); };
  /** The sites before this position failed too, without a visit each here. */
  const failedBefore = (position: number) => db.query("UPDATE widget_bridge_messages SET delivery='failed' WHERE batch_position<$1", [position]);
  await failedBefore(brake - 1); await fail();
  expect((await campaign()).status).toBe('running');
  await fail();
  const paused = await campaign();
  expect(paused).toMatchObject({ status: 'paused', state: 'failures', failed: brake });
  await request(app).post(api(`/batches/${id}/continue`)).send({ reviewVersion: paused.review_version }).expect(200);
  // The reviewed failures are not counted again: only a new run pauses it.
  await fail();
  expect((await campaign()).status).toBe('running');
  await failedBefore(brake * 2 - 1); await fail();
  expect((await campaign()).status).toBe('running');
  await fail();
  expect(await campaign()).toMatchObject({ status: 'paused', state: 'failures', failed: brake * 2, next_position: brake * 2 + 1 });
});
it('says a round is done, not that sites failed, when the failures before it were already reviewed', async () => {
  await request(app).put(api('/settings')).send({ enabled: true, identity, roundSize: 6, intervalSeconds: 0 }).expect(200);
  const id = randomUUID();
  await request(app).post(api('/batches')).send({ clientBatchId: id, body: 'Go', urls: Array.from({ length: 8 }, (_, n) => `https://dead${n + 1}.example.com`) }).expect(202);
  const campaign = async () => (await request(app).get(api('/live'))).body.campaign;
  const fail = async () => { const dead = (await store().claim())!; await store().release(dead, 'widget_offline'); await store().reap(); };
  for (let n = 1; n <= 5; n++) await fail();
  await request(app).post(api(`/batches/${id}/continue`)).send({ reviewVersion: (await campaign()).review_version }).expect(200);
  await fail();
  expect(await campaign()).toMatchObject({ status: 'paused', state: 'round', failed: 6 });
});

it('processes a configured round sequentially with a gap after each site, then waits for approval', async () => {
  await request(app).put(api('/settings')).send({enabled:true,identity,roundSize:3,intervalSeconds:60}).expect(200);
  const id=randomUUID();
  await request(app).post(api('/batches')).send({clientBatchId:id,body:'Slow round',urls:[1,2,3,4].map(n=>`https://site${n}.example.com`)}).expect(202);
  for (let n=1;n<=3;n++) {
    const contact=(await store().claim())!; expect(contact.name).toBe(`site${n}.example.com`);
    await sendNext(store(),contact,adapter(),async()=>{});
    expect(await store().claim()).toBeNull();
    await db.query("UPDATE widget_bridge_batches SET next_send_at=now()-interval '1 second' WHERE id=$1",[id]);
  }
  await store().reap();
  expect((await request(app).get(api('/batches'))).body.batches[0]).toMatchObject({status:'paused',sent:3,pending:1});
  expect(await store().claim()).toBeNull();
});


describe('provider website exclusion through API and worker', () => {
  it('rejects a provider contact with a specific reason', async () => {
    const result = await request(app).post(api('/contacts')).send({ url: 'https://www.goftino.com', enabled: true }).expect(400);
    expect(result.body.error).toBe('provider_site_blocked');
    expect((await db.query('SELECT * FROM widget_bridge_contacts')).rows).toHaveLength(0);
  });
  it('retains blocked batch rows as skipped without creating contacts or messages', async () => {
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    const id = randomUUID();
    await request(app).post(api('/batches')).send({ clientBatchId:id, body:'Hello', urls:['https://goftino.com', 'https://tayebatstore.ir', 'https://docs.crisp.chat'] }).expect(202);
    const result = await request(app).get(api(`/batches/${id}`)).expect(200);
    expect(result.body.items.map((item: { delivery:string })=>item.delivery)).toEqual(['skipped','queued','skipped']);
    expect(result.body.items[0].error).toBe('provider_site_blocked');
    expect((await db.query('SELECT url FROM widget_bridge_contacts')).rows).toEqual([{url:'https://tayebatstore.ir/'}]);
    expect((await db.query('SELECT * FROM widget_bridge_messages')).rows).toHaveLength(1);
  });
  it('fences legacy contacts at queue, enable and worker dispatch', async () => {
    const contact = await connected();
    await queue(contact).expect(202);
    await db.query('UPDATE widget_bridge_contacts SET url=$1 WHERE id=$2',['https://support.goftino.com',contact.id]);
    const blocked = { ...contact,url:'https://support.goftino.com' };
    expect((await queue(blocked).expect(400)).body.error).toBe('provider_site_blocked');
    await request(app).patch(api(`/contacts/${contact.id}`)).send({enabled:true}).expect(400);
    const widget = adapter();
    await sendNext(store(),blocked,widget,async()=>{});
    expect(widget.prepare).not.toHaveBeenCalled(); expect(widget.send).not.toHaveBeenCalled();
    expect((await db.query('SELECT delivery,error FROM widget_bridge_messages')).rows).toEqual([{delivery:'failed',error:'provider_site_blocked'}]);
  });
});


describe('AI reply follow-up classification', () => {
  it('marks a contact only with an actual stored AI reply after an outbound attempt, and scopes the list', async () => {
    const contact = await connected();
    await store().receive(contact,[{key:'welcome',body:'Welcome',aiLabel:'هوش مصنوعی ایران سرور'}]);
    expect((await request(app).get(api('/contacts?aiReplied=true')).expect(200)).body.contacts).toEqual([]);
    await queue(contact).expect(202); await sendNext(store(),contact,adapter(),async()=>{});
    await store().receive(contact,[{key:'ai-response',body:'سلام، بفرمایید.',aiLabel:'هوش مصنوعی ایران سرور'}]);
    const list = await request(app).get(api('/contacts?aiReplied=true')).expect(200);
    expect(list.body.contacts).toHaveLength(1);
    expect(list.body.contacts[0]).toMatchObject({id:contact.id,ai_reply_source:'widget_label',ai_reply_label:'هوش مصنوعی ایران سرور'});
    const messages = await request(app).get(api(`/contacts/${contact.id}/messages`)).expect(200);
    expect(messages.body.messages.find((m:{dedupe_key:string})=>m.dedupe_key==='ai-response').ai_label).toBe('هوش مصنوعی ایران سرور');
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
    expect((await request(app).get(api('/contacts?aiReplied=true')).expect(200)).body.contacts).toEqual([]);
    await request(app).put(api(`/contacts/${contact.id}/ai-reply`)).send({aiReplied:false}).expect(404);
  });
  it('supports manual marks and corrections without creating sends or re-adding duplicate replies', async () => {
    const contact = await connected();
    await queue(contact).expect(202); await sendNext(store(),contact,adapter(),async()=>{});
    const message = {key:'ai',body:'Reply',aiLabel:'AI assistant'};
    await store().receive(contact,[message]);
    await request(app).put(api(`/contacts/${contact.id}/ai-reply`)).send({aiReplied:false}).expect(200);
    await store().receive(contact,[message]);
    expect((await request(app).get(api('/contacts?aiReplied=true')).expect(200)).body.contacts).toEqual([]);
    await request(app).put(api(`/contacts/${contact.id}/ai-reply`)).send({aiReplied:true}).expect(200);
    expect((await request(app).get(api('/contacts?aiReplied=true')).expect(200)).body.contacts[0].ai_reply_source).toBe('manual');
    expect((await db.query("SELECT * FROM widget_bridge_messages WHERE direction='outbound'")).rows).toHaveLength(1);
    await request(app).get(api('/contacts?aiReplied=maybe')).expect(400);
  });
  it('does not classify human prose or persist classification from a stale worker', async () => {
    const contact = await connected();
    await queue(contact).expect(202); await sendNext(store(),contact,adapter(),async()=>{});
    await store().receive(contact,[{key:'human',body:'I am an AI assistant',aiLabel:'Ali'}]);
    await db.query('UPDATE widget_bridge_contacts SET generation=generation+1 WHERE id=$1',[contact.id]);
    await store().receive(contact,[{key:'stale',body:'Hi',aiLabel:'AI assistant'}]);
    expect((await request(app).get(api('/contacts?aiReplied=true')).expect(200)).body.contacts).toEqual([]);
    expect((await db.query("SELECT * FROM widget_bridge_messages WHERE dedupe_key='stale'")).rows).toHaveLength(0);
  });
});

describe('provider website lists', () => {
  it('saves independent normalized lists and preserves them across settings changes', async () => {
    await request(app).put(api('/site-lists/goftino')).send({urls:[]}).expect(409);
    await request(app).put(api('/settings')).send({enabled:true,identity}).expect(200);
    await request(app).put(api('/site-lists/shared')).send({urls:['shared.example.com'],includeShared:true}).expect(200);
    await request(app).put(api('/site-lists/crisp')).send({urls:['crisp-example.com']}).expect(200);
    await request(app).put(api('/site-lists/goftino')).send({urls:['example.com','https://example.com/#duplicate'],includeShared:true}).expect(200);
    await request(app).put(api('/settings')).send({enabled:true,identity}).expect(200);
    expect((await request(app).get(api('/site-lists')).expect(200)).body.lists).toEqual({
      shared:{urls:['https://shared.example.com/'],includeShared:false},
      crisp:{urls:['https://crisp-example.com/'],includeShared:false},
      goftino:{urls:['https://example.com/'],includeShared:true},
    });
    await request(app).put(api('/site-lists/goftino')).send({urls:[],includeShared:false}).expect(200);
    expect((await request(app).get(api('/site-lists'))).body.lists.crisp.urls).toHaveLength(1);
    expect((await request(app).get(api('/site-lists'))).body.lists.goftino.urls).toEqual([]);
    await request(app).delete(api('/settings')).expect(202); await store().reap();
    expect((await request(app).get(api('/site-lists'))).body.lists).toEqual({});
  });
  it('rejects unsafe lists and isolates their application, owner and workspace', async () => {
    await request(app).put(api('/settings')).send({enabled:true,identity}).expect(200);
    for(const urls of [['http://example.com'],['https://127.0.0.1'],['https://example.com:8443'],Array(501).fill('example.com')]) {
      await request(app).put(api('/site-lists/goftino')).send({urls}).expect(400);
    }
    await request(app).put(api('/site-lists/unknown')).send({urls:[]}).expect(400);
    await request(app).put(api('/site-lists/goftino')).send({urls:['example.com']}).expect(200);
    // Crisp is valid in both apps, so the provider filter cannot mask a cross-app leak.
    await request(app).put(api('/site-lists/crisp')).send({urls:['shop.example.com']}).expect(200);
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
    expect((await request(app).get(api('/site-lists')).expect(200)).body.lists).toEqual({});
    await request(app).put(api('/site-lists/crisp')).send({urls:[]}).expect(409, { error: 'save_settings_first' });
    for (const provider of ['goftino', 'raychat', 'gapify', 'muchat']) {
      await request(app).put(api(`/site-lists/${provider}`)).send({urls:[]}).expect(400, { error: 'invalid_site_list' });
    }
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','webyar'); gate.owner=randomUUID();
    expect((await request(app).get(api('/site-lists'))).body.lists).toEqual({});
    gate.owner=owner; gate.workspace=randomUUID();
    expect((await request(app).get(api('/site-lists'))).body.lists).toEqual({});
    gate.workspace=workspace; gate.admin=false;
    await request(app).get(api('/site-lists')).expect(403);
    await request(app).put(api('/site-lists/goftino')).send({urls:[]}).expect(403);
  });
  it.each(['crisp', 'livechat', 'tidio', 'jivochat'] as const)('binds an existing auto contact through dispatch for %s in Respok', async provider => {
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
    const contact = await connected();
    const id = randomUUID();
    await db.query(`INSERT INTO widget_bridge_directory_sites(app_id,list_key,list_label,domain,url,widgets)
      VALUES ('respok',$1,$1,'example.com',$2,ARRAY[$1::text])`,[provider, contact.url]);
    const list = (await request(app).get(api('/directory')).expect(200)).body.lists[0];
    expect(list.provider).toBe(provider);
    await request(app).put(api('/directory/'+provider+'/message')).send({body:'Test'}).expect(200);
    await request(app).post(api('/directory/'+provider+'/send')).send({mode:'new',clientBatchId:id}).expect(202);
    expect(await store().visitProvider(contact)).toBe(provider);
    const atAction: string[] = [];
    const remote: BridgeAdapter = {
      provider, receive: async () => [],
      prepare: async () => { atAction.push(await store().visitProvider(contact)); },
      send: async () => { atAction.push(await store().visitProvider(contact)); return true; },
    };
    await sendNext(store(),contact,remote,async () => {});
    await sendNext(store(),contact,remote,async () => {});
    expect(atAction).toEqual([provider,provider]);
    expect((await db.query('SELECT delivery, required_provider FROM widget_bridge_messages')).rows)
      .toEqual([{ delivery:'sent', required_provider:provider }]);
  });
  it.each(['app.crisp.chat','www.livechat.com','secure.livechatinc.com','widget.tidio.co','www.tidio.com','www.jivochat.com','code.jivosite.com'])(
    'does not treat a provider site as a recipient (%s)', async host => {
      vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
      await request(app).post(api('/contacts')).send({url:'https://'+host+'/'}).expect(400, {error:'provider_site_blocked'});
    });
  it.each(['failed','sent','uncertain','bulk'] as const)('protects existing contacts on a manual brand correction after %s', async prior => {
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
    await request(app).put(api('/settings')).send({ enabled:true, identity, allowedProviders:['tawk-to','livechat'] }).expect(200);
    const url='https://shop.example.com/';
    const id=randomUUID();
    await request(app).post(api('/batches')).send({ clientBatchId:id, urls:[url], body:'Test', provider:'tawk-to' }).expect(202);
    const contact = (await store().claim())!;
    if (prior === 'sent' || prior === 'uncertain') {
      await sendNext(store(),contact,{...adapter(),provider:'tawk-to',send:async()=>prior==='sent'},async()=>{});
    }
    await store().release(contact,'widget_offline');
    await request(app).delete(api('/batches/'+id)).expect(200);
    await request(app).post(api('/batches')).send({clientBatchId:randomUUID(), urls:[url], body:'New',provider:'livechat',auto:prior==='bulk'}).expect(202);
    const next = (await store().claim())!;
    expect(next.provider).toBe(prior==='failed'?'livechat':'tawk-to');
    if (prior==='failed') expect(await store().visitProvider(next)).toBe('livechat');
    else await expect(store().visitProvider(next)).rejects.toThrow('widget_provider_mismatch');
  });
  it('resolves the requested provider before preparing an existing Respok auto contact', async () => {
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
    const contact = await connected();
    expect(contact.provider).toBe('auto');
    const id = randomUUID();
    await request(app).post(api('/batches')).send({ clientBatchId:id, body:'Test', urls:[contact.url], provider:'tawk-to' }).expect(202);
    expect(await store().visitProvider(contact)).toBe('tawk-to');
    await expect(store().visitProvider({ ...contact, provider:'crisp' })).rejects.toThrow('widget_provider_mismatch');
    await request(app).delete(api(`/batches/${id}`)).expect(200);
    await expect(store().visitProvider(contact)).rejects.toThrow('connection_stopped');
    expect(await store().next(contact)).toBeNull();
  });
  it.each(['tawk_offline','widget_provider_mismatch','widget_load_timeout','prechat_incomplete','manual_action_required',
    'tidio_script_missing','tidio_script_failed','tidio_not_ready','tidio_no_panel'])(
    'keeps the precise Respok failure %s without dispatching a message', async error => {
      vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
      const provider = error.startsWith('tidio_') ? 'tidio' : 'tawk-to';
      await request(app).put(api('/settings')).send({ enabled:true, identity, allowedProviders:[provider] }).expect(200);
      const id = randomUUID();
      await request(app).post(api('/batches')).send({ clientBatchId:id, body:'Test', urls:['https://shop.example.com/'], provider }).expect(202);
      const contact = (await store().claim())!;
      const remote = Object.assign(adapter(), { provider } as const);
      remote.prepare = async () => { throw new Error(error); };
      await sendNext(store(), contact, remote, async () => {});
      expect(remote.send).not.toHaveBeenCalled();
      const result = await request(app).get(api(`/batches/${id}`)).expect(200);
      expect(result.body.items).toMatchObject([{ delivery:'failed', error }]);
      expect(await store().next(contact)).toBeNull();
    },
  );
  it('binds provider batches and refuses a different adapter even for an already connected auto contact', async () => {
    const contact=await connected(); const id=randomUUID();
    const payload={clientBatchId:id,body:'سلام',urls:[contact.url],provider:'goftino'};
    await request(app).post(api('/batches')).send(payload).expect(202);
    await request(app).post(api('/batches')).send({...payload,provider:'crisp'}).expect(409);
    await request(app).put(api('/site-lists/goftino')).send({urls:[]}).expect(200);
    expect((await request(app).get(api('/batches'))).body.batches[0].status).toBe('running');
    const remote=Object.assign(adapter(),{provider:'crisp' as const});
    await sendNext(store(),contact,remote,async()=>{});
    expect(remote.prepare).not.toHaveBeenCalled(); expect(remote.send).not.toHaveBeenCalled();
    expect((await db.query('SELECT delivery,required_provider FROM widget_bridge_messages')).rows[0]).toMatchObject({delivery:'failed',required_provider:'goftino'});
    // Nothing left this process, so the batch is not paused for it.
    expect((await request(app).get(api('/batches'))).body.batches[0].status).not.toBe('paused');
  });
  it('accepts only allowed providers and sends once with the matching adapter', async () => {
    await request(app).put(api('/settings')).send({enabled:true,identity,allowedProviders:['goftino']}).expect(200);
    const payload={clientBatchId:randomUUID(),body:'سلام',urls:['https://example.com'],provider:'crisp'};
    await request(app).post(api('/batches')).send(payload).expect(409);
    await request(app).post(api('/batches')).send({...payload,provider:'goftino'}).expect(202);
    const contact=(await store().claim())!; expect(contact.provider).toBe('goftino');
    const remote=Object.assign(adapter(),{provider:'goftino' as const});
    await sendNext(store(),contact,remote,async()=>{}); await sendNext(store(),contact,remote,async()=>{});
    expect(remote.send).toHaveBeenCalledExactlyOnceWith('سلام');
  });
});

describe('imported directory lists', () => {
  async function seed() {
    await db.exec(`INSERT INTO widget_bridge_directory_sites(app_id,list_key,list_label,domain,url,widgets) VALUES
      ('webyar','goftino','Goftino','a-shop.ir','https://a-shop.ir/','{Goftino}'),
      ('webyar','goftino','Goftino','b-shop.ir','https://b-shop.ir/','{Goftino,Raychat}'),
      ('webyar','goftino','Goftino','goftino.com','https://goftino.com/','{Goftino}'),
      ('webyar','raychat','Raychat','b-shop.ir','https://b-shop.ir/','{Goftino,Raychat}'),
      ('webyar','tidio','Tidio','c-shop.ir','https://c-shop.ir/','{Tidio}'),
      ('respok','goftino','Goftino','other.com','https://other.com/','{Goftino}')`);
  }
  it('refuses a URL that is not the domain’s own HTTPS root', async () => {
    await expect(db.exec(`INSERT INTO widget_bridge_directory_sites(app_id,list_key,list_label,domain,url) VALUES ('webyar','goftino','Goftino','a.ir','http://a.ir/')`)).rejects.toThrow();
    await expect(db.exec(`INSERT INTO widget_bridge_directory_sites(app_id,list_key,list_label,domain,url) VALUES ('webyar','Goftino','Goftino','a.ir','https://a.ir/')`)).rejects.toThrow();
  });
  it('lists this app’s directories with each site’s send state in this workspace only', async () => {
    await seed();
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    const lists = (await request(app).get(api('/directory')).expect(200)).body.lists;
    expect(lists).toEqual([
      { key: 'goftino', label: 'Goftino', total: 3, messaged: 0, failed: 0, provider: 'goftino', body: null },
      { key: 'raychat', label: 'Raychat', total: 1, messaged: 0, failed: 0, provider: 'raychat', body: null },
      { key: 'tidio', label: 'Tidio', total: 1, messaged: 0, failed: 0, provider: null, body: null },
    ]);
    await request(app).post(api('/batches')).send({ clientBatchId: randomUUID(), body: 'سلام', urls: ['https://b-shop.ir/'], provider: 'goftino' }).expect(202);
    const after = (await request(app).get(api('/directory')).expect(200)).body.lists;
    expect(after.find((list: { key: string }) => list.key === 'goftino').messaged).toBe(1);
    expect(after.find((list: { key: string }) => list.key === 'raychat').messaged).toBe(1);
    const sent = (await request(app).get(api('/directory/goftino?status=messaged')).expect(200)).body;
    expect(sent.total).toBe(1);
    expect(sent.sites[0]).toMatchObject({ domain: 'b-shop.ir', last_delivery: 'queued', replied: false });
    const fresh = (await request(app).get(api('/directory/goftino?status=new')).expect(200)).body;
    expect(fresh.sites.map((site: { domain: string }) => site.domain)).toEqual(['a-shop.ir', 'goftino.com']);
    expect((await request(app).get(api('/directory/goftino?q=a-sh')).expect(200)).body.sites).toHaveLength(1);
    await request(app).get(api('/directory/goftino?q=%27%3B')).expect(400);
    // Another workspace of the same admin sees the lists, but none of them messaged.
    gate.workspace = randomUUID();
    expect((await request(app).get(api('/directory')).expect(200)).body.lists[0].messaged).toBe(0);
  });
  it('prepares only never-messaged sites of a list with an adapter, and never queues anything', async () => {
    await seed();
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    const draft = (await request(app).get(api('/directory/goftino/next?limit=5')).expect(200)).body.draft;
    expect(draft).toEqual({ urls: ['https://a-shop.ir/', 'https://b-shop.ir/'], provider: 'goftino' });
    expect((await db.query('SELECT * FROM widget_bridge_messages')).rows).toHaveLength(0);
    await request(app).get(api('/directory/tidio/next?limit=5')).expect(409);
    await request(app).get(api('/directory/goftino/next?limit=501')).expect(400);
  });
  it('sends a whole list in one automatic campaign and keeps failed sites in their own list to send again', async () => {
    await seed();
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    const send = (mode: string, clientBatchId = randomUUID()) => request(app).post(api('/directory/goftino/send')).send({ mode, clientBatchId });
    expect((await send('new').expect(409)).body.error).toBe('directory_message_required');
    await request(app).put(api('/directory/goftino/message')).send({ body: 'سلام از وب‌یار' }).expect(200);
    await request(app).post(api('/directory/tidio/send')).send({ mode: 'new', clientBatchId: randomUUID() }).expect(409);
    expect((await send('failed').expect(409)).body.error).toBe('directory_nothing_to_send');
    await send('all').expect(400);
    const id = randomUUID();
    const started = (await send('new', id).expect(202)).body;
    expect(started).toEqual({ batch: { id }, count: 2 });
    // The same click retried answers the same campaign.
    expect((await send('new', id).expect(202)).body.batch.id).toBe(id);
    const batch = (await db.query<{ round_size: number; total: number; body: string }>(
      'SELECT round_size,jsonb_array_length(sites) AS total,body FROM widget_bridge_batches')).rows;
    expect(batch).toHaveLength(1);
    expect(batch[0]).toMatchObject({ body: 'سلام از وب‌یار', total: 2 });
    expect(batch[0].round_size).toBeGreaterThanOrEqual(2);
    // Nothing new is left: the provider's own site is never sent to.
    expect((await send('new').expect(409)).body.error).toBe('directory_nothing_to_send');
    // a-shop failed and its contact was disabled; b-shop went through.
    await db.query(`UPDATE widget_bridge_messages m SET delivery=CASE WHEN c.url='https://a-shop.ir/' THEN 'failed' ELSE 'sent' END
      FROM widget_bridge_contacts c WHERE c.id=m.contact_id`);
    await db.query(`UPDATE widget_bridge_contacts SET enabled=false,last_error='widget_offline' WHERE url='https://a-shop.ir/'`);
    await db.query(`UPDATE widget_bridge_batches SET status='completed'`);
    const lists = (await request(app).get(api('/directory')).expect(200)).body.lists;
    expect(lists[0]).toMatchObject({ key: 'goftino', messaged: 2, failed: 1 });
    expect((await request(app).get(api('/directory/goftino?status=failed')).expect(200)).body.sites.map((site: { domain: string }) => site.domain)).toEqual(['a-shop.ir']);
    expect((await send('failed').expect(202)).body.count).toBe(1);
    const contact = (await db.query<{ enabled: boolean; last_error: string | null }>(`SELECT enabled,last_error FROM widget_bridge_contacts WHERE url='https://a-shop.ir/'`)).rows[0];
    expect(contact).toEqual({ enabled: true, last_error: null });
    expect((await db.query(`SELECT 1 FROM widget_bridge_messages WHERE delivery='queued'`)).rows).toHaveLength(1);
  });
  it('pages a campaign’s sites 200 at a time', async () => {
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    await db.exec(`INSERT INTO widget_bridge_directory_sites(app_id,list_key,list_label,domain,url,widgets)
      SELECT 'webyar','goftino','Goftino','s'||i||'.ir','https://s'||i||'.ir/','{Goftino}' FROM generate_series(1,450) i`);
    await request(app).put(api('/directory/goftino/message')).send({ body: 'سلام' }).expect(200);
    const id = (await request(app).post(api('/directory/goftino/send')).send({ mode: 'new', clientBatchId: randomUUID() }).expect(202)).body.batch.id;
    const first = (await request(app).get(api(`/batches/${id}`)).expect(200)).body;
    expect(first.items).toHaveLength(200);
    expect(first.hasMore).toBe(true);
    const last = (await request(app).get(api(`/batches/${id}?offset=400`)).expect(200)).body;
    expect(last.items).toHaveLength(50);
    expect(last.hasMore).toBe(false);
    await request(app).get(api(`/batches/${id}?offset=-1`)).expect(400);
  });
  it('is closed to ordinary users', async () => {
    gate.admin = false;
    await request(app).get(api('/directory')).expect(403);
  });
  it('keeps one default message per list per app and puts it in the prepared draft only', async () => {
    await seed();
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    await request(app).put(api('/directory/goftino/message')).send({ body: '  سلام از وب‌یار  ' }).expect(200);
    expect((await request(app).get(api('/directory')).expect(200)).body.lists[0].body).toBe('سلام از وب‌یار');
    expect((await request(app).get(api('/directory/goftino/next?limit=1')).expect(200)).body.draft)
      .toEqual({ urls: ['https://a-shop.ir/'], provider: 'goftino', body: 'سلام از وب‌یار' });
    expect((await db.query('SELECT * FROM widget_bridge_messages')).rows).toHaveLength(0);
    // Keep the legacy Goftino row in Respok, but test message isolation on a shared provider.
    await db.exec(`INSERT INTO widget_bridge_directory_sites(app_id,list_key,list_label,domain,url,widgets) VALUES
      ('webyar','crisp','Crisp','first.example.com','https://first.example.com/','{Crisp}'),
      ('respok','crisp','Crisp','second.example.com','https://second.example.com/','{Crisp}')`);
    await request(app).put(api('/directory/crisp/message')).send({ body: 'First default' }).expect(200);
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'respok');
    expect((await request(app).get(api('/directory')).expect(200)).body.lists).toEqual([
      { key: 'crisp', label: 'Crisp', total: 1, messaged: 0, failed: 0, provider: 'crisp', body: null },
    ]);
    await request(app).get(api('/directory/goftino')).expect(400, { error: 'invalid_directory' });
    await request(app).put(api('/directory/goftino/message')).send({ body: 'Blocked' }).expect(400, { error: 'invalid_directory' });
    await request(app).put(api('/directory/crisp/message')).send({ body: 'Second default' }).expect(200);
    expect((await request(app).get(api('/directory/crisp/next?limit=1')).expect(200)).body.draft)
      .toEqual({ urls: ['https://second.example.com/'], provider: 'crisp', body: 'Second default' });
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'webyar');
    expect((await request(app).get(api('/directory/crisp/next?limit=1')).expect(200)).body.draft)
      .toEqual({ urls: ['https://first.example.com/'], provider: 'crisp', body: 'First default' });
    expect((await db.query('SELECT * FROM widget_bridge_messages')).rows).toHaveLength(0);
    await request(app).put(api('/directory/goftino/message')).send({ body: 'x'.repeat(2001) }).expect(400);
    await request(app).put(api('/directory/goftino/message')).send({ body: '' }).expect(200);
    expect((await request(app).get(api('/directory/goftino/next?limit=1')).expect(200)).body.draft).not.toHaveProperty('body');
  });
});

describe('the inbox list', () => {
  it.each([...internationalBridgeProviders])('archives new Respok batches for %s, independent of the widget', async provider => {
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
    await request(app).put(api('/settings')).send({enabled:true,identity,allowedProviders:[provider]}).expect(200);
    const id = randomUUID();
    await request(app).post(api('/batches')).send({clientBatchId:id,provider,body:'Fixture',urls:['https://private.example.com/']}).expect(202);
    expect((await db.query('SELECT discard_session FROM widget_bridge_batches WHERE id=$1',[id])).rows)
      .toEqual([{discard_session:true}]);
  });
  it('leaves the default retention for other apps unchanged', async () => {
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','webyar');
    await request(app).put(api('/settings')).send({enabled:true,identity,allowedProviders:['crisp']}).expect(200);
    await request(app).post(api('/batches')).send({clientBatchId:randomUUID(),provider:'crisp',body:'Fixture',urls:['https://other.example.com/']}).expect(202);
    expect((await db.query('SELECT discard_session FROM widget_bridge_batches')).rows).toEqual([{discard_session:false}]);
  });
  it.each(['sent', 'uncertain', 'failed'] as const)(
    'discards a scoped Respok browser session after %s without discarding its audit or another conversation',
    async delivery => {
      vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'respok');
      await request(app).put(api('/settings')).send({ enabled: true, identity, allowedProviders: ['crisp'] }).expect(200);
      await db.exec(`INSERT INTO widget_bridge_directory_sites(app_id,list_key,list_label,domain,url)
        VALUES ('respok','crisp','Crisp','private.example.com','https://private.example.com/')`);
      // Seed synthetic visit results in PGlite only. No adapter or browser is involved.
      const visit = async (host: string, discard: boolean, result: typeof delivery) => {
        const id = randomUUID();
        const url = 'https://' + host + '.example.com/';
        await request(app).post(api('/batches')).send({ clientBatchId: id, urls: [url], provider: 'crisp', body: 'Fixture' }).expect(202);
        // Simulate a historical batch which predates the new retention default.
        if (!discard) await db.query('UPDATE widget_bridge_batches SET discard_session=false WHERE id=$1', [id]);
        const contact = (await store().claim())!;
        expect(contact.url).toBe(url);
        await db.query('UPDATE widget_bridge_contacts SET session_envelope=$1 WHERE id=$2', [{ ciphertext: host }, contact.id]);
        if (result !== 'failed') {
          const message = (await store().next(contact))!;
          await store().finish(contact, message, result, result === 'uncertain' ? 'send_not_confirmed' : null);
        }
        // On an early failure, the result is recorded by release itself.
        await store().release(contact, result === 'failed' ? 'widget_offline' : null);
        await store().reap();
        return id;
      };
      await visit('kept', false, 'sent');
      const privateBatch = await visit('private', true, delivery);
      const audit = await db.query(`SELECT c.url, c.session_envelope, m.delivery
        FROM widget_bridge_contacts c JOIN widget_bridge_messages m ON m.contact_id=c.id ORDER BY c.url`);
      expect(audit.rows).toEqual([
        { url: 'https://kept.example.com/', session_envelope: { ciphertext: 'kept' }, delivery: 'sent' },
        { url: 'https://private.example.com/', session_envelope: null, delivery },
      ]);
      const inbox = (await request(app).get(api('/inbox')).expect(200)).body;
      expect(inbox.counts).toEqual({ all: 1, replied: 0, unanswered: 1, clicked: 0, ai: 0 });
      expect(inbox.sites).toMatchObject([{ url: 'https://kept.example.com/', sent: 1 }]);
      expect((await request(app).get(api('/inbox?q=private')).expect(200)).body.sites).toEqual([]);
      expect((await request(app).get(api('/batches/' + privateBatch)).expect(200)).body.items)
        .toMatchObject([{ url: 'https://private.example.com/', delivery }]);
      expect((await request(app).get(api('/directory/crisp')).expect(200)).body.sites)
        .toMatchObject([{ domain: 'private.example.com', last_delivery: delivery }]);
      // A separate conversation on this domain must not inherit this batch's policy.
      const separate = randomUUID();
      await db.query(`INSERT INTO widget_bridge_messages (contact_id,direction,body,delivery,dedupe_key)
        SELECT id,'outbound','Independent fixture','sent',$1 FROM widget_bridge_contacts WHERE url='https://private.example.com/'`, [separate]);
      await db.query(`UPDATE widget_bridge_contacts SET lease_owner=$1, lease_until=now()+interval '30 seconds',
        session_envelope=$2 WHERE url='https://private.example.com/'`, [randomUUID(),{ciphertext:'independent'}]);
      await db.exec("UPDATE widget_bridge_contacts SET lease_owner=NULL,lease_until=NULL WHERE url='https://private.example.com/'");
      expect((await db.query("SELECT session_envelope FROM widget_bridge_contacts WHERE url='https://private.example.com/'")).rows)
        .toEqual([{session_envelope:{ciphertext:'independent'}}]);
      expect((await request(app).get(api('/inbox?q=private')).expect(200)).body.sites)
        .toMatchObject([{sent:1, uncertain:0, last_body:'Independent fixture'}]);
    },
  );
  it('lists only messaged sites, newest activity first, with exact send and reply times', async () => {
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    const urls = ['https://sent.ir/', 'https://replied.ir/', 'https://queued.ir/', 'https://failed.ir/', 'https://unknown.ir/'];
    await request(app).post(api('/batches')).send({ clientBatchId: randomUUID(), body: 'سلام', urls }).expect(202);
    const id = async (url: string) => (await db.query<{ id: string }>('SELECT id FROM widget_bridge_contacts WHERE url=$1', [url])).rows[0].id;
    await db.query(`UPDATE widget_bridge_messages SET delivery='sent',delivered_at='2026-12-17T17:40:00Z' WHERE contact_id=$1`, [await id(urls[0])]);
    await db.query(`UPDATE widget_bridge_messages SET delivery='sent',delivered_at='2026-12-17T17:41:00Z' WHERE contact_id=$1`, [await id(urls[1])]);
    await db.query(`INSERT INTO widget_bridge_messages(contact_id,direction,body,delivery,dedupe_key,created_at)
      VALUES ($1,'inbound','ممنون، بررسی می‌کنیم','received','r1','2026-12-17T17:50:00Z')`, [await id(urls[1])]);
    await db.query(`UPDATE widget_bridge_messages SET delivery='failed',error='widget_offline' WHERE contact_id=$1`, [await id(urls[3])]);
    await db.query(`UPDATE widget_bridge_messages SET delivery='uncertain',delivered_at='2026-12-17T17:30:00Z' WHERE contact_id=$1`, [await id(urls[4])]);
    const all = (await request(app).get(api('/inbox')).expect(200)).body;
    expect(all.counts).toEqual({ all: 3, replied: 1, unanswered: 2, clicked: 0, ai: 0 });
    expect(all.sites.map((site: { url: string }) => site.url)).toEqual(['https://replied.ir/', 'https://sent.ir/', 'https://unknown.ir/']);
    expect(all.sites[0]).toMatchObject({ replies: 1, sent: 1, last_direction: 'inbound', last_body: 'ممنون، بررسی می‌کنیم' });
    expect(new Date(all.sites[1].first_sent_at).toISOString()).toBe('2026-12-17T17:40:00.000Z');
    expect(all.sites[2]).toMatchObject({ sent: 0, uncertain: 1, replies: 0 });
    expect((await request(app).get(api('/inbox?filter=replied')).expect(200)).body.sites).toHaveLength(1);
    expect((await request(app).get(api('/inbox?filter=unanswered')).expect(200)).body.sites).toHaveLength(2);
    expect((await request(app).get(api('/inbox?q=SENT')).expect(200)).body.sites.map((site: { url: string }) => site.url)).toEqual(['https://sent.ir/']);
    await request(app).get(api('/inbox?filter=queued')).expect(400);
    await request(app).get(api('/inbox?offset=-1')).expect(400);
    // Another workspace of the same admin has no conversation.
    gate.workspace = randomUUID();
    expect((await request(app).get(api('/inbox')).expect(200)).body).toMatchObject({ sites: [], counts: { all: 0 } });
  });
  it('records when the worker posted a message, not when it was queued', async () => {
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    await request(app).post(api('/batches')).send({ clientBatchId: randomUUID(), body: 'سلام', urls: ['https://posted.ir/'] }).expect(202);
    await db.query("UPDATE widget_bridge_messages SET created_at=now()-interval '2 hours'");
    const contact = (await store().claim())!;
    const message = (await store().next(contact))!;
    expect(await store().dispatch(contact, message)).toBe(true);
    await store().finish(contact, message, 'sent');
    const row = (await db.query<{ delivered_at: string; at: string }>("SELECT delivered_at, created_at, now() AS at FROM widget_bridge_messages WHERE id=$1", [message.id])).rows[0];
    expect(Math.abs(new Date(row.delivered_at).getTime() - new Date(row.at).getTime())).toBeLessThan(60000);
    const listed = (await request(app).get(api('/inbox')).expect(200)).body.sites[0];
    expect(new Date(listed.first_sent_at).getTime()).toBe(new Date(row.delivered_at).getTime());
  });
});

describe('Respok read-only preview', () => {
  const url = 'https://sample.example.com/';
  const job = () => ({ provider:'tidio', url, clientPreviewId:randomUUID() });
  const send = () => request(app).post(api('/batches')).send({ body:'Mock', urls:[url], provider:'tidio', clientBatchId:randomUUID() });
  const live = async () => (await request(app).get(api('/live')).expect(200)).body;
  beforeEach(async () => {
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','respok');
    await request(app).put(api('/settings')).send({ enabled:true, identity, allowedProviders:['tidio'] }).expect(200);
    await db.exec(`INSERT INTO widget_bridge_directory_sites(app_id,list_key,list_label,domain,url) VALUES
      ('respok','tidio','Tidio','sample.example.com','https://sample.example.com/'),
      ('respok','crisp','Crisp','sample.example.com','https://sample.example.com/')`);
  });
  it('queues just a watched preview, reuses a retry and never enqueues a send', async () => {
    const input = job();
    const start = () => request(app).post(api('/previews')).send(input);
    const first = (await start().expect(202)).body;
    expect(first.preview).toEqual({ id:input.clientPreviewId,provider:'tidio',url,status:'queued',step:'opening',error:null });
    expect((await start().expect(202)).body).toEqual(first);
    expect((await db.query(`SELECT 1 FROM widget_bridge_live WHERE watch_until>now()`)).rows).toHaveLength(1);
    expect((await live()).frame).toMatchObject({ live:true,contactId:null,url,step:'opening',image:null });
    await request(app).post(api('/previews')).send({ ...input, provider:'crisp' }).expect(409);
    await request(app).post(api('/previews')).send(job()).expect(409);
    await send().expect(409);
    for (const table of ['contacts','batches','messages','links']) {
      expect((await db.query('SELECT 1 FROM widget_bridge_' + table)).rows).toHaveLength(0);
    }
  });
  it('streams only the current worker, fences late frames after Stop and preserves the last ready frame', async () => {
    const previews = new PreviewStore(gate.pool);
    const begin = async () => {
      const input = job();
      await request(app).post(api('/previews')).send(input).expect(202);
      const task = (await previews.claim())!;
      expect(task.id).toBe(input.clientPreviewId);
      expect(await previews.claim()).toBeUndefined();
      expect(await previews.alive(task)).toBe(true);
      return task;
    };
    const first = await begin();
    expect(await previews.publish({...first,worker_id:randomUUID()},'ready',null)).toBe(false);
    const bytes = Buffer.from('jpeg');
    const image = 'data:image/jpeg;base64,' + bytes.toString('base64');
    expect(await previews.publish(first,'checking',bytes)).toBe(true);
    expect((await live()).frame).toMatchObject({ image, live:true,step:'checking' });
    await request(app).delete(api('/previews/' + first.id)).expect(200);
    expect(await previews.alive(first)).toBe(false);
    expect(await previews.publish(first,'ready',bytes)).toBe(false);
    const second = await begin();
    await previews.abandon(first);
    expect(await previews.publish(second,'connecting',bytes)).toBe(true);
    expect(await previews.publish(second,'ready',null)).toBe(true);
    expect((await live()).frame).toMatchObject({ image, live:false,step:'ready' });
    expect((await db.query('SELECT 1 FROM widget_bridge_messages')).rows).toHaveLength(0);
    await db.exec("UPDATE widget_bridge_previews SET expires_at=now()-interval '1 second'");
    await previews.reap();
    expect((await live()).preview).toBeNull();
  });
  it('stops capturing when the viewer disappears and times out a stalled visit', async () => {
    const previews = new PreviewStore(gate.pool);
    await request(app).post(api('/previews')).send(job()).expect(202);
    const task = (await previews.claim())!;
    await db.exec("UPDATE widget_bridge_live SET watch_until=now()-interval '1 second'");
    expect(await previews.alive(task)).toBe(false);
    expect(await previews.publish(task,'checking',Buffer.from('jpeg'))).toBe(false);
    await db.exec("UPDATE widget_bridge_previews SET updated_at=now()-interval '30 seconds'");
    await previews.reap();
    expect((await live()).preview).toMatchObject({ status:'failed', error:'widget_load_timeout' });
  });
  it('shows the preview over an old frame, retains a final screenshot, then releases the view on a real batch', async () => {
    const input = job();
    await request(app).post(api('/previews')).send(input).expect(202);
    await db.query(`UPDATE widget_bridge_live SET contact_id=$1,frame=$2,captured_at=now(),step='failed'`, [randomUUID(),Buffer.from('old')]);
    await db.query(`UPDATE widget_bridge_previews SET status='running',step='checking',frame=$1,captured_at=now(),worker_id='worker'`, [Buffer.from('preview')]);
    const running = await live();
    expect(running.frame).toMatchObject({ live:true,contactId:null,step:'checking',image:'data:image/jpeg;base64,cHJldmlldw==' });
    expect(running.preview).not.toHaveProperty('worker_id');
    expect(running.preview).not.toHaveProperty('frame');
    await db.query(`UPDATE widget_bridge_previews SET status='ready', step='ready', expires_at=now()+interval '60 seconds'`);
    expect((await live()).frame).toMatchObject({ live:false,step:'ready',image:running.frame.image });
    expect((await request(app).post(api('/previews')).send(input).expect(202)).body.preview.status).toBe('ready');
    await send().expect(202);
    expect((await live()).preview).toBeNull();
    expect((await db.query('SELECT 1 FROM widget_bridge_previews')).rows).toHaveLength(0);
    await request(app).post(api('/previews')).send(job()).expect(409);
  });
  it('scopes stop to this preview and owner and drops the image immediately', async () => {
    const input = job();
    await request(app).post(api('/previews')).send(input).expect(202);
    await db.query(`UPDATE widget_bridge_previews SET status='running',frame=$1,captured_at=now()`, [Buffer.from('live')]);
    const stop = () => request(app).delete(api('/previews/' + input.clientPreviewId));
    gate.workspace=randomUUID();
    expect((await live()).preview).toBeNull();
    await stop().expect(200,{ stopped:false });
    gate.workspace=workspace;
    await stop().expect(200,{ stopped:true });
    expect(await live()).toMatchObject({ preview:{ status:'stopped' }, frame:{ image:null,live:false,step:'stopped' } });
    const next = job();
    await request(app).post(api('/previews')).send(next).expect(202);
    await stop().expect(200,{ stopped:false });
    expect((await live()).preview.id).toBe(next.clientPreviewId);
    await db.exec(`UPDATE widget_bridge_previews SET expires_at=now()-interval '1 second'`);
    expect((await live()).preview).toBeNull();
    await request(app).post(api('/previews')).send(job()).expect(202);
  });
  it('requires an authorized exact directory match, safe origin, server route and strict body', async () => {
    const start = (extra: object = {}) => request(app).post(api('/previews')).send({ ...job(), ...extra });
    for (const extra of [{ body:'hidden' }, { identity }, { provider:'goftino' }, { url:'http://sample.example.com/' },
      { url:'https://127.0.0.1/' }, { url:'https://app.tidio.com/' }, { url:'https://unlisted.example.com/' }, { url:url+'?secret' }]) {
      await start(extra).expect(400);
    }
    await start({ provider:'crisp' }).expect(409);
    await request(app).put(api('/route')).send({ route:'mac' }).expect(200);
    await start().expect(409);
    gate.admin=false;
    await start().expect(403);
    gate.admin=true;
    vi.stubEnv('WIDGET_BRIDGE_APP_ID','webyar');
    await start().expect(403);
    expect((await db.query('SELECT * FROM widget_bridge_previews')).rows).toHaveLength(0);
  });
});

describe('live view of the worker browser', () => {
  const page = (shots: string[] = []) => ({
    isClosed: () => false,
    screenshot: vi.fn(async () => { shots.push('shot'); return Buffer.from('jpeg-bytes'); }),
  });
  it('captures nothing while nobody watches, and only the latest frame while watched', async () => {
    const contact = await connected();
    const shots: string[] = [];
    const live = new LiveView(store(), contact, page(shots) as never, 60000);
    await live.capture(true);
    expect(shots).toHaveLength(0);
    const first = (await request(app).get(api('/live')).expect(200)).body.frame;
    expect(first).toMatchObject({ live: false, image: null, step: null });
    live.mark('sending');
    await live.capture(true);
    const frame = (await request(app).get(api('/live')).expect(200)).body.frame;
    expect(frame).toMatchObject({ live: true, contactId: contact.id, url: contact.url, step: 'sending',
      image: `data:image/jpeg;base64,${Buffer.from('jpeg-bytes').toString('base64')}` });
    expect((await db.query('SELECT count(*)::int AS n FROM widget_bridge_live')).rows[0]).toEqual({ n: 1 });
    await live.stop();
    expect((await request(app).get(api('/live')).expect(200)).body.frame).toMatchObject({ live: false, image: null });
  });
  it('flushes the terminal step when the browser closes during a screenshot', async () => {
    const contact = await connected();
    await request(app).get(api('/live')).expect(200);
    const live = new LiveView(store(), contact, page() as never, 60000);
    live.mark('sending');
    live.mark('sent');
    await live.stop(false);
    expect((await request(app).get(api('/live')).expect(200)).body.frame).toMatchObject({
      step:'sent', image:'data:image/jpeg;base64,' + Buffer.from('jpeg-bytes').toString('base64')
    });
  });
  it('takes one picture of the last step, not a second one while the next site waits', async () => {
    const contact = await connected();
    await request(app).get(api('/live')).expect(200);
    const shots: string[] = [];
    const live = new LiveView(store(), contact, page(shots) as never, 60000);
    live.mark('sent');
    await live.stop(false);
    expect(shots).toHaveLength(1);
    expect((await request(app).get(api('/live')).expect(200)).body.frame).toMatchObject({ step: 'sent' });
  });
  it('keeps a failed session’s last frame for the watcher and never another inbox’s', async () => {
    const contact = await connected();
    await request(app).get(api('/live')).expect(200);
    const live = new LiveView(store(), contact, page() as never, 60000);
    live.mark('failed'); await live.capture(true); await live.stop(false);
    expect((await request(app).get(api('/live')).expect(200)).body.frame).toMatchObject({ step: 'failed' });
    gate.workspace = randomUUID();
    expect((await request(app).get(api('/live')).expect(200)).body.frame).toMatchObject({ contactId: null, image: null });
  });
  it('writes no frame for a worker that lost its lease', async () => {
    const contact = await connected();
    await request(app).get(api('/live')).expect(200);
    await db.query('UPDATE widget_bridge_contacts SET lease_owner=NULL');
    const live = new LiveView(store(), contact, page() as never, 60000);
    live.mark('sending'); await live.capture(true);
    expect((await request(app).get(api('/live')).expect(200)).body.frame.image).toBeNull();
  });
});

describe('tracked campaign links', () => {
  const browser = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
  const body = 'سلام، وب‌یار را ببینید: https://webyar.ai.';
  it('keeps issued Respok links working without recording new hits after a single batch opts out', async () => {
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'respok');
    await db.query("INSERT INTO widget_bridge_settings(app_id,owner_id,workspace_id) VALUES ('respok',$1,$2)", [owner,workspace]);
    const issue = async (token: string) => {
      const id = randomUUID();
      await db.query(`INSERT INTO widget_bridge_batches(id,app_id,owner_id,workspace_id,body,sites,request_hash,status)
        VALUES ($1,'respok',$2,$3,'Fixture','["https://example.test/"]',$4,'completed')`, [id,owner,workspace,token]);
      await db.query(`INSERT INTO widget_bridge_links(token,app_id,owner_id,workspace_id,batch_id,batch_position,target,
        clicks,bot_hits,first_click_at,last_click_at)
        VALUES ($1,'respok',$2,$3,$4,1,'https://example.test/original',3,2,'2020-01-01T00:00:00Z','2020-01-02T00:00:00Z')`,
        [token,owner,workspace,id]);
      return id;
    };
    const privateId = await issue('AAAAAAAAAAAA');
    await issue('BBBBBBBBBBBB');
    const stats = async (token: string) => (await db.query(
      'SELECT clicks,bot_hits,first_click_at,last_click_at FROM widget_bridge_links WHERE token=$1', [token])).rows[0];
    const historical = await stats('AAAAAAAAAAAA');
    await db.query('UPDATE widget_bridge_batches SET record_link_clicks=false WHERE id=$1', [privateId]);
    for (const token of ['AAAAAAAAAAAA','BBBBBBBBBBBB']) {
      await request(app).get('/r/' + token).set('User-Agent',browser).expect(302).expect('Location','https://example.test/original');
      await request(app).head('/r/' + token).set('User-Agent',browser).expect(302).expect('Location','https://example.test/original');
    }
    expect(await stats('AAAAAAAAAAAA')).toEqual(historical);
    expect(await stats('BBBBBBBBBBBB')).toMatchObject({ clicks:4, bot_hits:3 });
  });
  it('gives each site its own link, counts a person’s click and shows it in the campaign, inbox and lists', async () => {
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    const id = randomUUID();
    await request(app).post(api('/batches')).set('Origin', 'https://app.example.com')
      .send({ clientBatchId: id, body, urls: ['https://one.ir/', 'https://two.ir/'] }).expect(202);
    const messages = (await db.query<{ body: string }>('SELECT body FROM widget_bridge_messages ORDER BY body')).rows.map(row => row.body);
    const tokens = messages.map(text => text.match(/^سلام، وب‌یار را ببینید: https:\/\/app\.example\.com\/r\/([A-Za-z0-9]{12})\.$/)?.[1]);
    expect(tokens.every(Boolean)).toBe(true);
    expect(new Set(tokens).size).toBe(2);
    const links = (await db.query<{ token: string; target: string; batch_position: number }>('SELECT token, target, batch_position FROM widget_bridge_links ORDER BY batch_position')).rows;
    expect(links.map(link => [link.batch_position, link.target])).toEqual([[1, 'https://webyar.ai'], [2, 'https://webyar.ai']]);
    const first = links[0].token;
    // A preview and a HEAD are not clicks, but still redirect.
    await request(app).get(`/r/${first}`).set('User-Agent', 'TelegramBot (like TwitterBot)').expect(302);
    await request(app).head(`/r/${first}`).set('User-Agent', browser).expect(302);
    let batch = (await request(app).get(api(`/batches/${id}`)).expect(200)).body;
    expect(batch.items.map((item: { clicks: number }) => item.clicks)).toEqual([0, 0]);
    const click = await request(app).get(`/r/${first}`).set('User-Agent', browser).expect(302);
    expect(click.headers.location).toBe('https://webyar.ai');
    expect(click.headers['cache-control']).toBe('no-store');
    await request(app).get(`/r/${first}`).set('User-Agent', browser).expect(302);
    expect((await db.query<{ clicks: number; bot_hits: number }>('SELECT clicks, bot_hits FROM widget_bridge_links WHERE token=$1', [first])).rows[0]).toEqual({ clicks: 2, bot_hits: 2 });
    batch = (await request(app).get(api(`/batches/${id}`)).expect(200)).body;
    expect(batch.items.map((item: { clicks: number }) => item.clicks)).toEqual([2, 0]);
    expect((await request(app).get(api('/batches')).expect(200)).body.batches[0].clicked).toBe(1);
    await db.query("UPDATE widget_bridge_messages SET delivery='sent',delivered_at=now()");
    const inbox = (await request(app).get(api('/inbox')).expect(200)).body;
    expect(inbox.counts.clicked).toBe(1);
    const one = inbox.sites.find((site: { url: string }) => site.url === 'https://one.ir/');
    expect(one.clicks).toBe(2);
    expect(one.first_click_at).toBeTruthy();
    expect((await request(app).get(api('/inbox?filter=clicked')).expect(200)).body.sites.map((site: { url: string }) => site.url)).toEqual(['https://one.ir/']);
  });
  it('sends the message as written without a trusted panel origin, and refuses unknown tokens', async () => {
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    await request(app).post(api('/batches')).set('Origin', 'https://evil.example.net')
      .send({ clientBatchId: randomUUID(), body, urls: ['https://three.ir/'] }).expect(202);
    expect((await db.query<{ body: string }>('SELECT body FROM widget_bridge_messages')).rows[0].body).toBe(body);
    expect((await db.query('SELECT 1 FROM widget_bridge_links')).rows).toHaveLength(0);
    await request(app).get('/r/AAAAAAAAAAAA').set('User-Agent', browser).expect(404);
    await request(app).get('/r/short').set('User-Agent', browser).expect(404);
    // Another app's link is not followed.
    await db.query(`INSERT INTO widget_bridge_links(token,app_id,owner_id,workspace_id,batch_id,batch_position,target)
      SELECT 'BBBBBBBBBBBB','respok',owner_id,workspace_id,id,1,'https://respok.app' FROM widget_bridge_batches LIMIT 1`);
    await request(app).get('/r/BBBBBBBBBBBB').set('User-Agent', browser).expect(404);
  });
  it('sends RESPOK’s message with the site’s own address, as written, however its campaign starts', async () => {
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'respok');
    const text = 'Start with free live chat → https://respok.app';
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    await request(app).post(api('/batches')).set('Origin', 'https://app.example.com')
      .send({ clientBatchId: randomUUID(), body: text, urls: ['https://one.example/'] }).expect(202);
    await db.query("UPDATE widget_bridge_batches SET status='completed'");
    await db.query(`INSERT INTO widget_bridge_directory_sites(app_id,list_key,list_label,domain,url)
      VALUES('respok','crisp','Crisp','two.example','https://two.example/')`);
    await request(app).put(api('/directory/crisp/message')).send({ body: text }).expect(200);
    await request(app).post(api('/directory/crisp/send')).set('Origin', 'https://app.example.com')
      .send({ mode: 'new', clientBatchId: randomUUID() }).expect(202);
    expect((await db.query<{ body: string }>('SELECT body FROM widget_bridge_messages')).rows.map(row => row.body)).toEqual([text, text]);
    expect((await db.query('SELECT 1 FROM widget_bridge_links')).rows).toHaveLength(0);
  });
});

describe('replies on demand', () => {
  it('visits a site only for work, and once for a reply check the inbox asked for', async () => {
    const contact = await connected();
    await queue(contact).expect(202);
    const message = (await store().next(contact))!;
    await store().dispatch(contact, message); await store().finish(contact, message, 'sent');
    await store().release(contact, null);
    // Sent and nothing else to do: the worker does not come back to listen.
    expect(await store().claim()).toBeNull();
    const asked = (await request(app).post(api(`/contacts/${contact.id}/check`)).expect(200)).body.check;
    expect(asked.checking).toBe(true);
    // Even inside an error backoff, a check is visited.
    await db.query("UPDATE widget_bridge_contacts SET next_poll_at=now()+interval '5 minutes'");
    const visit = (await store().claim())!; expect(visit.id).toBe(contact.id);
    await store().receive(visit, [{ key: 'goftino:h:1:abc', body: 'سلام، ممنون' }]);
    await store().release(visit, null);
    const done = (await request(app).get(api(`/contacts/${contact.id}/check`)).expect(200)).body.check;
    expect(done.checking).toBe(false); expect(done.checked_at).toBeTruthy();
    expect(await store().claim()).toBeNull();
    // Within 30 s of a finished check, opening the conversation again asks nothing.
    expect((await request(app).post(api(`/contacts/${contact.id}/check`)).expect(200)).body.check.checking).toBe(false);
    const thread = (await request(app).get(api(`/contacts/${contact.id}/messages`)).expect(200)).body.messages;
    expect(thread.map((m: { direction: string }) => m.direction)).toEqual(['outbound', 'inbound']);
    await request(app).post(api(`/contacts/${randomUUID()}/check`)).expect(404);
  });
  const checking = async (id: string) => (await request(app).get(api(`/contacts/${id}/check`)).expect(200)).body.check.checking;
  it('a check asked for during another visit waits for a visit of its own', async () => {
    const contact = await connected();
    await store().release(contact, null);
    await queue(contact).expect(202);
    const sending = (await store().claim())!;
    await request(app).post(api(`/contacts/${contact.id}/check`)).expect(200);
    await sendNext(store(), sending, adapter(), async () => {});
    await store().release(sending, null);
    expect(await checking(contact.id)).toBe(true);
    const reading = (await store().claim())!; expect(reading.id).toBe(contact.id);
    await store().release(reading, null);
    expect(await checking(contact.id)).toBe(false);
    expect(await store().claim()).toBeNull();
  });
  it('a check cut short before the replies were read stays asked for, one that failed does not', async () => {
    const contact = await connected();
    await store().release(contact, null);
    await request(app).post(api(`/contacts/${contact.id}/check`)).expect(200);
    await store().release((await store().claim())!, null, false);
    expect(await checking(contact.id)).toBe(true);
    await store().release((await store().claim())!, 'widget_offline');
    expect(await checking(contact.id)).toBe(false);
    expect(await store().claim()).toBeNull();
  });
  it('a check ended by a settings change stays asked for', async () => {
    const contact = await connected();
    await store().release(contact, null);
    await request(app).post(api(`/contacts/${contact.id}/check`)).expect(200);
    const visit = (await store().claim())!;
    await request(app).put(api('/settings')).send({ enabled: true, identity }).expect(200);
    await store().release(visit, 'connection_stopped');
    expect(await checking(contact.id)).toBe(true);
    await store().release((await store().claim())!, null);
    expect(await checking(contact.id)).toBe(false);
  });
  it('a site turned off is not shown as being checked; its check is made once it is on again', async () => {
    const contact = await connected();
    await request(app).post(api(`/contacts/${contact.id}/check`)).expect(200);
    await store().release(contact, 'unsupported_widget');
    expect(await checking(contact.id)).toBe(false);
    expect(await store().claim()).toBeNull();
    await request(app).patch(api(`/contacts/${contact.id}`)).send({ enabled: true }).expect(200);
    expect(await checking(contact.id)).toBe(true);
    await store().release((await store().claim())!, null);
    expect(await checking(contact.id)).toBe(false);
  });
  it('a failed check leaves the site its place in the campaign', async () => {
    await request(app).put(api('/settings')).send({ enabled: true, identity, intervalSeconds: 0 }).expect(200);
    const id = randomUUID();
    await request(app).post(api('/batches')).send({ clientBatchId: id, body: 'Follow-up', auto: true, urls: [1, 2, 3, 4].map(n => `https://f${n}.example.com`) }).expect(202);
    const items = async () => (await request(app).get(api(`/batches/${id}`)).expect(200)).body.items as Array<{ contact_id: string; delivery: string; error: string | null }>;
    const [, , third, fourth] = await items();
    await request(app).post(api(`/contacts/${fourth.contact_id}/check`)).expect(200);
    const visit = (await store().claim())!; expect(visit.id).toBe(fourth.contact_id);
    expect(await store().next(visit)).toBeNull();
    await store().release(visit, 'widget_offline');
    expect((await items()).map(item => item.delivery)).toEqual(['queued', 'queued', 'queued', 'queued']);
    // A site that cannot be written to at all is turned off, and says why.
    await request(app).post(api(`/contacts/${third.contact_id}/check`)).expect(200);
    await store().release((await store().claim())!, 'unsupported_widget'); await store().reap();
    expect((await items())[2]).toMatchObject({ delivery: 'failed', error: 'unsupported_widget' });
    // Its early result is not the campaign's last one.
    const first = (await store().claim())!; await sendNext(store(), first, adapter(), async () => {}); await store().release(first, null);
    expect((await request(app).get(api('/live')).expect(200)).body.campaign).toMatchObject({ state: 'next', next_position: 2, last_url: 'https://f1.example.com/' });
    await db.query('UPDATE widget_bridge_contacts SET next_poll_at=now() WHERE lease_owner IS NULL');
    for (const name of ['f2.example.com', 'f4.example.com']) {
      const contact = (await store().claim())!; expect(contact.name).toBe(name);
      await sendNext(store(), contact, adapter(), async () => {}); await store().release(contact, null);
    }
    expect((await items()).map(item => item.delivery)).toEqual(['sent', 'sent', 'failed', 'sent']);
  });
  it('tells the live view why a campaign is waiting', async () => {
    await request(app).put(api('/settings')).send({ enabled: true, identity, roundSize: 1, intervalSeconds: 0 }).expect(200);
    const id = randomUUID();
    await request(app).post(api('/batches')).send({ clientBatchId: id, body: 'Hi', urls: ['https://l1.example.com', 'https://l2.example.com'] }).expect(202);
    let campaign = (await request(app).get(api('/live')).expect(200)).body.campaign;
    expect(campaign).toMatchObject({ id, status: 'running', state: 'next', total: 2, done: 0, next_position: 1, next_url: 'https://l1.example.com/' });
    const first = (await store().claim())!; await sendNext(store(), first, adapter(), async () => {}); await store().release(first, null); await store().reap();
    campaign = (await request(app).get(api('/live')).expect(200)).body.campaign;
    expect(campaign).toMatchObject({ status: 'paused', state: 'round', done: 1, sent: 1, next_position: 2, last_url: 'https://l1.example.com/' });
    await request(app).post(api(`/batches/${id}/continue`)).send({ reviewVersion: campaign.review_version }).expect(200);
    const second = (await store().claim())!; const remote = adapter(); remote.send = async () => false;
    await sendNext(store(), second, remote, async () => {});
    expect((await request(app).get(api('/live')).expect(200)).body.campaign).toMatchObject({ status: 'paused', state: 'uncertain', last_url: 'https://l2.example.com/' });
  });
});

describe('what a person does in the panel during a campaign without waits', () => {
  const site = (n: number) => `https://c${n}.example.com`;
  const campaign = async (sites: number) => {
    await request(app).put(api('/settings')).send({ enabled: true, identity, intervalSeconds: 0 }).expect(200);
    const id = randomUUID();
    await request(app).post(api('/batches')).send({ clientBatchId: id, body: 'Campaign', auto: true, urls: Array.from({ length: sites }, (_, n) => site(n + 1)) }).expect(202);
    return id;
  };
  const add = async (url: string): Promise<LeasedContact> => (await request(app).post(api('/contacts')).send({ url, enabled: true }).expect(201)).body.contact;
  /** One visit as the worker makes it: `fails` ends it before anything is sent. */
  const visit = async (fails: (name: string) => string | null = () => null) => {
    const contact = await store().claim();
    if (!contact) return null;
    await store().recover(contact);
    const error = fails(contact.name);
    if (!error) await sendNext(store(), contact, adapter(), async () => {});
    await store().release(contact, error);
    return contact.name;
  };
  /** Time passes for the sites waiting for their next visit. */
  const later = (interval: string) => db.query(`UPDATE widget_bridge_contacts SET next_poll_at=next_poll_at-$1::interval WHERE lease_owner IS NULL`, [interval]);
  const delivery = async (body: string) => (await db.query<{ delivery: string }>('SELECT delivery FROM widget_bridge_messages WHERE body=$1', [body])).rows[0].delivery;

  it('sends a message written in the inbox before the next campaign site', async () => {
    await campaign(4);
    expect(await visit()).toBe('c1.example.com');
    const contact = await add('https://answered.example.com');
    await queue(contact, 'Written').expect(202);
    expect(await visit()).toBe('answered.example.com');
    expect(await delivery('Written')).toBe('sent');
    expect(await visit()).toBe('c2.example.com');
  });
  it('connects a site added by hand before the next campaign site, once', async () => {
    await campaign(3);
    await add('https://added.example.com');
    expect(await visit(() => 'widget_offline')).toBe('added.example.com');
    await later('1 hour');
    expect(await visit()).toBe('c1.example.com');
  });
  it('keeps trying a site that does not take its written message without holding the campaign', async () => {
    await campaign(9);
    const contact = await add('https://down.example.com');
    await queue(contact, 'Written').expect(202);
    const down = (name: string) => name === 'down.example.com' ? 'widget_offline' : null;
    expect(await visit(down)).toBe('down.example.com');
    // Due again, but the campaign goes first for a while.
    await later('5 minutes');
    expect(await visit(down)).toBe('c1.example.com');
    expect(await visit(down)).toBe('c2.example.com');
    // Then the site has its turn again, however long the campaign is.
    await later('10 minutes');
    expect(await visit(down)).toBe('down.example.com');
    expect(await visit(down)).toBe('c3.example.com');
    expect(await delivery('Written')).toBe('queued');
    // A new message is a new try at once.
    await queue(contact, 'Written again').expect(202);
    expect(await visit()).toBe('down.example.com');
    expect(await delivery('Written')).toBe('sent');
  });
});
