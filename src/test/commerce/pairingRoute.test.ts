/**
 * The consent page's side of pairing: what it is told of a request and of
 * each workspace, how a refusal is answered, and how often it may ask. And
 * the shop's last step: what follows once it has its key.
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
/** What the exchange gives the shop; null: its code is wrong. */
let exchanged: Record<string, unknown> | null = null;
/** What happened after the exchange, in order. */
const after: string[] = [];
/** How long the exchange takes. */
let exchanging: () => Promise<void> = async () => {};
/** The answer to the last request, as the server holds it. */
let answer: express.Response;

vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async (_req: unknown, res: express.Response, ws: string, opts?: { manage?: boolean }) => {
    asked.push({ ws, manage: opts?.manage });
    if (mayManage) return { userId: 'user-1' };
    res.status(403).json({ error: 'forbidden' });
    return null;
  },
}));
vi.mock('../../../server/services/commerce/sync.js', () => ({
  enqueueSyncJob: async (_c: unknown, _ws: string, connectionId: string, kind: string) => { after.push(`${kind}:${connectionId}`); return null; },
}));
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
    exchangePairingCode: async () => {
      await exchanging();
      if (!exchanged) throw new PairingError('invalid_code');
      return exchanged;
    },
    firstStoreCheck: async (_c: unknown, connectionId: string) => { after.push(`check:${connectionId}`); },
  };
});

let app: express.Express;
const url = (path: string) => `/api/commerce/pairing/${path}`;
const approve = () => request(app).post(url(`${STATE}/approve`)).send({ workspaceId: WS, permissions: {} });
const registration = { state: STATE, codeChallenge: 'c'.repeat(43), redirectUri: 'https://shop.example.com/cb', storeOrigin: 'https://shop.example.com' };

beforeEach(async () => {
  asked.length = 0;
  after.length = 0;
  mayManage = true;
  refuse = null;
  exchanged = null;
  exchanging = async () => {};
  target = { blocked: null, replaces: { name: 'Old shop', url: 'https://old.example.com' }, reconnects: false };
  // A fresh router, and so fresh budgets, for every test.
  vi.resetModules();
  const { commercePairingRouter } = await import('../../../server/routes/commerce/pairing.js');
  app = express();
  app.use((_req, res, next) => {
    answer = res;
    res.once('finish', () => after.push('answered'));
    next();
  });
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
    await approve().expect(403, { error: 'plan_locked', reason: 'plan_locked' });
    refuse = 'expired';
    expect((await approve().expect(400)).body.error).toBe('expired');
  });
});

describe('the shop gets its key', () => {
  const exchange = () => request(app).post(url('exchange')).send({ state: STATE, code: 'c'.repeat(24), codeVerifier: 'v'.repeat(48) });

  it.each([
    ['with a catalogue is copied then', true, ['answered', 'check:conn-1', 'initial_sync:conn-1']],
    ['asked directly has nothing to copy', false, ['answered', 'check:conn-1']],
  ])('and only then is asked for anything: a store %s', async (_store, usesCatalogIndex, order) => {
    exchanged = { installationId: 'inst-1', installationSecret: 'the-key', workspaceId: WS, connectionId: 'conn-1', usesCatalogIndex };
    expect((await exchange().expect(200)).body).toMatchObject({ installationId: 'inst-1', installationSecret: 'the-key' });
    await vi.waitFor(() => expect(after).toEqual(order));
  });

  it('a shop that stopped waiting for our answer is asked too: it says that it does not know us', async () => {
    exchanged = { installationId: 'inst-1', installationSecret: 'the-key', workspaceId: WS, connectionId: 'conn-1', usesCatalogIndex: true };
    const shop = exchange();
    exchanging = async () => {
      shop.abort();
      await vi.waitFor(() => expect(answer.closed).toBe(true));
    };
    shop.end(() => {});
    await vi.waitFor(() => expect(after).toEqual(expect.arrayContaining(['check:conn-1', 'initial_sync:conn-1'])));
  });

  it('a wrong code gets none, and nobody is asked', async () => {
    expect((await exchange().expect(400)).body.error).toBe('invalid_code');
    expect(after).toEqual(['answered']);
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
