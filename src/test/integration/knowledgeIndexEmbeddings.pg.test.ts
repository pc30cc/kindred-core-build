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
 *     cleared;
 *   · text saved while the AI credit is used up waits for its vector and gets
 *     it once there is credit; the wait costs no attempt;
 *   · a text the provider refuses for good keeps neither its neighbours nor
 *     the rest of the rebuild waiting, and what was deleted leaves the index
 *     whatever becomes of the vectors;
 *   · what an uploaded file, a page of a website or an approved answer has
 *     stored without a vector is embedded by a rebuild too, from the stored
 *     text, once, within the same budget and credit; one that is being read
 *     right now waits.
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
  /** How it refuses: down (try again later), or the provider's own final answer. */
  refusal: null as null | { status: number; errorClass: string },
  /** Whose key it is: the workspace's own, or the platform's. */
  scope: 'platform' as 'platform' | 'workspace',
  /** The length of the vectors it answers with. */
  size: 1536,
  /** The AI credit is used up. */
  noCredit: false,
  calls: 0,
  texts: [] as string[],
  /** What happens elsewhere while the provider works. */
  meanwhile: null as null | (() => Promise<unknown>),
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
    scope: embed.scope,
    embedTexts: async (texts: string[]) => {
      embed.calls += 1;
      if (texts.some((t) => embed.refuses?.test(t))) {
        if (!embed.refusal) throw new Error('provider_unavailable');
        const { AiRuntimeError } = await import('../../../server/services/ai/runtimeClient.js');
        throw new AiRuntimeError('provider_error', 'refused', { providerStatus: embed.refusal.status, errorClass: embed.refusal.errorClass });
      }
      embed.texts.push(...texts);
      await embed.meanwhile?.();
      return texts.map((t) => Array.from({ length: embed.size }, (_, i) => (i === embed.axis(t) ? 1 : 0)));
    },
  }),
}));
vi.mock('../../../server/services/ai-billing/runContext.js', async (orig) => {
  const actual = await orig<typeof import('../../../server/services/ai-billing/runContext.js')>();
  const { AiBillingError } = await import('../../../server/services/ai-billing/errors.js');
  return {
    ...actual,
    beginAiRunGuarded: async (...args: Parameters<typeof actual.beginAiRunGuarded>) => {
      if (embed.noCredit) throw new AiBillingError('ai_allowance_exhausted', 'AI balance exhausted for this workspace', 403);
      return actual.beginAiRunGuarded(...args);
    },
  };
});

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
    Object.assign(embed, { refuses: null, refusal: null, scope: 'platform', size: 1536, noCredit: false, calls: 0, texts: [], meanwhile: null });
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

  /** A workspace of its own, so that a rebuild sees only what the test wrote. */
  const workspace = async (): Promise<string> => {
    const id = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    return id;
  };
  const article = async (w: string, title: string): Promise<string> => {
    const id = randomUUID();
    await q(`INSERT INTO public.knowledge_base_articles (id, workspace_id, slug, locale, title, content, status, used_by_ai)
             VALUES ($1, $2, $3, 'en', $4, 'Text.', 'published', true)`, [id, w, `a-${id.slice(0, 8)}`, title]);
    return id;
  };
  const chunksOf = async (w: string) => (await q(
    `SELECT title, status, embedding IS NOT NULL AS embedded FROM public.ai_knowledge_chunks WHERE workspace_id = $1 ORDER BY title`, [w],
  )).map((r) => [r.title, r.status, r.embedded]);

  it('a Q&A saved while the AI credit is used up asks for a pass, which waits without spending an attempt and embeds it once there is credit', async () => {
    const { syncKnowledgeSource } = await sync();
    const { drainKnowledgeBaseChangeEvents } = await import('../../../server/services/ai-agent/knowledgeIndex/kbEvents.js');
    const w = await workspace();
    await q(`UPDATE public.knowledge_base_change_events SET processed_at = now() WHERE processed_at IS NULL`);
    await q(`INSERT INTO public.workspace_module_overrides (workspace_id, module_key, enabled) VALUES ($1, 'ai_assistant', true)`, [w]);
    const id = randomUUID();
    await q(`INSERT INTO public.ai_agent_qna (id, workspace_id, question, answer, locale, enabled) VALUES ($1, $2, 'no credit?', 'yes', 'en', true)`, [id, w]);
    embed.noCredit = true;
    await syncKnowledgeSource(config, { workspaceId: w, sourceType: 'qna', sourceId: id });
    const event = async () => (await q(
      `SELECT event_type, attempts, last_error_code, dead_lettered_at, processed_at IS NOT NULL AS done,
              round(extract(epoch FROM next_attempt_at - now()) / 3600) AS hours
         FROM public.knowledge_base_change_events WHERE workspace_id = $1`, [w]));
    expect(await event()).toMatchObject([{ event_type: 'catchup', attempts: 0, done: false }]);
    await drainKnowledgeBaseChangeEvents(config, { workerId: 'w' });
    expect(await event()).toEqual([expect.objectContaining({ attempts: 0, last_error_code: 'ai_credit_exhausted', dead_lettered_at: null, done: false, hours: '6' })]);
    expect(await chunksOf(w)).toEqual([['no credit?', 'active', false]]);

    embed.noCredit = false;
    const { enqueueKnowledgeBaseCatchup } = await import('../../../server/services/ai-agent/knowledgeIndex/kbEvents.js');
    await enqueueKnowledgeBaseCatchup(config, w);
    await drainKnowledgeBaseChangeEvents(config, { workerId: 'w' });
    expect(await event()).toMatchObject([{ attempts: 0, done: true }]);
    expect(await chunksOf(w)).toEqual([['no credit?', 'active', true]]);
    expect(embed.texts).toEqual(['Q: no credit?\nA: yes']);
  });

  it('what was deleted leaves the index while the credit is used up or the provider is down', async () => {
    const { rebuildWorkspaceIndex } = await sync();
    for (const state of [{ noCredit: true }, { refuses: /New/ }]) {
      const w = await workspace();
      const gone = await article(w, 'Old');
      await rebuildWorkspaceIndex(config, w);
      await q(`DELETE FROM public.knowledge_base_articles WHERE id = $1`, [gone]);
      await article(w, 'New');
      Object.assign(embed, state);
      const out = await rebuildWorkspaceIndex(config, w);
      expect(out).toMatchObject({ ok: false, staleSourcesReconciled: 1 });
      expect(await chunksOf(w)).toEqual([['New', 'active', false], ['Old', 'deleted', true]]);
      Object.assign(embed, { noCredit: false, refuses: null });
    }
  });

  it('a text the provider refuses for good is alone in it: its neighbours have their vectors, and the rebuild is complete', async () => {
    const id = randomUUID();
    Object.assign(embed, { refuses: /part 7$/, refusal: { status: 400, errorClass: 'bad_request' } });
    const texts = Array.from({ length: 34 }, (_, i) => `refused file, part ${i + 1}`);
    expect(await index(id, texts)).toMatchObject({ ok: true, embeddingsGenerated: 33, embeddingsRefused: 1, embeddingFailures: 0, embeddingsPending: 0 });
    expect((await stored(id)).filter((r) => !r.vectorOf).map((r) => r.content)).toEqual(['refused file, part 7']);
    expect(new Set(embed.texts).size).toBe(embed.texts.length);

    const { rebuildWorkspaceIndex } = await sync();
    const w = await workspace();
    await article(w, 'Fine');
    await article(w, 'Refused');
    embed.refuses = /Refused/;
    for (const embeddingsGenerated of [1, 0]) {
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: true, terminalState: 'completed', embeddingsGenerated, embeddingsRefused: 1, embeddingFailures: 0 });
    }
  });

  it("a workspace's own provider that has no such model, refuses a plain word too, or makes other vectors, is not asked for the rest and holds nothing up; the platform's is asked again later", async () => {
    const { rebuildWorkspaceIndex } = await sync();
    const cases = [
      { calls: 1, over: { refuses: /./, refusal: { status: 404, errorClass: 'model_unavailable' } } },
      { calls: 2, over: { refuses: /./, refusal: { status: 400, errorClass: 'bad_request' } } },
      { calls: 1, over: { size: 1024 } },
    ];
    for (const { calls, over } of cases) {
      const w = await workspace();
      for (let i = 0; i < 4; i++) await article(w, `Article ${i}`);
      Object.assign(embed, { scope: 'workspace', calls: 0, ...over });
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({
        ok: true, terminalState: 'completed', embeddingsGenerated: 0, embeddingsRefused: 4, embeddingFailures: 0, embeddingsPending: 0,
      });
      expect(embed.calls).toBe(calls);
      Object.assign(embed, { scope: 'platform', calls: 0 });
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: false, terminalState: 'deferred_provider_unavailable', embeddingsRefused: 0 });
      expect(embed.calls).toBe(3 * calls);
      Object.assign(embed, { refuses: null, refusal: null, size: 1536 });
    }
  });

  describe('an uploaded file and a website whose text was stored without a vector', () => {
    /** One of each, read while the provider was down. The file has two chunks, the site two pages. */
    const readWhileDown = async (w: string, status = 'active') => {
      const [file, site] = [randomUUID(), randomUUID()];
      for (const [id, type] of [[file, 'file'], [site, 'website']]) {
        await q(`INSERT INTO public.ai_data_sources (id, workspace_id, source_type, name, status, chunks_created) VALUES ($1, $2, $3, $3, $4, 2)`, [id, w, type, status]);
      }
      embed.refuses = /./;
      await index(file, ['file one', 'file two'], { workspaceId: w });
      await index(`${site}:p1`, ['page one'], { workspaceId: w, sourceType: 'web_page' });
      await index(`${site}:p2`, ['page two'], { workspaceId: w, sourceType: 'web_page' });
      Object.assign(embed, { refuses: null, calls: 0, texts: [] });
      return { file, site };
    };
    const vectors = async (w: string) => Object.fromEntries((await q(
      `SELECT content, embedding::text AS embedding FROM public.ai_knowledge_chunks WHERE workspace_id = $1`, [w],
    )).map((r) => {
      const axis = r.embedding ? (JSON.parse(String(r.embedding)) as number[]).indexOf(1) : -1;
      return [r.content, [...embed.seen].find(([, a]) => a === axis)?.[0] ?? null];
    }));
    const none = { 'file one': null, 'file two': null, 'page one': null, 'page two': null };
    const all = { 'file one': 'file one', 'file two': 'file two', 'page one': 'page one', 'page two': 'page two' };

    it('get it on the next pass, once, and say how many they have', async () => {
      const { rebuildWorkspaceIndex } = await sync();
      const w = await workspace();
      const { file, site } = await readWhileDown(w);
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: true, terminalState: 'completed', embeddingsGenerated: 4, embeddingsPending: 0, chunksUpdated: 4 });
      expect(await vectors(w)).toEqual(all);
      expect([...embed.texts].sort()).toEqual(Object.keys(all));
      expect(await q(`SELECT id, embedded_chunks FROM public.ai_data_sources WHERE workspace_id = $1 ORDER BY source_type`, [w]))
        .toEqual([{ id: file, embedded_chunks: 2 }, { id: site, embedded_chunks: 2 }]);
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: true, embeddingsGenerated: 0 });
      expect(embed.texts).toHaveLength(4);
      // Nor when the source is read again.
      expect(await index(file, ['file one', 'file two'], { workspaceId: w })).toMatchObject({ chunksSkipped: 2, embeddingsGenerated: 0 });
    });

    it('wait for the provider, the AI credit and the budget like the rest', async () => {
      const { rebuildWorkspaceIndex } = await sync();
      const w = await workspace();
      await q(`INSERT INTO public.workspace_limit_overrides (workspace_id, limit_key, limit_value) VALUES ($1, 'ai_knowledge_chunks_embedded', 3)`, [w]);
      await readWhileDown(w);
      embed.refuses = /./;
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: false, terminalState: 'deferred_provider_unavailable', embeddingFailures: 3, embeddingsPending: 1 });
      Object.assign(embed, { refuses: null, noCredit: true });
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: false, terminalState: 'deferred_ai_credit', embeddingsGenerated: 0, embeddingsPending: 4 });
      expect(await vectors(w)).toEqual(none);
      embed.noCredit = false;
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: true, embeddingsGenerated: 3, embeddingsPending: 1 });
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: true, embeddingsGenerated: 1, embeddingsPending: 0 });
      expect(await vectors(w)).toEqual(all);
      expect(embed.texts).toHaveLength(4);
    });

    it('hold nothing up when the provider refuses a text of theirs for good', async () => {
      const { rebuildWorkspaceIndex } = await sync();
      const w = await workspace();
      await readWhileDown(w);
      Object.assign(embed, { refuses: /two/, refusal: { status: 400, errorClass: 'bad_request' } });
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: true, terminalState: 'completed', embeddingsGenerated: 2, embeddingsRefused: 2, embeddingsPending: 0 });
      expect(await vectors(w)).toEqual({ ...none, 'file one': 'file one', 'page one': 'page one' });
    });

    it('are left to the job that is reading them, and to nobody while they are paused', async () => {
      const { rebuildWorkspaceIndex } = await sync();
      const reading = await workspace();
      await readWhileDown(reading, 'syncing');
      expect(await rebuildWorkspaceIndex(config, reading)).toMatchObject({ ok: true, embeddingsGenerated: 0, embeddingsPending: 4 });
      const paused = await workspace();
      await readWhileDown(paused, 'paused');
      expect(await rebuildWorkspaceIndex(config, paused)).toMatchObject({ ok: true, embeddingsGenerated: 0, embeddingsPending: 0 });
      expect(embed.calls).toBe(0);
    });

    it('get it once when two passes are asked for at the same time', async () => {
      const { rebuildWorkspaceIndex } = await sync();
      const w = await workspace();
      await readWhileDown(w);
      const both = await Promise.all([rebuildWorkspaceIndex(config, w), rebuildWorkspaceIndex(config, w)]);
      expect(both.map((r) => r.embeddingsGenerated)).toEqual([4, 0]);
      expect(await vectors(w)).toEqual(all);
      expect(embed.texts).toHaveLength(4);
    });

    it('are counted by a pass that leaves them to the worker', async () => {
      const { rebuildWorkspaceIndex } = await sync();
      const w = await workspace();
      await readWhileDown(w);
      expect(await rebuildWorkspaceIndex(config, w, { embedStored: false })).toMatchObject({ ok: true, embeddingsGenerated: 0, embeddingsPending: 4 });
      expect(embed.calls).toBe(0);
    });

    it('nor does an approved answer stay without one; an answer nobody approved waits for that', async () => {
      const { rebuildWorkspaceIndex } = await sync();
      const w = await workspace();
      embed.refuses = /./;
      for (const status of ['approved', 'pending']) {
        const id = randomUUID();
        await q(`INSERT INTO public.ai_agent_learning_candidates (id, workspace_id, status, question_text, normalized_question, answer_text) VALUES ($1, $2, $3, 'Q', 'q', 'A')`, [id, w, status]);
        await index(id, [status], { workspaceId: w, sourceType: 'learned_qna' });
      }
      Object.assign(embed, { refuses: null, calls: 0, texts: [] });
      expect(await rebuildWorkspaceIndex(config, w)).toMatchObject({ ok: true, embeddingsGenerated: 1, embeddingsPending: 0 });
      expect(await vectors(w)).toEqual({ approved: 'approved', pending: null });
    });

    it('never get the vector of a text that changed meanwhile', async () => {
      const { rebuildWorkspaceIndex } = await sync();
      const w = await workspace();
      await readWhileDown(w);
      embed.meanwhile = async () => {
        if (!embed.texts.includes('file one')) return; // a page's turn: the file is read after it
        embed.meanwhile = null;
        await q(`UPDATE public.ai_knowledge_chunks SET content = 'file one, new', content_hash = 'new' WHERE workspace_id = $1 AND content = 'file one'`, [w]);
      };
      await rebuildWorkspaceIndex(config, w);
      expect(await vectors(w)).toEqual({ 'file one, new': null, 'file two': 'file two', 'page one': 'page one', 'page two': 'page two' });
    });
  });
});
