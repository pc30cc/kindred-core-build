-- 307 — AI providers, model catalog and health memory for Super Admin →
-- Providers → AI (owner, 2026-12-16: "if a model does not answer, switch to
-- the next; the price follows the model used; Super Admin picks models and
-- providers, sees each model's price"). Design:
-- docs/design/2026-12-16-ai-models.md §2.2; runbook:
-- docs/operations/AI_MODELS.md.
--
-- A. public.ai_platform_providers: one row per AI vendor the AI Runtime
--    supports (shared/ai/providerIds.ts), with its key ENCRYPTED under
--    PLUGIN_SECRETS_MASTER_KEY (api_key_enc, the pluginCrypto envelope).
--    A browser only ever sees api_key_fingerprint. Read and written only by
--    server/services/ai/providerStore.ts.
-- B. public.ai_models (073) gains the catalog's columns: lifecycle (active,
--    deprecated, retired), selectable (the Super Admin enabled it for the
--    routing chain), workspace_selectable (offered to plans with
--    ai_model_choice, PR 3), capabilities, source and provider_seen_at (the
--    last model sync that listed it). Prices stay where they are: the
--    append-only ai_rate_cards, published through ai_publish_rate_card.
-- C. public.ai_model_health: the dead/cooling memory of a model, or of a
--    whole provider (model_key '*': a rejected key, an exhausted quota),
--    written on state changes only (server/services/ai/healthPersistence.ts).
--    last_alerted_at dedups the Super Admin alert mail (owner decision 8:
--    at most once per 6 h per provider and model, across every process):
--    server/services/ai/healthAlerts.ts claims it with one conditional UPDATE.
--
-- The routing itself (the default model, the ordered fallbacks, the
-- embedding provider) is the app_runtime_config row 'ai_model_routing',
-- written only by PUT /api/admin/ai/routing: no DDL here.
--
-- Server-only, like 289 and 295: RLS on, nothing for PUBLIC, anon or
-- authenticated, everything for service_role (the backend's role). No
-- function is added except the re-created admin_reset_settings_tables()
-- (an IMMUTABLE SQL list, not SECURITY DEFINER): 268's list plus
-- ai_platform_providers, so Super Admin's data reset keeps the platform's
-- AI keys like every other provider setting. ai_model_health is left out
-- on purpose: health memory may be purged.
--
-- It writes no data. ai_models' new columns have constant defaults (a
-- metadata-only change, instant on its few rows): every existing model reads
-- active, not selectable, not offered to workspaces, source 'rate_card'.
-- Before it, the server reads no new table or column (every read falls back
-- to the legacy default_ai_provider, and every new admin write answers 409
-- migration_required), so the order of this file and the code is safe
-- either way.
--
-- Rollout: applied by hand on WebYar BEFORE the merge of the code that uses
-- it (CLAUDE.md, Migrations), after a dry run inside BEGIN … ROLLBACK; by its
-- migrator on RESPOK, on push. Re-runnable: a second run finds every table,
-- column, constraint and policy and changes nothing. It opens no transaction
-- of its own and touches no financial table or archive schema. Like 284 to
-- 306, it sets lock_timeout 5s itself (the ALTER of ai_models takes an
-- ACCESS EXCLUSIVE lock for a moment).

SET lock_timeout = '5s';

