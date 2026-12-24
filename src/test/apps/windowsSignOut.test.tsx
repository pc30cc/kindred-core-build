/**
 * A shared computer: the person who signs in next to the older Windows app
 * finds nothing of the one who signed out. Someone whose session merely ended
 * finds their unsent text again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { answer, installWebyar, loadWindowsApp, offline, type WindowsAnswer, type WindowsRequest } from './windowsElectron';

const WS = { id: 'ws-1', name: 'Shop' };
const SARA = { id: 'sara', email: 'sara@example.com' };
const REZA = { id: 'reza', email: 'reza@example.com' };
const SONNER = { sonner: { toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }), Toaster: () => null } };
const PLAN = { features: { inbox_team_chat: { value: true } } };
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
type Answer = WindowsAnswer | Promise<WindowsAnswer>;
const never = new Promise<WindowsAnswer>(() => undefined);

let page: ReturnType<typeof installWebyar>;
let who: typeof SARA;
let respond: (req: WindowsRequest) => Answer | undefined;
let badge: ReturnType<typeof vi.fn>;
let revoked: string[];

/** What the server answers Sara: a chat of hers, a colleague, her switches. */
function serve(req: WindowsRequest): Answer {
  const own = respond(req);
  if (own) return own;
  const chat = { id: 'c-1', workspace_id: WS.id, status: 'open', ai_state: 'human_active', unread_count: 3, contacts: { name: `Visitor of ${who.id}` } };
  if (req.path === '/api/workspaces') return answer({ workspaces: [WS] });
  if (req.path === '/api/conversations') return answer({ conversations: [chat] });
  if (/\/messages$/.test(req.path)) return answer({ messages: [] });
  if (/\/notes$/.test(req.path)) return answer({ notes: [] });
  if (req.path === '/api/workspace-members') return answer({ members: [] });
  if (req.path === '/api/team-chat/colleagues') return answer({ colleagues: [{ user_id: 'peer', full_name: `Colleague of ${who.id}` }], total_unread: 0 });
  if (req.path === '/api/availability') return answer({ status: { state: who === SARA ? 'online' : 'offline' }, prefs: {} });
  if (req.path === '/api/notifications/prefs') return answer({ prefs: { disable_all: false, push_scope: 'all' } });
  if (req.path.startsWith('/api/plans/workspace/')) return answer(PLAN);
  return answer({});
}

