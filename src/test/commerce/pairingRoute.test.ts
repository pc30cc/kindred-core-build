/**
 * The consent page's side of pairing: what it is told of a request and of
 * each workspace, how a refusal is answered, and how often it may ask.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const STATE = 'state-0123456789abcdef';
const asked: Array<{ ws: string; manage?: boolean }> = [];
let mayManage = true;
let target: unknown;
let refuse: string | null = null;

vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async (_req: unknown, res: express.Response, ws: string, opts?: { manage?: boolean }) => {
    asked.push({ ws, manage: opts?.manage });
    if (mayManage) return { userId: 'user-1' };
    res.status(403).json({ error: 'forbidden' });
    return null;
  },
}));
vi.mock('../../../server/services/commerce/sync.js', () => ({ enqueueSyncJob: async () => null }));
vi.mock('../../../server/services/commerce/pairing.js', () => {
  class PairingError extends Error { constructor(readonly code: string) { super(code); } }
  class PairingUnavailableError extends PairingError {}
  return {
    PairingError,
    PairingUnavailableError,
    registerPairingRequest: async () => ({ expiresAt: '2026-12-24T10:10:00Z' }),
    getPairingRequest: async (_c: unknown, state: string) => (state === STATE
      ? { state, redirectUri: 'https://shop.example.com/cb', requestedOrigin: 'https://shop.example.com', providerType: 'woocommerce', pluginId: 'woocommerce', expiresAt: '2026-12-24T10:10:00Z', expired: true, used: true, alreadyAuthorized: true }
      : null),
    describePairingTarget: async () => target,
    approvePairingRequest: async () => {
      if (refuse === 'expired') throw new PairingError(refuse);
      if (refuse) throw new PairingUnavailableError(refuse);
      return { redirectUrl: 'https://shop.example.com/cb?code=x', replaces: null };
    },
    exchangePairingCode: async () => { throw new PairingError('invalid_code'); },
    runCapabilityHandshake: async () => null,
  };
});

let app: express.Express;
const url = (path: string) => `/api/commerce/pairing/${path}`;
const approve = () => request(app).post(url(`${STATE}/approve`)).send({ workspaceId: WS, permissions: {} });
const registration = { state: STATE, codeChallenge: 'c'.repeat(43), redirectUri: 'https://shop.example.com/cb', storeOrigin: 'https://shop.example.com' };

beforeEach(async () => {
  asked.length = 0;
  mayManage = true;
  refuse = null;
  target = { blocked: null, replaces: { name: 'Old shop', url: 'https://old.example.com' }, reconnects: false };
  // A fresh router, and so fresh budgets, for every test.
  vi.resetModules();
  const { commercePairingRouter } = await import('../../../server/routes/commerce/pairing.js');
  app = express();
  app.use(express.json());
  app.use('/api/commerce/pairing', commercePairingRouter);
});

describe('what the page is told', () => {
  it('of the request: which plugin and store, and whether it is too late or already used', async () => {
    const res = await request(app).get(url(STATE)).expect(200);
    expect(res.body).toMatchObject({ pluginId: 'woocommerce', requestedOrigin: 'https://shop.example.com', expired: true, used: true });
    expect(res.body).not.toHaveProperty('codeChallenge');
    await request(app).get(url('state-that-nobody-made')).expect(404, { error: 'not_found' });
  });

  it('of a workspace: only to somebody who may connect a store there', async () => {
    const res = await request(app).get(url(`${STATE}/workspaces/${WS}`)).expect(200);
    expect(res.body).toEqual(target);
    expect(asked).toEqual([{ ws: WS, manage: true }]);
    mayManage = false;
    await request(app).get(url(`${STATE}/workspaces/${WS}`)).expect(403);
    await request(app).get(url(`${STATE}/workspaces/not-an-id`)).expect(400);
  });

  it('a plugin the plan or the platform stops is refused by name', async () => {
    refuse = 'plan_locked';
    await approve().expect(403, { error: 'plan_locked' });
    refuse = 'expired';
    expect((await approve().expect(400)).body.error).toBe('expired');
  });
});

describe('how often it may ask', () => {
  it('opening the page again and again costs neither the approval nor the shop’s own calls', async () => {
    for (let i = 0; i < 25; i += 1) {
      await request(app).get(url(STATE)).expect(200);
      await request(app).get(url(`${STATE}/workspaces/${WS}`)).expect(200);
    }
    for (let i = 0; i < 2; i += 1) {
      await request(app).post(url('register')).send(registration).expect(200);
      await approve().expect(200);
    }
  });

  it('each route still has an end, said as a code', async () => {
    const statuses: number[] = [];
    let last: request.Response | undefined;
    for (let i = 0; i < 21; i += 1) {
      last = await request(app).post(url('register')).send(registration);
      statuses.push(last.status);
    }
    expect(statuses.filter((s) => s === 429)).toHaveLength(1);
    expect(last!.body).toEqual({ error: 'rate_limited' });
  });
});
