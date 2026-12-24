-- 331 — Super Admin → Database: what a purge deletes, and a restore that
-- loads everything or changes nothing (docs/operations/DATABASE_BACKUPS.md,
-- "The JSON restore" and "Deleting data").
--
-- ── The purge (admin_purge_database) ──────────────────────────────────────
--
-- 'data' deletes operational rows and keeps people, settings, content and
-- money. It used to delete every table missing from a list of tables to
-- keep, so a table added later was deleted until somebody listed it. Now it
-- deletes only the tables named in admin_reset_operational_tables(); a table
-- named nowhere is kept. Four lists name every table of `public` once, and
-- src/test/integration/adminDatabaseTools331.pg.test.ts fails for a table in
-- none of them (or in two), so a migration that adds a table also says what
-- a purge does with it, by re-creating one of these functions:
--
--   admin_reset_operational_tables  deleted by 'data' and by 'full'
--   admin_reset_settings_tables     settings, content and money: kept by
--                                   'data', deleted by 'full'
--   admin_reset_identity_tables     people and their sign-in: kept by both
--   admin_reset_permanent_tables    kept by both: the migration ledger, the
--                                   append-only money archives of 269, the
--                                   history of backups whose files outlive
--                                   the purge, the ticker leases (seeded by
--                                   migrations and only ever updated, so a
--                                   deleted row stops its job for good), an
--                                   account deletion still under way and the
--                                   saved cards, whose subscription the card
--                                   job still has to end at the provider
--
-- 'full' ends the workspaces the way every other deletion does
-- (admin_purge_workspaces, 263): their payments and ledger rows are copied
-- to 269's archives as they go, and a saved card stays as 'canceling'. Then
-- it empties the rest. Neither scope uses TRUNCATE ... CASCADE any more,
-- which also emptied tables that were to be kept; a table that a kept table
-- refers to is emptied with DELETE instead, so the foreign key's own rule
-- decides about the referring row.
--
-- ── The restore (admin_restore_database) ──────────────────────────────────
--
-- One transaction, all or nothing: the first table that cannot be loaded
-- raises, and everything, the emptying included, is rolled back. Before, a
-- failing table stayed empty and the function still answered.
--   - A file whose export stopped half way (it carries '__error__') is refused.
--   - Rows are loaded with foreign keys and triggers held
--     (session_replication_role = replica), so the order of the tables does
--     not matter, and generated columns are left to the database.
--   - The file is read table after table while the app keeps writing, so a
--     row may name a parent created after its parent's table was read. After
--     the load every foreign key is checked: such a row follows the key's own
--     delete rule (it goes, or its reference is cleared), counted in
--     `adjusted`. A row the file holds twice is loaded once (`skipped`).
--   - The migration ledger is never touched: it describes this database's
--     structure, which the file does not change. The other permanent tables
--     are never emptied; the file only adds rows they lack. Saved cards are
--     replaced like the rest, but one the file does not know comes back as
--     'canceling': its subscription would go on charging for an account that
--     no longer has it, so the card job ends it at the provider.
--   - Payments and ledger rows are deleted, not truncated, so 269 archives
--     them: a payment made after the backup stays in the revenue reports.
--   - Sequences owned by a loaded column move past the loaded values.
--
-- Same signatures and grants (EXECUTE for service_role only). The backend
-- running today works with it as before: the same names, arguments and
-- answer ('restored'; 'skipped' and 'adjusted' are new), and an error where
-- it used to get a false success. Order: before the backend, either way
-- safe. Creates and replaces functions only, writes no data, re-runnable.

SET lock_timeout = '5s';

-- ─── 1. The four lists ────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_reset_permanent_tables()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT array[
    '_schema_migrations',
    'billing_revenue_archive','billing_ledger_archive','billing_account_cards',
    'backup_runs','backup_restore_drills','backup_commands',
    'observability_ticker_lease','ai_billing_recovery_lease','realtime_failover_state',
    'user_deletion_jobs'
  ]::text[]
