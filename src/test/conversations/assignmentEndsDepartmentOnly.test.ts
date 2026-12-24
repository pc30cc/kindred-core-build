// @vitest-environment node
/**
 * A chat transferred to a department stays inside it "until the thread ends
 * or someone gives it to a person" (docs/operations/CHAT_ROUTING.md): the
 * shared announcement of a hand-made assignment ends it, so the panel's
 * transfer and the apps' PATCH end it alike, before the caller answers.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  metadata: {} as Record<string, unknown>,
  readFails: false,
  patches: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        insert: async () => ({ data: null, error: null }),
        maybeSingle: async () => (state.readFails
          ? { data: null, error: { message: 'timeout' } }
          : { data: { metadata: state.metadata }, error: null }),
        then: (resolve: (v: unknown) => void) => resolve({ data: [], error: null }),
      };
      return builder;
    },
    rpc: async (name: string, args: { p_patch: Record<string, unknown> }) => {
      if (name === 'patch_conversation_metadata') state.patches.push(args.p_patch);
      return { data: true, error: null };
    },
  }),
}));
vi.mock('../../../server/services/conversationEvents.js', () => ({ recordAuditAndEvent: async () => undefined }));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => undefined }));
vi.mock('../../../server/services/push/index.js', () => ({ notifyAssignment: async () => undefined }));
vi.mock('../../../server/services/ai-agent/handoffState.js', () => ({ markHumanTakeover: async () => undefined }));
vi.mock('../../../server/services/chatRouting.js', () => ({ rerouteConversation: async () => undefined }));

const { announceManualAssignment } = await import('../../../server/services/conversationAssignment.js');
const announce = (to: string | null) => announceManualAssignment({} as never, {
  workspaceId: 'ws', conversationId: 'c', actorId: 'lead', from: 'sara', to,
});

beforeEach(() => {
  state.metadata = { department_id: 'sales', routing_department_only: true };
  state.readFails = false;
  state.patches = [];
});

describe('a department transfer, once a person has the chat', () => {
  it('ends when the chat is given to a person', async () => {
    await announce('reza');
    expect(state.patches).toEqual([{ routing_department_only: null }]);
  });

  it('ends also when it cannot be read whether there was one', async () => {
    state.readFails = true;
    await announce('reza');
    expect(state.patches).toEqual([{ routing_department_only: null }]);
  });

  it('holds when the chat is given to nobody', async () => {
    await announce(null);
    expect(state.patches).toEqual([]);
  });

  it('writes nothing on a chat that was in no such transfer', async () => {
    state.metadata = { department_id: 'sales' };
    await announce('reza');
    expect(state.patches).toEqual([]);
  });
});
