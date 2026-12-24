-- 381: The deletion clock of locked data keeps the dates it tells
-- (docs/billing/SIMPLE_BILLING.md, "Over the limit: computed locks",
-- Deletion). Four rules:
--
--   1. A clock runs on one plan (billing_lock_clocks.plan_id). A change of
--      plan, an upgrade that still leaves rows over the limit included,
--      starts it again with notices of its own, and a plan that never
--      deletes has no clock. The notices sent on another plan never count
--      toward a deletion. When a limit is raised on the same plan, the rows
--      it unlocks are not announced any more, also when it comes down again.
--   2. A contact that begins to count after the 30-day notice (it left a
--      name, an e-mail or a phone, or stopped being spam) was not in that
--      notice and waits for one of its own: contacts.counted_since, written
--      by the trigger contacts_counted_since.
--   3. Chats: the first monthly deletion batch comes at least the plan's
--      locked_data_retention_days after they were first seen locked, as
--      articles and contacts do. The row of billing_lock_clocks with
--      episode_key 'start' records since when; it is not an episode, gets no
--      notice and is never returned by billing_lock_clock_observe().
--   4. billing_lock_report()'s first_deletion_not_before is the earliest date
--      the running clock allows, not a period counted from today every time
--      it is read.
--
-- Replaced, from their live text: billing_lock_clock_observe (265),
-- billing_lock_episode_deadline (265), billing_locked_delete_targets (265)
-- and billing_lock_report (272). Same signatures, SECURITY DEFINER,
-- search_path and grants (EXECUTE for service_role only).
--
-- It writes no data: two nullable columns without a default (no table
-- rewrite), a trigger that fires only when one of the five columns that
-- decide whether a contact counts is written. A clock that is open when it
-- runs goes on, on the plan in force. The backend of today keeps working
-- with it: it calls the same functions and reads the same columns.
--
-- Rollout: applied by hand on WebYar before the merge of the code that goes
-- with it (CLAUDE.md, Migrations), after a dry run inside BEGIN ... ROLLBACK;
-- by its migrator on RESPOK, on push. Re-runnable, opens no transaction of
-- its own, touches no financial table or archive schema. ADD COLUMN and
-- CREATE TRIGGER lock contacts for a moment, hence the lock_timeout.

SET lock_timeout = '5s';

ALTER TABLE public.billing_lock_clocks ADD COLUMN IF NOT EXISTS plan_id uuid;

COMMENT ON COLUMN public.billing_lock_clocks.plan_id IS
  'The plan in force when the clock was opened: after a change of plan it counts for nothing and is removed. NULL: opened before 381. Migration 381.';
COMMENT ON COLUMN public.billing_lock_clocks.episode_key IS
  'Articles and contacts: the moment the episode started. Chats: the date of the monthly deletion batch, and one row ''start'' (not an episode) whose since says when chats were first seen locked on the plan.';

-- ─── Since when a contact counts ──────────────────────────────────────────
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS counted_since timestamptz;

COMMENT ON COLUMN public.contacts.counted_since IS
  'When a contact that did not count against the plan (spam, an anonymous widget visitor: billing_lock_rank_rows) began to. NULL: since it was created. Written by the trigger contacts_counted_since. Migration 381.';

-- What counts is billing_lock_rank_rows' rule for contacts.
CREATE OR REPLACE FUNCTION public.tg_contacts_counted_since()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_before boolean := NOT OLD.is_spam
    AND NOT (coalesce(OLD.metadata ->> 'anonymous', '') = 'true'
             AND nullif(btrim(OLD.email), '') IS NULL
             AND nullif(btrim(OLD.phone), '') IS NULL
             AND (nullif(btrim(OLD.name), '') IS NULL OR OLD.name = 'Visitor'));
  v_after  boolean := NOT NEW.is_spam
    AND NOT (coalesce(NEW.metadata ->> 'anonymous', '') = 'true'
             AND nullif(btrim(NEW.email), '') IS NULL
             AND nullif(btrim(NEW.phone), '') IS NULL
             AND (nullif(btrim(NEW.name), '') IS NULL OR NEW.name = 'Visitor'));
BEGIN
  IF v_after AND NOT v_before THEN
    NEW.counted_since := now();
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE TRIGGER contacts_counted_since
  BEFORE UPDATE OF is_spam, metadata, name, email, phone ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.tg_contacts_counted_since();

