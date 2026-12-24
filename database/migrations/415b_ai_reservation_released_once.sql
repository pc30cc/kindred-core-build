-- 415b — Settling an AI run gives its reservation back once, and credit that
-- expires with it is in the ledger.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. It writes no data: it only replaces three functions, and a
-- second run replaces them with themselves. The code running before it calls
-- the same functions with the same arguments and reads the same answers.
--
--   · ai_settle_run() (073) takes the charge off the lot and off its hold, then
--     ai_release_reservation() gave back the reservation's full amount, the
--     charged part included. Runs that hold credit of the same lot keep theirs:
--     a charge now leaves the reservation too, and only its unused rest is
--     released. A lot's reserved_amount is the sum of what its open
--     reservations hold.
--   · ai_release_reservation() (073) closes a lot that waited on its last
--     reservation to expire. What was left in it gets the EXPIRATION entry (and
--     its allocation) ai_expire_lots() writes for the same thing, so the ledger
--     of a workspace adds up to its balance.
--   · ai_expire_lots() (073) takes a workspace's wallet before its lots, as
--     every other command does. It locked the lots first, so an expiry and a
--     settlement of one workspace could each wait for the other, and PostgreSQL
--     ended one of them.
--
-- The rest is 073's text, verbatim: signatures, answers, SECURITY DEFINER, SET
-- search_path and EXECUTE (service_role only). A hold that was counted short
-- before is right again once the reservations open on that lot are closed (they
-- last 30 minutes), so no lot is rewritten here.
--
-- Needs 073 (the tables and the functions it replaces). No hosted twin under
-- supabase/migrations. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.ai_release_reservation(p_reservation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_ws uuid; a record; lot record; v_entry uuid;
BEGIN
  SELECT workspace_id INTO v_ws FROM public.workspace_ai_reservations WHERE id = p_reservation_id;
  IF v_ws IS NULL THEN RETURN; END IF;
  PERFORM public.ai_wallet_lock(v_ws);
  FOR a IN SELECT * FROM public.workspace_ai_reservation_allocations WHERE reservation_id = p_reservation_id LOOP
    UPDATE public.workspace_ai_balance_lots
       SET reserved_amount = GREATEST(reserved_amount - a.amount, 0), updated_at = now()
     WHERE id = a.lot_id;
  END LOOP;
  DELETE FROM public.workspace_ai_reservation_allocations WHERE reservation_id = p_reservation_id;
  UPDATE public.workspace_ai_reservations SET state = 'RELEASED', amount = 0, updated_at = now() WHERE id = p_reservation_id AND state = 'ACTIVE';
  PERFORM public.ai_wallet_project(v_ws);
  -- Finish any lot that was waiting on this reservation to expire.
  -- What the reservation did not use expires now, with its ledger entry.
  FOR lot IN
    SELECT * FROM public.workspace_ai_balance_lots
     WHERE workspace_id = v_ws AND state = 'EXPIRING' AND reserved_amount = 0
     FOR UPDATE
  LOOP
    IF lot.remaining_amount > 0 THEN
      INSERT INTO public.workspace_ai_ledger(workspace_id, entry_type, amount, billing_cycle_id, reason)
      VALUES (v_ws, 'EXPIRATION', -lot.remaining_amount, lot.billing_cycle_id, 'lot_expired') RETURNING id INTO v_entry;
      INSERT INTO public.workspace_ai_ledger_allocations(ledger_entry_id, lot_id, amount)
      VALUES (v_entry, lot.id, lot.remaining_amount);
    END IF;
    UPDATE public.workspace_ai_balance_lots
       SET state = 'EXPIRED', remaining_amount = 0, updated_at = now()
     WHERE id = lot.id;
  END LOOP;
  PERFORM public.ai_wallet_project(v_ws);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ai_settle_run(p_run_id uuid, p_command_key text, p_provider_cost_usd numeric, p_internal_cost_irr numeric, p_customer_charge_irr numeric, p_billing_cycle_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r public.ai_runs; v_res uuid; v_charge numeric; v_absorbed numeric := 0;
  v_reserved numeric := 0; v_delta numeric; v_added numeric;
  v_entry uuid; v_settlement uuid; v_remaining numeric; v_take numeric; a record;
  v_cycle text; v_avail_before numeric; v_avail_after numeric; v_total numeric; v_pct integer; th integer;
BEGIN
  IF p_command_key IS NOT NULL THEN
    SELECT result_ref INTO v_settlement FROM public.ai_billing_commands WHERE idempotency_key = p_command_key;
    IF v_settlement IS NOT NULL THEN
      RETURN jsonb_build_object('settlement_id', v_settlement, 'replayed', true);
    END IF;
  END IF;

  SELECT * INTO r FROM public.ai_runs WHERE id = p_run_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'unknown_run'; END IF;

  SELECT id INTO v_settlement FROM public.ai_run_settlements WHERE run_id = p_run_id;
  IF v_settlement IS NOT NULL THEN
    RETURN jsonb_build_object('settlement_id', v_settlement, 'replayed', true);
  END IF;

  PERFORM public.ai_wallet_lock(r.workspace_id);
  v_cycle := COALESCE(p_billing_cycle_id, to_char(now(), 'YYYY-MM'));
  v_charge := GREATEST(COALESCE(p_customer_charge_irr, 0), 0);
  v_res := r.reservation_id;
  v_avail_before := public.ai_available_balance(r.workspace_id);

  IF r.mode = 'METER_ONLY' THEN
    v_charge := 0;
  END IF;

  IF v_charge > 0 AND v_res IS NOT NULL THEN
    SELECT COALESCE(amount, 0) INTO v_reserved FROM public.workspace_ai_reservations WHERE id = v_res;
    IF v_charge > v_reserved THEN
      v_delta := v_charge - v_reserved;
      v_added := public.ai_topup_reservation(p_run_id, v_delta);
      IF v_added < v_delta THEN
        -- CAP_AND_ABSORB: never create a negative balance.
        v_absorbed := v_delta - v_added;
        v_charge := v_charge - v_absorbed;
      END IF;
    END IF;
  ELSIF v_charge > 0 AND v_res IS NULL THEN
    v_absorbed := v_charge;
    v_charge := 0;
  END IF;

  INSERT INTO public.ai_run_settlements(
    run_id, workspace_id, billing_cycle_id, provider_cost_usd, internal_cost_irr,
    customer_charge_irr, platform_absorbed_amount)
  VALUES (p_run_id, r.workspace_id, v_cycle, COALESCE(p_provider_cost_usd,0), COALESCE(p_internal_cost_irr,0),
          v_charge, v_absorbed)
  RETURNING id INTO v_settlement;

  IF v_charge > 0 THEN
    INSERT INTO public.workspace_ai_ledger(workspace_id, run_id, entry_type, amount, billing_cycle_id, reason)
    VALUES (r.workspace_id, p_run_id, 'CHARGE', -v_charge, v_cycle, 'ai_run_settlement')
    RETURNING id INTO v_entry;

    v_remaining := v_charge;
    FOR a IN
      SELECT ra.id, ra.lot_id, ra.amount, l.expires_at
        FROM public.workspace_ai_reservation_allocations ra
        JOIN public.workspace_ai_balance_lots l ON l.id = ra.lot_id
       WHERE ra.reservation_id = v_res
       ORDER BY (l.expires_at IS NULL), l.expires_at ASC
    LOOP
      EXIT WHEN v_remaining <= 0;
      v_take := LEAST(v_remaining, a.amount);
      UPDATE public.workspace_ai_balance_lots
         SET remaining_amount = remaining_amount - v_take,
             reserved_amount = GREATEST(reserved_amount - v_take, 0),
             state = CASE WHEN remaining_amount - v_take <= 0 THEN 'DEPLETED' ELSE state END,
             updated_at = now()
       WHERE id = a.lot_id;
      -- What is charged is no longer held: the release below gives back the rest.
      UPDATE public.workspace_ai_reservation_allocations SET amount = amount - v_take WHERE id = a.id;
      INSERT INTO public.workspace_ai_ledger_allocations(ledger_entry_id, lot_id, amount)
      VALUES (v_entry, a.lot_id, v_take);
      v_remaining := v_remaining - v_take;
    END LOOP;

    UPDATE public.ai_run_settlements SET ledger_entry_id = v_entry WHERE id = v_settlement;
    UPDATE public.workspace_ai_wallets SET lifetime_charged = lifetime_charged + v_charge, updated_at = now()
     WHERE workspace_id = r.workspace_id;
  END IF;

  IF v_res IS NOT NULL THEN
    PERFORM public.ai_release_reservation(v_res);
    UPDATE public.workspace_ai_reservations SET state = 'SETTLED', updated_at = now() WHERE id = v_res;
  END IF;

  UPDATE public.ai_runs SET
    status = 'SETTLED',
    provider_cost_usd = COALESCE(p_provider_cost_usd, 0),
    internal_cost_irr = COALESCE(p_internal_cost_irr, 0),
    customer_charge_irr = v_charge,
    platform_absorbed_amount = platform_absorbed_amount + v_absorbed,
    finished_at = now(), updated_at = now()
  WHERE id = p_run_id;

  PERFORM public.ai_wallet_project(r.workspace_id);

  -- Deduplicated threshold alerts, inside the same transaction.
  v_avail_after := public.ai_available_balance(r.workspace_id);
  SELECT COALESCE(SUM(original_amount), 0) INTO v_total
    FROM public.workspace_ai_balance_lots
   WHERE workspace_id = r.workspace_id AND billing_cycle_id = v_cycle;
  IF v_total > 0 THEN
    v_pct := FLOOR((v_avail_after / v_total) * 100);
    FOREACH th IN ARRAY ARRAY[20, 10, 0] LOOP
      IF v_pct <= th THEN
        INSERT INTO public.workspace_ai_balance_alerts(workspace_id, billing_cycle_id, threshold)
        VALUES (r.workspace_id, v_cycle, th) ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  IF p_command_key IS NOT NULL THEN
    INSERT INTO public.ai_billing_commands(command_type, idempotency_key, workspace_id, run_id, result_ref)
    VALUES ('SETTLE_RUN', p_command_key, r.workspace_id, p_run_id, v_settlement)
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'settlement_id', v_settlement, 'charged', v_charge, 'absorbed', v_absorbed,
    'available_before', v_avail_before, 'available_after', v_avail_after, 'replayed', false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ai_expire_lots()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE w record; lot record; v_free numeric; n integer := 0; v_entry uuid;
BEGIN
  FOR w IN
    SELECT DISTINCT workspace_id FROM public.workspace_ai_balance_lots
     WHERE state IN ('ACTIVE','EXPIRING') AND expires_at IS NOT NULL AND expires_at <= now()
       AND remaining_amount > 0
     ORDER BY workspace_id
  LOOP
    PERFORM public.ai_wallet_lock(w.workspace_id);
    FOR lot IN
      SELECT * FROM public.workspace_ai_balance_lots
       WHERE workspace_id = w.workspace_id
         AND state IN ('ACTIVE','EXPIRING') AND expires_at IS NOT NULL AND expires_at <= now()
         AND remaining_amount > 0
       FOR UPDATE
    LOOP
      v_free := lot.remaining_amount - lot.reserved_amount;
      IF v_free > 0 THEN
        INSERT INTO public.workspace_ai_ledger(workspace_id, entry_type, amount, billing_cycle_id, reason)
        VALUES (lot.workspace_id, 'EXPIRATION', -v_free, lot.billing_cycle_id, 'lot_expired') RETURNING id INTO v_entry;
        INSERT INTO public.workspace_ai_ledger_allocations(ledger_entry_id, lot_id, amount)
        VALUES (v_entry, lot.id, v_free);
      END IF;
      UPDATE public.workspace_ai_balance_lots
         SET remaining_amount = lot.reserved_amount,
             state = CASE WHEN lot.reserved_amount > 0 THEN 'EXPIRING' ELSE 'EXPIRED' END,
             updated_at = now()
       WHERE id = lot.id;
      n := n + 1;
    END LOOP;
    PERFORM public.ai_wallet_project(w.workspace_id);
  END LOOP;
  RETURN n;
END;
$function$;

REVOKE ALL ON FUNCTION public.ai_release_reservation(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_release_reservation(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.ai_settle_run(uuid, text, numeric, numeric, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_settle_run(uuid, text, numeric, numeric, numeric, text) TO service_role;
REVOKE ALL ON FUNCTION public.ai_expire_lots() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_expire_lots() TO service_role;
