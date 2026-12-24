// @vitest-environment node
/**
 * GET /api/team-chat/thread, page by page: the newest messages, and with the
 * cursor the answer carries (`older`), the page before, down to the first
 * message of the two members. Every message once, none of anyone else.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFakeDb, type FakeDb } from './teamCallTestDb';

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => h.db }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async (req: { headers: Record<string, string | undefined> }) => ({ userId: req.headers['x-test-user'] }),
  serverConfigOf: () => ({}),
}));
vi.mock('../../../server/services/push/index.js', () => ({ notifyTeamMessage: async () => {} }));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishTeamEvent: async () => {} }));

const { teamChatRouter } = await import('../../../server/routes/teamChat.js');

const WS = '11111111-1111-4111-8111-111111111111';
const [ANA, BEN, EVE] = ['2', '3', '4'].map((d) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const app = express().use('/t', teamChatRouter);
const thread = (query: Record<string, string>) => request(app).get('/t/thread').set('x-test-user', ANA).query({ workspace_id: WS, peer_id: BEN, ...query });

beforeEach(() => {
  h.db = createFakeDb();
  // Seven messages, three of them written in one moment; and one of another pair.
  const at = (n: number) => `2026-11-06T18:00:0${n > 2 && n < 6 ? 3 : n}.000001+00:00`;
  h.db.tables.team_messages = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
    id: uuid(n), workspace_id: WS, body: `m${n}`, created_at: at(n), read_at: null,
    sender_id: n % 2 ? ANA : BEN, recipient_id: n % 2 ? BEN : ANA, attachment_id: null, call_session_id: null,
  }));
  h.db.tables.team_messages.push({
    id: uuid(9), workspace_id: WS, body: 'not yours', created_at: at(1), read_at: null,
    sender_id: EVE, recipient_id: BEN, attachment_id: null, call_session_id: null,
  });
});

describe('GET /thread', () => {
  it('reads back to the first message, each one once and in order', async () => {
    const pages: string[][] = [];
    let cursor: Record<string, string> | null = {};
    while (cursor && pages.length < 9) {
      const res = await thread({ limit: '2', ...cursor });
      expect(res.status).toBe(200);
      pages.push(res.body.messages.map((m: { body: string }) => m.body));
      cursor = res.body.older;
    }
    expect(pages).toEqual([['m6', 'm7'], ['m4', 'm5'], ['m2', 'm3'], ['m1']]);
  });

  it('says there is nothing older when the page holds the whole thread', async () => {
    const res = await thread({});
    expect(res.body.messages).toHaveLength(7);
    expect(res.body.older).toBeNull();
    expect((await thread({ limit: '7' })).body.older).toBeNull();
  });

  it('refuses a cursor it did not give', async () => {
    for (const q of [{ before: 'yesterday', before_id: uuid(1) }, { before: '2026-11-06T18:00:01Z', before_id: 'x),id.neq.(y' }, { before: '2026-11-06T18:00:01Z' }]) {
      expect((await thread(q as Record<string, string>)).status).toBe(400);
    }
  });
});