$$;

-- 309's list plus user_email_notification_prefs, a person's own switches like
-- user_notification_prefs.
CREATE OR REPLACE FUNCTION public.admin_reset_identity_tables()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT array[
    'profiles','user_credentials','user_roles','accounts','account_members',
    'auth_sessions','user_notification_prefs','user_availability_prefs',
    'user_phone_verifications','user_email_notification_prefs',
    -- the getting-started guide, per person (309)
    'user_onboarding'
  ]::text[]
$$;

-- 308's list, then what was never listed.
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
    'workspace_ai_model_choice',

    -- platform settings
    'billing_settings','data_retention_policies','desktop_app_campaigns',
    'desktop_app_settings','macos_app_settings','mobile_app_settings',
    'notification_email_settings','push_platform_settings','platform_support_settings',
    'platform_backlinks_provider_config','platform_keywords_provider_config',
    'platform_performance_provider_config','platform_rank_tracking_provider_config',
    'widget_edition_settings','widget_primary_color_backup_279b',
    -- who is not let in and who is not mailed
    'ip_blocklist','email_suppressions',
    -- the team: invitations, members' details, phones that get the alerts, a
    -- workspace deletion under way
    'workspace_invitations','workspace_invitation_consents','workspace_invitation_contexts',
    'workspace_invitation_deliveries','workspace_invitation_departments',
    'workspace_invitation_idempotency','workspace_invitation_jobs','workspace_invitation_otps',
    'workspace_invitation_proofs','workspace_invitation_tokens','invitation_secret_material',
    'workspace_member_details','workspace_member_details_history','workspace_member_hidden_pairs',
    'mobile_push_devices','workspace_deletion_jobs',
    -- the knowledge base and what the AI agent was taught
    'knowledge_base_articles','knowledge_base_categories','knowledge_base_change_events',
    'ai_agent_guidance_rules','ai_agent_message_triggers','ai_agent_qna',
    'ai_agent_regression_schedules','ai_agent_routing_rules','ai_agent_sources',
    'ai_agent_test_cases','ai_agent_tool_servers','ai_agent_tools','ai_agent_topics',
    'ai_agent_workflows','ai_data_sources','ai_source_pages','ai_knowledge_chunks',
    'ai_kb_jobs','ai_kb_generated_articles','canned_responses',
    -- a workspace's own setup: smart messages, reports, sites followed
    'widget_smart_rules','widget_ai_nudge_settings','web_analytics_funnels',
    'brand_radar_settings','brand_radar_topics','seo_gsc_connections',
    'seo_gsc_properties','seo_tracked_keywords',
    -- a connected shop and its catalogue, with the cursors that belong to it
    'commerce_connections','commerce_products','commerce_product_variants',
    'commerce_deleted_entities','commerce_sync_cursors',
    -- money and its trail
    'billing_accounts','billing_account_ledger','billing_account_payments',
    'billing_card_transfers','billing_events','billing_lock_clocks','billing_lock_exports',
    'plan_change_log','workspace_ai_wallets','workspace_ai_balance_lots',
    'workspace_ai_balance_alerts','workspace_ai_ledger','workspace_ai_ledger_allocations',
    'workspace_ai_reservations','workspace_ai_reservation_allocations','ai_runs',
    'ai_run_steps','ai_run_settlements','ai_usage_events','ai_usage_event_conflicts',
    'ai_billing_adjustments','ai_billing_audit_log','ai_billing_commands'
  ]::text[]
$$;