-- ─── The clock ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.billing_lock_clock_observe(p_workspace_id uuid)
 RETURNS SETOF billing_lock_clocks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kind      text;
  c           record;
  v_open      public.billing_lock_clocks;
  v_now       timestamptz := now();
  v_plan      uuid := public.billing_effective_plan_id(p_workspace_id);
  v_retention bigint;
  v_keep      integer;
  v_since     timestamptz;
  v_batch     timestamptz;
  v_key       text;
  v_cutoff    timestamptz;
  v_count     bigint := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('billing_lock_clock:' || p_workspace_id::text, 0));

  -- A clock runs on one plan. On a plan that never deletes, and after a
  -- change of plan, the open clocks go: what is locked then starts again,
  -- with notices of its own.
  SELECT p.locked_data_retention_days INTO v_keep FROM public.billing_plans p WHERE p.id = v_plan;
  DELETE FROM public.billing_lock_clocks k
   WHERE k.workspace_id = p_workspace_id AND k.deleted_at IS NULL
     AND (v_keep IS NULL OR k.plan_id <> v_plan);
  IF v_keep IS NULL THEN
    RETURN;
  END IF;
  -- A clock opened before 381 goes on, on the plan in force.
  UPDATE public.billing_lock_clocks k SET plan_id = v_plan
   WHERE k.workspace_id = p_workspace_id AND k.deleted_at IS NULL AND k.plan_id IS NULL;

  FOREACH v_kind IN ARRAY ARRAY['kb_article', 'contact'] LOOP
    SELECT * INTO c FROM public.billing_lock_cutoff(p_workspace_id, v_kind);
    SELECT * INTO v_open FROM public.billing_lock_clocks k
     WHERE k.workspace_id = p_workspace_id AND k.kind = v_kind AND k.deleted_at IS NULL
     ORDER BY k.since DESC LIMIT 1;
    IF coalesce(c.locked, 0) > 0 THEN
      IF v_open.workspace_id IS NULL THEN
        INSERT INTO public.billing_lock_clocks (workspace_id, kind, episode_key, since, locked_count, plan_id)
        VALUES (p_workspace_id, v_kind, to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                v_now, least(c.locked, 2147483647), v_plan)
        ON CONFLICT (workspace_id, kind, episode_key) DO NOTHING;
      ELSE
        -- Rows that are unlocked now (a raised limit, deleted rows) are not
        -- announced any more: the noticed cutoff moves up to the current one
        -- and never back.
        UPDATE public.billing_lock_clocks k
           SET locked_count = least(c.locked, 2147483647),
               noticed_cut_ts = CASE WHEN (c.cut_ts, c.cut_id) > (k.noticed_cut_ts, k.noticed_cut_id)
                                     THEN c.cut_ts ELSE k.noticed_cut_ts END,
               noticed_cut_id = CASE WHEN (c.cut_ts, c.cut_id) > (k.noticed_cut_ts, k.noticed_cut_id)
                                     THEN c.cut_id ELSE k.noticed_cut_id END
         WHERE k.workspace_id = p_workspace_id AND k.kind = v_kind AND k.episode_key = v_open.episode_key;
      END IF;
    ELSE
      DELETE FROM public.billing_lock_clocks k
       WHERE k.workspace_id = p_workspace_id AND k.kind = v_kind AND k.deleted_at IS NULL;
    END IF;
  END LOOP;

  -- Chats.
  SELECT * INTO c FROM public.billing_lock_cutoff(p_workspace_id, 'conversation');
  v_retention := c.lim;
  IF coalesce(c.locked, 0) = 0 OR v_retention IS NULL THEN
    -- Nothing is locked: no batch is pending.
    DELETE FROM public.billing_lock_clocks k
     WHERE k.workspace_id = p_workspace_id AND k.kind = 'conversation' AND k.deleted_at IS NULL;
  ELSE
    -- Since when chats are locked on this plan: the row 'start'.
    INSERT INTO public.billing_lock_clocks (workspace_id, kind, episode_key, since, locked_count, plan_id)
    VALUES (p_workspace_id, 'conversation', 'start', v_now, least(c.locked, 2147483647), v_plan)
    ON CONFLICT (workspace_id, kind, episode_key) DO UPDATE SET locked_count = EXCLUDED.locked_count
    RETURNING since INTO v_since;

    v_batch := public.billing_lock_next_batch(v_now);
    IF v_now >= v_batch - interval '30 days' THEN
      v_key := to_char(v_batch AT TIME ZONE 'UTC', 'YYYY-MM-DD');
      v_cutoff := v_batch - make_interval(days => least(v_retention + v_keep, 1000000)::integer);
      SELECT * INTO v_open FROM public.billing_lock_clocks k
       WHERE k.workspace_id = p_workspace_id AND k.kind = 'conversation' AND k.episode_key = v_key;
      -- Once noticed, the cutoff stays the one the notice named.
      IF v_open.notice_30_at IS NOT NULL THEN
        v_cutoff := least(v_open.cutoff_at, v_cutoff);
      END IF;
      -- No batch before the chats were locked for the plan's whole period.
      IF v_open.notice_30_at IS NOT NULL OR v_batch >= v_since + make_interval(days => v_keep) THEN
        SELECT count(*) INTO v_count FROM public.conversations x
         WHERE x.workspace_id = p_workspace_id
           AND coalesce(x.updated_at, x.created_at, '-infinity'::timestamptz) < v_cutoff;
      END IF;
      IF v_count > 0 THEN
        INSERT INTO public.billing_lock_clocks (workspace_id, kind, episode_key, since, cutoff_at, locked_count, plan_id)
        VALUES (p_workspace_id, 'conversation', v_key, v_now, v_cutoff, least(v_count, 2147483647), v_plan)
        ON CONFLICT (workspace_id, kind, episode_key) DO UPDATE
          SET cutoff_at = EXCLUDED.cutoff_at, locked_count = EXCLUDED.locked_count
          WHERE billing_lock_clocks.deleted_at IS NULL;
      ELSIF v_open.workspace_id IS NOT NULL AND v_open.deleted_at IS NULL THEN
        DELETE FROM public.billing_lock_clocks k
         WHERE k.workspace_id = p_workspace_id AND k.kind = 'conversation' AND k.episode_key = v_key;
      END IF;
    END IF;
  END IF;

  -- The episodes; 'start' is not one.
  RETURN QUERY SELECT * FROM public.billing_lock_clocks k
                WHERE k.workspace_id = p_workspace_id AND k.deleted_at IS NULL AND k.episode_key <> 'start'
                ORDER BY k.kind, k.since;
