// @vitest-environment node
/**
 * The operator activity report's replies, counted by a real database built
 * by the whole chain and read through the server's own data layer: the
 * window is the reply's time (not its conversation's), the workspace is its
 * conversation's, and a member hidden from the viewer is left out.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, expect, it, describe } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const DB = `operator_activity_replies_${Date.now()}`;
const DIR = resolve(process.cwd(), 'database/migrations');

type Row = Record<string, unknown>;

suite('operator activity: replies sent (real PostgreSQL, whole chain)', () => {
  let admin: pg.Client;
  let db: pg.Client;
  let url: string;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await db.query(sql, params)).rows as Row[];

  const [owner, sara, reza] = [randomUUID(), randomUUID(), randomUUID()];
  const [ws, otherWs] = [randomUUID(), randomUUID()];

  beforeAll(async () => {
    const adminUrl = new URL(DSN!);
    adminUrl.pathname = '/postgres';
    admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${DB}`);
    const u = new URL(DSN!);
    u.pathname = `/${DB}`;
    url = u.toString();
    db = new pg.Client({ connectionString: url });
    await db.connect();
    await db.query('SET client_min_messages = warning');
    for (const file of readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()) {
      await applyMigrationSql(db, readFileSync(resolve(DIR, file), 'utf8'));
    }
    // Only the rows the report reads: no triggers, no foreign keys.
    await db.query('SET session_replication_role = replica');
    for (const id of [owner, sara, reza]) {
      await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [id, `p-${id.slice(0, 8)}@test.local`]);
      await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)`, [ws, id, id === owner ? 'owner' : 'admin']);
    }
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'A', $3, $5), ($2, 'B', $4, $5)`,
      [ws, otherWs, `a-${ws.slice(0, 8)}`, `b-${otherWs.slice(0, 8)}`, owner]);
    const conversation = async (workspace: string, days: number) => {
      const id = randomUUID();
      await q(`INSERT INTO public.conversations (id, workspace_id, created_at) VALUES ($1, $2, now() - make_interval(days => $3))`, [id, workspace, days]);
      return id;
    };
    const reply = (conversationId: string, sender: string | null, days: number, type = 'agent') =>
      q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, created_at)
         VALUES ($1, $2::public.sender_type, $3, 'x', now() - make_interval(days => $4))`, [conversationId, type, sender, days]);
    const old = await conversation(ws, 30);
    await reply(old, sara, 29);
    await reply(old, sara, 2);
    await reply(old, sara, 1);
    await reply(old, null, 1, 'contact');
    await reply(await conversation(ws, 1), reza, 1);
    await reply(await conversation(otherWs, 1), sara, 1);
    const [a, b] = [sara, reza].sort();
    await q(`INSERT INTO public.workspace_member_hidden_pairs (workspace_id, user_a, user_b) VALUES ($1, $2, $3)`, [ws, a, b]);
    await db.query('SET session_replication_role = origin');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('counts the window by the reply, the workspace by its conversation, and leaves the hidden member out', async () => {
    Object.assign(process.env, {
      DATABASE_URL: url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    const config = (await import('../../../server/config.js')).loadConfig();
    const { operatorActivityRouter } = await import('../../../server/routes/operatorActivity.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    const app = express();
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/operator-activity', operatorActivityRouter);
    const replies = async (viewer: string, days: number) => {
      const { token } = await createSession(config as never, { userId: viewer, email: `p-${viewer.slice(0, 8)}@test.local` });
      const res = await request(app).get(`/api/operator-activity/${ws}/stats?days=${days}`).set({ Authorization: `Bearer ${token}` });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return {
        total: res.body.totals.replies_sent,
        ...Object.fromEntries((res.body.operators as Row[]).map((o) => [o.user_id as string, o.replies_sent])),
      };
    };
    expect(await replies(owner, 7)).toEqual({ total: 3, [owner]: 0, [sara]: 2, [reza]: 1 });
    expect(await replies(owner, 30)).toEqual({ total: 4, [owner]: 0, [sara]: 3, [reza]: 1 });
    expect(await replies(sara, 7)).toEqual({ total: 2, [owner]: 0, [sara]: 2 });
  }, 120_000);
});
