/**
 * What the older Windows app asks of the server, seen at `window.webyar`:
 * the queue it lists, the read marks of an open colleague thread, the profile
 * and the photo it saves, the chat a notification opens, and a start without
 * a connection.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { answer, installWebyar, loadWindowsApp, offline, refusal, type WindowsRequest, type WindowsAnswer } from './windowsElectron';

const WS = { id: 'ws-1', name: 'Shop' };
const ME = { id: 'me', email: 'me@example.com' };
const SONNER = { sonner: { toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) } };

/** Lets everything already answered settle, then moves the clock. */
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  localStorage.clear();
  localStorage.setItem('app.language', 'en');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Windows (Electron): the "Needs human" queue', () => {
  it('asks with the name the server reads, over every status its count covers', async () => {
    const { requests } = installWebyar(() => answer({ conversations: [] }));
    const { client } = loadWindowsApp({ client: 'renderer/src/api/client.ts' });
    await client.api.conversations(WS.id, 'needsHuman');
    expect(requests[0].query).toEqual({ workspace_id: WS.id, queue: 'main', status: 'open,pending,resolved', needs_human: 'true' });
  });
});

describe('Windows (Electron): an open colleague thread', () => {
  const PEER = 'peer';
  let messages: { id: string; sender_id: string; recipient_id: string; body: string; created_at: string; read_at: string | null }[];
  const say = (id: string) => messages.push({ id, sender_id: PEER, recipient_id: ME.id, body: id, created_at: new Date().toISOString(), read_at: null });
  let markRead: () => WindowsAnswer;

  async function openThread() {
    const page = installWebyar((req: WindowsRequest) => {
      if (req.path === '/api/team-chat/colleagues') return answer({ colleagues: [{ user_id: PEER, full_name: 'Sara' }], total_unread: 0 });
      if (req.path === '/api/team-chat/thread') return answer({ me: ME.id, messages: messages.map((m) => ({ ...m })) });
      if (req.path === '/api/team-chat/read') return markRead();
      return answer({});
    });
    const { app, section } = loadWindowsApp({ app: 'renderer/src/store/app.ts', section: 'renderer/src/features/colleagues/ColleaguesSection.tsx' }, SONNER);
    app.useApp.setState({ session: { kind: 'signedIn', user: ME }, workspace: WS, colleagueId: PEER, section: 'colleagues' });
    render(<section.ColleaguesSection />);
    await pass();
    return page;
  }

  beforeEach(() => {
    messages = [];
    markRead = () => {
      messages.forEach((m) => { m.read_at = new Date().toISOString(); });
      return answer();
    };
  });

  it('marks every message that arrives while it is being read, not only the first', async () => {
    const page = await openThread();
    for (const [i, id] of ['one', 'two', 'three'].entries()) {
      say(id);
      await pass(20_000);
      expect(page.sent('POST', '/api/team-chat/read')).toHaveLength(i + 1);
    }
    // Nothing new, nothing to mark.
    await pass(30_000);
    expect(page.sent('POST', '/api/team-chat/read')).toHaveLength(3);
  });

  it('marks again after a mark the server did not take', async () => {
    const taken = markRead;
    markRead = () => offline;
    say('one');
    const page = await openThread();
    expect(page.sent('POST', '/api/team-chat/read')).toHaveLength(1);
    markRead = taken;
    await pass(10_000);
    expect(page.sent('POST', '/api/team-chat/read')).toHaveLength(2);
    expect(messages[0].read_at).not.toBeNull();
  });
});

