// @vitest-environment node
/**
 * 462b — the guided flows, against a database built by the whole migration
 * chain: a revision that stays what it was, one publish of two editors, one
 * active run per visitor, one move per step however often and by however many
 * it is asked, what goes with a visitor, a conversation and a workspace, and
 * the file run again.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/462b_widget_flows.sql'), 'utf8');
const TABLES = ['widget_flows', 'widget_flow_revisions', 'widget_flow_runs'];
const FUNCTIONS = ['widget_flow_publish', 'widget_flow_start', 'widget_flow_advance'];
type Row = Record<string, unknown>;
interface Answer { result: string; revision?: number; run?: Row }

suite('462b — guided flows (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  const ws = randomUUID();
  const owner = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await base.db.query(sql, p)).rows as Row[];
  const doc = (...ids: string[]) => ({ v: 1, start: ids[0], steps: ids.map((id) => ({ id, type: 'finish', text: id })) });
  const flow = async (document: unknown = doc('step01', 'step02'), workspace = ws) =>
    (await q(`INSERT INTO public.widget_flows (workspace_id, name, draft) VALUES ($1, 'Returns', $2) RETURNING id`, [workspace, JSON.stringify(document)]))[0].id as string;
  const publish = async (id: string, version = 1, workspace = ws) => (await q('SELECT public.widget_flow_publish($1, $2, $3, $4) AS a', [workspace, id, version, owner]))[0].a as Answer;
  const live = async (workspace = ws) => { const id = await flow(undefined, workspace); expect((await publish(id, 1, workspace)).result).toBe('published'); return id; };
  const start = async (id: string, visitor: string, over: { start?: string; revision?: number; outcome?: string; status?: string } = {}) => (await q(
    `SELECT public.widget_flow_start($1, $2, $3, $4, $5, 'fa', 'step01', '[]', $6, $7, NULL, 24) AS a`,
    [ws, visitor, id, over.revision ?? 1, over.start ?? randomUUID(), over.status ?? 'active', over.outcome ?? null]))[0].a as Answer;
  const advance = async (run: unknown, visitor: string, step: number | null, over: { action?: string; node?: string; to?: string; status?: string; outcome?: string } = {}) => (await q(
    `SELECT public.widget_flow_advance($1, $2, $3, $4, $5, $6, $7, '[{"step":"step01","choice":"choice1"}]', $8, $9, NULL) AS a`,
    [ws, visitor, run, over.action ?? randomUUID(), step, step === null ? null : over.node ?? 'step01', over.to ?? 'step01', over.status ?? 'active', over.outcome ?? null]))[0].a as Answer;

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `widget_flows_462b_${Date.now()}`);
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner462b@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner462b@example.test') ON CONFLICT DO NOTHING`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', 'w-462b', $2)`, [ws, owner]);
  }, 600_000);
  afterAll(async () => { await base?.drop(); });

  it('is the server\'s alone, tables and functions', async () => {
    for (const table of TABLES) {
      const [row] = await q(`SELECT relrowsecurity AS rls, has_table_privilege('service_role', c.oid, 'INSERT') AS server,
        has_table_privilege('anon', c.oid, 'SELECT') AS anon, has_table_privilege('authenticated', c.oid, 'SELECT') AS member
        FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${table}`]);
      expect(row, table).toEqual({ rls: true, server: true, anon: false, member: false });
    }
    expect(await q(`SELECT proname, has_function_privilege('service_role', oid, 'EXECUTE') AS server, has_function_privilege('anon', oid, 'EXECUTE') AS anon,
      has_function_privilege('authenticated', oid, 'EXECUTE') AS member FROM pg_proc WHERE proname = ANY($1) ORDER BY proname`, [FUNCTIONS]))
      .toEqual([...FUNCTIONS].sort().map((proname) => ({ proname, server: true, anon: false, member: false })));
  });

  it('publishes the draft the editor checked, once, and keeps every revision as it was', async () => {
    const id = await flow();
    const both = await Promise.all([publish(id), publish(id)]);
    expect(both).toEqual([{ result: 'published', revision: 1 }, { result: 'published', revision: 1 }]);
    await q('UPDATE public.widget_flows SET draft = $2, draft_version = 2 WHERE id = $1', [id, JSON.stringify(doc('step09'))]);
    expect(await publish(id, 1)).toEqual({ result: 'conflict' });
    expect(await publish(id, 2)).toEqual({ result: 'published', revision: 2 });
    expect(await publish(id, 2, randomUUID())).toEqual({ result: 'not_found' });
    expect(await q('SELECT revision, document, created_by FROM public.widget_flow_revisions WHERE flow_id = $1 ORDER BY revision', [id]))
      .toEqual([{ revision: 1, document: doc('step01', 'step02'), created_by: owner }, { revision: 2, document: doc('step09'), created_by: owner }]);
    await expect(q(`UPDATE public.widget_flow_revisions SET document = '{}' WHERE flow_id = $1`, [id])).rejects.toThrow(/widget_flow_revision_is_final/);
    await expect(q('DELETE FROM public.widget_flow_revisions WHERE flow_id = $1', [id])).rejects.toThrow(/widget_flow_revision_is_final/);
    // Its author goes with their account (413), the revision stays.
    await q('UPDATE public.widget_flow_revisions SET created_by = NULL WHERE flow_id = $1', [id]);
    await q('DELETE FROM public.widget_flows WHERE id = $1', [id]);
    expect(await q('SELECT 1 FROM public.widget_flow_revisions WHERE flow_id = $1', [id])).toEqual([]);
  });

  it('a workspace goes with its published flow, whichever of the two tables the purge comes to first', async () => {
    const [gone, id] = [randomUUID(), randomUUID()];
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Gone', $2, $3)`, [gone, `gone-${id.slice(0, 8)}`, owner]);
    await live(gone);
    // The revisions first: refused as a row something still points at, which the purge (408) comes back to.
    await expect(q('DELETE FROM public.widget_flow_revisions WHERE workspace_id = $1', [gone])).rejects.toMatchObject({ code: '23503' });
    await q('SELECT public.admin_purge_workspaces(ARRAY[$1]::uuid[])', [gone]);
    expect(await q('SELECT 1 FROM public.workspaces WHERE id = $1 UNION ALL SELECT 1 FROM public.widget_flow_revisions WHERE workspace_id = $1', [gone])).toEqual([]);
  });

  it('starts one run per visitor: a retry finds it, the same flow is taken up again, another takes its place', async () => {
    const [first, second] = [await live(), await live()];
    const key = randomUUID();
    const twice = await Promise.all([start(first, 'v1', { start: key }), start(first, 'v1', { start: key })]);
    expect(twice.map((a) => a.result).sort()).toEqual(['duplicate', 'started']);
    expect(twice[0].run!.id).toBe(twice[1].run!.id);
    expect(await start(first, 'v1')).toMatchObject({ result: 'resumed', run: { id: twice[0].run!.id } });
    const other = await start(second, 'v1');
    expect(other.result).toBe('started');
    expect(await q('SELECT status, outcome FROM public.widget_flow_runs WHERE id = $1', [twice[0].run!.id])).toEqual([{ status: 'ended', outcome: 'replaced' }]);
    // Another visitor's is their own; the same start_id too.
    expect(await start(first, 'v2', { start: key })).toMatchObject({ result: 'started' });
    // A day later a new one begins.
    await q(`UPDATE public.widget_flow_runs SET updated_at = now() - interval '25 hours' WHERE id = $1`, [other.run!.id]);
    expect((await start(second, 'v1')).result).toBe('started');
    expect(await q(`SELECT count(*)::int AS n FROM public.widget_flow_runs WHERE visitor_id = 'v1' AND status = 'active'`)).toEqual([{ n: 1 }]);
  });

  it('starts nothing that is not live now, and a flow that begins with the team has a move to settle', async () => {
    const id = await live();
    expect(await start(id, 'v3', { revision: 2 })).toEqual({ result: 'gone' });
    expect(await start(await flow(), 'v3')).toEqual({ result: 'gone' });
    await q(`UPDATE public.widget_flows SET status = 'paused' WHERE id = $1`, [id]);
    expect(await start(id, 'v3')).toEqual({ result: 'gone' });
    expect(await start(await live(), 'v3', { outcome: 'human', status: 'ended' })).toMatchObject({ result: 'started', run: { step: 1, settled_step: 0, status: 'ended' } });
  });

  it('moves once per step: two taps at once, a retry and a second tab never move it twice', async () => {
    const { run } = await start(await live(), 'v4');
    const taps = await Promise.all([advance(run!.id, 'v4', 0), advance(run!.id, 'v4', 0)]);
    expect(taps.map((a) => a.result).sort()).toEqual(['advanced', 'stale']);
    expect(taps.map((a) => a.run!.step)).toEqual([1, 1]);
    const action = randomUUID();
    expect(await advance(run!.id, 'v4', 1, { action, to: 'step02' })).toMatchObject({ result: 'advanced', run: { step: 2, node: 'step02' } });
    expect(await advance(run!.id, 'v4', 1, { action, to: 'step02' })).toMatchObject({ result: 'duplicate', run: { step: 2 } });
    // The right number on another step, and another visitor.
    expect((await advance(run!.id, 'v4', 2, { node: 'step01' })).result).toBe('stale');
    expect(await advance(run!.id, 'v5', 2)).toEqual({ result: 'not_found' });
    // A typed message goes from wherever it stands, and ends it.
    expect(await advance(run!.id, 'v4', null, { status: 'ended', outcome: 'message' })).toMatchObject({ result: 'advanced', run: { status: 'ended', outcome: 'message' } });
    expect((await advance(run!.id, 'v4', 3)).result).toBe('ended');
    await expect(advance((await start(await live(), 'v4')).run!.id, 'v4', 0, { status: 'ended' })).rejects.toThrow(/widget_flow_runs_ended_with/);
  });

  it('a run finishes on its revision while a newer one is live, and goes with its conversation, its flow and its workspace', async () => {
    const id = await live();
    const { run } = await start(id, 'v6');
    await q('UPDATE public.widget_flows SET draft = $2, draft_version = 2 WHERE id = $1', [id, JSON.stringify(doc('step09'))]);
    expect((await publish(id, 2)).revision).toBe(2);
    expect(await advance(run!.id, 'v6', 0)).toMatchObject({ result: 'advanced', run: { revision: 1 } });
    const conversation = (await q('INSERT INTO public.conversations (workspace_id) VALUES ($1) RETURNING id', [ws]))[0].id;
    await q('UPDATE public.widget_flow_runs SET conversation_id = $2 WHERE id = $1', [run!.id, conversation]);
    await q('DELETE FROM public.conversations WHERE id = $1', [conversation]);
    expect(await q('SELECT 1 FROM public.widget_flow_runs WHERE id = $1', [run!.id])).toEqual([]);

    const gone = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'G', 'g-462b', $2)`, [gone, owner]);
    const theirs = await live(gone);
    await q('DELETE FROM public.workspaces WHERE id = $1', [gone]);
    expect(await q('SELECT 1 FROM public.widget_flow_revisions WHERE flow_id = $1', [theirs])).toEqual([]);
  });

  it('drops the translations of a step that is in neither the draft nor what is live, and of a deleted flow', async () => {
    const id = await live();
    for (const step of ['step01', 'step02']) {
      await q(`INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, draft_text, draft_state, draft_origin, draft_source_hash)
        VALUES ($1, 'widget_flow', $2, 'text', 'de', 'x', 'reviewed', 'manual', repeat('a', 64))`, [ws, `${id}.${step}`]);
    }
    const left = async () => (await q(`SELECT item_id FROM public.workspace_content_translations WHERE kind = 'widget_flow' ORDER BY item_id`)).map((r) => String(r.item_id).split('.')[1]);
    await q('UPDATE public.widget_flows SET draft = $2, draft_version = 2 WHERE id = $1', [id, JSON.stringify(doc('step01'))]);
    expect(await left()).toEqual(['step01', 'step02']);
    await publish(id, 2);
    expect(await left()).toEqual(['step01']);
    await q('DELETE FROM public.widget_flows WHERE id = $1', [id]);
    expect(await left()).toEqual([]);
  });

  it('says how long runs are kept and deletes nothing, and names every table in a purge list', async () => {
    expect(await q(`SELECT policy_key, timestamp_column, hot_retention_days, enabled, workspace_overridable FROM public.data_retention_policies WHERE policy_key LIKE 'widget_flow%'`))
      .toEqual([{ policy_key: 'widget_flow_runs', timestamp_column: 'updated_at', hot_retention_days: 180, enabled: false, workspace_overridable: false }]);
    const [lists] = await q('SELECT public.admin_reset_settings_tables() AS settings, public.admin_reset_operational_tables() AS data');
    expect(lists.settings).toEqual(expect.arrayContaining(['widget_flows', 'widget_flow_revisions']));
    expect(lists.data).toContain('widget_flow_runs');
  });

  it('runs again without a change', async () => {
    const state = async () => ({
      flows: await q('SELECT count(*)::int AS n FROM public.widget_flows'),
      policies: await q('SELECT policy_key, enabled FROM public.data_retention_policies ORDER BY policy_key'),
      lists: await q('SELECT public.admin_reset_settings_tables() AS s, public.admin_reset_operational_tables() AS d'),
      triggers: await q(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = ANY($1::regclass[]) ORDER BY tgname`, [TABLES.map((t) => `public.${t}`)]),
      indexes: await q(`SELECT indexname FROM pg_indexes WHERE tablename = ANY($1) ORDER BY indexname`, [TABLES]),
    });
    const before = await state();
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect(await state()).toEqual(before);
  });
});
