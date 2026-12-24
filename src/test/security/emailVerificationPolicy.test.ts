/**
 * GoTrue-off closure — new-signup email verification policy.
 *
 * Decision: login itself stays non-blocking (see server/routes/auth.ts's
 * policy comment), but an unverified account cannot become a workspace
 * owner (POST /api/workspaces) or pull other people into a workspace it
 * controls (POST /api/workspace-invitations) — enforced
 * server-side via isEmailVerified() (server/services/auth/identity.ts),
 * not just a UI banner.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';

type Row = Record<string, unknown>;
type StubResult = { data: unknown; error: null };
interface StubBuilder {
  select(): StubBuilder;
  eq(col: string, val: unknown): StubBuilder;
  order(col: string, opts?: { ascending?: boolean }): StubBuilder;
  limit(n: number): StubBuilder;
  insert(payload: Row): { select(): { single(): Promise<StubResult> } };
  maybeSingle(): Promise<StubResult>;
  then<T1 = StubResult, T2 = never>(
    onOk?: ((value: StubResult) => T1 | PromiseLike<T1>) | null,
    onErr?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
  ): Promise<T1 | T2>;
}
const db: Record<string, Row[]> = {};

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string) {
      const rows: Row[] = db[table] || (db[table] = []);
      const filters: Array<(r: Row) => boolean> = [];
      // `order` and `limit` are part of the chain the routes under test
      // actually build — provision-account ends in
      // `.order(...).limit(1).maybeSingle()`. A builder missing them throws
      // inside an async express handler, which never answers the request, so
      // the case times out instead of failing with something readable.
      let sortBy: { col: string; asc: boolean } | null = null;
      let cap: number | null = null;
      const matching = (): Row[] => {
        let matched = rows.filter((r) => filters.every((f) => f(r)));
        if (sortBy) {
          const { col, asc } = sortBy;
          matched = [...matched].sort((a, b) =>
            a[col] === b[col] ? 0 : (String(a[col]) > String(b[col]) ? 1 : -1) * (asc ? 1 : -1));
        }
        return cap === null ? matched : matched.slice(0, cap);
      };
      const builder: StubBuilder = {
        select: () => builder,
        eq(col: string, val: unknown) { filters.push((r: Row) => r[col] === val); return builder; },
        order(col: string, opts?: { ascending?: boolean }) {
          sortBy = { col, asc: opts?.ascending !== false };
          return builder;
        },
        limit(n: number) { cap = n; return builder; },
        insert(payload: Row) {
          const inserted = { id: payload.id ?? crypto.randomUUID(), created_at: new Date().toISOString(), ...payload };
          rows.push(inserted);
          return { select: () => ({ single: async () => ({ data: inserted, error: null }) }) };
        },
        maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
        // Awaitable at any point, like the real builder.
        then: (onOk, onErr) =>
          Promise.resolve({ data: matching(), error: null }).then(onOk, onErr),
      };
      return builder;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'is_workspace_member') {
        const member = (db.workspace_members || []).find(
          (m) => m.workspace_id === args._workspace_id && m.user_id === args._user_id,
        );
        return { data: !!member, error: null };
      }
      if (name === 'create_workspace_within_limit') {
        const id = crypto.randomUUID();
        (db.workspaces ||= []).push({ id, owner_id: args._user_id, name: args._name });
        return { data: { verdict: 'created', workspace_id: id }, error: null };
      }
      if (name === 'provision_account_on_signup') {
        (db.workspaces ||= []).push({ id: crypto.randomUUID(), owner_id: args._user_id, name: 'Provisioned WS' });
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => false }));

vi.mock('../../../server/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'gs_session',
  validateSessionToken: async (_config: unknown, token: string | undefined) => {
    if (!token) return null;
    const user = db.__sessions?.find((s) => s.token === token);
    return user ? { sessionId: 'test-session', userId: user.userId, email: 'test@example.com' } : null;
  },
  verifyOriginForMutation: () => true,
}));

const { workspacesRouter } = await import('../../../server/routes/workspaces.js');
const { workspaceMembersRouter } = await import('../../../server/routes/workspaceMembers.js');
const { workspaceInvitationsRouter } = await import('../../../server/routes/workspaceInvitations.js');

const app = express();
app.use((req, _res, next) => {
  (req as express.Request & { serverConfig?: unknown }).serverConfig = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: ['*'] };
  next();
});
app.use(cookieParser());
app.use(express.json());
app.use('/api/workspaces', workspacesRouter);
app.use('/api/workspace-members', workspaceMembersRouter);
app.use('/api/workspace-invitations', workspaceInvitationsRouter);

const server = http.createServer(app).listen(0);
const port = () => (server.address() as AddressInfo).port;

/** The response-body fields this file reads. */
interface CallJson { error?: string; ok?: boolean; workspaceId?: string; raw?: string }

