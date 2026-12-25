/**
 * Minimal `auth` schema stub for running the self-host migration chain
 * against plain PostgreSQL in a test environment with no Supabase/GoTrue
 * instance available (see aiKbTailMigrationCompatibility.pg.test.ts's own
 * disclaimer — the real, complete chain is proven by the dedicated CI jobs
 * that run against the actual `supabase/postgres` image, which already
 * ships a real `auth` schema).
 *
 * Every statement here is `IF NOT EXISTS`/`CREATE OR REPLACE`, so running
 * this against a database that ALREADY has a real `auth` schema (i.e. real
 * CI) is a harmless no-op, not a conflict.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROLE_BOOTSTRAP, applyMigrationSql, type PgQueryable } from './pgMigrationChain';

export async function applyAuthSchemaStub(db: PgQueryable): Promise<void> {
  await db.query(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text,
      encrypted_password text,
      email_confirmed_at timestamptz,
      phone text,
      raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULL::text $$;
    CREATE TABLE IF NOT EXISTS auth.sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      refreshed_at timestamptz,
      not_after timestamptz,
      user_agent text,
      ip inet
    );
  `);
}

/**
 * database/migrations/*.sql in filename order, minus these.
 *
 * 017 and 018 used to be skipped here: they reference base product tables
 * (`widget_smart_rules` for 017, `call_sessions`/`call_queue_entries` for
 * 018) that no earlier self-host migration created, so a fresh, unexcluded
 * chain failed at 017 with "relation public.widget_smart_rules does not
 * exist". That gap — plus the same one behind 047/056/064/067
 * (`billing_plans`, `ai_agent_settings`, `widget_prechat_settings`) — is now
 * closed by `016a_selfhost_product_parity_base_tables.sql` and
 * `084_selfhost_parity_table_policies.sql`, so the whole chain replays
 * against an empty database with ON_ERROR_STOP=1.
 *
 * Four files are excluded, and only because of how this helper re-applies
 * the chain:
 *
 * - 223 drops `operator_activity_samples`, which 016 creates (the base range,
 *   installed once per database) and 129 indexes (the range re-applied on
 *   every call). After one call had run 223, the next call's re-application
 *   of 129 found no table.
 * - 251 brings the schema to production's: it drops columns and replaces
 *   constraints that older files name — the commerce `deleted_at` columns
 *   148 indexes, the billing period source check 113 and 122 set. After one call had
 *   run 251, the next call's re-application of those files failed.
 * - 268 moves billing v2's tables, which 113 and its neighbours create, into
 *   the schema billing_v2_archive and drops nine workspace_subscriptions
 *   columns they add. The next call's re-application of those files creates
 *   the tables in public again, empty, beside the archived ones, and 268
 *   then refuses to choose between the two (billing_v2_archive_conflict).
 * - 316b lets an audit row outlive its person: it drops the foreign key 026
 *   adds. The next call's re-application of 026 adds it back and checks every
 *   row, those of people an earlier suite deleted included.
 *
 * Shipped migrations are never edited, and a real runner applies each file
 * exactly once (the _schema_migrations ledger), so both are proven where that
 * holds: the plain-PostgreSQL CI jobs replay the whole chain with
 * scripts/migrate-database.sh, productionParity251.pg.test.ts builds its
 * own database with the whole chain and exercises what 251 brings, and
 * billingV2Archive.pg.test.ts and deleteOwnAccount316.pg.test.ts do the same
 * for 268 and 316b.
 */
export const AUTH_CHAIN_EXCLUDED_FILES = new Set<string>([
  '223_drop_operator_activity_samples.sql',
  '251_production_parity.sql',
  '268_billing_v2_archive.sql',
  '316b_shared_rows_outlive_their_author.sql',
]);


/**
 * Ensures the full auth-relevant self-host migration chain (000 through the
 * newest 0NN_*.sql, minus AUTH_CHAIN_EXCLUDED_FILES) is installed on `db`,
 * safe to call from MULTIPLE test files sharing ONE database in the same
 * CI run (this repo's "Integration tests" job runs every src/test/integration
 * .pg.test.ts file — except the dedicated AI-KB-tail one — against a single
 * shared `app` database with --no-file-parallelism).
 *
 * 001-023 contain non-idempotent DDL (bare `CREATE POLICY`, no `IF NOT
 * EXISTS`) — by design, since a real deployment only ever runs each
 * migration once. Re-running them because a SECOND test file's beforeAll
 * shares the database a FIRST file's beforeAll already set up would fail
 * with "policy already exists". So this only installs that base range
 * once per database (guarded by `to_regclass('public.profiles')`), then
 * ALWAYS (re)applies 024+ — those are all `CREATE TABLE IF NOT EXISTS` /
 * `DROP POLICY IF EXISTS; CREATE POLICY` / `CREATE OR REPLACE FUNCTION`,
 * deliberately safe to apply repeatedly, which is exactly what lets
 * multiple auth .pg.test.ts files each reason about 024-032 in isolation
 * without needing to coordinate who "owns" installing them.
 */
