// @vitest-environment node
/**
 * The AI catalog (server/services/ai/catalog.ts) over the real data layer on
 * a database built by the whole chain:
 *
 *   · a catalog longer than one read of the data layer (1000 rows) is read
 *     whole: the models of the last providers route, and a provider with more
 *     models than that syncs again and again.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../../../server/config';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
const MANY = 1100;

suite('the AI catalog on a real database (the whole chain)', () => {
  let chain: FullChainDatabase;
  let config: ServerConfig;
  let catalog: typeof import('../../../server/services/ai/catalog.js');
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `ai_catalog_rows_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      PLUGIN_SECRETS_MASTER_KEY: 'c'.repeat(64),
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig();
    catalog = await import('../../../server/services/ai/catalog.js');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('reads every model, however many, and syncs a long list twice', async () => {
    const list = Array.from({ length: MANY }, (_, i) => ({ id: `vendor/model-${String(i).padStart(4, '0')}` }));
    expect(await catalog.recordSyncedModels(config, 'openrouter', list)).toEqual({ added: MANY, seen: 0 });
    await q(`INSERT INTO public.ai_models (provider, model_key) VALUES ('together', 'last/model')`);

    const rows = await catalog.readCatalogModels(config);
    expect(rows.filter((r) => r.provider === 'openrouter')).toHaveLength(MANY);
    expect(rows.at(-1)).toMatchObject({ provider: 'together', model_key: 'last/model' });

    const now = '2026-12-24T10:00:00.000Z';
    expect(await catalog.recordSyncedModels(config, 'openrouter', [...list, { id: 'vendor/new' }], now)).toEqual({ added: 1, seen: MANY });
    expect(await q(`SELECT count(*)::int AS n FROM public.ai_models WHERE provider = 'openrouter' AND provider_seen_at = $1`, [now]))
      .toEqual([{ n: MANY + 1 }]);
  });
});
