/**
 * One visitor turn of the AI Agent, whole: the real engine, stages, rules,
 * retrieval and scoring over fakeServiceDb.ts, with the outside replaced (the
 * model, the embedding provider, the billing Run) and everything that leaves
 * it written down: each query, RPC, embedding input, model request and stored
 * row, in order. The tests of docs/visitor-widget/P2E.md share it.
 *
 * It never calls vi.mock() itself. A test file wires it so:
 *   const w = vi.hoisted(() => ({ world: null as never as TurnWorld }));
 *   vi.mock('…/server/supabase.js', () => ({ getServiceClient: () => w.world.client }));
 * (offGolden.test.ts has all of them.)
 */
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../../conversations/fakeServiceDb';
import { makeSettings } from '../helpers/engineFixtures.js';

export const WS = 'ws-1';
export const CONVERSATION = 'conv-1';
export const NOW = '2026-12-26T09:00:00.000Z';

/** What the engine sends a model (server/services/ai/index.ts AICompletionRequest). */
export interface ModelRequest { systemPrompt?: string; prompt: string; requestId?: string; maxTokens?: number; [key: string]: unknown }
/** What a fake model says to one request; throw to fail it. */
export type FakeModel = (request: ModelRequest) => string | { text: string; [key: string]: unknown };

export interface KnowledgeArticle {
  id: string; slug: string; locale: string; title: string; content: string;
  /** Cosine similarity of this article to the question's vector (never read from the words). */
  similarity?: number;
}

export interface TurnWorld {
  db: FakeServiceDb;
  client: { from: (table: string) => unknown; rpc: (fn: string, args?: Row) => unknown };
  /** Everything that left the engine, in order. */
  trace: Array<Record<string, unknown>>;
  requests: ModelRequest[];
  embedded: string[][];
  model: FakeModel;
  vectors: boolean;
  /** getPlatformAllowedLocales. */
  platformLocales: string[];
  settings: Row;
  ai: Record<string, unknown>;
  embeddings: { name: string; model: string; dimensions: number; embedTexts: (texts: string[]) => Promise<number[][]> };
  billing: Record<string, unknown>;
}

export interface TurnWorldOptions {
  platformLocales?: string[];
  settings?: Row;
  articles?: KnowledgeArticle[];
  model?: FakeModel;
  vectors?: boolean;
  /** Earlier messages, oldest first. */
  history?: Array<{ from: 'visitor' | 'ai'; body: string; ui_language?: string }>;
  workspace?: Row;
  widget?: Row;
  tables?: Record<string, Row[]>;
}

/** The chain of a query as text: `ai_agent_qna.select(…).eq(…)`; what was asked for, not what came. */
function recorded(world: TurnWorld, head: string, target: Record<string, unknown>): unknown {
  let text = head;
  const proxy: unknown = new Proxy(target, {
    get(t, key) {
      const value = t[key as string];
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const name = String(key);
        if (name === 'then' || name === 'single' || name === 'maybeSingle') {
          if (name !== 'then') text += `.${name}()`;
          world.trace.push({ query: text });
          return (value as (...a: unknown[]) => unknown).apply(t, args);
        }
        text += `.${name}(${args.map((a) => JSON.stringify(a)).join(', ')})`;
        (value as (...a: unknown[]) => unknown).apply(t, args);
        return proxy;
      };
    },
  });
  return proxy;
}

/** The knowledge search functions (386) over the world's own tables: a term is found where it is written. */
function searchRpc(db: FakeServiceDb, fn: string, args: Row): Row[] | null {
  const terms = (args.p_terms as string[] | undefined) ?? [];
  const rank = (text: string) => terms.filter((t) => text.toLowerCase().includes(t)).length / Math.max(1, terms.length);
  const ranked = (table: string, text: (r: Row) => string) => (db.tables[table] ?? [])
    .map((r) => ({ ...r, match_rank: rank(text(r)) }))
    .filter((r) => r.match_rank > 0)
    .sort((a, b) => b.match_rank - a.match_rank);
  switch (fn) {
    case 'ai_qna_matching': return ranked('ai_agent_qna', (r) => `${r.question} ${r.answer}`);
    case 'ai_kb_articles_matching': return ranked('knowledge_base_articles', (r) => `${r.title} ${r.excerpt ?? ''} ${r.content}`);
    case 'ai_knowledge_chunks_matching': return ranked('ai_knowledge_chunks', (r) => `${r.title} ${r.content}`);
    case 'ai_knowledge_chunks_nearest': return (db.tables.ai_knowledge_chunks ?? [])
      .filter((r) => Number(r.similarity) > 0)
      .sort((a, b) => Number(b.similarity) - Number(a.similarity));
    default: return null;
  }
}

