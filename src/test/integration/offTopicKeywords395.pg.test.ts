// @vitest-environment node
/**
 * 395 — the Off-topic topics already seeded lose the two keywords that are
 * also business words, and nothing else, against real PostgreSQL built by the
 * whole migration chain.
 *
 * Its own database (CREATE DATABASE on the TEST_DATABASE_URL server); skipped
 * without TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';
import { DEFAULT_TOPICS } from '../../../server/services/ai-agent/topics/defaults';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const FILE = resolve(process.cwd(), 'database/migrations/395_off_topic_keywords_leave_business_words.sql');

/** The list as it was seeded before 395. */
const SEEDED = [
  'war', 'politics', 'political', 'election', 'president', 'religion', 'religious',
  'savaş', 'siyaset', 'siyasi', 'seçim', 'başkan', 'din', 'dini', 'mezhep',
  'جنگ', 'سیاست', 'سیاسی', 'انتخابات', 'رئیس‌جمهور', 'مذهب', 'دینی', 'مذهبی', 'جنگی',
];

let chain: FullChainDatabase;

async function topic(slug: string, keywords: string[], system = true): Promise<string> {
  const ws = randomUUID();
  const owner = randomUUID();
  await chain.db.query('INSERT INTO public.profiles (id, email) VALUES ($1, $2)', [owner, `o-${owner.slice(0, 8)}@test.local`]);
  await chain.db.query(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
  const { rows } = await chain.db.query(
    `INSERT INTO public.ai_agent_topics (workspace_id, name, slug, keywords, action, system) VALUES ($1, 'T', $2, $3, 'decline', $4) RETURNING id`,
    [ws, slug, keywords, system]);
  return rows[0].id;
}
const keywordsOf = async (id: string): Promise<string[]> =>
  (await chain.db.query('SELECT keywords FROM public.ai_agent_topics WHERE id = $1', [id])).rows[0].keywords;

suite('395 — Off-topic keywords (real PostgreSQL, whole chain)', () => {
  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `offtopic395_${Date.now()}`);
  }, 600_000);
  afterAll(async () => { await chain?.drop(); });

  it('a seeded topic gets the words the code seeds now; an edited one keeps the rest; others stay', async () => {
    const seeded = await topic('off-topic', SEEDED);
    const edited = await topic('off-topic', ['seçim', 'futbol', 'سیاستمدار']);
    const own = await topic('off-topic', ['سیاست'], false);
    const other = await topic('sales', ['seçim']);

    const sql = readFileSync(FILE, 'utf8');
    for (let run = 0; run < 2; run += 1) {
      await applyMigrationSql(chain.db, sql);
      const now = await keywordsOf(seeded);
      expect([...now].sort()).toEqual([...DEFAULT_TOPICS.find((t) => t.slug === 'off-topic')!.keywords].sort());
      expect(await keywordsOf(edited)).toEqual(['futbol', 'سیاستمدار', 'genel seçim', 'yerel seçim', 'cumhurbaşkan']);
      expect(await keywordsOf(own)).toEqual(['سیاست']);
      expect(await keywordsOf(other)).toEqual(['seçim']);
    }
  });
});
