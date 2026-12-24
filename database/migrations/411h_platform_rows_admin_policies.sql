-- 411h — platform-wide feature flags and translations are a platform admin's
-- to write.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. It writes no data and a second run changes nothing. The
-- server does not depend on it: it works as service_role, which row level
-- security does not bind.
--
-- The two "Admins+ can manage …" policies (003) accepted every row without a
-- workspace. Rows of a workspace stay with its owner and admins; rows of the
-- platform (workspace_id NULL) now need the platform's admin role, for
-- reading through this policy, writing and deleting alike. It matters where
-- the role `authenticated` can reach the tables, i.e. on a Supabase project
-- (docs/DATABASE.md).
--
-- Needs 003. No hosted twin under supabase/migrations. It opens no
-- transaction of its own and touches no archive schema or table.

SET lock_timeout = '5s';

DROP POLICY IF EXISTS "Admins+ can manage translations" ON public.translations;
CREATE POLICY "Admins+ can manage translations" ON public.translations FOR ALL TO authenticated
  USING (
    (workspace_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR (workspace_id IS NOT NULL AND public.get_workspace_role(workspace_id, auth.uid()) IN ('owner', 'admin'))
  )
  WITH CHECK (
    (workspace_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR (workspace_id IS NOT NULL AND public.get_workspace_role(workspace_id, auth.uid()) IN ('owner', 'admin'))
  );

DROP POLICY IF EXISTS "Admins+ can manage feature flags" ON public.feature_flags;
CREATE POLICY "Admins+ can manage feature flags" ON public.feature_flags FOR ALL TO authenticated
  USING (
    (workspace_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR (workspace_id IS NOT NULL AND public.get_workspace_role(workspace_id, auth.uid()) IN ('owner', 'admin'))
  )
  WITH CHECK (
    (workspace_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR (workspace_id IS NOT NULL AND public.get_workspace_role(workspace_id, auth.uid()) IN ('owner', 'admin'))
  );