export function createTurnWorld(options: TurnWorldOptions = {}): TurnWorld {
  const db = createFakeServiceDb();
  db.now = () => NOW;
  const inner = fakeServiceClient(db);
  const at = (i: number) => new Date(Date.parse(NOW) - 60_000 * (40 - i)).toISOString();
  Object.assign(db.tables, {
    workspaces: [{ id: WS, name: 'Northwind', default_locale: 'en', widget_locale: null, ...options.workspace }],
    widget_settings: [{ workspace_id: WS, widget_language: 'auto', ...options.widget }],
    conversations: [{ id: CONVERSATION, workspace_id: WS, status: 'open', channel: 'widget', metadata: {}, assigned_to: null }],
    conversation_messages: (options.history ?? []).map((m, i) => ({
      id: `h-${i}`, conversation_id: CONVERSATION, sender_type: m.from === 'ai' ? 'ai' : 'contact', body: m.body, created_at: at(i),
      metadata: { ...(m.from === 'ai' ? { source: 'ai_agent' } : {}), ...(m.ui_language ? { ui_language: m.ui_language } : {}) },
    })),
    knowledge_base_articles: (options.articles ?? []).map((a) => ({
      id: a.id, workspace_id: WS, slug: a.slug, locale: a.locale, title: a.title, excerpt: '', content: a.content,
      status: 'published', used_by_ai: true, updated_at: NOW,
    })),
    ai_knowledge_chunks: (options.articles ?? []).map((a) => ({
      id: `chunk-${a.id}`, workspace_id: WS, source_type: 'kb_article', source_id: a.id, status: 'active', title: a.title,
      content: a.content, locale: a.locale, source_url: null, metadata: {}, similarity: a.similarity ?? 0, updated_at: NOW,
    })),
    ...options.tables,
  });

  const world: TurnWorld = {
    db,
    trace: [],
    requests: [],
    embedded: [],
    model: options.model ?? (() => 'Here is the answer.'),
    vectors: options.vectors !== false,
    platformLocales: options.platformLocales ?? ['en', 'fa', 'tr'],
    settings: makeSettings({ workspace_id: WS, allowed_locales: ['en', 'fa', 'tr'], handoff_keywords: [], ...options.settings }),
    client: {
      from: (table) => recorded(world, table, inner.from(table) as Record<string, unknown>),
      rpc: (fn, args = {}) => {
        if (fn === 'patch_conversation_metadata') {
          const conversation = db.tables.conversations.find((c) => c.id === args.p_conversation_id);
          if (conversation) conversation.metadata = { ...(conversation.metadata as Row), ...(args.p_patch as Row) };
          const answer = Promise.resolve({ data: conversation?.metadata ?? null, error: null });
          return recorded(world, `rpc ${fn} ${JSON.stringify(args)}`, answer as unknown as Record<string, unknown>);
        }
        const found = searchRpc(db, fn, args);
        if (!found) return recorded(world, `rpc ${fn} ${JSON.stringify(args)}`, inner.rpc(fn, args) as unknown as Record<string, unknown>);
        // An RPC that returns rows is read on as a table is.
        const table = `rpc:${fn}`;
        db.tables[table] = found;
        return recorded(world, `rpc ${fn} ${JSON.stringify(args)}`, inner.from(table) as Record<string, unknown>);
      },
    },
    ai: {},
    embeddings: {
      name: 'openai', model: 'text-embedding-3-small', dimensions: 3,
      embedTexts: async (texts) => {
        world.trace.push({ embed: texts });
        world.embedded.push(texts);
        return texts.map(() => [1, 0, 0]);
      },
    },
    billing: {},
  };
  const answer = (request: ModelRequest) => {
    world.requests.push(request);
    world.trace.push({ model: request });
    const said = world.model(request);
    return {
      model: 'test-model', provider: 'openai', promptTokens: 100, completionTokens: 20, totalTokens: 120, latencyMs: 1,
      ...(typeof said === 'string' ? { text: said } : said),
    };
  };
  world.ai = {
    resolveAIConfig: async () => ({ provider: 'openai', model: 'test-model', apiKey: 'k' }),
    executeAICompletion: async (_c: unknown, _ws: unknown, request: ModelRequest) => answer(request),
    executeAICompletionWithConfig: async (_c: unknown, _ai: unknown, request: ModelRequest) => answer(request),
  };
  world.billing = {
    beginAiRunGuarded: async (_c: unknown, args: Row) => {
      world.trace.push({ run: 'begin', operationKey: args.operationKey, payload: args.payload, entryPoint: args.entryPoint, estimate: args.estimate });
      return { runId: 'run-1', workspaceId: WS, stepSeq: 0 };
    },
    settleAiRun: async () => { world.trace.push({ run: 'settle' }); },
    failAiRun: async (_c: unknown, _r: unknown, reason: string) => { world.trace.push({ run: 'fail', reason }); },
  };
  return world;
}

/** The visitor's message, stored as the widget route stores it, and the turn's input. */
export function visitorSays(world: TurnWorld, body: string, extra: { shownLocale?: string | null; ui_language?: string } = {}) {
  const id = 'v-now';
  world.db.tables.conversation_messages.push({
    id, conversation_id: CONVERSATION, sender_type: 'contact', body, created_at: NOW,
    metadata: extra.ui_language ? { ui_language: extra.ui_language } : {},
  });
  return { workspaceId: WS, conversationId: CONVERSATION, visitorMessageId: id, question: body, shownLocale: extra.shownLocale ?? null };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** The trace as text that is the same on every run. */
export function traceText(world: TurnWorld): string {
  return JSON.stringify(world.trace, null, 1).replace(UUID, '<uuid>');
}
