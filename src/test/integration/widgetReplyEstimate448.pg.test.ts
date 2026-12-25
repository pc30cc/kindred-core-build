// @vitest-environment node
/**
 * 448 — widget_reply_estimate(), against a database built by the whole
 * migration chain: which conversations it counts and from when, an
 * unanswered one as the slowest, comparable hours, opening hours,
 * departments, the tenant, its grants, and the file run twice.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrationSql } from './pgMigrationChain';
import { publicReplyEstimate, type ReplyEstimateRow } from '../../../shared/replyEstimate';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;
const DIR = resolve(process.cwd(), 'database/migrations');
const FILE = '448_widget_first_impression.sql';

/** A Wednesday, 10:30 in UTC. */
const NOW = new Date('2026-10-21T10:30:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

suite('448 — widget_reply_estimate (real PostgreSQL)', () => {
  let admin: pg.Client;
  let db: pg.Client;
  const name = `reply_estimate_448_${Date.now()}`;
  const owner = randomUUID();
  const ws = randomUUID();
  const other = randomUUID();
  const q = async (sql: string, p: unknown[] = []): Promise<Row[]> => (await db.query(sql, p)).rows as Row[];

  interface Chat { at?: number; replyAfter?: number | null; meta?: Row; tags?: string[]; spam?: boolean; workspace?: string; messages?: Array<[string, number, Row?]> }
  /** A conversation `at` ms before NOW (a day by default) whose first reply comes `replyAfter` ms later (null: never). */
  const chat = async (o: Chat = {}) => {
    const id = randomUUID();
    const start = NOW.getTime() - (o.at ?? DAY);
    await q(`INSERT INTO public.conversations (id, workspace_id, status, metadata, tags, is_spam, created_at) VALUES ($1, $2, 'open', $3::jsonb, $4, $5, $6)`,
      [id, o.workspace ?? ws, JSON.stringify(o.meta ?? {}), o.tags ?? [], o.spam ?? false, new Date(start)]);
    const messages = o.messages ?? [['contact', 0], ...(o.replyAfter === null ? [] : [['agent', o.replyAfter ?? 2 * MIN]])] as NonNullable<Chat['messages']>;
    for (const [sender, after, meta] of messages) {
      await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata, created_at) VALUES ($1, $2::sender_type, 'x', $3::jsonb, $4)`,
        [id, sender, JSON.stringify(meta ?? {}), new Date(start + after)]);
    }
    return id;
  };
  const estimate = async (tz = 'UTC', open: number[] | null = null) =>
    (await q('SELECT * FROM public.widget_reply_estimate($1, $2, $3, $4)', [ws, tz, NOW, open])) as unknown as ReplyEstimateRow[];
  const whole = async (tz?: string, open?: number[] | null) =>
    (await estimate(tz, open)).find((r) => r.department_id === null && !r.comparable) ?? { sample: 0, answered: 0, median_seconds: null };

  beforeAll(async () => {
    const adminUrl = new URL(DSN!);
    adminUrl.pathname = '/postgres';
    admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(DSN!);
    url.pathname = `/${name}`;
    db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
    await db.query('SET client_min_messages = warning');
    for (const file of readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()) {
      await applyMigrationSql(db, readFileSync(resolve(DIR, file), 'utf8'));
    }
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'o@mail.io', 'Owner')`, [owner]);
    for (const id of [ws, other]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    }
  }, 600_000);

  afterAll(async () => {
    await db?.end().catch(() => undefined);
    await admin?.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin?.end();
  });

  beforeEach(async () => {
    await q('DELETE FROM public.conversation_messages');
    await q('DELETE FROM public.platform_support_threads');
    await q('DELETE FROM public.conversations');
  });

  it('nothing to say is no row', async () => {
    expect(await estimate()).toEqual([]);
    expect(publicReplyEstimate(await estimate())).toBeNull();
  });

  it('the median, an unanswered conversation slower than every answered one', async () => {
    for (const minutes of [1, 2, 3]) await chat({ replyAfter: minutes * MIN });
    expect(await whole()).toMatchObject({ sample: 3, answered: 3, median_seconds: 120 });
    await chat({ replyAfter: null });
    await chat({ replyAfter: null });
    expect(await whole()).toMatchObject({ sample: 5, answered: 3, median_seconds: 180 });
    // Half unanswered or more: no number.
    await chat({ replyAfter: null });
    await chat({ replyAfter: null });
    expect(await whole()).toMatchObject({ sample: 7, answered: 3, median_seconds: null });
  });

  it('counts only the website’s own visitors, of the last 28 days, an hour old at least, of this workspace', async () => {
    await chat();
    await chat({ meta: { channel: 'widget' } });
    await chat({ meta: { channel: 'telegram' } });
    await chat({ spam: true });
    await chat({ meta: { source: 'offline_capture' } });
    await chat({ tags: ['offline'] });
    await chat({ meta: { app_review_seed: 'true' } });
    await chat({ workspace: other });
    await chat({ at: 29 * DAY });
    await chat({ at: 30 * MIN, replyAfter: 10_000 });
    await chat({ messages: [['agent', 0], ['contact', MIN], ['agent', 2 * MIN]] }); // the team wrote first
    await chat({ messages: [['ai', 0]] }); // a greeting nobody answered
    const support = await chat();
    await q(`INSERT INTO public.platform_support_threads (conversation_id, user_id, support_workspace_id) VALUES ($1, $2, $3)`, [support, owner, ws]);
    expect(await whole()).toMatchObject({ sample: 2, answered: 2 });
  });

  it('where the AI answered first, from its hand-over; never handed over, not counted', async () => {
    const start = NOW.getTime() - DAY;
    const iso = (after: number) => new Date(start + after).toISOString();
    const ai: NonNullable<Chat['messages']> = [['contact', 0], ['ai', 5_000]];
    await chat({ messages: ai });
    expect(await whole()).toMatchObject({ sample: 0 });
    // By the conversation's stamp.
    await chat({ meta: { ai_handoff_at: iso(10 * MIN) }, messages: [...ai, ['agent', 13 * MIN]] });
    expect(await whole()).toMatchObject({ sample: 1, median_seconds: 180 });
    // By the hand-over's own line, though a later one replaced the stamp.
    await chat({ meta: { ai_handoff_at: iso(5 * HOUR) }, messages: [...ai, ['ai', 10 * MIN, { handoff: true }], ['agent', 11 * MIN]] });
    expect(await whole()).toMatchObject({ sample: 2, median_seconds: 60 });
    // A person answered before the only stamp there is: no wait to measure.
    await chat({ meta: { ai_handoff_at: iso(5 * HOUR) }, messages: [...ai, ['agent', 11 * MIN]] });
    expect(await whole()).toMatchObject({ sample: 2 });
    // The AI's greeting is not an answer: the wait starts at the visitor's word.
    await chat({ messages: [['ai', 0], ['contact', MIN], ['agent', 3 * MIN]] });
    expect(await whole()).toMatchObject({ sample: 3, median_seconds: 120 });
    // A person first, the AI later: the person's answer is the one measured.
    await chat({ messages: [['contact', 0], ['agent', 2 * MIN], ['ai', 9 * MIN]] });
    expect(await whole()).toMatchObject({ sample: 4, median_seconds: 120 });
    // A stamp that is not one is not read.
    await chat({ meta: { ai_handoff_at: 'soon' }, messages: [...ai, ['agent', 11 * MIN]] });
    expect(await whole()).toMatchObject({ sample: 4 });
  });

  it('comparable: within an hour of the present time of day in the time zone, midnight included', async () => {
    await chat({ at: DAY });              // 10:30
    await chat({ at: DAY + HOUR });       // 09:30
    await chat({ at: DAY + 3 * HOUR });   // 07:30
    const near = (rows: ReplyEstimateRow[]) => rows.find((r) => r.comparable && r.department_id === null)?.sample ?? 0;
    expect(near(await estimate())).toBe(2);
    expect((await whole()).sample).toBe(3);
    // 10:30 UTC is 00:30 in Kiritimati (+14): 23:30 the day before is next to it.
    expect(near(await estimate('Pacific/Kiritimati'))).toBe(2);
  });

  it('only starts inside the opening hours it is given', async () => {
    await chat({ at: DAY });             // Tuesday 10:30
    await chat({ at: DAY + 8 * HOUR });  // Tuesday 02:30
    expect((await whole('UTC', [2 * 24 + 10])).sample).toBe(1);
    expect((await whole('UTC', [])).sample).toBe(0);
  });

  it('a row per department beside the whole, and what a page may say of them', async () => {
    for (let i = 0; i < 20; i += 1) await chat({ meta: { department_id: 'sales' }, replyAfter: 12 * MIN, at: DAY + i * 1000 });
    for (let i = 0; i < 25; i += 1) await chat({ replyAfter: MIN, at: DAY + i * 1000 });
    const rows = await estimate();
    expect(rows.map((r) => [r.department_id, r.comparable, r.sample])).toEqual([
      [null, true, 45], [null, false, 45], ['sales', true, 20], ['sales', false, 20],
    ]);
    expect(publicReplyEstimate(rows)).toEqual({ minutes: 5, departments: { sales: 15 } });
  });

  it('runs twice, holds the column to a small list, and only the server may ask', async () => {
    const sql = readFileSync(resolve(DIR, FILE), 'utf8');
    await applyMigrationSql(db, sql);
    const [row] = await q(`INSERT INTO public.widget_settings (workspace_id) VALUES ($1)
      ON CONFLICT (workspace_id) DO UPDATE SET enabled = true RETURNING home_cards, reply_time_estimate_enabled`, [ws]);
    expect(row).toEqual({ home_cards: [], reply_time_estimate_enabled: false });
    await expect(q(`UPDATE public.widget_settings SET home_cards = '{}'::jsonb`)).rejects.toThrow(/home_cards_check/);
    await expect(q(`UPDATE public.widget_settings SET home_cards = to_jsonb(ARRAY[repeat('x', 17000)])`)).rejects.toThrow(/home_cards_check/);
    const [may] = await q(`SELECT
      has_function_privilege('service_role', 'public.widget_reply_estimate(uuid,text,timestamptz,integer[])', 'EXECUTE') AS server,
      has_function_privilege('anon', 'public.widget_reply_estimate(uuid,text,timestamptz,integer[])', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', 'public.widget_reply_estimate(uuid,text,timestamptz,integer[])', 'EXECUTE') AS person`);
    expect(may).toEqual({ server: true, anon: false, person: false });
  });
});
