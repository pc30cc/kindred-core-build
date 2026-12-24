-- 447 — Super Admin → Database → "Delete everything" keeps the AI prices
-- whole (docs/operations/DATABASE_BACKUPS.md, "Deleting data").
--
-- 443 keeps the AI models and their rate cards. What a customer pays is a
-- rate card × the exchange rate × the sell multiplier, and the last two were
-- deleted: the prices that stayed could not be counted until both were set
-- again.
--
-- What this file does: admin_reset_shipped_tables (443's text) names
-- ai_exchange_rates and ai_sell_policies beside the rate cards, so 'full'
-- keeps them, their earlier versions included. A multiplier of one workspace
-- goes with the workspace, as before. The rest of the list, the four other
-- lists and what 'data' does are as they were.
--
-- It needs 443, writes no data and is safe to run twice. Same name, answer
-- and grants, so the backend before it works as it is. Rollout: applied by
-- hand on WebYar BEFORE the merge (CLAUDE.md, Migrations), after a dry run
-- inside BEGIN … ROLLBACK; by its migrator on RESPOK, on push. It opens no
-- transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.admin_reset_shipped_tables()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT array[
    -- the edition, the languages and the sign-up rules; the brand
    'platform_settings','platform_branding','platform_branding_localized','platform_domains',
    -- what the product says, sells and allows
    'email_templates','legal_policy_versions','billing_plans','billing_gateways','role_permissions',
    'feature_flags','verification_purpose_settings','data_retention_policies',
    'workspace_seat_entitlement_mode','plugin_platform_state',
    'ai_models','ai_rate_cards','ai_rate_card_components',
    -- what the AI prices are counted with: the exchange rate and the sell multiplier
    'ai_exchange_rates','ai_sell_policies',
    -- what it watches
    'alert_rules','slo_definitions','enforcement_rules','auto_action_definitions',
    -- one row each, that the code reads and some of it only updates
    'platform_ai_agent_settings','platform_call_center_settings','platform_support_settings',
    'widget_platform_settings','notification_email_settings','desktop_app_settings','macos_app_settings'
  ]::text[]
$$;

REVOKE ALL ON FUNCTION public.admin_reset_shipped_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_shipped_tables() TO service_role;
