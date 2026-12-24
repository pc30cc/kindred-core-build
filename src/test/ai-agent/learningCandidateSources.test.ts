/**
 * What the learning generator reads (server/services/ai-agent/learning/
 * generator.ts): the turns of real visitors the assistant could not answer.
 * A question the team tried in the Playground and a conversation marked as
 * spam (itself, or its contact) never become candidates.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase } from './helpers/engineFixtures.js';

const WS = 'ws-learn';
let fakeSb: ReturnType<typeof makeFakeSupabase>;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));

const { generatePendingCandidates } = await import('../../../server/services/ai-agent/learning/generator.js');
const CONFIG = { supabaseUrl: 'x', supabaseServiceRoleKey: 'z' } as never;

const run = (id: string, over: Record<string, unknown>) => ({
  id, workspace_id: WS, status: 'handoff', run_type: 'handoff', confidence: 0, metadata: {}, conversation_id: null,
  visitor_message_id: null, created_at: new Date().toISOString(), ...over,
});
const questions = () => ((fakeSb.__store.ai_agent_learning_candidates || []) as Array<{ question_text: string }>)
  .map((c) => c.question_text).sort();

beforeEach(() => {
  fakeSb = makeFakeSupabase({
    contacts: [{ id: 'c-spam', is_spam: true }, { id: 'c-ok', is_spam: false }],
    conversations: [
      { id: 'conv-ok', workspace_id: WS, is_spam: false, contact_id: 'c-ok' },
      { id: 'conv-spam', workspace_id: WS, is_spam: true, contact_id: 'c-ok' },
      { id: 'conv-spam-contact', workspace_id: WS, is_spam: false, contact_id: 'c-spam' },
    ],
  });
});

describe('the learning generator', () => {
  it("leaves the team's Playground tests out of the scan", async () => {
    fakeSb.__store.ai_agent_runs = [
      run('r1', { run_type: 'playground', input_text: 'What are the shipping times to Canada?' }),
      run('r2', { conversation_id: 'conv-ok', input_text: 'Do you deliver to Norway by plane?' }),
    ];
    const result = await generatePendingCandidates(CONFIG, { workspaceId: WS });
    expect(result).toMatchObject({ scanned: 1, created: 1 });
    expect(questions()).toEqual(['Do you deliver to Norway by plane?']);
  });

  it('skips spam conversations and conversations of a spam contact', async () => {
    fakeSb.__store.ai_agent_runs = [
      run('r1', { conversation_id: 'conv-spam', input_text: 'Buy cheap followers for your page today?' }),
      run('r2', { conversation_id: 'conv-spam-contact', input_text: 'Do you want a better ranking for the shop?' }),
      run('r3', { conversation_id: 'conv-ok', input_text: 'Do you deliver to Norway by plane?' }),
    ];
    const result = await generatePendingCandidates(CONFIG, { workspaceId: WS });
    expect(result).toMatchObject({ scanned: 3, created: 1, skipped: 2 });
    expect(questions()).toEqual(['Do you deliver to Norway by plane?']);
  });
});
