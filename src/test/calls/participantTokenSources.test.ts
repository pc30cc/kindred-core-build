// @vitest-environment node
/**
 * What a participant's token lets them put into the room, wherever the server
 * gives one out (docs/visitor-widget/P7.md §5.1): a camera and a microphone,
 * never a screen. A screen is a right LiveKit is told of while one is shown
 * (screenShare.ts). Until that release a token named no sources, which to
 * LiveKit is all of them. Every token route for real, over
 * ./screenShareHarness.ts; each token is read as LiveKit reads it.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', async () => (await import('./screenShareHarness')).supabaseJsModule);
vi.mock('../../../server/supabase.js', async () => (await import('./screenShareHarness')).supabaseModule);
vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('./screenShareHarness')).livekitModule(await real()));
vi.mock('../../../server/services/auth/sessions.js', async (real) => (await import('./screenShareHarness')).sessionsModule(await real()));
vi.mock('../../../server/services/callCenter/realtime.js', async (real) => (await import('./screenShareHarness')).silent(await real()));
vi.mock('../../../server/services/push/callRing.js', async (real) => (await import('./screenShareHarness')).silent(await real()));
const told = vi.hoisted(() => [] as Array<{ payload: Record<string, unknown> }>);
vi.mock('../../../server/services/realtime/publish.js', async (real) => ({
  ...(await real<object>()),
  publishOperatorEvent: async () => undefined,
  publishConversationEvent: async (_config: unknown, _workspace: string, _chat: string, event: { payload: Record<string, unknown> }) => { told.push(event); },
}));

import {
  ANN, BOB, WS, as, chatCall, chatVisitor, claimsOf, closeServers, freshWorld, invitation, openServers, roomOf, rowOf, serve, tokenDoors, SHOP,
} from './screenShareHarness';

const { __resetWidgetRateLimitsForTests } = await import('../../../server/services/widget/security.js');
const { TEAM_CALL_ENTRY_SOURCE } = await import('../../../server/services/calls/teamCall.js');
const servers = await openServers();
const widget = serve('/api/widget', (await import('../../../server/routes/widget.js')).widgetRouter, SHOP);
const team = serve('/api/team-calls', (await import('../../../server/routes/teamCalls.js')).teamCallsRouter);
afterAll(closeServers);

/** The seven that know sharing, and three that never will: each answers the token and its call. */
const DOORS: Record<string, () => Promise<{ token: unknown; call: string }>> = {
  ...Object.fromEntries(Object.entries(tokenDoors(servers)).map(([name, ask]) => [name, async () => {
    const { status, body, text, call } = await ask();
    expect(status, text).toBe(200);
    return { token: body.token, call };
  }])),
  'the visitor an operator rings (the token rides in the event)': async () => {
    const call = chatCall({ state: 'pending' });
    invitation(call);
    expect((await servers.calls.post(`/api/calls/${call}/invite`, { participant_type: 'visitor' }, as(ANN))).status).toBe(200);
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(told[0].payload).toMatchObject({ kind: 'call:incoming', call_id: call });
    return { token: told[0].payload.token, call };
  },
  'the visitor who found the ringing call by asking': async () => {
    const call = chatCall({ state: 'ringing' });
    invitation(call);
    const { status, body, text } = await widget.post(`/api/widget/calls/${call}/visitor-token`, { workspace_id: WS }, await chatVisitor());
    expect(status, text).toBe(200);
    return { token: body.token, call };
  },
  'a member of a colleague call': async () => {
    const call = chatCall({
      entry_source: TEAM_CALL_ENTRY_SOURCE, context_type: 'internal', initiated_by: ANN,
      metadata: { team_call: { caller_user_id: ANN, callee_user_id: BOB, channel: 'video' } },
    });
    const { status, body, text } = await team.post(`/api/team-calls/${call}/token`, { screen_share: { view: true, start: true } }, as(ANN));
    expect(status, text).toBe(200);
    expect(body).not.toHaveProperty('screen_share');
    return { token: body.token, call };
  },
};

beforeEach(async () => {
  for (const level of ['warn', 'error', 'log'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  told.length = 0;
  __resetWidgetRateLimitsForTests();
  await freshWorld();
});

describe.each(Object.keys(DOORS))('%s', (name) => {
  it('may publish a camera and a microphone and nothing else, and says nothing of itself', async () => {
    const { token, call } = await DOORS[name]();
    const claims = claimsOf(token);
    expect(claims.video).toEqual({
      room: roomOf(call), roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true, canPublishSources: ['camera', 'microphone'],
    });
    expect(claims).not.toHaveProperty('attributes');
    // The other side reads the token's name and identity: who it is stays here (CLAUDE.md).
    const said = JSON.stringify(claims);
    for (const secret of [ANN, BOB, 'sara@shop.example']) expect(said, secret).not.toContain(secret);
    expect(rowOf(call).screen_share).toBeNull();
  });
});
