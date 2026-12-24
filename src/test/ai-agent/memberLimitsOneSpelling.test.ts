// @vitest-environment node
/**
 * The in-memory allowances of the AI test tools, the operator's suggested
 * reply and the privacy jobs belong to a workspace, not to one spelling of
 * its id: a uuid is the same row in upper and lower case (lib/workspaceId.ts).
 */
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const WS = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const CONV = 'cccccccc-0000-4000-8000-00000000000c';
const user = vi.hoisted(() => ({ id: 'u-owner' }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'order', 'limit', 'insert', 'update']) q[m] = () => q;
      q.maybeSingle = async () => ({ data: null, error: null });
      q.single = async () => ({ data: { id: 'job-1' }, error: null });
      q.then = (res: (v: unknown) => unknown) => res({ data: [], error: null });
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  requireModule: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  checkEntitlementFromDB: async () => ({ allowed: true, plan: 'business', reason: 'ok' }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: user.id, role: 'owner', isAdmin: false }),
  authorizeWorkspaceAccessFor: async () => ({ userId: user.id, role: 'owner', isAdmin: false }),
  requireUser: async () => user.id,
}));
vi.mock('../../../server/services/ai-agent/playground.js', () => ({ runPlayground: async () => ({ action: 'answer' }) }));
vi.mock('../../../server/services/ai-agent/testHarness.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/testHarness.js')>()),
  runDryRunTest: async () => ({ action: 'answer' }),
}));
vi.mock('../../../server/services/ai-agent/retrievalHybrid.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/retrievalHybrid.js')>()),
  retrieveHybridSources: async () => ({ sources: [] }),
}));
vi.mock('../../../server/services/auth/identity.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/auth/identity.js')>()),
  findIdentityById: async (_c: unknown, id: string) => ({ id, email: null }),
}));
vi.mock('../../../server/services/privacy/identity.js', () => ({ resolveSubject: async () => ({ contact_ids: [], visitor_ids: [], emails: [] }) }));
// An export is counted only where its file has a place to go.
vi.mock('../../../server/services/privacy/storageResolver.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/privacy/storageResolver.js')>()),
  resolvePrivacyStoragePolicy: async () => ({ provider: 'local', config: { provider: 'local' }, source: 'platform_default', allowAttachmentFallback: false }),
}));
vi.mock('../../../server/services/privacy/audit.js', () => ({ writePrivacyAudit: async () => undefined }));
vi.mock('../../../server/services/storage/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/storage/index.js')>()),
  isWorkspaceWritable: async () => true,
  isUserWritable: async () => true,
}));

const { internalQaRouter } = await import('../../../server/routes/ai-agent/internalQa.js');
const { operatorAssistRouter } = await import('../../../server/routes/ai-agent/operatorAssist.js');
const { privacyRouter } = await import('../../../server/routes/privacy.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as { serverConfig?: unknown }).serverConfig = {}; next(); });
app.use('/ai', internalQaRouter);
app.use('/ai', operatorAssistRouter);
app.use('/privacy', privacyRouter);

describe('an allowance is the workspace\'s, whatever the case of its id', () => {
  it.each([
    ['the playground', '/ai/playground/test', 30, (ws: string) => ({ workspaceId: ws, question: 'hi' })],
    ['the retrieval debugger', '/ai/debug/retrieval', 30, (ws: string) => ({ workspaceId: ws, message: 'hi' })],
    ['a single test', '/ai/debug/run-test', 30, (ws: string) => ({ workspaceId: ws, message: 'hi' })],
    ['a bulk test', '/ai/test-cases/run-bulk', 3, (ws: string) => ({ workspaceId: ws })],
    ['a suggested reply', '/ai/operator/suggest-reply', 30, (ws: string) => ({ workspaceId: ws, conversationId: CONV })],
    ['a privacy export', '/privacy/jobs', 5, (ws: string) => ({ workspace_id: ws, subject_type: 'contact', subject_id: 'c-1', action: 'export' })],
  ])('%s', async (_name, path, limit, body) => {
    for (let i = 0; i < limit; i += 1) {
      const r = await request(app).post(path).send(body(WS));
      expect(r.status, `call ${i + 1}`).not.toBe(429);
    }
    expect((await request(app).post(path).send(body(WS))).status).toBe(429);
    expect((await request(app).post(path).send(body(WS.toUpperCase()))).status).toBe(429);
    // Another workspace has its own.
    expect((await request(app).post(path).send(body(OTHER))).status).not.toBe(429);
  });
});
