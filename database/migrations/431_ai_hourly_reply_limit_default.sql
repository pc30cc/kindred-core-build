-- 431 — the AI agent's hourly reply limit starts at 200.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that follows it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push.
--
-- Why: "Replies per hour (whole workspace)" was counted inside one
-- conversation until now, where 20 is never reached, so the limit held nobody
-- back. The code now counts the whole workspace. Every workspace carries 20,
-- the column's default, whether or not somebody chose it: with that number a
-- busy site's visitors would go to the team after five to seven chats an hour.
-- 200 still stops a run of hundreds of paid answers.
--
-- What it does: the column's default becomes 200, and rows that hold 20 become
-- 200. Another number was chosen by somebody and stays. Both only while the
-- default is still 20, so a 20 chosen after this file stays on a second run.
--
-- Writes data: one small column of ai_agent_settings (one row per workspace).
-- The code running before it is not affected.

SET lock_timeout = '5s';

DO $$
DECLARE n bigint;
BEGIN
  IF (SELECT pg_get_expr(d.adbin, d.adrelid)
        FROM pg_attrdef d
        JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
       WHERE d.adrelid = 'public.ai_agent_settings'::regclass
         AND a.attname = 'max_replies_per_hour') = '20' THEN
    UPDATE public.ai_agent_settings SET max_replies_per_hour = 200 WHERE max_replies_per_hour = 20;
    GET DIAGNOSTICS n = ROW_COUNT;
    ALTER TABLE public.ai_agent_settings ALTER COLUMN max_replies_per_hour SET DEFAULT 200;
    RAISE NOTICE '431: % workspaces moved from 20 to 200 replies an hour', n;
  END IF;
END $$;
