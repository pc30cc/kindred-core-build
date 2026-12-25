-- 446 — a replaced period's AI credit ends with it.
--
-- Super Admin's assign and revoke replace the running period: the plan's
-- monthly AI credit of that period belongs to it, as the plan itself does.
-- Until now an assignment granted the new period's month and left what
-- remained of the replaced one's, so two months' credits added up.
--
-- The rule now, the one simple billing already has for older calendar lots
-- (docs/billing/SIMPLE_BILLING.md, "AI credit"): two months' credits never
-- add up. billing_account_admin_replaced(...), which both routes call after
-- they wrote (or removed) the subscription and before the new month is
-- granted, also ends what is left of the replaced period's own months:
--   * only PLAN_ALLOWANCE lots of simple billing's months
--     (`cycle:account:<month start>`), the plan's and an upgrade's alike;
--   * never a bought pack or another credit, never a billing v2 or calendar
--     (`YYYY-MM`) lot;
--   * never a month of the period that runs now; with no subscription left
--     that is the Free plan's calendar month;
--   * what a reply in flight has reserved stays until it settles.
-- The new plan's month is then granted in full, as before. Each lot leaves an
-- EXPIRATION entry in the AI ledger, reason 'plan_period_replaced'.
-- It runs for a workspace with no billing_accounts row too.
--
-- billing_account_admin_replaced is 261's function plus that one call: same
-- signature, answer, SECURITY DEFINER and search_path. New helper:
-- billing_account_end_replaced_allowance. EXECUTE for service_role only.
--
-- Server-only and re-runnable (CREATE OR REPLACE). It writes no data: lots
-- already granted stay as they are until the next assign or revoke of their
-- workspace. The code running today works with it, and it may be applied
-- before or after the merge.
--
-- Applied by hand on WebYar's database (CLAUDE.md, "Migrations": a dry run
-- inside BEGIN … ROLLBACK first); RESPOK by its migrator, on push. Needs 261
-- (billing_account_admin_replaced, billing_account_credit_back) and the AI
-- wallet (ai_wallet_lock, ai_wallet_project). No twin under
-- supabase/migrations (none since 272). It opens no transaction of its own
-- and touches no archive schema or table.

SET lock_timeout = '5s';

DO $guard$
BEGIN
  IF to_regprocedure('public.billing_account_admin_replaced(uuid)') IS NULL
     OR to_regprocedure('public.ai_wallet_lock(uuid)') IS NULL
     OR to_regprocedure('public.ai_wallet_project(uuid)') IS NULL THEN
    RAISE EXCEPTION '446 needs 261 and the AI wallet (billing_account_admin_replaced, ai_wallet_lock, ai_wallet_project)';
  END IF;
END $guard$;

-- Ends what is left of the plan AI credit of months that do not belong to the
-- period running now. Returns the amount that ended.
CREATE OR REPLACE FUNCTION public.billing_account_end_replaced_allowance(p_workspace_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_start timestamptz;
  v_first text;
  v_lot   public.workspace_ai_balance_lots;
  v_left  numeric;
  v_entry uuid;
  v_ended numeric := 0;
  v_count integer := 0;
BEGIN
  -- The first month of the period that runs now, named as
  -- billing_account_grant_month names it: of its months, none is touched.
  SELECT coalesce(s.current_period_start, s.trial_start, s.created_at) INTO v_start
    FROM public.workspace_subscriptions s
   WHERE s.workspace_id = p_workspace_id;
  v_first := 'cycle:account:' || to_char(
    coalesce(v_start AT TIME ZONE 'UTC', date_trunc('month', now() AT TIME ZONE 'UTC')), 'YYYYMMDD"T"HH24MISS');

  PERFORM public.ai_wallet_lock(p_workspace_id);
  FOR v_lot IN
    SELECT * FROM public.workspace_ai_balance_lots
     WHERE workspace_id = p_workspace_id
       AND source_type = 'PLAN_ALLOWANCE'
       AND billing_cycle_id LIKE 'cycle:account:%'
       -- With no subscription the running month is Free's calendar month alone.
       AND CASE WHEN v_start IS NULL THEN billing_cycle_id <> v_first
                ELSE billing_cycle_id COLLATE "C" < v_first COLLATE "C" END
       AND state IN ('ACTIVE', 'EXPIRING')
       AND remaining_amount > 0
     ORDER BY created_at, id
     FOR UPDATE
  LOOP
    v_left := v_lot.remaining_amount - v_lot.reserved_amount;
    IF v_left > 0 THEN
      INSERT INTO public.workspace_ai_ledger (workspace_id, entry_type, amount, billing_cycle_id, reason)
      VALUES (v_lot.workspace_id, 'EXPIRATION', -v_left, v_lot.billing_cycle_id, 'plan_period_replaced')
      RETURNING id INTO v_entry;
      INSERT INTO public.workspace_ai_ledger_allocations (ledger_entry_id, lot_id, amount)
      VALUES (v_entry, v_lot.id, v_left);
      v_ended := v_ended + v_left;
    END IF;
    UPDATE public.workspace_ai_balance_lots
       SET remaining_amount = v_lot.reserved_amount,
           state = CASE WHEN v_lot.reserved_amount > 0 THEN 'EXPIRING' ELSE 'EXPIRED' END,
           updated_at = now()
     WHERE id = v_lot.id;
    v_count := v_count + 1;
  END LOOP;
  IF v_count > 0 THEN
    PERFORM public.ai_wallet_project(p_workspace_id);
  END IF;
  RETURN v_ended;
END;
$function$;

CREATE OR REPLACE FUNCTION public.billing_account_admin_replaced(p_workspace_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_acc public.billing_accounts;
BEGIN
  SELECT * INTO v_acc FROM public.billing_accounts WHERE workspace_id = p_workspace_id FOR UPDATE;
  -- (446) The replaced period's AI credit ends with it, account row or not.
  PERFORM public.billing_account_end_replaced_allowance(p_workspace_id);
  IF v_acc.workspace_id IS NULL THEN
    RETURN 0;
  END IF;
  IF v_acc.next_period_prepaid_minor IS NOT NULL THEN
    PERFORM public.billing_account_credit_back(
      p_workspace_id, v_acc.next_period_prepaid_minor,
      jsonb_build_object('reason', 'admin_assignment', 'for_period_start', v_acc.next_period_start), NULL,
      'prepaid_return:' || p_workspace_id::text || ':admin:' || gen_random_uuid()::text
    );
  END IF;
  UPDATE public.billing_accounts
     SET next_period_prepaid_minor = NULL, next_period_start = NULL,
         scheduled_plan_id = NULL, scheduled_interval = NULL, updated_at = now()
   WHERE workspace_id = p_workspace_id;
  RETURN coalesce(v_acc.next_period_prepaid_minor, 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.billing_account_end_replaced_allowance(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_account_end_replaced_allowance(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.billing_account_admin_replaced(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_account_admin_replaced(uuid) TO service_role;
