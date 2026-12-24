// @vitest-environment node
/**
 * 443b — a platform admin who can sign in always stays, on real PostgreSQL
 * built by the whole migration chain: nobody takes their own admin role or
 * the last one, the last admin is neither blocked nor deleted, and two admins
 * who do it to each other at the same moment leave one.
 *
 * Its own database (CREATE DATABASE on the TEST_DATABASE_URL server).
 * Skipped without TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const FILE = 'database/migrations/443b_a_platform_admin_always_stays.sql';

suite('443b — a platform admin always stays', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Array<Record<string, unknown>>;
  const one = async (sql: string, p: unknown[] = []) => Object.values((await q(sql, p))[0] ?? {})[0];

  async function person(admin: boolean): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [id, `u-${id.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.user_credentials (user_id, password_hash) VALUES ($1, 'x')`, [id]);
    if (admin) await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [id]);
    return id;
  }
  const revoke = (user: string, actor: string, role = 'admin') => one(`SELECT public.admin_revoke_role($1, $2::app_role, $3)`, [user, role, actor]);
  const block = (user: string) => q(`SELECT public.admin_set_user_block_status($1, true)`, [user]);
  const remove = (user: string, actor: string) => one(`SELECT public.enqueue_user_deletion($1, $2)`, [user, actor]) as Promise<{ ok: boolean; error?: string }>;
  const admins = () => one(`SELECT count(*)::int FROM public.user_roles r JOIN public.user_credentials c USING (user_id) WHERE r.role = 'admin' AND c.status = 'active'`);

  beforeAll(async () => { chain = await createFullChainDatabase(DSN!, `adminstays443b_${Date.now()}`); }, 600_000);
  beforeEach(async () => { await q(`DELETE FROM public.user_roles`); await q(`DELETE FROM public.user_deletion_jobs`); });
  afterAll(async () => { await chain?.drop(); });

  it('runs again without a change, and only the server may call it', async () => {
    await applyMigrationSql(chain.db, readFileSync(FILE, 'utf8'));
    for (const fn of ['admin_revoke_role(uuid, app_role, uuid)', 'platform_admin_remains_without(uuid)', 'admin_set_user_block_status(uuid, boolean)', 'enqueue_user_deletion(uuid, uuid)', 'delete_own_account(uuid)']) {
      expect(await q(`SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS server, has_function_privilege('authenticated', $1, 'EXECUTE') AS browser`, [`public.${fn}`]))
        .toEqual([{ server: true, browser: false }]);
    }
  });

  it('a role is taken from somebody else, never one\'s own admin role', async () => {
    const [a, b] = [await person(true), await person(true)];
    expect(await revoke(a, a)).toEqual({ ok: false, error: 'cannot_remove_own_admin' });
    expect(await revoke(b, a)).toEqual({ ok: true, removed: true });
    // b is no admin any more.
    expect(await revoke(a, b)).toEqual({ ok: false, error: 'forbidden' });
    await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'moderator')`, [a]);
    expect(await revoke(a, a, 'moderator')).toEqual({ ok: true, removed: true });
    expect(await admins()).toBe(1);
  });

  it('the last admin who can sign in is not blocked, not deleted and keeps the role', async () => {
    const [a, blocked, leaving, person_] = [await person(true), await person(true), await person(true), await person(false)];
    await block(blocked);
    expect((await remove(leaving, a)).ok).toBe(true);
    await expect(block(a)).rejects.toThrow('last_platform_admin');
    expect(await remove(a, blocked)).toEqual({ ok: false, error: 'last_platform_admin' });
    expect(await revoke(a, blocked)).toEqual({ ok: false, error: 'last_platform_admin' });
    expect(await one(`SELECT public.delete_own_account($1)`, [a])).toEqual({ ok: false, error: 'last_platform_admin' });
    // Everybody else as before.
    await block(person_);
    expect((await remove(person_, a)).ok).toBe(true);
    const second = await person(true);
    await block(a);
    expect(await one(`SELECT status FROM public.user_credentials WHERE user_id = $1`, [a])).toBe('disabled');
    expect(second).toBeTruthy();
  });

  it.each<[string, (user: string, actor: string) => [string, unknown[]]]>([
    ['take the role from each other', (user, actor) => [`SELECT public.admin_revoke_role($1, 'admin', $2)`, [user, actor]]],
    ['block each other', (user) => [`SELECT public.admin_set_user_block_status($1, true)`, [user]]],
  ])('two admins who %s at the same moment leave one', async (_name, statement) => {
    const [a, b] = [await person(true), await person(true)];
    const [first, second] = [new pg.Client({ connectionString: chain.url }), new pg.Client({ connectionString: chain.url })];
    await Promise.all([first.connect(), second.connect()]);
    try {
      await first.query('BEGIN');
      await first.query(...statement(b, a));
      const waiting = second.query(...statement(a, b)).catch((err: Error) => err);
      await new Promise((r) => setTimeout(r, 200));
      await first.query('COMMIT');
      await waiting;
      expect(await admins()).toBe(1);
    } finally {
      await Promise.all([first.end(), second.end()]);
    }
  });
});
