/* eslint-disable @typescript-eslint/no-explicit-any -- engine stage doubles are intentionally loose. */
/**
 * Engine generation stage when every model of the route failed
 * (AiFailoverError), owner decision 1 (2026-12-16):
 *  - an auto-reply turn hands the visitor to the team (no_ai_provider);
 *  - a suggestion turn (operator-facing) never does: plain failed run, no
 *    commit, no visitor message;
 *  - a turn that went stale during the attempts (operator took over or
 *    replied, newer visitor message) never hands off — same post-generation
 *    freshness checkpoint as a generated answer. The workspace-limit handoff
 *    follows the same checkpoint.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AiFailoverError } from '../../../server/services/ai/failover.js';
import { AiRuntimeError } from '../../../server/services/ai/runtimeClient.js';
import { AiBillingError } from '../../../server/services/ai-billing/errors.js';

const limitHandoffCalls: any[] = [];
const loggedRuns: any[] = [];
let aiError: any;
let postFresh: { fresh: boolean; reason?: string } = { fresh: true };
const freshnessCalls: string[] = [];

vi.mock('../../../server/services/ai/index.js', () => ({
  resolveAIConfig: async () => ({ provider: 'openai', model: 'gpt-6-luna' }),
  executeAICompletionWithConfig: async () => {
    throw aiError;
  },
  executeAICompletion: async () => {
    throw aiError;
  },
}));
vi.mock('../../../server/services/ai-agent/freshness.js', () => ({
  checkGenerationFreshness: async (_c: any, args: any) => {
    freshnessCalls.push(args.checkpoint);
    if (args.checkpoint === 'pre_generation') return { fresh: true, checkpoint: args.checkpoint, reason: null };
    return { ...postFresh, checkpoint: args.checkpoint, reason: postFresh.reason ?? null };
  },
  freshnessMeta: (v: any) => ({ checkpoint: v.checkpoint, fresh: v.fresh, reason: v.reason }),
}));
vi.mock('../../../server/services/ai-agent/limitHandoff.js', async (orig) => {
  const actual = await (orig() as Promise<any>);
  return {
    ...actual,
    runLimitHandoff: async (_c: any, input: any) => {
      limitHandoffCalls.push(input);
      return { committed: true, runId: 'run_lh', messageId: 'msg_lh' };
    },
  };
});
vi.mock('../../../server/services/ai-agent/logs.js', () => ({
  logRun: async (_c: any, row: any) => {
    loggedRuns.push(row);
    return 'run_x';
  },
}));
vi.mock('../../../server/services/ai-agent/responder.js', () => ({
  insertAiMessage: async () => ({ id: 'm1' }),
  deriveAgentDisplay: () => ({ agentName: 'AI', agentLogoUrl: null }),
}));
vi.mock('../../../server/services/ai-agent/handoffState.js', () => ({
  markNeedsHuman: async () => {},
  commitNeedsHuman: async () => ({ ok: true, routingDeferred: false }),
  routeAfterHandoff: async () => {},
}));
vi.mock('../../../server/services/ai-agent/conversationState.js', () => ({
  markHandoffRequested: async () => {},
}));
vi.mock('../../../server/services/ai-agent/workspaceContext.js', () => ({
  loadWorkspaceContext: async () => ({}),
}));

const { runGenerationStage } = await import('../../../server/services/ai-agent/engine/generationStage.js');

function genArgs(canAutoReply = true) {
  return [
    {} as any,
    { workspaceId: 'ws', conversationId: 'c1', visitorMessageId: 'v1', question: 'hi' } as any,
    { settings: { mode: 'auto', answer_guidance: 'balanced' }, runtimeCfg: null, decisionTimeline: [], pageContext: null } as any,
    {
      sb: { from: () => ({}) }, locale: 'en', inputLanguage: 'en', languageMeta: {},
      detectedTopicsMeta: {}, topTopicSlug: null, guidanceMeta: {}, availability: {},
    } as any,
    {} as any,
    { decision: { canAutoReply, canSuggest: false } } as any,
    { sources: [], queryMeta: {} } as any,
    {
      strategy: { confidence: 0.9, decisionType: 'answer', retrievalStrength: 'strong' },
      strategyMeta: {}, pageExact: false, pagePath: false, triggerMeta: {}, workflowMeta: {},
      toolMeta: {}, pageContextMetaRef: {}, routingMeta: {},
    } as any,
  ] as const;
}

const allFailed = () =>
  new AiFailoverError(
    [
      { provider: 'openai', model: 'gpt-6-luna', class: 'model_unavailable', status: 404, ms: 5 },
      { provider: 'openai', model: 'gpt-5.4-nano', class: 'overloaded', status: 503, ms: 5 },
    ],
    new AiRuntimeError('provider_error', 'OpenAI error: overloaded'),
  );

beforeEach(() => {
  limitHandoffCalls.length = 0;
  loggedRuns.length = 0;
  freshnessCalls.length = 0;
  postFresh = { fresh: true };
});

describe('every model failed', () => {
  it('auto-reply turn: hands the visitor to the team and logs the attempted models', async () => {
    aiError = allFailed();
    const r: any = await (runGenerationStage as any)(...genArgs(true));
    expect(r.terminal).toMatchObject({ action: 'handoff', reason: 'all_ai_models_failed_handoff' });
    expect(limitHandoffCalls).toHaveLength(1);
    expect(limitHandoffCalls[0].reason).toBe('no_ai_provider');
    expect(freshnessCalls).toContain('post_generation');
    expect(loggedRuns[0].model).toBe('openai/gpt-6-luna, openai/gpt-5.4-nano');
  });

  it('suggestion turn: no handoff, no visitor message — the failed run only', async () => {
    aiError = allFailed();
    const r: any = await (runGenerationStage as any)(...genArgs(false));
    expect(r.terminal.action).toBe('failed');
    expect(limitHandoffCalls).toHaveLength(0);
    expect(loggedRuns).toHaveLength(1);
    expect(loggedRuns[0]).toMatchObject({ status: 'failed', runType: 'suggestion' });
  });

  it('stale after the attempts (operator took over): skipped, never a handoff', async () => {
    aiError = allFailed();
    postFresh = { fresh: false, reason: 'human_took_over' };
    const r: any = await (runGenerationStage as any)(...genArgs(true));
    expect(r.terminal).toMatchObject({ ran: false, action: 'skipped', reason: 'stale_human_took_over' });
    expect(limitHandoffCalls).toHaveLength(0);
    expect(loggedRuns[0]).toMatchObject({ status: 'skipped', skipReason: 'stale_human_took_over' });
  });
});

describe('workspace credit exhausted', () => {
  it('hands off only while the turn is still fresh', async () => {
    aiError = new AiBillingError('ai_allowance_exhausted', 'AI balance exhausted for this workspace');
    postFresh = { fresh: false, reason: 'superseded' };
    const stale: any = await (runGenerationStage as any)(...genArgs(true));
    expect(stale.terminal.action).toBe('skipped');
    expect(limitHandoffCalls).toHaveLength(0);

    postFresh = { fresh: true };
    const fresh: any = await (runGenerationStage as any)(...genArgs(true));
    expect(fresh.terminal).toMatchObject({ action: 'handoff', reason: 'no_credits' });
    expect(limitHandoffCalls).toHaveLength(1);
  });
});