END;
$function$;

CREATE OR REPLACE FUNCTION public.billing_lock_episode_deadline(p_clock billing_lock_clocks)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_plan uuid;
  v_keep integer;
  v_base timestamptz;
BEGIN
  IF p_clock.notice_30_at IS NULL OR p_clock.notice_7_at IS NULL THEN
    RETURN NULL;
  END IF;
  -- The notices of another plan count for nothing.
  v_plan := public.billing_effective_plan_id(p_clock.workspace_id);
  IF p_clock.plan_id <> v_plan THEN
    RETURN NULL;
  END IF;
  SELECT p.locked_data_retention_days INTO v_keep
    FROM public.billing_plans p WHERE p.id = v_plan;
  IF v_keep IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_clock.kind = 'conversation' THEN
    v_base := (p_clock.episode_key || 'T00:00:00Z')::timestamptz;
  ELSE
    v_base := p_clock.since + make_interval(days => v_keep);
  END IF;
  RETURN greatest(v_base, p_clock.notice_30_at + interval '30 days', p_clock.notice_7_at + interval '7 days');
END;
$function$;

CREATE OR REPLACE FUNCTION public.billing_locked_delete_targets(p_workspace_id uuid, p_kind text, p_episode_key text, p_ids uuid[] DEFAULT NULL::uuid[], p_max integer DEFAULT 500)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_clock    public.billing_lock_clocks;
  v_deadline timestamptz;
  c          record;
  v_keep     integer;
  v_cutoff   timestamptz;
  v_ts       timestamptz;
  v_id       uuid;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('kb_article', 'contact', 'conversation') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'billing_lock_kind_invalid';
  END IF;
  SELECT * INTO v_clock FROM public.billing_lock_clocks k
   WHERE k.workspace_id = p_workspace_id AND k.kind = p_kind AND k.episode_key = p_episode_key;
  IF v_clock.workspace_id IS NULL OR v_clock.deleted_at IS NOT NULL THEN
    RETURN;
  END IF;
  v_deadline := public.billing_lock_episode_deadline(v_clock);
  IF v_deadline IS NULL OR now() < v_deadline THEN
    RETURN;
  END IF;
  SELECT * INTO c FROM public.billing_lock_cutoff(p_workspace_id, p_kind);
  IF coalesce(c.locked, 0) = 0 THEN
    RETURN;
  END IF;

  IF p_kind = 'conversation' THEN
    SELECT p.locked_data_retention_days INTO v_keep
      FROM public.billing_plans p WHERE p.id = public.billing_effective_plan_id(p_workspace_id);
    IF v_keep IS NULL OR v_clock.cutoff_at IS NULL THEN
      RETURN;
    END IF;
    v_cutoff := least(
      v_clock.cutoff_at,
      (p_episode_key || 'T00:00:00Z')::timestamptz - make_interval(days => least(c.lim + v_keep, 1000000)::integer),
      c.cut_ts);
    RETURN QUERY
      SELECT x.id FROM public.conversations x
       WHERE x.workspace_id = p_workspace_id
         AND (p_ids IS NULL OR x.id = ANY (p_ids))
         AND coalesce(x.updated_at, x.created_at, '-infinity'::timestamptz) < v_cutoff
       ORDER BY coalesce(x.updated_at, x.created_at, '-infinity'::timestamptz), x.id
       LIMIT greatest(coalesce(p_max, 0), 0);
    RETURN;
  END IF;

  -- Count kinds: the later of the noticed cutoff and the current one. No
  -- noticed cutoff, nothing was announced: nothing qualifies.
  IF v_clock.noticed_cut_ts IS NULL OR v_clock.noticed_cut_id IS NULL THEN
    RETURN;
  END IF;
  IF (c.cut_ts, c.cut_id) >= (v_clock.noticed_cut_ts, v_clock.noticed_cut_id) THEN
    v_ts := c.cut_ts;
    v_id := c.cut_id;
  ELSE
    v_ts := v_clock.noticed_cut_ts;
    v_id := v_clock.noticed_cut_id;
  END IF;
  RETURN QUERY
    SELECT r.id FROM public.billing_lock_rank_rows(p_workspace_id, p_kind) r
     WHERE (r.ts, r.id) > (v_ts, v_id)
       AND r.ts < v_clock.notice_30_at
       -- A contact that began to count since then was not in the notice.
       AND NOT (p_kind = 'contact' AND EXISTS (
             SELECT 1 FROM public.contacts x WHERE x.id = r.id AND x.counted_since >= v_clock.notice_30_at))
       AND (p_ids IS NULL OR r.id = ANY (p_ids))
     ORDER BY r.ts, r.id
     LIMIT greatest(coalesce(p_max, 0), 0);
