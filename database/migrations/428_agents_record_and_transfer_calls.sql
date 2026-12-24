-- 428 — agents may record and transfer calls unless a setting says no.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that follows it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push.
--
-- Why: the call routes now keep each role's call permissions (start a voice
-- or a video call, record, transfer; shared/callPermissions.ts). Until now no
-- route read those four, so an agent records and transfers calls although the
-- platform's rows, seeded in 239, say they may not. Kept as they are, those
-- two rows would take both away from every workspace that never opened the
-- setting. They now say what an agent can do today; the Super Admin and each
-- workspace may still turn either off.
--
-- What it does: the platform's rows (workspace_id IS NULL) of `agent` for
-- can_record_calls and can_transfer_calls that say no become yes. Only rows
-- written before this file: a "no" chosen later, when the routes keep it,
-- stays, also on a second run. A workspace's own rows are not touched. The
-- other roles need no row (their defaults are in the code).
--
-- Writes data: at most two small rows. Needs nothing newer than 239. The code
-- running before it does not read these keys, so nothing changes until the
-- code that keeps them is live. No lock beyond the two rows.

SET lock_timeout = '5s';

UPDATE public.role_permissions
   SET granted = true
 WHERE workspace_id IS NULL
   AND role_slug = 'agent'
   AND permission_key IN ('can_record_calls', 'can_transfer_calls')
   AND NOT granted
   AND created_at < TIMESTAMPTZ '2026-12-24 00:00:00+00';
