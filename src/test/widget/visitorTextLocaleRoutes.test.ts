// @vitest-environment node
/**
 * What is written for the visitor by something that has the region's
 * languages only (the AI's greeting, its suggested questions, its nudges, the
 * transcript e-mail) stays in one of them when the widget speaks a visitor
 * language pack (docs/visitor-widget/P2A.md §5): a German visitor of a
 * Turkish shop gets the shop's Turkish, never `de`. Turkish, English and
 * Persian visitors get their own, as before.
 *
 * The real widgetRouter over fakeServiceDb.ts; the AI and the mailer record
 * the language they are asked for.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const WS = '11111111-1111-4111-8111-111111111111';
const CONV = '33333333-3333-4333-8333-333333333333';
const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, region: ['fa', 'en', 'tr'] as string[], asked: [] as Array<[string, unknown]> }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/widget/visitorIdentity.js', async (orig) => ({ ...(await orig<object>()), readVisitorCookie: () => ({ v: 'visitor-1' }) }));
vi.mock('../../../server/services/widget/security.js', async (orig) => ({
  ...(await orig<object>()),
  enforceWidgetToken: (req: Record<string, unknown>, _res: unknown, next: () => void) => { req._widgetWorkspaceId = WS; next(); },
  enforceOrigin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({ ...(await orig<object>()), getPlatformAllowedLocales: async () => state.region }));
vi.mock('../../../server/services/ai-agent/intro.js', async (orig) => ({
  ...(await orig<object>()),
  maybeSendIntro: async (_c: unknown, input: { locale?: string }) => { state.asked.push(['intro', input.locale]); return { sent: false, reason: 'test' }; },
}));
vi.mock('../../../server/services/widget/aiNudge/session.js', async (orig) => ({ ...(await orig<object>()), resolveNudgeVisitKey: async () => 'visit-1' }));
vi.mock('../../../server/services/widget/aiNudge/evaluate.js', async (orig) => ({
  ...(await orig<object>()),
  evaluateAiProactiveNudge: async (_c: unknown, input: { locale: string; ctx: { locale: string } }) => { state.asked.push(['nudge', input.locale]); return { decision: 'suppress' }; },
}));
// The transcript route answers 403 before anything else while the platform mails no visitors (visitorEmailSwitch.test.ts).
vi.mock('../../../shared/visitorEmail', () => ({ VISITOR_EMAIL_FEATURES_ENABLED: true, VISITOR_EMAIL_TEMPLATE_OPTIONS: ['transcriptEmail'] }));
vi.mock('../../../server/services/visitorTranscript.js', async (orig) => ({
  ...(await orig<object>()),
  emailVisitorTranscript: async (_c: unknown, input: { locale?: string }) => { state.asked.push(['transcript', input.locale]); return { to: 'v***@example.com' }; },
}));

const { widgetRouter } = await import('../../../server/routes/widget.js');
const { __resetWidgetRateLimitsForTests } = await import('../../../server/services/widget/security.js');
const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k' } }); next(); });
app.use(express.json());
app.use('/api/widget', widgetRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.region = ['fa', 'en', 'tr'];
  state.asked = [];
  state.db.tables.workspaces = [{ id: WS, name: 'Acme' }];
  state.db.tables.widget_settings = [{ workspace_id: WS, enabled: true, chat_enabled: true, locale: 'tr', widget_language: 'auto' }];
  state.db.tables.conversations = [{ id: CONV, workspace_id: WS, visitor_id: 'visitor-1', status: 'closed', channel: 'widget', metadata: { visitor_id: 'visitor-1' } }];
  state.db.tables.visitor_sessions = [{ id: 's-1', workspace_id: WS, visitor_id: 'visitor-1' }];
  state.db.tables.ai_agent_qna = [
    { id: 'q-tr', workspace_id: WS, enabled: true, locale: 'tr', question: 'Kargo ne zaman gelir?', created_at: '2026-01-01' },
    { id: 'q-en', workspace_id: WS, enabled: true, locale: 'en', question: 'When will it arrive?', created_at: '2026-01-02' },
  ];
  __resetWidgetRateLimitsForTests();
  __resetWidgetConfigCachesForTests();
});

const german = { 'Accept-Language': 'de-DE,de;q=0.9' };
async function everything(locale: string) {
  await request(server).post('/api/widget/ai-agent/intro').set(german).send({ locale, preview: true }).expect(200);
  await request(server).post('/api/widget/nudge/evaluate').set(german).send({
    workspace_id: WS, locale, current: { path: '/shop' }, signals: {}, interaction: {},
  }).expect(200);
  const mail = await request(server).post(`/api/widget/conversations/${CONV}/transcript`).set(german).send({ workspace_id: WS, locale });
  expect(mail.status, mail.text).toBe(200);
  const chips = await request(server).get(`/api/widget/ai-agent/qna-suggestions?locale=${locale}`).set(german).expect(200);
  return { asked: Object.fromEntries(state.asked), chips: (chips.body.questions as Array<{ id: string }>).map((q) => q.id) };
}

describe('a widget that speaks a visitor language pack', () => {
  it.each(['de', 'pt-BR', 'zh-Hans'])('%s: the AI and the transcript speak the workspace\'s own language', async (locale) => {
    expect(await everything(locale)).toEqual({ asked: { intro: 'tr', nudge: 'tr', transcript: 'tr' }, chips: ['q-tr'] });
  });

  it('in Iran they speak Persian', async () => {
    state.region = ['fa'];
    state.db.tables.widget_settings[0].locale = 'fa';
    expect((await everything('de')).asked).toEqual({ intro: 'fa', nudge: 'fa', transcript: 'fa' });
  });

  it('a language the region has stays the visitor\'s', async () => {
    expect(await everything('en')).toEqual({ asked: { intro: 'en', nudge: 'en', transcript: 'en' }, chips: ['q-en'] });
  });
});
