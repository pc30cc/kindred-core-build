-- 395 — the Off-topic topic's keywords leave out two everyday business words.
--
-- "Add default topics" (AI agent, Topics) seeds a topic `off-topic` whose
-- action is `decline`: one keyword in a visitor's message is enough for the
-- assistant to answer with its fixed "I don't discuss that" reply. Its list
-- held «سیاست», which is also "policy" (the return policy, the privacy
-- policy), and `seçim`, which is also "selection" (a size, a plan), so a
-- visitor asking about those was declined. The code's list
-- (server/services/ai-agent/topics/defaults.ts) now has the words that can
-- only be politics in their place; this gives the topics already seeded the
-- same: the two words go, the four that replace them are added when missing.
--
-- It writes data: only rows the seed made (system = true, slug 'off-topic')
-- that still hold one of the two words, at most one per workspace; every
-- other keyword of theirs, the owner's own included, stays, in its order.
-- Topics an owner made are not touched. A second run finds nothing to change.
--
-- Needs nothing newer than the table (239). The code running today reads the
-- new list as it reads the old one, so it may be applied before or after the
-- merge.
--
-- Applied by hand on WebYar's database (CLAUDE.md, "Migrations": a dry run
-- inside BEGIN … ROLLBACK first); RESPOK by its migrator, on push. No twin
-- under supabase/migrations (none since 272). It opens no transaction of its
-- own and touches no archive schema or table.

SET lock_timeout = '5s';

UPDATE public.ai_agent_topics AS t
   SET keywords = array_remove(array_remove(t.keywords, 'سیاست'), 'seçim')
                  || ARRAY(
                       SELECT w.word
                         FROM unnest(ARRAY['genel seçim', 'yerel seçim', 'cumhurbaşkan', 'سیاستمدار'])
                              WITH ORDINALITY AS w(word, n)
                        WHERE NOT (w.word = ANY (t.keywords))
                        ORDER BY w.n
                     )
 WHERE t.system
   AND t.slug = 'off-topic'
   AND t.keywords && ARRAY['سیاست', 'seçim'];
