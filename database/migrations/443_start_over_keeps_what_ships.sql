-- 443 — Super Admin → Database → "Delete everything" starts over with a
-- product that still works and is still the same brand
-- (docs/operations/DATABASE_BACKUPS.md, "Deleting data").
--
-- 'full' (admin_purge_database, 331) deletes every table of settings. Some of
-- them hold rows that ship with the product: only migrations write them, so a
-- running platform cannot make them again. Without them no mail is sent (its
-- templates), nobody signs up (the plans), a role may do nothing (the role
-- permissions), and the platform reads as the other edition, in its language.
--
-- What this file does:
--   1. admin_reset_shipped_tables(): new; the tables of the settings list
--      that 'full' keeps: those a new database has rows in, and the name,
--      logos and addresses that make it this brand. Rows in them that belong
--      to a workspace go with the workspace (their foreign key), as before.
--      src/test/integration/adminDatabaseTools331.pg.test.ts compares the
--      list with a new database: a migration that puts rows in one more table
--      of settings adds it here, or to that test's list of what goes.
--   2. admin_reset_preserved_tables (331's text): 'full' keeps them too. The
--      four lists stay as they are, and so does everything 'data' does.
--   3. admin_purge_database (331's text): what the kept tables hold of the
--      operator's own goes like the rest: a payment gateway's settings (the
--      gateway stays listed, switched off), the address and secret the alerts
--      are posted to, and the workspace that answers platform support.
--
-- It writes no data and is safe to run twice. Same names, arguments, answers
-- and grants, so the backend before it works as it is and gets the new
-- behaviour at once. Rollout: applied by hand on WebYar BEFORE the merge
-- (CLAUDE.md, Migrations), after a dry run inside BEGIN … ROLLBACK; by its
-- migrator on RESPOK, on push. It opens no transaction of its own.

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
    -- what it watches
    'alert_rules','slo_definitions','enforcement_rules','auto_action_definitions',
    -- one row each, that the code reads and some of it only updates
    'platform_ai_agent_settings','platform_call_center_settings','platform_support_settings',
    'widget_platform_settings','notification_email_settings','desktop_app_settings','macos_app_settings'
  ]::text[]
$$;

CREATE OR REPLACE FUNCTION public.admin_reset_preserved_tables(_scope text)
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  select case
    when _scope = 'full' then
      public.admin_reset_permanent_tables() || public.admin_reset_identity_tables()
        || public.admin_reset_shipped_tables()
    else
      public.admin_reset_permanent_tables() || public.admin_reset_identity_tables()
        || public.admin_reset_settings_tables()
  end
$$;

CREATE OR REPLACE FUNCTION public.admin_purge_database(_actor_user_id uuid, _scope text DEFAULT 'data'::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '300s'
AS $$
declare
  _t text;
  _n bigint;
  _targets text[];
  _counts jsonb := '{}'::jsonb;
begin
  if not public.has_role(_actor_user_id, 'admin') then
    raise exception 'forbidden';
  end if;
  if _scope is null or _scope not in ('data', 'full') then
    raise exception 'invalid scope';
  end if;

  _targets := array(select public.admin_reset_target_tables(_scope));
  foreach _t in array _targets loop
    execute format('select count(*) from public.%I', _t) into _n;
    if _n > 0 then
      _counts := _counts || jsonb_build_object(_t, _n);
    end if;
  end loop;

  -- The operational rows first: they are most of the database, and with them
  -- gone the workspaces go quickly.
  perform public.admin_reset_wipe_tables(array(select public.admin_reset_target_tables('data')));
  if _scope = 'full' then
    -- Platform support is answered from a workspace that goes: the setting
    -- stays, off, where the purge would take it with that workspace.
    update public.platform_support_settings set enabled = false, workspace_id = null
     where enabled or workspace_id is not null;
    perform public.admin_purge_workspaces(array(select w.id from public.workspaces w));
    perform public.admin_reset_wipe_tables(_targets);
    -- The operator's own connections in the tables that stay.
    update public.billing_gateways set is_active = false, config = '{}'::jsonb, updated_at = now()
     where is_active or config <> '{}'::jsonb;
    update public.widget_platform_settings set alert_webhook_url = null, alert_webhook_secret = null
     where alert_webhook_url is not null or alert_webhook_secret is not null;
  end if;

  return jsonb_build_object(
    'scope', _scope,
    'tables_truncated', coalesce(array_length(_targets, 1), 0),
    'rows_deleted', _counts
  );
end;
$$;

REVOKE ALL ON FUNCTION public.admin_reset_shipped_tables() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_reset_preserved_tables(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_purge_database(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_shipped_tables() TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_reset_preserved_tables(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_purge_database(uuid, text) TO service_role;
