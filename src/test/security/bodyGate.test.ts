// @vitest-environment node
/**
 * How much JSON a request may make the process read, through the chain
 * server/index.ts mounts: cookies, the IP block, the abuse check, the body
 * gate, the JSON parser. Parsing runs on the one event loop, so:
 *
 *   - a request nobody signed is held to 64 KB on every path, the signed-in
 *     API and paths that do not exist included, and to a number of sizeable
 *     bodies a minute per address;
 *   - a valid session (cookie or Bearer) sends a file as base64 JSON as
 *     before; an invalid or expired one is a 401 before the body is parsed; a
 *     session that could not be read is a 503, never a 401;
 *   - /internal/channels needs its secret first;
 *   - a blocked address is refused before anything is parsed;
 *   - a large signed-in body is a file, not millions of values;
 *   - a .json file sent as raw bytes reaches its route as bytes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));

const { jsonBodyGate, UNCHECKED_BODY_BYTES } = await import('../../../server/middleware/bodyGate.js');
const { jsonBodyParser, bytesOutsideJsonStrings, JSON_STRUCTURE_LIMIT, PUBLIC_JSON_BODY_BYTES } = await import('../../../server/middleware/bodyParsers.js');
const { ipBlockMiddleware, abuseDetectionMiddleware, __resetIpBlocklistForTests } = await import('../../../server/middleware/security.js');

const SESSION = 'a-session-token';
const EXPIRED = 'an-old-session-token';
const INTERNAL = 'internal-secret-value';
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

const handler = vi.fn((req: express.Request, res: express.Response) => {
  const body = req.body as unknown;
  res.json({ ok: true, raw: Buffer.isBuffer(body), size: Buffer.isBuffer(body) ? body.length : JSON.stringify(body ?? null).length });
});

function buildApp() {
  const app = express();
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.use((req, _res, next) => {
    (req as unknown as { serverConfig: unknown }).serverConfig = { coreInternalSecret: INTERNAL, complianceAuditLoggingEnabled: false };
    next();
  });
  app.use(cookieParser());
  app.use('/api/', ipBlockMiddleware());
  app.use('/api/', abuseDetectionMiddleware());
  app.use(jsonBodyGate());
  app.use(jsonBodyParser());
  app.post([
    '/api/email-inbox/:workspaceId/attachments',
    '/internal/channels/media-ingest',
    '/internal/channels/:mailbox/attachment-ingest',
  ], express.raw({ type: '*/*', limit: '25mb' }), handler);
  app.all('*', handler);
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(Number(err.status) || 500).json({ error: 'parser' });
  });
  return app;
}
const app = buildApp();

let ipSeq = 1;
const freshIp = () => `45.77.10.${ipSeq++}`;
/** `{"data":"<n characters of base64>"}` */
const file = (n: number) => JSON.stringify({ data: 'A'.repeat(n) });
/** `[{},{},…]` of about `n` bytes. */
const values = (n: number) => `[${'{},'.repeat(Math.floor(n / 3) - 1)}{}]`;

function post(path: string, body: string, opts: { ip?: string; bearer?: string; cookie?: string; headers?: Record<string, string> } = {}) {
  const r = request(app).post(path).set('X-Forwarded-For', opts.ip ?? freshIp()).set('Content-Type', 'application/json');
  if (opts.bearer) r.set('Authorization', `Bearer ${opts.bearer}`);
  if (opts.cookie) r.set('Cookie', `gs_session=${opts.cookie}`);
  for (const [k, v] of Object.entries(opts.headers ?? {})) r.set(k, v);
  return r.send(body);
}

/** What JSON.parse was given while `run` ran, as sizes. */
async function parsedSizes(run: () => Promise<unknown>): Promise<number[]> {
  const spy = vi.spyOn(JSON, 'parse');
  try {
    await run();
    return spy.mock.calls.map(([text]) => String(text).length);
  } finally {
    spy.mockRestore();
  }
}

