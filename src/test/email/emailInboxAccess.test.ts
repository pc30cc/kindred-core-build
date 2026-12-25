// @vitest-environment node
/**
 * The connected mailbox is an owner/admin section, as in the panel and in
 * every app: each `/api/email-inbox` route answers the workspace's owner and
 * admins, and 403 to every other member, before the mailbox is touched.
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const THREAD = '7a1b7c57-8c7a-4a63-9f0b-0d7b8f6f1a11';
const state = vi.hoisted(() => ({ role: 'owner', served: [] as string[] }));

vi.mock('../../../server/services/auth/sessions.js', () => ({
  validateSessionToken: async () => ({ userId: 'member-1' }),
  renewMobileSessionIfDue: async () => {},
  verifyOriginForMutation: () => true,
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => false }));
vi.mock('../../../server/services/billing/locks/state.js', () => ({ resolveLockState: async () => null }));
vi.mock('../../../server/services/billing/locks/predicates.js', () => ({ isMemberLocked: () => false }));
vi.mock('../../../server/services/billing/planStops.js', () => ({ storageUploadAllowed: async () => true }));
vi.mock('../../../server/middleware/featureGating.js', () => ({ enforceModule: async () => true }));
vi.mock('../../../server/supabase.js', () => {
  const member: Record<string, unknown> = {};
  for (const m of ['select', 'eq']) member[m] = () => member;
  member.maybeSingle = async () => ({ data: { role: state.role, suspended_at: null }, error: null });
  return { getServiceClient: () => ({ from: () => member }) };
});
vi.mock('../../../server/services/email/inbox.js', () => {
  const serve = (name: string, value: unknown) => async () => {
    state.served.push(name);
    return value;
  };
  return {
    EmailInboxError: class extends Error {},
    listMailboxes: serve('mailboxes', []),
    listFolders: serve('folders', []),
    listThreads: serve('threads', { threads: [], nextBefore: null, syncing: false }),
    getThread: serve('thread', { thread: {}, messages: [] }),
    listChanges: serve('changes', { historyId: null, threadIds: [], contentThreadIds: [], reset: true }),
    setThreadRead: serve('read', undefined),
    setThreadStarred: serve('star', undefined),
    getAttachmentFile: serve('file', { data: Buffer.from('x'), filename: 'x', contentType: 'text/plain' }),
    stageComposeAttachment: serve('stage', {}),
    composeReply: serve('send', { messageId: 'm' }),
    sendLiveGmail: serve('send', { messageId: 'm' }),
    isLiveInbox: async () => false,
  };
});

const { emailInboxRouter } = await import('../../../server/routes/emailInbox.js');

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: ServerConfig }).serverConfig = {} as ServerConfig;
  next();
});
app.use(express.json());
app.use('/api/email-inbox', emailInboxRouter);

const base = `/api/email-inbox/${WS}`;
const routes: Array<[string, () => request.Test]> = [
  ['mailboxes', () => request(app).get(`${base}/mailboxes`)],
  ['folders', () => request(app).get(`${base}/folders`)],
  ['threads', () => request(app).get(`${base}/threads`)],
  ['thread', () => request(app).get(`${base}/threads/${THREAD}`)],
  ['changes', () => request(app).get(`${base}/changes?since=1`)],
  ['read', () => request(app).post(`${base}/threads/${THREAD}/read`).send({ is_read: true })],
  ['star', () => request(app).post(`${base}/threads/${THREAD}/star`).send({ starred: true })],
  ['file', () => request(app).get(`${base}/attachments/${THREAD}/file`)],
  ['stage', () => request(app).post(`${base}/attachments?filename=a.txt`).set('Content-Type', 'text/plain').send('x')],
  ['send', () => request(app).post(`${base}/send`).send({ to: ['a@example.com'], subject: 's', text_body: 'b' })],
];

beforeEach(() => {
  state.served = [];
});

describe('the connected mailbox', () => {
  it('has no route this list leaves out', () => {
    const stack = (emailInboxRouter as unknown as { stack: Array<{ route?: unknown }> }).stack;
    expect(stack.filter((layer) => layer.route)).toHaveLength(routes.length);
  });

  it.each(routes)('%s answers the owner and an admin', async (name, call) => {
    for (const role of ['owner', 'admin']) {
      state.role = role;
      state.served = [];
      const res = await call().set('Authorization', 'Bearer session');
      expect(res.status, role).toBe(200);
      expect(state.served).toEqual([name]);
    }
  });

  it.each(routes)('%s is refused to every other member', async (_name, call) => {
    for (const role of ['agent', 'team_lead', 'support_agent', 'sales_agent', 'marketing_manager', 'analyst', 'developer', 'billing', 'viewer']) {
      state.role = role;
      const res = await call().set('Authorization', 'Bearer session');
      expect(res.status, role).toBe(403);
    }
    expect(state.served).toEqual([]);
  });
});
