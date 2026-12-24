// @vitest-environment node
/**
 * 413c — a "Login as user" session ends with the Super Admin's own, on real
 * PostgreSQL built by the whole migration chain.
 *
 *   - the session createSession makes for it names the admin's session;
 *   - it ends when that one does: signed out, a password change elsewhere, a
 *     blocked or deleted admin, an expired row cleaned up;
 *   - it ends when the admin's role is taken, while the admin's own session,
 *     now an ordinary user's, stays;
 *   - nobody else's session is touched, and a second run changes nothing.
 *
 * Its own database (CREATE DATABASE on the TEST_DATABASE_URL server).
 * Skipped without TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const FILE = 'database/migrations/413c_login_as_user_ends_with_the_admin.sql';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ chain: null as unknown }));
vi.mock('../../../server/supabase.js', () => ({
  // createSession's one statement: insert … returning id.
  getServiceClient: () => ({
    from: (table: string) => ({
      insert: (row: Row) => ({
        select: () => ({
          single: async () => {
            const cols = Object.keys(row);
            const marks = cols.map((_, i) => '$' + String(i + 1));
            const { rows } = await (h.chain as FullChainDatabase).db.query(
              `INSERT INTO public.${table} (${cols.join(', ')}) VALUES (${marks.join(', ')}) RETURNING id`, Object.values(row));
            return { data: rows[0], error: null };
          },
        }),
      }),
    }),
  }),
}));
const { createSession } = await import('../../../server/services/auth/sessions.js');

suite('413c — "Login as user" follows the Super Admin behind it', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, p: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, p)).rows as Row[];

  async function person(admin = false): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [id, `u-${id.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.user_credentials (user_id, password_hash) VALUES ($1, 'old')`, [id]);
    if (admin) await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [id]);
    return id;
  }
  const session = async (userId: string, impersonatorSessionId?: string): Promise<string> =>
    (await createSession({} as never, { userId, email: 'x@test.local', impersonatorSessionId })).sessionId;
  const live = async (id: string): Promise<boolean> =>
    (await q(`SELECT 1 FROM public.auth_sessions WHERE id = $1 AND revoked_at IS NULL`, [id])).length === 1;

  /** An admin with two sessions, a user opened through the first, and the user's own session. */
  async function opened() {
    const [admin, user] = [await person(true), await person()];
    const [own, elsewhere] = [await session(admin), await session(admin)];
    return { admin, user, own, elsewhere, asUser: await session(user, own), theirs: await session(user) };
  }

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `loginasuser413c_${Date.now()}`);
    h.chain = chain;
    await person(true); // so that nobody below is the last platform admin
  }, 600_000);
  afterAll(async () => { await chain?.drop(); });

  it.each<[string, (s: Awaited<ReturnType<typeof opened>>) => Promise<unknown>]>([
    ['the admin signs that session out', (s) => q(`UPDATE public.auth_sessions SET revoked_at = now(), revoke_reason = 'logout' WHERE id = $1`, [s.own])],
    ['the admin changes the password in another browser', (s) => q(`SELECT public.change_password_and_revoke_sessions($1, 'new', $2)`, [s.admin, s.elsewhere])],
    ['the admin is blocked', (s) => q(`SELECT public.admin_set_user_block_status($1, true)`, [s.admin])],
    ['the admin leaves the platform', (s) => q(`SELECT public.delete_own_account($1)`, [s.admin])],
    ['the expired session is cleaned up', async (s) => {
      await q(`UPDATE public.auth_sessions SET expires_at = now() - interval '3 days' WHERE id = $1`, [s.own]);
      await q(`SELECT public.cleanup_expired_auth_tokens()`);
    }],
    ['the admin role is taken', (s) => q(`DELETE FROM public.user_roles WHERE user_id = $1 AND role = 'admin'`, [s.admin])],
  ])('ends when %s, and the user stays signed in', async (_name, ends) => {
    const [s, others] = [await opened(), await opened()];
    expect(await live(s.asUser)).toBe(true);
    await ends(s);
    expect(await live(s.asUser)).toBe(false);
    expect(await live(s.theirs)).toBe(true);
    expect([await live(others.asUser), await live(others.own)]).toEqual([true, true]);
  });

  it('a role taken leaves the person signed in as themselves', async () => {
    const s = await opened();
    await q(`DELETE FROM public.user_roles WHERE user_id = $1`, [s.admin]);
    expect([await live(s.asUser), await live(s.own), await live(s.elsewhere)]).toEqual([false, true, true]);
  });

  it("the end of the admin's other session changes nothing, and the file runs again", async () => {
    const s = await opened();
    await q(`UPDATE public.auth_sessions SET revoked_at = now() WHERE id = $1`, [s.elsewhere]);
    await applyMigrationSql(chain.db, readFileSync(FILE, 'utf8'));
    expect(await live(s.asUser)).toBe(true);
    expect(await q(`SELECT tgname FROM pg_trigger WHERE tgname LIKE 'trg_impersonations_%' ORDER BY 1`)).toHaveLength(3);
  });
});
