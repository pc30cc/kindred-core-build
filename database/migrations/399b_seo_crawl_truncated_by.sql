-- 399b — A crawl that a limit cut short says so.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that writes it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It adds one
-- nullable column without a default (no table rewrite) and writes no data; a
-- second run changes nothing. The code running before it never names it and is
-- unaffected.
--
-- public.seo_crawls.truncated_by is the limit that left a part of the site out
-- of the audit:
--
--   max_pages         the plan's number of pages
--   max_depth         the plan's number of clicks from the home page
--   max_duration      the time a crawl may take
--   max_total_bytes   what a crawl may download
--
-- NULL when the whole site was seen, and on crawls older than this file. The
-- report shows it, and only a crawl without one marks pages as removed
-- (worker/seo-crawler).
--
-- Needs 121. No hosted twin under supabase/migrations, like every file since
-- 272. It opens no transaction of its own.

SET lock_timeout = '5s';

ALTER TABLE public.seo_crawls
  ADD COLUMN IF NOT EXISTS truncated_by text;

RESET lock_timeout;
