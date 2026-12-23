// @vitest-environment node
/**
 * Migration 386 — a question is compared with all of a workspace's
 * knowledge. The real retrievers run through the real data layer
 * (postgres-only) on a database built by the whole chain; the embedding call
 * alone is a stand-in.
 *
 *   - words: a chunk, a Q&A pair or an article is found however many the
 *     workspace has and however old it is;
 *   - meaning: the nearest chunk is found among more than any read's cap, and
 *     another workspace's vectors never take its place;
 *   - the page the visitor is on is found by its address;
 *   - articles the plan has locked, disabled pairs, drafts and chunks that
 *     are not active stay out;
 *   - the file runs twice, and only service_role may call its functions.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const FACT = 'Express shipping to Izmir costs 45 lira.';
/** Every page of the site has one of its words; one has two others. */
const QUESTION = 'any news of express to Izmir?';
const DIMENSIONS = 1536;

/** A vector that points along one axis, with a little of another. */
function axis(n: number, also = -1, amount = 0): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  v[n] = 1;
  if (also >= 0) v[also] = amount;
  return v;
}
const embed = vi.hoisted(() => ({ vector: null as number[] | null }));
vi.mock('../../../server/services/ai-agent/embeddings/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/embeddings/index.js')>()),
  resolveEmbeddingProvider: async () => (embed.vector
    ? { name: 'openai', model: 'text-embedding-3-small', dimensions: DIMENSIONS, embedTexts: async () => [embed.vector] }
    : { name: 'noop', model: 'noop', dimensions: 0, embedTexts: async () => [] }),
}));

