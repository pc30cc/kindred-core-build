// @vitest-environment node
/**
 * 432 — the AI nudge's ceiling per workspace and day, on a real database built
 * by the whole chain, through the real service: every new evaluation counts,
 * whoever the visitor is; the ones beyond the ceiling are refused; another
 * workspace has its own count; after 24 hours the count starts again.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../../server/config';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

suite('432 — AI nudges per workspace and day (real PostgreSQL, the whole chain)', () => {
  let chain: FullChainDatabase;
  let config: ServerConfig;
  const owner = randomUUID();
  const [ws, other] = [randomUUID(), randomUUID()];
  const q = async (sql: string, params: unknown[] = []) => (await chain.db.query(sql, params)).rows as Record<string, unknown>[];

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `ai_nudge_day_432_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    for (const id of [ws, other]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    }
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
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('starts at 2000 for the platform', async () => {
    const { getPlatformAiAgentSettings } = await import('../../../server/services/ai-agent/platformSettings.js');
    expect((await getPlatformAiAgentSettings(config)).ai_proactive_max_evaluations_per_day_ceiling).toBe(2000);
    const [col] = await q(`SELECT column_default AS d FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'platform_ai_agent_settings' AND column_name = 'ai_proactive_max_evaluations_per_day_ceiling'`);
    expect(col.d).toBe('2000');
  });

  it('counts the whole workspace, at the same time too, and starts again a day later', async () => {
    const { countAiNudgeEvaluationOfTheDay: count } = await import('../../../server/services/widget/aiNudge/sessionState.js');
    const five = await Promise.all(Array.from({ length: 5 }, () => count(config, ws, randomUUID(), 3)));
    expect(five.filter(Boolean)).toHaveLength(3);
    expect(await count(config, ws, randomUUID(), 3)).toBe(false);
    expect(await count(config, other, randomUUID(), 3)).toBe(true);
    expect(await count(config, other, randomUUID(), 0)).toBe(false);

    await q(`UPDATE public.widget_ai_nudge_session_state SET expires_at = now() - interval '1 minute' WHERE workspace_id = $1`, [ws]);
    expect(await count(config, ws, randomUUID(), 3)).toBe(true);
  });
});
