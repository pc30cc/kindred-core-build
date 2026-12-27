// @vitest-environment node
/**
 * The gates of a visitor's ticket routes (server/routes/widgetTickets.ts): the
 * widget's token and origin, a signed visitor, what a body may hold and how
 * often, before anything is asked of the services; what is handed on to them;
 * and what a failure says. What a ticket does is visitorTicketRoutes.pg.test.ts',
 * on a real database.
 */
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const does = vi.hoisted(() => ({ submitTicket: vi.fn(), visitorTickets: vi.fn(), ticketGate: vi.fn() }));
vi.mock('../../../server/services/widget/tickets/submit.js', () => ({ submitTicket: does.submitTicket }));
vi.mock('../../../server/services/widget/tickets/list.js', () => ({ visitorTickets: does.visitorTickets }));
vi.mock('../../../server/services/widget/tickets/gate.js', () => ({ ticketGate: does.ticketGate }));
vi.mock('../../../server/supabase.js', async (original) => ({ ...(await original<object>()), getServiceClient: () => ({}) }));

process.env.PLATFORM_SIGNING_SECRET ||= 'signing-secret-for-this-test-only-0123456789';
const WS = '11111111-1111-4111-8111-111111111111';
const ORIGIN = 'https://shop.example';
const { widgetTicketsRouter } = await import('../../../server/routes/widgetTickets.js');
const { createSessionToken, __resetWidgetRateLimitsForTests } = await import('../../../server/services/widget/security.js');
const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/tickets', widgetTicketsRouter);

const now = () => Math.floor(Date.now() / 1000);
const token = createSessionToken(WS, ORIGIN);
let visitor: string;
const send = (body?: object, over: { token?: string; origin?: string; signed?: boolean } = {}) => {
  let r = body ? request(app).post('/tickets') : request(app).get('/tickets?locale=fa');
  r = r.set('Origin', over.origin ?? ORIGIN).set('X-Widget-Token', over.token ?? token);
  if (over.signed !== false) r = r.set('x-widget-visitor', issueVisitorCredential({ v: visitor, w: WS, iat: now(), exp: now() + 600 }));
  return body ? r.send(body) : r;
};
const sending = (over: object = {}) => ({
  workspace_id: WS, client_ticket_id: randomUUID(), revision: 7, source: 'chat', locale: 'fa', answers: { subject: 'Broken parcel', description: 'It came open.' }, ...over,
});
const SETTING = { title: '', intro: '', done: '', fields: {} };
const MADE = { ticket: { reference: 'ABCD-EFGH-JKMN' }, text: '', continued: false };
const LIST = { tickets: [], form: null, closed: null };

beforeEach(() => {
  visitor = randomUUID();
  __resetWidgetRateLimitsForTests();
  does.submitTicket.mockReset().mockResolvedValue(MADE);
  does.visitorTickets.mockReset().mockResolvedValue(LIST);
  does.ticketGate.mockReset().mockResolvedValue({ setting: SETTING });
});

