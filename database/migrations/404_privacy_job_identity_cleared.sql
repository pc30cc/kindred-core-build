-- 404_privacy_job_identity_cleared.sql
--
-- What a privacy job knew about a person does not outlive their erasure.
--
-- WHY
--   A privacy job keeps the identity it works with (contact ids, visitor ids,
--   e-mail addresses) in privacy_jobs.resolved_identity, and its request wrote
--   the same lists to the audit log. The server now clears them when an
--   erasure is done and writes counts to the audit log; this brings the rows
--   written before it in line. subject_email_hash stays: it is what finds a
--   request again.
--
-- WHAT
--   · privacy_jobs: resolved_identity is emptied on every finished job about
--     a person whose erasure completed.
--   · audit_logs: in the privacy.*.requested rows, the lists of the
--     resolved identity become their lengths.
--
-- NEEDS
--   Nothing. The code running before it keeps working: it reads
--   resolved_identity only while a job runs. Rows that code writes between
--   this file and the deploy are cleared by running the file once more.
--   An erasure done by the server before it did not cover calls, callbacks,
--   AI texts, recordings and files from a channel, and the identity on its
--   job is the only way left to find them. Before this file, count them:
--     SELECT count(*) FROM public.privacy_jobs
--      WHERE action = 'delete' AND status = 'completed' AND subject_type <> 'user'
--        AND jsonb_array_length(COALESCE(resolved_identity->'contact_ids', '[]')) > 0;
--   and when there are any, finish those erasures first.
--
-- Writes data: a handful of rows (one or two per privacy request). Safe to
-- run twice: the second run matches nothing.

SET lock_timeout = '5s';

UPDATE public.privacy_jobs j
   SET resolved_identity = '{"contact_ids": [], "visitor_ids": [], "emails": []}'::jsonb
 WHERE j.status IN ('completed', 'failed', 'cancelled')
   AND j.resolved_identity <> '{"contact_ids": [], "visitor_ids": [], "emails": []}'::jsonb
   AND EXISTS (
     SELECT 1
       FROM public.privacy_jobs d
      WHERE d.action = 'delete'
        AND d.status = 'completed'
        AND d.subject_type = j.subject_type
        AND d.subject_id = j.subject_id
        AND d.workspace_id IS NOT DISTINCT FROM j.workspace_id
   );

UPDATE public.audit_logs a
   SET new_value = jsonb_set(a.new_value, '{resolved}', jsonb_build_object(
         'contacts', CASE WHEN jsonb_typeof(a.new_value #> '{resolved,contact_ids}') = 'array' THEN jsonb_array_length(a.new_value #> '{resolved,contact_ids}') ELSE 0 END,
         'visitors', CASE WHEN jsonb_typeof(a.new_value #> '{resolved,visitor_ids}') = 'array' THEN jsonb_array_length(a.new_value #> '{resolved,visitor_ids}') ELSE 0 END,
         'emails',   CASE WHEN jsonb_typeof(a.new_value #> '{resolved,emails}') = 'array' THEN jsonb_array_length(a.new_value #> '{resolved,emails}') ELSE 0 END))
 WHERE a.entity_type = 'privacy_job'
   AND a.action IN ('privacy.export.requested', 'privacy.delete.requested')
   AND jsonb_typeof(a.new_value #> '{resolved,emails}') = 'array';
