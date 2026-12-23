-- 310 — a month's AI credit is its plan's, once, across upgrades.
--
-- billing_account_grant_month(...) grants a month of a period the plan's AI
-- credit once per source: 'plan' for the plan's own month, 'upgrade:<plan>'
-- for what an upgrade adds in the middle of it (261, 267). The two only add
-- up to the new plan's credit when the plan before had an AI credit, whose
-- 'plan' lot is written before the upgrade's. A plan without AI credit
-- leaves no 'plan' lot, so after an upgrade to a plan with it the hourly job
-- found none and granted the month again on top of the upgrade's lot.
--
-- The rule now, for one month (one `cycle:account:<month start>`):
--   * the plan's own lot is not written once an upgrade's lot is there;
--   * an upgrade adds at most what the month's lots are short of the new
--     plan's credit, so a second upgrade over a plan without AI credit in
--     between does not add up either.
-- The next month gets the plan's credit in full, as before. An upgrade
-- between two plans with AI credit still adds exactly their difference, and
-- lots with another cycle id (billing v2's own, the old calendar grant, the
-- Free plan's calendar month) are treated as before.
--
-- This is 267's function, verbatim, plus those two checks. Same signature,
-- SECURITY DEFINER and search_path; EXECUTE for service_role only.
--
-- Server-only and re-runnable (CREATE OR REPLACE). It writes no data: lots
-- already granted stay as they are. Its callers (billing_account_upgrade, the
-- job's billing_account_grant_due_allowances, a purchase, a renewal and a
-- Super Admin assignment) are unchanged, so the code running today works with
-- it, and it may be applied before or after the merge.
--
-- Applied by hand on WebYar's database (CLAUDE.md, "Migrations": a dry run
-- inside BEGIN … ROLLBACK first); RESPOK by its migrator, on push. Needs 261
-- (billing_plan_ai_allowance, billing_whole_months, billing_add_months) and
-- 267. No twin under supabase/migrations (none since 272). It opens no
-- transaction of its own and touches no archive schema or table.

SET lock_timeout = '5s';

