// @vitest-environment node
/**
 * Editing an invitation changes what the request names and nothing else: an
 * edit that names no expiry keeps the invitation's own end (30 days, or none),
 * and one that names no phone keeps the phone it was made with, so it sends no
 * new message (PATCH /api/workspace-invitations/:id).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

type Call = { fingerprintInput: Record<string, unknown>; args: Record<string, unknown> };
const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, calls: [] as Call[], verifiedAsked: 0 }));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  requireUser: async () => 'actor-1',
  authorizeWorkspaceAccessFor: async (_req: unknown, _res: unknown, userId: string) => ({ userId, isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/sessions.js')>()),
  verifyOriginForMutation: () => true,
}));
vi.mock('../../../server/services/auth/identity.js', () => ({
  isEmailVerified: async () => { state.verifiedAsked += 1; return true; },
}));
vi.mock('../../../server/services/invitations/idempotency.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/invitations/idempotency.js')>()),
  runIdempotent: async (_c: unknown, call: Call) => {
    state.calls.push(call);
    return { replayed: false, resultCode: 'COMMITTED', safeResult: {}, result: { id: 'i' } };
  },
}));

const { workspaceInvitationsRouter } = await import('../../../server/routes/workspaceInvitations.js');

const app = express();
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k', corsOrigins: [] } });
  next();
});
app.use(express.json());
app.use('/api/workspace-invitations', workspaceInvitationsRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

const INVITATION = '33333333-3333-4333-8333-333333333333';
const DEPARTMENT = '44444444-4444-4444-8444-444444444444';
const ENDS = '2127-01-02T03:04:05.000Z';

async function edit(extra: Record<string, unknown> = {}): Promise<Call> {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workspace-invitations/${INVITATION}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      firstName: 'Ana', lastName: 'Lee', email: 'ana@example.com', memberType: 'customer_facing', role: 'agent',
      departmentIds: [DEPARTMENT], requestId: '55555555-5555-4555-8555-555555555555', ...extra,
    }),
  });
  expect(res.status).toBe(200);
  return state.calls[state.calls.length - 1];
}

beforeEach(() => {
  state.calls.length = 0;
  state.verifiedAsked = 0;
  state.db = createFakeServiceDb();
  state.db.tables.workspace_invitations = [{
    id: INVITATION, workspace_id: '11111111-1111-4111-8111-111111111111', invitation_flow_version: 2,
    invited_email_normalized: 'ana@example.com', invited_phone_e164: '+905551112233', expires_at: ENDS,
  }];
});

describe('an edit that names no expiry', () => {
  it('keeps the end the invitation has', async () => {
    expect((await edit()).args.expires_at).toBe(ENDS);
  });

  it('a named one is applied, and is another request', async () => {
    const kept = await edit();
    const week = await edit({ expiresInDays: 7 });
    const days = (Date.parse(String(week.args.expires_at)) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    expect(week.fingerprintInput).not.toEqual(kept.fingerprintInput);
    const never = await edit({ neverExpires: true });
    expect(Date.parse(String(never.args.expires_at)) - Date.now()).toBeGreaterThan(50 * 365 * 86_400_000);
  });
});

describe('an edit that names no phone', () => {
  it('keeps it, and is not a new message', async () => {
    expect((await edit()).args.phone_e164).toBe('+905551112233');
    expect(state.verifiedAsked).toBe(0);
  });

  it('null still clears it', async () => {
    expect((await edit({ phone: null })).args.phone_e164).toBeNull();
    expect(state.verifiedAsked).toBe(1);
  });
});
