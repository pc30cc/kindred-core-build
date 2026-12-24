// @vitest-environment node
/**
 * A failed request (5xx) answers a code: the reason's own text goes to the
 * server's log, once. Refusals, successful answers and streams are not
 * touched, and the Super Admin's and the service-to-service answers keep
 * their texts (server/middleware/failureAnswers.ts).
 */
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async (_c: unknown, id: string) => id === 'admin' }));
vi.mock('../../../server/services/auth/sessions.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async (_c: unknown, token: string) => ({ userId: token }),
  verifyOriginForMutation: () => true,
}));

import { failureAnswers, refusalCode } from '../../../server/middleware/failureAnswers.js';
import { requirePlatformAdmin } from '../../../server/lib/workspaceAuth.js';

const FROM_DATABASE = 'duplicate key value violates unique constraint "contacts_pkey"';

let server: Server;
let base = '';
const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
const logged = () => log.mock.calls.map((c) => c.join(' '));

beforeAll(async () => {
  const app = express();
  app.use('/api', failureAnswers());
  const answer = (path: string, status: number, body: unknown) => app.get(path, (_req, res) => { res.status(status).json(body); });

  answer('/api/contacts/text', 500, { error: FROM_DATABASE });
  answer('/api/contacts/sentence', 503, { error: 'Service temporarily unavailable', retryable: true, code: 'IP_CHECK_UNAVAILABLE' });
  answer('/api/contacts/code', 503, { error: 'plan_status_unavailable', retryable: true });
  answer('/api/contacts/raised', 500, { error: 'CALL_ALREADY_ENDED' });
  answer('/api/seo/detail', 502, { error: 'rank_check_failed', detail: 'connect ECONNREFUSED 10.0.0.5:443', retryAfterSeconds: 30 });
  answer('/api/seo/message', 500, { ok: false, message: FROM_DATABASE, hint: null, reason: 'unexpected_error' });
  answer('/api/seo/nested', 502, { error: 'connect_failed', details: { provider: 'x' }, items: [1] });
  answer('/api/contacts/refused', 400, { error: 'Current password is incorrect' });
  answer('/api/contacts/ok', 200, { error: 'a text in a good answer' });
  answer('/api/contacts/list', 500, ['a b']);
  answer('/api/admin/users', 500, { error: FROM_DATABASE });
  answer('/api/administrators', 500, { error: FROM_DATABASE });
  answer('/api/health/database', 503, { error: 'the database is not there' });
  answer('/api/backup-agent/report', 500, { error: FROM_DATABASE });
  answer('/internal/channels/job', 500, { error: FROM_DATABASE });
  app.get('/api/plans/admin/all', async (req, res) => {
    if (!(await requirePlatformAdmin(req, res))) return;
    res.status(500).json({ error: FROM_DATABASE });
  });
  app.get('/api/files/stream', (_req, res) => {
    res.status(500).type('text/plain');
    res.write('first part, ');
    res.end('second part');
  });
  app.get('/api/files/page', (_req, res) => { res.status(503).send('<p>Try again later</p>'); });
  app.use('/api', (_req, _res) => { throw new Error(FROM_DATABASE); });
  app.use(((err: Error, _req, res, _next) => { res.status(500).json({ error: err.message }); }) as express.ErrorRequestHandler);

  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => log.mockClear());

const get = async (path: string, session?: string) => {
  const res = await fetch(base + path, session ? { headers: { authorization: `Bearer ${session}` } } : undefined);
  const text = await res.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body };
};

describe('a failed request answers a code', () => {
  it("logs the database's text once, without the query string, and answers internal_error", async () => {
    expect(await get('/api/contacts/text?token=once-only')).toEqual({ status: 500, body: { error: 'internal_error' } });
    expect(logged()).toEqual([`[api] GET /api/contacts/text answered 500: ${FROM_DATABASE}`]);
  });

  it('keeps the codes, booleans and retry hints beside it', async () => {
    expect((await get('/api/contacts/sentence')).body).toEqual({ error: 'internal_error', retryable: true, code: 'IP_CHECK_UNAVAILABLE' });
    expect((await get('/api/seo/detail')).body).toEqual({ error: 'rank_check_failed', retryAfterSeconds: 30 });
    expect((await get('/api/seo/message')).body).toEqual({ ok: false, error: 'internal_error', hint: null, reason: 'unexpected_error' });
    expect((await get('/api/seo/nested')).body).toEqual({ error: 'connect_failed', details: { provider: 'x' }, items: [1] });
  });

  it('leaves a code as it is, and logs nothing for it', async () => {
    expect((await get('/api/contacts/code')).body).toEqual({ error: 'plan_status_unavailable', retryable: true });
    expect((await get('/api/contacts/raised')).body).toEqual({ error: 'CALL_ALREADY_ENDED' });
    expect(logged()).toEqual([]);
  });

  it('covers what a route throws, whatever the error handler says', async () => {
    expect(await get('/api/contacts/thrown')).toEqual({ status: 500, body: { error: 'internal_error' } });
  });
});

describe('what is not touched', () => {
  it('a refusal, a good answer, a list, a stream and a page', async () => {
    expect(await get('/api/contacts/refused')).toEqual({ status: 400, body: { error: 'Current password is incorrect' } });
    expect((await get('/api/contacts/ok')).body).toEqual({ error: 'a text in a good answer' });
    expect((await get('/api/contacts/list')).body).toEqual(['a b']);
    expect(await get('/api/files/stream')).toEqual({ status: 500, body: 'first part, second part' });
    expect(await get('/api/files/page')).toEqual({ status: 503, body: '<p>Try again later</p>' });
    expect(logged()).toEqual([]);
  });

  it("the Super Admin's routes, wherever they are mounted, and only for the platform admin", async () => {
    expect((await get('/api/admin/users')).body).toEqual({ error: FROM_DATABASE });
    expect((await get('/API/Admin/users')).body).toEqual({ error: FROM_DATABASE });
    expect((await get('/api/plans/admin/all', 'admin')).body).toEqual({ error: FROM_DATABASE });
    expect((await get('/api/plans/admin/all', 'someone')).status).toBe(403);
    expect((await get('/api/administrators')).body).toEqual({ error: 'internal_error' });
  });

  it('what machines read: health probes, the backup agent, the channels service', async () => {
    expect((await get('/api/health/database')).body).toEqual({ error: 'the database is not there' });
    expect((await get('/api/backup-agent/report')).body).toEqual({ error: FROM_DATABASE });
    expect((await get('/internal/channels/job')).body).toEqual({ error: FROM_DATABASE });
  });
});

it("a refusal's code is what it threw on purpose, never the database's words", () => {
  expect(refusalCode(new Error('call_session_not_found'), 'accept_failed')).toBe('call_session_not_found');
  expect(refusalCode(new Error(FROM_DATABASE), 'accept_failed')).toBe('accept_failed');
  expect(logged()).toEqual([`[api] accept_failed: ${FROM_DATABASE}`]);
});

it('the server puts it in front of every route under /api', () => {
  const source = readFileSync('server/index.ts', 'utf8');
  const mount = source.indexOf("app.use('/api', failureAnswers());");
  expect(mount).toBeGreaterThan(0);
  expect(mount).toBeLessThan(source.search(/app\.use\(\s*\[?'\/api\/[^,]+,[^;]*Router\)/));
});
