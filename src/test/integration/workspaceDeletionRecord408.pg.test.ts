// @vitest-environment node
/**
 * 408 — a deleted workspace keeps the record of its deletion, on real
 * PostgreSQL built by the whole migration chain:
 *   - after admin_delete_workspace the workspace and its rows are gone, its
 *     workspace_deletion_jobs row stays, for the worker to mark completed;
 *   - deleting the owner's account keeps it too;
 *   - EXECUTE stays with service_role, and the file can run again.
 *
 * Skipped without TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('408 — the record of a workspace deletion', () => {
  let chain: FullChainDatabase;
  let actor = '';
  const q = async (sql: string, p: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, p)).rows as Row[];

  async function makeUser(admin = false): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [id, `u-${id.slice(0, 8)}@test.local`]);
    if (admin) await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [id]);
    return id;
  }
  /** A workspace with one contact, its deletion requested. */
  async function makeDeletingWorkspace(owner: string): Promise<{ id: string; jobId: string }> {
    const id = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.contacts (workspace_id, name) VALUES ($1, 'c')`, [id]);
    const [r] = await q(`SELECT public.enqueue_workspace_deletion($1, $2) AS r`, [id, actor]);
    const res = r.r as { ok: boolean; job: { id: string } };
    expect(res.ok).toBe(true);
    return { id, jobId: res.job.id };
  }

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `wsdeletion408_${Date.now()}`);
    actor = await makeUser(true);
  }, 600_000);
  afterAll(async () => { await chain?.drop(); });

  it('stays after the purge, and only it', async () => {
    const other = await makeDeletingWorkspace(await makeUser());
    const ws = await makeDeletingWorkspace(await makeUser());
    await q(`SELECT public.admin_delete_workspace($1, $2)`, [actor, ws.id]);

    expect(await q(`SELECT 1 FROM public.workspaces WHERE id = $1`, [ws.id])).toEqual([]);
    expect(await q(`SELECT 1 FROM public.contacts WHERE workspace_id = $1`, [ws.id])).toEqual([]);
    expect(await q(`SELECT id, workspace_name, requested_by FROM public.workspace_deletion_jobs WHERE workspace_id = $1`, [ws.id]))
      .toEqual([{ id: ws.jobId, workspace_name: 'Acme', requested_by: actor }]);
    expect(await q(`SELECT id FROM public.workspaces WHERE id = $1`, [other.id])).toEqual([{ id: other.id }]);
  });

  it('stays when the owner\'s account goes with the workspace', async () => {
    const owner = await makeUser();
    const ws = await makeDeletingWorkspace(owner);
    await q(`SELECT public.admin_delete_user($1, $2)`, [actor, owner]);
    expect(await q(`SELECT 1 FROM public.workspaces WHERE id = $1`, [ws.id])).toEqual([]);
    expect(await q(`SELECT id FROM public.workspace_deletion_jobs WHERE workspace_id = $1`, [ws.id])).toEqual([{ id: ws.jobId }]);
  });

  it('runs again, and only service_role may execute it', async () => {
    await applyMigrationSql(chain.db, readFileSync('database/migrations/408_workspace_deletion_record_kept.sql', 'utf8'));
    const [g] = await q(
      `SELECT has_function_privilege('service_role', f, 'EXECUTE') AS service, has_function_privilege('anon', f, 'EXECUTE') AS anon,
              has_function_privilege('authenticated', f, 'EXECUTE') AS authed
         FROM (SELECT 'public.admin_purge_workspaces_core(uuid[])'::regprocedure::oid AS f) x`);
    expect(g).toEqual({ service: true, anon: false, authed: false });
  });
});