suite('migration 386 — the whole of a workspace is searched', () => {
  let chain: FullChainDatabase;
  let config: never;
  let hybrid: typeof import('../../../server/services/ai-agent/retrievalHybrid.js').retrieveHybridSources;
  let simple: typeof import('../../../server/services/ai-agent/retrieval.js').retrieveSources;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Array<Record<string, unknown>>;

  const big = randomUUID();
  const other = randomUUID();
  const site = randomUUID();
  const file = randomUUID();
  const ask = (message: string, over: Record<string, unknown> = {}) => hybrid(config, {
    workspaceId: big, originalMessage: message, retrievalQuery: message, expandedQuery: message,
    responseLanguage: 'en', inputLanguage: 'en', limit: 5, ...over,
  });

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `ai_search_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    const owner = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `owner-${owner.slice(0, 6)}@test.local`]);
    for (const ws of [big, other]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `acme-${ws.slice(0, 8)}`, owner]);
    }
    await q(`INSERT INTO public.ai_data_sources (id, workspace_id, source_type, name, base_url, status)
             VALUES ($1, $2, 'website', 'site', 'https://shop.example', 'active'), ($3, $2, 'file', 'file', NULL, 'active')`, [site, big, file]);

    // 700 pages of the site; the one that answers is the oldest and has the
    // highest id. Its text and vector are found by nothing but the search.
    await q(`INSERT INTO public.ai_knowledge_chunks (workspace_id, source_type, source_id, title, content, content_hash, source_url, metadata, embedding, updated_at)
             SELECT $1, 'web_page', $2::text || ':' || g, 'Page ' || g, 'Our shipping news number ' || g, md5(g::text),
                    'https://shop.example/news/' || g, jsonb_build_object('parent_source_id', $2::text), $3::vector, now()
               FROM generate_series(1, 700) g`, [big, site, JSON.stringify(axis(1, 2, 0.5))]);
    await q(`INSERT INTO public.ai_knowledge_chunks (id, workspace_id, source_type, source_id, title, content, content_hash, source_url, metadata, embedding)
             VALUES ('ffffffff-ffff-4fff-8fff-ffffffffffff', $1, 'web_page', $2::text || ':answer', 'Delivery', $3, 'answer',
                     'https://www.shop.example/delivery', jsonb_build_object('parent_source_id', $2::text), $4::vector)`,
      [big, site, FACT, JSON.stringify(axis(7))]);
    // The same axis, nearer still, in another workspace: never this one's.
    await q(`INSERT INTO public.ai_knowledge_chunks (workspace_id, source_type, source_id, title, content, content_hash, embedding)
             SELECT $1, 'business_profile', 'p' || g, 'Other', 'other workspace ' || g, md5('o' || g), $2::vector
               FROM generate_series(1, 300) g`, [other, JSON.stringify(axis(7))]);

    await q(`INSERT INTO public.ai_agent_qna (workspace_id, question, answer, locale, updated_at)
             SELECT $1, 'Question ' || g || ' about shipping', 'Answer ' || g, 'en', now() FROM generate_series(1, 400) g`, [big]);
    await q(`INSERT INTO public.ai_agent_qna (id, workspace_id, question, answer, locale, updated_at)
             VALUES ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', $1, 'Do you repair violins?', 'Yes, on Mondays.', 'en', now() - interval '1 year'),
                    ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeef', $1, 'Do you repair cellos?', 'Yes, on Fridays.', 'en', now() - interval '1 year')`, [big]);
    await q(`UPDATE public.ai_agent_qna SET enabled = false WHERE question = 'Do you repair cellos?'`);
    await q(`INSERT INTO public.knowledge_base_articles (workspace_id, slug, locale, title, content, status, updated_at)
             SELECT $1, 'a' || g, 'en', 'Shipping article ' || g, 'text ' || g, 'published', now() FROM generate_series(1, 300) g`, [big]);
    await q(`INSERT INTO public.knowledge_base_articles (workspace_id, slug, locale, title, content, status, updated_at)
             VALUES ($1, 'warranty', 'en', 'Paperwork', $2, 'published', now() - interval '1 year'),
                    ($1, 'warranty-draft', 'en', 'Accordion draft', 'accordion', 'draft', now())`,
      [big, `<p>${'word '.repeat(2000)}</p><p>The accordion warranty lasts nine years.</p>`]);

    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
    hybrid = (await import('../../../server/services/ai-agent/retrievalHybrid.js')).retrieveHybridSources;
    simple = (await import('../../../server/services/ai-agent/retrieval.js')).retrieveSources;
  }, 240_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('finds the one chunk with the words among 700, whatever its age', async () => {
    embed.vector = null;
    const r = await ask(QUESTION);
    expect(r.sources.some((s) => s.content === FACT)).toBe(true);
  });

  it('finds the chunk nearest in meaning among 700, with no word in common', async () => {
    embed.vector = axis(7, 8, 0.2);
    const r = await ask('livraison express combien?');
    expect(r.vectorUsed).toBe(true);
    expect(r.sources[0].content).toBe(FACT);
    expect(r.sources[0].vector_score).toBeGreaterThan(0.9);
    expect(r.sources.some((s) => (s.content || '').startsWith('other workspace'))).toBe(false);
  });

  it("finds the page the visitor is on by its address, past the site's first 200 chunks", async () => {
    embed.vector = null;
    const r = await ask('what is this about?', { pageContext: { currentPageUrl: 'https://shop.example/delivery/?ref=mail' } });
    expect(r.pageContextDebug?.same_path_match).toBe(true);
    expect(r.sources[0].content).toBe(FACT);
    const exact = await ask('what is this about?', { pageContext: { currentPageUrl: 'https://shop.example/delivery' } });
    expect(exact.pageContextDebug?.exact_page_match).toBe(true);
  });

  it('finds the oldest Q&A pair and article, in both retrievers, by a word deep in the text', async () => {
    embed.vector = null;
    expect((await ask('repair violins')).sources[0].content).toBe('Yes, on Mondays.');
    expect((await simple(config, big, 'repair violins', 'en', 5))[0].content).toBe('Yes, on Mondays.');
    for (const sources of [(await ask('accordion warranty')).sources, await simple(config, big, 'accordion warranty', 'en', 5)]) {
      expect(sources[0].title).toBe('Paperwork');
      expect(sources[0].content).toContain('nine years');
    }
  });

  it('leaves out what the AI may not use', async () => {
    embed.vector = null;
    expect((await ask('repair cellos')).sources.some((s) => s.title.includes('cellos'))).toBe(false);
    expect((await ask('accordion')).sources.some((s) => s.title.includes('draft'))).toBe(false);
    await q(`UPDATE public.ai_knowledge_chunks SET status = 'stale' WHERE content = $1`, [FACT]);
    embed.vector = axis(7);
    expect((await ask(QUESTION)).sources.some((s) => s.content === FACT)).toBe(false);
    await q(`UPDATE public.ai_knowledge_chunks SET status = 'active' WHERE content = $1`, [FACT]);
  });

  it('leaves out the articles the plan has locked before it takes the best', async () => {
    const { matchingArticles } = await import('../../../server/services/ai-agent/knowledgeSearch.js');
    const { noKbLock } = await import('../../../server/services/knowledge-base/locks.js');
    const { getServiceClient } = await import('../../../server/supabase.js');
    await q(`UPDATE public.knowledge_base_articles SET created_at = '2026-01-01' WHERE workspace_id = $1 AND slug = 'warranty'`, [big]);
    await q(`UPDATE public.knowledge_base_articles SET content = 'accordion warranty accordion', created_at = '2026-06-01'
              WHERE workspace_id = $1 AND slug ~ '^a[0-9]+$'`, [big]);
    const lock = { ...noKbLock(), active: true, cut: { ts: '2026-02-01T00:00:00+00:00', id: 'ffffffff-ffff-ffff-ffff-ffffffffffff' } } as never;
    const rows = await matchingArticles(getServiceClient(config), big, { message: 'accordion warranty' }, lock);
    expect(rows.map((r) => r.slug)).toEqual(['warranty']);
  });

  it('answers with the first rows while the functions are missing', async () => {
    embed.vector = null;
    await q('ALTER FUNCTION public.ai_qna_matching(uuid, text[], integer) RENAME TO ai_qna_matching_away');
    try {
      const { matchingQna } = await import('../../../server/services/ai-agent/knowledgeSearch.js');
      const { getServiceClient } = await import('../../../server/supabase.js');
      const rows = await matchingQna(getServiceClient(config), big, { message: 'shipping' });
      expect(rows).toHaveLength(200);
    } finally {
      await q('ALTER FUNCTION public.ai_qna_matching_away(uuid, text[], integer) RENAME TO ai_qna_matching');
    }
  });

  it('runs twice, and only service_role may call the functions', async () => {
    const dir = resolve(process.cwd(), 'database/migrations');
    const name = readdirSync(dir).find((f) => f.startsWith('386_'))!;
    const before = await q(`SELECT count(*)::int AS n FROM public.ai_knowledge_chunks`);
    await chain.db.query(readFileSync(resolve(dir, name), 'utf8'));
    expect(await q(`SELECT count(*)::int AS n FROM public.ai_knowledge_chunks`)).toEqual(before);
    const grants = await q(`
      SELECT p.proname, p.prosecdef, has_function_privilege('service_role', p.oid, 'EXECUTE') AS service,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS member
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname IN ('ai_knowledge_chunks_matching','ai_qna_matching','ai_kb_articles_matching','ai_knowledge_chunks_nearest')
       ORDER BY 1`);
    expect(grants).toHaveLength(4);
    for (const g of grants) expect(g).toMatchObject({ prosecdef: false, service: true, anon: false, member: false });
  });
});
