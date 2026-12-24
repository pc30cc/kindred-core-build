/**
 * "Send & wait" / "Send & resolve" when the database function cannot be
 * called: the steps that stand in for it keep its guards. The conversation
 * moves only once it is known that the customer has not written again, so a
 * read that failed leaves it open.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { message: string } | null };

let anchor: Answer;
let newer: Answer;
let updates: Row[];

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'function not found' } }),
    from: (table: string) => {
      let patch: Row | null = null;
      const b = {
        select: () => b,
        update: (p: Row) => { patch = p; return b; },
        eq: () => b, in: () => b, gt: () => b,
        limit: async () => newer,
        maybeSingle: async (): Promise<Answer> => {
          if (table === 'conversation_messages') return anchor;
          if (!patch) return { data: { id: 'c1', status: 'open' }, error: null };
          updates.push(patch);
          return { data: { id: 'c1' }, error: null };
        },
      };
      return b;
    },
  }),
}));
vi.mock('../../../server/services/conversationEvents.js', () => ({ recordAuditAndEvent: async () => {} }));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => {} }));

const { applyPostSendAction } = await import('../../../server/services/conversationPostSend.js');
const wait = () => applyPostSendAction({} as Parameters<typeof applyPostSendAction>[0], {
  workspaceId: 'ws1', conversationId: 'c1', actorId: 'agent1', messageId: 'm1', action: 'wait_for_customer',
});

beforeEach(() => {
  anchor = { data: { created_at: '2026-01-01T10:00:00Z' }, error: null };
  newer = { data: [], error: null };
  updates = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('the status after a reply, without the database function', () => {
  it('moves when nothing newer came', async () => {
    expect(await wait()).toMatchObject({ changed: true, status: 'pending' });
    expect(updates).toHaveLength(1);
  });

  it('stays when the customer wrote again', async () => {
    newer = { data: [{ id: 'v1' }], error: null };
    expect(await wait()).toEqual({ changed: false, blocked: 'customer_replied' });
    expect(updates).toEqual([]);
  });

  it.each([
    ['the reply', () => { anchor = { data: null, error: { message: 'connection reset' } }; }],
    ['the newer messages', () => { newer = { data: null, error: { message: 'connection reset' } }; }],
  ])('stays when %s could not be read', async (_what, fail) => {
    fail();
    expect(await wait()).toEqual({ changed: false, blocked: 'rpc_error' });
    expect(updates).toEqual([]);
  });
});