CREATE OR REPLACE FUNCTION public.admin_reset_operational_tables()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT array[
    -- chats, contacts and visitors
    'contacts','contact_verifications','identity_merges','user_continuity_tokens',
    'conversations','conversation_attachments','conversation_events',
    'conversation_message_reactions','conversation_messages','conversation_notes',
    'conversation_ratings','conversation_transcript_emails','platform_support_threads',
    'team_messages','chat_queue_stats','chat_routing_cursors','chat_routing_members',
    'chat_routing_state','kb_article_feedback',
    'visitor_sessions','visitor_page_views','visitor_presence','visitor_geo_cache',
    'widget_conversation_reads','widget_smart_events','widget_ai_nudges',
    'widget_ai_nudge_session_state','web_analytics_events',
    'operator_presence_live','operator_presence_fallback_state',
    -- calls
    'call_sessions','call_events','call_participants','call_invitations','call_recordings',
    'call_ratings','call_queue_entries','call_center_agent_presence','callback_requests',
    'operator_call_availability','livekit_webhook_events',
    -- channels and mail
    'channel_delivery_attempts','channel_inbound_events','channel_jobs','channel_oauth_states',
    'channel_provider_operations','channel_worker_heartbeats',
    'email_threads','email_messages','email_attachments','email_logs','email_outbox',
    'email_send_quota','notification_email_announcements','notification_email_jobs',
    'push_dispatch_log',
    -- the AI agent's work (its usage events are money, in the settings list)
    'ai_agent_runs','ai_agent_debug_events','ai_agent_action_claims','ai_agent_reply_now_claims',
    'ai_agent_guidance','ai_agent_guidance_requests','ai_agent_intro_log',
    'ai_agent_learning_candidates','ai_agent_suggestions','ai_agent_suggested_test_cases',
    'ai_agent_regression_batches','ai_agent_test_runs','ai_operator_assist_runs',
    'ai_operator_assist_feedback','ai_kb_job_events','ai_kb_job_pages','ai_kb_usage',
    'ai_source_sync_jobs','ai_source_sync_logs','ai_usage_logs','ai_model_health',
    -- shop events
    'commerce_customer_links','commerce_event_receipts','commerce_nonce_cache',
    'commerce_pairing_requests','commerce_sync_jobs','commerce_tool_audit',
    -- SEO, bots and brand checks
    'seo_backfill_state','seo_backlink_scans','seo_backlinks','seo_crawl_observations',
    'seo_crawl_summaries','seo_crawl_url_membership','seo_crawls','seo_explorer_backlink_scans',
    'seo_explorer_backlinks','seo_explorer_competitor_scans','seo_explorer_competitors',
    'seo_explorer_keyword_scans','seo_explorer_keywords','seo_gsc_oauth_states',
    'seo_gsc_query_cache','seo_issue_pages','seo_issues','seo_keyword_research_runs',
    'seo_keyword_results','seo_link_edges','seo_links','seo_pages','seo_performance_audits',
    'seo_performance_results','seo_rank_check_competitors','seo_rank_checks','seo_sitemaps',
    'seo_urls','bot_log_imports','bot_visits','brand_radar_ai_checks','brand_radar_web_checks',
    -- usage, metrics, logs and queues
    'workspace_usage_counters','workspace_alert_dismissals','storage_usage_logs',
    'business_metrics_hourly','sla_reliability_hourly','slo_breach_events','alert_events',
    'auto_action_events','enforcement_actions','enforcement_normalizations','audit_logs',
    'security_events','login_attempts','admin_gate_bypass_log','realtime_provider_audit',
    'verification_purpose_settings_audit','data_retention_runs','background_jobs',
    'entitlement_fanout_jobs','privacy_jobs','owner_write_leases','geo_ip_cache',
    -- one-time codes and links
    'auth_reset_tokens','auth_verify_tokens','admin_impersonation_tokens',
    'phone_verification_challenges','verification_challenges','verification_attempts',
    'verification_delivery_attempts','verification_proofs','verification_idempotency',
    'verification_admin_idempotency'
  ]::text[]
$$;

