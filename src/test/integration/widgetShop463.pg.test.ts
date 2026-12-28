// @vitest-environment node
/**
 * 463 — shopping in the chat, against a database built by the whole migration
 * chain: every switch off, coupons that are the server's alone, what a row may
 * hold, what goes with a coupon and a workspace, and the file run again.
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
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/463_widget_shop.sql'), 'utf8');
type Row = Record<string, unknown>;

suite('463 — shopping in the chat (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  const [ws, other, owner] = [randomUUID(), randomUUID(), randomUUID()];
  const q = async (sql: string, p: unknown[] = []) => (await base.db.query(sql, p)).rows as Row[];
  const coupon = async (over: Row = {}) => {
    const row: Row = { workspace_id: ws, code: 'SAVE10', title: 'Ten percent', ...over };
    const keys = Object.keys(row);
    return (await q(`INSERT INTO public.workspace_coupons (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, Object.values(row)))[0];
  };
  const state = async () => (await q(`SELECT
      (SELECT md5(string_agg(pg_get_functiondef(oid), '' ORDER BY proname)) FROM pg_proc WHERE proname IN ('tg_drop_coupon_translations', 'admin_reset_settings_tables')) AS functions,
      (SELECT string_agg(conname || pg_get_constraintdef(oid), ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'public.workspace_coupons'::regclass) AS checks,
      (SELECT count(*)::int FROM pg_trigger WHERE tgrelid = 'public.workspace_coupons'::regclass AND NOT tgisinternal) AS triggers,
      (SELECT count(*)::int FROM pg_policies WHERE tablename = 'workspace_coupons') AS policies,
      (SELECT count(*)::int FROM public.workspace_coupons) AS rows`))[0];

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `widget_shop_463_${Date.now()}`);
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner463@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner463@example.test') ON CONFLICT DO NOTHING`, [owner]);
    for (const [id, slug] of [[ws, 'w-463'], [other, 'w-463b']]) await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', $2, $3)`, [id, slug, owner]);
  }, 600_000);
  afterAll(async () => { await base?.drop(); });

  it('every switch is off', async () => {
    await q('INSERT INTO public.widget_settings (workspace_id) SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM public.widget_settings WHERE workspace_id = $1)', [ws]);
    const rows = await q('SELECT shop_cards_enabled, shop_cart_enabled, shop_coupons_enabled FROM public.widget_settings');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toEqual({ shop_cards_enabled: false, shop_cart_enabled: false, shop_coupons_enabled: false });
  });

  it('coupons are the server\'s alone, and kept by the data-only purge', async () => {
    expect(await q(`SELECT relrowsecurity AS rls, has_table_privilege('service_role', oid, 'INSERT') AS server, has_table_privilege('anon', oid, 'SELECT') AS anon,
      has_table_privilege('authenticated', oid, 'SELECT') AS member FROM pg_class WHERE oid = 'public.workspace_coupons'::regclass`))
      .toEqual([{ rls: true, server: true, anon: false, member: false }]);
    expect(await q(`SELECT count(*)::int AS n FROM unnest(public.admin_reset_settings_tables()) t WHERE t = 'workspace_coupons'`)).toEqual([{ n: 1 }]);
  });

  it('a new one is off, and a row the editor could not have saved is refused', async () => {
    expect(await coupon({ code: 'تخفیف۱۰' })).toMatchObject({ enabled: false, version: 1, terms: '', success: '', store_origin: null, starts_at: null, ends_at: null });
    for (const bad of [{ code: 'A B' }, { code: '' }, { code: 'A'.repeat(51) }, { title: '' }, { terms: 'a'.repeat(501) }, { store_origin: 'javascript:alert(1)' }, { store_origin: 'https://a.example/path' },
      { starts_at: '2026-12-02T00:00:00Z', ends_at: '2026-12-01T00:00:00Z' }, { version: 0 }]) {
      await expect(coupon(bad), JSON.stringify(bad)).rejects.toThrow(/violates check constraint/);
    }
  });

  it('goes with its translations, and with its workspace', async () => {
    const [mine, kept] = [await coupon(), await coupon()];
    const theirs = await coupon({ workspace_id: other });
    for (const [workspace, id] of [[ws, mine.id], [ws, kept.id], [other, theirs.id]]) {
      await q(`INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, draft_text, draft_state, draft_source_hash, draft_origin)
        VALUES ($1, 'shop_coupon', $2, 'title', 'de', 'Zehn Prozent', 'reviewed', $3, 'manual')`, [workspace, id, 'a'.repeat(64)]);
    }
    await q('DELETE FROM public.workspace_coupons WHERE id = $1', [mine.id]);
    const left = async () => (await q(`SELECT item_id FROM public.workspace_content_translations WHERE kind = 'shop_coupon'`)).map((r) => r.item_id).sort();
    expect(await left()).toEqual([kept.id, theirs.id].sort());
    await q('DELETE FROM public.workspaces WHERE id = $1', [other]);
    expect(await q('SELECT 1 FROM public.workspace_coupons WHERE workspace_id = $1', [other])).toEqual([]);
    expect(await left()).toEqual([kept.id]);
  });

  it('run again it changes nothing', async () => {
    const before = await state();
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect(await state()).toEqual(before);
  });
});
