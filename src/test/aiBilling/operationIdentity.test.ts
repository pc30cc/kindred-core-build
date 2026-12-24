/* eslint-disable @typescript-eslint/no-explicit-any -- the doubles are intentionally loose. */
/**
 * AI billing: what counts as ONE billable operation.
 *
 * Every press of "AI reply now" is a new answer and every indexing job is new
 * provider work, so each has an operation key of its own. Only a retry of the
 * same press (the same idempotencyKey) carries the same key. A visitor's turn
 * keeps the visitor message as its identity.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const begun: any[] = [];
vi.mock('../../../server/services/ai-billing/runContext.js', () => ({
  beginAiRunGuarded: async (_c: any, args: any) => {
    begun.push(args);
    return { runId: `run-${begun.length}`, stepSeq: 1, mode: 'ENFORCED' };
  },
  settleAiRun: async () => ({ settlementId: 's', charged: 0, replayed: false }),
  failAiRun: async () => undefined,
}));

// The engine's stages are not under test: the turn ends at the decision.
vi.mock('../../../server/services/ai-agent/engine/preflightStage.js', () => ({ runPreflightStage: async () => ({}) }));
vi.mock('../../../server/services/ai-agent/engine/contextStage.js', () => ({ runContextStage: async () => ({}) }));
vi.mock('../../../server/services/ai-agent/engine/automationStage.js', () => ({ runAutomationStage: async () => ({}) }));
vi.mock('../../../server/services/ai-agent/engine/runtimeDecisionStage.js', () => ({
  runRuntimeDecisionStage: async () => ({ terminal: { ran: true, action: 'replied' } }),
}));
vi.mock('../../../server/services/ai/index.js', () => ({
  resolveAIConfig: async () => ({ provider: 'openai', model: 'gpt-test' }),
}));
vi.mock('../../../server/services/ai-agent/coalescing.js', () => ({
  coalesceVisitorBurst: async () => ({ proceed: true }),
  noteVisitorMessage: () => undefined,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const q: any = {};
      for (const m of ['select', 'eq', 'neq', 'gt', 'gte', 'in', 'order', 'limit', 'update', 'upsert']) q[m] = () => q;
      q.then = (ok: any) => ok({ data: [], error: null });
      return q;
    },
  }),
}));

const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../server/services/ai-agent/engine.js');
const { indexSource } = await import('../../../server/services/ai-agent/knowledgeIndex/indexer.js');

const config = {} as any;
const turn = (extra: Record<string, unknown> = {}) => maybeRunAiAssistantAfterVisitorMessage(config, {
  workspaceId: 'ws-1', conversationId: 'conv-1', visitorMessageId: 'msg-1', question: 'hello', ...extra,
});

beforeEach(() => { begun.length = 0; });

describe('a turn', () => {
  it('forced by the operator is an operation per press, the same one for a retry of that press', async () => {
    await turn({ operatorReplyNow: true, operatorRequestId: 'press-1' });
    await turn({ operatorReplyNow: true, operatorRequestId: 'press-2' });
    await turn({ operatorReplyNow: true, operatorRequestId: 'press-1' });
    const [one, two, again] = begun;
    expect(one.operationKey).not.toBe(two.operationKey);
    expect(one.payload).not.toEqual(two.payload);
    expect(again.operationKey).toBe(one.operationKey);
    expect(again.payload).toEqual(one.payload);
    expect(one.entryPoint).toBe('agent_reply_now');
  });

  it('forced without a request id is always a new operation', async () => {
    await turn({ operatorReplyNow: true });
    await turn({ operatorReplyNow: true });
    expect(new Set(begun.map((b) => b.operationKey)).size).toBe(2);
  });

  it('started by a visitor keeps the visitor message as its identity', async () => {
    await turn({ operatorRequestId: 'ignored' });
    await turn();
    expect(begun.map((b) => b.operationKey)).toEqual(['agent_turn:conv-1:msg-1', 'agent_turn:conv-1:msg-1']);
    expect(begun[0].payload).toEqual(begun[1].payload);
  });
});

describe('an indexing job', () => {
  it('is an operation of its own, also twice within the hour on one source', async () => {
    const embedder = { name: 'openai', model: 'embed-test', dimensions: 2, embedTexts: async (t: string[]) => t.map(() => [0.1, 0.2]) } as any;
    const job = (content: string) => indexSource(config, {
      workspaceId: 'ws-1', sourceType: 'kb_article', sourceId: 'art-1', chunks: [{ index: 0, content } as any],
    }, embedder);
    await job('first text');
    await job('second text');
    expect(begun).toHaveLength(2);
    expect(begun[0].operationKey).not.toBe(begun[1].operationKey);
    expect(begun[0].payload).not.toEqual(begun[1].payload);
    expect(begun[0].operationKey).toContain('kb_article:art-1');
  });
});
