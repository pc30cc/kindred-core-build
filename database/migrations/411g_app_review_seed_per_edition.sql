-- 411g — the App Review demo wears the running edition's name.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. The code
-- running today works with it. A second run changes nothing.
--
-- It writes no data: it replaces four of the seed's functions (249, 267), so
-- it shows on the next seed only. In WebYar the demo stays as it is. In
-- RESPOK the workspace is "RESPOK Demo", the links in the demo's chats and
-- saved replies are respok.app's, and the two demo colleagues have
-- demo.respok.app addresses (a demo seeded earlier keeps the same two people,
-- renamed). The slug ws_appreview and the account App Review signs in with
-- are the same in both editions (docs/operations/EDITIONS.md). The rest is
-- the functions' text, unchanged.
--
-- Needs 249, 257 (platform_edition()) and 267. No hosted twin under
-- supabase/migrations. It opens no transaction of its own and touches no
-- archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.app_review_seed_people(_password_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ids jsonb := '{}'::jsonb;
  v_id  uuid;
  r     record;
  v_iran boolean := public.platform_edition() = 'iran';
BEGIN
  FOR r IN SELECT p.k, p.name,
                  p.mailbox || CASE WHEN v_iran THEN '@demo.webyar.ai' ELSE '@demo.respok.app' END AS email,
                  p.mailbox || '@demo.webyar.ai' AS first_email
             FROM (VALUES ('owner', 'emma.wilson', 'Emma Wilson'),
                          ('mate', 'daniel.carter', 'Daniel Carter')) p(k, mailbox, name)
  LOOP
    -- A demo seeded before this edition had its own addresses keeps its people.
    IF NOT v_iran THEN
      UPDATE public.profiles SET email = r.email
       WHERE email = r.first_email
         AND NOT EXISTS (SELECT 1 FROM public.profiles o WHERE o.email = r.email);
    END IF;
    SELECT id INTO v_id FROM public.profiles WHERE email = r.email;
    IF v_id IS NULL THEN
      INSERT INTO public.profiles (id, email, full_name, preferred_locale, signup_locale)
      VALUES (gen_random_uuid(), r.email, r.name, 'en', 'en') RETURNING id INTO v_id;
    END IF;
    INSERT INTO public.user_credentials (user_id, status) VALUES (v_id, 'disabled')
    ON CONFLICT (user_id) DO UPDATE SET status = 'disabled', updated_at = now();
    v_ids := v_ids || jsonb_build_object(r.k, v_id);
  END LOOP;

  -- Brought back when App Review deleted it last time.
  SELECT id INTO v_id FROM public.profiles WHERE email = 'apple@webyar.ai';
  IF v_id IS NULL THEN
    IF _password_hash IS NULL THEN
      RAISE EXCEPTION 'app_review_password_required';
    END IF;
    INSERT INTO public.profiles (id, email, full_name, preferred_locale, signup_locale)
    VALUES (gen_random_uuid(), 'apple@webyar.ai', 'Alex Morgan', 'en', 'en') RETURNING id INTO v_id;
    INSERT INTO public.user_credentials (user_id, password_hash, password_algo, password_set_at,
                                         email_verified_at, status)
    VALUES (v_id, _password_hash, 'argon2id', now(), now(), 'active')
    ON CONFLICT (user_id) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, password_algo = 'argon2id',
           password_set_at = now(), email_verified_at = now(),
           status = 'active', failed_login_count = 0, updated_at = now();
  ELSE
    UPDATE public.profiles SET full_name = 'Alex Morgan', preferred_locale = 'en' WHERE id = v_id;
    -- Whether it may sign in is the switch's to say, never the seed's.
    INSERT INTO public.user_credentials (user_id, email_verified_at, status)
    VALUES (v_id, now(), 'active')
    ON CONFLICT (user_id) DO UPDATE
       SET email_verified_at = coalesce(public.user_credentials.email_verified_at, now()),
           failed_login_count = 0, updated_at = now();
    IF _password_hash IS NOT NULL THEN
      UPDATE public.user_credentials
         SET password_hash = _password_hash, password_algo = 'argon2id',
             password_set_at = now(), updated_at = now()
       WHERE user_id = v_id;
    END IF;
  END IF;
  RETURN v_ids || jsonb_build_object('me', v_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_people(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_people(text) TO service_role;

CREATE OR REPLACE FUNCTION public.app_review_seed_workspace(_p jsonb, _plan uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_owner uuid := (_p->>'owner')::uuid;
  v_acct  uuid;
  v_ws    uuid;
  v_sub   public.workspace_subscriptions%ROWTYPE;
  v_table text;
  v_name  text := CASE WHEN public.platform_edition() = 'iran' THEN 'Webyar Demo' ELSE 'RESPOK Demo' END;
BEGIN
  SELECT id INTO v_ws FROM public.workspaces WHERE slug = 'ws_appreview';
  IF v_ws IS NULL THEN
    SELECT id INTO v_acct FROM public.accounts WHERE owner_id = v_owner ORDER BY created_at LIMIT 1;
    IF v_acct IS NULL THEN
      INSERT INTO public.accounts (name, slug, owner_id)
      VALUES (v_name, 'acc_appreview', v_owner) RETURNING id INTO v_acct;
    END IF;
    INSERT INTO public.account_members (account_id, user_id, role) VALUES (v_acct, v_owner, 'owner')
    ON CONFLICT (account_id, user_id) DO NOTHING;
    v_ws := public.create_workspace_atomic(v_acct, v_name, 'ws_appreview', v_owner);
  END IF;
  UPDATE public.accounts SET name = v_name WHERE slug = 'acc_appreview' AND name <> v_name;
  UPDATE public.workspaces
     SET name = v_name, default_locale = 'en', panel_locale = 'en', widget_locale = 'en'
   WHERE id = v_ws;

  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (v_ws, (_p->>'me')::uuid, 'admin'), (v_ws, (_p->>'mate')::uuid, 'agent')
  ON CONFLICT (workspace_id, user_id) DO UPDATE
     SET role = EXCLUDED.role, suspended_at = NULL, suspended_by = NULL, suspend_reason = NULL;

  -- Granted as Super Admin would: the subscription until 2099 and the
  -- month's AI credit (granted once per month).
  SELECT * INTO v_sub FROM public.workspace_subscriptions WHERE workspace_id = v_ws;
  IF v_sub.plan_id IS DISTINCT FROM _plan OR v_sub.current_period_end IS NULL
     OR v_sub.current_period_end < now() + interval '1 year' THEN
    PERFORM public.billing_account_write_subscription(v_ws, _plan, 'yearly', now(),
      timestamptz '2099-12-31 00:00:00+00', 'active', 'admin_grant', NULL, '{"source":"app_review"}');
    PERFORM public.billing_account_grant_month(v_ws, _plan, now(), timestamptz '2099-12-31 00:00:00+00');
  END IF;

  FOREACH v_table IN ARRAY ARRAY['team_messages', 'conversation_notes', 'conversations', 'web_analytics_events',
                                 'visitor_page_views', 'visitor_presence', 'visitor_sessions', 'contacts',
                                 'canned_responses', 'workspace_department_members', 'workspace_departments']
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE workspace_id = $1', v_table) USING v_ws;
  END LOOP;

  WITH d AS (
    INSERT INTO public.workspace_departments (workspace_id, name, enabled, chat_enabled, audio_enabled, video_enabled, sort_order)
    VALUES (v_ws, 'Sales', true, true, true, true, 1), (v_ws, 'Support', true, true, true, true, 2)
    RETURNING id, name
  )
  INSERT INTO public.workspace_department_members (department_id, workspace_id, user_id)
  SELECT d.id, v_ws, (_p->>m.who)::uuid
    FROM d JOIN (VALUES ('Sales', 'me'), ('Support', 'me'), ('Sales', 'owner'), ('Support', 'mate')) m(name, who)
      ON m.name = d.name;
  RETURN v_ws;
END;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_workspace(jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_workspace(jsonb, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.app_review_seed_inbox_more(_ws uuid, _p jsonb, _ids jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM public.app_review_seed_thread(_ws, _p, _ids, t.c,
    CASE WHEN public.platform_edition() = 'iran' THEN t.m
         ELSE replace(t.m::text, 'help.webyar.ai/', 'help.respok.app/')::jsonb END) FROM (VALUES
    ('{"k":"ava","subject":"Widget not showing on Shopify","status":"pending","tags":["technical"],"mine":true}'::jsonb,
     '[["contact",1620,"The chat widget doesn''t appear on my Shopify store after I pasted the code.",true],
       ["agent",1560,"Thanks Ava. Could you send a screenshot of your theme.liquid file where you pasted the snippet? It should go right before </body>.",false]]'::jsonb),
    ('{"k":"ethan","s":"ethan","subject":"Setting up the call center","status":"resolved","tags":["onboarding"],"mine":true}',
     '[["contact",1560,"Could someone walk me through setting up call queues? A quick call would be easiest.",true],
       ["system",1555,"Alex Morgan invited the visitor to an audio call",false,{"kind":"call_invitation","channel":"audio","operator_name":"Alex Morgan","status":"accepted"}],
       ["system",1550,"Call ended",false,{"kind":"call_ended","duration_seconds":252,"ended_by":"operator","end_reason":"hangup"}],
       ["agent",1548,"Great talking to you, Ethan! As promised, here''s the guide: help.webyar.ai/call-queues",false],
       ["contact",1500,"All set, the queue is working. Thank you!",true]]'),
    ('{"k":"mia","subject":"Reschedule my appointment","tags":["booking"],"meta":{"channel":"whatsapp"}}',
     '[["contact",35,"Hi, can I move my fitting appointment from Thursday to Friday morning?",false],
       ["contact",33,"Any time before 11am works for me.",false]]'),
    ('{"k":"lucas","subject":"Webhook for new orders","priority":"low","tags":["api"],"mine":true,"meta":{"channel":"telegram"}}',
     '[["contact",300,"Is there a webhook I can use to get notified about new conversations?",true],
       ["agent",285,"Yes — under Settings → Integrations → Webhooks you can subscribe to conversation.created.",false],
       ["contact",270,"Perfect, found it. Thanks!",true]]'),
    ('{"k":"charlotte","subject":"Invoice for September","tags":["billing"],"meta":{"channel":"email"}}',
     '[["contact",120,"Hello,\n\nCould you resend the invoice for September with our VAT number (GB 123 4567 89) on it?\n\nKind regards,\nCharlotte Davies",false]]'),
    ('{"k":"anon","s":"anon"}',
     '[["contact",1,"Hi, is anyone there? I have a question about the Pro plan.",false]]'),
    ('{"k":"spam","subject":"Grow your sales 10x","priority":"low","spam":true}',
     '[["contact",2880,"Grow your sales 10x with our guaranteed marketing package! Reply YES for a free trial.",false]]'),
    ('{"k":"ben","subject":"Feature request: dark mode","status":"resolved","priority":"low","tags":["feedback"],"mine":true}',
     '[["contact",8640,"Love the product! Any plans for a dark mode in the dashboard?",true],
       ["agent",7200,"Thanks Ben! Dark mode is now live — switch it on under Settings → Appearance.",false]]')
  ) t(c, m);
END;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_inbox_more(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_inbox_more(uuid, jsonb, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.app_review_seed_team(_ws uuid, _p jsonb)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
  INSERT INTO public.team_messages (workspace_id, sender_id, recipient_id, body, read_at, created_at)
  SELECT _ws, (_p->>f)::uuid, (_p->>t)::uuid, body,
         now() - make_interval(mins => read_ago), now() - make_interval(mins => ago)
    FROM (VALUES ('owner', 'me', 'Morning Alex! Could you pick up Olivia Bennett''s chat? Her order is stuck in transit.', 21, 20),
                 ('me', 'owner', 'On it. I''ll check with the carrier and upgrade her shipping if needed.', 19, NULL),
                 ('owner', 'me', 'Thanks! Also, Liam''s quote is approved — 20% annual discount.', 10, NULL),
                 ('mate', 'me', 'I updated the shipping saved reply with the new express price.', 180, 120),
                 ('me', 'mate', 'Perfect, thank you Daniel!', 175, NULL)) m(f, t, body, ago, read_ago);

  INSERT INTO public.canned_responses (workspace_id, created_by, locale, shortcut, title, body, is_active)
  SELECT _ws, (_p->>who)::uuid, 'en', shortcut, title,
         CASE WHEN public.platform_edition() = 'iran' THEN body
              ELSE replace(body, 'webyar.ai/', 'respok.app/') END, true
    FROM (VALUES ('owner', 'hello', 'Greeting', 'Hi {{contact.name}}, thanks for reaching out! How can I help you today?'),
                 ('mate', 'shipping', 'Shipping times', 'Standard shipping takes 3–5 business days. Express delivery arrives in 1–2 business days for $14.90.'),
                 ('owner', 'refund', 'Refund policy', 'Refunds are processed within 5 business days and go back to the original payment method.'),
                 ('owner', 'pricing', 'Pricing', 'You can compare all plans at webyar.ai/pricing. Annual billing saves 20%.'),
                 ('mate', 'bye', 'Closing', 'Glad I could help, {{contact.name}}! Have a great day.')) r(who, shortcut, title, body);
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_team(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_team(uuid, jsonb) TO service_role;
