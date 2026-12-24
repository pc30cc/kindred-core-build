// @vitest-environment node
/**
 * 317 — a phone is notified only while a session stands behind it, on real
 * PostgreSQL built by the whole migration chain.
 *
 *   - every way a session ends turns off the phone it registered with: one
 *     session revoked, a password change (the caller's phone stays), a reset,
 *     a password set by the Super Admin, a blocked account, an expired row
 *     cleaned up;
 *   - a phone from before the link (session_id NULL) stays on while a live app
 *     session may be its own, and goes when none can be;
 *   - nobody else's phone, and no phone of an open session, is touched;
 *   - the file's one-off step, and a second run of it.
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
const FILE = 'database/migrations/317_push_devices_follow_sessions.sql';

type Row = Record<string, unknown>;

suite('317 — push devices follow their session', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, p: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []): Promise<Row> => (await q(sql, p))[0];

  async function makeUser(): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [id, `u-${id.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.user_credentials (user_id, password_hash) VALUES ($1, 'old')`, [id]);
    return id;
  }
  async function session(user: string, client: 'web' | 'mobile' = 'mobile', expires = '1 day'): Promise<string> {
    return String((await one(
      `INSERT INTO public.auth_sessions (token_hash, user_id, email, client_type, expires_at)
       VALUES ($1, $2, 'x@test.local', $3, now() + $4::interval) RETURNING id`, [randomUUID(), user, client, expires])).id);
  }
  async function phone(user: string, sessionId: string | null): Promise<string> {
    return String((await one(
      `INSERT INTO public.mobile_push_devices (user_id, platform, device_id, push_token, session_id)
       VALUES ($1, 'ios', $2, $3, $4) RETURNING id`, [user, randomUUID(), randomUUID(), sessionId])).id);
  }
  const on = async (id: string): Promise<boolean> =>
    Boolean((await one(`SELECT enabled FROM public.mobile_push_devices WHERE id = $1`, [id])).enabled);
  const revoke = async (id: string) => q(`UPDATE public.auth_sessions SET revoked_at = now(), revoke_reason = 'logout' WHERE id = $1`, [id]);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `pushdevices317_${Date.now()}`);
  }, 600_000);

  afterAll(async () => { await chain?.drop(); });

  it('one session revoked: its phone goes quiet, the others do not', async () => {
    const [user, other] = [await makeUser(), await makeUser()];
    const [s1, s2, s3] = [await session(user), await session(user), await session(other)];
    const [lost, kept, foreign] = [await phone(user, s1), await phone(user, s2), await phone(other, s3)];
    await revoke(s1);
    expect(await one(`SELECT enabled, disabled_reason FROM public.mobile_push_devices WHERE id = $1`, [lost]))
      .toEqual({ enabled: false, disabled_reason: 'session_ended' });
    expect([await on(kept), await on(foreign)]).toEqual([true, true]);
    // A renewal, a second revocation and the end of a web session change nothing.
    await q(`UPDATE public.auth_sessions SET expires_at = now() + interval '2 days' WHERE id = $1`, [s2]);
    await revoke(s1);
    await revoke(await session(user, 'web'));
    expect(await on(kept)).toBe(true);
  });

  it('a password change signs out every phone but the caller\'s', async () => {
    const user = await makeUser();
    const [web, mine, lost] = [await session(user, 'web'), await session(user), await session(user)];
    const [mineDevice, lostDevice] = [await phone(user, mine), await phone(user, lost)];
    await q(`SELECT public.change_password_and_revoke_sessions($1, 'new', $2)`, [user, mine]);
    expect([await on(mineDevice), await on(lostDevice)]).toEqual([true, false]);
    // From the web panel: every phone was signed out.
    const web2 = await session(user, 'web');
    await q(`SELECT public.change_password_and_revoke_sessions($1, 'new', $2)`, [user, web2]);
    expect(await on(mineDevice)).toBe(false);
    expect(web).toBeTruthy();
  });

  it('a reset, a password set by the Super Admin and a blocked account quiet every phone', async () => {
    const byReset = await makeUser();
    const resetPhones = [await phone(byReset, await session(byReset)), await phone(byReset, null)];
    await q(`INSERT INTO public.auth_reset_tokens (user_id, email, token_hash, expires_at) VALUES ($1, 'x@test.local', $2, now() + interval '1 hour')`,
      [byReset, `r-${byReset}`]);
    await q(`SELECT * FROM public.redeem_password_reset_token($1, 'new')`, [`r-${byReset}`]);
    const byAdmin = await makeUser();
    const adminPhone = await phone(byAdmin, await session(byAdmin));
    await q(`SELECT public.admin_set_password_and_revoke_sessions($1, 'new')`, [byAdmin]);
    const blocked = await makeUser();
    const blockedPhones = [await phone(blocked, await session(blocked)), await phone(blocked, null)];
    await q(`SELECT public.admin_set_user_block_status($1, true)`, [blocked]);
    for (const id of [...resetPhones, adminPhone, ...blockedPhones]) expect(await on(id)).toBe(false);
  });

  it('a phone from before the link stays on while an app session may be its own', async () => {
    const user = await makeUser();
    const [a, b] = [await session(user), await session(user)];
    const unlinked = await phone(user, null);
    const linked = await phone(user, b);
    // `a` is live and has no phone of its own: it may be this one's.
    await revoke(await session(user, 'web'));
    expect(await on(unlinked)).toBe(true);
    // The only live app session left is the linked phone's.
    await revoke(a);
    expect([await on(unlinked), await on(linked)]).toEqual([false, true]);
  });

  it('an expired session removed by the cleanup quiets its phone', async () => {
    const user = await makeUser();
    const expired = await phone(user, await session(user, 'mobile', '-3 days'));
    const live = await phone(user, await session(user));
    await q(`SELECT public.cleanup_expired_auth_tokens()`);
    expect([await on(expired), await on(live)]).toEqual([false, true]);
  });

  it('the file turns off the phones of people with no app session, once, and re-runs', async () => {
    const [gone, here] = [await makeUser(), await makeUser()];
    await session(gone, 'web');
    await session(here);
    const [goneDevice, hereDevice] = [await phone(gone, null), await phone(here, null)];
    const already = await phone(gone, null);
    await q(`UPDATE public.mobile_push_devices SET enabled = false, disabled_reason = 'user_logout' WHERE id = $1`, [already]);
    for (let run = 0; run < 2; run += 1) await applyMigrationSql(chain.db, readFileSync(FILE, 'utf8'));
    expect([await on(goneDevice), await on(hereDevice)]).toEqual([false, true]);
    expect((await one(`SELECT disabled_reason FROM public.mobile_push_devices WHERE id = $1`, [already])).disabled_reason).toBe('user_logout');
    expect((await one(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'public.auth_sessions'::regclass AND tgname LIKE 'trg_push_devices_%'`)).n).toBe(2);
  });
});
