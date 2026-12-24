// @vitest-environment node
/**
 * The knowledge index and its vectors, on a real database built by the whole
 * chain (the upserts' column rules are the database's), with DATABASE_MAX_ROWS
 * at 3. Only the embedding call is a stand-in: it can be up or down, and each
 * text has a vector of its own.
 *
 *   · a chunk saved without a vector gets it on the next pass, once;
 *   · a vector is always the one of the text beside it: a text that changed
 *     while no vector could be made has none until one can;
 *   · a pass writes only what changed, and never takes a vector away from a
 *     chunk whose text stayed the same;
 *   · a changed title, address or language reaches every chunk;
 *   · a save whose embedding failed leaves an event for the worker's next pass;
 *   · a rebuild reads every Q&A, and retires a business profile that was
 *     cleared.
 *
 * Driven by TEST_DATABASE_URL; skipped without it. Needs pgvector, as CI's
 * integration job has.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

const embed = vi.hoisted(() => ({
  /** What the provider refuses: everything, or the texts that match. */
  refuses: null as null | RegExp,
  calls: 0,
  texts: [] as string[],
  /** A direction of its own for each text. */
  seen: new Map<string, number>(),
  axis(text: string): number {
    if (!this.seen.has(text)) this.seen.set(text, this.seen.size);
    return this.seen.get(text)!;
  },
}));
vi.mock('../../../server/services/ai-agent/embeddings/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai-agent/embeddings/index.js')>()),
  resolveEmbeddingProvider: async () => ({
    name: 'fake',
    model: 'fake-1536',
    dimensions: 1536,
    embedTexts: async (texts: string[]) => {
      embed.calls += 1;
      if (texts.some((t) => embed.refuses?.test(t))) throw new Error('provider_unavailable');
      embed.texts.push(...texts);
      return texts.map((t) => Array.from({ length: 1536 }, (_, i) => (i === embed.axis(t) ? 1 : 0)));
    },
  }),
}));

