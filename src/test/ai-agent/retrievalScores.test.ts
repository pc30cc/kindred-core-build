/**
 * What the main retriever's score says: how much of the question a source
 * covers (never how often it repeats a word), and as much when no embedding
 * could be made as when one could, so the owner's own answer to the very
 * question is still taken as exact. The real retriever and the real strategy
 * run; only the database and the embedding call are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase } from './helpers/engineFixtures.js';
import {
  makeQnaRow, makeKbArticleRow, makeChunkRow, makeDataSourceRow, makeRetrievalTables,
} from './helpers/retrievalFixtures.js';

let fakeSb: ReturnType<typeof makeFakeSupabase>;
let aiConfig: unknown = null;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
vi.mock('../../../server/services/ai/index.js', () => ({ resolveAIConfig: async () => aiConfig }));

const { retrieveHybridSources } = await import('../../../server/services/ai-agent/retrievalHybrid.js');
const { decideStrategy } = await import('../../../server/services/ai-agent/answerStrategy.js');
const { expandQuery } = await import('../../../server/services/ai-agent/queryExpansion.js');

const CONFIG = {
  supabaseUrl: 'x', supabaseAnonKey: 'y', supabaseServiceRoleKey: 'z',
  aiRuntimeBaseUrl: 'https://ai-runtime.test', aiRuntimeInternalSecret: 'runtime-secret',
} as never;

const retrieve = (message: string, pageUrl?: string) => {
  const expanded = expandQuery(message).expanded;
  return retrieveHybridSources(CONFIG, {
    workspaceId: 'ws-1', originalMessage: message, retrievalQuery: expanded, expandedQuery: expanded,
    responseLanguage: 'en', inputLanguage: 'en', limit: 5,
    ...(pageUrl ? { pageContext: { currentPageUrl: pageUrl } } : {}),
  } as Parameters<typeof retrieveHybridSources>[1]);
};
const strengthOf = async (message: string, pageUrl?: string) => {
  const r = await retrieve(message, pageUrl);
  const decision = decideStrategy({
    settings: { escalation_style: 'balanced', allow_answer_with_caveat: true } as never,
    question: message, sources: r.sources as never, hybridUsed: r.hybridUsed, clarificationAttemptCount: 0,
  });
  return decision.retrievalStrength;
};

beforeEach(() => { aiConfig = null; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('a source is ranked by how much of the question it covers', () => {
  it('a text with more of its words comes before one that repeats a single word', async () => {
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      ai_knowledge_chunks: [
        makeChunkRow({ id: 'repeats', source_type: 'file', source_id: 'file-1', title: 'Boats', content: 'shipping shipping shipping shipping shipping about our boats' }),
        makeChunkRow({ id: 'answers', source_type: 'file', source_id: 'file-2', title: 'Rates', content: 'Express shipping Izmir price is 45 lira.' }),
      ],
      ai_data_sources: [makeDataSourceRow({ id: 'file-1' }), makeDataSourceRow({ id: 'file-2' })],
    }));
    const { sources } = await retrieve('express shipping Izmir price weekend');
    expect(sources.map((s) => s.id)).toEqual(['answers', 'repeats']);
    expect(sources[0].keyword_score).toBeCloseTo(0.8 * 0.7, 4);
    expect(sources[1].keyword_score).toBeLessThan(0.3);
  });

  it('the synonyms a question is searched with do not lower the score of the text that answers it', async () => {
    const question = 'How much is the pricing of the Pro plan?';
    expect(expandQuery(question).addedTerms.length).toBeGreaterThan(5);
    fakeSb = makeFakeSupabase(makeRetrievalTables({ ai_agent_qna: [makeQnaRow({ id: 'q1', question, answer: '$49 per month.' })] }));
    const { sources } = await retrieve(question);
    expect(sources[0].keyword_score).toBe(1);
  });
});

describe('a score says as much without the vectors', () => {
  const question = 'Do you deliver to Izmir on weekends?';
  const tables = () => makeRetrievalTables({
    ai_agent_qna: [makeQnaRow({ id: 'q1', question, answer: 'Yes, on both days.' })],
  });

  it("the owner's answer to the very question is exact, with no embedding provider", async () => {
    fakeSb = makeFakeSupabase(tables());
    expect(await strengthOf(question)).toBe('exact_qna');
  });

  it('and while the provider refuses the call', async () => {
    aiConfig = { provider: 'openai', apiKey: 'test-key', model: 'gpt-4o-mini' };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 424, json: async () => ({ ok: false, error: 'provider_failed' }) })));
    fakeSb = makeFakeSupabase(tables());
    expect(await strengthOf(question)).toBe('exact_qna');
  });

  it('an article that shares a word or two stays weak, and so does a page the visitor is not on', async () => {
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      knowledge_base_articles: [makeKbArticleRow({ id: 'a1', title: 'Our office in Izmir', content: 'Visit us at the harbour.' })],
      ai_knowledge_chunks: [makeChunkRow({
        id: 'p1', source_type: 'web_page', source_id: 'site-1:about', title: 'About', content: 'Who we are.',
        source_url: 'https://shop.example/about', metadata: { parent_source_id: 'site-1' },
      })],
      ai_data_sources: [makeDataSourceRow({ id: 'site-1', source_type: 'website' })],
    }));
    expect(await strengthOf(question, 'https://shop.example/contact')).toBe('weak');
  });

  it('the page the visitor is on is not a strong answer by its address alone', async () => {
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      ai_knowledge_chunks: [makeChunkRow({
        id: 'p1', source_type: 'web_page', source_id: 'site-1:about', title: 'About', content: 'Who we are.',
        source_url: 'https://shop.example/about', metadata: { parent_source_id: 'site-1' },
      })],
      ai_data_sources: [makeDataSourceRow({ id: 'site-1', source_type: 'website' })],
    }));
    expect(await strengthOf(question, 'https://shop.example/about')).toBe('medium');
  });
});

describe('an open search whose nearest passage is weak', () => {
  it.each(['helpful_first', 'balanced'])('makes no business question of a word in common, "%s" style', async (style) => {
    fakeSb = makeFakeSupabase(makeRetrievalTables({
      knowledge_base_articles: [makeKbArticleRow({ id: 'a1', title: 'Ways you can pay', content: 'By card or bank transfer.' })],
    }));
    const question = 'Do you like music?';
    const r = await retrieve(question);
    // Above the floor from which "helpful first" hedges, below the medium band.
    expect(r.sources[0].final_score).toBeGreaterThanOrEqual(0.35);
    expect(r.sources[0].final_score).toBeLessThan(0.45);
    const decide = (openSearch: boolean) => decideStrategy({
      settings: { escalation_style: style, allow_answer_with_caveat: true, handoff_on_low_confidence: false } as never,
      question, sources: r.sources as never, hybridUsed: r.hybridUsed, clarificationAttemptCount: 0, openSearch,
    });
    expect(decide(true)).toMatchObject({
      decisionType: 'answer', reason: 'no_verified_evidence', groundingMode: 'unverified', requiresBusinessKnowledge: false,
    });
    // A topic of the workspace asked for the search: the style decides, as before.
    expect(decide(false)).toMatchObject({ reason: 'weak_evidence_only', requiresBusinessKnowledge: true });
  });
});
