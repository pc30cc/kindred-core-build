// @vitest-environment node
/**
 * 388 — a workspace has at most its plan's funnels and AI-visibility topics,
 * also when several are saved at once: counted and written under one lock per
 * workspace. On a real database built by the whole chain, through the real
 * services and data layer. And, as the same data layer answers it, an event's
 * conversion rate: of the sessions that began in the range only.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('388 — funnels and topics within the plan (real PostgreSQL, the whole chain)', () => {
  let chain: FullChainDatabase;
  let config: never;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const owner = randomUUID();
  const workspace = async () => {
    const id = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `w-${id.slice(0, 8)}`, owner]);
    return id;
  };
  const count = async (table: string, ws: string) => (await q(`SELECT count(*)::int AS n FROM public.${table} WHERE workspace_id = $1`, [ws]))[0].n;

  const steps = [{ type: 'pageview', matcher: 'contains', value: '/محصولات' }, { type: 'event', eventName: 'signup' }];
  const funnel = async (ws: string, max: number, name = 'Sales') => (await import('../../../server/services/webAnalytics/eventsService.js'))
    .createFunnel(config, { workspaceId: ws, name, steps, userId: owner, maxFunnels: max });
  const topic = async (ws: string, max: number, label = 'Chat') => (await import('../../../server/services/brandRadar/settingsService.js'))
    .createTopic(config, { workspaceId: ws, label, prompt: `Which chat tool for ${label}?`, userId: owner, maxTopics: max });
  /** What each of several savings at once answered: "saved", or why not. */
  const atOnce = async (saves: Array<Promise<unknown>>) => (await Promise.allSettled(saves))
    .map((r) => (r.status === 'fulfilled' ? 'saved' : (r.reason as { reason?: string }).reason ?? String(r.reason))).sort();

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `plan_limits_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig() as never;
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('saved at once at the limit: exactly the limit is saved', async () => {
    const ws = await workspace();
    expect(await atOnce(Array.from({ length: 6 }, (_, i) => funnel(ws, 2, `Funnel ${i}`))))
      .toEqual([...Array(4).fill('limit_reached'), 'saved', 'saved']);
    expect(await count('web_analytics_funnels', ws)).toBe(2);
    expect(await atOnce(Array.from({ length: 6 }, (_, i) => topic(ws, 3, `Topic ${i}`))))
      .toEqual(['saved', 'saved', 'saved', ...Array(3).fill('topic_limit_reached')]);
    expect(await count('brand_radar_topics', ws)).toBe(3);
  });

  it('the row is the one saved, and another workspace has its own limit', async () => {
    const [ws, other] = [await workspace(), await workspace()];
    const saved = await funnel(ws, 1);
    expect(saved).toMatchObject({ workspace_id: ws, name: 'Sales', steps, created_by: owner });
    expect(await q(`SELECT id, steps FROM public.web_analytics_funnels WHERE workspace_id = $1`, [ws])).toEqual([{ id: saved.id, steps }]);
    const asked = await topic(ws, 1);
    expect(asked).toEqual({ id: expect.any(String), workspaceId: ws, label: 'Chat', prompt: 'Which chat tool for Chat?', createdAt: expect.any(String) });
    expect(await atOnce([funnel(ws, 1), funnel(other, 1), topic(ws, 1, 'Mail'), topic(other, 1)])).toEqual(['limit_reached', 'saved', 'saved', 'topic_limit_reached']);
    expect(await atOnce([funnel(await workspace(), 0)])).toEqual(['limit_reached']);
  });

  it('an event of a session that began before the range is counted, not in the conversion rate', async () => {
    const ws = await workspace();
    const { getTrackedEvents } = await import('../../../server/services/webAnalytics/eventsService.js');
    const session = async (began: string) => String((await q(
      `INSERT INTO public.visitor_sessions (workspace_id, visitor_id, started_at, last_seen_at) VALUES ($1, $2, $3, $3) RETURNING id`, [ws, randomUUID(), began]))[0].id);
    const [before, inside] = [await session('2026-11-30T00:00:00Z'), await session('2026-12-05T10:00:00Z'), await session('2026-12-06T10:00:00Z')];
    for (const id of [before, inside, inside, null]) {
      await q(`INSERT INTO public.web_analytics_events (workspace_id, visitor_session_id, event_name, created_at) VALUES ($1, $2, 'signup', '2026-12-07T10:00:00Z')`, [ws, id]);
    }
    expect(await getTrackedEvents(config, ws, { startDate: '2026-12-02', endDate: '2026-12-10' }))
      .toEqual({ rows: [{ eventName: 'signup', count: 4, uniqueSessions: 2, conversionRate: 0.5 }], truncated: false });
  });

  it('no limit is a missing or negative one; only the backend\'s role may call them; a second run changes nothing', async () => {
    const ws = await workspace();
    for (const max of ['NULL', '-1', '-1']) {
      await q(`SELECT public.web_analytics_funnel_create($1, 'F', '[]', NULL, ${max})`, [ws]);
      await q(`SELECT public.brand_radar_topic_create($1, 'T', 'Q', NULL, ${max})`, [ws]);
    }
    expect([await count('web_analytics_funnels', ws), await count('brand_radar_topics', ws)]).toEqual([3, 3]);
    const callers = async () => q(`SELECT p.proname, r.rolname FROM pg_proc p, pg_roles r
      WHERE p.proname IN ('web_analytics_funnel_create', 'brand_radar_topic_create') AND r.rolname IN ('anon', 'authenticated', 'service_role')
        AND has_function_privilege(r.oid, p.oid, 'EXECUTE') ORDER BY 1, 2`);
    const backendOnly = [
      { proname: 'brand_radar_topic_create', rolname: 'service_role' }, { proname: 'web_analytics_funnel_create', rolname: 'service_role' },
    ];
    expect(await callers()).toEqual(backendOnly);
    const { readFileSync } = await import('node:fs');
    await q(readFileSync('database/migrations/388_analytics_plan_limits.sql', 'utf8'));
    expect(await callers()).toEqual(backendOnly);
  });
});