-- ─── A. Platform providers ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ai_platform_providers (
  provider            text        NOT NULL,
  enabled             boolean     NOT NULL DEFAULT false,
  api_key_enc         jsonb,
  api_key_fingerprint text,
  base_url            text,
  org_id              text,
  options             jsonb       NOT NULL DEFAULT '{}'::jsonb,
  last_test_at        timestamptz,
  last_test_ok        boolean,
  last_test_error     text,
  last_test_latency_ms integer,
  models_synced_at    timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  CONSTRAINT ai_platform_providers_pkey PRIMARY KEY (provider),
  CONSTRAINT ai_platform_providers_provider_check CHECK (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  CONSTRAINT ai_platform_providers_options_check CHECK (jsonb_typeof(options) = 'object'),
  CONSTRAINT ai_platform_providers_error_check CHECK (last_test_error IS NULL OR length(last_test_error) <= 1000)
);

COMMENT ON TABLE public.ai_platform_providers IS
  'The platform''s AI vendors (one row per runtime provider id), each key encrypted under PLUGIN_SECRETS_MASTER_KEY (api_key_enc); a browser sees only api_key_fingerprint. Read and written by server/services/ai/providerStore.ts. Server-only. Migration 307.';

-- ─── B. Catalog columns on ai_models (073) ───────────────────────────────
ALTER TABLE public.ai_models
  ADD COLUMN IF NOT EXISTS lifecycle text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS selectable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS workspace_selectable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'rate_card',
  ADD COLUMN IF NOT EXISTS provider_seen_at timestamptz;

DO $m307_checks$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.ai_models'::regclass AND conname = 'ai_models_lifecycle_check') THEN
    ALTER TABLE public.ai_models
      ADD CONSTRAINT ai_models_lifecycle_check CHECK (lifecycle IN ('active', 'deprecated', 'retired'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.ai_models'::regclass AND conname = 'ai_models_source_check') THEN
    ALTER TABLE public.ai_models
      ADD CONSTRAINT ai_models_source_check CHECK (source IN ('rate_card', 'sync', 'catalog', 'manual'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.ai_models'::regclass AND conname = 'ai_models_capabilities_check') THEN
    ALTER TABLE public.ai_models
      ADD CONSTRAINT ai_models_capabilities_check CHECK (jsonb_typeof(capabilities) = 'object');
  END IF;
END
$m307_checks$;

-- ─── C. Health memory ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ai_model_health (
  provider             text        NOT NULL,
  model_key            text        NOT NULL,
  state                text        NOT NULL,
  failure_class        text,
  cooldown_until       timestamptz,
  consecutive_failures integer     NOT NULL DEFAULT 0,
  last_error           text,
  last_failure_at      timestamptz,
  last_success_at      timestamptz,
  last_alerted_at      timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_model_health_pkey PRIMARY KEY (provider, model_key),
  CONSTRAINT ai_model_health_state_check CHECK (state IN ('ok', 'cooling', 'dead')),
  CONSTRAINT ai_model_health_error_check CHECK (last_error IS NULL OR length(last_error) <= 1000)
);

COMMENT ON TABLE public.ai_model_health IS
  'Health memory of the AI routing chain: per (provider, model_key), model_key ''*'' for the whole provider; written on state changes only by server/services/ai/routing.ts. Server-only; may be purged. Migration 307.';

-- ─── Grants: server-only ──────────────────────────────────────────────────
DO $m307_grants$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_platform_providers', 'ai_model_health'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
      IF NOT EXISTS (SELECT 1 FROM pg_policies
                      WHERE schemaname = 'public' AND tablename = t AND policyname = 'service_role_only') THEN
        EXECUTE format('CREATE POLICY service_role_only ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t);
      END IF;
    END IF;
  END LOOP;
END
$m307_grants$;

-- ─── Super Admin's data reset keeps the platform's AI keys ───────────────
-- 268's list, verbatim, plus 'ai_platform_providers'. CREATE OR REPLACE
-- keeps 239's grants (EXECUTE for service_role only).
CREATE OR REPLACE FUNCTION public.admin_reset_settings_tables()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT array[
    'platform_settings','platform_branding','platform_branding_localized',
    'platform_call_center_settings','platform_ai_agent_settings','platform_domains',
    'platform_sms_provider_config','app_runtime_config','feature_flags',
    'billing_plans','role_permissions','translations','legal_policy_versions',
    'email_settings','email_settings_localized','email_templates',
    'ai_models','ai_rate_cards','ai_rate_card_components','ai_sell_policies',
    'ai_exchange_rates','provider_configs','verification_purpose_settings',
    'widget_platform_settings','widget_settings','widget_prechat_settings',
    'workspaces','workspace_settings','workspace_members','workspace_branding',
    'workspace_branding_localized','workspace_domains','workspace_domains_extended',
    'workspace_departments','workspace_department_members','workspace_subscriptions',
    'workspace_limit_overrides','workspace_module_overrides','workspace_provider_settings',
    'workspace_seat_entitlement_mode','workspace_channel_overrides',
    'workspace_plugin_installations','call_center_settings','call_center_departments',
    'call_center_department_agents','channel_integrations','plugin_platform_state',
    'plugin_secrets','ai_agent_settings','enforcement_rules','auto_action_definitions',
    'slo_definitions','alert_rules',
    -- billing configuration (not transactional data)
    'billing_gateways','billing_provider_credentials',
    -- the platform's AI vendors and their encrypted keys (307)
    'ai_platform_providers'
  ]::text[]
$$;
