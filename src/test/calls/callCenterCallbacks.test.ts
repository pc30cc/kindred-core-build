/**
 * The callback actions of the call center (assign to me, complete, cancel),
 * through the real routes: each moves a callback only from a state it may be
 * in, says so when a colleague got there first, and never answers "done" for
 * a save that did not happen. The database is ../callWidget/fakeDb.ts;
 * `h.failing` makes one table's reads or writes fail as the real client does
 * (an answer with `error`, not a throw).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';
import { startTestServer, type TestServer } from '../callWidget/callWidgetHttp';

const h = vi.hoisted(() => ({
  failing: null as 'read' | 'write' | null,
  /** What the open desks were told. */
  told: [] as Array<[workspaceId: string, event: string, payload: Record<string, unknown>]>,
}));
const FAILED = { data: null, error: { message: 'connection lost' } };
const client = {
  from: (table: string) => {
    const q = fakeClient.from(table);
    if (table !== 'callback_requests') return q;
    const { then, maybeSingle, update } = q;
    let op: 'read' | 'write' = 'read';
    return Object.assign(q, {
      update: (row: Record<string, unknown>) => { op = 'write'; return update(row); },
      maybeSingle: async () => (h.failing === op ? FAILED : maybeSingle()),
      then: (ok: (r: unknown) => unknown, fail?: (e: unknown) => unknown) =>
        (h.failing === op ? Promise.resolve(FAILED) : Promise.resolve(then((r) => r))).then(ok, fail),
    });
  },
  rpc: async (fn: string) => (fn === 'get_workspace_role' ? { data: 'agent', error: null } : fakeClient.rpc(fn)),
};
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({
  publishQueueEvent: async (_config: unknown, workspaceId: string, event: string, payload: Record<string, unknown>) => {
    h.told.push([workspaceId, event, payload]);
  },
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async (req: { authUser?: { id: string } }) => ({ userId: req.authUser?.id, isAdmin: false, role: 'member' }),
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => false }));

const WS = '22222222-2222-4222-8222-222222222222';
const OTHER_WS = '33333333-3333-4333-8333-333333333333';
const ANN = '00000000-0000-4000-8000-00000000000a';
const BOB = '00000000-0000-4000-8000-00000000000b';
const ID = 'c0ffee00-0000-4000-8000-000000000001';

const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const servers = new Map<string, TestServer>();
function as(user: string): TestServer {
  if (!servers.has(user)) servers.set(user, startTestServer('/api/call-center', callCenterRouter, {}, { authUserId: user }));
  return servers.get(user)!;
}
afterAll(() => { for (const s of servers.values()) s.close(); });

const row = () => db.callback_requests[0];
const act = (user: string, action: 'assign' | 'complete' | 'cancel', body: Record<string, unknown> = {}, id = ID) =>
  as(user).post(`/api/call-center/callbacks/${id}/${action}?workspaceId=${WS}`, body);

beforeEach(() => {
  h.failing = null;
  h.told.length = 0;
  db.callback_requests = [{
    id: ID, workspace_id: WS, status: 'requested', handled_by: null, notes: 'Call after 5', metadata: { name: 'Sara' },
    completed_at: null, cancelled_at: null,
  }];
});

