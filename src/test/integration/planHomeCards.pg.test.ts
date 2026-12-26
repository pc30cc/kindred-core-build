// @vitest-environment node
/**
 * scripts/plan-home-cards.mts on a real database, built by the whole chain
 * and dropped afterwards: the dry run writes nothing; `--apply` turns
 * `widget_home_cards` on for the paid plans and changes nothing else of them
 * or of any other plan; it is recorded as the plan editor's save is; a plan
 * somebody saves in between is left; and the command line runs as written.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;

suite('the home cards on the paid plans', () => {
  let chain: FullChainDatabase;
  let script: typeof import('../../../scripts/plan-home-cards.mts');
  let config: ReturnType<typeof import('../../../server/config.js')['loadConfig']>;
  const admin = randomUUID();
  const member = randomUUID();
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const plans = async () => Object.fromEntries((await q('SELECT * FROM public.billing_plans')).map((row) => [row.slug as string, row]));
  const audit = () => q(`SELECT user_id, entity_id, old_value, new_value FROM public.audit_logs WHERE action = 'admin.plan.updated' ORDER BY created_at`);
  const run = (options: Parameters<typeof script.planHomeCards>[1] = {}) => script.planHomeCards(config, { log: () => {}, ...options });

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `planhomecards_${Date.now()}`);
    for (const id of [admin, member]) await q('INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)', [id, `p-${id.slice(0, 8)}@test.local`, 'Someone']);
    await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [admin]);
    await q(`UPDATE public.platform_settings SET region_mode = 'multi'`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig();
    script = await import('../../../scripts/plan-home-cards.mts');
  }, 600_000);

  afterAll(async () => {
    await (await import('../../../server/db/index.js')).closeDataLayer();
    await chain?.drop();
  });

  beforeEach(async () => {
    await q(`DELETE FROM public.audit_logs WHERE action = 'admin.plan.updated'`);
    // The chain's own plans stand aside; these are the brand's.
    await q(`DELETE FROM public.billing_plans WHERE slug LIKE 'hc-%'`);
    await q(`UPDATE public.billing_plans SET is_active = false`);
    const priced = JSON.stringify({ USD: { monthly: 19, yearly: 190 } });
    const kept = JSON.stringify({ chat: true, ai_assistant: true, widget_appearance: true });
    for (const [slug, prices, entitlements, free, hidden] of [
      ['hc-start', JSON.stringify({ USD: { monthly: 0, yearly: 0 } }), kept, true, false],
      ['hc-mid', priced, kept, false, false],
      ['hc-top', priced, JSON.stringify({ chat: true, widget_home_cards: true }), false, false],
      ['hc-old', priced, kept, false, true],
      // A price in a currency this brand does not sell in.
      ['hc-abroad', JSON.stringify({ IRR: { monthly: 4900000, yearly: 49000000 } }), kept, false, false],
    ] as const) {
      await q(`INSERT INTO public.billing_plans (name, slug, prices, entitlements, is_free, is_hidden, is_active)
               VALUES ($1, $1, $2::jsonb, $3::jsonb, $4, $5, true)`, [slug, prices, entitlements, free, hidden]);
    }
  });

  const outcome = (out: Awaited<ReturnType<typeof run>>) => Object.fromEntries(out.results.filter((r) => r.slug.startsWith('hc-')).map((r) => [r.slug, r.outcome]));

  it('a dry run says what it would do and writes nothing', async () => {
    const before = await plans();
    const lines: string[] = [];
    const out = await run({ log: (line) => lines.push(line) });
    expect(outcome(out)).toEqual({ 'hc-start': 'skipped', 'hc-mid': 'would_turn_on', 'hc-top': 'already_on', 'hc-old': 'skipped', 'hc-abroad': 'skipped' });
    expect(lines[0]).toBe('Brand edition: international. Dry run: nothing is written.');
    expect(await plans()).toEqual(before);
    expect(await audit()).toEqual([]);
  });

  it('applied, the paid plan has the one key more and every other column and plan is as it was', async () => {
    const before = await plans();
    expect(outcome(await run({ apply: true, actor: admin }))).toMatchObject({ 'hc-mid': 'turned_on', 'hc-old': 'skipped', 'hc-top': 'already_on' });
    const after = await plans();
    expect(after['hc-mid']).toEqual({
      ...before['hc-mid'], updated_at: after['hc-mid'].updated_at,
      entitlements: { chat: true, ai_assistant: true, widget_appearance: true, widget_home_cards: true },
    });
    for (const slug of Object.keys(before).filter((s) => s !== 'hc-mid')) expect(after[slug], slug).toEqual(before[slug]);
    const [entry, ...more] = await audit();
    expect(more).toEqual([]);
    expect(entry).toMatchObject({ user_id: admin, entity_id: before['hc-mid'].id });
    expect(JSON.stringify(entry.new_value)).toContain('widget_home_cards');
    // Again: nothing left to do.
    expect(outcome(await run({ apply: true, actor: admin }))['hc-mid']).toBe('already_on');
    expect(outcome(await run({ apply: true, actor: admin, includeHidden: true }))['hc-old']).toBe('turned_on');
  });

  it('a plan saved in between is left as that save made it', async () => {
    const out = await run({
      apply: true, actor: admin,
      beforeWrite: async (id) => { await q(`UPDATE public.billing_plans SET entitlements = '{"chat": false}'::jsonb, updated_at = now() WHERE id = $1`, [id]); },
    });
    expect(outcome(out)['hc-mid']).toBe('changed_meanwhile');
    expect((await plans())['hc-mid'].entitlements).toEqual({ chat: false });
    expect(await audit()).toEqual([]);
  });

  it('writes for nobody but a platform admin', async () => {
    const before = await plans();
    for (const actor of [undefined, '', 'somebody', member, randomUUID()]) {
      await expect(run({ apply: true, actor }), String(actor)).rejects.toThrow('--apply needs --actor=<the id of a platform admin>');
    }
    expect(await plans()).toEqual(before);
  });

  it('as a command: the dry run, then --apply', async () => {
    const command = (...args: string[]) => new Promise<{ code: number; out: string }>((done) => {
      execFile(resolve('node_modules/.bin/tsx'), ['scripts/plan-home-cards.mts', ...args], { env: process.env, timeout: 60_000 }, (error, stdout, stderr) => {
        done({ code: error ? Number(error.code) || 1 : 0, out: stdout + stderr });
      });
    });
    const dry = await command();
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toContain('hc-mid (hc-mid): would turn on: widget_home_cards not set -> true');
    expect((await plans())['hc-mid'].entitlements).not.toHaveProperty('widget_home_cards');
    expect((await command('--apply')).code).toBe(1);
    expect((await command('--wrong')).out).toContain('unknown argument --wrong');
    const applied = await command('--apply', `--actor=${admin}`);
    expect(applied.code, applied.out).toBe(0);
    expect((await plans())['hc-mid'].entitlements).toMatchObject({ chat: true, widget_home_cards: true });
  }, 120_000);
});
