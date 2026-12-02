-- 306 — the App Review plan's seed reads its limits from the Business plan,
-- slug 'business' (owner, 2026-11-30).
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that follows the plan slugs' rename, per CLAUDE.md "Migrations": a
-- dry run inside BEGIN … ROLLBACK first. RESPOK's migrator applies it on
-- push. It writes no data: it only replaces one function, and a second run
-- replaces it with itself.
--
-- The public plans' slugs were renamed by hand on both databases (owner,
-- 2026-11-30): 'pro' (Startup, «استارتاپ») → 'startup', 'professional' (Pro,
-- «حرفه‌ای») → 'pro', 'enterprise' (Business, «تجاری») → 'business'; 'free',
-- 'trial' and 'app-review' unchanged. The public lineup is free, startup,
-- pro, business.
--
-- app_review_seed_plan() (249; last replaced by 293) builds the hidden App
-- Review plan's limits from the plan with slug 'enterprise'. After the rename
-- no row has that slug, so a reseed of the App Review account would start
-- from '{}' and keep only the fixed limits it sets itself, losing the
-- Business plan's other limits.
-- This is 293's function, verbatim, except that the limits come from
-- 'business', falling back to 'enterprise': a fresh self-host chain, whose
-- seed (239) still has 'enterprise' and no 'business', keeps working.
-- Nothing else changes: the fixed key list ('team_calls' included), the
-- fixed limits, the upsert, SET search_path, and EXECUTE for service_role
-- only.
--
-- Needs 293 (the function it replaces). No hosted twin under
-- supabase/migrations, like 272 and 293, which replaced the same function.
-- It opens no transaction of its own and touches no archive schema or table.
-- Like 293, it sets lock_timeout 5s itself.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.app_review_seed_plan()
RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_ent  jsonb;
  v_lim  jsonb;
  v_plan uuid;
BEGIN
  -- Every key any plan carries, on, except the in-app promotions; and what
  -- the iOS app gates on, named outright.
  SELECT coalesce(jsonb_object_agg(k, NOT (k LIKE 'mobile_promo%')), '{}'::jsonb) INTO v_ent
    FROM (SELECT DISTINCT jsonb_object_keys(entitlements) AS k
            FROM public.billing_plans
           WHERE slug <> 'app-review' AND jsonb_typeof(entitlements) = 'object'
          UNION
          SELECT unnest(ARRAY['chat', 'chat_widget', 'contacts', 'visitor_tracking', 'web_analytics', 'analytics',
                              'email', 'email_inbox', 'gmail', 'yahoomail', 'whatsapp', 'telegram', 'instagram',
                              'omnichannel', 'voice', 'video', 'voice_video', 'call_center', 'call_queue',
                              'ai_assistant', 'advanced_ai_agent', 'ai_operator_assist', 'knowledge_base',
                              'inbox_ai_queue', 'inbox_needs_human', 'inbox_team_chat', 'contact_create',
                              'contact_edit', 'contact_tags', 'contact_notes', 'widget_attachments',
                              'widget_voice_notes', 'team_calls'])) keys;
  SELECT (coalesce((SELECT limits FROM public.billing_plans
                          WHERE slug IN ('business', 'enterprise')
                          ORDER BY slug = 'business' DESC LIMIT 1), '{}'::jsonb) - 'storage_gb')
         || jsonb_build_object(
              'max_agents', -1, 'max_contacts', -1, 'max_visitors', -1,
              'max_conversations', -1, 'max_workspaces', -1, 'max_widget_domains', -1,
              'max_concurrent_calls', -1, 'max_call_minutes_per_month', -1,
              'data_retention_days', 400, 'storage_mb', 20480)
    INTO v_lim;

  INSERT INTO public.billing_plans (name, slug, description, sort_order, prices, default_currency,
                                    entitlements, limits, provider_price_ids, is_active, is_free,
                                    is_hidden, trial_days, localized)
  VALUES ('App Review', 'app-review',
          'Hidden. The workspace Apple''s App Review signs in to: every feature, no price.',
          99, '{"IRR":{"monthly":0,"yearly":0}}'::jsonb, 'IRR',
          v_ent, v_lim, '{}'::jsonb, true, false, true, 0, '{}'::jsonb)
  ON CONFLICT (slug) DO UPDATE
     SET entitlements = EXCLUDED.entitlements, limits = EXCLUDED.limits,
         is_active = true, is_hidden = true, updated_at = now()
  RETURNING id INTO v_plan;
  RETURN v_plan;
END;
$$;

REVOKE ALL ON FUNCTION public.app_review_seed_plan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_review_seed_plan() TO service_role;
