-- 336 — a yearly plan's upgrade always pays for at least one month.
--
-- billing_account_upgrade_cost() (261) prices an upgrade that takes effect at
-- once. On a monthly plan it is the price difference, for at least one month.
-- On a yearly plan it is the yearly difference × the whole months left / 12;
-- the last, started month of the period, which the upgrade gives with its AI
-- credit like any other, now counts as one, as on a monthly plan. With a
-- whole month or more left nothing changes (9 months and some days are still
-- 9/12).
--
-- This is 261's function, verbatim, except for that minimum: the yearly cost
-- and `months_left` (the months the cost pays for, which the plan picker
-- names) use it. Same signature, STABLE, SECURITY DEFINER, search_path, and
-- EXECUTE for service_role only. Its callers read the cost from it and need
-- no change: billing_account_upgrade() (261), and 299's
-- billing_account_settle_payment(), for an upgrade paid online.
--
-- Needs 261. It writes no data, and a second run replaces the function with
-- itself. No twin under supabase/migrations (none since 272).
--
-- APPLIED BY HAND on WebYar's database BEFORE the merge of the code it comes
-- with (CLAUDE.md "Migrations"): a dry run inside BEGIN … ROLLBACK first.
-- RESPOK's migrator applies it on push. The backend running before that
-- merge works with it as it is: it shows and takes the cost the function
-- answers. It opens no transaction of its own and touches no archive schema
-- or table. Like 299, it sets lock_timeout 5s itself.

SET lock_timeout = '5s';

DO $guard$
BEGIN
  IF to_regprocedure('public.billing_account_upgrade_cost(uuid, uuid, timestamptz)') IS NULL
     OR to_regprocedure('public.billing_whole_months(timestamptz, timestamptz)') IS NULL THEN
    RAISE EXCEPTION '336 needs 261 (the simple billing upgrade cost is missing)';
  END IF;
END $guard$;

-- What an upgrade to p_plan_id costs now: monthly, the price difference;
-- yearly, the difference × whole months left / 12 (rounded), at least one.
CREATE OR REPLACE FUNCTION public.billing_account_upgrade_cost(
  p_workspace_id uuid,
  p_plan_id      uuid,
  p_at           timestamptz DEFAULT now()
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_sub      public.workspace_subscriptions;
  v_acc      public.billing_accounts;
  v_currency text;
  v_interval text;
  v_new      bigint;
  v_old      bigint;
  v_months   integer;
  v_cost     bigint;
  v_next     bigint;
  v_reprice  bigint;
BEGIN
  v_sub := public.billing_account_paid_subscription(p_workspace_id);
  IF v_sub.id IS NULL OR v_sub.current_period_end <= p_at THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_acc FROM public.billing_accounts WHERE workspace_id = p_workspace_id;
  v_currency := coalesce(v_acc.currency, public.billing_region_currency());
  v_interval := coalesce(v_sub.billing_interval, 'monthly');
  v_new := public.billing_plan_price(p_plan_id, v_currency, v_interval);
  v_old := coalesce(public.billing_plan_price(v_sub.plan_id, v_currency, v_interval), 0);
  IF v_new IS NULL OR v_new <= v_old THEN
    RETURN jsonb_build_object('upgrade', false, 'new_price_minor', v_new, 'old_price_minor', v_old);
  END IF;
  v_months := public.billing_whole_months(p_at, v_sub.current_period_end);
  IF v_interval = 'yearly' THEN
    -- The yearly difference for the whole months left; the period's last,
    -- started month counts as one.
    v_months := greatest(v_months, 1);
    v_cost := round((v_new - v_old)::numeric * v_months / 12);
  ELSE
    -- The monthly difference; a window longer than a month (a Super Admin
    -- grant) pays it for each whole month left.
    v_cost := (v_new - v_old) * greatest(v_months, 1);
  END IF;
  -- A prepaid next period follows the new plan: what it now costs more (or
  -- less) is taken from (or returned to) the balance with the upgrade. (One
  -- paid for a period that was replaced returns whole first; see
  -- billing_account_release_stale_prepaid.)
  IF v_acc.next_period_prepaid_minor IS NOT NULL
     AND v_acc.next_period_start IS NOT DISTINCT FROM v_sub.current_period_end THEN
    v_next := public.billing_plan_price(p_plan_id, v_currency, coalesce(v_acc.scheduled_interval, v_interval));
    v_reprice := CASE WHEN v_next IS NULL THEN -v_acc.next_period_prepaid_minor ELSE v_next - v_acc.next_period_prepaid_minor END;
  END IF;
  RETURN jsonb_build_object(
    'upgrade', true, 'cost_minor', v_cost, 'new_price_minor', v_new, 'old_price_minor', v_old,
    'months_left', CASE WHEN v_interval = 'yearly' OR v_months > 1 THEN v_months END,
    'currency', v_currency, 'billing_interval', v_interval,
    'prepaid_minor', v_acc.next_period_prepaid_minor, 'next_price_minor', v_next, 'reprice_minor', v_reprice,
    'period_end', v_sub.current_period_end
  );
END;
$$;

REVOKE ALL ON FUNCTION public.billing_account_upgrade_cost(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_account_upgrade_cost(uuid, uuid, timestamptz) TO service_role;
