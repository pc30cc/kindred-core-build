-- 448 — WebYar's App Review demo is a demo of its own.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. The code
-- running today works with it. A second run changes nothing.
--
-- It writes no data: it shows on the next seed only (Super Admin → Mobile
-- App → App Review). Both editions wrote the same people and the same
-- conversations; now WebYar's demo is another shop, with its own colleagues,
-- customers, conversations, notes, saved replies and pages. RESPOK's demo
-- stays exactly as it is. The account App Review signs in with
-- (apple@webyar.ai) keeps its address and its password; only the name it
-- shows changes.
--
-- Needs 249, 257 and 411g. No hosted twin under supabase/migrations. It opens
-- no transaction of its own and touches no archive schema or table.

SET lock_timeout = '5s';

-- What a page of WebYar's demo shop is called.
CREATE OR REPLACE FUNCTION public.app_review_seed_webyar_title(_path text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE _path
           WHEN '/' THEN 'Maple & Hearth — Furniture and home'
           WHEN '/collections/living-room' THEN 'Living room'
           WHEN '/collections/lighting' THEN 'Lighting'
           WHEN '/products/halden-oak-table' THEN 'Halden oak table'
           WHEN '/products/brass-desk-lamp' THEN 'Brass desk lamp'
           WHEN '/journal/how-to-choose-a-rug' THEN 'How to choose a rug'
           WHEN '/trade-account' THEN 'Open a trade account'
           WHEN '/orders/track' THEN 'Track an order'
           WHEN '/help' THEN 'Help centre'
           ELSE initcap(replace(split_part(_path, '/', -1), '-', ' '))
         END;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_webyar_title(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_webyar_title(text) TO service_role;

-- Returns {key: contact id}, as app_review_seed_contacts does.
CREATE OR REPLACE FUNCTION public.app_review_seed_webyar_contacts(_ws uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH c(k, name, email, phone, code, age) AS (VALUES
    ('hannah', 'Hannah Collins', 'hannah.collins@example.com', '+1 206 555 0117', NULL, '52 days'),
    ('oscar', 'Oscar Pearson', 'oscar.pearson@example.co.uk', '+44 20 7946 0815', NULL, '9 days'),
    ('elena', 'Elena Ramirez', 'elena.ramirez@example.com', NULL, NULL, '2 days'),
    ('felix', 'Felix Wagner', 'felix.wagner@example.de', '+49 30 901870', NULL, '71 days'),
    ('ruby', 'Ruby Sullivan', 'ruby.sullivan@example.ie', NULL, NULL, '26 days'),
    ('caleb', 'Caleb Turner', 'caleb.turner@example.com', '+1 503 555 0164', NULL, '84 days'),
    ('zoe', 'Zoe Parker', NULL, '+1 312 555 0139', NULL, '6 days'),
    ('jonas', 'Jonas Keller', NULL, NULL, NULL, '4 days'),
    ('beatrice', 'Beatrice Hughes', 'beatrice.hughes@example.co.uk', NULL, NULL, '33 days'),
    ('guest', NULL, NULL, NULL, '4K7M', '12 minutes'),
    ('junk', 'Instant Followers', 'offers@instant-followers.example', NULL, NULL, '3 days'),
    ('samuel', 'Samuel Osborne', 'samuel.osborne@example.com', NULL, NULL, '140 days'),
    ('chloe', 'Chloe Kim', 'chloe.kim@example.com', NULL, NULL, '1 day')
  ), ins AS (
    INSERT INTO public.contacts (workspace_id, name, email, phone, visitor_code, metadata, created_at)
    SELECT _ws, name, email, phone, code, '{"app_review_seed":true}', now() - age::interval FROM c
    RETURNING id, coalesce(name, visitor_code) AS n
  )
  SELECT jsonb_object_agg(c.k, ins.id) FROM ins JOIN c ON coalesce(c.name, c.code) = ins.n;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_webyar_contacts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_webyar_contacts(uuid) TO service_role;

-- Seven visitors on the site now, kept there by app_review_keep_visitors_live,
-- and three past visits. Returns {key: session id}.
CREATE OR REPLACE FUNCTION public.app_review_seed_webyar_visitors(_ws uuid, _contacts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ids jsonb;
BEGIN
  WITH v(k, page, ref, browser, device, os, cc, country, region, city, lat, lng, tz, lang, started, seen) AS (VALUES
    ('hannah', '/orders/track', 'https://www.google.com/', 'Safari', 'mobile', 'iOS', 'US', 'United States', 'Washington', 'Seattle', 47.6062, -122.3321, 'America/Los_Angeles', 'en-US', 22, 1),
    ('guest', '/showrooms', 'https://www.instagram.com/', 'Chrome', 'mobile', 'Android', 'IE', 'Ireland', 'Leinster', 'Dublin', 53.3498, -6.2603, 'Europe/Dublin', 'en-IE', 12, 1),
    ('elena', '/products/halden-oak-table', 'https://www.pinterest.com/', 'Safari', 'desktop', 'macOS', 'ES', 'Spain', 'Community of Madrid', 'Madrid', 40.4168, -3.7038, 'Europe/Madrid', 'es-ES', 10, 1),
    ('chloe', '/collections/lighting', 'https://www.google.com/', 'Edge', 'desktop', 'Windows', 'US', 'United States', 'Colorado', 'Denver', 39.7392, -104.9903, 'America/Denver', 'en-US', 7, 1),
    ('stockholm', '/journal/how-to-choose-a-rug', 'https://www.google.se/', 'Chrome', 'desktop', 'macOS', 'SE', 'Sweden', 'Stockholm', 'Stockholm', 59.3293, 18.0686, 'Europe/Stockholm', 'sv-SE', 5, 1),
    ('melbourne', '/', '', 'Safari', 'mobile', 'iOS', 'AU', 'Australia', 'Victoria', 'Melbourne', -37.8136, 144.9631, 'Australia/Melbourne', 'en-AU', 3, 1),
    ('amsterdam', '/collections/living-room', 'https://www.bing.com/', 'Firefox', 'tablet', 'Android', 'NL', 'Netherlands', 'North Holland', 'Amsterdam', 52.3676, 4.9041, 'Europe/Amsterdam', 'nl-NL', 14, 1),
    ('oscar', '/trade-account', 'https://www.linkedin.com/', 'Chrome', 'desktop', 'Windows', 'GB', 'United Kingdom', 'England', 'Bristol', 51.4545, -2.5879, 'Europe/London', 'en-GB', 210, 185),
    ('felix', '/checkout', '', 'Firefox', 'desktop', 'Windows', 'DE', 'Germany', 'Hamburg', 'Hamburg', 53.5511, 9.9937, 'Europe/Berlin', 'de-DE', 58, 41),
    ('caleb', '/products/loft-corner-sofa', 'https://www.google.com/', 'Safari', 'tablet', 'iPadOS', 'US', 'United States', 'Oregon', 'Portland', 45.5152, -122.6784, 'America/Los_Angeles', 'en-US', 1710, 1640)
  ), ins AS (
    INSERT INTO public.visitor_sessions (workspace_id, visitor_id, current_page, referrer, browser, device, os,
             country, city, started_at, last_seen_at, contact_id, identity_state, metadata, language,
             geo_country_code, geo_country_name, geo_region, geo_city, geo_latitude, geo_longitude,
             geo_timezone, geo_accuracy_level, geo_source_provider, geo_resolved_at)
    SELECT _ws, 'demo-' || k, page, ref, browser, device, os, country, city,
           now() - make_interval(mins => started), now() - make_interval(mins => seen), (_contacts->>k)::uuid,
           CASE WHEN k = 'guest' OR _contacts->>k IS NULL THEN 'anonymous' ELSE 'identified' END,
           CASE WHEN seen = 1 THEN jsonb_build_object('app_review_seed', true, 'app_review_live', true, 'app_review_minutes', started)
                ELSE '{"app_review_seed":true}' END,
           lang, cc, country, region, city, lat, lng, tz, 'city', 'maxmind_local', now()
      FROM v
    RETURNING id, substr(visitor_id, 6) AS k
  )
  SELECT jsonb_object_agg(k, id) INTO v_ids FROM ins;

  INSERT INTO public.visitor_presence (workspace_id, visitor_session_id, status, current_page, updated_at)
  SELECT _ws, id, 'idle', current_page, now() - interval '60 seconds'
    FROM public.visitor_sessions WHERE workspace_id = _ws AND metadata->>'app_review_live' = 'true';
  RETURN v_ids;
END;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_webyar_visitors(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_webyar_visitors(uuid, jsonb) TO service_role;

-- The website chats: open, the AI's, one the AI handed over, and one of
-- Jordan's with an internal note.
CREATE OR REPLACE FUNCTION public.app_review_seed_webyar_inbox(_ws uuid, _p jsonb, _ids jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_oscar uuid;
BEGIN
  PERFORM public.app_review_seed_thread(_ws, _p, _ids, t.c, t.m) FROM (VALUES
    ($j${"k":"hannah","s":"hannah","subject":"Desk lamp arrived with a cracked shade","priority":"high","tags":["damaged","replacement"]}$j$::jsonb,
     $j$[["contact",21,"Hello, my brass desk lamp was delivered this morning and the glass shade is cracked down one side.",true],
       ["system",19,"Nora Whitfield joined the conversation",false,{"kind":"routing_agent_joined","agent_name":"Nora Whitfield"}],
       ["contact",7,"It's order MO-7315. The lamp itself works fine, so a new shade would be enough.",false],
       ["contact",3,"Do I have to send the broken one back?",false]]$j$::jsonb),
    ($j${"k":"elena","s":"elena","subject":"Does the oak table need assembly?","tags":["product"],"meta":{"ai_state":"ai_managed"}}$j$,
     $j$[["contact",10,"Does the Halden table come in one piece or do I have to put it together?",true],
       ["ai",10,"The top arrives in one piece and the four legs screw in by hand. It takes about ten minutes and no tools are needed.",false],
       ["contact",8,"Nice. Will it seat eight people?",true],
       ["ai",8,"The 220 cm size seats eight comfortably. The 180 cm size is best for six.",false]]$j$),
    ($j${"k":"chloe","s":"chloe","subject":"Gift card for a housewarming","tags":["gift card"],"meta":{"ai_state":"ai_managed"}}$j$,
     $j$[["contact",6,"Do you sell gift cards I can send by email?",true],
       ["ai",5,"We do! Choose any amount from $25, add a short note, and it is emailed on the day you pick. Gift cards never expire.",false]]$j$),
    ($j${"k":"felix","s":"felix","subject":"Wrong delivery address","priority":"urgent","tags":["delivery"],"meta":{"ai_state":"needs_human"}}$j$,
     $j$[["contact",56,"I typed my old address at checkout and the van is booked for tomorrow. Can it still be changed?",true],
       ["ai",55,"Thanks for telling us in time. An address on a booked delivery has to be changed by a person, so I'm bringing in a colleague.",false],
       ["system",55,"Waiting in the queue for an available agent",false,{"kind":"routing_in_queue"}],
       ["contact",44,"The new one is Lindenweg 14, Hamburg. The order is MO-7298.",false]]$j$)
  ) t(c, m);

  v_oscar := public.app_review_seed_thread(_ws, _p, _ids,
    $j${"k":"oscar","s":"oscar","subject":"Twenty chairs for a new studio","tags":["trade","quote"],"mine":true}$j$,
    $j$[["contact",210,"Good afternoon! We're fitting out a studio and need twenty of the Birch stacking chairs. Is there a trade price?",true],
      ["agent",204,"Congratulations on the new studio, Oscar! From ten chairs up you get our trade price, 15% off, and we deliver them assembled.",false],
      ["contact",190,"That sounds ideal. When could they be here if we order this week?",true],
      ["agent",186,"They're in our warehouse, so next Wednesday works. I'll hold twenty for you until Friday.",false]]$j$);
  INSERT INTO public.conversation_notes (workspace_id, conversation_id, author_id, body, created_at, updated_at)
  VALUES (_ws, v_oscar, (_p->>'owner')::uuid,
          'Oscar may also need desks in spring. Ask about the second floor when the chairs are delivered.',
          now() - interval '200 minutes', now() - interval '200 minutes');
END;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_webyar_inbox(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_webyar_inbox(uuid, jsonb, jsonb) TO service_role;

-- Waiting on the customer, resolved after a video call, WhatsApp, Telegram,
-- email, a new visitor, spam, and an old resolved thread.
CREATE OR REPLACE FUNCTION public.app_review_seed_webyar_inbox_more(_ws uuid, _p jsonb, _ids jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM public.app_review_seed_thread(_ws, _p, _ids, t.c, t.m) FROM (VALUES
    ($j${"k":"ruby","subject":"Discount code is not accepted","status":"pending","tags":["checkout"],"mine":true}$j$::jsonb,
     $j$[["contact",1480,"The welcome code from your newsletter says it isn't valid when I try to pay.",true],
       ["agent",1455,"Sorry about that, Ruby. Could you tell me which items are in your basket? The code doesn't work together with sale prices.",false]]$j$::jsonb),
    ($j${"k":"caleb","s":"caleb","subject":"Will the corner sofa fit?","status":"resolved","tags":["advice"],"mine":true}$j$,
     $j$[["contact",1710,"I'm not sure the Loft sofa will go around my doorway. Can I show somebody the room?",true],
       ["system",1704,"Jordan Hayes invited the visitor to a video call",false,{"kind":"call_invitation","channel":"video","operator_name":"Jordan Hayes","status":"accepted"}],
       ["system",1693,"Call ended",false,{"kind":"call_ended","duration_seconds":417,"ended_by":"operator","end_reason":"hangup"}],
       ["agent",1690,"Good news, Caleb: with the legs off it clears your door by 6 cm. The measuring guide is at help.webyar.ai/measuring",false],
       ["contact",1640,"Ordered! That call saved me a lot of worry.",true]]$j$),
    ($j${"k":"zoe","subject":"Collecting from the showroom","tags":["pickup"],"meta":{"channel":"whatsapp"}}$j$,
     $j$[["contact",42,"Hey! Is my order ready to pick up from the showroom?",false],
       ["contact",41,"I'm nearby until about four today.",false]]$j$),
    ($j${"k":"jonas","subject":"Oak shelf back in stock?","priority":"low","tags":["stock"],"mine":true,"meta":{"channel":"telegram"}}$j$,
     $j$[["contact",340,"When will the wide oak shelf be available again?",true],
       ["agent",322,"The next batch lands on the 14th. Shall I put one aside for you?",false],
       ["contact",311,"Yes please, that would be great.",true]]$j$),
    ($j${"k":"beatrice","subject":"Returning a wool rug","tags":["return"],"meta":{"channel":"email"}}$j$,
     $j$[["contact",95,"Dear team,\n\nThe wool rug is lovely, but the grey is darker than I expected. It is unused and still rolled up. How do I arrange a return?\n\nMany thanks,\nBeatrice Hughes",false]]$j$),
    ($j${"k":"guest","s":"guest"}$j$,
     $j$[["contact",2,"Hello! Do you deliver to Ireland, and is there a showroom near Dublin?",false]]$j$),
    ($j${"k":"junk","subject":"5000 followers overnight","priority":"low","spam":true}$j$,
     $j$[["contact",3900,"Get 5000 real followers overnight! Limited offer, click the link in our profile.",false]]$j$),
    ($j${"k":"samuel","subject":"Caring for linen covers","status":"resolved","priority":"low","tags":["care"],"mine":true}$j$,
     $j$[["contact",9900,"Can the linen cushion covers go in the washing machine?",true],
       ["agent",9720,"They can, Samuel: 30 degrees, inside out, and dry them flat. They get softer every time.",false]]$j$)
  ) t(c, m);
END;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_webyar_inbox_more(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_webyar_inbox_more(uuid, jsonb, jsonb) TO service_role;

-- Colleagues' messages, the saved replies and the departments' names.
CREATE OR REPLACE FUNCTION public.app_review_seed_webyar_team(_ws uuid, _p jsonb)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
  INSERT INTO public.team_messages (workspace_id, sender_id, recipient_id, body, read_at, created_at)
  SELECT _ws, (_p->>f)::uuid, (_p->>t)::uuid, body,
         now() - make_interval(mins => read_ago), now() - make_interval(mins => ago)
    FROM (VALUES ('owner', 'me', 'Hi Jordan, Hannah''s lamp came with a broken shade. Can you take it from here?', 18, 17),
                 ('me', 'owner', 'Sure, we have spare shades. I''ll send one out this afternoon.', 16, NULL),
                 ('owner', 'me', 'Lovely. And yes to the trade price for Oscar''s chairs!', 9, NULL),
                 ('mate', 'me', 'The oak shelves are confirmed for the 14th, I put it in the stock list.', 240, 150),
                 ('me', 'mate', 'Great news, Marcus. Jonas has been waiting for one.', 236, NULL)) m(f, t, body, ago, read_ago);

  INSERT INTO public.canned_responses (workspace_id, created_by, locale, shortcut, title, body, is_active)
  SELECT _ws, (_p->>who)::uuid, 'en', shortcut, title, body, true
    FROM (VALUES ('owner', 'welcome', 'Welcome', 'Welcome to Maple & Hearth, {{contact.name}}! What are you looking for today?'),
                 ('mate', 'delivery', 'Delivery days', 'Small items arrive in 2–4 days. For furniture we agree on a day with you and carry it to the room you choose.'),
                 ('owner', 'returns', 'Returns', 'You have 60 days to change your mind. We collect furniture for free and refund you once it is back with us.'),
                 ('mate', 'care', 'Wood care', 'Wipe oak with a damp cloth and oil it twice a year. Our care guide is at help.webyar.ai/oak-care'),
                 ('owner', 'thanks', 'Thank you', 'Thank you, {{contact.name}}. Enjoy your new piece, and write to us any time!')) r(who, shortcut, title, body);

  UPDATE public.workspace_departments
     SET name = CASE name WHEN 'Sales' THEN 'Showroom' WHEN 'Support' THEN 'Customer care' ELSE name END
   WHERE workspace_id = _ws;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_webyar_team(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_webyar_team(uuid, jsonb) TO service_role;

-- The traffic of 249 on this shop's pages, and what its own visitors saw
-- before the page they are on.
CREATE OR REPLACE FUNCTION public.app_review_seed_webyar_pages(_ws uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _to jsonb := '{"/pricing":"/collections/living-room", "/features":"/collections/lighting",
                 "/blog/live-chat-best-practices":"/journal/how-to-choose-a-rug", "/integrations":"/showrooms",
                 "/products/trail-backpack-45l":"/products/halden-oak-table", "/contact":"/help",
                 "/signup":"/trade-account"}';
BEGIN
  UPDATE public.visitor_sessions
     SET current_page = coalesce(_to->>current_page, current_page),
         utm_campaign = CASE WHEN utm_campaign = 'autumn_launch' THEN 'new_season' ELSE utm_campaign END
   WHERE workspace_id = _ws AND metadata->>'app_review_traffic' = 'true';
  UPDATE public.visitor_page_views
     SET url = coalesce(_to->>url, url), title = public.app_review_seed_webyar_title(coalesce(_to->>url, url))
   WHERE workspace_id = _ws;
  UPDATE public.web_analytics_events SET page_url = coalesce(_to->>page_url, page_url) WHERE workspace_id = _ws;

  INSERT INTO public.visitor_page_views (workspace_id, visitor_session_id, url, title, viewed_at)
  SELECT _ws, s.id, pv.url, public.app_review_seed_webyar_title(pv.url), now() - make_interval(mins => pv.ago)
    FROM public.visitor_sessions s
    JOIN (VALUES ('demo-hannah', '/', 22), ('demo-hannah', '/products/brass-desk-lamp', 18), ('demo-hannah', '/help', 11),
                 ('demo-elena', '/collections/living-room', 10), ('demo-guest', '/', 12)) pv(v, url, ago) ON pv.v = s.visitor_id
   WHERE s.workspace_id = _ws;
END;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed_webyar_pages(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_webyar_pages(uuid) TO service_role;

-- 257's; in WebYar, the content above in place of 249's. The accounts are
-- 411g's, which finds the two colleagues by the addresses it knows, so theirs
-- are put back first and given their WebYar names after.
CREATE OR REPLACE FUNCTION public.app_review_seed(_password_hash text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_p    jsonb;
  v_ws   uuid;
  v_ids  jsonb;
  v_iran boolean := public.platform_edition() = 'iran';
BEGIN
  UPDATE public.profiles p SET email = n.theirs
    FROM (VALUES ('nora.whitfield@demo.webyar.ai', 'emma.wilson@demo.webyar.ai'),
                 ('marcus.reed@demo.webyar.ai', 'daniel.carter@demo.webyar.ai'),
                 -- A database that was the other edition's before.
                 ('emma.wilson@demo.respok.app', 'emma.wilson@demo.webyar.ai'),
                 ('daniel.carter@demo.respok.app', 'daniel.carter@demo.webyar.ai')) n(ours, theirs)
   WHERE p.email = n.ours AND (v_iran OR n.ours LIKE '%@demo.webyar.ai')
     AND NOT EXISTS (SELECT 1 FROM public.profiles o WHERE o.email = n.theirs);

  v_p := public.app_review_seed_people(_password_hash);
  v_ws := public.app_review_seed_workspace(v_p, public.app_review_seed_plan());

  UPDATE public.profiles p SET full_name = n.name, email = coalesce(n.email, p.email)
    FROM (VALUES ('me', 'Jordan Hayes', 'Alex Morgan', NULL),
                 ('owner', 'Nora Whitfield', 'Emma Wilson', 'nora.whitfield@demo.webyar.ai'),
                 ('mate', 'Marcus Reed', 'Daniel Carter', 'marcus.reed@demo.webyar.ai')) w(k, ours, theirs, address),
         LATERAL (SELECT CASE WHEN v_iran THEN w.ours ELSE w.theirs END AS name,
                         CASE WHEN v_iran THEN w.address END AS email) n
   WHERE p.id = (v_p->>w.k)::uuid;

  IF v_iran THEN
    v_ids := jsonb_build_object('contacts', public.app_review_seed_webyar_contacts(v_ws));
    v_ids := v_ids || jsonb_build_object('visitors', public.app_review_seed_webyar_visitors(v_ws, v_ids->'contacts'));
    PERFORM public.app_review_seed_webyar_inbox(v_ws, v_p, v_ids);
    PERFORM public.app_review_seed_webyar_inbox_more(v_ws, v_p, v_ids);
    PERFORM public.app_review_seed_webyar_team(v_ws, v_p);
  ELSE
    v_ids := jsonb_build_object('contacts', public.app_review_seed_contacts(v_ws));
    v_ids := v_ids || jsonb_build_object('visitors', public.app_review_seed_visitors(v_ws, v_ids->'contacts'));
    PERFORM public.app_review_seed_inbox(v_ws, v_p, v_ids);
    PERFORM public.app_review_seed_inbox_more(v_ws, v_p, v_ids);
    PERFORM public.app_review_seed_team(v_ws, v_p);
  END IF;
  PERFORM public.app_review_seed_traffic(v_ws);
  PERFORM public.app_review_seed_page_views(v_ws);
  IF v_iran THEN
    PERFORM public.app_review_seed_webyar_pages(v_ws);
  END IF;

  -- The running edition's App Store record; the other edition's is its own.
  UPDATE public.mobile_app_settings
     SET app_review_seeded_at = now(), demo_account_username = 'apple@webyar.ai'
   WHERE edition = public.platform_edition();
  RETURN public.app_review_status();
END;
$function$;

REVOKE ALL ON FUNCTION public.app_review_seed(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed(text) TO service_role;