function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; json: CallJson }> {
  const payload = body === undefined ? null : JSON.stringify(body);
  const headers: Record<string, string> = { cookie: `gs_session=${token}` };
  if (payload) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(payload));
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: port(), path, method, headers }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        let json: CallJson = {};
        try { json = JSON.parse(d || '{}'); } catch { json = { raw: d }; }
        resolve({ status: res.statusCode || 0, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const VERIFIED_USER = crypto.randomUUID();
const UNVERIFIED_USER = crypto.randomUUID();
const LEGACY_BACKFILLED_USER = crypto.randomUUID();
const ACCOUNT = crypto.randomUUID();
const WS = crypto.randomUUID();

beforeEach(() => {
  for (const key of Object.keys(db)) delete db[key];
  db.__sessions = [
    { token: 'verified-token', userId: VERIFIED_USER },
    { token: 'unverified-token', userId: UNVERIFIED_USER },
    { token: 'legacy-token', userId: LEGACY_BACKFILLED_USER },
  ];
  db.profiles = [
    { id: VERIFIED_USER, email: 'verified@example.com', full_name: 'Verified', phone: null, created_at: '2026-01-01' },
    { id: UNVERIFIED_USER, email: 'unverified@example.com', full_name: 'Unverified', phone: null, created_at: '2026-01-01' },
    { id: LEGACY_BACKFILLED_USER, email: 'legacy@example.com', full_name: 'Legacy', phone: null, created_at: '2020-01-01' },
  ];
  db.user_credentials = [
    { user_id: VERIFIED_USER, email_verified_at: '2026-01-01T00:00:00Z' },
    // UNVERIFIED_USER: deliberately no row — matches a brand-new signup
    // that hasn't clicked its verification link yet.
    // LEGACY_BACKFILLED_USER: row exists with a value populated by
    // 029_backfill_legacy_email_verification.sql, proving the backfill
    // (not a special-case) is what makes a legacy user pass this gate.
    { user_id: LEGACY_BACKFILLED_USER, email_verified_at: '2019-06-01T00:00:00Z' },
  ];
  // Every test user is a member of ACCOUNT, so a POST /api/workspaces into it
  // is refused (or allowed) purely on email verification — the route checks
  // account membership (as create_workspace_within_limit itself does) before the
  // plan cap, and a non-member would be rejected for that reason instead.
  db.account_members = [
    { account_id: ACCOUNT, user_id: VERIFIED_USER, role: 'owner' },
    { account_id: ACCOUNT, user_id: UNVERIFIED_USER, role: 'member' },
    { account_id: ACCOUNT, user_id: LEGACY_BACKFILLED_USER, role: 'member' },
  ];
  db.workspaces = [{ id: WS, owner_id: VERIFIED_USER, name: 'Existing WS' }];
  db.workspace_members = [
    { workspace_id: WS, user_id: VERIFIED_USER, role: 'owner' },
    { workspace_id: WS, user_id: UNVERIFIED_USER, role: 'admin' },
  ];
});

describe('email verification policy — workspace creation', () => {
  it('an unverified new signup cannot create (and become owner of) a workspace', async () => {
    const res = await call('POST', '/api/workspaces', 'unverified-token', { accountId: ACCOUNT, name: 'Squatter WS' });
    expect(res.status).toBe(403);
    expect(res.json.error).toBe('email_verification_required');
  });

  it('a verified user can create a workspace', async () => {
    const res = await call('POST', '/api/workspaces', 'verified-token', { accountId: ACCOUNT, name: 'New WS' });
    expect(res.status).toBe(200);
    expect(res.json.workspaceId).toBeTruthy();
  });

  it('a legacy user whose verification was backfilled from auth.users can create a workspace', async () => {
    const res = await call('POST', '/api/workspaces', 'legacy-token', { accountId: ACCOUNT, name: 'Legacy WS' });
    expect(res.status).toBe(200);
  });
});

describe('email verification policy — provision-account (first-run auto-provision)', () => {
  it('unverified new user: POST /api/workspaces AND POST /api/workspaces/provision-account both 403, no account/workspace created', async () => {
    const before = (db.workspaces ?? []).length;

    const createRes = await call('POST', '/api/workspaces', 'unverified-token', { accountId: ACCOUNT, name: 'Squatter WS' });
    expect(createRes.status).toBe(403);
    expect(createRes.json.error).toBe('email_verification_required');

    const provisionRes = await call('POST', '/api/workspaces/provision-account', 'unverified-token');
    expect(provisionRes.status).toBe(403);
    expect(provisionRes.json.error).toBe('email_verification_required');

    expect((db.workspaces ?? []).length).toBe(before);
  });

  it('a verified user can provision their first-run account/workspace', async () => {
    const res = await call('POST', '/api/workspaces/provision-account', 'verified-token');
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
  });
});

describe('email verification policy — invitations', () => {
  // These used to hit POST /api/workspace-members/invitations. That route is
  // retired (410), and the gate it carried did not come across to the route
  // that replaced it — so for as long as these two failed, an unverified
  // account really could invite people into a workspace it controlled. The
  // gate is back on the live route; these now check it there.
  const invite = (token: string, email: string) =>
    call('POST', '/api/workspace-invitations', token, {
      requestId: crypto.randomUUID(),
      workspaceId: WS,
      email,
      memberType: 'agent',
      role: 'agent',
      firstName: 'Test',
      lastName: 'Invitee',
    });

  it('an unverified admin cannot invite someone into a workspace they manage', async () => {
    const res = await invite('unverified-token', 'victim@example.com');
    expect(res.status).toBe(403);
    expect(res.json.error).toBe('email_verification_required');
    expect(db.workspace_invitations ?? []).toHaveLength(0);
  });

  it('the gate runs before anything is written — a rejected invite leaves no trace', async () => {
    const before = (db.workspace_invitations ?? []).length;
    await invite('unverified-token', 'victim2@example.com');
    expect((db.workspace_invitations ?? []).length).toBe(before);
    expect(db.workspace_invitation_requests ?? []).toHaveLength(0);
  });

  it('a verified owner gets past the gate', async () => {
    // Past the verification gate is all this file is about; how far the
    // request then gets depends on the invitation stack's own stubs, which
    // are exercised in workspaceInvitations' own suites.
    const res = await invite('verified-token', 'teammate@example.com');
    expect(res.status).not.toBe(403);
    expect(res.json?.error).not.toBe('email_verification_required');
  });
});
