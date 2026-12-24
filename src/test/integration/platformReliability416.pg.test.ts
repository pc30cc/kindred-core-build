// @vitest-environment node
/**
 * Migrations 416 to 416f and the code beside them, on a database built by the
 * whole chain:
 *
 *   · the hourly reliability figures read the events the platform writes, and
 *     minutes covered by two actions at once count once (416);
 *   · the built-in uptime rule names an SLO that exists, and starts off (416b);
 *   · a crawl beside an ended job is closed (416c);
 *   · an auto action or an enforcement action an admin ended is not started
 *     again for what was going on then (416d, autoActions.ts,
 *     enforcementEngine.ts);
 *   · the built-in heap alert compares the heap with its limit (416f).
 *
 * 416e (an SEO run ends with its job) is in seoRunStart.pg.test.ts.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;

suite('416 — reliability figures and overridden actions', () => {
  let chain: FullChainDatabase;
  let config: never;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
  const again = async (prefix: string) => {
    const dir = resolve(process.cwd(), 'database/migrations');
    const file = readdirSync(dir).find((f) => f.startsWith(`${prefix}_`))!;
    await applyMigrationSql(chain.db, readFileSync(resolve(dir, file), 'utf8'));
  };

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    chain = await createFullChainDatabase(DSN!, `reliability416_${Date.now()}`);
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
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    await q('DELETE FROM public.auto_action_events');
    await q('DELETE FROM public.alert_events');
    await q('DELETE FROM public.enforcement_actions');
    await q('DELETE FROM public.slo_breach_events');
  });

  describe('the hourly figures', () => {
    /** An action from `from` to `to` minutes of the hour rolled up. */
    const action = (type: string, from: number, to: number, details: Row = {}) => q(
      `INSERT INTO public.auto_action_events (definition_id, action_slug, action_type, state, started_at, expires_at, ended_at, details)
       SELECT id, slug, action_type, 'expired', h + make_interval(mins => $2), h + interval '2 hours', h + make_interval(mins => $3), $4
         FROM public.auto_action_definitions, LATERAL (SELECT date_trunc('hour', now()) - interval '1 hour' AS h) x
        WHERE action_type = $1 LIMIT 1`, [type, from, to, JSON.stringify(details)]);
    const rollUp = async () => {
      await q('SELECT public.sla_reliability_rollup_and_prune()');
      const row = await one(`SELECT * FROM public.sla_reliability_hourly WHERE scope_type = 'platform' ORDER BY bucket_hour DESC LIMIT 1`);
      return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' && /^[\d.]+$/.test(v) ? Number(v) : v]));
    };

    it('an hour with nothing in it is a full one', async () => {
      expect(await rollUp()).toMatchObject({ uptime_pct: 100, realtime_availability_pct: 100, degraded_minutes: 0, forced_polling_minutes: 0 });
    });

    it('count degraded mode, forced polling and stopped typing, and time shared by two once', async () => {
      await action('mark_system_degraded', 0, 15);
      await action('force_polling_mode', 10, 25);
      await action('disable_typing_temporarily', 40, 45);
      await action('priority_only_mode', 45, 60);
      expect(await rollUp()).toMatchObject({ degraded_minutes: 30, uptime_pct: 50, forced_polling_minutes: 15, realtime_availability_pct: 75 });
    });

    it('count only the minutes inside the hour', async () => {
      await action('mark_system_degraded', -30, 12);
      await action('mark_system_degraded', 54, 90);
      expect(await rollUp()).toMatchObject({ degraded_minutes: 18, uptime_pct: 70 });
    });

    it('leave out an answer to a missed target and an action for one workspace', async () => {
      await action('mark_system_degraded', 0, 30, { source: 'enforcement_engine', trigger_type: 'slo_breach', scope_type: 'platform' });
      await action('force_polling_mode', 0, 30, { source: 'enforcement_engine', trigger_type: 'alert_rate', scope_type: 'workspace' });
      expect(await rollUp()).toMatchObject({ uptime_pct: 100, realtime_availability_pct: 100 });
      await action('mark_system_degraded', 0, 6, { source: 'enforcement_engine', trigger_type: 'alert_rate', scope_type: 'platform' });
      expect(await rollUp()).toMatchObject({ uptime_pct: 90 });
    });

    it('count the failover engine\'s moves, for the platform and per provider', async () => {
      const kinds = [['failover', 'supabase'], ['last_resort', 'polling'], ['failback', 'centrifugo'], ['lock_applied', 'centrifugo']];
      for (const [kind, vendor] of kinds) {
        await q(`INSERT INTO public.realtime_provider_audit (action, vendor, created_at)
                 VALUES ($1, $2, date_trunc('hour', now()) - interval '10 minutes')`, [`failover_engine:${kind}`, vendor]);
      }
      expect(await rollUp()).toMatchObject({ failover_count: 2, recovery_count: 1 });
      expect(await q(`SELECT scope_key, failover_count, recovery_count FROM public.sla_reliability_hourly WHERE scope_type = 'provider' ORDER BY scope_key`)).toEqual([
        { scope_key: 'centrifugo', failover_count: 0, recovery_count: 1 },
        { scope_key: 'polling', failover_count: 1, recovery_count: 0 },
        { scope_key: 'supabase', failover_count: 1, recovery_count: 0 },
      ]);
    });
  });

  it('every built-in rule names an SLO that exists; the uptime rule starts off, and an admin\'s switch stays', async () => {
    expect(await q(`SELECT r.slug FROM public.enforcement_rules r
                     WHERE r.trigger_type = 'slo_breach'
                       AND NOT EXISTS (SELECT 1 FROM public.slo_definitions d WHERE d.slug = r.condition_json->>'slo_slug')`)).toEqual([]);
    const rule = () => one(`SELECT condition_json, enabled FROM public.enforcement_rules WHERE slug = 'platform_uptime_breach_degraded'`);
    expect(await rule()).toEqual({ condition_json: { slo_slug: 'platform_uptime_24h', min_consecutive_breaches: 1 }, enabled: false });
    await q(`UPDATE public.enforcement_rules SET enabled = true WHERE slug = 'platform_uptime_breach_degraded'`);
    await again('416b');
    expect(await rule()).toMatchObject({ enabled: true });
    // A built-in rule's shape is pinned as before.
    await expect(q(`UPDATE public.enforcement_rules SET condition_json = '{}' WHERE slug = 'platform_uptime_breach_degraded'`)).rejects.toThrow('builtin');
    await q(`UPDATE public.enforcement_rules SET enabled = false WHERE slug = 'platform_uptime_breach_degraded'`);
  });

  it('the heap alert measures the heap against its limit, and an alert of the old measure ends', async () => {
    const rule = () => one(`SELECT metric, warn_threshold::float8 AS warn, critical_threshold::float8 AS critical, enabled FROM public.alert_rules WHERE slug = 'heap_usage_high'`);
    expect(await rule()).toEqual({ metric: 'heap_used_over_limit', warn: 0.75, critical: 0.9, enabled: true });

    await q(`UPDATE public.alert_rules SET metric = 'heap_used_over_total', warn_threshold = 0.8 WHERE slug = 'heap_usage_high'`);
    const open = (slug: string) => q(
      `INSERT INTO public.alert_events (rule_id, rule_slug, severity, state, window_seconds, details, webhook_status, webhook_attempts)
       SELECT id, slug, 'critical', 'open', 600, '{"opened": {"severity": "critical"}}', 'failed', 5 FROM public.alert_rules WHERE slug = $1`, [slug]);
    await open('heap_usage_high');
    await open('rss_memory_high');
    await again('416f');
    // What an admin set stays; only this rule's alert ends, as the server ends one.
    expect(await rule()).toMatchObject({ metric: 'heap_used_over_limit', warn: 0.8 });
    const alerts = () => q(`SELECT rule_slug, state, severity, resolved_at IS NOT NULL AS ended, webhook_status, webhook_attempts, details->'opened'->>'severity' AS opened,
                                   details->'resolved'->>'reason' AS reason FROM public.alert_events ORDER BY rule_slug, fired_at`);
    expect(await alerts()).toEqual([
      { rule_slug: 'heap_usage_high', state: 'resolved', severity: 'critical', ended: true, webhook_status: 'pending', webhook_attempts: 0, opened: 'critical', reason: 'measure_changed' },
      { rule_slug: 'rss_memory_high', state: 'open', severity: 'critical', ended: false, webhook_status: 'failed', webhook_attempts: 5, opened: 'critical', reason: null },
    ]);

    // An alert of the new measure is not touched by a second run.
    await open('heap_usage_high');
    await again('416f');
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved', 'open', 'open']);
    await q(`UPDATE public.alert_rules SET warn_threshold = 0.75 WHERE slug = 'heap_usage_high'`);
  });

  it('a crawl left open beside an ended job is closed, one that runs is not', async () => {
    const [owner, ws, site] = [randomUUID(), randomUUID(), randomUUID()];
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `o-${owner.slice(0, 8)}@example.test`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_domains (id, workspace_id, domain) VALUES ($1, $2, $3)`, [site, ws, `site-${ws.slice(0, 8)}.test`]);
    const crawl = async (jobStatus: string, status: string) => {
      const job = await one(`INSERT INTO public.background_jobs (workspace_id, job_type, subject_type, subject_id, status)
                             VALUES ($1, 'seo_crawl', 'seo_site', $2, $3) RETURNING id`, [ws, site, jobStatus]);
      return (await one(`INSERT INTO public.seo_crawls (workspace_id, website_id, job_id, canonical_url, user_agent, status)
                         VALUES ($1, $2, $3, 'https://site.test/', 'test', $4) RETURNING id`, [ws, site, job.id, status])).id;
    };
    const [left, runs, done] = [await crawl('failed', 'running'), await crawl('running', 'running'), await crawl('completed', 'completed')];
    await again('416c');
    await again('416c');
    const rows = await q('SELECT id, status, error_category, finished_at IS NOT NULL AS ended FROM public.seo_crawls WHERE workspace_id = $1', [ws]);
    expect(rows.find((r) => r.id === left)).toMatchObject({ status: 'failed', error_category: 'internal_error', ended: true });
    expect(rows.find((r) => r.id === runs)).toMatchObject({ status: 'running' });
    expect(rows.find((r) => r.id === done)).toMatchObject({ status: 'completed', error_category: null });
  });

  describe('an action an admin ended', () => {
    const alert = async (slug: string, severity: string, minutesAgo: number) => (await one(
      `INSERT INTO public.alert_events (rule_id, rule_slug, severity, state, window_seconds, fired_at)
       SELECT id, slug, $2, 'open', 600, now() - make_interval(mins => $3) FROM public.alert_rules WHERE slug = $1 RETURNING id`, [slug, severity, minutesAgo])).id;
    /** Everything started an hour ago, so that no cooldown is left. */
    const past = () => Promise.all([
      q(`UPDATE public.auto_action_events SET started_at = now() - interval '1 hour'`),
      q(`UPDATE public.enforcement_actions SET created_at = now() - interval '1 hour'`),
    ]);
    const active = async () => (await q(`SELECT action_type FROM public.auto_action_events WHERE state = 'active' ORDER BY action_type`)).map((r) => r.action_type);
    const end = async (type: string) => {
      const { overrideActiveAction } = await import('../../../server/services/observability/autoActions.js');
      const row = await one(`SELECT id FROM public.auto_action_events WHERE action_type = $1 AND state = 'active'`, [type]);
      expect(await overrideActiveAction(config, row.id as string)).toBe(true);
      await past();
    };
    const cycle = async () => (await import('../../../server/services/observability/autoActions.js')).runAutoActionCycle(config);

    it('stays ended while the alerts open at that time are, and starts for a later one', async () => {
      const slugs = (await q('SELECT slug FROM public.alert_rules ORDER BY slug LIMIT 2')).map((r) => r.slug as string);
      // Both ways an action starts: by its own alert rule (in the database)
      // and by any critical alert (in the server).
      await q(`UPDATE public.auto_action_definitions SET enabled = true, trigger_rule_slug = $1, min_severity = 'warn' WHERE action_type = 'disable_typing_temporarily'`, [slugs[0]]);
      await alert(slugs[0], 'critical', 20);
      await alert(slugs[1], 'critical', 10);
      await cycle();
      const both = ['disable_typing_temporarily', 'mark_system_degraded'];
      expect(await active()).toEqual(both);

      await end('disable_typing_temporarily');
      await end('mark_system_degraded');
      await cycle();
      expect(await active()).toEqual([]);

      await q(`UPDATE public.alert_events SET state = 'resolved', severity = 'resolved' WHERE rule_slug = $1`, [slugs[0]]);
      await alert(slugs[0], 'critical', 0);
      await cycle();
      expect(await active()).toEqual(both);
    });

    it('an action that ran out is started again while its alert is open', async () => {
      const { slug } = await one('SELECT slug FROM public.alert_rules ORDER BY slug LIMIT 1');
      await alert(slug as string, 'critical', 20);
      await cycle();
      await q(`UPDATE public.auto_action_events SET state = 'expired', ended_at = now(), started_at = now() - interval '1 hour'`);
      await cycle();
      expect(await active()).toContain('mark_system_degraded');
    });

    it('is not started again by an enforcement rule for the same breach', async () => {
      const enforce = async () => (await import('../../../server/services/observability/enforcementEngine.js')).runEnforcementCycle(config);
      const breach = () => q(
        `INSERT INTO public.slo_breach_events (slo_id, slo_slug, scope_type, scope_key, state, target_value, target_type, consecutive_breaches)
         SELECT id, slug, 'platform', 'platform', 'open', target_value, target_type, 3 FROM public.slo_definitions WHERE slug = 'first_response_time_p95'`);
      await breach();
      await enforce();
      expect(await active()).toEqual(['slow_mode_messages', 'throttle_new_conversations']);

      await end('slow_mode_messages');
      await q(`UPDATE public.auto_action_events SET state = 'expired', ended_at = now() WHERE state = 'active'`);
      await enforce();
      expect(await active()).toEqual(['throttle_new_conversations']);

      await q(`UPDATE public.slo_breach_events SET state = 'resolved', resolved_at = now()`);
      await q(`UPDATE public.auto_action_events SET state = 'expired', ended_at = now() WHERE state = 'active'`);
      await past();
      await breach();
      await enforce();
      expect(await active()).toEqual(['slow_mode_messages', 'throttle_new_conversations']);
    });

    it('is not started again by the alert rate for the alerts of that time', async () => {
      const enforce = async () => (await import('../../../server/services/observability/enforcementEngine.js')).runEnforcementCycle(config);
      const { slug } = await one('SELECT slug FROM public.alert_rules ORDER BY slug LIMIT 1');
      for (let i = 1; i <= 5; i++) await alert(slug as string, 'critical', i);
      await enforce();
      expect(await active()).toEqual(['operator_load_shedding', 'priority_only_mode']);
      await end('priority_only_mode');
      await end('operator_load_shedding');
      await enforce();
      expect(await active()).toEqual([]);
      for (let i = 0; i < 5; i++) await alert(slug as string, 'critical', 0);
      await enforce();
      expect(await active()).toEqual(['operator_load_shedding', 'priority_only_mode']);
    });
  });
});