// The first call loads the billing and embedding modules, which takes a while on a busy machine.
suite('the knowledge index keeps the vector of the text it holds', { timeout: 120_000 }, () => {
  let chain: FullChainDatabase;
  let config: never;
  let hasVector = false;
  const owner = randomUUID();
  const ws = randomUUID();
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  /** The chunks of a source, with the text whose vector each one holds. */
  const stored = async (sourceId: string): Promise<Row[]> => (await q(
    `SELECT chunk_index, status, title, locale, source_url, content, embedding_model, embedding::text AS embedding
       FROM public.ai_knowledge_chunks WHERE workspace_id = $1 AND source_id = $2 ORDER BY chunk_index`, [ws, sourceId],
  )).map((r) => {
    const axis = r.embedding ? (JSON.parse(String(r.embedding)) as number[]).indexOf(1) : -1;
    const of = [...embed.seen].find(([, a]) => a === axis)?.[0] ?? null;
    return { ...r, embedding: undefined, vectorOf: of };
  });
  const indexer = () => import('../../../server/services/ai-agent/knowledgeIndex/indexer.js');
  const sync = () => import('../../../server/services/ai-agent/knowledgeIndex/sync.js');
  const index = async (sourceId: string, texts: string[], over: Record<string, unknown> = {}, opts?: { remainingEmbedBudget: number }) => {
    const { indexSource, getEmbedderForWorkspace } = await indexer();
    return indexSource(config, {
      workspaceId: ws, sourceType: 'file', sourceId, title: 'Manual', locale: 'en', sourceUrl: '/a',
      chunks: texts.map((content, i) => ({ index: i, content })), ...over,
    }, await getEmbedderForWorkspace(config, ws), opts);
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `kb_index_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [ws, owner]);
    hasVector = Number((await q(
      `SELECT count(*)::int AS n FROM pg_attribute WHERE attrelid = 'public.ai_knowledge_chunks'::regclass AND attname = 'embedding' AND NOT attisdropped`,
    ))[0].n) === 1;
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      DATABASE_MAX_ROWS: '3',
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig() as never;
    await sync();
  }, 600_000);

  beforeEach((ctx) => {
    if (!hasVector) ctx.skip();
    Object.assign(embed, { refuses: null, calls: 0, texts: [] });
  });

  afterAll(async () => {
    delete process.env.DATABASE_MAX_ROWS;
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('a source saved while the provider was down is embedded on the next pass, and only then', async () => {
    const id = randomUUID();
    embed.refuses = /./;
    const down = await index(id, ['first text', 'second text']);
    expect(down).toMatchObject({ ok: true, chunksCreated: 2, embeddingsGenerated: 0, embeddingFailures: 2 });
    expect((await stored(id)).map((r) => r.vectorOf)).toEqual([null, null]);

    embed.refuses = null;
    const up = await index(id, ['first text', 'second text']);
    expect(up).toMatchObject({ ok: true, embeddingsGenerated: 2, embeddingFailures: 0, chunksUpdated: 2, chunksSkipped: 0 });
    expect(await stored(id)).toMatchObject([
      { vectorOf: 'first text', embedding_model: 'fake-1536' },
      { vectorOf: 'second text', embedding_model: 'fake-1536' },
    ]);

    embed.calls = 0;
    expect(await index(id, ['first text', 'second text'])).toMatchObject({ chunksSkipped: 2, chunksUpdated: 0, embeddingsGenerated: 0 });
    expect(embed.calls).toBe(0);
  });

  it("a text edited while the provider was down has no vector rather than the old text's", async () => {
    const id = randomUUID();
    await index(id, ['delivery takes two days']);
    embed.refuses = /./;
    await index(id, ['refunds are paid within a week']);
    expect(await stored(id)).toMatchObject([{ content: 'refunds are paid within a week', vectorOf: null, embedding_model: null }]);
    embed.refuses = null;
    await index(id, ['refunds are paid within a week']);
    expect(await stored(id)).toMatchObject([{ vectorOf: 'refunds are paid within a week' }]);
  });

  it('a source that comes back with one part edited keeps the vectors of the others', async () => {
    const id = randomUUID();
    await index(id, ['opening hours', 'old address']);
    await index(id, []); // unpublished
    expect((await stored(id)).map((r) => r.status)).toEqual(['deleted', 'deleted']);
    embed.texts = [];
    await index(id, ['opening hours', 'new address']);
    expect(embed.texts).toEqual(['new address']);
    expect(await stored(id)).toMatchObject([
      { status: 'active', vectorOf: 'opening hours', embedding_model: 'fake-1536' },
      { status: 'active', vectorOf: 'new address', embedding_model: 'fake-1536' },
    ]);
  });

  it('a new title, address or language reaches every chunk, and nothing is embedded again', async () => {
    const id = randomUUID();
    await index(id, ['part one', 'part two']);
    embed.calls = 0;
    const moved = await index(id, ['part one', 'part two'], { title: 'Guide', locale: 'tr', sourceUrl: '/b' });
    expect(moved).toMatchObject({ chunksUpdated: 2, chunksSkipped: 0 });
    expect(embed.calls).toBe(0);
    expect(await stored(id)).toMatchObject([
      { title: 'Guide', locale: 'tr', source_url: '/b', vectorOf: 'part one' },
      { title: 'Guide', locale: 'tr', source_url: '/b', vectorOf: 'part two' },
    ]);
  });

  it('what the budget left out is counted, and the next pass goes on with it', async () => {
    const id = randomUUID();
    const texts = ['budget one', 'budget two', 'budget three'];
    expect(await index(id, texts, {}, { remainingEmbedBudget: 1 })).toMatchObject({ embeddingsGenerated: 1, embeddingFailures: 0, embeddingsPending: 2 });
    expect(await index(id, texts, {}, { remainingEmbedBudget: 5 })).toMatchObject({ embeddingsGenerated: 2, embeddingsPending: 0 });
    expect((await stored(id)).map((r) => r.vectorOf)).toEqual(texts);
  });

  it('the vectors made before a batch failed are kept, and not made again', async () => {
    const id = randomUUID();
    const texts = Array.from({ length: 34 }, (_, i) => `long file, part ${i + 1}`);
    embed.refuses = /part 34$/;
    expect(await index(id, texts)).toMatchObject({ embeddingsGenerated: 32, embeddingFailures: 2 });
    Object.assign(embed, { refuses: null, texts: [] });
    expect(await index(id, texts)).toMatchObject({ embeddingsGenerated: 2, embeddingFailures: 0 });
    expect(embed.texts).toEqual(texts.slice(32));
  });

  it('a Q&A saved while the provider was down asks for a pass of the worker', async () => {
    const { syncKnowledgeSource } = await sync();
    const events = async () => (await q(
      `SELECT event_type FROM public.knowledge_base_change_events WHERE workspace_id = $1 AND processed_at IS NULL`, [ws],
    )).map((r) => r.event_type);
    const id = randomUUID();
    await q(`INSERT INTO public.ai_agent_qna (id, workspace_id, question, answer, locale, enabled) VALUES ($1, $2, 'late question', 'yes', 'en', true)`, [id, ws]);
    await syncKnowledgeSource(config, { workspaceId: ws, sourceType: 'qna', sourceId: id });
    expect(await events()).toEqual([]);
    await q(`UPDATE public.ai_agent_qna SET answer = 'no' WHERE id = $1`, [id]);
    embed.refuses = /./;
    await syncKnowledgeSource(config, { workspaceId: ws, sourceType: 'qna', sourceId: id });
    expect(await stored(id)).toMatchObject([{ content: 'Q: late question\nA: no', vectorOf: null }]);
    expect(await events()).toEqual(['catchup']);
    await q(`DELETE FROM public.ai_agent_qna WHERE id = $1`, [id]);
    await q(`DELETE FROM public.ai_knowledge_chunks WHERE source_id = $1`, [id]);
  });

  it('a rebuild embeds what an outage left out, reads every Q&A, and drops a cleared business profile', async () => {
    const { rebuildWorkspaceIndex } = await sync();
    const qna: string[] = [];
    for (let i = 0; i < 7; i++) {
      qna.push(randomUUID());
      await q(`INSERT INTO public.ai_agent_qna (id, workspace_id, question, answer, locale, enabled) VALUES ($1, $2, $3, 'yes', 'en', true)`, [qna[i], ws, `question ${i}`]);
    }
    const article = randomUUID();
    await q(`INSERT INTO public.knowledge_base_articles (id, workspace_id, slug, locale, title, content, status, used_by_ai)
             VALUES ($1, $2, 'hours', 'en', 'Hours', 'Open every day.', 'published', true)`, [article, ws]);
    await q(`INSERT INTO public.ai_agent_settings (workspace_id, business_description) VALUES ($1, 'A shop in the old town.')`, [ws]);

    embed.refuses = /Hours/;
    expect(await rebuildWorkspaceIndex(config, ws)).toMatchObject({ ok: false, terminalState: 'deferred_provider_unavailable', embeddingFailures: 1 });
    embed.refuses = null;
    expect(await rebuildWorkspaceIndex(config, ws)).toMatchObject({ ok: true, terminalState: 'completed', embeddingsGenerated: 1, embeddingsPending: 0 });
    expect((await stored(article))[0].vectorOf).toContain('Open every day.');

    const indexed = await q(`SELECT source_id FROM public.ai_knowledge_chunks WHERE workspace_id = $1 AND source_type = 'qna' AND status = 'active'`, [ws]);
    expect(new Set(indexed.map((r) => String(r.source_id)))).toEqual(new Set(qna));

    expect(await stored(ws)).toMatchObject([{ status: 'active', content: 'A shop in the old town.' }]);
    await q(`UPDATE public.ai_agent_settings SET business_description = NULL WHERE workspace_id = $1`, [ws]);
    await rebuildWorkspaceIndex(config, ws);
    expect(await stored(ws)).toMatchObject([{ status: 'deleted' }]);
  });

  it('a rebuild stops asking a provider that answers nothing, and says how much is left', async () => {
    const { rebuildWorkspaceIndex } = await sync();
    for (let i = 0; i < 6; i++) {
      await q(`INSERT INTO public.knowledge_base_articles (id, workspace_id, slug, locale, title, content, status, used_by_ai)
               VALUES ($1, $2, $3, 'en', $4, 'Text.', 'published', true)`, [randomUUID(), ws, `down-${i}`, `Down ${i}`]);
    }
    embed.refuses = /./;
    const out = await rebuildWorkspaceIndex(config, ws);
    expect(out).toMatchObject({ ok: false, terminalState: 'deferred_provider_unavailable', embeddingFailures: 3, embeddingsPending: 3 });
    expect(embed.calls).toBe(3);
  });
});
