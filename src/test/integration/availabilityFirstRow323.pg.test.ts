// @vitest-environment node
/**
 * 323 — an operator's first availability row says what their page showed, on
 * a real database built by the whole chain:
 *
 *   M  a row nobody configured (the old column defaults, schedule off) gets
 *      the new defaults; a row whose schedule is on, or that holds a picked
 *      zone or week, is left alone; a second run changes nothing;
 *   R  the real PATCH /api/availability: a status choice stores no zone and
 *      the full week; starting the schedule stores the zone the page showed,
 *      and the resolver visitors and routing read follows it.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const DB = `availability_first_row_323_${Date.now()}`;
const DIR = resolve(process.cwd(), 'database/migrations');
const FILE = '323_availability_first_row_defaults.sql';
const SQL = () => readFileSync(resolve(DIR, FILE), 'utf8');

type Row = Record<string, unknown>;

vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformEditionOrNull: async () => 'iran',
}));
vi.mock('../../../server/lib/cacheBus.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/cacheBus.js')>()),
  publishCacheInvalidation: () => undefined,
}));

const open = { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] };
const WEEK = { mon: open, tue: open, wed: open, thu: open, fri: open, sat: open, sun: open };
const OLD_WEEK = { ...WEEK, sat: { enabled: true, intervals: [] }, sun: { enabled: false, intervals: [] } };

suite('323 — the first availability row (real PostgreSQL, whole chain)', () => {
  let admin: pg.Client;
  let db: pg.Client;
  let url: string;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await db.query(sql, params)).rows as Row[];
  const rowOf = async (user: string) =>
    (await q(`SELECT force_offline, schedule_enabled, timezone, weekly_schedule FROM public.user_availability_prefs WHERE user_id = $1`, [user]))[0];

  const status = randomUUID();
  const running = randomUUID();
  const picked = randomUUID();
  const sara = randomUUID();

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
    for (const file of readdirSync(DIR).filter((f) => f.endsWith('.sql') && f < FILE).sort()) {
      await applyMigrationSql(db, readFileSync(resolve(DIR, file), 'utf8'));
    }
    for (const id of [status, running, picked, sara]) {
      await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [id, `p-${id.slice(0, 8)}@test.local`]);
    }
    await q(`INSERT INTO public.user_availability_prefs (user_id, force_offline) VALUES ($1, true)`, [status]);
    await q(`INSERT INTO public.user_availability_prefs (user_id, schedule_enabled) VALUES ($1, true)`, [running]);
    await q(`INSERT INTO public.user_availability_prefs (user_id, timezone) VALUES ($1, 'Asia/Dubai')`, [picked]);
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

  it('M: only a row nobody configured changes; a second run changes nothing', async () => {
    const others = [await rowOf(running), await rowOf(picked)];
    expect(others[0]).toEqual({ force_offline: false, schedule_enabled: true, timezone: 'UTC', weekly_schedule: OLD_WEEK });
    await applyMigrationSql(db, SQL());
    expect(await rowOf(status)).toEqual({ force_offline: true, schedule_enabled: false, timezone: null, weekly_schedule: WEEK });
    expect([await rowOf(running), await rowOf(picked)]).toEqual(others);
    const before = await q(`SELECT * FROM public.user_availability_prefs ORDER BY id`);
    await applyMigrationSql(db, SQL());
    expect(await q(`SELECT * FROM public.user_availability_prefs ORDER BY id`)).toEqual(before);
    // The rest of the chain, for the route below.
    for (const file of readdirSync(DIR).filter((f) => f.endsWith('.sql') && f > FILE).sort()) {
      await applyMigrationSql(db, readFileSync(resolve(DIR, file), 'utf8'));
    }
  }, 120_000);

  it('R: a status choice stores no zone; starting the schedule stores the one shown', async () => {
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
    const { availabilityRouter } = await import('../../../server/routes/availability.js');
    const { computeCustomerAvailability } = await import('../../../server/services/widget/customerAvailability.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    const { token } = await createSession(config as never, { userId: sara, email: `p-${sara.slice(0, 8)}@test.local` });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/availability', availabilityRouter);
    const patch = async (body: Row) => {
      const res = await request(app).patch('/api/availability?locale=fa').set({ Authorization: `Bearer ${token}` }).send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.prefs as Row;
    };

    expect((await patch({ force_offline: false })).timezone).toBe('Asia/Tehran');
    expect(await rowOf(sara)).toEqual({ force_offline: false, schedule_enabled: false, timezone: null, weekly_schedule: WEEK });
    await patch({ schedule_enabled: true });
    const row = await rowOf(sara);
    expect(row).toEqual({ force_offline: false, schedule_enabled: true, timezone: 'Asia/Tehran', weekly_schedule: WEEK });
    // Saturday 11:00 in Tehran.
    expect(computeCustomerAvailability({ ...row, available_when_using_app: true } as never, new Date('2026-12-19T07:30:00Z')).reason).toBe('within_schedule');
  }, 120_000);
});
