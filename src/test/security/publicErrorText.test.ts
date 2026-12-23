/**
 * The routes that need no account answer a failure with a fixed code (or a
 * fixed sentence); what the database or a library said about it goes to the
 * server's log. Codes a client acts on (queue_disabled, ...) stay as they are.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const FROM_DATABASE = 'column "scheduled_for" of relation "callback_requests" does not exist';
const state = vi.hoisted(() => ({ queueFailure: '' }));

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';
const entitled = {
  voice_enabled: true, video_enabled: true, visitor_voice_enabled: true, visitor_video_enabled: true,
  recording_enabled: true, queue_enabled: true, callbacks_enabled: true, call_center_enabled: true, plan: {}, runtime: {},
};
vi.mock('../../../server/services/calls/entitlementComposer.js', () => ({ loadEffectiveCallEntitlements: async () => entitled }));
vi.mock('../../../server/services/calls/callbacks.js', () => ({
  createCallbackRequest: async () => { throw new Error(FROM_DATABASE); },
}));
vi.mock('../../../server/services/calls/queue.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/calls/queue.js')>()),
  enqueueCall: async () => { throw new Error(state.queueFailure); },
}));
vi.mock('../../../server/services/auth/signupPolicy.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/auth/signupPolicy.js')>()),
  getSignupVerificationPolicy: async () => { throw new Error(FROM_DATABASE); },
}));
vi.mock('../../../server/services/widget/visitorIdentity.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/widget/visitorIdentity.js')>()),
  readVisitorCookie: () => ({ v: 'v-1', w: '11111111-1111-1111-1111-111111111111', iat: 1, exp: 9e9 }),
}));
vi.mock('../../../server/services/widget/crossWidgetIdentity.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/widget/crossWidgetIdentity.js')>()),
  resolveSessionNetworkContext: async () => ({}),
  ensureVisitorSessionRow: async () => 's-1',
}));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({ rpc: () => { throw new Error(FROM_DATABASE); }, from: () => { throw new Error(FROM_DATABASE); } }),
}));

type Handler = (req: Record<string, unknown>, res: MockRes, next?: () => void) => unknown;
interface MockRes { status(c: number): MockRes; json(b: unknown): MockRes }
interface Layer { route?: { path?: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } }

/** The answer of a POST route's own handler (its limiters are not what is tested here). */
async function post(router: { stack: unknown[] }, path: string, body: Record<string, unknown>) {
  const layer = (router.stack as Layer[]).find((l) => l.route?.path === path && l.route.methods.post);
  if (!layer) throw new Error(`POST ${path} not found`);
  const answer = { status: 200, body: undefined as unknown };
  const res: MockRes = {
    status(c) { answer.status = c; return res; },
    json(b) { answer.body = b; return res; },
  };
  const req = {
    body, headers: {}, query: {}, params: {}, path, method: 'POST', ip: '203.0.113.7', socket: {}, get: () => undefined,
    serverConfig: { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' },
    _widgetWorkspaceId: '11111111-1111-1111-1111-111111111111', visitorId: 'v-1',
  };
  await layer.route!.stack.at(-1)!.handle(req, res, () => {});
  return answer;
}

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => { logged = vi.spyOn(console, 'error').mockImplementation(() => {}); });
const wasLogged = () => logged.mock.calls.flat().some((part) => String(part).includes(FROM_DATABASE));

describe('a failed database call, as the caller reads it', () => {
  it('POST /api/auth/signup', async () => {
    const { authSecurityRouter } = await import('../../../server/routes/auth.js');
    const answer = await post(authSecurityRouter, '/signup', {
      email: 'someone@example.com', password: 'a-long-enough-password-1', fullName: 'Some One', website: 'shop.example',
    });
    expect(answer).toEqual({ status: 500, body: { error: 'Internal error' } });
    expect(wasLogged()).toBe(true);
  }, 30_000);

  it('POST /api/auth-email/reset-password', async () => {
    const { authEmailRouter } = await import('../../../server/routes/auth-email.js');
    const answer = await post(authEmailRouter, '/reset-password', { token: 't', newPassword: 'a-long-enough-password-1' });
    expect(answer).toEqual({ status: 500, body: { error: 'Internal error' } });
    expect(wasLogged()).toBe(true);
  }, 30_000);

  it('POST /api/widget/callbacks/request', async () => {
    const { widgetCallbacksRouter } = await import('../../../server/routes/widgetCallbacks.js');
    expect(await post(widgetCallbacksRouter, '/request', { channel: 'audio' })).toEqual({ status: 500, body: { error: 'callback_failed' } });
    expect(wasLogged()).toBe(true);
  }, 30_000);

  it('POST /api/widget/call-queue/enqueue, which keeps the codes of a queue that is off', async () => {
    const { widgetRouter } = await import('../../../server/routes/widget.js');
    state.queueFailure = FROM_DATABASE;
    expect(await post(widgetRouter, '/call-queue/enqueue', { channel: 'audio' })).toEqual({ status: 500, body: { error: 'enqueue_failed' } });
    expect(wasLogged()).toBe(true);
    for (const code of ['queue_disabled', 'voice_disabled', 'video_disabled']) {
      state.queueFailure = code;
      expect(await post(widgetRouter, '/call-queue/enqueue', { channel: 'audio' })).toEqual({ status: 409, body: { error: code } });
    }
  }, 60_000);
});

describe('no route that needs no account puts an error\'s text in a 5xx answer', () => {
  const ROUTES = 'server/routes';
  const files = [
    ...readdirSync(ROUTES).filter((f) => /^widget.*\.ts$/.test(f) && f !== 'widgetSettings.ts'), // that one is the panel's
    'auth.ts', 'auth-email.ts', 'callWidget.ts', 'desktopAppClient.ts', 'desktopAppPublic.ts', 'emailEvents.ts', 'gmailPush.ts',
    'health.ts', 'livekitWebhook.ts', 'manifest.ts', 'mobilePromotions.ts', 'notificationEmailUnsubscribe.ts',
    'platformOriginsPublic.ts', 'platformPublic.ts', 'commerce/guestVerification.ts', 'commerce/identity.ts',
  ];

  it.each(files)('%s', (file) => {
    const source = readFileSync(`${ROUTES}/${file}`, 'utf8');
    const answers = [...source.matchAll(/\.status\(\s*5\d\d\s*\)\s*\.json\(([\s\S]*?)\);/g)].map((m) => m[1]);
    const withText = answers.filter((body) => /\.message\b|String\((?:e|err|error|thrown)\b|:\s*(?:message|msg)\b/.test(body));
    expect(withText).toEqual([]);
  });
});