-- ─── 2. From the lists to a scope's tables ────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_reset_preserved_tables(_scope text)
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  select case
    when _scope = 'full' then
      public.admin_reset_permanent_tables() || public.admin_reset_identity_tables()
    else
      public.admin_reset_permanent_tables() || public.admin_reset_identity_tables()
        || public.admin_reset_settings_tables()
  end
$$;

-- 'data': the operational tables, nothing else. 'full': everything but the
-- permanent and the identity tables.
CREATE OR REPLACE FUNCTION public.admin_reset_target_tables(_scope text)
RETURNS SETOF text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  select c.relname::text
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and not (c.relname::text = any (public.admin_reset_preserved_tables(_scope)))
    and (_scope = 'full' or c.relname::text = any (public.admin_reset_operational_tables()))
  order by 1
$$;

-- Empties the named tables of public, and only those. A table that another
-- table refers to can be truncated only together with it, so one a kept
-- table refers to (and, in turn, whatever that one refers to) is emptied row
-- by row. Not SECURITY DEFINER: it runs as admin_purge_database's owner.
CREATE OR REPLACE FUNCTION public.admin_reset_wipe_tables(_tables text[])
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
declare
  _by_row   text[];
  _truncate text;
  _pending  text[];
  _next     text[];
  _t        text;
begin
  with recursive named as (
    select c.oid, c.relname::text as name
      from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
       and c.relname::text = any (_tables)
  ), by_row(oid) as (
    select k.confrelid
      from pg_constraint k
     where k.contype = 'f'
       and k.confrelid in (select oid from named)
       and k.conrelid not in (select oid from named)
    union
    select k.confrelid
      from pg_constraint k
      join by_row b on b.oid = k.conrelid
     where k.contype = 'f' and k.confrelid in (select oid from named)
  )
  select array_agg(named.name order by named.name) filter (where named.oid in (select oid from by_row)),
         string_agg(format('public.%I', named.name), ', ') filter (where named.oid not in (select oid from by_row))
    into _by_row, _truncate
    from named;

  if _truncate is not null then
    execute 'truncate table ' || _truncate || ' restart identity';
  end if;

  -- One of them may still hold rows that refuse another's delete: go round
  -- until a round changes nothing, then let the error out.
  _pending := coalesce(_by_row, '{}');
  while cardinality(_pending) > 0 loop
    _next := '{}';
    foreach _t in array _pending loop
      begin
        execute format('delete from public.%I', _t);
      exception when foreign_key_violation then
        _next := _next || _t;
      end;
    end loop;
    if cardinality(_next) = cardinality(_pending) then
      execute format('delete from public.%I', _next[1]);
    end if;
    _pending := _next;
  end loop;
end;
$$;

