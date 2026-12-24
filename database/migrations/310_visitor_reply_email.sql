-- 310 — The visitor's "your message has a reply" email (owner, 2026-12-24).
--
-- When a person of the team answers in a website widget conversation and the
-- visitor has not seen the answer five minutes later, the visitor is mailed
-- that there is a reply, with a link to the site (never the reply's text).
-- Rules: server/services/visitorReplyEmail.ts; docs/operations/EMAIL.md,
-- "The visitor's reply notice".
--
--   widget_settings.visitor_reply_email   the workspace's switch, on;
--   visitor_reply_notices                 one row per conversation: when its
--     unseen reply is to be looked at (due_at, NULL: nothing waiting) and
--     when the visitor was last mailed. No address and no text;
--   visitor_reply_notice_schedule()       a reply was written: due in N
--     seconds, unless one already waits (so a run of replies is one mail);
--   visitor_reply_notice_claim()          takes the due rows, each once
--     (FOR UPDATE SKIP LOCKED), across backend processes;
--   visitor_email_optouts                 who pressed "stop", per workspace:
--     the SHA-256 of the address, never the address;
--   email_templates                       `visitor_reply_notice` in fa, en
--     and tr for both editions, each only where there is no such row yet.
--
-- Server-only, like 289 and 309: RLS on, nothing for PUBLIC, anon or
-- authenticated. Before this file the backend schedules nothing and the
-- setting answers 409, so the order of this file and the code is safe either
-- way. It mails nobody by itself: only replies written after it are noted.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. Re-runnable. It opens no transaction of its own and
-- touches no financial table or archive schema.

SET lock_timeout = '5s';

ALTER TABLE public.widget_settings
  ADD COLUMN IF NOT EXISTS visitor_reply_email boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.widget_settings.visitor_reply_email IS
  'Email a visitor who left when the team replies (server/services/visitorReplyEmail.ts). Migration 310.';

CREATE TABLE IF NOT EXISTS public.visitor_reply_notices (
  conversation_id uuid        NOT NULL,
  workspace_id    uuid        NOT NULL,
  due_at          timestamptz,
  last_sent_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visitor_reply_notices_pkey PRIMARY KEY (conversation_id),
  CONSTRAINT visitor_reply_notices_conversation_fkey FOREIGN KEY (conversation_id)
    REFERENCES public.conversations (id) ON DELETE CASCADE,
  CONSTRAINT visitor_reply_notices_workspace_fkey FOREIGN KEY (workspace_id)
    REFERENCES public.workspaces (id) ON DELETE CASCADE
);

COMMENT ON TABLE public.visitor_reply_notices IS
  'Per widget conversation: when an unseen reply of the team is looked at for the visitor''s email (due_at; NULL: nothing waiting) and when that visitor was last mailed. Server-only. Migration 310.';

CREATE INDEX IF NOT EXISTS visitor_reply_notices_due_idx
  ON public.visitor_reply_notices (due_at) WHERE due_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS visitor_reply_notices_workspace_idx
  ON public.visitor_reply_notices (workspace_id);

CREATE TABLE IF NOT EXISTS public.visitor_email_optouts (
  workspace_id uuid        NOT NULL,
  address_hash text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visitor_email_optouts_pkey PRIMARY KEY (workspace_id, address_hash),
  CONSTRAINT visitor_email_optouts_workspace_fkey FOREIGN KEY (workspace_id)
    REFERENCES public.workspaces (id) ON DELETE CASCADE,
  CONSTRAINT visitor_email_optouts_hash_check CHECK (address_hash ~ '^[0-9a-f]{64}$')
);

COMMENT ON TABLE public.visitor_email_optouts IS
  'Addresses (SHA-256 of the lower-cased address) that asked for no more reply emails from a workspace''s site. Server-only. Migration 310.';

CREATE OR REPLACE FUNCTION public.visitor_reply_notice_schedule(
  p_workspace_id uuid,
  p_conversation_id uuid,
  p_delay_seconds integer
) RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  INSERT INTO public.visitor_reply_notices AS n (conversation_id, workspace_id, due_at)
  SELECT c.id, c.workspace_id, now() + make_interval(secs => greatest(coalesce(p_delay_seconds, 300), 0))
    FROM public.conversations c
   WHERE c.id = p_conversation_id AND c.workspace_id = p_workspace_id
  ON CONFLICT (conversation_id) DO UPDATE
    SET due_at = coalesce(n.due_at, excluded.due_at);
$fn$;

CREATE OR REPLACE FUNCTION public.visitor_reply_notice_claim(p_limit integer)
RETURNS TABLE (conversation_id uuid, workspace_id uuid, last_sent_at timestamptz)
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  WITH due AS (
    SELECT d.conversation_id
      FROM public.visitor_reply_notices d
     WHERE d.due_at <= now()
     ORDER BY d.due_at
     LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.visitor_reply_notices n
     SET due_at = NULL
    FROM due
   WHERE n.conversation_id = due.conversation_id
  RETURNING n.conversation_id, n.workspace_id, n.last_sent_at;
$fn$;

COMMENT ON FUNCTION public.visitor_reply_notice_schedule(uuid, uuid, integer) IS
  'Notes that a reply waits to be looked at for the visitor''s email, unless one already waits. Server-only. Migration 310.';
COMMENT ON FUNCTION public.visitor_reply_notice_claim(integer) IS
  'Takes the due visitor_reply_notices rows, each once. Server-only. Migration 310.';

DO $m310$
DECLARE
  t text;
  f text;
  r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['visitor_reply_notices', 'visitor_email_optouts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON public.%I FROM %I', t, r);
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
      IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE schemaname = 'public' AND tablename = t AND policyname = 'service_role_only'
      ) THEN
        EXECUTE format('CREATE POLICY service_role_only ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t);
      END IF;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.visitor_reply_notice_schedule(uuid, uuid, integer)',
    'public.visitor_reply_notice_claim(integer)'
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
END
$m310$;

INSERT INTO public.email_templates (workspace_id, edition, slug, locale, subject, html_body, text_body, is_active)
SELECT NULL, e.edition, n.slug, n.locale, n.subject, n.html_body, n.text_body, true
  FROM (VALUES
  -- visitor_reply_notice (fa)
  ('visitor_reply_notice', 'fa',
     'به پیام شما در {site} پاسخ داده شد',
     '<div class="preheader">{workspace} به پیامی که در سایت {site} فرستاده بودید پاسخ داده است.</div><h1>به پیام شما پاسخ داده شد</h1><p>{workspace} به پیامی که در سایت {site} فرستاده بودید پاسخ داده است.</p><p class="action"><a href="{action_url}">مشاهده‌ی پاسخ در سایت</a></p><p class="note">برای دیدن پاسخ، سایت را با همان دستگاه و مرورگری باز کنید که پیام را با آن فرستادید؛ پاسخ در پنجره‌ی گفتگوی سایت است.</p>',
     '{workspace} به پیامی که در سایت {site} فرستاده بودید پاسخ داده است.' || chr(10) || chr(10) || 'مشاهده‌ی پاسخ در سایت: {action_url}' || chr(10) || chr(10) || 'برای دیدن پاسخ، سایت را با همان دستگاه و مرورگری باز کنید که پیام را با آن فرستادید؛ پاسخ در پنجره‌ی گفتگوی سایت است.'),
  -- visitor_reply_notice (en)
  ('visitor_reply_notice', 'en',
     'Your message on {site} has a reply',
     '<div class="preheader">{workspace} replied to the message you sent on {site}.</div><h1>Your message has a reply</h1><p>{workspace} replied to the message you sent on {site}.</p><p class="action"><a href="{action_url}">Read the reply on the site</a></p><p class="note">To read the reply, open the site on the same device and browser you wrote from. The reply is in the site’s chat window.</p>',
     '{workspace} replied to the message you sent on {site}.' || chr(10) || chr(10) || 'Read the reply on the site: {action_url}' || chr(10) || chr(10) || 'To read the reply, open the site on the same device and browser you wrote from. The reply is in the site’s chat window.'),
  -- visitor_reply_notice (tr)
  ('visitor_reply_notice', 'tr',
     '{site} üzerindeki mesajınıza yanıt geldi',
     '<div class="preheader">{workspace}, {site} sitesinden gönderdiğiniz mesaja yanıt verdi.</div><h1>Mesajınıza yanıt geldi</h1><p>{workspace}, {site} sitesinden gönderdiğiniz mesaja yanıt verdi.</p><p class="action"><a href="{action_url}">Yanıtı sitede oku</a></p><p class="note">Yanıtı okumak için siteyi mesajı yazdığınız cihaz ve tarayıcıda açın. Yanıt, sitenin sohbet penceresinde.</p>',
     '{workspace}, {site} sitesinden gönderdiğiniz mesaja yanıt verdi.' || chr(10) || chr(10) || 'Yanıtı sitede oku: {action_url}' || chr(10) || chr(10) || 'Yanıtı okumak için siteyi mesajı yazdığınız cihaz ve tarayıcıda açın. Yanıt, sitenin sohbet penceresinde.')
  ) AS n(slug, locale, subject, html_body, text_body)
 CROSS JOIN (VALUES ('iran'), ('international')) AS e(edition)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.email_templates t
    WHERE t.workspace_id IS NULL AND t.edition = e.edition AND t.slug = n.slug AND t.locale = n.locale
 );

RESET lock_timeout;
