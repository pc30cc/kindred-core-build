// @vitest-environment node
/**
 * 381: the deletion clock of locked data keeps the dates it tells
 * (docs/billing/SIMPLE_BILLING.md, "Over the limit: computed locks",
 * Deletion), against a database built by the whole chain:
 *
 *   - a clock runs on one plan: an upgrade that still leaves rows over the
 *     limit starts it again, and no notice sent on another plan ever counts;
 *     a plan that never deletes has no clock;
 *   - rows a raised limit unlocked are not deleted under the notice sent
 *     before it, also when the limit comes down again;
 *   - a contact that began to count after the 30-day notice (it left a name,
 *     or stopped being spam) waits for a notice of its own;
 *   - chats: the first deletion batch comes at least the plan's deletion
 *     period after they were first seen locked;
 *   - the report names a date nothing is deleted before.
 *
 * Its own database. Skipped without TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const DAY = 86_400_000;

type Row = Record<string, unknown>;

suite('381: the deletion clock of locked data (real PostgreSQL, whole chain)', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
  const ms = (v: unknown) => new Date(v as string).getTime();

  const makePlan = async (limits: Row, deletesAfter: number | null) =>
    String((await one(
      `INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, is_free, locked_data_retention_days)
       VALUES ('P', $1, '{}', $2, true, false, $3) RETURNING id`,
      [`p-${randomUUID().slice(0, 8)}`, JSON.stringify(limits), deletesAfter])).id);

  async function makeWorkspace(plan: string): Promise<string> {
    const ws = randomUUID();
    const owner = randomUUID();
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await moveTo(ws, plan);
    return ws;
  }
  const moveTo = (ws: string, plan: string) =>
    q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
       VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);

  /** Contacts C1, C2, ... the oldest first. */
  async function contacts(ws: string, n: number): Promise<void> {
    await q(`INSERT INTO public.contacts (workspace_id, name, created_at)
             SELECT $1, 'C' || i, now() - make_interval(days => 200 - i) FROM generate_series(1, $2::int) i`, [ws, n]);
  }
  const names = async (ws: string) =>
    (await q(`SELECT name FROM public.contacts WHERE workspace_id = $1 ORDER BY created_at, id`, [ws])).map((r) => r.name);
  const observe = (ws: string) => q(`SELECT * FROM public.billing_lock_clock_observe($1)`, [ws]);
  const episode = async (ws: string, kind = 'contact') => (await observe(ws)).find((c) => c.kind === kind);
  /** Both notices of the open contact episode went out long enough ago for its deadline to be past. */
  async function notified(ws: string): Promise<string> {
    const key = String((await episode(ws))!.episode_key);
    expect(await q(`SELECT * FROM public.billing_lock_notice_claim($1, 'contact', $2, '30')`, [ws, key])).toHaveLength(1);
    await q(`UPDATE public.billing_lock_clocks
                SET since = now() - interval '120 days', notice_30_at = now() - interval '31 days',
                    notice_30_claimed_at = NULL, notice_7_at = now() - interval '8 days'
              WHERE workspace_id = $1 AND kind = 'contact' AND episode_key = $2`, [ws, key]);
    return key;
  }
  const targets = async (ws: string, key: string) =>
    (await q(`SELECT c.name FROM public.billing_locked_delete_targets($1, 'contact', $2) t JOIN public.contacts c ON c.id = t
               ORDER BY c.created_at`, [ws, key])).map((r) => r.name);
  /** What the hourly job would do now: every row of the workspace is offered. */
  const deleteAll = async (ws: string, key: string) =>
    Number((await one(`SELECT public.billing_locked_delete($1, 'contact', $2, ARRAY(SELECT id FROM public.contacts WHERE workspace_id = $1)) AS n`,
      [ws, key])).n);
  const report = async (ws: string, plan: string | null = null) =>
    (await one(`SELECT public.billing_lock_report($1, $2) AS r`, [ws, plan])).r as Row;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `billing_lock_clock_${Date.now()}`);
    await q(`UPDATE public.platform_settings SET region_mode = 'multi'`);
    await q(`INSERT INTO public.billing_settings (edition, locks_enabled) VALUES (public.platform_edition(), true)
             ON CONFLICT (edition) DO UPDATE SET locks_enabled = true`);
  }, 600_000);

  afterAll(async () => { await chain?.drop(); });

  it('runs twice', async () => {
    await applyMigrationSql(chain.db, readFileSync(resolve(process.cwd(), 'database/migrations/381_locked_data_deletion_clock.sql'), 'utf8'));
    const fns = await q(
      `SELECT p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('billing_lock_clock_observe', 'billing_lock_episode_deadline', 'billing_locked_delete_targets', 'billing_lock_report')`);
    expect(fns).toHaveLength(4);
    for (const f of fns) expect(f).toMatchObject({ anon: false, auth: false, svc: true });
  });

  it('an upgrade to a plan that never deletes removes the clock, also when rows stay over its limit', async () => {
    const small = await makePlan({ max_contacts: 2 }, 90);
    const bigger = await makePlan({ max_contacts: 5 }, null);
    const ws = await makeWorkspace(small);
    await contacts(ws, 8);
    const old = await notified(ws);
    await moveTo(ws, bigger);
    expect(await observe(ws)).toEqual([]);

    // Back on the small plan: C3 to C5 were in use until now.
    await moveTo(ws, small);
    const fresh = (await episode(ws))!;
    expect(fresh.episode_key).not.toBe(old);
    expect(fresh).toMatchObject({ notice_30_at: null, notice_7_at: null, locked_count: 6 });
    expect(Date.now() - ms(fresh.since)).toBeLessThan(60_000);
    expect(await deleteAll(ws, old)).toBe(0);
    expect(await deleteAll(ws, String(fresh.episode_key))).toBe(0);
    expect(await names(ws)).toHaveLength(8);
  });

  it('a clock runs on one plan: a bigger plan that deletes too starts it again, and so does the way back', async () => {
    const small = await makePlan({ max_contacts: 2 }, 90);
    const bigger = await makePlan({ max_contacts: 5 }, 90);
    const ws = await makeWorkspace(small);
    await contacts(ws, 8);
    const old = await notified(ws);
    await moveTo(ws, bigger);
    // Not observed on the new plan yet: the old notices already count for nothing.
    expect(await targets(ws, old)).toEqual([]);
    expect(await deleteAll(ws, old)).toBe(0);
    const onBigger = (await episode(ws))!;
    expect(onBigger).toMatchObject({ notice_30_at: null, notice_7_at: null, locked_count: 3, plan_id: bigger });
    expect(onBigger.episode_key).not.toBe(old);
    await notified(ws);
    await moveTo(ws, small);
    const back = (await episode(ws))!;
    expect(back).toMatchObject({ notice_30_at: null, notice_7_at: null, locked_count: 6, plan_id: small });
    expect(await names(ws)).toHaveLength(8);
  });

  it('a clock opened before 381 carries no plan: it goes on, on the plan in force', async () => {
    const small = await makePlan({ max_contacts: 2 }, 90);
    const ws = await makeWorkspace(small);
    await contacts(ws, 3);
    const key = await notified(ws);
    await q(`UPDATE public.billing_lock_clocks SET plan_id = NULL WHERE workspace_id = $1`, [ws]);
    expect(await episode(ws)).toMatchObject({ episode_key: key, plan_id: small });
    expect(await targets(ws, key)).toEqual(['C3']);
  });

  it('rows a raised limit unlocked are not deleted under the earlier notice once it comes down again', async () => {
    const small = await makePlan({ max_contacts: 2 }, 90);
    const ws = await makeWorkspace(small);
    await contacts(ws, 8);
    const key = await notified(ws);
    await q(`INSERT INTO public.workspace_limit_overrides (workspace_id, limit_key, limit_value) VALUES ($1, 'max_contacts', 5)`, [ws]);
    expect(await episode(ws)).toMatchObject({ episode_key: key, locked_count: 3 });
    await q(`DELETE FROM public.workspace_limit_overrides WHERE workspace_id = $1`, [ws]);
    expect(await episode(ws)).toMatchObject({ episode_key: key, locked_count: 6 });
    // C6 to C8 were locked all along; C3 to C5 wait for notices of their own.
    expect(await deleteAll(ws, key)).toBe(3);
    expect(await names(ws)).toEqual(['C1', 'C2', 'C3', 'C4', 'C5']);
    expect(await episode(ws)).toMatchObject({ notice_30_at: null, locked_count: 3 });
  });

  it('a contact that began to count after the 30-day notice waits for a notice of its own', async () => {
    const small = await makePlan({ max_contacts: 2 }, 90);
    const ws = await makeWorkspace(small);
    await contacts(ws, 4);
    // Both older than the notice, neither counted when it went out.
    await q(`INSERT INTO public.contacts (workspace_id, name, metadata, created_at) VALUES ($1, 'Visitor', '{"anonymous": true}', now() - interval '60 days')`, [ws]);
    await q(`INSERT INTO public.contacts (workspace_id, name, is_spam, created_at) VALUES ($1, 'Flagged', true, now() - interval '61 days')`, [ws]);
    const key = await notified(ws);
    await q(`UPDATE public.contacts SET name = 'New lead', email = 'lead@acme.test', metadata = '{"anonymous": false}'
              WHERE workspace_id = $1 AND name = 'Visitor'`, [ws]);
    await q(`UPDATE public.contacts SET is_spam = false WHERE workspace_id = $1 AND name = 'Flagged'`, [ws]);
    // An announced contact that changes in another way was still announced.
    await q(`UPDATE public.contacts SET metadata = '{"city": "Izmir"}', updated_at = now() WHERE workspace_id = $1 AND name = 'C4'`, [ws]);
    expect(await targets(ws, key)).toEqual(['C3', 'C4']);
    expect(await deleteAll(ws, key)).toBe(2);
    expect(await names(ws)).toEqual(['C1', 'C2', 'Flagged', 'New lead']);
    // Locked still, and on a clock of their own.
    expect(await episode(ws)).toMatchObject({ notice_30_at: null, locked_count: 2 });
  });

  it('counted_since is written exactly when a contact begins to count (billing_lock_rank_rows)', async () => {
    const ws = await makeWorkspace(await makePlan({}, null));
    const shapes: Row[] = [];
    for (const is_spam of [false, true]) {
      for (const metadata of [null, '{}', '{"anonymous": true}', '{"anonymous": false}']) {
        for (const [name, email, phone] of [[null, null, null], ['Visitor', ' ', ''], ['Sara', null, null], [null, 'a@b.test', null], [null, null, '+90555']]) {
          shapes.push({ is_spam, metadata, name, email, phone });
        }
      }
    }
    const set = (id: string, s: Row) =>
      q(`UPDATE public.contacts SET is_spam = $2, metadata = $3, name = $4, email = $5, phone = $6, counted_since = NULL WHERE id = $1`,
        [id, s.is_spam, s.metadata, s.name, s.email, s.phone]);
    const counts = async (id: string) => (await q(`SELECT 1 FROM public.billing_lock_rank_rows($1, 'contact') r WHERE r.id = $2`, [ws, id])).length > 0;
    const id = String((await one(`INSERT INTO public.contacts (workspace_id) VALUES ($1) RETURNING id`, [ws])).id);
    const kinds = new Set<string>();
    for (const from of shapes) {
      for (const to of shapes) {
        await set(id, from);
        const before = await counts(id);
        await set(id, to);
        const after = await counts(id);
        const stamped = (await one(`SELECT counted_since FROM public.contacts WHERE id = $1`, [id])).counted_since !== null;
        kinds.add(`${before}>${after}`);
        expect({ from, to, stamped }).toEqual({ from, to, stamped: !before && after });
      }
    }
    expect(kinds.size).toBe(4);
  }, 120_000);

  it('chats: no deletion batch before the deletion period after they were first seen locked', async () => {
    const plan = await makePlan({ data_retention_days: 30 }, 180);
    const ws = await makeWorkspace(plan);
    await q(`INSERT INTO public.conversations (workspace_id, status, created_at, updated_at)
             VALUES ($1, 'closed', now() - interval '300 days', now() - interval '300 days')`, [ws]);
    expect(ms((await report(ws)).first_deletion_not_before)).toBeGreaterThan(Date.now() + 179 * DAY);
    expect(await observe(ws)).toEqual([]);
    expect(await observe(ws)).toEqual([]);
    // The same date a month later: it is counted from the first time, not from today.
    await q(`UPDATE public.billing_lock_clocks SET since = since - interval '40 days' WHERE workspace_id = $1`, [ws]);
    expect(await observe(ws)).toEqual([]);
    const date = ms((await report(ws)).first_deletion_not_before);
    expect(Math.abs(date - (Date.now() + 140 * DAY))).toBeLessThan(60_000);

    // The period is over by the next batch date: it opens, as before.
    const batch = await one(`SELECT public.billing_lock_next_batch() AS d, now() >= public.billing_lock_next_batch() - interval '30 days' AS due`);
    await q(`UPDATE public.billing_lock_clocks SET since = $2::timestamptz - interval '180 days' WHERE workspace_id = $1`, [ws, batch.d]);
    const rows = await observe(ws);
    if (batch.due) {
      expect(rows).toMatchObject([{ kind: 'conversation', episode_key: new Date(batch.d as string).toISOString().slice(0, 10), locked_count: 1 }]);
      expect(ms((await report(ws)).first_deletion_not_before)).toBeGreaterThanOrEqual(ms(batch.d));
    } else {
      expect(rows).toEqual([]);
    }
    // Another plan: the chats are first seen locked on it now.
    const other = await makePlan({ data_retention_days: 60 }, 180);
    await moveTo(ws, other);
    expect(await observe(ws)).toEqual([]);
    expect(ms((await report(ws)).first_deletion_not_before)).toBeGreaterThan(Date.now() + 179 * DAY);
    // Nothing locked any more: nothing is remembered.
    await q(`UPDATE public.conversations SET updated_at = now() WHERE workspace_id = $1`, [ws]);
    expect(await observe(ws)).toEqual([]);
    expect(await q(`SELECT 1 FROM public.billing_lock_clocks WHERE workspace_id = $1`, [ws])).toEqual([]);
  });

  it('chats: a batch opened too early is dropped while no notice named it, and kept once one did', async () => {
    const plan = await makePlan({ data_retention_days: 30 }, 180);
    const batch = await one(`SELECT to_char(public.billing_lock_next_batch() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS k,
                                    now() >= public.billing_lock_next_batch() - interval '30 days' AS due`);
    if (!batch.due) return; // the first day of a 31-day month: no batch is open
    for (const noticed of [false, true]) {
      const ws = await makeWorkspace(plan);
      await q(`INSERT INTO public.conversations (workspace_id, status, created_at, updated_at)
               VALUES ($1, 'closed', now() - interval '300 days', now() - interval '300 days')`, [ws]);
      await q(`INSERT INTO public.billing_lock_clocks (workspace_id, kind, episode_key, since, cutoff_at, locked_count, notice_30_at)
               VALUES ($1, 'conversation', $2, now(), now() - interval '210 days', 1, CASE WHEN $3 THEN now() END)`, [ws, batch.k, noticed]);
      expect((await observe(ws)).map((c) => c.episode_key)).toEqual(noticed ? [batch.k] : []);
    }
  });

  it('the report names the earliest date of a clock that is running; a plan change starts from today', async () => {
    const small = await makePlan({ max_contacts: 2 }, 90);
    const other = await makePlan({ max_contacts: 1 }, 90);
    const ws = await makeWorkspace(small);
    await contacts(ws, 4);
    await episode(ws);
    const first = async (plan: string | null = null) => (ms((await report(ws, plan)).first_deletion_not_before) - Date.now()) / DAY;
    expect(await first()).toBeCloseTo(90, 2);
    await q(`UPDATE public.billing_lock_clocks SET since = now() - interval '50 days' WHERE workspace_id = $1`, [ws]);
    expect(await first()).toBeCloseTo(40, 2);
    expect(await first(small)).toBeCloseTo(40, 2);
    expect(await first(other)).toBeCloseTo(90, 2);
    // Past its period without a notice: the notice still takes 30 days.
    await q(`UPDATE public.billing_lock_clocks SET since = now() - interval '100 days' WHERE workspace_id = $1`, [ws]);
    expect(await first()).toBeCloseTo(30, 2);
    await q(`UPDATE public.billing_lock_clocks SET notice_30_at = now() - interval '25 days', notice_7_at = now() - interval '4 days' WHERE workspace_id = $1`, [ws]);
    expect(await first()).toBeCloseTo(5, 2);
    // Due already: never a date in the past.
    await q(`UPDATE public.billing_lock_clocks SET notice_30_at = now() - interval '40 days', notice_7_at = now() - interval '10 days' WHERE workspace_id = $1`, [ws]);
    expect(await first()).toBeCloseTo(0, 2);
  });
});
