// @vitest-environment node
/**
 * Saved replies, on a real database built by the whole chain and through the
 * real routes:
 *
 *   · whatever text an operator types is searched for as it is: a comma, a
 *     parenthesis, a quote, a backslash or a percent sign is part of the text;
 *   · a reply switched off leaves the pickers' list, stays in the settings
 *     page's (`include_inactive=true`), and can be switched on again.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('saved replies: search and the on/off switch', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  const owner = randomUUID();
  const ws = randomUUID();
  const other = randomUUID();
  let app: express.Express;
  let token = '';
  const auth = () => ({ Authorization: `Bearer ${token}` });

  const list = async (params: Record<string, string> = {}) => {
    const res = await request(app).get('/api/canned-responses').query({ workspace_id: ws, locale: 'en', ...params }).set(auth());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.items as Row[]).map((r) => String(r.shortcut)).sort();
  };
  const reply = async (shortcut: string, body: string, workspace = ws) => {
    const [row] = await q(`INSERT INTO public.canned_responses (workspace_id, created_by, locale, shortcut, title, body)
                           VALUES ($1, $2, 'en', $3, $3, $4) RETURNING id`, [workspace, owner, shortcut, body]);
    return String(row.id);
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `canned_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `p-${owner.slice(0, 8)}@test.local`]);
    for (const id of [ws, other]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    }
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [ws, owner]);

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    const config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    const { cannedResponsesRouter } = await import('../../../server/routes/cannedResponses.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/canned-responses', cannedResponsesRouter);
    token = (await createSession(config as never, { userId: owner, email: `p-${owner.slice(0, 8)}@test.local` })).token;
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    await q(`DELETE FROM public.canned_responses WHERE workspace_id IN ($1, $2)`, [ws, other]);
  });

  it.each([
    ['Hello, how', 'greeting'],
    ['Hello,', 'greeting'],
    ['(vip)', 'vip'],
    ['vip)', 'vip'],
    ['say "yes"', 'quote'],
    ['C:\\temp', 'path'],
    ['50%', 'discount'],
    ['snake_case', 'snake'],
    ['سلام، خوش', 'salam'],
  ])('searching for %j finds the reply that says it, and only that one', async (text, shortcut) => {
    await reply('greeting', 'Hello, how are you?');
    await reply('vip', 'For our members (vip) only');
    await reply('quote', 'Please say "yes" to go on');
    await reply('path', 'Open C:\\temp first');
    await reply('discount', 'You have 50% off');
    await reply('fifty', 'You have 500 points');
    await reply('snake', 'Use snake_case names');
    await reply('snakes', 'Use snakeXcase names');
    await reply('salam', 'سلام، خوش آمدید');
    await reply('greeting', 'Hello, how are you?', other);
    expect(await list({ q: text })).toEqual([shortcut]);
  });

  it('a filter typed as text stays text: no other reply, no other workspace', async () => {
    await reply('mine', 'Hello');
    await reply('theirs', 'Hello', other);
    expect(await list({ q: 'zzz,body.ilike.*' })).toEqual([]);
    expect(await list({ q: '"),workspace_id.not.is.null,(title.ilike."' })).toEqual([]);
  });

  it('a reply switched off: out of the pickers, still in the settings list, and on again from there', async () => {
    const id = await reply('greeting', 'Hello');
    await reply('bye', 'Goodbye');
    const toggle = (is_active: boolean) => request(app).patch(`/api/canned-responses/${id}`).set(auth()).send({ workspace_id: ws, is_active });

    expect((await toggle(false)).status).toBe(200);
    expect(await list()).toEqual(['bye']);
    expect(await list({ include_inactive: 'false' })).toEqual(['bye']);
    expect(await list({ include_inactive: 'true' })).toEqual(['bye', 'greeting']);
    expect(await list({ include_inactive: 'true', q: 'greet' })).toEqual(['greeting']);

    expect((await toggle(true)).status).toBe(200);
    expect(await list()).toEqual(['bye', 'greeting']);
  });

  it('the settings list has every reply; the pickers keep to a short one', async () => {
    await q(`INSERT INTO public.canned_responses (workspace_id, created_by, locale, shortcut, title, body)
             SELECT $1, $2, 'en', 'r' || n, 'Reply ' || n, 'Text ' || n FROM generate_series(1, 120) n`, [ws, owner]);
    expect(await list({ include_inactive: 'true', limit: '500' })).toHaveLength(120);
    expect(await list({ limit: '500' })).toHaveLength(50);
  });
});
