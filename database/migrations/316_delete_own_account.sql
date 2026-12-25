-- 316 — A person deletes their own account, whole or not at all.
--
-- DELETE /api/account (server/routes/account.ts) deleted the profile row and
-- left the rest to its ON DELETE CASCADE foreign keys. Two tables refuse
-- that: workspace_invitation_consents (user_id → profiles, RESTRICT) and
-- workspace_member_details (→ workspace_members, RESTRICT), and everyone who
-- joined a workspace by an invitation has a row in both. Their account could
-- not be deleted, while the sessions and the push devices, each removed by a
-- statement of its own before it, were already gone. 296 deletes both tables
-- first, but only for a Super Admin deleting somebody else.
--
-- Now one definition says what goes with a person, and both paths use it:
--
--   _delete_user_rows(_user_id): 296's steps 2 to 4, verbatim (the user's
--     own rows from the explicit list, every other nullable reference set to
--     NULL, append-only records kept, then the profile). Internal: only the
--     two functions below call it, no role may execute it.
--   admin_delete_user(_actor_user_id, _user_id): the same guards, the same
--     purge of the workspaces the user owns, the same result; its steps 2 to
--     4 are the call above.
--   delete_own_account(_user_id): new, for the person themselves. The caller
--     has checked the password. It answers {"ok": false, "error": …} and
--     changes nothing for `user_not_found`, `owns_workspaces` (a workspace is
--     a company's data: it is handed over first) and `last_platform_admin`;
--     otherwise it deletes the account in this one transaction and answers
--     {"ok": true, …}. The profile row is locked first, so a workspace cannot
--     become theirs between the check and the delete.
--
-- Rollout: applied by hand on WebYar BEFORE the merge of the code that calls
-- delete_own_account (CLAUDE.md, Migrations), after a dry run inside BEGIN …
-- ROLLBACK; by its migrator on RESPOK, on push. The code running before it
-- calls only admin_delete_user, whose behaviour is unchanged. It writes no
-- data: it adds two functions and replaces one. Server-only: SECURITY
-- DEFINER, search_path pinned, service_role only. Re-runnable: CREATE OR
-- REPLACE and grants. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public._delete_user_rows(_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _rec record;
  _n bigint;
  _stmts int := 0;
  _deleted bigint := 0;
  _cleared bigint := 0;
  _kept_accounts int := 0;
  -- The user's own rows: (table, column naming the user).
  _own CONSTANT text[][] := ARRAY[
    ['workspace_invitation_consents', 'user_id'],   -- FK to profiles is RESTRICT
    ['workspace_member_details',      'user_id'],   -- FK to workspace_members is RESTRICT
    ['workspace_department_members',  'user_id'],
    ['chat_routing_members',          'user_id'],
    ['call_center_agent_presence',    'user_id'],
    ['call_center_department_agents', 'user_id'],
    ['operator_call_availability',    'user_id'],
    ['operator_presence_live',        'user_id'],
    ['workspace_alert_dismissals',    'user_id'],
    ['workspace_members',             'user_id'],   -- hidden pairs (295) go with it
    ['account_members',               'user_id'],
    ['user_roles',                    'user_id'],
    ['user_credentials',              'user_id'],
    ['auth_sessions',                 'user_id'],
    ['auth_reset_tokens',             'user_id'],
    ['auth_verify_tokens',            'user_id'],
    ['user_continuity_tokens',        'user_id'],
    ['user_phone_verifications',      'user_id'],
    ['phone_verification_challenges', 'user_id'],
    ['user_notification_prefs',       'user_id'],
    ['user_email_notification_prefs', 'user_id'],
    ['user_availability_prefs',       'user_id'],
    ['notification_email_jobs',       'user_id'],
    ['mobile_push_devices',           'user_id'],
    ['push_dispatch_log',             'user_id'],
    ['admin_impersonation_tokens',    'target_user_id'],
    ['admin_impersonation_tokens',    'created_by']
  ];
  -- Append-only records that keep the actor's id as it is.
  _keep CONSTANT text[] := ARRAY[
    'billing_account_ledger', 'billing_account_payments',
    'ai_billing_audit_log', 'ai_billing_adjustments',
    'ai_rate_cards', 'ai_sell_policies', 'ai_exchange_rates',
    'billing_revenue_archive', 'billing_ledger_archive'
  ];
  i int;
BEGIN
  PERFORM set_config('app.billing_purge', 'on', true);

  -- 1. The user's own rows.
  -- Their reactions as an operator (a CHECK keeps actor_id set for those).
  IF to_regclass('public.conversation_message_reactions') IS NOT NULL THEN
    DELETE FROM conversation_message_reactions WHERE actor_type = 'operator' AND actor_id = _user_id;
    GET DIAGNOSTICS _n = ROW_COUNT;
    _deleted := _deleted + _n; _stmts := _stmts + 1;
  END IF;

  FOR i IN 1 .. array_length(_own, 1) LOOP
    CONTINUE WHEN to_regclass('public.' || _own[i][1]) IS NULL;
    EXECUTE format('DELETE FROM public.%I WHERE %I = $1', _own[i][1], _own[i][2]) USING _user_id;
    GET DIAGNOSTICS _n = ROW_COUNT;
    _deleted := _deleted + _n; _stmts := _stmts + 1;
  END LOOP;

  -- Their write leases (a workspace's leases name the workspace, not a user).
  DELETE FROM owner_write_leases WHERE owner_kind = 'user' AND owner_id = _user_id;
  GET DIAGNOSTICS _n = ROW_COUNT;
  _deleted := _deleted + _n; _stmts := _stmts + 1;

  -- Their billing account, unless a workspace that survives still names it
  -- (workspaces.account_id is ON DELETE CASCADE: deleting it would delete
  -- that workspace unpurged). One that stays keeps owner_id as it is.
  IF to_regclass('public.accounts') IS NOT NULL THEN
    DELETE FROM accounts a WHERE a.owner_id = _user_id
       AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.account_id = a.id);
    GET DIAGNOSTICS _n = ROW_COUNT;
    _deleted := _deleted + _n; _stmts := _stmts + 1;
    SELECT count(*) INTO _kept_accounts FROM accounts WHERE owner_id = _user_id;
  END IF;

  -- 2. Every other reference: cleared, the row kept.
  FOR _rec IN
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public'
      AND c.data_type = 'uuid'
      AND c.is_nullable = 'YES'
      AND c.table_name <> 'profiles'
      AND c.table_name <> ALL (_keep)
      AND c.column_name IN (
        'user_id','owner_id','actor_user_id','created_by','updated_by','assigned_to',
        'assigned_user_id','operator_id','agent_id','invited_by','requested_by',
        'uploaded_by','resolved_by','reviewed_by','sender_user_id','actor_id',
        'deleted_by','author_id','member_user_id','target_user_id','admin_user_id'
      )
    ORDER BY c.table_name, c.column_name
  LOOP
    EXECUTE format('UPDATE public.%I SET %I = NULL WHERE %I = $1',
                   _rec.table_name, _rec.column_name, _rec.column_name) USING _user_id;
    GET DIAGNOSTICS _n = ROW_COUNT;
    _cleared := _cleared + _n; _stmts := _stmts + 1;
  END LOOP;

  -- 3. The profile; its foreign keys cascade or clear the rest.
  DELETE FROM profiles WHERE id = _user_id;
  _stmts := _stmts + 1;

  RETURN jsonb_build_object(
    'deleted_user_id', _user_id,
    'statements_executed', _stmts,
    'rows_deleted', _deleted,
    'references_cleared', _cleared,
    'accounts_kept', _kept_accounts
  );
END;
$function$;

REVOKE ALL ON FUNCTION public._delete_user_rows(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_delete_user(_actor_user_id uuid, _user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _ws uuid[];
  _stmts int := 0;
  _admin_count int;
  _rows jsonb;
BEGIN
  PERFORM set_config('app.billing_purge', 'on', true);
  IF NOT has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  IF _actor_user_id = _user_id THEN
    RAISE EXCEPTION 'Cannot delete your own account';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = _user_id) THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  IF EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id AND role = 'admin') THEN
    SELECT count(*) INTO _admin_count FROM user_roles WHERE role = 'admin';
    IF _admin_count <= 1 THEN
      RAISE EXCEPTION 'Cannot delete the last platform admin';
    END IF;
  END IF;

  -- The workspaces the user owns, whole.
  SELECT coalesce(array_agg(id), '{}') INTO _ws FROM workspaces WHERE owner_id = _user_id;
  IF array_length(_ws, 1) > 0 THEN
    _stmts := _stmts + admin_purge_workspaces(_ws);
  END IF;

  -- The user's own rows, their references elsewhere, the profile.
  _rows := _delete_user_rows(_user_id);

  RETURN _rows || jsonb_build_object(
    'workspaces_deleted', coalesce(array_length(_ws, 1), 0),
    'statements_executed', _stmts + (_rows ->> 'statements_executed')::int
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_delete_user(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_user(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.delete_own_account(_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Held to the end: a workspace created for them, or handed to them, waits.
  PERFORM 1 FROM profiles WHERE id = _user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'user_not_found');
  END IF;
  IF EXISTS (SELECT 1 FROM workspaces WHERE owner_id = _user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'owns_workspaces');
  END IF;
  IF EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id AND role = 'admin')
     AND NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id <> _user_id AND role = 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'last_platform_admin');
  END IF;

  RETURN jsonb_build_object('ok', true) || _delete_user_rows(_user_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_own_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_own_account(uuid) TO service_role;

DO $verify$
DECLARE
  _fn text;
BEGIN
  FOREACH _fn IN ARRAY ARRAY['public.admin_delete_user(uuid, uuid)', 'public.delete_own_account(uuid)'] LOOP
    IF has_function_privilege('anon', _fn, 'EXECUTE')
       OR has_function_privilege('authenticated', _fn, 'EXECUTE')
       OR NOT has_function_privilege('service_role', _fn, 'EXECUTE') THEN
      RAISE EXCEPTION '316: % is not service_role-only', _fn;
    END IF;
  END LOOP;
  IF has_function_privilege('service_role', 'public._delete_user_rows(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._delete_user_rows(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._delete_user_rows(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '316: _delete_user_rows must stay internal';
  END IF;
END;
$verify$;
