// @vitest-environment node
/**
 * 331, 331b and 412 — Super Admin → Database on a real database built by the whole
 * chain, through the real routes and data layer (docs/operations/DATABASE_BACKUPS.md).
 *
 *   lists    every table of public is in exactly one of the four lists, so
 *            each one's fate in a purge was decided by somebody;
 *   purge    'data' deletes the operational rows and nothing else; 'full'
 *            keeps people, the migration ledger, the money archives (which
 *            get the payments that go), the leases and a card still to end;
 *   restore  a backup comes back whole, or nothing changes: rows in any table
 *            order, generated columns, sequences, rows whose parent the file
 *            lacks; a table that cannot be loaded and a half-written file are
 *            refused; a table the file does not hold keeps its rows;
 *   history  old backups are removed however long the history of removed ones;
 *   export   every row once whatever is written meanwhile, the whole
 *            structure in one pass, and the same rights as the source.
 *
 * Driven by TEST_DATABASE_URL; skipped without it. Its databases are its own.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
interface Backup { schema?: string[]; tables: Tables }

const STAMP = Date.now();
const MAIN = `admin_db_tools_331_${STAMP}`;

const admin = randomUUID();
const member = randomUUID();
const wsA = randomUUID();
const wsB = randomUUID();
const contact = randomUUID();
const conversation = randomUUID();
const article = randomUUID();
const payment = randomUUID();
const ledger = randomUUID();
const card = randomUUID();
const site = randomUUID();

async function seed(db: pg.Client): Promise<void> {
  const q = (sql: string, params: unknown[] = []) => db.query(sql, params);
  // The ledger as scripts/migrate-database.sh keeps it.
  await q(`CREATE TABLE _schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  await q(`INSERT INTO _schema_migrations (filename) VALUES ('001_core_tables.sql'), ('331b_admin_export_complete.sql')`);
  for (const [id, name] of [[admin, 'Admin'], [member, 'Member']]) {
    await q(`INSERT INTO profiles (id, email, full_name) VALUES ($1, $2, $3)`, [id, `p-${id.slice(0, 8)}@test.local`, name]);
    await q(`INSERT INTO user_email_notification_prefs (user_id) VALUES ($1)`, [id]);
  }
  await q(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'admin')`, [admin]);
  for (const [i, id] of [wsA, wsB].entries()) {
    await q(`INSERT INTO workspaces (id, name, slug, owner_id) VALUES ($1, $2, $3, $4)`, [id, `Acme ${i}`, `ws-${id.slice(0, 8)}`, member]);
    await q(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [id, member]);
  }
  await q(`INSERT INTO workspace_member_details (workspace_id, user_id, first_name, last_name, work_email_normalized, member_type)
           VALUES ($1, $2, 'A', 'B', 'a@test.local', 'staff')`, [wsA, member]);
  await q(`INSERT INTO workspace_domains (id, workspace_id, domain) VALUES ($1, $2, 'shop.test')`, [site, wsA]);
  await q(`INSERT INTO user_notification_prefs (user_id) VALUES ($1)`, [member]);
  await q(`INSERT INTO user_notification_prefs (user_id, workspace_id, platform) VALUES ($1, $2, 'mobile')`, [member, wsA]);
  // Chats: operational.
  await q(`INSERT INTO contacts (id, workspace_id, name) VALUES ($1, $2, 'Visitor')`, [contact, wsA]);
  await q(`INSERT INTO conversations (id, workspace_id, contact_id) VALUES ($1, $2, $3)`, [conversation, wsA, contact]);
  await q(`INSERT INTO conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'contact', 'سلام "quoted" \\ back')`, [conversation]);
  const session = randomUUID();
  await q(`INSERT INTO visitor_sessions (id, workspace_id, visitor_id) VALUES ($1, $2, 'v1')`, [session, wsA]);
  await q(`INSERT INTO visitor_page_views (workspace_id, visitor_session_id, url) SELECT $1, $2, 'https://shop.test/' || g FROM generate_series(1, 5) g`, [wsA, session]);
  // Content, settings and money: kept by 'data'.
  const category = randomUUID();
  await q(`INSERT INTO knowledge_base_categories (id, workspace_id, slug, name) VALUES ($1, $2, 'c', 'C')`, [category, wsA]);
  await q(`INSERT INTO knowledge_base_articles (id, workspace_id, category_id, slug, title) VALUES ($1, $2, $3, 'a', 'Article')`, [article, wsA, category]);
  await q(`INSERT INTO canned_responses (workspace_id, created_by, locale, shortcut, title, body) VALUES ($1, $2, 'en', 'hi', 'Hi', 'Hello')`, [wsA, member]);
  await q(`INSERT INTO email_suppressions (address, reason, source) VALUES ('gone@test.local', 'hard_bounce', 'test')`);
  await q(`INSERT INTO billing_accounts (workspace_id, currency, balance_minor) VALUES ($1, 'IRR', 5000)`, [wsA]);
  await q(`INSERT INTO billing_account_ledger (id, workspace_id, kind, amount_minor, balance_after, currency, idempotency_key, net_minor, tax_minor)
           VALUES ($1, $2, 'topup', 5000, 5000, 'IRR', 'seed-1', 5000, 0)`, [ledger, wsA]);
  await pay(db, payment, wsA, ledger);
  await q(`INSERT INTO billing_account_cards (id, workspace_id, provider, subscription_id, currency, setup_payment_id, status)
           VALUES ($1, $2, 'paddle', 'sub_1', 'USD', $3, 'active')`, [card, wsA, payment]);
  await q(`INSERT INTO workspace_ai_wallets (workspace_id) VALUES ($1)`, [wsA]);
  await q(`INSERT INTO backup_runs (backup_id, kind, status, started_at, metadata) VALUES ('b1', 'logical', 'succeeded', now(), '{"source":"database_backup"}')`);
  // Two crawls of many pages: a table whose first column repeats.
  for (let i = 0; i < 2; i += 1) {
    const [job, crawl] = [randomUUID(), randomUUID()];
    await q(`INSERT INTO background_jobs (id, workspace_id, job_type, subject_type, subject_id, status) VALUES ($1, $2, 'seo_crawl', 'site', $3, 'completed')`, [job, wsA, site]);
    await q(`INSERT INTO seo_crawls (id, job_id, workspace_id, website_id, canonical_url, user_agent, status) VALUES ($1, $2, $3, $4, 'https://shop.test', 'x', 'completed')`, [crawl, job, wsA, site]);
  }
  await q(`INSERT INTO seo_urls (workspace_id, site_id, normalized_url, url_hash) SELECT $1, $2, 'https://shop.test/p' || g, md5(g::text) FROM generate_series(1, 1300) g`, [wsA, site]);
  await q(`INSERT INTO seo_crawl_url_membership (crawl_id, url_id, workspace_id, site_id)
           SELECT c.id, u.id, $1, $2 FROM seo_crawls c CROSS JOIN seo_urls u ORDER BY md5(u.id::text || c.id::text)`, [wsA, site]);
  await q(`SELECT setval('billing_receipt_seq', 41)`);
}

const pay = (db: pg.Client, id: string, ws: string, ledgerId: string | null) => db.query(
  `INSERT INTO billing_account_payments (id, workspace_id, provider, currency, amount_minor, net_minor, tax_minor, status, completed_at, ledger_id)
   VALUES ($1, $2, 'zarinpal', 'IRR', 5000, 5000, 0, 'succeeded', now(), $3)`, [id, ws, ledgerId]);

suite('331, 331b, 412 — Super Admin → Database (the whole chain, the real routes)', () => {
  let chain: FullChainDatabase;
  let server: Server;
  let sb: SupabaseClient;
  let token: string;
  let root: pg.Client;
  const extra: string[] = [];
  let seededByMigrations: string[] = [];

  const connect = async (name: string) => {
    const url = new URL(DSN!);
    url.pathname = `/${name}`;
    const client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    await client.query('SET client_min_messages = warning');
    return client;
  };
  /** Runs `fn` on a throwaway copy of the seeded database. */
  const onCopy = async (tag: string, fn: (db: pg.Client) => Promise<void>) => {
    const name = `${MAIN}_${tag}`;
    extra.push(name);
    await root.query(`CREATE DATABASE ${name} TEMPLATE ${MAIN}_seeded`);
    const db = await connect(name);
    try { await fn(db); } finally { await db.end(); }
  };
  const counts = async (db: pg.Client): Promise<Record<string, number>> => {
    const { rows } = await db.query<{ t: string }>(`SELECT relname AS t FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`);
    const { rows: [r] } = await db.query<Record<string, string>>(`SELECT ${rows.map((x) => `(SELECT count(*) FROM public."${x.t}") AS "${x.t}"`).join(', ')}`);
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]));
  };
  const list = async (fn: string) => (await chain.db.query<{ t: string[] }>(`SELECT public.${fn}() AS t`)).rows[0].t;
  const http = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/database${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as Row };
  };
  const restore = (body: { payload: unknown }) => http('POST', '/restore', { ...body, confirm: 'RESTORE' });
  const backup = async (full = false) => {
    const res = await http('GET', `/backup${full ? '?full=1' : ''}`);
    expect(res.status).toBe(200);
    return res.body as unknown as Backup;
  };
  /** Every row of public by table, as JSON reads it (12.50 is 12.5): two of these are equal when nothing differs. */
  const contents = async (db: pg.Client) => {
    const out: Record<string, string> = {};
    for (const [t, n] of Object.entries(await counts(db))) {
      if (n === 0) continue;
      const { rows } = await db.query<{ r: Row }>(`SELECT to_jsonb(x) AS r FROM public."${t}" x`);
      out[t] = `${n} ${createHash('md5').update(rows.map((x) => JSON.stringify(x.r)).sort().join('\n')).digest('hex')}`;
    }
    return out;
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, MAIN);
    seededByMigrations = Object.entries(await counts(chain.db)).filter(([, n]) => n > 0).map(([t]) => t);
    await seed(chain.db);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    delete process.env.DATABASE_MAX_ROWS;

    const template = `${MAIN}_seeded`;
    root = await connect('postgres');
    extra.push(template);
    await chain.db.end();
    await root.query(`CREATE DATABASE ${template} TEMPLATE ${MAIN}`);
    chain.db = await connect(MAIN);

    const config = (await import('../../../server/config.js')).loadConfig();
    const { adminDatabaseRouter } = await import('../../../server/routes/adminDatabase.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    sb = (await import('../../../server/supabase.js')).getServiceClient(config) as unknown as SupabaseClient;
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use(cookieParser());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/admin/database', adminDatabaseRouter);
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    token = (await createSession(config as never, { userId: admin, email: `p-${admin.slice(0, 8)}@test.local` })).token;
  }, 600_000);

  afterAll(async () => {
    server?.close();
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    for (const name of extra) await root?.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await root?.end();
    // Reopened in beforeAll, so it is not the client drop() closes.
    await chain?.db.end();
    await chain?.drop();
  }, 120_000);

  // ── The lists ──────────────────────────────────────────────────────────

  it('every table of public is in exactly one of the four purge lists', async () => {
    const named: string[] = [];
    for (const l of ['permanent', 'identity', 'settings', 'operational']) named.push(...await list(`admin_reset_${l}_tables`));
    // A table missing here is kept by 'data' and deleted by 'full': add it to
    // the list it belongs to, in the migration that creates it (331's header).
    expect([...named].sort()).toEqual(Object.keys(await counts(chain.db)).sort());
  });

  it("what ships with the product: every table of settings a new database has rows in is kept by 'full', or said to go", async () => {
    const settings = await list('admin_reset_settings_tables');
    const shipped = await list('admin_reset_shipped_tables');
    expect(shipped.filter((t) => !settings.includes(t))).toEqual([]);
    // Connections and keys, which the code has defaults for, and a trail.
    const goes = ['app_runtime_config', 'ai_billing_audit_log'];
    expect(seededByMigrations.filter((t) => settings.includes(t) && !goes.includes(t) && !shipped.includes(t))).toEqual([]);
  });

  // ── The purge ──────────────────────────────────────────────────────────

  it("'data' empties the operational tables and leaves every other one as it was", () => onCopy('data', async (db) => {
    const operational = await list('admin_reset_operational_tables');
    const before = await contents(db);
    expect(before.conversations && before.contacts && before.visitor_page_views && before.seo_crawls).toBeTruthy();
    const { rows: [{ r }] } = await db.query(`SELECT public.admin_purge_database($1, 'data') AS r`, [admin]);
    expect(r.rows_deleted).toMatchObject({ conversations: 1, contacts: 1, visitor_page_views: 5 });
    expect(await contents(db)).toEqual(Object.fromEntries(Object.entries(before).filter(([t]) => !operational.includes(t))));
    for (const kept of ['_schema_migrations', 'billing_accounts', 'billing_account_ledger', 'knowledge_base_articles',
      'canned_responses', 'email_suppressions', 'data_retention_policies', 'observability_ticker_lease', 'workspace_ai_wallets']) {
      expect((await counts(db))[kept], kept).toBeGreaterThan(0);
    }
  }), 120_000);

  it("'full' keeps people, what ships with the product and what outlives a purge, and archives the money that goes", () => onCopy('full', async (db) => {
    const shipped = await list('admin_reset_shipped_tables');
    const before = await contents(db);
    // What the operator and the workspaces added to those tables.
    await db.query(`UPDATE platform_settings SET region_mode = 'iran', default_locale = 'fa', active_locales = '{fa}'`);
    await db.query(`INSERT INTO platform_branding_localized (locale, platform_name) VALUES ('fa', 'The brand')`);
    await db.query(`INSERT INTO email_templates (workspace_id, edition, slug, locale, subject, html_body)
                    SELECT $1, edition, slug, locale, 'mine', html_body FROM email_templates WHERE workspace_id IS NULL LIMIT 1`, [wsA]);
    await db.query(`INSERT INTO role_permissions (workspace_id, role_slug, permission_key) SELECT $1, role_slug, permission_key FROM role_permissions WHERE workspace_id IS NULL LIMIT 1`, [wsA]);
    await db.query(`UPDATE platform_support_settings SET enabled = true, workspace_id = $1`, [wsB]);
    await db.query(`UPDATE billing_gateways SET is_active = true, config = '{"merchant":"m"}' WHERE provider_name = 'zarinpal'`);
    await db.query(`UPDATE widget_platform_settings SET alert_webhook_url = 'https://hooks.test', alert_webhook_secret = 's'`);
    // What an AI price is counted with: the rate card, the exchange rate, the multiplier.
    await db.query(`UPDATE ai_exchange_rates SET effective_to = now() + interval '1 second' WHERE effective_to IS NULL AND from_currency = 'USD' AND to_currency = 'IRR'`);
    await db.query(`INSERT INTO ai_exchange_rates (from_currency, to_currency, rate, version, effective_from) VALUES ('USD', 'IRR', 987654, 90, now() + interval '1 second')`);
    await db.query(`UPDATE ai_sell_policies SET effective_to = now() + interval '1 second' WHERE effective_to IS NULL AND scope = 'GLOBAL'`);
    await db.query(`INSERT INTO ai_sell_policies (multiplier, version, effective_from) VALUES (3.5, 90, now() + interval '1 second')`);
    await db.query(`INSERT INTO ai_sell_policies (scope, workspace_id, multiplier) VALUES ('WORKSPACE', $1, 2)`, [wsA]);
    const { rows: [{ r }] } = await db.query(`SELECT public.admin_purge_database($1, 'full') AS r`, [admin]);
    expect(r).toMatchObject({ scope: 'full', rows_deleted: { workspaces: 2, billing_account_payments: 1 } });
    const after = await contents(db);
    for (const t of [...shipped.filter((x) => before[x] && !['platform_settings', 'billing_gateways', 'widget_platform_settings', 'ai_exchange_rates', 'ai_sell_policies'].includes(x)),
      'profiles', 'user_roles', 'user_email_notification_prefs', '_schema_migrations', 'backup_runs',
      'observability_ticker_lease', 'ai_billing_recovery_lease', 'realtime_failover_state']) {
      expect(after[t], t).toBe(before[t]);
    }
    expect((await db.query(`SELECT region_mode, default_locale, active_locales FROM platform_settings`)).rows)
      .toEqual([{ region_mode: 'iran', default_locale: 'fa', active_locales: ['fa'] }]);
    expect((await db.query(`SELECT platform_name FROM platform_branding_localized`)).rows).toEqual([{ platform_name: 'The brand' }]);
    expect((await db.query(`SELECT count(*)::int AS n FROM billing_gateways WHERE is_active OR config <> '{}'`)).rows[0].n).toBe(0);
    expect((await counts(db)).billing_gateways).toBe(Number(before.billing_gateways.split(' ')[0]));
    expect((await db.query(`SELECT alert_webhook_url, alert_webhook_secret FROM widget_platform_settings`)).rows)
      .toEqual([{ alert_webhook_url: null, alert_webhook_secret: null }]);
    expect((await db.query(`SELECT rate::float8 AS rate FROM ai_exchange_rates WHERE effective_to IS NULL AND from_currency = 'USD' AND to_currency = 'IRR'`)).rows).toEqual([{ rate: 987654 }]);
    expect((await db.query(`SELECT multiplier::float8 AS multiplier FROM ai_sell_policies WHERE effective_to IS NULL AND scope = 'GLOBAL'`)).rows).toEqual([{ multiplier: 3.5 }]);
    expect((await db.query(`SELECT 1 FROM ai_sell_policies WHERE scope = 'WORKSPACE'`)).rows).toEqual([]);
    // Nothing else is left.
    expect(Object.keys(after).filter((t) => !shipped.includes(t)).sort()).toEqual([
      '_schema_migrations', 'ai_billing_recovery_lease', 'backup_runs', 'billing_account_cards', 'billing_ledger_archive',
      'billing_revenue_archive', 'observability_ticker_lease', 'profiles', 'realtime_failover_state',
      'user_email_notification_prefs', 'user_notification_prefs', 'user_roles',
    ]);
    expect((await db.query(`SELECT payment_id, workspace_name FROM billing_revenue_archive`)).rows).toEqual([{ payment_id: payment, workspace_name: 'Acme 0' }]);
    expect((await db.query(`SELECT ledger_id FROM billing_ledger_archive`)).rows).toEqual([{ ledger_id: ledger }]);
    // The subscription behind the card is still to be ended at the provider.
    expect((await db.query(`SELECT status, cancel_reason FROM billing_account_cards`)).rows).toEqual([{ status: 'canceling', cancel_reason: 'workspace_deleted' }]);
    // A person's own switches stay; those of a workspace went with it.
    expect((await db.query(`SELECT workspace_id FROM user_notification_prefs`)).rows).toEqual([{ workspace_id: null }]);
  }), 120_000);

  it('refuses a scope it does not know and a person who is no admin', async () => {
    await expect(chain.db.query(`SELECT public.admin_purge_database($1, 'all')`, [admin])).rejects.toThrow(/invalid scope/);
    await expect(chain.db.query(`SELECT public.admin_purge_database($1, NULL)`, [admin])).rejects.toThrow(/invalid scope/);
    await expect(chain.db.query(`SELECT public.admin_purge_database($1, 'data')`, [member])).rejects.toThrow(/forbidden/);
    await expect(chain.db.query(`SELECT public.admin_restore_database($1, '{"tables":{"contacts":[]}}')`, [member])).rejects.toThrow(/forbidden/);
  });

  // ── The exports ────────────────────────────────────────────────────────

  it('a table whose first column repeats is read whole, each row once', async () => {
    const file = await backup();
    const pairs = new Set(file.tables.seo_crawl_url_membership.map((r) => `${r.crawl_id} ${r.url_id}`));
    expect(file.tables.seo_crawl_url_membership).toHaveLength(2600);
    expect(pairs.size).toBe(2600);
    // By offset too (the backend before 331b).
    const seen = new Set<string>();
    for (let offset = 0; offset < 2600; offset += 500) {
      const { data } = await sb.rpc('admin_export_table', { _actor_user_id: admin, _table: 'seo_crawl_url_membership', _limit: 500, _offset: offset });
      for (const r of data as Row[]) seen.add(`${r.crawl_id} ${r.url_id}`);
    }
    expect(seen.size).toBe(2600);
  }, 120_000);

  it('rows deleted while a table is read cost no other row', () => onCopy('paging', async (db) => {
    const { exportTablePages } = await import('../../../server/services/database/tableExport.js');
    const direct = {
      rpc: async (fn: string, args: Row) => ({
        data: (await db.query(`SELECT public.${fn}($1, $2, $3, $4) AS r`, [args._actor_user_id, args._table, args._limit, args._after === null ? null : JSON.stringify(args._after)])).rows[0].r,
        error: null,
      }),
    } as unknown as SupabaseClient;
    const kept = new Set((await db.query<{ id: string }>(`SELECT id FROM seo_urls ORDER BY id OFFSET 100`)).rows.map((r) => r.id));
    let first = true;
    const read: string[] = [];
    for await (const page of exportTablePages(direct, admin, 'seo_urls', 400)) {
      read.push(...page.map((r) => String(r.id)));
      if (first) await db.query(`DELETE FROM seo_urls WHERE id IN (SELECT id FROM seo_urls ORDER BY id LIMIT 100)`);
      first = false;
    }
    expect(new Set(read).size).toBe(read.length);
    expect([...kept].filter((id) => !read.includes(id))).toEqual([]);
    // A table without a primary key is read by where its rows are.
    await db.query(`CREATE TABLE no_key AS SELECT g % 3 AS n FROM generate_series(1, 25) g`);
    let rows = 0;
    for await (const page of exportTablePages(direct, admin, 'no_key', 10)) rows += page.length;
    expect(rows).toBe(25);
    await expect(db.query(`SELECT public.admin_export_table_page($1, 'no_such_table')`, [admin])).rejects.toThrow(/unknown table/);
    await expect(db.query(`SELECT public.admin_export_table_page($1, 'seo_urls', 10, '["a","b"]')`, [admin])).rejects.toThrow(/invalid page key/);
  }), 120_000);

  it('the full backup carries the whole structure, not its first thousand statements', async () => {
    const file = await backup(true);
    const { rows } = await chain.db.query<{ s: string }>(`SELECT s FROM public.admin_export_schema_ddl($1) s`, [admin]);
    expect(rows.length).toBeGreaterThan(5000);
    // Plus the exporting functions themselves, which the list leaves out.
    expect(file.schema!.slice(0, rows.length)).toEqual(rows.map((r) => r.s));
    const has = (re: RegExp) => file.schema!.some((s) => re.test(s));
    expect(has(/ADD CONSTRAINT .* FOREIGN KEY/)).toBe(true);
    expect(has(/^CREATE POLICY/)).toBe(true);
    expect(has(/^CREATE TRIGGER/)).toBe(true);
  }, 120_000);

  it('the structure, run once from top to bottom, gives the same database with the same rights', async () => {
    const { fetchSchemaStatements } = await import('../../../server/services/database/selfhostMigration.js');
    const { INVENTORY_SQL, compareInventories } = await import('../../../server/services/database/inventoryCompare.js');
    const name = `${MAIN}_structure`;
    extra.push(name);
    await root.query(`CREATE DATABASE ${name}`);
    const db = await connect(name);
    try {
      await db.query(readFileSync('database/migrations/000a_selfhost_auth_compat.sql', 'utf8'));
      // A hosted target gives everything new to its public roles.
      await db.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
                      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
                      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role`);
      const source = (await chain.db.query(INVENTORY_SQL)).rows[0].inventory;
      expect((await sb.rpc('admin_database_inventory', { _actor_user_id: admin })).data).toEqual(source);
      await db.query('SET check_function_bodies = false');
      for (const stmt of await fetchSchemaStatements(sb, admin, () => undefined)) await db.query(stmt).catch(() => undefined);
      const result = compareInventories(source, (await db.query(INVENTORY_SQL)).rows[0].inventory);
      expect(result.sections.filter((s) => s.missingOnTarget.length || s.extraOnTarget.length)).toEqual([]);
      expect(result.tables.missingOnTarget).toEqual([]);
      expect(result.tables.mismatched.filter((t) => t.missingColumns.length || t.extraColumns.length || t.typeMismatches.length)).toEqual([]);

      const mayRun = async (c: pg.Client) => (await c.query<{ f: string }>(
        `SELECT p.oid::regprocedure::text AS f FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
            AND has_function_privilege('anon', p.oid, 'execute') ORDER BY 1`)).rows.map((r) => r.f);
      expect(await mayRun(db)).toEqual(await mayRun(chain.db));
      expect((await db.query(`SELECT reloptions FROM pg_class WHERE oid = 'public.billing_plans_public'::regclass`)).rows[0].reloptions).toEqual(['security_invoker=on']);
      expect((await db.query(`SELECT to_regtype('public._cls_turn_at') IS NOT NULL AS there, nextval('billing_receipt_seq')::int AS receipt`)).rows[0])
        .toEqual({ there: true, receipt: 42 });
    } finally {
      await db.end();
    }
  }, 240_000);

  it('the one-click migration empties the target first, so no table copied loses its rows to the next', () => onCopy('target', async (db) => {
    await db.query(`UPDATE contacts SET name = 'Old target row'`);
    const { runSelfhostMigration } = await import('../../../server/services/database/selfhostMigration.js');
    const url = new URL(DSN!);
    url.pathname = `/${MAIN}_target`;
    url.searchParams.set('sslmode', 'disable');
    const events: Row[] = [];
    await runSelfhostMigration(sb, admin, { connectionString: url.toString(), includeSchema: false, truncateTarget: true }, (e) => events.push(e));
    expect(events.filter((e) => e.type === 'warn')).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'done' });
    expect(await contents(db)).toEqual(await contents(chain.db));
  }), 240_000);

  // ── The history of backups ─────────────────────────────────────────────

  it('an expired backup is removed whatever number of removed ones came before it', async () => {
    const add = (name: string, first: number, last: number, metadata: Row) => chain.db.query(
      `INSERT INTO backup_runs (backup_id, kind, status, started_at, metadata)
       SELECT $1 || '-' || day, 'logical', 'succeeded', '2025-01-01'::timestamptz + day * interval '1 day', $2 FROM generate_series($3::int, $4::int) day`,
      [name, { source: 'database_backup', ...metadata }, first, last]);
    await add('removed', 1, 450, { pruned_at: '2026-06-01T00:00:00.000Z', location: { type: 'local', file: 'webyar-db-20250101-020000Z-aaaaaaaa.dump' } });
    await add('expired', 451, 451, { location: { type: 'local', file: 'webyar-db-20250102-020000Z-bbbbbbbb.dump' } });
    const { pruneOldBackups } = await import('../../../server/services/backup/databaseBackup.js');
    const config = (await import('../../../server/config.js')).loadConfig();
    expect(await pruneOldBackups(config, { retentionDays: 30 } as never, randomUUID())).toBe(1);
    expect((await chain.db.query(`SELECT metadata ? 'pruned_at' AS p FROM backup_runs WHERE backup_id = 'expired-451'`)).rows).toEqual([{ p: true }]);
    await chain.db.query(`DELETE FROM backup_runs WHERE backup_id ~ '^(removed|expired)-'`);
  });

  // ── The restore (last: it changes the main database) ───────────────────

  it('a file that stopped half way is refused before anything changes', async () => {
    const before = await contents(chain.db);
    const res = await restore({ payload: { schema: ['CREATE TABLE public.never (id int);'], tables: { contacts: [], __error__: 'contacts: canceling statement' } } });
    expect(res).toEqual({ status: 400, body: { error: 'backup_incomplete' } });
    await expect(chain.db.query(`SELECT public.admin_restore_database($1, '{"tables":{"contacts":[],"__error__":"x"}}')`, [admin])).rejects.toThrow(/backup_incomplete/);
    expect(await contents(chain.db)).toEqual(before);
    expect((await chain.db.query(`SELECT to_regclass('public.never') AS t`)).rows[0].t).toBeNull();
  }, 120_000);

  it('a table that cannot be loaded is an error, and nothing changed', async () => {
    const file = await backup();
    const before = await contents(chain.db);
    file.tables.contacts.push({ ...file.tables.contacts[0], id: randomUUID(), workspace_id: null });
    const res = await restore({ payload: file });
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/^contacts: /);
    expect(await contents(chain.db)).toEqual(before);
  }, 120_000);

  it('the full backup brings everything back, and keeps what is newer than it and must stay', async () => {
    const file = await backup(true);
    const before = await contents(chain.db);
    const db = chain.db;
    const asIs = await restore({ payload: file });
    expect(asIs).toMatchObject({ status: 200, body: { schema: { failed_count: 0 }, schemaKept: false } });
    // But for the row that says so, in the change trail.
    expect((await db.query(`SELECT user_id, action, new_value ->> 'with_structure' AS structure FROM audit_logs`)).rows)
      .toEqual([{ user_id: admin, action: 'admin.database.restored', structure: 'true' }]);
    expect(await contents(db)).toEqual({ ...before, ...Object.fromEntries(Object.entries(await contents(db)).filter(([t]) => t.endsWith('_archive') || t === 'audit_logs')) });

    // Life goes on after the backup, and the database is updated.
    const later = randomUUID();
    await pay(db, later, wsB, null);
    await db.query(`INSERT INTO billing_account_cards (workspace_id, provider, subscription_id, currency, setup_payment_id, status)
                    VALUES ($1, 'paddle', 'sub_2', 'USD', $2, 'active'), ($1, 'paddle', 'sub_3', 'USD', NULL, 'canceled')`, [wsB, later]);
    await db.query(`UPDATE workspaces SET name = 'Renamed' WHERE id = $1`, [wsA]);
    await db.query(`DELETE FROM conversations`);
    await db.query(`DELETE FROM knowledge_base_articles`);
    await db.query(`INSERT INTO contacts (workspace_id, name) VALUES ($1, 'Newer')`, [wsB]);
    await db.query(`INSERT INTO _schema_migrations (filename) VALUES ('999_later.sql')`);
    await db.query(`INSERT INTO backup_runs (backup_id, kind, status, started_at) VALUES ('b2', 'logical', 'succeeded', now())`);
    await db.query(`TRUNCATE visitor_page_views RESTART IDENTITY`);

    const res = await restore({ payload: { ...file, schema: ['CREATE TABLE public.older_structure (id int);'] } });
    // The structure here is newer than the file's now, so it stays.
    expect(res).toMatchObject({ status: 200, body: { schema: null, schemaKept: true } });
    expect((await db.query(`SELECT to_regclass('public.older_structure') AS t`)).rows[0].t).toBeNull();
    expect(res.body.result).toMatchObject({ restored: { workspaces: 2, conversations: 1, conversation_messages: 1, workspace_domains: 1 }, skipped: {}, adjusted: {} });

    const changed = ['_schema_migrations', 'audit_logs', 'backup_runs', 'billing_account_cards', 'billing_revenue_archive', 'billing_ledger_archive'];
    const after = await contents(db);
    expect(Object.fromEntries(Object.entries(after).filter(([t]) => !changed.includes(t))))
      .toEqual(Object.fromEntries(Object.entries(before).filter(([t]) => !changed.includes(t))));
    expect((await db.query(`SELECT count(*)::int AS n FROM _schema_migrations WHERE filename = '999_later.sql'`)).rows[0].n).toBe(1);
    expect((await db.query(`SELECT backup_id FROM backup_runs ORDER BY 1`)).rows.map((r) => r.backup_id)).toEqual(['b1', 'b2']);
    // The payment made after the backup stays in the revenue report's archive.
    expect((await db.query(`SELECT count(*)::int AS n FROM billing_revenue_archive WHERE payment_id = $1`, [later])).rows[0].n).toBe(1);
    // A card saved after it is still to be ended at the provider; the file's own card is as it was.
    expect((await db.query(`SELECT subscription_id, status, cancel_reason, setup_payment_id, sync_version::int AS version, next_sync_at <= now() AS due
                              FROM billing_account_cards ORDER BY 1`)).rows).toEqual([
      { subscription_id: 'sub_1', status: 'active', cancel_reason: null, setup_payment_id: payment, version: 1, due: true },
      { subscription_id: 'sub_2', status: 'canceling', cancel_reason: 'restored', setup_payment_id: null, version: 2, due: true },
    ]);
    // The counters go on after the loaded rows, and foreign keys hold again.
    await db.query(`INSERT INTO visitor_page_views (workspace_id, visitor_session_id, url) SELECT workspace_id, visitor_session_id, 'https://shop.test/new' FROM visitor_page_views LIMIT 1`);
    await expect(db.query(`INSERT INTO contacts (workspace_id, name) VALUES ($1, 'x')`, [randomUUID()])).rejects.toThrow(/foreign key/);
  }, 240_000);

  it('a row whose parent came too late for the file follows its key, and a repeated row is loaded once', async () => {
    const file = await backup();
    const orphan = randomUUID();
    file.tables.conversations.push({ ...file.tables.conversations[0], id: orphan, contact_id: randomUUID() });
    file.tables.conversation_messages.push(
      { ...file.tables.conversation_messages[0], id: randomUUID(), conversation_id: randomUUID() },
      file.tables.conversation_messages[0],
    );
    const res = await restore({ payload: file });
    expect(res).toMatchObject({ status: 200 });
    expect(res.body.result).toMatchObject({
      skipped: { conversation_messages: 1 },
      adjusted: { conversations_contact_id_fkey: 1, conversation_messages_conversation_id_fkey: 1 },
    });
    expect((await chain.db.query(`SELECT contact_id FROM conversations WHERE id = $1`, [orphan])).rows).toEqual([{ contact_id: null }]);
    expect((await chain.db.query(`SELECT count(*)::int AS n FROM conversation_messages`)).rows[0].n).toBe(1);
  }, 120_000);

  it('without the word that confirms it, nothing is replaced', async () => {
    const before = await contents(chain.db);
    const res = await http('POST', '/restore', { payload: await backup() });
    expect(res).toEqual({ status: 400, body: { error: 'Confirmation required' } });
    expect(await contents(chain.db)).toEqual(before);
  }, 120_000);

  it('rows refused after the structure of a full backup take that structure back too', async () => {
    const before = await contents(chain.db);
    const contacts = (await backup()).tables.contacts;
    const file = { schema: ['CREATE TABLE public.from_the_file (id int);'], tables: {
      _schema_migrations: (await chain.db.query(`SELECT filename FROM _schema_migrations`)).rows,
      contacts: [{ ...contacts[0], workspace_id: null }],
    } };
    const res = await restore({ payload: file });
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/^contacts: /);
    expect((await chain.db.query(`SELECT to_regclass('public.from_the_file') AS t`)).rows[0].t).toBeNull();
    expect(await contents(chain.db)).toEqual(before);
  }, 120_000);

  it('the error names the table and quotes nothing of the file', async () => {
    const before = await contents(chain.db);
    const contacts = (await backup()).tables.contacts;
    const res = await restore({ payload: { tables: { contacts: [{ ...contacts[0], created_at: 'a private note' }] } } });
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/^contacts: /);
    expect(JSON.stringify(res.body)).not.toContain('private note');
    expect(await contents(chain.db)).toEqual(before);
  }, 120_000);

  it('rows of a table this database does not have are an error, not left out in silence', async () => {
    const before = await contents(chain.db);
    const file = await backup();
    expect((await restore({ payload: { tables: { ...file.tables, gone_table: [{ id: 1 }] } } })))
      .toEqual({ status: 500, body: { error: 'gone_table: this database has no such table' } });
    expect(await contents(chain.db)).toEqual(before);
    // Without rows there is nothing to lose.
    expect((await restore({ payload: { tables: { ...file.tables, gone_table: [] } } })).status).toBe(200);
  }, 120_000);

  it('a table the file does not hold keeps its rows, but for those whose parent is gone', async () => {
    const db = chain.db;
    const file = await backup();
    // The file is older than these tables: they refer to workspaces, payments and ledger rows.
    const newer = ['workspace_ai_model_choice', 'billing_card_transfers', 'billing_account_cards'];
    for (const t of newer) delete file.tables[t];
    const wsLater = randomUUID();
    await db.query(`INSERT INTO workspaces (id, name, slug, owner_id) VALUES ($1, 'Later', 'later', $2)`, [wsLater, member]);
    for (const ws of [wsA, wsLater]) {
      await db.query(`INSERT INTO workspace_ai_model_choice (workspace_id, provider, model_key) VALUES ($1, 'openai', 'm')`, [ws]);
    }
    await db.query(`INSERT INTO billing_card_transfers (workspace_id, net_minor, amount_minor, receipt_key, receipt_mime, receipt_size, payment_id, ledger_id)
                    VALUES ($1, 5000, 5000, 'k', 'image/png', 1, $2, $3)`, [wsA, payment, ledger]);
    await db.query(`INSERT INTO billing_account_cards (workspace_id, provider, subscription_id, currency, status) VALUES ($1, 'paddle', 'sub_later', 'USD', 'active')`, [wsLater]);
    const later = randomUUID();
    await pay(db, later, wsLater, null);

    const res = await restore({ payload: file });
    expect(res).toMatchObject({ status: 200 });
    expect(res.body.result).toMatchObject({ adjusted: { workspace_ai_model_choice_workspace_fkey: 1 } });
    expect((await db.query(`SELECT workspace_id FROM workspace_ai_model_choice`)).rows).toEqual([{ workspace_id: wsA }]);
    // What it refers to came back under the same id, so the reference is there too.
    expect((await db.query(`SELECT workspace_id, payment_id, ledger_id FROM billing_card_transfers`)).rows)
      .toEqual([{ workspace_id: wsA, payment_id: payment, ledger_id: ledger }]);
    // A card kept goes on; one of a workspace that is gone is ended at the provider.
    expect((await db.query(`SELECT subscription_id, status, setup_payment_id FROM billing_account_cards
                              WHERE subscription_id IN ('sub_1', 'sub_later') ORDER BY 1`)).rows).toEqual([
      { subscription_id: 'sub_1', status: 'active', setup_payment_id: payment },
      { subscription_id: 'sub_later', status: 'canceling', setup_payment_id: null },
    ]);
    // Money that went is in the archive, and the archive's triggers are as they were.
    expect((await db.query(`SELECT count(*)::int AS n FROM billing_revenue_archive WHERE payment_id = $1`, [later])).rows[0].n).toBe(1);
    expect((await db.query(`SELECT DISTINCT tgenabled::text AS e FROM pg_trigger
                             WHERE tgname IN ('trg_billing_account_payments_archive', 'trg_billing_account_ledger_archive')`)).rows).toEqual([{ e: 'O' }]);
  }, 240_000);

  it('nothing else writes to a replaced table until the restore is done, one a kept table refers to included', async () => {
    const db = chain.db;
    const file = await backup();
    delete file.tables.workspace_ai_model_choice;
    await db.query('BEGIN');
    try {
      await db.query(`SELECT public.admin_restore_database($1, $2)`, [admin, JSON.stringify(file)]);
      const { rows } = await db.query<{ t: string }>(
        `SELECT relation::regclass::text AS t FROM pg_locks
          WHERE pid = pg_backend_pid() AND locktype = 'relation' AND mode = 'AccessExclusiveLock'`);
      const locked = rows.map((r) => r.t);
      expect(locked).toEqual(expect.arrayContaining(['workspaces', 'contacts']));
      expect(locked).not.toContain('workspace_ai_model_choice');
    } finally {
      await db.query('ROLLBACK');
    }
  }, 120_000);

  it('money a file from before it does not hold stays, and is archived with a workspace that goes', async () => {
    const db = chain.db;
    const file = await backup();
    for (const t of ['billing_account_payments', 'billing_account_ledger', 'billing_card_transfers', 'billing_account_cards']) delete file.tables[t];
    const wsLater = randomUUID();
    const later = randomUUID();
    await db.query(`INSERT INTO workspaces (id, name, slug, owner_id) VALUES ($1, 'Later', 'later', $2)`, [wsLater, member]);
    await pay(db, later, wsLater, null);

    expect((await restore({ payload: file })).status).toBe(200);
    expect((await db.query(`SELECT id, ledger_id FROM billing_account_payments`)).rows).toEqual([{ id: payment, ledger_id: ledger }]);
    expect((await db.query(`SELECT id FROM billing_account_ledger`)).rows).toEqual([{ id: ledger }]);
    expect((await db.query(`SELECT count(*)::int AS n FROM billing_revenue_archive WHERE payment_id = $1`, [later])).rows[0].n).toBe(1);
  }, 240_000);

  it('server only: no visitor or signed-in role may run any of it', async () => {
    const { rows } = await chain.db.query<{ f: string }>(
      `SELECT p.oid::regprocedure::text AS f FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^admin_(reset|export|purge|restore|apply|database|list_export)'
          AND (has_function_privilege('anon', p.oid, 'execute') OR has_function_privilege('authenticated', p.oid, 'execute')
               OR NOT has_function_privilege('service_role', p.oid, 'execute'))`);
    expect(rows).toEqual([]);
  });
});
