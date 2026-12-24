/**
 * DELETE /api/account is all or nothing: the route asks the database for one
 * transaction (delete_own_account, migration 316; its rows are proven in
 * src/test/integration/deleteOwnAccount316.pg.test.ts) and touches no session
 * and no push device of its own. So a deletion that fails leaves the person
 * signed in, with their notifications, and a readable answer without any
 * database text.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import cookieParser from 'cookie-parser';

const USER = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
  admins: { data: [] as unknown[] | null, error: null as unknown },
  owned: [] as Array<{ id: string; name: string }>,
  deletion: (() => ({ data: { ok: true }, error: null })) as () => { data: unknown; error: unknown },
  rpc: [] as Array<{ fn: string; args: unknown }>,
  writes: [] as string[],
  endedCalls: 0,
  invalidated: [] as string[],
  disconnected: [] as string[],
  avatarUrl: null as string | null,
  removedFiles: [] as unknown[],
  released: [] as unknown[],
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {
        maybeSingle: async () => ({
          data: table === 'user_credentials' ? { password_hash: 'hash' }
            : table === 'profiles' ? { avatar_url: h.avatarUrl }
            // The membership goes with the account.
            : table === 'workspace_members' && !h.rpc.length ? { workspace_id: 'w9' } : null,
          error: null,
        }),
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve(table === 'user_roles' ? h.admins : { data: table === 'workspaces' ? h.owned : null, error: null }).then(resolve),
      };
      for (const m of ['select', 'eq', 'neq', 'is', 'order', 'limit']) q[m] = () => q;
      for (const m of ['insert', 'update', 'upsert', 'delete']) q[m] = () => { h.writes.push(`${m} ${table}`); return q; };
      return q;
    },
    rpc: async (fn: string, args: unknown) => {
      h.rpc.push({ fn, args });
      return h.deletion();
    },
  }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async () => ({ sessionId: 's1', userId: USER, email: 'a@test.local', clientType: 'mobile' }),
  renewMobileSessionIfDue: async () => {},
}));
vi.mock('../../../server/services/auth/identity.js', () => ({
  findIdentityById: async () => ({ id: USER, email: 'a@test.local', fullName: null, phone: null, createdAt: null, emailVerifiedAt: null, status: 'active' }),
}));
vi.mock('../../../server/services/auth/password.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/password.js')>()),
  verifyPassword: async (_hash: string, password: string) => password === 'right',
}));
vi.mock('../../../server/services/calls/teamCallLifecycle.js', () => ({
  endTeamCallsOfMember: async () => { h.endedCalls += 1; return 0; },
}));
vi.mock('../../../server/lib/cacheBus.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/cacheBus.js')>()),
  publishCacheInvalidation: (scopes: string[]) => { h.invalidated.push(...scopes); },
}));
vi.mock('../../../server/services/realtime/memberConnections.js', () => ({
  disconnectMember: async (_c: unknown, userId: string) => { h.disconnected.push(userId); return true; },
}));
vi.mock('../../../server/services/storage/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/storage/index.js')>()),
  deleteFile: async (_c: unknown, workspaceId: string, key: string) => { h.removedFiles.push([workspaceId, key]); return { success: true }; },
}));

vi.mock('../../../server/services/chatRouting.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/chatRouting.js')>()),
  afterMemberReleased: async (_c: unknown, a: unknown) => { h.released.push(a); },
}));

const { backgroundTasksSettled } = await import('../../../server/services/jobs/background.js');
const { accountRouter } = await import('../../../server/routes/account.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { corsOrigins: ['*'] } }); next(); });
app.use(cookieParser());
app.use(express.json());
app.use('/api/account', accountRouter);
const server = http.createServer(app).listen(0);
afterAll(() => void server.close());

async function remove(password: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/account`, {
    method: 'DELETE',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  h.admins = { data: [], error: null };
  h.owned = [];
  h.deletion = () => ({ data: { ok: true, deleted_user_id: USER }, error: null });
  h.rpc.length = 0;
  h.writes.length = 0;
  h.invalidated.length = 0;
  h.disconnected.length = 0;
  h.endedCalls = 0;
  h.avatarUrl = null;
  h.removedFiles.length = 0;
  h.released.length = 0;
});

describe('DELETE /api/account', () => {
  it('deletes the account in one database call', async () => {
    expect(await remove('right')).toEqual({ status: 200, json: { deleted: true } });
    expect(h.rpc).toEqual([{ fn: 'delete_own_account', args: { _user_id: USER } }]);
    expect(h.writes).toEqual([]);
    expect(h.endedCalls).toBe(1);
    expect(h.invalidated).toEqual([`user:${USER}`]);
    expect(h.disconnected).toEqual([USER]);
  });

  it('a deletion that fails signs nobody out, keeps the push devices and shows no database text', async () => {
    h.deletion = () => ({ data: null, error: { message: 'update or delete on table "profiles" violates foreign key constraint "x"' } });
    const res = await remove('right');
    expect(res.status).toBe(500);
    expect(res.json).toEqual({ error: 'Failed to delete account' });
    expect(h.writes).toEqual([]);
    expect(h.disconnected).toEqual([]);
  });

  it('in each workspace they were in, their open chats are routed again and the seat is free', async () => {
    h.deletion = () => ({
      data: { ok: true, workspaces_left: [
        { workspace_id: 'w1', released_conversation_ids: ['c1', 'c2'] }, { workspace_id: 'w2', released_conversation_ids: [] },
      ] },
      error: null,
    });
    expect((await remove('right')).status).toBe(200);
    await backgroundTasksSettled();
    expect(h.released).toEqual([{ workspaceId: 'w1', userId: USER, conversationIds: ['c1', 'c2'], method: 'member_removed' }]);
    expect(h.invalidated).toEqual([`user:${USER}`, 'entitlements:w1', 'widget:w1', 'entitlements:w2', 'widget:w2']);
  });

  // The files under users/<id>/ are the deletion worker's (migration 317c).
  it('removes a photo from before the key column too, and only once the account is gone', async () => {
    h.avatarUrl = `https://cdn.test/avatars/${USER}/1.png`;
    h.deletion = () => ({ data: null, error: { message: 'down' } });
    expect((await remove('right')).status).toBe(500);
    await backgroundTasksSettled();
    expect(h.removedFiles).toEqual([]);

    h.rpc.length = 0;
    h.deletion = () => ({ data: { ok: true }, error: null });
    expect((await remove('right')).status).toBe(200);
    await backgroundTasksSettled();
    expect(h.removedFiles).toEqual([['w9', `avatars/${USER}/1.png`]]);
  });

  it('refuses a wrong password and an owner before anything happens', async () => {
    expect((await remove('wrong')).status).toBe(400);
    h.owned = [{ id: 'w1', name: 'Acme' }];
    expect(await remove('right')).toEqual({ status: 409, json: { error: 'owns_workspaces', workspaces: ['Acme'] } });
    expect(h.rpc).toEqual([]);
    expect(h.endedCalls).toBe(0);
  });

  it('the last platform admin is refused in the calls they are in; another admin, or a read that failed, leaves it to the database', async () => {
    h.admins = { data: [{ user_id: USER }], error: null };
    expect(await remove('right')).toEqual({ status: 409, json: { error: 'last_platform_admin' } });
    expect([h.endedCalls, h.rpc.length]).toEqual([0, 0]);

    for (const admins of [{ data: [{ user_id: USER }, { user_id: 'another' }], error: null }, { data: null, error: { message: 'down' } }]) {
      h.admins = admins;
      expect((await remove('right')).json).toEqual({ deleted: true });
    }
    expect([h.endedCalls, h.rpc.length]).toEqual([2, 2]);
  });

  it('an owner asking from the privacy page keeps the calls they are in too', async () => {
    const { deleteOwnAccount } = await import('../../../server/services/userDeletion/ownAccount.js');
    h.owned = [{ id: 'w1', name: 'Acme' }];
    expect(await deleteOwnAccount({} as never, USER)).toEqual({ ok: false, error: 'owns_workspaces' });
    expect([h.endedCalls, h.rpc.length]).toEqual([0, 0]);
  });

  it('answers the refusals of the database itself', async () => {
    h.deletion = () => {
      h.owned = [{ id: 'w2', name: 'Late' }];
      return { data: { ok: false, error: 'owns_workspaces' }, error: null };
    };
    expect(await remove('right')).toEqual({ status: 409, json: { error: 'owns_workspaces', workspaces: ['Late'] } });
    h.owned = [];
    h.deletion = () => ({ data: { ok: false, error: 'last_platform_admin' }, error: null });
    expect(await remove('right')).toEqual({ status: 409, json: { error: 'last_platform_admin' } });
    h.deletion = () => ({ data: { ok: false, error: 'user_not_found' }, error: null });
    expect((await remove('right')).json).toEqual({ deleted: true });
  });
});
