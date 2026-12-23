/**
 * A store is connected only to a workspace whose plan has the commerce module,
 * as the plugin catalogue's install already rules. The consent page's approve
 * says so before a code is issued; a plan that cannot be read is an outage to
 * retry, not a refusal.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const STATE = 's'.repeat(32);
let plan: { allowed: boolean; reason?: string };
const asked: unknown[][] = [];
const approved: string[] = [];

vi.mock('../../../server/lib/workspaceAuth.js', () => ({ authorizeWorkspaceAccess: async () => ({ userId: 'u-1', isAdmin: false, role: 'owner' }) }));
vi.mock('../../../server/middleware/featureGating.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  checkModuleAccess: async (_u: string, _k: string, workspaceId: string, key: string) => { asked.push([workspaceId, key]); return plan; },
}));
vi.mock('../../../server/services/commerce/pairing.js', () => ({
  approvePairingRequest: async (_c: unknown, input: { workspaceId: string }) => { approved.push(input.workspaceId); return { redirectUrl: 'https://shop.example/back' }; },
  exchangePairingCode: async () => ({}), getPairingRequest: async () => null, registerPairingRequest: async () => ({}), runCapabilityHandshake: async () => null,
  PairingError: class extends Error {},
}));
vi.mock('../../../server/services/commerce/sync.js', () => ({ enqueueSyncJob: async () => {} }));

const { commercePairingRouter } = await import('../../../server/routes/commerce/pairing.js');
const app = express();
app.use(express.json());
app.use('/api/commerce/pairing', (req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); }, commercePairingRouter);
const approve = () => request(app).post(`/api/commerce/pairing/${STATE}/approve`).send({ workspaceId: WS, permissions: {} });

beforeEach(() => { asked.length = 0; approved.length = 0; plan = { allowed: true }; });

describe('approving a store for a workspace', () => {
  it('goes through when the plan has the commerce module', async () => {
    const r = await approve();
    expect([r.status, r.body]).toEqual([200, { redirectUrl: 'https://shop.example/back' }]);
    expect(asked).toEqual([[WS, 'commerce']]);
  });

  it('is refused by name when the plan has not', async () => {
    plan = { allowed: false, reason: 'plan' };
    const r = await approve();
    expect([r.status, r.body]).toEqual([403, { error: 'plan_locked', upgrade_required: true }]);
    expect(approved).toEqual([]);
  });

  it('a plan that cannot be read is no refusal', async () => {
    plan = { allowed: false, reason: 'exception' };
    const r = await approve();
    expect([r.status, r.body]).toEqual([503, { error: 'entitlement_status_unavailable', retryable: true }]);
    expect(approved).toEqual([]);
  });
});
