-- 448 — The visitor widget's first impression (docs/visitor-widget/P1.md).
--
--   widget_settings.home_cards                    the home screen's cards
--     (shared/widgetHomeCards.ts: featured article, linked image,
--     click-to-play video, contact), in the order they are shown; [] = none,
--     which is every workspace now;
--   widget_settings.reply_time_estimate_enabled   show visitors how long the
--     team's first replies have been taking, in the place of the fixed "a few
--     minutes" line; off for every workspace;
--   widget_reply_estimate()                       the figures behind that
--     line, for one workspace: read only, nothing stored.
--
-- The calculation (the server decides from these rows what may be said:
-- shared/replyEstimate.ts, at least 20 conversations, at most an hour):
--   - which conversations: this workspace's website-widget ones started in
--     the last 28 days and at least an hour ago (a newer one has not had the
--     time to be answered slowly), the newest 2,000 of them. Not spam, not a
--     message left while the team was away (`offline_capture`), not the App
--     Review seed, not platform support, not one the team opened;
--   - from when: the visitor's first message. Where the AI answered first,
--     the moment it handed over: the earlier of its hand-over line and the
--     stamp on the conversation (`ai_handoff_at`, which a later hand-over
--     overwrites). Where the AI answered and never handed over, nobody of the
--     team was asked, and the conversation is not counted;
--   - only starts inside the workspace's opening hours, when the caller
--     gives them;
--   - until when: the first answer of a person (conversation_message_turn,
--     284/286);
--   - an unanswered conversation counts as slower than every answered one.
--     Leaving it out would make a team that ignores half its visitors look
--     fast. The median of a set where half or more are unanswered is NULL.
--   - "comparable": starts within an hour of the present time of day, in the
--     workspace's time zone.
-- One row per department (conversations.metadata.department_id; NULL is the
-- whole workspace) and per reading (comparable hours, all hours).
--
-- Server-only: EXECUTE for service_role alone. No table, so nothing for the
-- purge lists of 331. Before this file the settings save answers 409
-- (`home_cards_migration_required`, `reply_estimate_migration_required`) and
-- the widget is as it was.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. Re-runnable, no transaction of its own, writes no data
-- beyond the two columns' defaults, touches no financial table or archive
-- schema. No twin under supabase/migrations (that pairing ended at 249).
-- Way back: the older code ignores both columns; nothing has to be dropped.

SET lock_timeout = '5s';

ALTER TABLE public.widget_settings
  ADD COLUMN IF NOT EXISTS home_cards jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS reply_time_estimate_enabled boolean NOT NULL DEFAULT false;

DO $m448$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.widget_settings'::regclass AND conname = 'widget_settings_home_cards_check'
  ) THEN
    ALTER TABLE public.widget_settings
      ADD CONSTRAINT widget_settings_home_cards_check
      CHECK (jsonb_typeof(home_cards) = 'array' AND octet_length(home_cards::text) <= 16384);
  END IF;
END
$m448$;

COMMENT ON COLUMN public.widget_settings.home_cards IS
  'The chat widget''s home cards in their order (shared/widgetHomeCards.ts); [] = none. An uploaded image is its storage key under workspace/<id>/widget/, never a URL. Migration 448.';
COMMENT ON COLUMN public.widget_settings.reply_time_estimate_enabled IS
  'Show visitors an estimate made of the team''s own first replies (widget_reply_estimate) while reply_time_text is not set; off by default. Migration 448.';

