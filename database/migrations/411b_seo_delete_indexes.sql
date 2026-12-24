-- 411b — deleting a crawled website costs what that website holds.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. It writes no data and a second run changes nothing. The
-- code does not depend on it.
--
-- Deleting a workspace_domains row (or a workspace) cascades to its seo_urls,
-- seo_crawls and seo_crawl_observations, and for each of those rows
-- PostgreSQL looks up what points at it. These five foreign keys had no index
-- that starts with their column, so each lookup read the whole table, every
-- workspace's rows included, and a site of a few thousand pages ran into the
-- statement timeout.
--
-- On a database with crawl data build them first, outside a transaction, so
-- that the crawler keeps writing meanwhile (the statements below then find
-- them and do nothing):
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS seo_link_edges_source_url_idx
--     ON public.seo_link_edges (source_url_id);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS seo_link_edges_first_crawl_idx
--     ON public.seo_link_edges (first_seen_crawl_id);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS seo_membership_observation_idx
--     ON public.seo_crawl_url_membership (observation_id);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS seo_membership_effective_observation_idx
--     ON public.seo_crawl_url_membership (effective_observation_id);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS seo_urls_last_successful_crawl_idx
--     ON public.seo_urls (last_successful_crawl_id);
--
-- Needs the SEO tables (121 and later). No hosted twin under
-- supabase/migrations. It opens no transaction of its own and touches no
-- archive schema or table.

SET lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS seo_link_edges_source_url_idx
  ON public.seo_link_edges (source_url_id);
CREATE INDEX IF NOT EXISTS seo_link_edges_first_crawl_idx
  ON public.seo_link_edges (first_seen_crawl_id);
CREATE INDEX IF NOT EXISTS seo_membership_observation_idx
  ON public.seo_crawl_url_membership (observation_id);
CREATE INDEX IF NOT EXISTS seo_membership_effective_observation_idx
  ON public.seo_crawl_url_membership (effective_observation_id);
CREATE INDEX IF NOT EXISTS seo_urls_last_successful_crawl_idx
  ON public.seo_urls (last_successful_crawl_id);