export async function ensureAuthChainInstalled(db: PgQueryable): Promise<void> {
  // Only the `auth` schema is stubbed, because only `auth` comes from
  // outside this repository — GoTrue owns it and ships its own migrations.
  //
  // `call_center_settings`, `platform_branding` and `billing_payments` used
  // to be conjured here too. They are `database/migrations`' own tables and
  // it never created them, so creating them for the tests meant every suite
  // ran against a schema no deployment could have: the chain itself stopped
  // at 101 on a missing `call_center_settings` while these tests were green.
  // 100a creates all six for real; a fixture that invents a missing table
  // does not find the missing table, it hides it.
  await applyAuthSchemaStub(db);

  const dir = resolve(process.cwd(), 'database/migrations');
  const allFiles = readdirSync(dir)
    .filter((f) => f.endsWith('.sql') && !AUTH_CHAIN_EXCLUDED_FILES.has(f))
    .sort();

  // "Installed" means the real base, not whatever an earlier suite left behind
  // on the shared database: entitlementFanoutConsumer, for one, replaces
  // public.workspaces with a one-column stub. A schema whose workspaces has
  // no owner_id cannot take 001 (CREATE TABLE IF NOT EXISTS keeps the stub)
  // or 026, so such a schema is reset and installed afresh. The same goes for
  // the AI-KB stubs aiKbMutationStateMachine and entitlementFanoutQueue put in
  // place of knowledge_base_articles / ai_kb_generated_articles: 239 indexes
  // their real columns (created_at among them), which the stubs lack.
  const { rows } = await db.query(`
    SELECT to_regclass('public.profiles') IS NOT NULL AS profiles,
           to_regclass('public.workspaces') IS NOT NULL AS workspaces,
           EXISTS (
             SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'workspaces' AND column_name = 'owner_id'
           ) AS owner_id,
           EXISTS (
             SELECT 1 FROM (VALUES ('knowledge_base_articles'), ('ai_kb_generated_articles')) AS t(name)
              WHERE to_regclass('public.' || t.name) IS NOT NULL
                AND NOT EXISTS (
                  SELECT 1 FROM information_schema.columns c
                   WHERE c.table_schema = 'public' AND c.table_name = t.name AND c.column_name = 'created_at'
                )
           ) AS ai_kb_stub`);
  let baseAlreadyInstalled = !!rows[0]?.profiles && !!rows[0]?.owner_id;
  if ((rows[0]?.workspaces && !rows[0]?.owner_id) || rows[0]?.ai_kb_stub) {
    await db.query('DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS auth CASCADE; CREATE SCHEMA public;');
    await applyAuthSchemaStub(db);
    baseAlreadyInstalled = false;
  }

  const baseFiles = allFiles.filter((f) => Number(f.slice(0, 3)) < 24);
  const authFiles = allFiles.filter((f) => Number(f.slice(0, 3)) >= 24);

  if (!baseAlreadyInstalled) {
    await applyMigrationSql(db, readFileSync(resolve(process.cwd(), ROLE_BOOTSTRAP), 'utf8'));
    for (const file of baseFiles.filter((f) => `database/migrations/${f}` !== ROLE_BOOTSTRAP)) {
      await applyMigrationSql(db, readFileSync(resolve(dir, file), 'utf8'));
    }
  }

  // 099 checks that it seeded every verification purpose switched off. On a
  // database that already has 411c (sign-up codes on) that is no longer so:
  // the switches are put back once the chain has run again.
  const hasSwitches = !!(await db.query(`SELECT to_regclass('public.verification_purpose_settings') IS NOT NULL AS ok`)).rows[0]?.ok;
  const switchedOn = hasSwitches
    ? (await db.query('UPDATE public.verification_purpose_settings SET admin_enabled = false WHERE admin_enabled RETURNING purpose')).rows.map((r) => r.purpose)
    : [];

  // Through applyMigrationSql, like psql: a migration may build an index
  // CONCURRENTLY, which one multi-statement query cannot run.
  for (const file of authFiles) {
    await applyMigrationSql(db, readFileSync(resolve(dir, file), 'utf8'));
  }
  if (switchedOn.length > 0) {
    await db.query('UPDATE public.verification_purpose_settings SET admin_enabled = true WHERE purpose = ANY($1)', [switchedOn]);
  }
}
