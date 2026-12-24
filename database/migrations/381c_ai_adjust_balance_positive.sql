-- 381c: A manual credit is a positive amount, or an error
-- (docs/AI_BILLING_ARCHITECTURE.md, "Invariants").
--
-- ai_adjust_balance adds credit to a workspace's AI wallet by hand. An amount
-- of 0 or less was stored as an empty lot and a ledger entry of 0, answered as
-- done, while ai_billing_audit_log recorded the amount that was asked for. It
-- raises `invalid_amount` now, so the audit log only ever tells what the
-- ledger holds. A repeated command key still answers its first result.
--
-- Replaces one function from its live text (073); same signature, SECURITY
-- DEFINER, search_path and EXECUTE (service_role only). It writes no data. The
-- backend of today keeps working with it: its one caller, Super Admin's credit
-- route, reports the error. Re-runnable, opens no transaction of its own.
--
-- Rollout: applied by hand on WebYar before the merge of the code that goes
-- with it (CLAUDE.md, Migrations), after a dry run inside BEGIN ... ROLLBACK;
-- by its migrator on RESPOK, on push.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.ai_adjust_balance(p_workspace_id uuid, p_amount numeric, p_reason text, p_command_key text, p_actor uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_lot uuid; v_entry uuid; v_prev uuid;
        v_amount numeric := round(p_amount, 6);  -- the wallet's precision
BEGIN
  IF p_command_key IS NOT NULL THEN
    SELECT result_ref INTO v_prev FROM public.ai_billing_commands WHERE idempotency_key = p_command_key;
    IF v_prev IS NOT NULL THEN RETURN v_prev; END IF;
  END IF;
  IF v_amount IS NULL OR v_amount <= 0 OR v_amount = 'NaN'::numeric THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  PERFORM public.ai_wallet_lock(p_workspace_id);
  INSERT INTO public.workspace_ai_balance_lots(workspace_id, source_type, original_amount, remaining_amount)
  VALUES (p_workspace_id, 'ADJUSTMENT', v_amount, v_amount)
  RETURNING id INTO v_lot;
  INSERT INTO public.workspace_ai_ledger(workspace_id, entry_type, amount, reason)
  VALUES (p_workspace_id, 'ADJUSTMENT', v_amount, COALESCE(p_reason,'manual_adjustment'))
  RETURNING id INTO v_entry;
  INSERT INTO public.workspace_ai_ledger_allocations(ledger_entry_id, lot_id, amount)
  VALUES (v_entry, v_lot, v_amount);
  INSERT INTO public.ai_billing_adjustments(workspace_id, amount, reason, created_by, ledger_entry_id)
  VALUES (p_workspace_id, v_amount, COALESCE(p_reason,'manual_adjustment'), p_actor, v_entry);
  PERFORM public.ai_wallet_project(p_workspace_id);
  IF p_command_key IS NOT NULL THEN
    INSERT INTO public.ai_billing_commands(command_type, idempotency_key, workspace_id, result_ref)
    VALUES ('ADJUSTMENT', p_command_key, p_workspace_id, v_entry) ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;
  INSERT INTO public.ai_billing_audit_log(actor_id, action, workspace_id, target_ref, details)
  VALUES (p_actor, 'adjust_balance', p_workspace_id, v_entry, jsonb_build_object('amount', v_amount, 'reason', p_reason));
  RETURN v_entry;
END;
$function$;

REVOKE ALL ON FUNCTION public.ai_adjust_balance(uuid, numeric, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_adjust_balance(uuid, numeric, text, text, uuid) TO service_role;
