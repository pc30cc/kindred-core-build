// @vitest-environment node
/**
 * The role "viewer" is offered to owners as "read-only access"
 * (shared/readOnlyRole.ts): it reads the workspace's records and changes none,
 * and makes the workspace call no outside service. Every other staff role
 * keeps what it had.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb.js';

const WS = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const REPLY = '33333333-3333-4333-8333-333333333333';
const CONNECTION = '44444444-4444-4444-8444-444444444444';
const TEST_CASE = '55555555-5555-4555-8555-555555555555';

const h = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, outsideCalls: 0 }));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(h.db) }));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => false }));
vi.mock('../../../server/services/billing/locks/state.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/billing/locks/state.js')>()),
  resolveLockState: async () => ({ enabled: false }),
}));
vi.mock('../../../server/services/billing/locks/predicates.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/billing/locks/predicates.js')>()),
  isMemberLocked: () => false,
}));
vi.mock('../../../server/services/auth/sessions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async (_c: unknown, token: string) => ({ sessionId: 's', userId: token, email: 'member@example.com' }),
  renewMobileSessionIfDue: async () => {},
  verifyOriginForMutation: () => true,
}));
vi.mock('../../../server/services/billing/contactsLimit.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/billing/contactsLimit.js')>()),
  enforceMaxContactsCreate: async () => true,
  assertContactsBatchFits: async () => true,
}));
vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/middleware/featureGating.js')>()),
  clearEntitlementCache: () => {},
  checkEntitlementFromDB: async () => ({ allowed: true }),
  enforceModule: async () => true,
  requireModule: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../server/services/commerce/pairing.js', () => ({
  runCapabilityHandshake: async () => { h.outsideCalls += 1; },
}));
vi.mock('../../../server/services/ai-agent/testHarness.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/testHarness.js')>()),
  runDryRunTest: async () => { h.outsideCalls += 1; return { status: 'failed' }; },
}));

const { contactsRouter } = await import('../../../server/routes/contacts.js');
const { cannedResponsesRouter } = await import('../../../server/routes/cannedResponses.js');
const { commerceConnectionsRouter } = await import('../../../server/routes/commerce/connections.js');
const { internalQaRouter } = await import('../../../server/routes/ai-agent/internalQa.js');
const { knowledgeRouter } = await import('../../../server/routes/ai-agent/knowledge.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as { serverConfig?: unknown }).serverConfig = {}; next(); });
app.use('/api/contacts', contactsRouter);
app.use('/api/canned-responses', cannedResponsesRouter);
app.use('/api/workspaces', commerceConnectionsRouter);
app.use('/api/ai-agent', internalQaRouter);
app.use('/api/ai-agent', knowledgeRouter);

type Method = 'post' | 'patch' | 'delete';
const send = (role: string, method: Method, path: string, body?: object) =>
  request(app)[method](path).set('Authorization', `Bearer ${role}`).send(body);

const CONTACT_WRITES: Array<[string, Method, string, object?]> = [
  ['create a contact', 'post', '/api/contacts', { workspace_id: WS, name: 'New' }],
  ['import contacts', 'post', '/api/contacts/bulk', { workspace_id: WS, contacts: [{ name: 'New' }] }],
  ['edit a contact', 'patch', `/api/contacts/${CONTACT}`, { name: 'Other' }],
  ['delete a contact', 'delete', `/api/contacts/${CONTACT}`],
  ['delete a list of contacts', 'post', '/api/contacts/bulk-delete', { ids: [CONTACT] }],
];
const CANNED = { workspace_id: WS, locale: 'en', shortcut: 'hi', title: 'Hi', body: 'Hello' };
const OTHER_WRITES: Array<[string, Method, string, object?]> = [
  ['add a canned response', 'post', '/api/canned-responses', CANNED],
  ['edit a canned response of their own', 'patch', `/api/canned-responses/${REPLY}`, { workspace_id: WS, title: 'Other' }],
  ['delete a canned response of their own', 'delete', `/api/canned-responses/${REPLY}?workspace_id=${WS}`],
  ['count a canned response as used', 'post', `/api/canned-responses/${REPLY}/track-use`, { workspace_id: WS }],
  ['check a store', 'post', `/api/workspaces/${WS}/commerce/connections/${CONNECTION}/test`],
  ['try the AI', 'post', '/api/ai-agent/playground/test', { workspaceId: WS, question: 'Hello?' }],
  ['test the AI', 'post', '/api/ai-agent/test-ai', { workspaceId: WS, message: 'Hello?' }],
  ['run a dry run', 'post', '/api/ai-agent/test-run', { workspaceId: WS, message: 'Hello?' }],
  ['run a debug test', 'post', '/api/ai-agent/debug/run-test', { workspaceId: WS, message: 'Hello?' }],
  ['search the knowledge as a debug run', 'post', '/api/ai-agent/debug/retrieval', { workspaceId: WS, message: 'Hello?' }],
  ['run a saved test', 'post', `/api/ai-agent/test-cases/${TEST_CASE}/run`],
  ['run every saved test', 'post', '/api/ai-agent/test-cases/run-bulk', { workspaceId: WS }],
  ['index a source again', 'post', '/api/ai-agent/knowledge-index/sync-source', { workspaceId: WS, sourceType: 'qna', sourceId: CONTACT }],
];

beforeEach(() => {
  h.db = createFakeServiceDb();
  h.outsideCalls = 0;
  h.db.tables.workspace_members = ['viewer', 'analyst'].map((role) => ({ workspace_id: WS, user_id: role, role, suspended_at: null }));
  h.db.tables.contacts = [{ id: CONTACT, workspace_id: WS, name: 'Alice', email: 'alice@example.com', created_at: '2026-01-01T00:00:00Z' }];
  h.db.tables.canned_responses = [{ id: REPLY, workspace_id: WS, created_by: 'viewer', locale: 'en', shortcut: 'mine', title: 'Mine', body: 'x', is_active: true, usage_count: 0 }];
  h.db.tables.commerce_connections = [{ id: CONNECTION, workspace_id: WS, provider_type: 'whmcs', health: 'offline' }];
  h.db.tables.ai_agent_test_cases = [{ id: TEST_CASE, workspace_id: WS, input_message: 'Hello?', enabled: true }];
});

describe('a viewer', () => {
  it.each([...CONTACT_WRITES, ...OTHER_WRITES])('may not %s', async (_what, method, path, body) => {
    const before = JSON.stringify(h.db.tables);
    const res = await send('viewer', method, path, body);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'read_only_role' });
    expect(JSON.stringify(h.db.tables)).toBe(before);
    expect(h.outsideCalls).toBe(0);
  });

  it('reads the contacts and the canned responses', async () => {
    const list = await request(app).get(`/api/contacts?workspace_id=${WS}`).set('Authorization', 'Bearer viewer');
    expect(list.status).toBe(200);
    expect(list.body.contacts).toHaveLength(1);
    const canned = await request(app).get(`/api/canned-responses?workspace_id=${WS}&locale=en`).set('Authorization', 'Bearer viewer');
    expect(canned.status).toBe(200);
    expect(canned.body.items).toHaveLength(1);
  });
});

describe('another staff role keeps what it had', () => {
  it.each(CONTACT_WRITES)('may %s', async (_what, method, path, body) => {
    expect((await send('analyst', method, path, body)).status).toBe(200);
  });

  it.each(OTHER_WRITES)('is not refused as read-only: %s', async (_what, method, path, body) => {
    expect((await send('analyst', method, path, body)).body).not.toEqual({ error: 'read_only_role' });
  });
});
