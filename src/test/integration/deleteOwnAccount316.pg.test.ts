// @vitest-environment node
/**
 * 316 — a person deletes their own account, whole or not at all, on real
 * PostgreSQL built by the whole migration chain.
 *
 *   - someone who joined by an invitation (a consent row and member details,
 *     both held by RESTRICT foreign keys) is deleted, with their sessions,
 *     push devices, credentials and membership;
 *   - what they handled stays with the workspace, unattributed;
 *   - so do the saved replies they wrote (316b), and the audit log keeps every
 *     row of theirs as it was written, on both deletion paths;
 *   - their files are left to the deletion worker by a job of their own
 *     (317c), written in the same transaction;
 *   - an owner and the last platform admin are refused, nothing changed;
 *   - a deletion that fails half way leaves every row as it was;
 *   - their open chats, and only those, are released to routing in every
 *     workspace they were in, which the answer names (413), on both paths;
 *   - after a person's own deletion the audit log and the security events keep
 *     their rows without the network address, and the events without the e-mail
 *     address (413);
 *   - a row of the audit log may name nobody (413b);
 *   - admin_delete_user goes through the same definition and answers as before;
 *   - the grants, and a second run of the file.
 *
 * Its own database (CREATE DATABASE on the TEST_DATABASE_URL server).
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

suite('316 — delete_own_account', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, p: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []): Promise<Row> => (await q(sql, p))[0];
  const count = async (table: string, column: string, id: string): Promise<number> =>
    Number((await one(`SELECT count(*) AS n FROM public.${table} WHERE ${column} = $1`, [id])).n);

  async function makeUser(admin = false): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [id, `u-${id.slice(0, 8)}@test.local`]);
    if (admin) await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [id]);
    return id;
  }
  async function makeWorkspace(owner: string): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    return id;
  }
  async function policy(kind: string): Promise<{ id: string; hash: string }> {
    const found = await one(`SELECT id, content_hash FROM public.legal_policy_versions WHERE policy_type = $1 LIMIT 1`, [kind]);
    return { id: String(found.id), hash: String(found.content_hash) };
  }
  /** A member as the invitation functions leave one: membership, details, consent. */
  async function joinByInvitation(workspace: string, owner: string, user: string): Promise<void> {
    const invitation = String((await one(
      `INSERT INTO public.workspace_invitations (workspace_id, created_by, status, accepted_by, accepted_at)
       VALUES ($1, $2, 'accepted', $3, now()) RETURNING id`, [workspace, owner, user])).id);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'agent')`, [workspace, user]);
    await q(
      `INSERT INTO public.workspace_member_details (workspace_id, user_id, first_name, last_name, work_email_normalized, member_type, invited_by, invitation_id)
       VALUES ($1, $2, 'Op', 'Er', $3, 'customer_facing', $4, $5)`, [workspace, user, `op-${user}@test.local`, owner, invitation]);
    const [terms, privacy] = [await policy('terms'), await policy('privacy')];
    await q(
      `INSERT INTO public.workspace_invitation_consents
         (user_id, workspace_id, invitation_id, terms_version_id, terms_content_hash, privacy_version_id, privacy_content_hash, acceptance_method)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'email_claim')`,
      [user, workspace, invitation, terms.id, terms.hash, privacy.id, privacy.hash]);
    await q(`INSERT INTO public.user_credentials (user_id) VALUES ($1)`, [user]);
    await q(`INSERT INTO public.auth_sessions (token_hash, user_id, email, expires_at) VALUES ($1, $2, 'x@test.local', now() + interval '1 day')`,
      [`h-${user}`, user]);
    await q(`INSERT INTO public.mobile_push_devices (user_id, platform, device_id, workspace_id, push_token) VALUES ($1, 'ios', $2, $3, $4)`,
      [user, `dev-${user}`, workspace, `tok-${user}`]);
  }
  const OWN: Array<[string, string]> = [
    ['profiles', 'id'], ['user_credentials', 'user_id'], ['auth_sessions', 'user_id'], ['mobile_push_devices', 'user_id'],
    ['workspace_members', 'user_id'], ['workspace_member_details', 'user_id'], ['workspace_invitation_consents', 'user_id'],
  ];
  async function asService<T>(fn: () => Promise<T>): Promise<T> {
    await q('BEGIN');
    try {
      await q('SET LOCAL ROLE service_role');
      const r = await fn();
      await q('COMMIT');
      return r;
    } catch (err) {
      await q('ROLLBACK');
      throw err;
    }
  }
  const deleteOwn = async (user: string): Promise<Row> =>
    (await asService(() => one(`SELECT public.delete_own_account($1) AS r`, [user]))).r as Row;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `deleteownaccount316_${Date.now()}`);
  }, 600_000);

  afterAll(async () => { await chain?.drop(); });

  it('someone who joined by an invitation goes, with everything of their own', async () => {
    const owner = await makeUser();
    const workspace = await makeWorkspace(owner);
    const member = await makeUser();
    await joinByInvitation(workspace, owner, member);
    const conversation = String((await one(
      `INSERT INTO public.conversations (workspace_id, assigned_to, status) VALUES ($1, $2, 'open') RETURNING id`, [workspace, member])).id);
    await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'agent', 'hello')`, [conversation]);

    expect(await deleteOwn(member)).toMatchObject({ ok: true, deleted_user_id: member });

    for (const [table, column] of OWN) expect(await count(table, column, member), table).toBe(0);
    expect(await one(`SELECT assigned_to, status FROM public.conversations WHERE id = $1`, [conversation])).toEqual({ assigned_to: null, status: 'open' });
    expect(await count('conversation_messages', 'conversation_id', conversation)).toBe(1);
    expect(await count('workspaces', 'id', workspace)).toBe(1);
    expect(await count('profiles', 'id', owner)).toBe(1);
  });

  it.each(['their own account', 'a Super Admin'])('deleted by %s: the replies they wrote stay with the team, and the audit log keeps what they did', async (by) => {
    const owner = await makeUser();
    const workspace = await makeWorkspace(owner);
    const member = await makeUser();
    await joinByInvitation(workspace, owner, member);
    const reply = String((await one(
      `INSERT INTO public.canned_responses (workspace_id, created_by, locale, shortcut, title, body)
       VALUES ($1, $2, 'en', 'hours', 'Opening hours', 'Nine to five') RETURNING id`, [workspace, member])).id);
    const act = async (scope: string | null): Promise<Row> => one(
      `INSERT INTO public.audit_logs (workspace_id, user_id, action, entity_type, new_value, ip_address)
       VALUES ($1, $2, 'member.role_changed', 'workspace_member', '{"role": "admin"}', '192.0.2.7') RETURNING *`, [scope, member]);
    const audits = [await act(workspace), await act(null)];

    if (by === 'a Super Admin') {
      const admin = await makeUser(true);
      await asService(() => q(`SELECT public.admin_delete_user($1, $2)`, [admin, member]));
    } else {
      expect(await deleteOwn(member)).toMatchObject({ ok: true });
    }

    expect(await count('profiles', 'id', member)).toBe(0);
    // Shared with the whole workspace: the reply stays, without an author.
    expect(await one(`SELECT workspace_id, created_by, body, is_active FROM public.canned_responses WHERE id = $1`, [reply]))
      .toEqual({ workspace_id: workspace, created_by: null, body: 'Nine to five', is_active: true });
    // A record of who acted: only a person's own deletion takes the network
    // address out of it, as the privacy page says.
    const kept = by === 'a Super Admin' ? {} : { ip_address: null };
    for (const row of audits) expect(await one(`SELECT * FROM public.audit_logs WHERE id = $1`, [row.id])).toEqual({ ...row, ...kept });
  });

  it('the security events keep their rows without what names the person', async () => {
    const [member, other] = [await makeUser(), await makeUser()];
    const email = String((await one(`SELECT email FROM public.profiles WHERE id = $1`, [member])).email);
    const event = async (type: string, user: string | null, mail: string | null, metadata: unknown): Promise<string> => String((await one(
      `INSERT INTO public.security_events (event_type, user_id, user_email, metadata, ip_address) VALUES ($1, $2, $3, $4, '192.0.2.7') RETURNING id`,
      [type, user, mail, JSON.stringify(metadata)])).id);
    const theirs = await event('login_success', member, email, { userId: member, email, client: 'web' });
    const failed = await event('login_failed', null, email.toUpperCase(), { email });
    const elses = await event('login_success', other, 'x@test.local', { userId: other });
    const read = (id: string) => one(`SELECT event_type, user_id, user_email, metadata, ip_address FROM public.security_events WHERE id = $1`, [id]);

    expect(await deleteOwn(member)).toMatchObject({ ok: true });
    expect(await read(theirs)).toEqual({ event_type: 'login_success', user_id: null, user_email: null, metadata: { client: 'web' }, ip_address: null });
    expect(await read(failed)).toEqual({ event_type: 'login_failed', user_id: null, user_email: null, metadata: {}, ip_address: '192.0.2.7' });
    expect(await read(elses)).toEqual({ event_type: 'login_success', user_id: other, user_email: 'x@test.local', metadata: { userId: other }, ip_address: '192.0.2.7' });
  });

  it.each(['their own account', 'a Super Admin'])('deleted by %s: their open chats are released in every workspace they were in, and the answer says which', async (by) => {
    const member = await makeUser();
    const spaces: string[] = [];
    for (let i = 0; i < 2; i++) {
      const owner = await makeUser();
      spaces.push(await makeWorkspace(owner));
      await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'agent')`, [spaces[i], member]);
    }
    const chat = async (status: string): Promise<string> => String((await one(
      `INSERT INTO public.conversations (workspace_id, assigned_to, status) VALUES ($1, $2, $3) RETURNING id`, [spaces[0], member, status])).id);
    const [open, pending, closed] = [await chat('open'), await chat('pending'), await chat('closed')];

    const admin = await makeUser(true);
    const answer = by === 'a Super Admin'
      ? (await asService(() => one(`SELECT public.admin_delete_user($1, $2) AS r`, [admin, member]))).r as Row
      : await deleteOwn(member);

    const left = answer.workspaces_left as Array<{ workspace_id: string; released_conversation_ids: string[] }>;
    expect(left.map((w) => w.workspace_id)).toEqual([...spaces].sort());
    const released = new Map(left.map((w) => [w.workspace_id, [...w.released_conversation_ids].sort()]));
    expect(released.get(spaces[0])).toEqual([open, pending].sort());
    expect(released.get(spaces[1])).toEqual([]);
    expect(await q(`SELECT assigned_to FROM public.conversations WHERE id = ANY ($1)`, [[open, pending, closed]]))
      .toEqual([{ assigned_to: null }, { assigned_to: null }, { assigned_to: null }]);
  });

  it('waits for the routing of their workspaces before it holds their row', async () => {
    const owner = await makeUser();
    const workspace = await makeWorkspace(owner);
    const member = await makeUser();
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'agent')`, [workspace, member]);
    const { Client } = await import('pg');
    const routing = new Client({ connectionString: chain.url });
    await routing.connect();
    try {
      await routing.query('BEGIN');
      await routing.query(`SELECT pg_advisory_xact_lock(hashtextextended('chat_route_claim:' || $1, 0))`, [workspace]);
      const deleting = deleteOwn(member);
      for (let i = 0; i < 100; i++) {
        const { n } = (await routing.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`)).rows[0] as { n: number };
        if (n) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      // Routing names them on a chat: its key check needs their row.
      await routing.query(`SET LOCAL lock_timeout = '3s'`);
      const chat = (await routing.query(
        `INSERT INTO public.conversations (workspace_id, assigned_to, status) VALUES ($1, $2, 'open') RETURNING id`, [workspace, member])).rows[0] as { id: string };
      await routing.query('COMMIT');
      expect(await deleting).toMatchObject({ ok: true, workspaces_left: [{ workspace_id: workspace, released_conversation_ids: [chat.id] }] });
    } finally {
      await routing.end();
    }
  });

  it('the audit log takes a row about something no person did', async () => {
    const workspace = await makeWorkspace(await makeUser());
    await expect(q(`INSERT INTO public.audit_logs (workspace_id, user_id, action, entity_type) VALUES ($1, NULL, 'commerce.connection.disconnected', 'commerce_connection')`, [workspace]))
      .resolves.toEqual([]);
  });

  const jobs = async (user: string): Promise<Row[]> => q(
    `SELECT user_id, user_email, requested_by, status, workspace_ids, next_retry_at FROM public.user_deletion_jobs WHERE user_id = $1`, [user]);

  it('leaves their files (users/<id>/ in storage) to the deletion worker, which can claim the job at once', async () => {
    await q(`DELETE FROM public.user_deletion_jobs`); // the earlier tests'
    const owner = await makeUser();
    const member = await makeUser();
    await joinByInvitation(await makeWorkspace(owner), owner, member);

    expect(await deleteOwn(member)).toMatchObject({ ok: true });

    // Their id is what names the files; their address leaves with the account.
    expect(await jobs(member)).toEqual([{
      user_id: member, user_email: null, requested_by: member, status: 'purging_user', workspace_ids: [], next_retry_at: null,
    }]);
    const claimed = (await asService(() => one(`SELECT public.claim_user_deletion_job('w1', 60) AS r`))).r as { job: Row };
    expect(claimed.job).toMatchObject({ user_id: member, status: 'purging_user' });
  });

  it('waits for an upload of theirs that is still running', async () => {
    const member = await makeUser();
    await q(
      `INSERT INTO public.owner_write_leases (owner_kind, owner_id, purpose, lease_expires_at)
       VALUES ('user', $1, 'upload', now() + interval '2 minutes')`, [member]);
    expect(await deleteOwn(member)).toMatchObject({ ok: true });
    // The lease's end, and writerLease.ts's ten minutes after it.
    const { wait } = await one(
      `SELECT extract(epoch FROM next_retry_at - now())::int AS wait FROM public.user_deletion_jobs WHERE user_id = $1`, [member]);
    expect(Number(wait)).toBeGreaterThan(11 * 60);
    expect(Number(wait)).toBeLessThanOrEqual(12 * 60);
  });

  it("a deletion a Super Admin already asked for keeps its own job, and a refused one writes none", async () => {
    const admin = await makeUser(true);
    await makeUser(true);
    const member = await makeUser();
    await asService(() => q(`SELECT public.enqueue_user_deletion($1, $2)`, [member, admin]));
    expect(await deleteOwn(member)).toMatchObject({ ok: true });
    expect(await jobs(member)).toEqual([expect.objectContaining({ requested_by: admin, status: 'collecting_workspaces' })]);

    const owner = await makeUser();
    await makeWorkspace(owner);
    expect(await deleteOwn(owner)).toEqual({ ok: false, error: 'owns_workspaces' });
    expect(await jobs(owner)).toEqual([]);
  });

  it('refuses an owner, the last platform admin and an unknown account, and changes nothing', async () => {
    const owner = await makeUser();
    const other = await makeWorkspace(owner);
    const both = await makeUser();
    await joinByInvitation(other, owner, both);
    await makeWorkspace(both);
    expect(await deleteOwn(both)).toEqual({ ok: false, error: 'owns_workspaces' });
    for (const [table, column] of OWN) expect(await count(table, column, both), table).toBeGreaterThan(0);

    await q(`DELETE FROM public.user_roles WHERE role = 'admin'`);
    const admin = await makeUser(true);
    expect(await deleteOwn(admin)).toEqual({ ok: false, error: 'last_platform_admin' });
    expect(await count('profiles', 'id', admin)).toBe(1);
    await makeUser(true);
    expect(await deleteOwn(admin)).toMatchObject({ ok: true });

    expect(await deleteOwn(randomUUID())).toEqual({ ok: false, error: 'user_not_found' });
  });

  it('a deletion that fails half way leaves every row as it was', async () => {
    const owner = await makeUser();
    const workspace = await makeWorkspace(owner);
    const member = await makeUser();
    await joinByInvitation(workspace, owner, member);
    await q(`CREATE FUNCTION public.test_refuse_profile_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$`);
    await q(`CREATE TRIGGER test_refuse BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.test_refuse_profile_delete()`);
    try {
      await expect(deleteOwn(member)).rejects.toThrow(/refused for the test/);
    } finally {
      await q(`DROP TRIGGER test_refuse ON public.profiles`);
      await q(`DROP FUNCTION public.test_refuse_profile_delete()`);
    }
    for (const [table, column] of OWN) expect(await count(table, column, member), table).toBe(1);
  });

  it('admin_delete_user deletes the same rows and answers with the same fields', async () => {
    const admin = await makeUser(true);
    const owner = await makeUser();
    const workspace = await makeWorkspace(owner);
    const member = await makeUser();
    await joinByInvitation(workspace, owner, member);
    await makeWorkspace(member);
    const r = (await asService(() => one(`SELECT public.admin_delete_user($1, $2) AS r`, [admin, member]))).r as Row;
    expect(Object.keys(r).sort()).toEqual([
      'accounts_kept', 'deleted_user_id', 'references_cleared', 'rows_deleted', 'statements_executed', 'workspaces_deleted', 'workspaces_left',
    ]);
    expect(r).toMatchObject({ deleted_user_id: member, workspaces_deleted: 1 });
    for (const [table, column] of OWN) expect(await count(table, column, member), table).toBe(0);
  });

  it('is service_role only, the shared part internal, and a second run changes nothing', async () => {
    const acl = async (sig: string) => one(
      `SELECT has_function_privilege('anon', $1, 'EXECUTE') AS anon,
              has_function_privilege('authenticated', $1, 'EXECUTE') AS auth,
              has_function_privilege('service_role', $1, 'EXECUTE') AS service,
              (SELECT prosecdef FROM pg_proc WHERE oid = $1::regprocedure) AS definer,
              (SELECT proconfig FROM pg_proc WHERE oid = $1::regprocedure) AS config`, [sig]);
    const defs = async () => q(`SELECT pg_get_functiondef(oid) AS d FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace AND proname IN ('_delete_user_rows', 'admin_delete_user', 'delete_own_account') ORDER BY proname`);
    const check = async () => {
      const shared = { anon: false, auth: false, definer: true, config: ['search_path=public'] };
      expect(await acl('public.delete_own_account(uuid)')).toEqual({ ...shared, service: true });
      expect(await acl('public.admin_delete_user(uuid, uuid)')).toEqual({ ...shared, service: true });
      expect(await acl('public._delete_user_rows(uuid)')).toEqual({ ...shared, service: false });
    };
    await check();
    const before = await defs();
    expect(before).toHaveLength(3);
    const constraints = async () => q(`SELECT conname, pg_get_constraintdef(oid) AS d FROM pg_constraint
      WHERE conrelid IN ('public.canned_responses'::regclass, 'public.audit_logs'::regclass) ORDER BY conname`);
    const keys = await constraints();
    await applyMigrationSql(chain.db, readFileSync('database/migrations/316_delete_own_account.sql', 'utf8'));
    await applyMigrationSql(chain.db, readFileSync('database/migrations/316b_shared_rows_outlive_their_author.sql', 'utf8'));
    await applyMigrationSql(chain.db, readFileSync('database/migrations/317c_own_account_deletion_files.sql', 'utf8'));
    // 413 holds the final text of _delete_user_rows and delete_own_account; 413b asks for it.
    await expect(applyMigrationSql(chain.db, readFileSync('database/migrations/413b_audit_rows_without_an_actor.sql', 'utf8'))).rejects.toThrow(/apply 413 first/);
    await applyMigrationSql(chain.db, readFileSync('database/migrations/413_deleted_person_releases_chats.sql', 'utf8'));
    await applyMigrationSql(chain.db, readFileSync('database/migrations/413b_audit_rows_without_an_actor.sql', 'utf8'));
    // 443b counts the admins who stay the same way in every path.
    await applyMigrationSql(chain.db, readFileSync('database/migrations/443b_a_platform_admin_always_stays.sql', 'utf8'));
    expect(await defs()).toEqual(before);
    expect(await constraints()).toEqual(keys);
    await check();
  });
});
