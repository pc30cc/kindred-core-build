-- 308 — A workspace's own AI model, chosen by its owner or an admin when the
-- plan allows it (owner, 2026-12-16: "workspaces may choose their model
-- through their plan, when the Super Admin allows it on the plan"). Design:
-- docs/design/2026-12-16-ai-models.md §2.2, §2.5 step 2, §2.12; runbook:
-- docs/operations/AI_MODELS.md, "Workspace model choice".
--
-- public.workspace_ai_model_choice: one row per workspace at most, naming one
-- (provider, model_key) of the catalog (307's ai_models). Written only by
-- PUT /api/ai-agent/model-choice (server/routes/ai-agent/modelChoice.ts),
-- read only by server/services/ai/workspaceModelChoice.ts. A row is KEPT
-- when the plan loses its model-choice feature or the Super Admin stops offering
-- the model: the resolver then ignores it (the widget-template rule), and it
-- applies again if the plan or the model comes back. No foreign key to
-- ai_models on purpose: a model's catalog row may be renamed or removed
-- without touching workspaces; the resolver checks the catalog on every
-- read. The plan key itself needs no migration (no migration names it).
--
-- Server-only, like 295 and 307: RLS on, nothing for PUBLIC, anon or
-- authenticated, everything for service_role (the backend's role). No
-- SECURITY DEFINER function.
--
-- admin_reset_settings_tables() is re-created (307's list, verbatim, plus
-- 'workspace_ai_model_choice'): the table is a workspace setting, like
-- ai_agent_settings and workspace_provider_settings, so Super Admin's
-- data-only purge, which keeps workspaces and their settings, keeps it too;
-- the 'full' purge removes it with everything else. It is an IMMUTABLE SQL
-- list, not SECURITY DEFINER; CREATE OR REPLACE keeps 239's grants (EXECUTE
-- for service_role only).
--
-- It writes no data. Before it, the server reads no new table (a missing
-- table reads "no choice", so every workspace keeps the platform chain) and
-- the PUT answers 409 migration_required, so the order of this file and the
-- code is safe either way.
--
-- Rollout: applied by hand on WebYar BEFORE the merge of the code that uses
-- it (CLAUDE.md, Migrations), after a dry run inside BEGIN … ROLLBACK; by its
-- migrator on RESPOK, on push. Re-runnable: a second run finds the table, its
-- constraints and its policy and changes nothing. It opens no transaction of
-- its own and touches no financial table or archive schema. Like 284 to 307,
-- it sets lock_timeout 5s itself (the foreign key takes a SHARE ROW EXCLUSIVE
-- lock on workspaces for a moment; the table is new, so no row is checked).

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.workspace_ai_model_choice (
  workspace_id uuid        NOT NULL,
  provider     text        NOT NULL,
  model_key    text        NOT NULL,
  chosen_by    uuid,
  chosen_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_ai_model_choice_pkey PRIMARY KEY (workspace_id),
  CONSTRAINT workspace_ai_model_choice_workspace_fkey FOREIGN KEY (workspace_id)
    REFERENCES public.workspaces (id) ON DELETE CASCADE,
  CONSTRAINT workspace_ai_model_choice_provider_check CHECK (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  CONSTRAINT workspace_ai_model_choice_model_check CHECK (length(model_key) BETWEEN 1 AND 160)
);

COMMENT ON TABLE public.workspace_ai_model_choice IS
  'The AI model a workspace chose (a plan feature, shared/aiModelChoice.ts): head of its route when the plan allows it and the model is offered, priced and on an enabled provider; kept but ignored otherwise. Written by PUT /api/ai-agent/model-choice only. Server-only. Migration 308.';

DO $m308$
BEGIN
  ALTER TABLE public.workspace_ai_model_choice ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.workspace_ai_model_choice FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.workspace_ai_model_choice FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.workspace_ai_model_choice FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON public.workspace_ai_model_choice TO service_role;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'workspace_ai_model_choice'
         AND policyname = 'service_role_only'
    ) THEN
      CREATE POLICY service_role_only ON public.workspace_ai_model_choice
        FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
  END IF;
END
$m308$;

-- ─── Super Admin's data-only purge keeps the workspace's choice ──────────
-- 307's list, verbatim, plus 'workspace_ai_model_choice'.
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
    'ai_platform_providers',
    -- a workspace's own AI model (308)
    'workspace_ai_model_choice'
  ]::text[]
$$;