async function openApp() {
  page = installWebyar(serve);
  badge = vi.fn(async () => undefined);
  Object.assign(page.bridge.api, { login: async () => answer({ user: who }) });
  Object.assign(page.bridge.app, {
    desktopConfig: async () => ({ realtime: { enabled: false }, polling: { withRealtimeSeconds: 120 } }),
    onNotificationClick: () => () => undefined,
    onFocusChange: () => () => undefined,
    onUpdateState: () => () => undefined,
    updateState: async () => ({ kind: 'idle' }),
    windowsNotificationsEnabled: async () => true,
    getSettings: async () => ({}),
    setTitleBarTheme: async () => undefined,
    info: async () => ({ apiOrigin: '' }),
    setBadge: badge,
  });
  const app = loadWindowsApp({
    app: 'renderer/src/store/app.ts',
    root: 'renderer/src/App.tsx',
    inbox: 'renderer/src/features/inbox/inboxStore.ts',
    team: 'renderer/src/features/colleagues/colleaguesStore.ts',
    files: 'renderer/src/lib/attachments.ts',
  }, SONNER);
  render(<app.root.App />);
  await pass();
  const store = app.app.useApp;
  return Object.assign(app, {
    state: () => store.getState(),
    signOut: async () => { await act(async () => { await store.getState().signOut(); }); await pass(); },
    signIn: async (user: typeof SARA) => {
      who = user;
      fireEvent.change(document.querySelector('input[type="email"]')!, { target: { value: user.email } });
      fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: 'x' } });
      fireEvent.submit(document.querySelector('form')!);
      await pass();
      expect(store.getState().session).toEqual({ kind: 'signedIn', user });
    },
    openChat: async () => { act(() => store.getState().openConversation('c-1')); await pass(); },
  });
}
const box = () => document.querySelector('textarea')!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, { get: () => () => undefined, set: () => true })) as never;
  HTMLCanvasElement.prototype.toDataURL = () => '';
  revoked = [];
  URL.createObjectURL = () => 'blob:sara';
  URL.revokeObjectURL = (url) => { revoked.push(url); };
  localStorage.clear();
  localStorage.setItem('app.language', 'en');
  who = SARA;
  respond = (req) => (req.path === '/api/auth/session' ? answer({ user: who }) : undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Windows (Electron): the next person on the same computer', () => {
  it('finds none of the unsent text and files', async () => {
    const app = await openApp();
    await app.openChat();
    fireEvent.change(box(), { target: { value: 'Written by Sara' } });
    fireEvent.paste(box(), { clipboardData: { files: [{ name: 'photo.png', type: 'image/png', size: 1, arrayBuffer: async () => new ArrayBuffer(1) }] } });
    await pass();
    expect(screen.queryByText('photo.png')).not.toBeNull();
    await app.signOut();
    expect(revoked).toContain('blob:sara');
    await app.signIn(REZA);
    await app.openChat();
    expect(box().value).toBe('');
    expect(screen.queryByText('photo.png')).toBeNull();
  });

  it('sees none of the lists while their own load', async () => {
    const app = await openApp();
    expect(screen.queryByText('Visitor of sara')).not.toBeNull();
    app.inbox.useInbox.setState({ filter: 'resolved', quick: 'mine', search: 'x', fields: { name: 'x', email: '', subject: '' } });
    await app.signOut();
    respond = (req) => (/^\/api\/(conversations|team-chat|availability)/.test(req.path) ? never : undefined);
    await app.signIn(REZA);
    expect(screen.queryByText('Visitor of sara')).toBeNull();
    expect(app.team.useColleagues.getState().data).toBeNull();
    expect(app.inbox.useInbox.getState()).toMatchObject({ filter: 'open', quick: 'all', search: '', fields: { name: '', email: '', subject: '' } });
    expect(screen.queryByRole('button', { name: 'You are online' })).toBeNull();
  });

  it('gets the taskbar without the count', async () => {
    const app = await openApp();
    expect(badge).toHaveBeenLastCalledWith(3, '');
    await app.signOut();
    expect(badge).toHaveBeenLastCalledWith(0, null);
  });

  it('asks the server for a file again', async () => {
    const app = await openApp();
    await app.files.attachmentBlob('f-1', 'image/png');
    await app.signOut();
    await app.signIn(REZA);
    await app.files.attachmentBlob('f-1', 'image/png');
    expect(page.sent('GET', '/api/conversation-attachments/f-1/file')).toHaveLength(2);
  });

  it('cannot change their notification settings before they are read', async () => {
    const app = await openApp();
    const open = async () => {
      act(() => app.state().go('settings'));
      await pass();
      fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
      await pass();
    };
    await open();
    const enabled = () => screen.getAllByRole('switch').filter((s) => !(s as HTMLButtonElement).disabled).length;
    expect(enabled()).toBeGreaterThan(1);
    await app.signOut();
    respond = (req) => (/notification/.test(req.path) ? never : undefined);
    await app.signIn(REZA);
    await open();
    // Only this computer's own switch, which is not the account's.
    expect(enabled()).toBeLessThanOrEqual(1);
  });

  it('gets nothing from a request of the one before that was still on its way', async () => {
    const app = await openApp();
    await app.openChat();
    let fail: (a: WindowsAnswer) => void = () => undefined;
    let expire: (a: WindowsAnswer) => void = () => undefined;
    respond = (req) => {
      if (req.path === '/api/conversations/send-message') return new Promise((r) => { fail = r; });
      if (req.path === '/api/account/me') return new Promise((r) => { expire = r; });
      return undefined;
    };
    fireEvent.change(box(), { target: { value: 'Written by Sara' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    void app.state().loadProfile();
    await pass();
    respond = () => undefined;
    await app.signOut();
    await app.signIn(REZA);
    fail(offline);
    expire({ ok: false, kind: 'unauthorized', status: 401 });
    await pass();
    expect(app.state().session).toEqual({ kind: 'signedIn', user: REZA });
    await app.openChat();
    expect(box().value).toBe('');
  });
});

describe('Windows (Electron): a session that ended by itself', () => {
  async function expire() {
    const app = await openApp();
    await app.openChat();
    fireEvent.change(box(), { target: { value: 'Written by Sara' } });
    respond = () => ({ ok: false, kind: 'unauthorized', status: 401 });
    await pass(30_000);
    expect(app.state().session.kind).toBe('signedOut');
    respond = () => undefined;
    return app;
  }

  it('leaves the text to the same person', async () => {
    const app = await expire();
    await app.signIn(SARA);
    await app.openChat();
    expect(box().value).toBe('Written by Sara');
  });

  it('leaves nothing to another one', async () => {
    const app = await expire();
    await app.signIn(REZA);
    await app.openChat();
    expect(box().value).toBe('');
  });
});
