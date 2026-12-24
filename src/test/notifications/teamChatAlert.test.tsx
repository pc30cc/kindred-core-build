/**
 * A colleague's message is told on every page of the panel: the sender's
 * name, the way to the thread and the Inbox's chime. Not for one's own
 * message, the open thread, a call's line, a read message or a sender the
 * server's colleague list does not name; the notification settings decide.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const spies = vi.hoisted(() => ({ toast: vi.fn(), chime: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast: spies.toast }));
vi.mock('@/features/notifications/operatorMessageSound', async (orig) => ({
  ...(await orig<object>()), playOperatorChime: spies.chime,
}));

const { TEAM_MESSAGE_EVENT, setOpenTeamThread, useTeamChatAlerts } = await import('@/features/notifications/teamChatAlert');

const opened = vi.fn();
let colleagues: Array<Record<string, unknown>>;
let qc: QueryClient;

function Shell({ workspaceId = 'ws-1' }: { workspaceId?: string }) {
  useTeamChatAlerts({
    workspaceId, viewerId: 'me', body: 'New message', fallbackName: 'Colleague', openLabel: 'Open', onOpenThread: opened,
  });
  return null;
}
async function hear(detail: Record<string, unknown> = {}) {
  await act(async () => {
    window.dispatchEvent(new CustomEvent(TEAM_MESSAGE_EVENT, {
      detail: { workspace_id: 'ws-1', message_id: 'm1', sender_id: 'sara', recipient_id: 'me', ...detail },
    }));
    await new Promise((r) => setTimeout(r, 10));
  });
}

beforeEach(() => {
  colleagues = [{ user_id: 'sara', full_name: 'Sara', unread: 1, last_message: { body: 'secret words', call: null } }];
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ colleagues, total_unread: 1, me: 'me' }), {
    status: 200, headers: { 'content-type': 'application/json' },
  })));
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><Shell /></QueryClientProvider>);
});
afterEach(() => {
  cleanup();
  setOpenTeamThread(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  spies.toast.mockReset();
  spies.chime.mockReset();
  opened.mockReset();
});

describe('a colleague\'s message', () => {
  it('shows who wrote and opens the thread, with the chime and without the words', async () => {
    await hear();
    expect(spies.chime).toHaveBeenCalledTimes(1);
    expect(spies.toast).toHaveBeenCalledTimes(1);
    const [title, options] = spies.toast.mock.calls[0];
    expect(title).toBe('Sara');
    expect(JSON.stringify(options)).not.toContain('secret');
    options.action.onClick();
    expect(opened).toHaveBeenCalledWith('sara');
  });

  it('says nothing for one\'s own message, the open thread, another workspace', async () => {
    await hear({ sender_id: 'me', recipient_id: 'sara' });
    await hear({ workspace_id: 'ws-2' });
    setOpenTeamThread('sara');
    await hear();
    expect(spies.toast).not.toHaveBeenCalled();
    expect(spies.chime).not.toHaveBeenCalled();
  });

  it('nor for a sender the server does not list, a message already read, or a call\'s line', async () => {
    await hear({ sender_id: 'someone-else' });
    colleagues[0].unread = 0;
    await hear();
    colleagues[0] = { ...colleagues[0], unread: 1, last_message: { body: '', call: { id: 'c1' } } };
    await hear();
    expect(spies.toast).not.toHaveBeenCalled();
    expect(spies.chime).not.toHaveBeenCalled();
  });

  it('the open thread rings while nobody looks at the tab, without a notice over it', async () => {
    setOpenTeamThread('sara');
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    await hear();
    expect(spies.chime).toHaveBeenCalledTimes(1);
    expect(spies.toast).not.toHaveBeenCalled();
  });

  it('follows the notification settings: all off, the team chat off, no sound', async () => {
    const prefs = (p: Record<string, unknown>) => qc.setQueryData(['notification-prefs'], { prefs: p });
    prefs({ disable_all: true });
    await hear();
    prefs({ push_team_chat: false });
    await hear();
    expect(spies.toast).not.toHaveBeenCalled();
    prefs({ play_sound: false });
    await hear();
    expect(spies.toast).toHaveBeenCalledTimes(1);
    expect(spies.chime).not.toHaveBeenCalled();
  });
});
