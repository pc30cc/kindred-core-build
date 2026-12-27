// @vitest-environment node
/**
 * The gates of the guided flows' visitor routes
 * (server/routes/widgetVisitorFlows.ts): the widget's token and origin, a
 * signed visitor, what a body may hold and how often, before anything is read;
 * and what a failure says. What the routes do is
 * widgetFlowsRoutes.pg.test.ts', on a real database.
 */
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const acts = vi.hoisted(() => ({ startFlow: vi.fn(), actInFlow: vi.fn(), currentFlow: vi.fn() }));
vi.mock('../../../server/services/widget/flows/acts.js', () => acts);
vi.mock('../../../server/supabase.js', async (original) => ({ ...(await original<object>()), getServiceClient: () => ({}) }));

process.env.PLATFORM_SIGNING_SECRET ||= 'signing-secret-for-this-test-only-0123456789';
const WS = '11111111-1111-4111-8111-111111111111';
const ORIGIN = 'https://shop.example';
const { widgetVisitorFlowsRouter } = await import('../../../server/routes/widgetVisitorFlows.js');
const { createSessionToken, __resetWidgetRateLimitsForTests } = await import('../../../server/services/widget/security.js');
const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/flows', widgetVisitorFlowsRouter);

const now = () => Math.floor(Date.now() / 1000);
const token = createSessionToken(WS, ORIGIN);
let visitor: string;
const send = (method: 'get' | 'post', path: string, body?: object, over: { token?: string; origin?: string; signed?: boolean } = {}) => {
  let r = request(app)[method](`/flows${path}`).set('Origin', over.origin ?? ORIGIN).set('X-Widget-Token', over.token ?? token);
  if (over.signed !== false) r = r.set('x-widget-visitor', issueVisitorCredential({ v: visitor, w: WS, iat: now(), exp: now() + 600 }));
  return body ? r.send(body) : r;
};
const startBody = () => ({ workspace_id: WS, flow_id: randomUUID(), start_id: randomUUID(), locale: 'fa' });
const actBody = (act: object) => ({ workspace_id: WS, action_id: randomUUID(), step: 0, node: 'topicask', conversation_id: null, locale: 'fa', ...act });
const RUN = randomUUID();
const STATE = { state: { run_id: RUN } };

beforeEach(() => {
  visitor = randomUUID();
  __resetWidgetRateLimitsForTests();
  for (const act of Object.values(acts)) act.mockReset().mockResolvedValue(STATE);
});

describe('the visitor routes of guided flows', () => {
  it('take only the widget of an allowed page, with its signed visitor', async () => {
    expect((await send('post', '/start', startBody(), { token: 'no' })).status).toBe(403);
    expect((await send('post', '/start', startBody(), { origin: 'https://other.example' })).status).toBe(403);
    const unsigned = await send('post', '/start', startBody(), { signed: false });
    expect([unsigned.status, unsigned.body]).toEqual([401, { error: 'visitor_unknown' }]);
    expect(acts.startFlow).not.toHaveBeenCalled();
    expect((await send('post', '/start', startBody())).body).toEqual(STATE);
    expect(acts.startFlow.mock.calls[0][0]).toMatchObject({ workspaceId: WS, visitorId: visitor });
  });

  it('hand on each act as it was made, and refuse what is none', async () => {
    const form = { client_submission_id: randomUUID(), revision: 2, answers: { orderno1: 'A' }, asked: ['orderno1'], sentences: {} };
    const department = randomUUID();
    const cases: Array<[object, object]> = [
      [{ do: 'choose', choice: 'orderpick' }, { do: 'choose', choice: 'orderpick' }],
      [{ do: 'department', department_id: department }, { do: 'department', department_id: department }],
      [{ do: 'form', ...form }, { do: 'form', submit: { ...form, locale: 'fa' } }],
      [{ do: 'back' }, { do: 'back' }], [{ do: 'restart' }, { do: 'restart' }], [{ do: 'human' }, { do: 'human' }],
    ];
    for (const [sent, act] of cases) {
      expect((await send('post', `/runs/${RUN}/act`, actBody(sent))).body).toEqual(STATE);
      expect(acts.actInFlow.mock.lastCall).toMatchObject([{ visitorId: visitor }, RUN, { step: 0, node: 'topicask', conversationId: null, locale: 'fa', act }]);
    }
    acts.actInFlow.mockClear();
    for (const bad of [{ do: 'jump' }, { do: 'choose' }, { do: 'choose', choice: '../x' }, { do: 'back', step: -1 }, { do: 'back', action_id: 'x' }, { do: 'form', revision: 1 }]) {
      const res = await send('post', `/runs/${RUN}/act`, actBody(bad));
      expect([res.status, res.body]).toEqual([400, { error: 'invalid_request' }]);
    }
    expect((await send('post', '/runs/nope/act', actBody({ do: 'back' }))).status).toBe(404);
    expect((await send('post', '/start', { ...startBody(), flow_id: 'x' })).status).toBe(400);
    expect(acts.actInFlow).not.toHaveBeenCalled();
  });

  it('answer a refusal as it is, and a failure without what failed', async () => {
    acts.currentFlow.mockResolvedValueOnce({ refused: { status: 503, body: { error: 'entitlements_unavailable', retryable: true } } });
    const refused = await send('get', '/current?locale=fa');
    expect([refused.status, refused.body]).toEqual([503, { error: 'entitlements_unavailable', retryable: true }]);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    acts.currentFlow.mockRejectedValueOnce(new Error('relation "secret" is gone'));
    const failed = await send('get', '/current');
    expect([failed.status, failed.body]).toEqual([500, { error: 'internal_error' }]);
    log.mockRestore();
  });

  it('ten starts a minute from one visitor, whoever else asks', async () => {
    for (let i = 0; i < 10; i += 1) expect((await send('post', '/start', startBody())).status).toBe(200);
    expect((await send('post', '/start', startBody())).status).toBe(429);
    // Going on in the flow they began is counted by itself.
    expect((await send('post', `/runs/${RUN}/act`, actBody({ do: 'back' }))).status).toBe(200);
    visitor = randomUUID();
    expect((await send('post', '/start', startBody())).status).toBe(200);
  });
});
