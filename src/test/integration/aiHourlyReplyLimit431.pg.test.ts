// @vitest-environment node
/**
 * 431 — the hourly reply limit of the AI agent starts at 200, on a real
 * database built by the whole chain: a new workspace gets 200; at the change a
 * row that still holds the old default follows, a number somebody chose stays;
 * a 20 chosen afterwards stays on a second run.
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
const FILE = '431_ai_hourly_reply_limit_default.sql';

suite('431 — the hourly reply limit starts at 200 (real PostgreSQL, the whole chain)', () => {
  let chain: FullChainDatabase;
  const owner = randomUUID();
  const sql = readFileSync(resolve(process.cwd(), 'database/migrations', FILE), 'utf8');
  const q = async (text: string, params: unknown[] = []) => (await chain.db.query(text, params)).rows as Record<string, unknown>[];
  const workspace = async (limit?: number) => {
    const id = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    await q(`DELETE FROM public.ai_agent_settings WHERE workspace_id = $1`, [id]);
    if (limit === undefined) await q(`INSERT INTO public.ai_agent_settings (workspace_id) VALUES ($1)`, [id]);
    else await q(`INSERT INTO public.ai_agent_settings (workspace_id, max_replies_per_hour) VALUES ($1, $2)`, [id, limit]);
    return id;
  };
  const limitOf = async (id: string) => (await q(`SELECT max_replies_per_hour AS n FROM public.ai_agent_settings WHERE workspace_id = $1`, [id]))[0].n;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `ai_hourly_431_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
  }, 600_000);
  afterAll(async () => { await chain?.drop(); });

  it('a new workspace starts at 200, in the database and in the code', async () => {
    expect(await limitOf(await workspace())).toBe(200);
    const code = readFileSync(resolve(process.cwd(), 'server/services/ai-agent/settings.ts'), 'utf8');
    expect(code).toContain('max_replies_per_hour: 200,');
  });

  it('the old default moves once, a chosen number never', async () => {
    await q(`ALTER TABLE public.ai_agent_settings ALTER COLUMN max_replies_per_hour SET DEFAULT 20`);
    const [untouched, chosen, off] = [await workspace(), await workspace(50), await workspace(0)];
    await applyMigrationSql(chain.db, sql);
    expect([await limitOf(untouched), await limitOf(chosen), await limitOf(off)]).toEqual([200, 50, 0]);

    await q(`UPDATE public.ai_agent_settings SET max_replies_per_hour = 20 WHERE workspace_id = $1`, [chosen]);
    await applyMigrationSql(chain.db, sql);
    expect(await limitOf(chosen)).toBe(20);
    expect(await limitOf(await workspace())).toBe(200);
  });
});