describe('callback actions', () => {
  it('assign, then complete with a note: saved, the visitor\'s own note kept', async () => {
    expect((await act(ANN, 'assign')).body).toEqual({ ok: true });
    expect(row()).toMatchObject({ status: 'in_progress', handled_by: ANN });
    expect((await act(ANN, 'complete', { note: ' Sold the plan ' })).body).toEqual({ ok: true });
    expect(row()).toMatchObject({
      status: 'completed', handled_by: ANN, metadata: { name: 'Sara', resolution_note: 'Sold the plan', resolved_by: ANN },
    });
    expect(row().notes).toMatch(/^Call after 5\n\[.+\] \(resolution\) Sold the plan$/);
  });

  it('every change is told to the colleagues\' desks, and only a change that was saved', async () => {
    const changed = [WS, 'callback_changed', { callback_id: ID }];
    await act(ANN, 'assign');
    expect(h.told).toEqual([changed]);
    // Nothing changed: a colleague's late click, and the same one again.
    await act(BOB, 'assign');
    await act(ANN, 'assign');
    expect(h.told).toEqual([changed]);
    await act(ANN, 'complete', { note: 'done' });
    expect(h.told).toEqual([changed, changed]);
    Object.assign(row(), { status: 'requested', handled_by: null });
    h.failing = 'write';
    await act(ANN, 'cancel');
    expect(h.told).toEqual([changed, changed]);
    h.failing = null;
    await act(ANN, 'cancel');
    expect(h.told).toEqual([changed, changed, changed]);
  });

  it('two operators assign it to themselves: the second is told, and it stays the first one\'s', async () => {
    expect((await act(ANN, 'assign')).status).toBe(200);
    const second = await act(BOB, 'assign');
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: 'callback_already_handled', status: 'in_progress' });
    expect(row().handled_by).toBe(ANN);
  });

  it('cancelled by a colleague: completing or assigning it from an old list changes nothing', async () => {
    expect((await act(BOB, 'cancel')).status).toBe(200);
    const cancelled = { ...row() };
    for (const action of ['complete', 'assign'] as const) {
      const r = await act(ANN, action, { note: 'x' });
      expect(r.status, action).toBe(409);
      expect(r.body, action).toEqual({ error: 'callback_already_handled', status: 'cancelled' });
    }
    expect(row()).toEqual(cancelled);
  });

  it('completed: cancelling it changes nothing', async () => {
    expect((await act(ANN, 'complete', { note: 'done' })).status).toBe(200);
    expect((await act(BOB, 'cancel')).status).toBe(409);
    expect(row()).toMatchObject({ status: 'completed', handled_by: ANN, cancelled_at: null });
  });

  it('the same action again by the same operator is still done, and written once', async () => {
    await act(ANN, 'assign');
    expect((await act(ANN, 'assign')).status).toBe(200);
    await act(ANN, 'complete', { note: 'done' });
    const completed = { ...row() };
    expect((await act(ANN, 'complete', { note: 'done' })).status).toBe(200);
    expect(row()).toEqual(completed);
    // Another note is not saved over it, and is not said to be.
    expect((await act(ANN, 'complete', { note: 'something else' })).status).toBe(409);
    expect(row()).toEqual(completed);
  });

  it.each(['assign', 'complete', 'cancel'] as const)('%s of a callback this workspace does not have: 404', async (action) => {
    expect((await act(ANN, action, {}, 'c0ffee00-0000-4000-8000-0000000000ff')).status).toBe(404);
    row().workspace_id = OTHER_WS;
    expect((await act(ANN, action, { note: 'x' })).status).toBe(404);
    expect(row().status).toBe('requested');
  });

  it.each([
    ['assign', 'write', {}], ['complete', 'write', {}], ['complete', 'read', { note: 'x' }], ['cancel', 'write', {}],
  ] as const)('%s while the %s fails: an error, not "done"', async (action, failing, body) => {
    h.failing = failing;
    const r = await act(ANN, action, body);
    expect(r.status).toBe(500);
    expect(r.body.error).toBe('callback_update_failed');
    expect(row().status).toBe('requested');
  });
});

describe('the callback list', () => {
  it('a failed read is an error, not an empty list', async () => {
    expect((await as(ANN).get<{ callbacks: unknown[] }>(`/api/call-center/callbacks?workspaceId=${WS}`)).body.callbacks).toHaveLength(1);
    h.failing = 'read';
    const r = await as(ANN).get(`/api/call-center/callbacks?workspaceId=${WS}`);
    expect(r.status).toBe(500);
    expect(r.body.error).toBe('list_failed');
  });
});
