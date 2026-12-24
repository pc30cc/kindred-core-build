/**
 * The passage of a source that answers the question is the passage the model
 * reads: the best chunk of a file or a page (not the first one stored), the
 * part of an article that says it (not its beginning), whole for the source
 * ranked first. The real retriever and the real prompt builder run; only the
 * database and the embedding call are stand-ins.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeFakeSupabase } from './helpers/engineFixtures.js';
import {
  makeQnaRow, makeKbArticleRow, makeChunkRow, makeDataSourceRow, makeRetrievalTables,
} from './helpers/retrievalFixtures.js';

let fakeSb: ReturnType<typeof makeFakeSupabase>;
let aiConfig: unknown = null;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
vi.mock('../../../server/services/ai/index.js', () => ({ resolveAIConfig: async () => aiConfig }));

const { retrieveHybridSources } = await import('../../../server/services/ai-agent/retrievalHybrid.js');
const { retrieveSources } = await import('../../../server/services/ai-agent/retrieval.js');
const { buildUserPrompt } = await import('../../../server/services/ai-agent/prompt.js');
const { cutPassage, termCoverage, tokenize } = await import('../../../server/services/ai-agent/passages.js');

type PromptSources = Parameters<typeof buildUserPrompt>[1];

const CONFIG = {
  supabaseUrl: 'x', supabaseAnonKey: 'y', supabaseServiceRoleKey: 'z',
  aiRuntimeBaseUrl: 'https://ai-runtime.test', aiRuntimeInternalSecret: 'runtime-secret',
} as never;
const WS = 'ws-1';
const FACT = 'Express shipping to Izmir costs 45 lira and takes two days.';
const QUESTION = 'how much is express shipping to Izmir';

function q(message: string, overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: WS, originalMessage: message, retrievalQuery: message, expandedQuery: '',
    responseLanguage: 'en', inputLanguage: 'en', limit: 5, ...overrides,
  };
}

function useVectors(vector: number[]) {
  aiConfig = { provider: 'openai', apiKey: 'test-key', model: 'gpt-4o-mini' };
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, vectors: [vector] }) })));
}

const filler = (words: number, word = 'filler') => Array.from({ length: words }, (_, i) => `${word}${i}`).join(' ');

beforeEach(() => { aiConfig = null; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('a source of several chunks is told by its best one', () => {
  it('a file answers with the chunk that matches the question, not the first that shares a word', async () => {
    const chunk = (index: number, content: string) => makeChunkRow({
      id: `c${index}`, source_type: 'file', source_id: 'file-1', title: 'Manual', chunk_index: index, content,
    });
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      ai_knowledge_chunks: [
        chunk(0, 'Welcome. This manual covers our shipping company history.'),
        chunk(1, FACT),
        chunk(2, 'Contact page.'),
      ],
      ai_data_sources: [makeDataSourceRow({ id: 'file-1' })],
    }));
    const { sources } = await retrieveHybridSources(CONFIG, q(QUESTION));
    expect(sources).toHaveLength(1);
    expect(sources[0].content).toBe(FACT);
    expect(sources[0].id).toBe('c1');
  });

  it("a page of the visitor's site answers with its matching chunk, not the first one stored", async () => {
    const chunk = (index: number, content: string) => makeChunkRow({
      id: `p${index}`, source_type: 'web_page', source_id: 'site-1:shipping', title: 'Shipping', chunk_index: index, content,
      source_url: 'https://shop.example/shipping', metadata: { parent_source_id: 'site-1' },
    });
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      ai_knowledge_chunks: [chunk(0, 'Menu Home About Cart Login.'), chunk(1, FACT)],
      ai_data_sources: [makeDataSourceRow({ id: 'site-1', source_type: 'website' })],
    }));
    const { sources } = await retrieveHybridSources(CONFIG, q(QUESTION, {
      pageContext: { currentPageUrl: 'https://shop.example/about' },
    }));
    expect(sources.map((s) => s.content)).toEqual([FACT]);
  });

  it('a chunk near in meaning is taken over one that only shares a common word', async () => {
    useVectors([1, 0, 0]);
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      ai_knowledge_chunks: [
        makeChunkRow({ id: 'c0', source_id: 'file-1', content: 'How to read this manual.', embedding: [0, 1, 0] }),
        makeChunkRow({ id: 'c1', source_id: 'file-1', content: 'Die Lieferung nach Izmit kostet 45 Lira.', embedding: [1, 0, 0] }),
      ],
      ai_data_sources: [makeDataSourceRow({ id: 'file-1' })],
    }));
    const { sources } = await retrieveHybridSources(CONFIG, q('how long is a delivery'));
    expect(sources[0].content).toContain('45 Lira');
  });
});

describe('an article is told by the part that answers', () => {
  const intro = `<p>${filler(300)}</p>`;
  const html = `<div class="a">${intro}<p>${filler(300, 'more')}</p><p>${FACT}</p></div>`;

  it('the text far into the article reaches the prompt, without its HTML', async () => {
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      knowledge_base_articles: [makeKbArticleRow({ id: 'kb-1', title: 'Delivery', excerpt: null, content: html })],
    }));
    const { sources } = await retrieveHybridSources(CONFIG, q(QUESTION));
    const prompt = buildUserPrompt(QUESTION, sources as unknown as PromptSources);
    expect(prompt).toContain(FACT);
    expect(prompt).not.toContain('<p>');
    expect(prompt).not.toContain('class="a"');
  });

  it('the simple retriever (playground, dry run) gives the same part', async () => {
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      knowledge_base_articles: [makeKbArticleRow({ id: 'kb-1', title: 'Delivery', excerpt: null, content: html })],
    }));
    const sources = await retrieveSources(CONFIG, WS, QUESTION, 'en', 5);
    expect(sources).toHaveLength(1);
    expect(buildUserPrompt(QUESTION, sources)).toContain(FACT);
  });

  it('an article edited after it was indexed is told as it reads now', async () => {
    useVectors([1, 0, 0]);
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      knowledge_base_articles: [makeKbArticleRow({
        id: 'kb-1', title: 'Express shipping', excerpt: null, content: '<p>Express shipping to Izmir costs 60 lira.</p>',
      })],
      ai_knowledge_chunks: [makeChunkRow({
        id: 'k0', source_type: 'kb_article', source_id: 'kb-1', title: 'Express shipping',
        content: 'Express shipping\n\nExpress shipping to Izmir costs 45 lira.', embedding: [1, 0, 0],
      })],
    }));
    const { sources } = await retrieveHybridSources(CONFIG, q(QUESTION));
    expect(sources).toHaveLength(1);
    expect(sources[0].content).toContain('60 lira');
    expect(sources[0].content).not.toContain('45 lira');
  });

  it('the indexed chunk that matched is the part sent, while the article still says it', async () => {
    useVectors([1, 0, 0]);
    const { chunkText } = await import('../../../server/services/ai-agent/knowledgeIndex/chunker.js');
    const long = `<p>${filler(500)}</p>\n\n<p>Die Lieferung nach Izmit kostet 45 Lira.</p>\n\n<p>${filler(500, 'tail')}</p>`;
    const chunks = chunkText(`Versand\n\n${long}`);
    expect(chunks.length).toBeGreaterThan(1);
    const at = chunks.findIndex((c) => c.content.includes('45 Lira') && c.index > 0);
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      knowledge_base_articles: [makeKbArticleRow({ id: 'kb-1', title: 'Versand filler1', excerpt: null, content: long })],
      ai_knowledge_chunks: chunks.map((c) => makeChunkRow({
        id: `k${c.index}`, source_type: 'kb_article', source_id: 'kb-1', title: 'Versand', content: c.content,
        embedding: c.index === at ? [1, 0, 0] : [0, 1, 0],
      })),
    }));
    const { sources } = await retrieveHybridSources(CONFIG, q('filler1 cost'));
    expect(sources[0].content).toContain('45 Lira');
  });
});

describe('the words of the question a text has', () => {
  it.each([
    ['express shipping cost', 'Express-shipping: what it costs. The cost is 45.', 1],
    ['ship cost', 'Shipping costs, starship, costly', 0],
    ['cost shipping', 'costly shipping, low cost', 1],
    ['هزینه ارسال', 'هزینه‌ی ارسال به ازمیر؛ ارسال‌ها رایگان نیست.', 1],
    ['ارسال', 'ارسالی نداریم', 0],
    ['KARGO ücreti', 'Kargo, ücreti: 45 lira', 1],
    ['kargo', 'Kargolar yola çıktı', 0],
    ['45 lira 2026', '2026: 145 lira', 1],
    ['', 'anything', 0],
    ['anything', '', 0],
  ])('"%s" in "%s": %d', (query, text, share) => {
    expect(termCoverage(query, text)).toBe(share);
    // The same as comparing the two lists of words.
    const wanted = [...new Set(tokenize(query))];
    const present = tokenize(text);
    expect(share).toBe(wanted.length ? wanted.filter((w) => present.includes(w)).length / wanted.length : 0);
  });
});

describe('the prompt gives each source the part that matches', () => {
  const source = (id: string, content: string, over: Record<string, unknown> = {}) =>
    ({ kind: 'kb_article', id, title: id, content, score: 1, ...over }) as PromptSources[number];
  const bodyOf = (prompt: string, n: number) =>
    prompt.split(`[${n}] `)[1].split('\n---')[0].split('\n').slice(1).join('\n');

  it('the first source is sent whole up to a chunk, the others as the part around the matching words', () => {
    const chunk = `${filler(380)} ${FACT}`; // about 3,500 characters
    const prompt = buildUserPrompt(QUESTION, [source('a', chunk), source('b', chunk), source('c', chunk)]);
    expect(bodyOf(prompt, 1)).toBe(chunk);
    for (const n of [2, 3]) {
      expect(bodyOf(prompt, n)).toContain(FACT);
      expect(bodyOf(prompt, n).length).toBeLessThan(chunk.length / 2);
    }
    expect(bodyOf(prompt, 3).length).toBeLessThanOrEqual(1200);
  });

  it('a cut never drops the words it was made for', () => {
    const word = 'x'.repeat(50);
    const text = `${`${word} `.repeat(40)}${FACT} ${`${word} `.repeat(40)}`;
    for (const max of [80, 100, 200, 700]) {
      const part = cutPassage(text, { message: 'Izmir costs lira' }, max);
      expect(part.length).toBeLessThanOrEqual(max);
      expect(part).toContain('Izmir costs 45 lira');
    }
    expect(cutPassage(text, { message: 'nothing of it' }, 200).startsWith(word)).toBe(true);
    expect(cutPassage('short', { message: 'x' }, 200)).toBe('short');
  });

  it('keeps all sources together within their room', () => {
    const long = filler(3000);
    const prompt = buildUserPrompt(QUESTION, [1, 2, 3, 4, 5].map((n) => source(`s${n}`, long)));
    const total = [1, 2, 3, 4, 5].reduce((sum, n) => sum + bodyOf(prompt, n).length, 0);
    expect(total).toBeLessThanOrEqual(5 * 1200 + 2800);
    expect(bodyOf(prompt, 5).length).toBeGreaterThan(1000);
  });

  it('finds the part by the retrieval query when the message itself names nothing', () => {
    const chunk = `${filler(380)} ${FACT}`;
    const prompt = buildUserPrompt('and that one?', [source('a', 'short'), source('b', 'short too'), source('c', chunk), source('d', chunk)], undefined, {
      retrievalQuery: 'express shipping izmir and that one?',
    });
    expect(bodyOf(prompt, 4)).toContain(FACT);
  });

  it('a long Q&A answer keeps its beginning when no word of the question is in it', () => {
    const answer = filler(900);
    const prompt = buildUserPrompt('سلام', [source('a', answer)]);
    expect(bodyOf(prompt, 1).startsWith('filler0 filler1')).toBe(true);
  });

  it('a Q&A keeps the answer as written', async () => {
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      ai_agent_qna: [makeQnaRow({ id: 'qna-1', question: QUESTION, answer: FACT })],
      ai_knowledge_chunks: [makeChunkRow({ id: 'k', source_type: 'qna', source_id: 'qna-1', title: QUESTION, content: `Q: ${QUESTION}\nA: old answer` })],
    }));
    const { sources } = await retrieveHybridSources(CONFIG, q(QUESTION));
    expect(sources[0].content).toBe(FACT);
  });
});