describe('the ticket routes of a visitor', () => {
  it('take only the widget of an allowed page, with its signed visitor', async () => {
    for (const body of [undefined, sending()]) {
      expect((await send(body, { token: 'no' })).status).toBe(403);
      expect((await send(body, { origin: 'https://other.example' })).status).toBe(403);
      const unsigned = await send(body, { signed: false });
      expect([unsigned.status, unsigned.body]).toEqual([401, { error: 'visitor_unknown' }]);
    }
    expect((await send(sending({ workspace_id: randomUUID() }))).status).toBe(403);
    for (const service of Object.values(does)) expect(service).not.toHaveBeenCalled();

    const [listed, made] = [await send(), await send(sending())];
    expect([listed.status, listed.body, listed.headers['cache-control']]).toEqual([200, LIST, 'no-store']);
    expect([made.status, made.body, made.headers['cache-control']]).toEqual([200, MADE, 'no-store']);
    expect(does.visitorTickets.mock.calls).toEqual([[expect.objectContaining({ workspaceId: WS, visitorId: visitor }), SETTING, 'fa']]);
    expect(does.submitTicket.mock.calls[0].slice(0, 2)).toEqual([expect.objectContaining({ workspaceId: WS, visitorId: visitor }), SETTING]);
  });

  it('hand on what was sent, without what only goes along and cannot be used', async () => {
    const [run, before] = [randomUUID(), randomUUID()];
    const sent = sending({ client_ticket_id: randomUUID().toUpperCase(), source: 'flow', flow_run: run, follow_up_of: before, ui_language: 'pt-br', privacy_consent: true });
    await send(sent);
    expect(does.submitTicket.mock.lastCall![2]).toEqual({
      ...sent, client_ticket_id: sent.client_ticket_id.toLowerCase(), ui_language: 'pt-BR',
    });
    await send({ ...sent, flow_run: 'nope', ui_language: 'tlh', follow_up_of: null, visitor_id: randomUUID(), conversation_id: randomUUID() });
    const { flow_run, ui_language, follow_up_of, ...rest } = does.submitTicket.mock.lastCall![2];
    expect([flow_run, ui_language, follow_up_of]).toEqual([undefined, undefined, undefined]);
    expect(Object.keys(rest).sort()).toEqual(['answers', 'client_ticket_id', 'locale', 'privacy_consent', 'revision', 'source', 'workspace_id']);

    does.submitTicket.mockClear();
    const { answers: _answers, ...bare } = sending();
    for (const bad of [
      bare, sending({ answers: 'text' }), sending({ client_ticket_id: 'mine' }), sending({ revision: 1.5 }), sending({ revision: 2 ** 32 }),
      sending({ source: 'mail' }), sending({ follow_up_of: 'ABCD-EFGH-JKMN' }), sending({ locale: 'x'.repeat(36) }), sending({ privacy_consent: 'yes' }),
    ]) {
      const res = await send(bad);
      expect([res.status, res.body], JSON.stringify(bad)).toEqual([400, { error: 'invalid_request' }]);
    }
    expect(does.submitTicket).not.toHaveBeenCalled();
  });

  it('answer a filled honeypot as if it was sent, and count nothing for it', async () => {
    for (let i = 0; i < 20; i += 1) {
      const res = await send(sending({ honeypot: 'https://spam.example' }));
      expect([res.status, res.body]).toEqual([200, { ticket: null, text: '', continued: false }]);
    }
    for (const service of Object.values(does)) expect(service).not.toHaveBeenCalled();
    expect((await send(sending({ honeypot: '' }))).body).toEqual(MADE);
  });

  it('say why there are none, and nothing of what failed or was written', async () => {
    const body = { error: 'tickets_disabled', code: 'tickets_disabled' };
    does.ticketGate.mockResolvedValue({ refused: { status: 403, body } });
    for (const res of [await send(), await send(sending())]) expect([res.status, res.body]).toEqual([403, body]);
    expect(does.submitTicket).not.toHaveBeenCalled();

    const lines: unknown[][] = [];
    const log = vi.spyOn(console, 'error').mockImplementation((...line) => { lines.push(line); });
    does.ticketGate.mockResolvedValue({ setting: SETTING });
    does.submitTicket.mockRejectedValueOnce(new Error('making a ticket: relation "secret" is gone'));
    does.visitorTickets.mockRejectedValueOnce(new Error('reading a ticket: timeout'));
    for (const res of [await send(sending()), await send()]) expect([res.status, res.body]).toEqual([500, { error: 'internal_error' }]);
    log.mockRestore();
    expect(lines).toEqual([['[widget-tickets]', 'making a ticket: relation "secret" is gone'], ['[widget-tickets]', 'reading a ticket: timeout']]);
  });

  it('leave the answer to the quota rule when it wrote one itself', async () => {
    does.submitTicket.mockImplementationOnce(async ({ res }: { res: express.Response }) => { res.status(403).json({ error: 'full' }); return { answered: true }; });
    const res = await send(sending());
    expect([res.status, res.body]).toEqual([403, { error: 'full' }]);
  });

  it('fifteen tickets a minute from one visitor, whoever else sends; the list by itself', async () => {
    for (let i = 0; i < 15; i += 1) expect((await send(sending())).status).toBe(200);
    const more = await send(sending());
    expect([more.status, more.body.code, Number(more.headers['retry-after']) > 0]).toEqual([429, 'RATE_LIMITED', true]);
    expect(does.submitTicket).toHaveBeenCalledTimes(15);
    for (let i = 0; i < 30; i += 1) expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(429);
    visitor = randomUUID();
    expect([(await send(sending())).status, (await send()).status]).toEqual([200, 200]);
  });
});
