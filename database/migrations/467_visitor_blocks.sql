-- 467 — Blocking a visitor (docs/VISITOR_BLOCKS.md).
--
--   visitor_blocks                     who a workspace blocked: the contact, the
--     signed visitor ids seen with them and, only when asked for, the hash of
--     their last address (utils/clientIp.ts hashIp; never the address);
--   conversations.visitor_blocked_at   the mark the inbox, the panel and the
--     apps read on each of their conversations;
--   visitor_block()                    blocks who is behind a conversation and
--     moves their conversations to Spam, in one transaction;
--   visitor_unblock()                  takes it back, by conversation or block;
--   visitor_is_blocked()               the one question every door asks.
--
-- The contact's id alone is not enough: a contact may be deleted or merged,
-- and the visitor ids keep the block. They alone are not either: a person has
-- one per browser and none on a channel (Telegram, WhatsApp). No name is kept
-- here: the list reads the contact's, so an erased contact leaves none behind.
--
-- Server-only (service_role). Before this file nobody is blocked: the doors
-- answer "not blocked" and a block answers 409 (visitor_blocks_migration_required).

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.visitor_blocks (
  id              uuid        NOT NULL DEFAULT gen_random_uuid(),
  workspace_id    uuid        NOT NULL,
  contact_id      uuid,
  conversation_id uuid,
  visitor_ids     text[]      NOT NULL DEFAULT '{}',
  ip_hash         text,
  blocked_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visitor_blocks_pkey PRIMARY KEY (id),
  CONSTRAINT visitor_blocks_workspace_fkey FOREIGN KEY (workspace_id)
    REFERENCES public.workspaces (id) ON DELETE CASCADE,
  CONSTRAINT visitor_blocks_contact_fkey FOREIGN KEY (contact_id)
    REFERENCES public.contacts (id) ON DELETE SET NULL,
  CONSTRAINT visitor_blocks_conversation_fkey FOREIGN KEY (conversation_id)
    REFERENCES public.conversations (id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS visitor_blocks_contact_key
  ON public.visitor_blocks (workspace_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS visitor_blocks_workspace_idx
  ON public.visitor_blocks (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS visitor_blocks_contact_idx
  ON public.visitor_blocks (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS visitor_blocks_conversation_idx
  ON public.visitor_blocks (conversation_id) WHERE conversation_id IS NOT NULL;
COMMENT ON TABLE public.visitor_blocks IS
  'Visitors a workspace blocked: contact, signed visitor ids and, when asked for, the hash of an address. Server-only. Migration 467.';

ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS visitor_blocked_at timestamptz;
COMMENT ON COLUMN public.conversations.visitor_blocked_at IS
  'Since when the visitor of this conversation is blocked (visitor_blocks); NULL: they are not. Migration 467.';

CREATE OR REPLACE FUNCTION public.visitor_is_blocked(
  p_workspace_id uuid,
  p_visitor_id text DEFAULT NULL,
  p_contact_id uuid DEFAULT NULL,
  p_ip_hash text DEFAULT NULL
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.visitor_blocks b
     WHERE b.workspace_id = p_workspace_id
       AND (b.contact_id = p_contact_id
            OR (nullif(p_visitor_id, '') IS NOT NULL AND p_visitor_id = ANY (b.visitor_ids))
            OR (nullif(p_ip_hash, '') IS NOT NULL AND b.ip_hash = p_ip_hash)
            OR (nullif(p_visitor_id, '') IS NOT NULL AND b.contact_id IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.visitor_sessions s
                   WHERE s.workspace_id = p_workspace_id AND s.visitor_id = p_visitor_id
                     AND s.contact_id = b.contact_id)))
  );
$fn$;
COMMENT ON FUNCTION public.visitor_is_blocked(uuid, text, uuid, text) IS
  'Whether a signed visitor, a contact or a hashed address is blocked in the workspace. Server-only. Migration 467.';

CREATE OR REPLACE FUNCTION public.visitor_block(
  p_workspace_id uuid,
  p_conversation_id uuid,
  p_blocked_by uuid,
  p_with_ip boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_contact uuid;
  v_session uuid;
  v_meta jsonb;
  v_visitors text[];
  v_ip text;
  v_block uuid;
  v_now timestamptz := clock_timestamp();
  v_ids uuid[];
BEGIN
  -- One block at a time per workspace: two operators blocking the same
  -- person make one row.
  PERFORM pg_advisory_xact_lock(hashtextextended('visitor_block:' || p_workspace_id::text, 0));

  SELECT cv.contact_id, cv.visitor_session_id, coalesce(cv.metadata, '{}'::jsonb)
    INTO v_contact, v_session, v_meta
    FROM public.conversations cv
   WHERE cv.id = p_conversation_id AND cv.workspace_id = p_workspace_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  -- An operator who wrote to the platform's support is nobody's visitor.
  IF v_meta->>'channel' = 'platform_support'
     OR EXISTS (SELECT 1 FROM public.platform_support_threads p WHERE p.conversation_id = p_conversation_id) THEN
    RETURN jsonb_build_object('outcome', 'not_a_visitor');
  END IF;

  SELECT coalesce(array_agg(DISTINCT x.v), '{}') INTO v_visitors
    FROM (
      SELECT s.visitor_id AS v FROM public.visitor_sessions s
       WHERE s.workspace_id = p_workspace_id AND (s.id = v_session OR s.contact_id = v_contact)
      UNION ALL
      SELECT v_meta->>'visitor_id'
      UNION ALL
      SELECT c.metadata->>'visitor_id' FROM public.contacts c
       WHERE c.id = v_contact AND c.workspace_id = p_workspace_id
    ) x
   WHERE nullif(x.v, '') IS NOT NULL;
  IF v_contact IS NULL AND cardinality(v_visitors) = 0 THEN
    RETURN jsonb_build_object('outcome', 'nobody');
  END IF;

  IF p_with_ip THEN
    SELECT s.ip_hash INTO v_ip FROM public.visitor_sessions s
     WHERE s.workspace_id = p_workspace_id AND s.visitor_id = ANY (v_visitors) AND nullif(s.ip_hash, '') IS NOT NULL
     ORDER BY s.last_seen_at DESC NULLS LAST LIMIT 1;
  END IF;

  SELECT b.id INTO v_block FROM public.visitor_blocks b
   WHERE b.workspace_id = p_workspace_id AND (b.contact_id = v_contact OR b.visitor_ids && v_visitors)
   ORDER BY (b.contact_id IS NOT DISTINCT FROM v_contact) DESC, b.created_at LIMIT 1;
  IF v_block IS NULL THEN
    INSERT INTO public.visitor_blocks (workspace_id, contact_id, conversation_id, visitor_ids, ip_hash, blocked_by, created_at)
    VALUES (p_workspace_id, v_contact, p_conversation_id, v_visitors, v_ip, p_blocked_by, v_now)
    RETURNING id INTO v_block;
  ELSE
    UPDATE public.visitor_blocks b
       SET contact_id = coalesce(b.contact_id, v_contact),
           visitor_ids = ARRAY(SELECT DISTINCT unnest(b.visitor_ids || v_visitors)),
           ip_hash = coalesce(v_ip, b.ip_hash)
     WHERE b.id = v_block;
  END IF;

  UPDATE public.contacts
     SET is_spam = true, spam_marked_at = v_now, spam_marked_by = p_blocked_by
   WHERE id = v_contact AND workspace_id = p_workspace_id AND NOT is_spam;
  WITH moved AS (
    UPDATE public.conversations cv
       SET visitor_blocked_at = v_now,
           spam_marked_at = CASE WHEN cv.is_spam THEN cv.spam_marked_at ELSE v_now END,
           spam_marked_by = CASE WHEN cv.is_spam THEN cv.spam_marked_by ELSE p_blocked_by END,
           is_spam = true
     WHERE cv.workspace_id = p_workspace_id
       AND (cv.id = p_conversation_id OR cv.contact_id = v_contact
            OR cv.visitor_session_id IN (SELECT s.id FROM public.visitor_sessions s
                                          WHERE s.workspace_id = p_workspace_id AND s.visitor_id = ANY (v_visitors)))
    RETURNING cv.id
  )
  SELECT array_agg(id) INTO v_ids FROM moved;

  RETURN jsonb_build_object('outcome', 'blocked', 'block_id', v_block, 'contact_id', v_contact,
    'conversation_ids', to_jsonb(v_ids), 'ip_blocked', (SELECT b.ip_hash IS NOT NULL FROM public.visitor_blocks b WHERE b.id = v_block));
END;
$fn$;
COMMENT ON FUNCTION public.visitor_block(uuid, uuid, uuid, boolean) IS
  'Blocks who is behind a conversation (contact, visitor ids, the hash of the last address when asked) and moves their conversations to Spam. Server-only. Migration 467.';

CREATE OR REPLACE FUNCTION public.visitor_unblock(
  p_workspace_id uuid,
  p_conversation_id uuid DEFAULT NULL,
  p_block_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_contact uuid;
  v_session uuid;
  v_visitor text;
  v_contacts uuid[];
  v_visitors text[];
  v_convs uuid[];
  v_ids uuid[];
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('visitor_block:' || p_workspace_id::text, 0));
  IF p_conversation_id IS NOT NULL THEN
    SELECT cv.contact_id, cv.visitor_session_id INTO v_contact, v_session
      FROM public.conversations cv WHERE cv.id = p_conversation_id AND cv.workspace_id = p_workspace_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'not_found');
    END IF;
    SELECT s.visitor_id INTO v_visitor FROM public.visitor_sessions s
     WHERE s.id = v_session AND s.workspace_id = p_workspace_id;
  END IF;

  WITH gone AS (
    DELETE FROM public.visitor_blocks b
     WHERE b.workspace_id = p_workspace_id
       AND (b.id = p_block_id OR b.conversation_id = p_conversation_id OR b.contact_id = v_contact
            OR (v_visitor IS NOT NULL AND v_visitor = ANY (b.visitor_ids)))
    RETURNING b.contact_id, b.conversation_id, b.visitor_ids
  )
  SELECT coalesce(array_agg(g.contact_id) FILTER (WHERE g.contact_id IS NOT NULL), '{}'),
         coalesce(array_agg(g.conversation_id) FILTER (WHERE g.conversation_id IS NOT NULL), '{}'),
         coalesce((SELECT array_agg(DISTINCT v) FROM gone g2, unnest(g2.visitor_ids) v), '{}')
    INTO v_contacts, v_convs, v_visitors
    FROM gone g;
  IF v_contact IS NOT NULL THEN v_contacts := v_contacts || v_contact; END IF;
  IF p_conversation_id IS NOT NULL THEN v_convs := v_convs || p_conversation_id; END IF;

  UPDATE public.contacts SET is_spam = false, spam_marked_at = NULL, spam_marked_by = NULL
   WHERE workspace_id = p_workspace_id AND id = ANY (v_contacts) AND is_spam;
  WITH back AS (
    UPDATE public.conversations cv
       SET visitor_blocked_at = NULL, is_spam = false, spam_marked_at = NULL, spam_marked_by = NULL
     WHERE cv.workspace_id = p_workspace_id AND cv.visitor_blocked_at IS NOT NULL
       AND (cv.id = ANY (v_convs) OR cv.contact_id = ANY (v_contacts)
            OR cv.visitor_session_id IN (SELECT s.id FROM public.visitor_sessions s
                                          WHERE s.workspace_id = p_workspace_id AND s.visitor_id = ANY (v_visitors)))
    RETURNING cv.id
  )
  SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
  RETURN jsonb_build_object('outcome', 'unblocked', 'contact_id', v_contact, 'conversation_ids', to_jsonb(v_ids));
END;
$fn$;
COMMENT ON FUNCTION public.visitor_unblock(uuid, uuid, uuid) IS
  'Takes a block back, by a conversation of theirs or by its id, and their conversations out of Spam. Server-only. Migration 467.';

-- The backend's alone.
DO $m467$
DECLARE
  f text;
  r text;
BEGIN
  ALTER TABLE public.visitor_blocks ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.visitor_blocks FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.visitor_blocks FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON public.visitor_blocks TO service_role;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'visitor_blocks' AND policyname = 'service_role_only') THEN
      CREATE POLICY service_role_only ON public.visitor_blocks FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'public.visitor_is_blocked(uuid, text, uuid, text)',
    'public.visitor_block(uuid, uuid, uuid, boolean)',
    'public.visitor_unblock(uuid, uuid, uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END IF;
  END LOOP;
END $m467$;

-- Super Admin → Database (331): made by use, emptied with the conversations.
DO $purge$
DECLARE _tables text[];
BEGIN
  IF to_regprocedure('public.admin_reset_operational_tables()') IS NULL THEN RETURN; END IF;
  SELECT public.admin_reset_operational_tables() INTO _tables;
  IF NOT ('visitor_blocks' = ANY (_tables)) THEN
    EXECUTE format('CREATE OR REPLACE FUNCTION public.admin_reset_operational_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
      array_append(_tables, 'visitor_blocks'));
  END IF;
END $purge$;

RESET lock_timeout;
