// @vitest-environment node
/**
 * The AI catalog (server/services/ai/catalog.ts) over the real data layer on
 * a database built by the whole chain:
 *
 *   · a catalog longer than one read of the data layer (1000 rows) is read
 *     whole: the models of the last providers route, and a provider with more
 *     models than that syncs again and again, also one whose list names a
 *     model twice;
 *   · saving the routing moves only the model of the legacy default provider's
 *     row, and only of the row it has read.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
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
  let store: typeof import('../../../server/services/ai/providerStore.js');
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const actor = { userId: randomUUID() };
  const legacyRow = async () => (await q(`SELECT value FROM public.app_runtime_config WHERE key = 'default_ai_provider'`))[0]?.value;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `ai_catalog_rows_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'admin@test.local', 'Admin')`, [actor.userId]);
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
    store = await import('../../../server/services/ai/providerStore.js');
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

  it('a model the list names twice is synced once, as it was named first', async () => {
    const list = [{ id: 'twice/new', displayName: 'First' }, { id: 'once/new' }, { id: 'twice/new', displayName: 'Second' }];
    expect(await catalog.recordSyncedModels(config, 'together', list)).toEqual({ added: 2, seen: 0 });
    expect(await catalog.recordSyncedModels(config, 'together', list)).toEqual({ added: 0, seen: 2 });
    expect(await q(`SELECT model_key, display_name FROM public.ai_models WHERE provider = 'together' AND model_key LIKE '%/new' ORDER BY model_key`))
      .toEqual([{ model_key: 'once/new', display_name: null }, { model_key: 'twice/new', display_name: 'First' }]);
  });

  describe('the legacy default provider\'s row', () => {
    const LEGACY = { provider_name: 'openai', config: { api_key: 'sk-plain', model: 'old-model', temperature: '0.3' } };
    const save = () => catalog.saveRouting(config, { chain: [{ provider: 'openai', model: 'gpt-6-luna' }] }, actor);

    beforeAll(async () => {
      await q(`INSERT INTO public.ai_exchange_rates (from_currency, to_currency, rate) VALUES ('USD', 'IRR', 1000000)`);
      await q(`INSERT INTO public.ai_sell_policies (scope, multiplier) VALUES ('GLOBAL', 4)`);
      expect(await store.saveProvider(config, 'openai', { apiKey: 'sk-test-1234567890', enabled: true }, actor)).toMatchObject({ ok: true });
      expect(await catalog.publishModelPrice(config, 'openai', 'gpt-6-luna', { input: '0.10', output: '0.50' }, actor)).toMatchObject({ ok: true });
      expect(await catalog.saveModel(config, 'openai', 'gpt-6-luna', { selectable: true }, actor)).toMatchObject({ ok: true });
    });

    it('takes the chain\'s model and keeps the rest', async () => {
      await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('default_ai_provider', $1)
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [LEGACY]);
      expect(await save()).toMatchObject({ ok: true, legacyMirror: 'updated' });
      expect(await legacyRow()).toEqual({ ...LEGACY, config: { ...LEGACY.config, model: 'gpt-6-luna' } });
      expect(await save()).toMatchObject({ ok: true, legacyMirror: 'unchanged' });
    });

    it('keeps what was written to it between the read and the write', async () => {
      await q(`UPDATE public.app_runtime_config SET value = $1, updated_at = now() WHERE key = 'default_ai_provider'`, [LEGACY]);
      const other = { provider_name: 'openai', config: { api_key: 'sk-rotated', model: 'old-model' } };
      const supabase = (await import('../../../server/supabase.js')).getServiceClient(config);
      const from = supabase.from.bind(supabase);
      // The row changes after its last read, just before the first write to it.
      let raced = false;
      const spy = vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        const b = from(table);
        if (table !== 'app_runtime_config') return b;
        for (const verb of ['update', 'upsert'] as const) {
          const real = b[verb].bind(b) as (...a: unknown[]) => PromiseLike<unknown> & Record<string, unknown>;
          (b as unknown as Row)[verb] = (payload: Row, ...rest: unknown[]) => {
            const built = real(payload, ...rest);
            const isLegacy = payload.key === 'default_ai_provider' || payload.key === undefined;
            if (raced || !isLegacy) return built;
            raced = true;
            const then = built.then.bind(built);
            built.then = ((ok: never, bad: never) => q(
              `UPDATE public.app_runtime_config SET value = $1, updated_at = now() WHERE key = 'default_ai_provider'`, [other],
            ).then(() => then(ok, bad))) as never;
            return built;
          };
        }
        return b;
      }) as never);
      try {
        expect(await save()).toMatchObject({ ok: true, legacyMirror: 'updated' });
      } finally {
        spy.mockRestore();
      }
      expect(raced).toBe(true);
      expect(await legacyRow()).toEqual({ ...other, config: { ...other.config, model: 'gpt-6-luna' } });
    });
  });
});
