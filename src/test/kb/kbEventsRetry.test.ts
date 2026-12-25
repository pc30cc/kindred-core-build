/**
 * When the knowledge outbox comes back to a workspace whose index is not
 * complete (knowledgeIndex/kbEvents.ts): the rest of an embedding budget is
 * gone on with an hour later, a provider that keeps failing is asked less and
 * less often, never given up, and a used-up AI credit is waited for without
 * spending an attempt.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
let rebuild: Record<string, unknown> = {};
let workspace = 0;

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'claim_kb_change_events') {
        return { data: [{ id: 'e1', workspace_id: `ws-${workspace}`, event_type: 'updated', attempts: 0, claim_token: 'tok', claim_expires_at: 'later' }], error: null };
      }
      rpcCalls.push({ name, args });
      return { data: 1, error: null };
    },
  }),
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({ checkModuleAccess: async () => ({ allowed: true }) }));
vi.mock('../../../server/services/ai-agent/platformGuards.js', () => ({ assertAiAgentPlatformEnabledForWorkspace: async () => ({ ok: true }) }));
vi.mock('../../../server/services/ai-agent/knowledgeIndex/sync.js', () => ({ rebuildWorkspaceIndex: async () => rebuild }));

const { drainKnowledgeBaseChangeEvents } = await import('../../../server/services/ai-agent/knowledgeIndex/kbEvents.js');
const drain = async () => {
  rpcCalls.length = 0;
  await drainKnowledgeBaseChangeEvents({} as never, { workerId: 'w' });
  return rpcCalls.map((c) => ({ name: c.name, code: c.args._error_code, wait: c.args._retry_seconds }));
};

const DONE = { ok: true, terminalState: 'completed', embeddingFailures: 0, embeddingsPending: 0 };
const PROVIDER_DOWN = { ok: false, terminalState: 'deferred_provider_unavailable', embeddingFailures: 2, embeddingsPending: 0 };

describe('an event whose workspace is not wholly embedded', () => {
  beforeEach(() => { workspace += 1; });

  it('is done when every chunk has its vector', async () => {
    rebuild = DONE;
    expect(await drain()).toEqual([{ name: 'complete_kb_change_events', code: undefined, wait: undefined }]);
  });

  it('comes back in an hour for what the budget left out', async () => {
    rebuild = { ...DONE, embeddingsPending: 40 };
    expect(await drain()).toEqual([{ name: 'defer_kb_change_events', code: 'ai_embedding_budget_used', wait: 3600 }]);
  });

  it('waits six hours for AI credit, every time, and spends no attempt on it', async () => {
    rebuild = { ok: false, terminalState: 'deferred_ai_credit', errorCode: 'embedding_failed', embeddingFailures: 0, embeddingsPending: 3 };
    for (let i = 0; i < 2; i++) {
      expect(await drain()).toEqual([{ name: 'defer_kb_change_events', code: 'ai_credit_exhausted', wait: 21600 }]);
    }
  });

  it('waits twice as long after each pass the provider failed, six hours at most, and starts over once one succeeds', async () => {
    rebuild = PROVIDER_DOWN;
    const waits: unknown[] = [];
    for (let i = 0; i < 7; i++) {
      const [call] = await drain();
      expect(call).toMatchObject({ name: 'defer_kb_change_events', code: 'ai_provider_unavailable' });
      waits.push(call.wait);
    }
    expect(waits).toEqual([900, 1800, 3600, 7200, 14400, 21600, 21600]);
    rebuild = DONE;
    await drain();
    rebuild = PROVIDER_DOWN;
    expect((await drain())[0].wait).toBe(900);
  });
});