END;
$function$;

-- ─── The report (272's, with the clock's own date) ────────────────────────
CREATE OR REPLACE FUNCTION public.billing_lock_report(p_workspace_id uuid, p_plan_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_plan      uuid := coalesce(p_plan_id, public.billing_effective_plan_id(p_workspace_id));
  v_kb        record;
  v_contact   record;
  v_member    record;
  v_conv      record;
  v_seats     bigint;
  v_retention integer;
  v_conv_lim  bigint;
  v_conv_used bigint;
  v_store_lim bigint;
  v_bytes     bigint;
  v_kb_items  jsonb;
  v_members   jsonb;
  v_oldest    timestamptz;
  v_first     timestamptz;
  v_any       boolean;
  v_period    text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
BEGIN
  SELECT * INTO v_kb FROM public.billing_lock_compute(p_workspace_id, 'kb_article', v_plan);
  SELECT * INTO v_contact FROM public.billing_lock_compute(p_workspace_id, 'contact', v_plan);
  SELECT * INTO v_member FROM public.billing_lock_compute(p_workspace_id, 'member', v_plan);
  SELECT * INTO v_conv FROM public.billing_lock_compute(p_workspace_id, 'conversation', v_plan);
  v_seats := public.billing_effective_limit(p_workspace_id, 'max_agents', v_plan);
  SELECT p.locked_data_retention_days INTO v_retention FROM public.billing_plans p WHERE p.id = v_plan;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title) ORDER BY r.ts, r.id), '[]'::jsonb)
    INTO v_kb_items
    FROM public.billing_lock_rows_after(p_workspace_id, 'kb_article', v_kb.cut_ts, v_kb.cut_id, 50) r
    JOIN public.knowledge_base_articles a ON a.id = r.id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', r.id, 'name', pr.full_name, 'email', pr.email)
                            ORDER BY r.ts, r.id), '[]'::jsonb)
    INTO v_members
    FROM public.billing_lock_rows_after(p_workspace_id, 'member', v_member.cut_ts, v_member.cut_id, 50) r
    LEFT JOIN public.profiles pr ON pr.id = r.id;
  IF v_conv.cut_ts IS NOT NULL THEN
    SELECT min(coalesce(c.updated_at, c.created_at)) INTO v_oldest
      FROM public.conversations c
     WHERE c.workspace_id = p_workspace_id
       AND coalesce(c.updated_at, c.created_at, '-infinity'::timestamptz) >= v_conv.cut_ts;
  END IF;

  v_conv_lim := public.billing_effective_limit(p_workspace_id, 'max_conversations', v_plan);
  SELECT coalesce(u.conversations_count, 0) INTO v_conv_used
    FROM public.workspace_usage_counters u WHERE u.workspace_id = p_workspace_id AND u.period = v_period;
  v_conv_used := coalesce(v_conv_used, 0);
  v_store_lim := public.billing_storage_limit_mb(p_workspace_id, v_plan);
  -- Storage in use: the current month's counter, else the newest earlier one
  -- (usageResolvers.ts readStorageBytes).
  SELECT u.storage_bytes INTO v_bytes
    FROM public.workspace_usage_counters u
   WHERE u.workspace_id = p_workspace_id AND u.period <= v_period
   ORDER BY u.period DESC LIMIT 1;
  v_bytes := coalesce(v_bytes, 0);

  v_any := coalesce(v_kb.locked, 0) > 0 OR coalesce(v_contact.locked, 0) > 0
        OR coalesce(v_member.locked, 0) > 0 OR coalesce(v_conv.locked, 0) > 0;

  -- The date nothing is deleted before. Deletion needs both notices, the
  -- first 30 days ahead, and the plan's whole period from when a kind is
  -- first seen locked on it: from now, unless this plan's clock runs already.
  IF v_retention IS NOT NULL
     AND (coalesce(v_kb.locked, 0) > 0 OR coalesce(v_contact.locked, 0) > 0 OR coalesce(v_conv.locked, 0) > 0) THEN
    v_first := now() + make_interval(days => greatest(v_retention, 30));
    IF v_plan = public.billing_effective_plan_id(p_workspace_id) THEN
      SELECT greatest(now(), least(v_first, min(greatest(
               CASE WHEN k.kind <> 'conversation' THEN k.since + make_interval(days => v_retention)
                    WHEN k.episode_key <> 'start' THEN (k.episode_key || 'T00:00:00Z')::timestamptz
                    -- No batch open yet: not before the oldest chat is due.
                    ELSE greatest(k.since + make_interval(days => v_retention),
                                  (SELECT min(coalesce(x.updated_at, x.created_at, '-infinity'::timestamptz))
                                     FROM public.conversations x WHERE x.workspace_id = p_workspace_id)
                                  + make_interval(days => least(coalesce(v_conv.lim, 0) + v_retention, 1000000)::integer))
               END,
               coalesce(k.notice_30_at, now()) + interval '30 days',
               coalesce(k.notice_7_at, now()) + interval '7 days'))))
        INTO v_first
        FROM public.billing_lock_clocks k
       WHERE k.workspace_id = p_workspace_id AND k.deleted_at IS NULL
         AND (k.plan_id IS NULL OR k.plan_id = v_plan);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'plan_id', v_plan,
    'locks_enabled', public.billing_locks_enabled(),
    'has_locks', v_any,
    'kb_article', jsonb_build_object('limit', v_kb.lim, 'total', v_kb.total, 'locked', coalesce(v_kb.locked, 0),
                                     'items', v_kb_items),
    'contact', jsonb_build_object('limit', v_contact.lim, 'total', v_contact.total, 'locked', coalesce(v_contact.locked, 0)),
    -- limit: max_agents (the owner's seat included); total: the seats held.
    'member', jsonb_build_object('limit', v_seats,
                                 'total', public.billing_countable_count(p_workspace_id, 'member') + 1,
                                 'locked', coalesce(v_member.locked, 0), 'items', v_members),
    'conversation', jsonb_build_object('retention_days', v_conv.lim, 'total', v_conv.total,
                                       'locked', coalesce(v_conv.locked, 0), 'cutoff', v_conv.cut_ts,
                                       'oldest_kept', v_oldest),
    'conversation_quota', jsonb_build_object('limit', v_conv_lim, 'used_this_month', v_conv_used,
                                             'full', v_conv_lim IS NOT NULL AND v_conv_used >= v_conv_lim),
    -- Storage in MB.
    'storage', jsonb_build_object('limit_mb', v_store_lim,
                                  'used_mb', round(v_bytes::numeric / 1048576, 2),
                                  'uploads_blocked', v_store_lim IS NOT NULL AND v_bytes >= v_store_lim * 1048576),
    'locked_data_retention_days', v_retention,
    -- Only while the switch is on (members are never deleted).
    'first_deletion_not_before', v_first
  );
END;
$function$;

-- ─── Access: the backend (service_role) only ──────────────────────────────
DO $acl$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.tg_contacts_counted_since()',
    'public.billing_lock_clock_observe(uuid)',
    'public.billing_lock_episode_deadline(public.billing_lock_clocks)',
    'public.billing_locked_delete_targets(uuid, text, text, uuid[], integer)',
    'public.billing_lock_report(uuid, uuid)'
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
END $acl$;
