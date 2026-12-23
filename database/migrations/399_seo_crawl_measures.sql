-- 399 — What one crawl measured about a page is kept on that crawl's own row.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that writes and reads it, per CLAUDE.md "Migrations": a dry run
-- inside BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It adds
-- four nullable columns without a default (no table rewrite) and writes no
-- data; a second run changes nothing. The code running before it never names
-- them and is unaffected.
--
-- public.seo_crawl_url_membership has one row for every URL of every crawl;
-- public.seo_crawl_observations has one only when the page's content changed
-- (170), and the crawls after it point back at that row. Four things belong to
-- the crawl and not to the content, so an unchanged page showed those of an
-- older crawl, or none:
--
--   discovered_via                  start | link | sitemap
--   depth                           clicks from the start page; NULL when no
--                                   link leads to the page (it was found
--                                   through the sitemap only)
--   response_time_ms                NULL when nothing was fetched
--   incoming_internal_links_count   links other pages of this crawl have to
--                                   it, zero included
--
-- The depth and the link count are settled once the crawl's link graph is
-- finished (finalizeCanonicalLinkGraph).
--
-- Read back by getCrawlPages (server/services/seo/canonicalRepository.ts):
-- the orphan-pages and slow-response rules, the pages list and the choice of
-- pages PageSpeed measures. Rows written before this file keep NULL in
-- all four and are shown as before, from the stored content.
--
-- Needs 170. No hosted twin under supabase/migrations, like every file since
-- 272. It opens no transaction of its own.

SET lock_timeout = '5s';

ALTER TABLE public.seo_crawl_url_membership
  ADD COLUMN IF NOT EXISTS discovered_via text,
  ADD COLUMN IF NOT EXISTS depth integer,
  ADD COLUMN IF NOT EXISTS response_time_ms integer,
  ADD COLUMN IF NOT EXISTS incoming_internal_links_count integer;

RESET lock_timeout;
