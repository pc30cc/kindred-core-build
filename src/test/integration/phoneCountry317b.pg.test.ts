// @vitest-environment node
/**
 * 317b — the country kept beside a phone is the number's own, on real
 * PostgreSQL built by the whole migration chain.
 *
 *   - phone_verification_start writes the country of the number it is given,
 *     and writes it again when the number changes; phone_verification_verify
 *     does the same;
 *   - a number outside the listed countries is 'ZZ', never 'IR';
 *   - the database's rule and the server's countryOfE164 are one rule;
 *   - the file corrects the rows written before it, and a second run changes
 *     nothing; grants.
 *
 * Its own database (CREATE DATABASE on the TEST_DATABASE_URL server).
 * Skipped without TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';
import { ANY_E164_COUNTRY, COUNTRY_TABLE, countryOfE164 } from '../../../server/services/phoneVerification/phone';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const FILE = 'database/migrations/317b_phone_country_from_number.sql';

type Row = Record<string, unknown>;

suite('317b — the country of a verified phone', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, p: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []): Promise<Row> => (await q(sql, p))[0];

  async function makeUser(): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [id, `u-${id.slice(0, 8)}@test.local`]);
    return id;
  }
  const DIGEST = 'a'.repeat(64);
  async function start(user: string, phone: string): Promise<string> {
    const id = randomUUID();
    // The cooldown between two codes is not what is tested here.
    await q(`UPDATE public.phone_verification_challenges SET created_at = created_at - interval '2 minutes' WHERE user_id = $1`, [user]);
    const r = (await one(
      `SELECT public.phone_verification_start($1, $2, $3, 'widget_access', $4, 300, 'user', NULL, NULL, 5) AS r`, [id, user, phone, DIGEST])).r as Row;
    expect(r).toMatchObject({ challengeId: id });
    return id;
  }
  async function verify(user: string, challenge: string): Promise<Row> {
    await q(`UPDATE public.phone_verification_challenges SET delivery_status = 'sent', sent_at = now() WHERE id = $1`, [challenge]);
    return (await one(
      `SELECT public.phone_verification_verify($1, $2, $3, $2, NULL, 'widget_access') AS r`, [challenge, user, DIGEST])).r as Row;
  }
  const kept = (user: string) => one(
    `SELECT phone_e164, country_code, phone_verified_at IS NOT NULL AS verified FROM public.user_phone_verifications WHERE user_id = $1`, [user]);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `phonecountry317b_${Date.now()}`);
  }, 600_000);

  afterAll(async () => { await chain?.drop(); });

  it.each([
    ['+989121234567', 'IR'],
    ['+905301234583', 'TR'],
    ['+971501234567', 'AE'],
    ['+12025550143', 'ZZ'],
  ])('%s is started and verified as %s', async (phone, country) => {
    const user = await makeUser();
    const challenge = await start(user, phone);
    expect(await kept(user)).toEqual({ phone_e164: phone, country_code: country, verified: false });
    expect(await verify(user, challenge)).toHaveProperty('verifiedAt');
    expect(await kept(user)).toEqual({ phone_e164: phone, country_code: country, verified: true });
  });

  it('follows the number when it changes before it is verified', async () => {
    const user = await makeUser();
    await start(user, '+989121234567');
    await start(user, '+447700900123');
    expect(await kept(user)).toMatchObject({ phone_e164: '+447700900123', country_code: 'GB' });
    // The row removed while the code was on its way: verifying writes it whole.
    const challenge = await start(user, '+12025550143');
    await q(`DELETE FROM public.user_phone_verifications WHERE user_id = $1`, [user]);
    await verify(user, challenge);
    expect(await kept(user)).toEqual({ phone_e164: '+12025550143', country_code: 'ZZ', verified: true });
  });

  it('is the rule the server answers by', async () => {
    const numbers = [
      ...Object.values(COUNTRY_TABLE).map((c) => `+${c.dial}5512345678`),
      '+12025550143', '+33612345678', '+9', '989121234567', '', null,
    ];
    for (const number of numbers) {
      expect((await one(`SELECT public.phone_country_code($1) AS c`, [number])).c, String(number)).toBe(countryOfE164(number) ?? ANY_E164_COUNTRY);
    }
  });

  it('corrects the rows written before it, touches no other, and a second run changes nothing', async () => {
    const [iran, turkey, us] = [await makeUser(), await makeUser(), await makeUser()];
    await q(
      `INSERT INTO public.user_phone_verifications (user_id, phone_e164, country_code, phone_verified_at, verification_method)
       VALUES ($1, '+989121234567', 'IR', now(), 'sms_otp'), ($2, '+905301234583', 'IR', now(), 'sms_otp'), ($3, '+12025550143', 'IR', NULL, NULL)`,
      [iran, turkey, us]);
    const all = () => q(`SELECT * FROM public.user_phone_verifications ORDER BY user_id`);
    const before = await all();
    await applyMigrationSql(chain.db, readFileSync(FILE, 'utf8'));
    const expected: Record<string, string> = { [turkey]: 'TR', [us]: 'ZZ' };
    const after = await all();
    expect(after).toEqual(before.map((r) => ({ ...r, country_code: expected[String(r.user_id)] ?? r.country_code })));
    await applyMigrationSql(chain.db, readFileSync(FILE, 'utf8'));
    expect(await all()).toEqual(after);
  });

  it('is for the server only', async () => {
    for (const [sig, definer] of [
      ['public.phone_country_code(text)', false],
      ['public.phone_verification_start(uuid, uuid, text, text, text, integer, text, uuid, text, integer)', true],
      ['public.phone_verification_verify(uuid, uuid, text, uuid, uuid, text)', true],
    ] as const) {
      expect(await one(
        `SELECT has_function_privilege('anon', $1, 'EXECUTE') AS anon,
                has_function_privilege('authenticated', $1, 'EXECUTE') AS auth,
                has_function_privilege('service_role', $1, 'EXECUTE') AS service,
                prosecdef AS definer, proconfig AS config
           FROM pg_proc WHERE oid = $1::regprocedure`, [sig]), sig)
        .toEqual({ anon: false, auth: false, service: true, definer, config: ['search_path=public'] });
    }
  });
});
