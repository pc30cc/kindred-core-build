// @vitest-environment node
/**
 * Somebody who is in the workspace already is not invited again: the owner
 * and an active member answer 409 ALREADY_MEMBER, a suspended one 409
 * MEMBER_SUSPENDED, and nothing is made or mailed. The same when a pending
 * invitation is given such an address. Somebody from elsewhere is invited as
 * before, a member hidden from the inviter is not named, and a read that
 * failed refuses nobody.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, calls: [] as string[], down: '' }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => {
    const client = fakeServiceClient(state.db) as unknown as { from(t: string): unknown };
    return {
      ...client,
      rpc: async () => ({ data: null, error: null }),
      from: (table: string) => {
        if (table !== state.down) return client.from(table);
        const failed: Record<string, unknown> = { maybeSingle: async () => ({ data: null, error: { message: 'down' } }) };
        for (const m of ['select', 'eq']) failed[m] = () => failed;
        return failed;
      },
    };
  },
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  requireUser: async () => 'u-admin',
  authorizeWorkspaceAccessFor: async (_q: unknown, _s: unknown, userId: string) => ({ userId, isAdmin: false, role: 'admin' }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), verifyOriginForMutation: () => true }));
vi.mock('../../../server/services/auth/identity.js', () => ({ isEmailVerified: async () => true }));
vi.mock('../../../server/services/invitations/tokens.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), resolveAppBaseUrl: async () => 'https://app.test' }));
vi.mock('../../../server/services/invitations/idempotency.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runIdempotent: async (_c: unknown, call: { operation: string }) => {
    state.calls.push(call.operation);
    return { replayed: false, resultCode: 'COMMITTED', safeResult: {}, result: { invitation_id: randomUUID(), status: 'pending' } };
  },
}));

const { workspaceInvitationsRouter } = await import('../../../server/routes/workspaceInvitations.js');
const app = express().use(express.json(), (req, _res, next) => { Object.assign(req, { serverConfig: { corsOrigins: [] } }); next(); }, workspaceInvitationsRouter);

const WS = '11111111-1111-4111-8111-111111111111';
const INVITATION = '33333333-3333-4333-8333-333333333333';
const person = (email: string) => ({ firstName: 'Ana', lastName: 'Lee', email, memberType: 'staff', role: 'viewer', requestId: randomUUID() });
const create = async (email: string) => {
  const r = await request(app).post('/').send({ workspaceId: WS, ...person(email) });
  return [r.status, r.body.error];
};

beforeEach(() => {
  state.calls.length = 0;
  state.down = '';
  state.db = createFakeServiceDb();
  Object.assign(state.db.tables, {
    profiles: ['owner', 'member', 'banned', 'elsewhere', 'hidden'].map((n) => ({ id: `u-${n}`, email: `${n}@example.test` })),
    workspaces: [{ id: WS, owner_id: 'u-owner' }],
    workspace_members: [
      { workspace_id: WS, user_id: 'u-member', role: 'agent', suspended_at: null },
      { workspace_id: WS, user_id: 'u-hidden', role: 'agent', suspended_at: null },
      { workspace_id: WS, user_id: 'u-banned', role: 'agent', suspended_at: '2026-12-01T00:00:00Z' },
      { workspace_id: 'another', user_id: 'u-elsewhere', role: 'agent', suspended_at: null },
    ],
    workspace_member_hidden_pairs: [{ workspace_id: WS, user_a: 'u-admin', user_b: 'u-hidden' }],
    workspace_invitations: [{ id: INVITATION, workspace_id: WS, invitation_flow_version: 2, status: 'pending', invited_email_normalized: 'new@example.test', invited_phone_e164: null, expires_at: '2027-01-01T00:00:00Z' }],
  });
});

describe('inviting an address that is in the workspace already', () => {
  it.each([
    ['an active member', 'Member@example.test', 'ALREADY_MEMBER'],
    ['the owner', 'owner@example.test', 'ALREADY_MEMBER'],
    ['a suspended member', 'banned@example.test', 'MEMBER_SUSPENDED'],
  ])('%s: refused, nothing is made', async (_name, email, code) => {
    expect(await create(email)).toEqual([409, code]);
    expect(state.calls).toEqual([]);
  });

  it('a pending invitation is not moved to a member’s address, and keeps its own as before', async () => {
    const edit = async (email: string) => (await request(app).patch(`/${INVITATION}`).send(person(email))).status;
    expect(await edit('member@example.test')).toBe(409);
    expect(await edit('new@example.test')).toBe(200);
    expect(state.calls).toEqual(['edit']);
  });
});

describe('everybody else is invited as before', () => {
  it.each([
    ['nobody here yet', 'stranger@example.test'],
    ['a member of another workspace', 'elsewhere@example.test'],
    ['a member hidden from the inviter', 'hidden@example.test'],
  ])('%s', async (_name, email) => {
    expect((await create(email))[0]).toBe(201);
  });

  it.each(['profiles', 'workspace_members'])('a read of %s that failed refuses nobody', async (table) => {
    state.down = table;
    expect((await create('member@example.test'))[0]).toBe(201);
  });
});
