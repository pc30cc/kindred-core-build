/**
 * What the older Windows app asks of the server, seen at `window.webyar`:
 * the queue it lists, the read marks of an open colleague thread, the profile
 * it saves, and a start without a connection.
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
