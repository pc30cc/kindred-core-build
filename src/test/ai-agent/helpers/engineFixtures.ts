/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * Phase 1 characterization tests — shared fixture builders for AI Agent
 * engine tests.
 *
 * IMPORTANT: this file must never call `vi.mock()` itself. It only exports
 * plain factory functions that produce default data shapes matching the
 * real interfaces in server/services/ai-agent/*. Each test file wires its
 * own `vi.mock()` calls (per this repo's existing convention, see
 * src/test/security/aiCreditOrdering.test.ts) and may use these factories
 * inside its mock implementations.
 */

export function makeSettings(overrides: Record<string, any> = {}): any {
  return {
    id: 'settings-1',
    workspace_id: 'ws-1',
    enabled: true,
    agent_name: 'AI Assistant',
    agent_logo_url: null,
    business_description: null,
    answer_guidance: 'balanced',
    mode: 'auto_reply_always',
    answer_only_from_kb: false,
    welcome_message: null,
    fallback_message: "I'm not sure about that yet. I'll connect you with a human agent.",
    handoff_keywords: ['human', 'agent', 'operator'],
    max_replies_per_conversation: 3,
    max_replies_per_hour: 20,
    allowed_locales: ['en'],
    show_sources_to_operator: true,
    show_sources_to_visitor: false,
    handoff_on_low_confidence: true,
    handoff_on_human_request: true,
    handoff_when_no_kb_match: true,
    confidence_threshold: 0.55,
    instructions: {},
    metadata: {},
    ai_intro_enabled: true,
    intro_message: null,
    intro_message_localized: {},
    handoff_message_localized: {},
    handoff_prechat_message_localized: {},
    fallback_behavior: 'handoff',
    stop_on_handoff: true,
    pause_auto_reply_after_human_reply: true,
    allow_suggestions_after_takeover: true,
    keep_in_automated_until_handoff: true,
    escalation_style: 'balanced',
    allow_clarifying_questions: true,
    max_clarification_attempts: 1,
    allow_answer_with_caveat: true,
    learning_enabled: true,
    auto_create_learning_candidates: true,
    require_approval_for_learning: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function makeConversationState(overrides: Record<string, any> = {}): any {
  return {
    exists: true,
    status: 'open',
    assignedTo: null,
    hasHumanAgentReplied: false,
    isAssignedToHuman: false,
    lastHumanReplyAt: null,
    lastVisitorMessageAt: '2026-01-01T00:00:00.000Z',
    aiRepliesCountInConversation: 0,
    aiRepliesInLastHour: 0,
    pendingHandoffRequested: false,
    aiState: null,
    managedByAi: false,
    humanTakeoverAt: null,
    _metadata: {},
    ...overrides,
  };
}

export function makeAvailability(overrides: Record<string, any> = {}) {
  return {
    state: 'online',
    reason: 'operators_online',
    source: 'widget_resolver',
    ...overrides,
  };
}

export function makeHybridResult(overrides: Record<string, any> = {}) {
  return {
    sources: [],
    vectorUsed: true,
    keywordUsed: true,
    hybridUsed: true,
    fallbackReason: undefined,
    embeddingProvider: 'openai',
    embeddingModel: 'text-embedding-3-small',
    retrievalResultsCount: 0,
    topics: [],
    pageContextDebug: undefined,
    excludedSummary: undefined,
    retrievalDebug: undefined,
    ...overrides,
  };
}

export function makeHybridSource(overrides: Record<string, any> = {}) {
  return {
    id: 'chunk-1',
    kind: 'kb_article',
    source_type: 'kb_article',
    source_id: 'kb-1',
    title: 'How to reset your password',
    content: 'Go to settings and click reset password.',
    excerpt: 'Go to settings and click reset password.',
    locale: 'en',
    source_url: null,
    slug: 'reset-password',
    score: 0.9,
    keyword_score: 0.9,
    vector_score: 0.9,
    final_score: 0.9,
    topic_boost: 0,
    url_boost: 0,
    locale_bonus: 0,
    source_priority: 0.85,
    metadata: {},
    ...overrides,
  };
}

export function makeRetrievedSource(overrides: Record<string, any> = {}) {
  return {
    kind: 'kb_article',
    id: 'kb-legacy-1',
    title: 'Legacy KB match',
    excerpt: 'Legacy keyword match content.',
    content: 'Legacy keyword match content.',
    slug: 'legacy-kb-match',
    locale: 'en',
    score: 0.6,
    ...overrides,
  };
}

export function makeAIResponse(overrides: Record<string, any> = {}) {
  return {
    text: 'Here is the answer to your question.',
    model: 'gpt-4o-mini',
    provider: 'openai',
    promptTokens: 100,
    completionTokens: 20,
    totalTokens: 120,
    latencyMs: 250,
    ...overrides,
  };
}

export function makeStrategyDecision(overrides: Record<string, any> = {}) {
  return {
    decisionType: 'answer',
    reason: 'strong_match',
    retrievalStrength: 'strong',
    topScore: 0.9,
    confidence: 0.9,
    sourceTypesUsed: ['kb_article'],
    handoffRequired: false,
    ...overrides,
  };
}

export function makeBuiltQuery(overrides: Record<string, any> = {}) {
  return {
    retrievalQuery: 'how do I reset my password',
    expandedQuery: 'how do I reset my password',
    originalMessage: 'how do I reset my password',
    contextMessagesUsed: 0,
    topics: [],
    addedTerms: [],
    followUpDetected: false,
    previousAiAskedClarification: false,
    ...overrides,
  };
}

export const DEFAULT_WORKSPACE_ID = 'ws-1';
export const DEFAULT_CONVERSATION_ID = 'conv-1';
export const DEFAULT_VISITOR_MESSAGE_ID = 'vmsg-1';

/**
 * Minimal, honest fake Supabase client for the handful of direct `sb.from()`
 * calls engine.ts itself makes (workspace locale lookup, suggestion dedupe
 * check/insert, prechat settings lookup for offline handoff copy). Only
 * supports the operations actually used by those call sites — not a general
 * Supabase replacement. Tables not seeded return empty results rather than
 * throwing, matching real Supabase behavior for a missing row.
 */
export function makeFakeSupabase(seed: Record<string, any[]> = {}) {
  const store: Record<string, any[]> = { ...seed };
  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let mode: 'select' | 'insert' | 'update' = 'select';
    let insertedRow: any = null;
    let updatePatch: any = null;
    let window: [number, number] | null = null;
    const builder: any = {
      select: () => builder,
      eq: (col: string, val: any) => {
        // An array column is compared with the text PostgreSQL writes it as.
        const text = (v: unknown) => (Array.isArray(v) ? `{${v.map((x) => JSON.stringify(x)).join(',')}}` : v);
        filters.push((r) => text(r?.[col]) === val);
        return builder;
      },
      is: (col: string, val: unknown) => {
        filters.push((r) => (r?.[col] ?? null) === val);
        return builder;
      },
      neq: (col: string, val: unknown) => {
        filters.push((r) => r?.[col] !== val);
        return builder;
      },
      gt: (col: string, val: string) => {
        filters.push((r) => r?.[col] > val);
        return builder;
      },
      gte: (col: string, val: string) => {
        filters.push((r) => r?.[col] >= val);
        return builder;
      },
      order: () => builder,
      limit: () => builder,
      // A real window (unlike limit()/order() above): readers that page until
      // an empty page (server/lib/pagedRows.ts) must reach one.
      range: (from: number, to: number) => { window = [from, to]; return builder; },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r?.[col]));
        return builder;
      },
      not: (col: string, op: string, val: any) => {
        if (op === 'is' && val === null) {
          filters.push((r) => r?.[col] !== null && r?.[col] !== undefined);
        }
        return builder;
      },
      // jsonb containment, the value given as an object or as JSON text.
      contains: (col: string, val: string | unknown[] | Record<string, unknown>) => {
        const want = typeof val === 'string' ? JSON.parse(val) : val;
        filters.push((r) => (Array.isArray(want)
          ? want.every((w) => (r?.[col] ?? []).includes(w))
          : Object.entries(want).every(([k, v]) => r?.[col]?.[k] === v)));
        return builder;
      },
      // Not evaluated: a caller that depends on it needs a real database test.
      or: () => builder,
      insert: (payload: any) => {
        mode = 'insert';
        const row = { id: `${table}-${(store[table]?.length || 0) + 1}`, ...payload };
        store[table] = [...(store[table] || []), row];
        insertedRow = row;
        return builder;
      },
      update: (patch: any) => {
        mode = 'update';
        updatePatch = patch;
        return builder;
      },
      maybeSingle: async () => {
        if (mode === 'insert') return { data: insertedRow, error: null };
        if (mode === 'update') {
          const rows = store[table] || [];
          const target = rows.find((r) => filters.every((f) => f(r)));
          if (target) Object.assign(target, updatePatch);
          return { data: target ?? null, error: null };
        }
        const rows = store[table] || [];
        const found = rows.find((r) => filters.every((f) => f(r))) ?? null;
        return { data: found, error: null };
      },
      single: async () => {
        if (mode === 'insert') return { data: insertedRow, error: null };
        const rows = store[table] || [];
        const found = rows.find((r) => filters.every((f) => f(r))) ?? null;
        if (!found) return { data: null, error: { message: `${table}: not found` } };
        return { data: found, error: null };
      },
      then: (resolve: any) => {
        // Support bare `await sb.from(t).select().eq(...)` (list form, no
        // maybeSingle/single) — used rarely by direct engine.ts callers.
        if (mode === 'update') {
          const rows = store[table] || [];
          for (const r of rows) if (filters.every((f) => f(r))) Object.assign(r, updatePatch);
          return resolve({ data: rows, error: null });
        }
        const rows = store[table] || [];
        const found = rows.filter((r) => filters.every((f) => f(r)));
        return resolve({ data: window ? found.slice(window[0], window[1] + 1) : found, error: null });
      },
    };
    return builder;
  }
  // Support Intelligence vNext (migration 057): conversation metadata is
  // patched server-side instead of read-modify-written in JS. The fake
  // mirrors that contract so engine dedupe logic that re-reads
  // `conversations.metadata` still observes handoff state in tests.
  async function rpc(fn: string, args: any = {}) {
    const rows = store['conversations'] || [];
    const conv = rows.find((r) => r?.id === args?.p_conversation_id
      && (!args?.p_workspace_id || r?.workspace_id === args.p_workspace_id));
    if (fn === 'patch_conversation_metadata') {
      if (!conv) return { data: null, error: null };
      conv.metadata = { ...(conv.metadata || {}), ...(args.p_patch || {}) };
      return { data: conv.metadata, error: null };
    }
    if (fn === 'patch_conversation_ai_memory') {
      if (!conv) return { data: null, error: null };
      const current = (conv.metadata || {}).ai_memory || {};
      const rev = Number(current.rev) || 0;
      if (args.p_expected_rev != null && rev !== Number(args.p_expected_rev)) {
        return { data: { conflict: true, rev, memory: current }, error: null };
      }
      const next = { ...(args.p_memory || {}), rev: rev + 1 };
      conv.metadata = { ...(conv.metadata || {}), ai_memory: next };
      return { data: { conflict: false, rev: rev + 1, memory: next }, error: null };
    }
    if (fn === 'patch_conversation_runtime_flags') {
      // Mirrors migration 058: an atomic server-side merge of the AI runtime
      // flags that never replaces the whole metadata document.
      if (!conv) return { data: null, error: null };
      const meta = { ...(conv.metadata || {}) } as any;
      const patch = args.p_patch || {};
      if (patch.greeting_sent) meta.ai_greeting_sent = true;
      if (patch.handoff_sent) meta.ai_handoff_sent = true;
      const push = (key: string, val: any) => {
        if (!val) return;
        const arr: any[] = Array.isArray(meta[key]) ? [...meta[key]] : [];
        if (!arr.includes(val)) arr.push(val);
        meta[key] = arr;
      };
      push('ai_trigger_executed_ids', patch.append_trigger_id);
      push('ai_workflow_planned_ids', patch.append_workflow_id);
      push('ai_routing_executed_rule_ids', patch.append_routing_rule_id);
      if (patch.touch !== false) meta.ai_last_runtime_action_at = new Date().toISOString();
      conv.metadata = meta;
      return { data: meta, error: null };
    }
    return { data: null, error: null };
  }
  return {
    from,
    auth: { getUser: async () => ({ data: { user: null }, error: new Error('not used') }) },
    rpc,
    __store: store,
  };
}