describe('Windows (Electron): saving the name', () => {
  it('changes the name only and leaves the saved language alone', async () => {
    const page = installWebyar((req) => (req.path === '/api/account/me' ? answer({ id: ME.id, email: ME.email, profile: { full_name: 'Sara', preferred_locale: 'tr' } }) : answer({})));
    const { app, section } = loadWindowsApp({ app: 'renderer/src/store/app.ts', section: 'renderer/src/features/settings/SettingsSection.tsx' }, SONNER);
    app.useApp.setState({ session: { kind: 'signedIn', user: ME }, workspace: WS });
    render(<section.SettingsSection />);
    await pass();
    fireEvent.change(screen.getByDisplayValue('Sara'), { target: { value: 'Sara N.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await pass();
    const [patch] = page.sent('PATCH', '/api/account/me');
    expect(Object.entries(patch.body!)).toEqual([['full_name', 'Sara N.']]);
  });
});

describe('Windows (Electron): a new profile photo', () => {
  const NEW = 'https://files.example.com/new.png';
  let account: () => WindowsAnswer;
  let toast: ReturnType<typeof vi.fn> & { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  async function upload() {
    toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
    installWebyar((req) => {
      if (req.path === '/api/account/avatar') return answer({ success: true, url: NEW, fileKey: 'k', provider: 'resolved' });
      if (req.path === '/api/account/me') return account();
      return answer({});
    });
    const { app, section } = loadWindowsApp({ app: 'renderer/src/store/app.ts', section: 'renderer/src/features/settings/SettingsSection.tsx' }, { sonner: { toast } });
    app.useApp.setState({ session: { kind: 'signedIn', user: ME }, workspace: WS });
    render(<section.SettingsSection />);
    await pass();
    return { store: app.useApp, choose: async () => {
      fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [{ name: 'me.png', type: 'image/png', size: 1, arrayBuffer: async () => new ArrayBuffer(1) }] } });
      await pass();
    } };
  }
  const profile = (avatar_url: string | null) => () => answer({ id: ME.id, email: ME.email, profile: { full_name: 'Sara', avatar_url } });
  beforeEach(() => { account = profile(null); });

  it('shows at once', async () => {
    const { store, choose } = await upload();
    account = profile(NEW);
    await choose();
    expect(store.getState().profile?.avatar_url).toBe(NEW);
    expect(document.querySelector(`img[src="${NEW}"]`)).not.toBeNull();
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it('is reported as saved even when the account cannot be read again', async () => {
    const { choose } = await upload();
    account = () => offline;
    await choose();
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('Windows (Electron): deleting an account that still owns workspaces', () => {
  for (const [language, list] of [['en', 'Shop A, Shop B'], ['tr', 'Shop A, Shop B'], ['fa', 'Shop A، Shop B']]) {
    it(`lists them with the comma of the language (${language})`, async () => {
      localStorage.setItem('app.language', language);
      installWebyar((req) => (req.method === 'DELETE' ? { ok: false, kind: 'server', status: 409, body: { error: 'owns_workspaces', workspaces: ['Shop A', 'Shop B'] } } : answer({})));
      const { app, section, i18n } = loadWindowsApp({ app: 'renderer/src/store/app.ts', section: 'renderer/src/features/settings/SettingsSection.tsx', i18n: 'renderer/src/i18n/index.ts' }, SONNER);
      const t = (key: string) => i18n.translate(language, key);
      const press = async (key: string) => { fireEvent.click(screen.getAllByText(t(key)).at(-1)!); await pass(); };
      app.useApp.setState({ session: { kind: 'signedIn', user: ME }, workspace: WS });
      render(<section.SettingsSection />);
      await press('security');
      await press('deleteAccount');
      fireEvent.change(screen.getAllByPlaceholderText(t('passwordLabel')).at(-1)!, { target: { value: 'x' } });
      await pass();
      const buttons = () => screen.getAllByRole('button', { name: t('deleteAccountFinal') });
      fireEvent.click(buttons().at(-1)!);
      await pass();
      fireEvent.click(buttons().at(-1)!);
      await pass();
      expect(document.body.textContent).toContain(list);
    });
  }
});

describe('Windows (Electron): clicking a chat notification', () => {
  const OTHER = { id: 'ws-2', name: 'Second shop' };
  const chat = (id: string, workspace_id = WS.id, status = 'open') => ({ id, workspace_id, status, ai_state: 'human_active', contacts: { name: `Visitor ${id}` } });
  let click: (payload: object) => Promise<void>;

  async function openInbox(filter: string) {
    const all = [chat('new'), chat('done', WS.id, 'resolved'), chat('away', OTHER.id)];
    const page = installWebyar((req) => {
      if (req.path === '/api/conversations') return answer({ conversations: all.filter((c) => c.workspace_id === req.query!.workspace_id && String(req.query!.status).split(',').includes(c.status)) });
      if (/\/messages$/.test(req.path)) return answer({ messages: [] });
      if (/\/notes$/.test(req.path)) return answer({ notes: [] });
      if (req.path === '/api/workspace-members') return answer({ members: [] });
      return answer({});
    });
    let onClick: (payload: object) => void = () => undefined;
    Object.assign(page.bridge.app, {
      desktopConfig: async () => ({ realtime: { enabled: false }, polling: { withRealtimeSeconds: 120 } }),
      onNotificationClick: (l: typeof onClick) => { onClick = l; return () => undefined; },
      onFocusChange: () => () => undefined,
      setBadge: async () => undefined,
      getSettings: async () => ({}),
    });
    click = async (payload) => { await act(async () => onClick(payload)); await pass(); };
    const { app, inbox, section, sync } = loadWindowsApp({
      app: 'renderer/src/store/app.ts',
      inbox: 'renderer/src/features/inbox/inboxStore.ts',
      section: 'renderer/src/features/inbox/InboxSection.tsx',
      sync: 'renderer/src/features/notifications/BackgroundSync.tsx',
    }, SONNER);
    app.useApp.setState({ session: { kind: 'signedIn', user: ME }, workspace: WS, workspaces: [WS, OTHER], detailsOpen: false, plan: { kind: 'loaded', value: { features: { inbox_needs_human: { value: true } } } } });
    inbox.useInbox.setState({ filter });
    render(<><sync.BackgroundSync /><section.InboxSection /></>);
    await pass();
    return inbox.useInbox;
  }
  const composer = () => document.querySelector('textarea');

  it('opens the chat while the inbox shows another queue', async () => {
    const store = await openInbox('resolved');
    await click({ kind: 'conversation', id: 'new', workspaceId: WS.id });
    expect(composer()).not.toBeNull();
    expect(store.getState().filter).toBe('open');
  });

  it('opens a chat of another workspace', async () => {
    await openInbox('resolved');
    await click({ kind: 'conversation', id: 'away', workspaceId: OTHER.id });
    expect(composer()).not.toBeNull();
  });

  it('stays in a queue that has the chat', async () => {
    const store = await openInbox('needsHuman');
    await click({ kind: 'conversation', id: 'new', workspaceId: WS.id });
    expect(composer()).not.toBeNull();
    expect(store.getState().filter).toBe('needsHuman');
  });
});

describe('Windows (Electron): started without a connection', () => {
  let online: boolean;
  let workspaces: () => WindowsAnswer;

  async function start() {
    localStorage.setItem('session.user', JSON.stringify(ME));
    const page = installWebyar((req) => {
      if (!online) return offline;
      if (req.path === '/api/workspaces') return workspaces();
      if (req.path === '/api/account/me') return answer({ profile: { full_name: 'Sara' } });
      return answer({ plan: null });
    });
    const { app } = loadWindowsApp({ app: 'renderer/src/store/app.ts' });
    await act(() => app.useApp.getState().restore());
    return { page, state: () => app.useApp.getState(), app: app.useApp };
  }

  beforeEach(() => {
    online = false;
    workspaces = () => answer({ workspaces: [WS] });
  });

  it('asks for the workspaces again until they come', async () => {
    const { page, state } = await start();
    expect(state().session.kind).toBe('signedIn');
    expect(state().workspace).toBeNull();
    await pass(60_000);
    online = true;
    await pass(20_000);
    expect(state().workspace).toEqual(WS);
    expect(state().plan.kind).toBe('loaded');
    expect(state().profile).toEqual({ full_name: 'Sara' });
    const asked = page.sent('GET', '/api/workspaces').length;
    await pass(60_000);
    expect(page.sent('GET', '/api/workspaces')).toHaveLength(asked);
  });

  for (const event of ['online', 'focus']) {
    it(`asks at once on "${event}"`, async () => {
      const { page, state } = await start();
      online = true;
      await act(async () => { window.dispatchEvent(new Event(event)); });
      await pass();
      expect(state().workspace).toEqual(WS);
      const asked = page.sent('GET', '/api/workspaces').length;
      await act(async () => { window.dispatchEvent(new Event(event)); });
      await pass(60_000);
      expect(page.sent('GET', '/api/workspaces')).toHaveLength(asked);
    });
  }

  it('stops asking once the person is signed out', async () => {
    const { page, state } = await start();
    online = true;
    workspaces = () => ({ ok: false, kind: 'unauthorized', status: 401 });
    await pass(20_000);
    expect(state().session.kind).toBe('signedOut');
    const asked = page.sent('GET', '/api/workspaces').length;
    await pass(120_000);
    expect(page.sent('GET', '/api/workspaces')).toHaveLength(asked);
  });

  it('keeps an answer that comes after the sign-out off the screen', async () => {
    const { state } = await start();
    online = true;
    let reply: (a: WindowsAnswer) => void = () => undefined;
    workspaces = () => new Promise<WindowsAnswer>((r) => { reply = r; }) as unknown as WindowsAnswer;
    await pass(20_000);
    await act(async () => { await state().signOut(); });
    reply(answer({ workspaces: [WS] }));
    await pass();
    expect(state().workspace).toBeNull();
    expect(state().workspaces).toEqual([]);
  });

  it('keeps the workspace it has when a later read fails', async () => {
    const { state } = await start();
    online = true;
    await pass(20_000);
    workspaces = () => refusal(500);
    await act(() => state().loadWorkspaces());
    expect(state().workspace).toEqual(WS);
  });
});
