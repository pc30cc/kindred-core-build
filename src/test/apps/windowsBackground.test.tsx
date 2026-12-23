/**
 * What the older Windows app does behind the open screen: it asks again when
 * the realtime socket closes and when it is back, and what it read for one
 * workspace never counts for the next.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { answer, installWebyar, loadWindowsApp, refusal, type WindowsAnswer, type WindowsRequest } from './windowsElectron';

const A = { id: 'ws-a', name: 'Shop A' };
const B = { id: 'ws-b', name: 'Shop B' };
const ME = { id: 'me', email: 'me@example.com' };
const SONNER = { sonner: { toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) } };
const PLAN = { features: { inbox_team_chat: { value: true } } };
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
type Answer = WindowsAnswer | Promise<WindowsAnswer>;
const later = () => {
  let give!: (value: WindowsAnswer) => void;
  const promise = new Promise<WindowsAnswer>((r) => { give = r; });
  return { promise, give: async (value: WindowsAnswer) => { give(value); await pass(); } };
};

/** Centrifugo as the app speaks to it: it takes the connection and the subscription. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: () => void;
  constructor() {
    FakeSocket.all.push(this);
    setTimeout(() => this.onopen?.(), 0);
  }
  send(data: string) {
    const frame = JSON.parse(data);
    const reply = frame.connect ? { id: frame.id, connect: {} } : frame.subscribe ? { id: frame.id, subscribe: {} } : null;
    if (reply) setTimeout(() => this.onmessage?.({ data: JSON.stringify(reply) }), 0);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    // As in a browser: after the code that closed it has run.
    setTimeout(() => this.onclose?.(), 0);
  }
}

let page: ReturnType<typeof installWebyar>;
let notify: ReturnType<typeof vi.fn>;
let conversations: (workspace: string) => Answer;
let colleagues: (workspace: string) => Answer;
let channels: (workspace: string) => Answer;
let subscribe: () => Answer;

function serve(req: WindowsRequest): Answer {
  const workspace = String(req.query?.workspace_id);
  if (req.path === '/api/conversations') return conversations(workspace);
  if (req.path === '/api/team-chat/colleagues') return colleagues(workspace);
  if (req.path === '/api/plugins/catalog') return channels(workspace);
  if (req.path === '/api/realtime/operator-connect') return answer({ vendor: 'centrifugo', ws_url: 'ws://localhost/ws', token: 't' });
  if (req.path === '/api/realtime/operator-inbox-subscribe') return subscribe();
  if (req.path.startsWith('/api/plans/workspace/')) return answer(PLAN);
  return answer({});
}

async function start(realtime: boolean) {
  page = installWebyar(serve);
  notify = vi.fn(async () => undefined);
  Object.assign(page.bridge.app, {
    desktopConfig: async () => ({ realtime: { enabled: realtime }, polling: { withRealtimeSeconds: 120 } }),
    onNotificationClick: () => () => undefined,
    onFocusChange: () => () => undefined,
    setBadge: async () => undefined,
    getSettings: async () => ({ desktopNotifications: true, notificationSound: true }),
    isFocused: async () => false,
    notify,
  });
  const app = loadWindowsApp({
    app: 'renderer/src/store/app.ts',
    inbox: 'renderer/src/features/inbox/inboxStore.ts',
    team: 'renderer/src/features/colleagues/colleaguesStore.ts',
    sync: 'renderer/src/features/notifications/BackgroundSync.tsx',
  }, SONNER);
  app.app.useApp.setState({ session: { kind: 'signedIn', user: ME }, workspaces: [A, B], workspace: A, plan: { kind: 'loaded', value: PLAN } });
  render(<app.sync.BackgroundSync />);
  await pass(10);
  return Object.assign(app, { to: async (w: typeof A) => { act(() => app.app.useApp.getState().selectWorkspace(w)); await pass(10); } });
}
const asked = () => page.sent('GET', '/api/conversations').length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, { get: () => () => undefined, set: () => true })) as never;
  HTMLCanvasElement.prototype.toDataURL = () => '';
  FakeSocket.all = [];
  localStorage.clear();
  localStorage.setItem('app.language', 'en');
  conversations = () => answer({ conversations: [] });
  colleagues = () => answer({ colleagues: [], total_unread: 0 });
  channels = () => answer({ items: [] });
  subscribe = () => answer({ vendor: 'centrifugo', channel: 'c', token: 't' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Windows (Electron): when the realtime socket drops', () => {
  it('asks at once, keeps the short cadence while it is down, and asks again when it is back', async () => {
    await start(true);
    expect(FakeSocket.all).toHaveLength(1);
    await pass(15_000);
    let before = asked();
    await pass(30_000);
    // Connected: the safety net is slow.
    expect(asked()).toBe(before);

    // The network is gone: the socket cannot come back for a while.
    const serveConnect = page.bridge.api.request;
    page.bridge.api.request = async (req) => (req.path === '/api/realtime/operator-connect' ? { ok: false, kind: 'transport' } : serveConnect(req));
    act(() => FakeSocket.all[0].close());
    await pass();
    expect(asked()).toBe(before + 1);
    await pass(25_000);
    expect(asked()).toBe(before + 3);

    page.bridge.api.request = serveConnect;
    before = asked();
    for (let i = 0; FakeSocket.all.length < 2; i++) {
      expect(i).toBeLessThan(60);
      await pass(1000);
    }
    await pass(1000);
    const back = asked();
    expect(back).toBeGreaterThan(before);
    await pass(60_000);
    expect(asked()).toBe(back);
  });

  it('asks at once when a renewal closes the socket and the new one does not open', async () => {
    subscribe = () => answer({ vendor: 'centrifugo', channel: 'c', token: 't', expires_at: Date.now() + 180_000 });
    await start(true);
    await pass(50_000);
    const before = asked();
    // The renewal comes two minutes before the token ends; this time nothing answers it.
    const open = FakeSocket.prototype.send;
    vi.spyOn(FakeSocket.prototype, 'send').mockImplementation(function (this: FakeSocket, data: string) {
      if (this === FakeSocket.all[0]) open.call(this, data);
      else this.close();
    });
    await pass(15_000);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
    expect(asked()).toBe(before + 1);
  });

  it('does not ask again and again for a channel the role is refused', async () => {
    subscribe = () => refusal(403, 'inbox_not_allowed');
    await start(true);
    await pass(4 * 60_000);
    expect(page.sent('POST', '/api/realtime/operator-inbox-subscribe')).toHaveLength(1);
    // The role may have changed.
    await pass(2 * 60_000);
    expect(page.sent('POST', '/api/realtime/operator-inbox-subscribe')).toHaveLength(2);
  });
});

describe('Windows (Electron): an answer for the workspace that was left', () => {
  const chat = (id: string, workspace_id: string) => ({ id, workspace_id, status: 'open', unread_count: 1, contacts: { name: id }, last_message: { body: 'hi', sender_type: 'contact', created_at: '2026-01-01T00:00:00Z' } });

  it('raises no notification and no count in the next one', async () => {
    const slow = later();
    conversations = (w) => (w === A.id ? slow.promise : answer({ conversations: [chat('b', B.id)] }));
    const { app, to } = await start(false);
    await to(B);
    await slow.give(answer({ conversations: [chat('a1', A.id), chat('a2', A.id)] }));
    expect(app.useApp.getState().inboxUnread).toBe(1);
    await pass(60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not put its colleagues in the next one\'s list, nor leaves them there while it loads', async () => {
    const list = (id: string) => answer({ colleagues: [{ user_id: id, full_name: id, unread: 2 }], total_unread: 2 });
    colleagues = () => list('of-a');
    const { team, to } = await start(false);
    expect(team.useColleagues.getState().data.colleagues[0].user_id).toBe('of-a');
    const slow = later();
    colleagues = () => slow.promise;
    const late = team.refreshColleagues(A.id);
    colleagues = () => new Promise(() => undefined);
    await to(B);
    expect(team.useColleagues.getState().data).toBeNull();
    await slow.give(list('of-a'));
    await late;
    expect(team.useColleagues.getState().data).toBeNull();
  });

  it('does not put its channels in the next one\'s inbox', async () => {
    const slow = later();
    const item = (slug: string) => ({ slug, installed: true, supportsInbox: true, planAllowed: true });
    channels = (w) => (w === A.id ? slow.promise : answer({ items: [item('telegram')] }));
    const { app, inbox } = await start(false);
    const late = inbox.useInbox.getState().loadChannels(A.id);
    act(() => app.useApp.getState().selectWorkspace(B));
    await inbox.useInbox.getState().loadChannels(B.id);
    await slow.give(answer({ items: [item('bale')] }));
    await late;
    expect(inbox.useInbox.getState().channels).toEqual(['telegram']);
  });
});