CREATE OR REPLACE FUNCTION public.widget_reply_estimate(
  p_workspace_id uuid,
  p_timezone     text,
  p_now          timestamptz,
  -- Opening hours as hour slots of the week, 0 = Sunday 00:00-01:00 … 167 =
  -- Saturday 23:00-24:00, in p_timezone; NULL = always open.
  p_open_hours   integer[] DEFAULT NULL
) RETURNS TABLE (
  department_id  text,
  comparable     boolean,
  sample         integer,
  answered       integer,
  median_seconds integer
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn_reply_estimate$
  WITH picked AS (
    SELECT c.id, nullif(c.metadata->>'department_id', '') AS dept, c.metadata AS meta
      FROM public.conversations c
     WHERE c.workspace_id = p_workspace_id
       AND c.is_spam = false
       AND c.created_at >  p_now - interval '28 days'
       AND c.created_at <= p_now - interval '1 hour'
       AND lower(coalesce(nullif(btrim(c.metadata->>'channel'), ''), 'widget')) = 'widget'
       AND coalesce(c.metadata->>'source', '') <> 'offline_capture'
       AND NOT ('offline' = ANY (coalesce(c.tags, '{}'::text[])))
       AND coalesce(c.metadata->>'app_review_seed', '') <> 'true'
       AND NOT EXISTS (SELECT 1 FROM public.platform_support_threads p WHERE p.conversation_id = c.id)
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT 2000
  ), turns AS (
    SELECT k.id, k.dept, v.at AS visitor_at, p.at AS person_at, h.at AS handoff_at,
           -- The AI answered first: a person's own answer came later, or never.
           ai.at IS NOT NULL AND (p.at IS NULL OR ai.at < p.at) AS ai_first
      FROM picked k
     CROSS JOIN LATERAL (
       SELECT min(m.created_at) AS at
         FROM public.conversation_messages m
        WHERE m.conversation_id = k.id AND m.sender_type = 'contact'
          AND public.conversation_message_turn(m.sender_type::text, m.body, m.metadata) = 'visitor'
     ) v
     CROSS JOIN LATERAL (
       SELECT min(m.created_at) AS at
         FROM public.conversation_messages m
        WHERE m.conversation_id = k.id AND m.sender_type = 'agent'
          AND public.conversation_message_turn(m.sender_type::text, m.body, m.metadata) = 'team'
     ) p
     -- The AI's first real answer: one after the visitor wrote (not its greeting).
     CROSS JOIN LATERAL (
       SELECT min(m.created_at) AS at
         FROM public.conversation_messages m
        WHERE m.conversation_id = k.id AND m.sender_type = 'ai' AND m.created_at > v.at
          AND public.conversation_message_turn(m.sender_type::text, m.body, m.metadata) = 'team'
     ) ai
     CROSS JOIN LATERAL (
       SELECT least(
         (SELECT min(m.created_at)
            FROM public.conversation_messages m
           WHERE m.conversation_id = k.id AND m.sender_type = 'ai'
             AND m.metadata->'handoff' IN ('true'::jsonb, '"true"'::jsonb)),
         CASE WHEN k.meta->>'ai_handoff_at' ~ '^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?Z$'
              THEN (k.meta->>'ai_handoff_at')::timestamptz END
       ) AS at
     ) h
     WHERE v.at IS NOT NULL
  ), started AS (
    SELECT t.dept, t.person_at,
           CASE WHEN t.ai_first THEN greatest(t.handoff_at, t.visitor_at) ELSE t.visitor_at END AS at
      FROM turns t
     WHERE NOT t.ai_first OR t.handoff_at IS NOT NULL
  ), measured AS (
    SELECT s.dept,
           s.person_at IS NOT NULL AS replied,
           -- An unanswered one is slower than any answered one.
           coalesce(extract(epoch FROM s.person_at - s.at), 'infinity'::float8)::float8 AS seconds,
           least(
             mod(extract(hour FROM s.at AT TIME ZONE p_timezone)::integer - extract(hour FROM p_now AT TIME ZONE p_timezone)::integer + 24, 24),
             mod(extract(hour FROM p_now AT TIME ZONE p_timezone)::integer - extract(hour FROM s.at AT TIME ZONE p_timezone)::integer + 24, 24)
           ) <= 1 AS near
      FROM started s
     WHERE s.at <= p_now - interval '1 hour'
       -- A person was there before the start: the team opened it, or a later
       -- hand-over's stamp replaced the first one's. Neither measures a wait.
       AND (s.person_at IS NULL OR s.person_at >= s.at)
       AND (p_open_hours IS NULL
            OR (extract(dow FROM s.at AT TIME ZONE p_timezone) * 24
                + extract(hour FROM s.at AT TIME ZONE p_timezone))::integer = ANY (p_open_hours))
  ), readings AS (
    SELECT m.dept, m.replied, m.seconds, false AS comparable FROM measured m
    UNION ALL
    SELECT m.dept, m.replied, m.seconds, true FROM measured m WHERE m.near
  ), figures AS (
    SELECT r.dept, grouping(r.dept) = 1 AS whole, r.comparable,
           count(*)::integer AS n,
           count(*) FILTER (WHERE r.replied)::integer AS n_replied,
           percentile_disc(0.5) WITHIN GROUP (ORDER BY r.seconds) AS median
      FROM readings r
     GROUP BY GROUPING SETS ((r.comparable), (r.comparable, r.dept))
  )
  SELECT f.dept, f.comparable, f.n, f.n_replied,
         CASE WHEN f.median < 'infinity'::float8 THEN ceil(f.median)::integer END
    FROM figures f
   WHERE f.whole OR f.dept IS NOT NULL
   ORDER BY f.whole DESC, f.dept, f.comparable DESC;
$fn_reply_estimate$;

COMMENT ON FUNCTION public.widget_reply_estimate(uuid, text, timestamptz, integer[]) IS
  'How long the first reply of a person took in a workspace''s widget conversations of the last 28 days: per department (NULL = all) and for comparable hours (within an hour of p_now''s time of day in p_timezone) or all of them, the number of conversations, how many were answered, and the median in seconds (NULL when half or more were not). Rules in the header of migration 448; what may be said from it: shared/replyEstimate.ts. Server-only.';

DO $m448$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION public.widget_reply_estimate(uuid, text, timestamptz, integer[]) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.widget_reply_estimate(uuid, text, timestamptz, integer[]) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.widget_reply_estimate(uuid, text, timestamptz, integer[]) TO service_role;
  END IF;
END
$m448$;

RESET lock_timeout;