beforeEach(() => {
  handler.mockClear();
  state.db = createFakeServiceDb();
  const row = (token: string, expires: number) => ({
    id: token, user_id: 'user-1', email: 'someone@example.com', token_hash: hash(token), revoked_at: null,
    client_type: 'web', absolute_expires_at: null, last_renewed_at: null, expires_at: new Date(Date.now() + expires).toISOString(),
  });
  state.db.tables.auth_sessions = [row(SESSION, 3_600_000), row(EXPIRED, -1000)];
  state.db.tables.ip_blocklist = [];
  __resetIpBlocklistForTests();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a request nobody signed', () => {
  it.each(['/api/conversations', '/api/nothing/here', '/api/storage/upload', '/api/widget/message', '/api/auth/login'])(
    'POST %s: a large body is refused without being parsed, up to 64 KB is read',
    async (path) => {
      const sizes = await parsedSizes(async () => {
        const res = await post(path, values(1024 * 1024));
        expect([401, 413]).toContain(res.status);
      });
      expect(Math.max(0, ...sizes)).toBeLessThan(1024);
      expect(handler).not.toHaveBeenCalled();
      expect((await post(path, file(40_000))).status).toBe(200);
    },
  );

  it('without a declared size (chunked) the signed-in API stops at 64 KB too', async () => {
    const server = http.createServer(app).listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request({ port, method: 'POST', path: '/api/conversations', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': freshIp() } }, (r) => { r.resume(); resolve(r.statusCode ?? 0); });
        req.on('error', reject);
        for (let i = 0; i < 4; i++) req.write('['.repeat(64 * 1024));
        req.end();
      });
      expect(status).toBe(413);
    } finally {
      server.close();
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('sizeable bodies are counted per address before they are parsed; small ones and other addresses are not', async () => {
    const ip = freshIp();
    const sizeable = file(UNCHECKED_BODY_BYTES);
    let refused = 0;
    for (let i = 0; i < 605; i++) if ((await post('/api/widget/message', sizeable, { ip })).status === 429) refused++;
    expect(refused).toBe(5);
    const res = await post('/api/nothing/here', sizeable, { ip });
    expect(res.status).toBe(429);
    expect(res.body.retry_after).toBeGreaterThan(0);
    expect((await post('/api/widget/message', file(5_000), { ip })).status).toBe(200);
    expect((await post('/api/widget/message', sizeable)).status).toBe(200);
  }, 60_000);
});

describe('a session', () => {
  it.each([['Bearer', { bearer: SESSION }], ['cookie', { cookie: SESSION }]])('valid (%s): a file of several MB as base64 JSON is read', async (_n, who) => {
    const res = await post('/api/conversation-attachments/x/upload', file(6 * 1024 * 1024), who);
    expect(res.status).toBe(200);
    expect(res.body.size).toBeGreaterThan(6 * 1024 * 1024);
  });

  it.each([['unknown', 'made-up'], ['expired', EXPIRED]])('%s: a large body is a 401, unread', async (_n, token) => {
    const sizes = await parsedSizes(async () => {
      const res = await post('/api/conversation-attachments/x/upload', file(1024 * 1024), { bearer: token });
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'Not authenticated' });
    });
    expect(Math.max(0, ...sizes)).toBeLessThan(1024);
    // Below 64 KB the route itself answers, as before.
    expect((await post('/api/conversations', file(40_000), { bearer: token })).status).toBe(200);
  });

  it('that cannot be read right now is a 503, never a 401 (the apps would sign out)', async () => {
    state.db.failing.add('auth_sessions');
    const res = await post('/api/conversation-attachments/x/upload', file(1024 * 1024), { bearer: SESSION });
    expect(res.status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  });

  it('is not looked up for an ordinary small request', async () => {
    const before = state.db.reads.filter((t) => t === 'auth_sessions').length;
    expect((await post('/api/conversations', file(1000), { bearer: SESSION })).status).toBe(200);
    expect(state.db.reads.filter((t) => t === 'auth_sessions')).toHaveLength(before);
  });

  it('never lifts the limit of a visitor-facing or sign-in path', async () => {
    expect((await post('/api/widget/message', file(200_000), { bearer: SESSION })).status).toBe(413);
    expect((await post('/api/auth/login', file(200_000), { cookie: SESSION })).status).toBe(413);
  });

  it('a large body is large because of its strings: millions of values are a 413', async () => {
    const res = await post('/api/storage/upload', values(JSON_STRUCTURE_LIMIT + 1024 * 1024), { bearer: SESSION });
    expect(res.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
    // A contact import of 5,000 full rows is far below that.
    const contacts = Array.from({ length: 5_000 }, (_, i) => ({
      name: 'ن'.repeat(40), email: `person-${i}@example.com`, phone: '+989120000000', tags: ['a', 'b', 'c'],
      notes: 'یادداشت "نقل‌قول" '.repeat(20), metadata: { city: 'x', plan: 'y', score: i, active: true },
    }));
    expect((await post('/api/contacts/bulk', JSON.stringify({ contacts }), { bearer: SESSION })).status).toBe(200);
  });
});

describe('/internal/channels', () => {
  const large = JSON.stringify({ message: { html_body: 'x'.repeat(3 * 1024 * 1024) } });
  it('reads a large body for a caller with the internal secret, in either header', async () => {
    expect((await post('/internal/channels/yahoo/upsert-thread-message', large, { headers: { 'X-Core-Internal-Secret': INTERNAL } })).status).toBe(200);
    expect((await post('/internal/channels/yahoo/upsert-thread-message', large, { bearer: INTERNAL })).status).toBe(200);
  });
  it('answers 401 to anyone else, a signed-in member included, unread', async () => {
    const sizes = await parsedSizes(async () => {
      expect((await post('/internal/channels/yahoo/upsert-thread-message', large)).status).toBe(401);
      expect((await post('/internal/channels/yahoo/upsert-thread-message', large, { bearer: SESSION })).status).toBe(401);
    });
    expect(Math.max(0, ...sizes)).toBeLessThan(1024);
  });
});

describe('what is not parsed at all', () => {
  it('a body from a blocked address', async () => {
    const ip = freshIp();
    state.db.tables.ip_blocklist = [{ id: '1', ip_address: ip, blocked_until: null }];
    __resetIpBlocklistForTests();
    const sizes = await parsedSizes(async () => {
      expect((await post('/api/conversations', file(5_000), { ip })).status).toBe(403);
    });
    expect(Math.max(0, ...sizes)).toBeLessThan(1024);
  });

  it.each([
    '/api/email-inbox/ws-1/attachments',
    '/internal/channels/yahoo/attachment-ingest',
    '/internal/channels/gmail/attachment-ingest',
    '/internal/channels/media-ingest',
  ])('a .json file sent as raw bytes to %s: its route gets the bytes, valid JSON or not', async (path) => {
    for (const bytes of [JSON.stringify({ hello: 'world' }), '{ not json']) {
      const res = await post(`${path}?filename=a.json`, bytes, { bearer: SESSION });
      expect(res.body).toEqual({ ok: true, raw: true, size: bytes.length });
    }
  });
});

describe('bytesOutsideJsonStrings', () => {
  const count = (text: string, limit = 1e9) => bytesOutsideJsonStrings(Buffer.from(text), limit);
  it('counts what is not inside a string, quotes included', () => {
    expect(count('[1, 2]')).toBe(6);
    expect(count('{"a":"b,c,[d"}')).toBe('{"":""}'.length);
    expect(count('"متن, فارسی"')).toBe(2);
  });
  it('an escaped quote does not end its string, an escaped backslash does not hide one', () => {
    // "a\"b,c" , the comma is inside; the escaped quote itself counts.
    expect(count(String.raw`["a\"b,c"]`)).toBe(5);
    expect(count(String.raw`["a\\",1]`)).toBe(6);
  });
  it('stops at the limit, and at a string that never closes', () => {
    expect(count('[,,,,,,,,,,,,]', 4)).toBe(5);
    expect(count(`["${'\\"'.repeat(1000)}"]`, 100)).toBe(101);
    expect(count('["never closed, , , ')).toBe(2);
  });
  it('passes over a large file quickly', () => {
    const text = Buffer.from(file(40 * 1024 * 1024));
    const t0 = performance.now();
    expect(bytesOutsideJsonStrings(text, JSON_STRUCTURE_LIMIT)).toBeLessThan(20);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
  it('the limit leaves the 64 KB bodies of everybody else alone', () => {
    expect(JSON_STRUCTURE_LIMIT).toBeGreaterThan(PUBLIC_JSON_BODY_BYTES);
  });
});