-- ─── 3. The purge ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_purge_database(_actor_user_id uuid, _scope text DEFAULT 'data'::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '300s'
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
    perform public.admin_purge_workspaces(array(select w.id from public.workspaces w));
    perform public.admin_reset_wipe_tables(_targets);
  end if;

  return jsonb_build_object(
    'scope', _scope,
    'tables_truncated', coalesce(array_length(_targets, 1), 0),
    'rows_deleted', _counts
  );
end;
$$;

-- ─── 4. The restore ───────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_restore_database(_actor_user_id uuid, _payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '300s'
AS $$
declare
  _tables   jsonb;
  _merged   text[] := array_remove(array_remove(
                        public.admin_reset_permanent_tables(), '_schema_migrations'), 'billing_account_cards');
  _load     text[];
  _emptied  text[];
  _cards    jsonb;
  _t        text;
  _rows     jsonb;
  _cols     text;
  _n        bigint;
  _changed  bigint;
  _fk       record;
  _seq      record;
  _role     text := current_setting('session_replication_role');
  _restored jsonb := '{}'::jsonb;
  _skipped  jsonb := '{}'::jsonb;
  _adjusted jsonb := '{}'::jsonb;
begin
  if not public.has_role(_actor_user_id, 'admin') then
    raise exception 'forbidden';
  end if;

  _tables := _payload -> 'tables';
  if _tables is null or jsonb_typeof(_tables) <> 'object' then
    raise exception 'invalid backup payload';
  end if;
  -- The export writes this key when it stops half way.
  if _tables ? '__error__' then
    raise exception 'backup_incomplete';
  end if;

  -- Only tables that exist right now, and never the migration ledger.
  select array_agg(c.relname::text order by c.relname) into _load
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
     and c.relname <> '_schema_migrations'
     and _tables ? c.relname::text;
  if _load is null then
    raise exception 'backup contains no known tables';
  end if;
  foreach _t in array _load loop
    if jsonb_typeof(_tables -> _t) <> 'array' then
      raise exception 'invalid backup payload: %', _t;
    end if;
  end loop;

  -- What is replaced: the file's tables, and any newer table whose rows
  -- refer to theirs. No CASCADE: a table outside this list is never emptied.
  with recursive wiped(oid) as (
    select c.oid from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
       and c.relname::text = any (_load) and not c.relname::text = any (_merged)
    union
    select k.conrelid
      from pg_constraint k
      join wiped w on w.oid = k.confrelid
      join pg_class c on c.oid = k.conrelid
     where k.contype = 'f' and c.relnamespace = 'public'::regnamespace
  )
  select array_agg(c.relname::text order by c.relname) into _emptied
    from wiped join pg_class c on c.oid = wiped.oid;

  if 'billing_account_cards' = any (_emptied) then
    select jsonb_agg(to_jsonb(c)) into _cards
      from public.billing_account_cards c
     where c.status <> 'canceled'
       and not exists (
         select 1 from jsonb_array_elements(coalesce(_tables -> 'billing_account_cards', '[]')) f
          where f ->> 'id' = c.id::text);
  end if;
  if 'billing_account_payments' = any (_emptied) then
    perform set_config('app.billing_purge', 'on', true);
    perform set_config('app.billing_purge_workspaces', coalesce((
      select string_agg(x.workspace_id::text, ',')
        from (select workspace_id from public.billing_account_payments
              union select workspace_id from public.billing_account_ledger) x), ''), true);
    delete from public.billing_account_payments;
    delete from public.billing_account_ledger;
    perform set_config('app.billing_purge', '', true);
    perform set_config('app.billing_purge_workspaces', '', true);
  end if;
  if _emptied is not null then
    execute 'truncate table ' || (select string_agg(format('public.%I', e), ', ') from unnest(_emptied) e);
  end if;

  perform set_config('session_replication_role', 'replica', true);

  foreach _t in array _load loop
    _rows := _tables -> _t;
    continue when jsonb_array_length(_rows) = 0;
    -- A column added since the backup keeps its default; a generated one is
    -- computed.
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into _cols
      from pg_attribute a
     where a.attrelid = format('public.%I', _t)::regclass
       and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       and (_rows -> 0) ? a.attname::text;
    if _cols is null then
      raise exception 'invalid backup payload: %', _t;
    end if;
    begin
      execute format(
        'insert into public.%1$I (%2$s) overriding system value
         select %2$s from jsonb_populate_recordset(null::public.%1$I, $1) on conflict do nothing',
        _t, _cols
      ) using _rows;
      get diagnostics _n = row_count;
    exception when others then
      raise exception '%: %', _t, sqlerrm using errcode = sqlstate;
    end;
    _restored := _restored || jsonb_build_object(_t, _n);
    if _n < jsonb_array_length(_rows) and not _t = any (_merged) then
      _skipped := _skipped || jsonb_build_object(_t, jsonb_array_length(_rows) - _n);
    end if;
  end loop;

  if _cards is not null then
    insert into public.billing_account_cards
    select r.*
      from jsonb_array_elements(_cards) x
      cross join lateral jsonb_populate_record(null::public.billing_account_cards, x || jsonb_build_object(
        'status', 'canceling', 'cancel_reason', coalesce(x ->> 'cancel_reason', 'restored'), 'setup_payment_id', null,
        'sync_version', (x ->> 'sync_version')::bigint + 1, 'next_sync_at', now(), 'updated_at', now())) r
    on conflict do nothing;
  end if;

  -- Rows whose parent is not in the file, by each key's own delete rule. A
  -- row that goes may leave rows of its own behind, hence the rounds.
  loop
    _changed := 0;
    for _fk in
      select k.conname::text as name, c.relname::text as child, p.relname::text as parent, k.confdeltype,
             (select string_agg(format('p.%I = c.%I', pa.attname, ca.attname), ' and ')
                from unnest(k.conkey, k.confkey) as x(child_no, parent_no)
                join pg_attribute ca on ca.attrelid = k.conrelid and ca.attnum = x.child_no
                join pg_attribute pa on pa.attrelid = k.confrelid and pa.attnum = x.parent_no) as same,
             (select string_agg(format('c.%I is not null', ca.attname), ' and ')
                from unnest(k.conkey) as x(child_no)
                join pg_attribute ca on ca.attrelid = k.conrelid and ca.attnum = x.child_no) as named,
             (select string_agg(format('%I = null', ca.attname), ', ')
                from unnest(k.conkey) as x(child_no)
                join pg_attribute ca on ca.attrelid = k.conrelid and ca.attnum = x.child_no
               where not ca.attnotnull
                 and (k.confdelsetcols is null or x.child_no = any (k.confdelsetcols))) as cleared
        from pg_constraint k
        join pg_class c on c.oid = k.conrelid
        join pg_class p on p.oid = k.confrelid
       where k.contype = 'f'
         and c.relnamespace = 'public'::regnamespace and p.relnamespace = 'public'::regnamespace
         and c.relname::text = any (_load)
       order by k.conname
    loop
      execute format(
        case when _fk.confdeltype = 'c' or _fk.cleared is null
             then 'delete from public.%1$I c' else 'update public.%1$I c set %2$s' end
        || ' where %3$s and not exists (select 1 from public.%4$I p where %5$s)',
        _fk.child, _fk.cleared, _fk.named, _fk.parent, _fk.same);
      get diagnostics _n = row_count;
      if _n > 0 then
        _changed := _changed + _n;
        _adjusted := _adjusted || jsonb_build_object(
          _fk.name, coalesce((_adjusted ->> _fk.name)::bigint, 0) + _n);
      end if;
    end loop;
    exit when _changed = 0;
  end loop;

  for _seq in
    select s.oid::regclass::text as seq, t.relname::text as tbl, a.attname::text as col
      from pg_class s
      join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass and d.deptype in ('a', 'i')
      join pg_class t on t.oid = d.refobjid
      join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
     where s.relkind = 'S' and t.relnamespace = 'public'::regnamespace
       and t.relname::text = any (_load)
  loop
    execute format('select setval(%1$L, greatest((select max(%2$I) from public.%3$I), (select last_value from %1$s)))',
                   _seq.seq, _seq.col, _seq.tbl);
  end loop;

  perform set_config('session_replication_role', _role, true);

  return jsonb_build_object('restored', _restored, 'skipped', _skipped, 'adjusted', _adjusted);
end;
$$;

-- ─── 5. Server only ───────────────────────────────────────────────────────
DO $m331$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.admin_reset_permanent_tables()',
    'public.admin_reset_identity_tables()',
    'public.admin_reset_settings_tables()',
    'public.admin_reset_operational_tables()',
    'public.admin_reset_preserved_tables(text)',
    'public.admin_reset_target_tables(text)',
    'public.admin_reset_wipe_tables(text[])',
    'public.admin_purge_database(uuid, text)',
    'public.admin_restore_database(uuid, jsonb)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END IF;
  END LOOP;
END
$m331$;
