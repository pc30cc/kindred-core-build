-- 319b — the consent given with an invitation outlives the invitation.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data and a second run changes nothing. The code running today works with it:
-- it already asks for the delete below and was refused.
--
-- Removing a member also deletes the accepted invitation that seated them
-- (DELETE /api/workspace-members/:id). Every acceptance leaves a row in
-- workspace_invitation_consents (which terms and privacy text, when, how),
-- whose foreign key refused that delete: the spent invitation stayed in the
-- list for good and could not be deleted by hand either.
--
-- 1. workspace_invitation_consents.invitation_id becomes nullable, ON DELETE
--    SET NULL. The consent stays as the record of what the person accepted;
--    it goes only with the person's account.
-- 2. wi_delete_invitation() deletes an accepted invitation once the member it
--    seated has left the workspace: the reason it refuses one is the
--    membership that points at it. This lets a manager clear, one by one, the
--    invitations left behind so far. It no longer deletes consent rows
--    itself (only accepted invitations have one). The rest is the text of 297,
--    unchanged: signature, SECURITY DEFINER, search_path, and EXECUTE for
--    service_role only.
--
-- Needs 077 and 297. No hosted twin under supabase/migrations. It opens no
-- transaction of its own and touches no archive schema or table. The new
-- foreign key locks the two tables for a moment, hence the lock_timeout.

SET lock_timeout = '5s';

ALTER TABLE public.workspace_invitation_consents ALTER COLUMN invitation_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.workspace_invitation_consents'::regclass
      AND conname = 'workspace_invitation_consents_invitation_id_fkey'
      AND confdeltype = 'n'
  ) THEN
    ALTER TABLE public.workspace_invitation_consents
      DROP CONSTRAINT IF EXISTS workspace_invitation_consents_invitation_id_fkey,
      ADD CONSTRAINT workspace_invitation_consents_invitation_id_fkey
        FOREIGN KEY (invitation_id) REFERENCES public.workspace_invitations(id) ON DELETE SET NULL;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.wi_delete_invitation(_invitation_id uuid, _actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _workspace_id uuid;
  _actor_role text;
  _inv public.workspace_invitations%ROWTYPE;
BEGIN
  SELECT workspace_id INTO _workspace_id FROM public.workspace_invitations WHERE id = _invitation_id;
  IF _workspace_id IS NULL THEN RAISE EXCEPTION 'INVITATION_NOT_FOUND'; END IF;

  -- Canonical lock order: workspace, then invitation.
  PERFORM 1 FROM public.workspaces WHERE id = _workspace_id FOR UPDATE;
  SELECT * INTO _inv FROM public.workspace_invitations WHERE id = _invitation_id FOR UPDATE;
  IF _inv.id IS NULL THEN RAISE EXCEPTION 'INVITATION_NOT_FOUND'; END IF;

  _actor_role := public.wi_active_actor_role(_workspace_id, _actor_id)::text;
  IF _actor_role IS NULL OR _actor_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  -- The membership an accepted invitation produced references it; deleting
  -- it would rewrite the workspace's staff history. Once that member has
  -- left, their history row and consent record remain without it.
  IF _inv.status = 'accepted' AND (
       _inv.accepted_by IS NULL
       OR EXISTS (SELECT 1 FROM public.workspace_members m
                  WHERE m.workspace_id = _workspace_id AND m.user_id = _inv.accepted_by)
       OR EXISTS (SELECT 1 FROM public.workspace_member_details d
                  WHERE d.invitation_id = _invitation_id)
     ) THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_ACCEPTED';
  END IF;

  DELETE FROM public.workspace_invitation_idempotency WHERE invitation_id = _invitation_id;
  -- Tokens, OTPs, proofs, contexts, jobs, deliveries and department links
  -- follow through their ON DELETE CASCADE foreign keys; a consent record
  -- stays (ON DELETE SET NULL).
  DELETE FROM public.workspace_invitations WHERE id = _invitation_id;

  PERFORM public.wi_audit(_workspace_id, _actor_id, 'invitation.deleted', _invitation_id,
          jsonb_build_object('status', _inv.status));

  RETURN jsonb_build_object('deleted', true, 'workspace_id', _workspace_id, 'status', _inv.status);
END;
$function$;

REVOKE ALL ON FUNCTION public.wi_delete_invitation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wi_delete_invitation(uuid, uuid) TO service_role;
