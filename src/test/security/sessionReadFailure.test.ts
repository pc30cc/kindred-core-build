/**
 * A session read that FAILS says nothing about the session. Only a read that
 * worked and found no live row may be answered 401 (or `user: null`): every
 * app drops its stored session on that answer, and the browser its cookie.
 * A failed read is a 5xx, the cookies stay, and a sign-out is not reported
 * as done.
 *
 * Real routers, real requireUser and real sessions service; only the
 * database client is faked.
 */
import { beforeEach, describe, expect, it, vi, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import cookieParser from 'cookie-parser';

const db = vi.hoisted(() => ({ down: true }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => {
    const answer = () =>
      db.down
        ? { data: null, error: { message: 'connect ECONNREFUSED 127.0.0.1:5432' } }
        : { data: null, error: null };
    const q: Record<string, unknown> = {
      maybeSingle: async () => answer(),
      single: async () => answer(),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(answer()).then(resolve),
    };
    for (const m of ['select', 'insert', 'update', 'eq', 'neq', 'is', 'gt', 'order', 'limit', 'or']) q[m] = () => q;
    return { from: () => q, rpc: async () => answer() };
  },
}));

const { authSecurityRouter } = await import('../../../server/routes/auth.js');
const { accountRouter } = await import('../../../server/routes/account.js');
const { workspaceInvitationsRouter } = await import('../../../server/routes/workspaceInvitations.js');
const { requireUser } = await import('../../../server/lib/workspaceAuth.js');
const { resolveCurrentUserId } = await import('../../../server/routes/ai-agent/shared.js');
const { validateSessionToken } = await import('../../../server/services/auth/sessions.js');

const config = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: ['https://app.example.com'] };
const app = express();
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: config });
  next();
});
app.use(cookieParser());
app.use(express.json());
app.use('/api/auth', authSecurityRouter);
app.use('/api/account', accountRouter);
app.use('/api/workspace-invitations', workspaceInvitationsRouter);
const server = http.createServer(app).listen(0);
afterAll(() => void server.close());

interface Answer { status: number; json: Record<string, unknown>; setCookie: string[] }

async function call(method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<Answer> {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: res.status,
    json: (await res.json().catch(() => ({}))) as Record<string, unknown>,
    setCookie: res.headers.getSetCookie(),
  };
}

const APP = { authorization: 'Bearer a-live-session-token' };
const BROWSER = { cookie: 'gs_session=a-live-session-token; gs_impersonator=a-live-admin-token' };

beforeEach(() => {
  db.down = true;
});

describe('a session read that fails', () => {
  it('throws from validateSessionToken', async () => {
    await expect(validateSessionToken(config as never, 'tok')).rejects.toThrow(/auth_sessions read failed/);
  });

  it('is a retryable 503 from requireUser, never a 401', async () => {
    const answer = { status: 0, body: undefined as unknown };
    const res = {
      status(code: number) {
        answer.status = code;
        return { json: (body: unknown) => { answer.body = body; } };
      },
    };
    const userId = await requireUser({ method: 'GET', headers: APP, serverConfig: config }, res);
    expect(userId).toBeNull();
    expect(answer.status).toBe(503);
    expect(answer.body).toMatchObject({ retryable: true });
  });

  it('is a 503 on the account routes', async () => {
    expect((await call('GET', '/api/account/me', APP)).status).toBe(503);
  });

  it('is a 503 on GET /session, not "nobody is signed in"', async () => {
    const res = await call('GET', '/api/auth/session', APP);
    expect(res.status).toBe(503);
    expect(res.json).not.toHaveProperty('user');
  });

  it('does not report a sign-out as done, and keeps the cookies', async () => {
    for (const path of ['/api/auth/logout', '/api/auth/logout-all', '/api/auth/impersonate/stop']) {
      const res = await call('POST', path, BROWSER);
      expect(res.status, path).toBeGreaterThanOrEqual(500);
      expect(res.json.success, path).toBeUndefined();
      expect(res.setCookie, path).toEqual([]);
    }
  });

  it('is told apart from an invalid session by the AI agent routes', async () => {
    const req = { headers: APP } as never;
    expect(await resolveCurrentUserId(req, config as never)).toEqual({ userId: null, reason: 'unavailable' });
    db.down = false;
    expect(await resolveCurrentUserId(req, config as never)).toEqual({ userId: null, reason: 'invalid' });
  });

  it('is a 503 when an invitation is accepted with an existing account', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const res = await call('POST', '/api/workspace-invitations/accept-existing', {
      ...BROWSER,
      origin: 'https://app.example.com',
    }, { consent: true, termsVersionId: id, privacyVersionId: id, requestId: id });
    expect(res.status).toBe(503);
    expect(res.json.error).not.toBe('SESSION_REQUIRED');
  });
});

describe('a session read that works and finds nothing', () => {
  it('is still a 401, user: null, and a finished sign-out', async () => {
    db.down = false;
    expect((await call('GET', '/api/account/me', APP)).status).toBe(401);
    expect((await call('GET', '/api/auth/session', APP)).json).toEqual({ user: null });
    const logout = await call('POST', '/api/auth/logout', { cookie: 'gs_session=an-old-token' });
    expect(logout.status).toBe(200);
    expect(logout.setCookie.some((c) => c.startsWith('gs_session=;'))).toBe(true);
    expect((await call('POST', '/api/auth/logout-all', { cookie: 'gs_session=an-old-token' })).status).toBe(401);
  });
});
