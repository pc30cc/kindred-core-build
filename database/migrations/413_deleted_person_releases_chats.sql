-- 413 — The open chats of a deleted person go back to routing.
--
-- Deleting a person, by themselves (delete_own_account) or by a Super Admin
-- (admin_delete_user), cleared conversations.assigned_to with every other
-- reference to them. Their open chats were then nobody's and in no routing
-- queue: no colleague heard of them until the customer wrote again. A member
-- who is removed from a workspace leaves them through
-- chat_routing_release_member (278b), whose answer the backend announces and
-- routes.
--
-- _delete_user_rows, which both deletions share (316), now does the same
-- first, in every workspace the person is in, and says so beside the keys the
-- answer already had, with offboarding's name for the ids:
--
--   "workspaces_left": [{"workspace_id": …, "released_conversation_ids": […]}, …]
--
-- (one entry per workspace, also when nothing was released there: a seat is
-- free). delete_own_account takes the routing locks of the person's workspaces
-- before their own row, the order routing itself takes them in.
-- admin_delete_user passes the answer on as it is and is not replaced.
--
-- delete_own_account also does what the privacy page tells the person: the
-- audit log and the security events keep their rows, without the network
-- address they acted from and, in the security events, without their e-mail
-- address. The audit log keeps the id (316b), which names nobody any more. An
-- event that only names their e-mail address keeps its network address: a
-- failed sign-in need not be theirs. A Super Admin's deletion leaves both as
-- they are, for their retention policies.
--
-- The function's list of append-only records also names audit_logs, whose
-- rows keep the id they were written with (316b). It changes nothing while
-- the column is NOT NULL; 413b needs it.
--
-- Both functions are otherwise their last text (316 for _delete_user_rows,
-- 317c for delete_own_account), with the same signatures.
--
-- Rollout: applied by hand on WebYar BEFORE the merge, after 317c (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. The code running before it works with it: it ignores the
-- new key. It writes no data: it replaces two functions. Server-only:
-- SECURITY DEFINER, search_path pinned, delete_own_account for service_role
-- only and _delete_user_rows for nobody. Re-runnable. It opens no transaction
-- of its own.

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
  _workspace uuid;
  _chats uuid[];
  _left jsonb := '[]'::jsonb;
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
    'billing_revenue_archive', 'billing_ledger_archive',
    'audit_logs'
  ];
  i int;
BEGIN
  PERFORM set_config('app.billing_purge', 'on', true);

  -- 0. Their open chats, released under each workspace's routing lock.
  FOR _workspace IN
    SELECT m.workspace_id FROM workspace_members m WHERE m.user_id = _user_id
    UNION
    SELECT c.workspace_id FROM conversations c
     WHERE c.assigned_to = _user_id AND c.status IN ('open', 'pending')
    ORDER BY 1
  LOOP
    SELECT array_agg(r.conversation_id) INTO _chats FROM chat_routing_release_member(_workspace, _user_id) r;
    _stmts := _stmts + 1;
    _chats := coalesce(_chats, '{}');
    _cleared := _cleared + cardinality(_chats);
    _left := _left || jsonb_build_object('workspace_id', _workspace, 'released_conversation_ids', to_jsonb(_chats));
  END LOOP;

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
    'accounts_kept', _kept_accounts,
    'workspaces_left', _left
  );
END;
$function$;

REVOKE ALL ON FUNCTION public._delete_user_rows(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.delete_own_account(_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _uploads_end timestamptz;
  _rows jsonb;
  _workspace uuid;
BEGIN
  -- Routing takes a workspace's lock and then names an operator, so the same
  -- order here: the locks of their workspaces, then their own row.
  FOR _workspace IN SELECT m.workspace_id FROM workspace_members m WHERE m.user_id = _user_id ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('chat_route_claim:' || _workspace::text, 0));
  END LOOP;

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

  SELECT max(lease_expires_at) + interval '10 minutes' INTO _uploads_end
    FROM owner_write_leases WHERE owner_kind = 'user' AND owner_id = _user_id;

  UPDATE audit_logs SET ip_address = NULL WHERE user_id = _user_id AND ip_address IS NOT NULL;
  UPDATE security_events e
     SET ip_address = CASE WHEN e.user_id = _user_id THEN NULL ELSE e.ip_address END,
         user_email = NULL,
         metadata = CASE WHEN jsonb_typeof(e.metadata) = 'object' THEN e.metadata - 'email' - 'userId' ELSE e.metadata END
   WHERE e.user_id = _user_id
      OR lower(e.user_email) = (SELECT lower(p.email) FROM profiles p WHERE p.id = _user_id);

  _rows := _delete_user_rows(_user_id);

  -- Their files, for the deletion worker.
  INSERT INTO user_deletion_jobs (user_id, requested_by, status, next_retry_at)
  VALUES (_user_id, _user_id, 'purging_user', _uploads_end)
  ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object('ok', true) || _rows;
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_own_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_own_account(uuid) TO service_role;

DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public.delete_own_account(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.delete_own_account(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.delete_own_account(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '413: delete_own_account is not service_role-only';
  END IF;
  IF has_function_privilege('service_role', 'public._delete_user_rows(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._delete_user_rows(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._delete_user_rows(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '413: _delete_user_rows must stay internal';
  END IF;
END;
$verify$;
