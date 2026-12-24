// @vitest-environment node
/**
 * Migrations 411 to 411h and the invitation cutover files 080 and 081, on a
 * database built by the whole chain: drills are recorded, the SEO deletes
 * have their indexes, retention policies name what exists, a deleted person
 * leaves the verification tables, expired rows go once a day, an
 * invitation's newest link stays valid, who may delete an invitation, a
 * retried deletion gets its retries back, and platform-wide flags and
 * translations are a platform admin's to write.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';
import type { ServerConfig } from '../../../server/config';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;

let chain: FullChainDatabase;
const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
const fails = async (sql: string, p: unknown[] = []) => q(sql, p).then(() => null, (e: Error) => e.message);

/** The RPC half of the service client, on this database. */
const failing = new Set<string>();
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (fn: string, args: Row = {}) => {
      if (failing.has(fn)) return { data: null, error: { message: 'statement timeout' } };
      const names = Object.keys(args);
      try {
        const row = await one(`SELECT public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) AS r`, names.map((n) => args[n]));
        return { data: row.r, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
  }),
}));

async function person(prefix: string): Promise<string> {
  const id = randomUUID();
  await q('INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)', [id, `${prefix}-${id.slice(0, 8)}@example.test`, prefix]);
  return id;
}

suite('411 — database upkeep', () => {
  let owner = '';
  let admin = '';
  let ws = '';
  let department = '';

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `upkeep411_${Date.now()}`);
    owner = await person('owner');
    admin = await person('admin');
    ws = String((await one(`INSERT INTO public.workspaces (name, slug, owner_id) VALUES ('W', $1, $2) RETURNING id`, [`w-${randomUUID().slice(0, 8)}`, owner])).id);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'admin') ON CONFLICT DO NOTHING`, [ws, owner, admin]);
    await q(`SELECT public.set_workspace_seat_entitlement_mode(_mode := 'self_host_unlimited', _source := 'test_bootstrap')`);
    department = String((await one(`INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, 'Support') RETURNING id`, [ws])).id);
  }, 300_000);
  afterAll(async () => { await chain?.drop(); }, 60_000);

  it('every file runs a second time and changes nothing', async () => {
    const dir = resolve(process.cwd(), 'database/migrations');
    await q(`UPDATE public.verification_purpose_settings SET admin_enabled = false WHERE purpose = 'signup_email'`);
    const settings = () => q(`SELECT purpose, admin_enabled, revision FROM public.verification_purpose_settings ORDER BY 1`);
    const before = await settings();
    for (const file of readdirSync(dir).filter((f) => /^411/.test(f)).sort()) {
      await applyMigrationSql(chain.db, readFileSync(resolve(dir, file), 'utf8'));
    }
    // A switch the Super Admin turned off since stays off.
    expect(await settings()).toEqual(before);
    await q(`UPDATE public.verification_purpose_settings SET admin_enabled = true WHERE purpose = 'signup_email'`);
  });

  it('a restore drill is recorded, and credentials are still refused in it', async () => {
    const drill = (notes: string) => fails(
      `INSERT INTO public.backup_restore_drills (drill_kind, environment, status, notes) VALUES ('full_restore', 'test', 'passed', $1)`, [notes]);
    expect(await drill('restored in 4 minutes')).toBeNull();
    expect(await drill('postgresql://user:pass@db/x')).toMatch(/backup_metadata_contains_credentials/);
    expect(await fails(`INSERT INTO public.backup_restore_drills (drill_kind, environment, findings) VALUES ('pitr', 'test', '{"a":"password=x"}')`))
      .toMatch(/backup_metadata_contains_credentials/);
  });

  it('every reference to a deleted SEO row has an index that starts with its column', async () => {
    const missing = await q(`
      SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
        FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1
         AND c.confrelid::regclass::text IN ('seo_urls', 'seo_crawls', 'seo_crawl_observations')
         AND c.conrelid::regclass::text IN ('seo_link_edges', 'seo_crawl_url_membership', 'seo_urls')
         AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1])
       ORDER BY 1, 2`);
    expect(missing).toEqual([]);
  });

  it('every retention policy names a table and a time column that exist', async () => {
    const broken = await q(`
      SELECT policy_key FROM public.data_retention_policies p
       WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c
                          WHERE c.table_schema = 'public' AND c.table_name = p.table_name AND c.column_name = p.timestamp_column)`);
    expect(broken).toEqual([]);
    expect((await one(`SELECT timestamp_column AS c FROM public.data_retention_policies WHERE policy_key = 'business_metrics_hourly'`)).c).toBe('bucket_hour');
  });

  /** A challenge with a proof, an attempt and a replay row. */
  async function challenge(subject: string, expires: string, status = 'provider_accepted'): Promise<string> {
    const { id } = await one(`
      INSERT INTO public.verification_challenges (handle, purpose, channel, subject_kind, subject_ref, subject_ref_hash, destination_normalized,
        destination_hash, locale, status, key_version, code_digest, max_attempts, max_sends, resend_cooldown_seconds, expires_at, idempotency_key)
      VALUES ($1, 'signup_email', 'email', 'user', $2, 'subject-hash', 'someone@example.test', 'destination-hash', 'en', $3, 1, $4, 5, 5, 60, now() + $5::interval, $1)
      RETURNING id`, [randomUUID(), subject, status, 'a'.repeat(64), expires]);
    await q(`
      INSERT INTO public.verification_proofs (challenge_id, proof_hash, proof_key_version, purpose, channel, subject_kind, subject_ref, subject_ref_hash,
        destination_normalized, destination_hash, destination_hash_key_version, expires_at)
      VALUES ($1, $2, 1, 'signup_email', 'email', 'user', $3, 'subject-hash', 'someone@example.test', 'destination-hash', 1, now() + interval '5 minutes')`,
    [id, `v1:${randomUUID().replace(/-/g, '').repeat(2)}`, subject]);
    return String(id);
  }

  it('a deleted person leaves the verification tables; what remains still counts for the sending limits', async () => {
    const [gone, stays] = [await person('gone'), await person('stays')];
    const live = await challenge(gone, '5 minutes');
    const done = await challenge(gone, '5 minutes', 'verified');
    const other = await challenge(stays, '5 minutes');
    await q(`DELETE FROM public.profiles WHERE id = $1`, [gone]);

    const row = (table: string, col: string, id: string) => one(
      `SELECT subject_ref, destination_normalized, destination_hash, status FROM public.${table} WHERE ${col} = $1`, [id]);
    expect(await row('verification_challenges', 'id', live)).toEqual({ subject_ref: null, destination_normalized: '', destination_hash: 'destination-hash', status: 'revoked' });
    expect(await row('verification_challenges', 'id', done)).toMatchObject({ subject_ref: null, destination_normalized: '', status: 'verified' });
    expect(await row('verification_proofs', 'challenge_id', live)).toMatchObject({ subject_ref: null, destination_normalized: '', status: 'revoked' });
    expect(await row('verification_challenges', 'id', other)).toMatchObject({ subject_ref: stays, destination_normalized: 'someone@example.test', status: 'provider_accepted' });
  });

  it('once a day the expired rows go, and one failing step does not stop the others', async () => {
    const { runExpiredRowsCleanupOnce } = await import('../../../server/services/expiredRowsCleanup.js');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = await person('visitor');
    const old = await challenge(user, '-8 days');
    const recent = await challenge(user, '-6 days');
    const session = (days: number) => one(
      `INSERT INTO public.auth_sessions (user_id, email, token_hash, expires_at) VALUES ($1, 'v@example.test', $2, now() + make_interval(days => $3)) RETURNING id`, [user, randomUUID(), days]);
    const [ended, open] = [await session(-2), await session(5)];

    failing.add('cleanup_expired_widget_identity');
    const pass = await runExpiredRowsCleanupOnce({} as ServerConfig);
    failing.clear();
    expect(pass).toEqual({ deleted: { gv_purge_expired_challenges: 1 }, failed: ['cleanup_expired_widget_identity'] });

    const left = await q(`SELECT id FROM public.verification_challenges WHERE id = ANY($1)`, [[old, recent]]);
    expect(left.map((r) => r.id)).toEqual([recent]);
    expect(await q(`SELECT 1 FROM public.verification_proofs WHERE challenge_id = $1`, [old])).toEqual([]);
    expect((await q(`SELECT id FROM public.auth_sessions WHERE user_id = $1`, [user])).map((r) => r.id)).toEqual([open.id]);
    expect(ended.id).toBeTruthy();
    expect(await runExpiredRowsCleanupOnce({} as ServerConfig)).toEqual({ deleted: {}, failed: [] });
  });

  async function invite(actor: string, role: string, phone: string | null = null): Promise<string> {
    const n = randomUUID().slice(0, 8);
    const memberType = role === 'admin' ? 'staff' : 'customer_facing';
    const r = await one(`
      SELECT public.create_workspace_invitation_v2($1, $2, 'First', 'Last', $3, $4, $5, $6::workspace_role, now() + interval '7 days', $10,
        $7, 'abcd', now() + interval '7 days', $8, $9, 'dh', 'dh') AS r`,
    [ws, actor, `${n}@example.test`, phone, memberType, role, `h-${n}`, `e-${n}`, `s-${n}`, memberType === 'staff' ? [] : [department]]);
    const id = (r.r as { invitation_id?: string; id?: string }).invitation_id ?? (r.r as { id: string }).id;
    return String(id);
  }

  it('a delayed invitation mail never replaces a newer one\'s link', async () => {
    const inv = await invite(owner, 'agent');
    const first = String((await one(`SELECT id FROM public.workspace_invitation_jobs WHERE invitation_id = $1 AND channel = 'email'`, [inv])).id);
    await q(`SELECT public.resend_invitation_email_v2($1, $2, $3, 'dh')`, [inv, owner, `r-${inv}`]);
    const second = String((await one(`SELECT id FROM public.workspace_invitation_jobs WHERE invitation_id = $1 AND channel = 'email' AND id <> $2`, [inv, first])).id);
    const prepare = async (job: string, hash: string) => {
      const claim = randomUUID();
      await q(`UPDATE public.workspace_invitation_jobs SET status = 'claimed', claim_token = $2, claim_expires_at = now() + interval '1 minute' WHERE id = $1`, [job, claim]);
      return (await one(`SELECT public.wi_prepare_invitation_job($1, $2, $3, 'abcd', now() + interval '1 day', 1) AS r`, [job, claim, hash])).r;
    };
    expect(await prepare(second, `newer-${inv}`)).toMatchObject({ cancelled: false });
    expect(await prepare(first, `older-${inv}`)).toEqual({ cancelled: true });
    // The newer mail may itself be prepared again (a retry).
    expect(await prepare(second, `newer-${inv}`)).toMatchObject({ cancelled: false });
    const live = await q(`SELECT token_hash FROM public.workspace_invitation_tokens WHERE invitation_id = $1 AND purpose = 'email_claim' AND revoked_at IS NULL`, [inv]);
    expect(live).toEqual([{ token_hash: `newer-${inv}` }]);
    expect((await one(`SELECT status FROM public.workspace_invitation_jobs WHERE id = $1`, [first])).status).toBe('cancelled');
  });

  it('deleting an invitation follows the role rule of its other actions', async () => {
    const [toAdmin, toAgent] = [await invite(owner, 'admin'), await invite(owner, 'agent')];
    const del = (inv: string, actor: string) => fails('SELECT public.wi_delete_invitation($1, $2)', [inv, actor]);
    expect(await del(toAdmin, admin)).toMatch(/FORBIDDEN/);
    expect(await del(toAgent, admin)).toBeNull();
    expect(await del(toAdmin, owner)).toBeNull();
  });

  it('a deletion job retried by hand starts its automatic retries again', async () => {
    await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [admin]);
    const doomed = await person('doomed');
    const wsJob = String((await one(`INSERT INTO public.workspace_deletion_jobs (workspace_id, workspace_slug, workspace_name, requested_by, status, attempt_count)
      VALUES ($1, 'w', 'W', $2, 'failed', 5) RETURNING id`, [ws, owner])).id);
    const userJob = String((await one(`INSERT INTO public.user_deletion_jobs (user_id, requested_by, status, attempt_count)
      VALUES ($1, $2, 'failed', 5) RETURNING id`, [doomed, owner])).id);
    for (const [table, fn, id] of [['workspace_deletion_jobs', 'retry_workspace_deletion_job', wsJob], ['user_deletion_jobs', 'retry_user_deletion_job', userJob]]) {
      expect((await one(`SELECT public.${fn}($1, $2) AS r`, [id, admin])).r).toMatchObject({ ok: true });
      expect(await one(`SELECT attempt_count, next_retry_at, retried_by FROM public.${table} WHERE id = $1`, [id]))
        .toEqual({ attempt_count: 0, next_retry_at: null, retried_by: admin });
      await q(`DELETE FROM public.${table} WHERE id = $1`, [id]);
    }
    await q(`DELETE FROM public.user_roles WHERE user_id = $1`, [admin]);
  });

  it('platform-wide flags and translations are a platform admin\'s to write; a workspace\'s stay its own', async () => {
    const platformAdmin = await person('platform');
    await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [platformAdmin]);
    /** What `who` may do as the role a browser session has. */
    const as = async (who: string, sql: string, p: unknown[]) => {
      await q('BEGIN');
      try {
        await q('GRANT USAGE ON SCHEMA public TO authenticated; GRANT ALL ON public.feature_flags, public.translations TO authenticated');
        await q(`SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`, [JSON.stringify({ sub: who }), who]);
        await q('SET LOCAL ROLE authenticated');
        return (await chain.db.query(sql, p)).rowCount;
      } catch (e) {
        return (e as Error).message;
      } finally {
        await q('ROLLBACK');
      }
    };
    const flag = `INSERT INTO public.feature_flags (key, enabled, workspace_id) VALUES ('k411', true, $1)`;
    const text = `INSERT INTO public.translations (locale, namespace, key, value, workspace_id) VALUES ('en', 'n', 'k411', 'v', $1)`;
    for (const sql of [flag, text]) {
      expect(await as(admin, sql, [ws])).toBe(1);
      expect(await as(admin, sql, [null])).toMatch(/row-level security/);
      expect(await as(platformAdmin, sql, [null])).toBe(1);
      expect(await as(platformAdmin, sql, [ws])).toMatch(/row-level security/);
    }
    expect(await as(admin, `UPDATE public.feature_flags SET enabled = NOT enabled WHERE workspace_id IS NULL`, [])).toBe(0);
  });

  // Last: these two change the table for good.
  it('the invitation cutover files run in order on real rows, twice, and invitations still work after them', async () => {
    const run = async (file: string) => applyMigrationSql(chain.db, readFileSync(resolve(process.cwd(), 'database/cutover', file), 'utf8'));
    await q(`INSERT INTO public.workspace_invitations (workspace_id, role, created_by, expires_at) VALUES ($1, 'agent', $2, now() + interval '1 day')`, [ws, owner]);
    const noPhone = await invite(owner, 'agent');
    const legacy = () => one(`SELECT status, revoked_reason FROM public.workspace_invitations WHERE invitation_flow_version = 1`);

    await run('080_workspace_invitations_v51_fence.sql');
    await run('080_workspace_invitations_v51_fence.sql');
    expect(await legacy()).toEqual({ status: 'revoked', revoked_reason: 'legacy_fence' });
    expect((await one('SELECT count(*)::int AS n FROM public.workspace_invitations WHERE token IS NOT NULL')).n).toBe(0);

    await run('081_workspace_invitations_v51_contract.sql');
    await run('081_workspace_invitations_v51_contract.sql');
    expect((await one(`SELECT status FROM public.workspace_invitations WHERE id = $1`, [noPhone])).status).toBe('pending');
    const again = await invite(owner, 'agent', '+905321234567');
    expect((await one(`SELECT status, invited_phone_e164 AS phone FROM public.workspace_invitations WHERE id = $1`, [again])))
      .toEqual({ status: 'pending', phone: '+905321234567' });
    expect(await fails(`UPDATE public.workspace_invitations SET invited_phone_e164 = '12' WHERE id = $1`, [again])).toMatch(/v2_required_chk/);
  });
});