DO $guard$
BEGIN
  IF to_regprocedure('public.billing_account_grant_month(uuid, uuid, timestamptz, timestamptz, text, numeric, timestamptz)') IS NULL
     OR to_regprocedure('public.billing_plan_ai_allowance(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION '310 needs 261 and 267 (the month''s AI credit grant is missing)';
  END IF;
END $guard$;

CREATE OR REPLACE FUNCTION public.billing_account_grant_month(p_workspace_id uuid, p_plan_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone, p_source text DEFAULT 'plan'::text, p_amount numeric DEFAULT NULL::numeric, p_at timestamp with time zone DEFAULT now())
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_k           integer;
  v_cycle_start timestamptz;
  v_cycle_end   timestamptz;
  v_cycle_id    text;
  v_amount      numeric;
  v_lot         public.workspace_ai_balance_lots;
  v_left        numeric;
  v_entry       uuid;
  v_retired     integer := 0;
BEGIN
  IF p_period_start IS NULL OR p_period_end IS NULL OR p_at < p_period_start OR p_at >= p_period_end THEN
    RETURN 0;
  END IF;
  -- The month of the period that contains p_at, on the same boundaries
  -- billing_add_months draws (month ends clamp).
  v_k := public.billing_whole_months(p_period_start, p_at);
  WHILE v_k > 0 AND public.billing_add_months(p_period_start, v_k) > p_at LOOP
    v_k := v_k - 1;
  END LOOP;
  WHILE public.billing_add_months(p_period_start, v_k + 1) <= p_at LOOP
    v_k := v_k + 1;
  END LOOP;
  v_cycle_start := public.billing_add_months(p_period_start, v_k);
  v_cycle_end := least(public.billing_add_months(p_period_start, v_k + 1), p_period_end);
  v_cycle_id := 'cycle:account:' || to_char(v_cycle_start AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS');
  v_amount := coalesce(p_amount, public.billing_plan_ai_allowance(p_plan_id, p_workspace_id));
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RETURN 0;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.workspace_ai_balance_lots
     WHERE workspace_id = p_workspace_id
       AND source_type = 'PLAN_ALLOWANCE'
       AND billing_cycle_id = v_cycle_id
       AND allowance_source = p_source
  ) THEN
    RETURN 0;
  END IF;
  -- (310) A month has one AI credit: its plan's. The month of an upgrade was
  -- given it by the upgrade: the whole of it when the plan before had none,
  -- else what was missing on top of that plan's lot. So the plan's own lot
  -- never follows an upgrade's.
  IF p_source = 'plan' AND EXISTS (
    SELECT 1 FROM public.workspace_ai_balance_lots
     WHERE workspace_id = p_workspace_id
       AND source_type = 'PLAN_ALLOWANCE'
       AND billing_cycle_id = v_cycle_id
       AND allowance_source LIKE 'upgrade:%'
  ) THEN
    RETURN 0;
  END IF;
  -- (310) And an upgrade adds at most what this month's lots are short of the
  -- new plan's credit (a plan without AI credit may have come in between).
  IF p_source LIKE 'upgrade:%' THEN
    v_amount := least(v_amount, public.billing_plan_ai_allowance(p_plan_id, p_workspace_id) - (
      SELECT coalesce(sum(original_amount), 0) FROM public.workspace_ai_balance_lots
       WHERE workspace_id = p_workspace_id
         AND source_type = 'PLAN_ALLOWANCE'
         AND billing_cycle_id = v_cycle_id
    ));
    IF v_amount <= 0 THEN
      RETURN 0;
    END IF;
  END IF;
  -- A month billing v2 funded itself (its own period or cycle lot covering
  -- part of this month) is not funded twice. Lots of other paths (a trial,
  -- the Free plan's calendar month) are another plan's credit and do not
  -- count. Only a lot granted within this period counts (267): billing v2
  -- granted a period's lots when it started it (never before its start), so
  -- a lot granted before p_period_start belongs to a period this one
  -- replaced, such as the v2 month running when a Super Admin assigns a
  -- plan. That lot stays the customer's, and the new period is funded too,
  -- as billing v2 did.
  IF p_source = 'plan' AND EXISTS (
    SELECT 1 FROM public.workspace_ai_balance_lots
     WHERE workspace_id = p_workspace_id
       AND source_type = 'PLAN_ALLOWANCE'
       AND coalesce(allowance_source, 'plan') = 'plan'
       AND (billing_cycle_id LIKE 'period:%'
            OR (billing_cycle_id LIKE 'cycle:%' AND billing_cycle_id NOT LIKE 'cycle:account:%'))
       AND created_at >= p_period_start
       AND created_at < v_cycle_end
       AND (expires_at IS NULL OR expires_at > v_cycle_start)
  ) THEN
    RETURN 0;
  END IF;
  IF p_source = 'plan' THEN
    -- The old calendar grant funded this month of this period already.
    IF EXISTS (
      SELECT 1 FROM public.workspace_ai_balance_lots
       WHERE workspace_id = p_workspace_id
         AND source_type = 'PLAN_ALLOWANCE'
         AND billing_cycle_id ~ '^[0-9]{4}-[0-9]{2}$'
         AND created_at >= greatest(p_period_start, v_cycle_start)
         AND created_at < v_cycle_end
    ) THEN
      RETURN 0;
    END IF;
    -- What is left of older calendar lots expires (what is reserved by a
    -- reply in flight stays until it settles).
    PERFORM public.ai_wallet_lock(p_workspace_id);
    FOR v_lot IN
      SELECT * FROM public.workspace_ai_balance_lots
       WHERE workspace_id = p_workspace_id
         AND source_type = 'PLAN_ALLOWANCE'
         AND billing_cycle_id ~ '^[0-9]{4}-[0-9]{2}$'
         AND state IN ('ACTIVE', 'EXPIRING')
         AND remaining_amount > 0
       FOR UPDATE
    LOOP
      v_left := v_lot.remaining_amount - v_lot.reserved_amount;
      IF v_left > 0 THEN
        INSERT INTO public.workspace_ai_ledger (workspace_id, entry_type, amount, billing_cycle_id, reason)
        VALUES (v_lot.workspace_id, 'EXPIRATION', -v_left, v_lot.billing_cycle_id, 'legacy_allowance_superseded')
        RETURNING id INTO v_entry;
        INSERT INTO public.workspace_ai_ledger_allocations (ledger_entry_id, lot_id, amount)
        VALUES (v_entry, v_lot.id, v_left);
      END IF;
      UPDATE public.workspace_ai_balance_lots
         SET remaining_amount = v_lot.reserved_amount,
             state = CASE WHEN v_lot.reserved_amount > 0 THEN 'EXPIRING' ELSE 'EXPIRED' END,
             updated_at = now()
       WHERE id = v_lot.id;
      v_retired := v_retired + 1;
    END LOOP;
    IF v_retired > 0 THEN
      PERFORM public.ai_wallet_project(p_workspace_id);
    END IF;
  END IF;
  PERFORM public.ai_grant_allowance(
    p_workspace_id, v_amount, v_cycle_id, p_source, v_cycle_end,
    'account_allowance:' || p_workspace_id::text || ':' || v_cycle_id || ':' || p_source
  );
  RETURN v_amount;
END;
$function$;

REVOKE ALL ON FUNCTION public.billing_account_grant_month(uuid, uuid, timestamptz, timestamptz, text, numeric, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_account_grant_month(uuid, uuid, timestamptz, timestamptz, text, numeric, timestamptz) TO service_role;
