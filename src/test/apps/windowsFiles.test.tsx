/**
 * Several files sent at once from the older Windows app, one message each:
 * when one fails, only what was not sent goes back into the composer, and a
 * message that is sent again keeps its key, so the server answers a repeat
 * with the message it already has.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { answer, installWebyar, loadWindowsApp, offline, refusal, type WindowsAnswer, type WindowsRequest } from './windowsElectron';

const WS = { id: 'ws-1', name: 'Shop' };
const ME = { id: 'me', email: 'me@example.com' };
const SONNER = { sonner: { toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) } };
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** Answers for the uploads, by file name; anything not named here is taken. */
let uploads: Record<string, WindowsAnswer>;
/** What the message route answers, by body. The message is stored all the same. */
let lost: Set<string>;
let page: ReturnType<typeof installWebyar>;

const MESSAGES = /^\/api\/(conversations\/send-message|team-chat\/messages)$/;
const sentMessages = () => page.sent('POST', MESSAGES).map((r) => ({ body: r.body!.body, file: r.body!.attachment_id, key: r.body!.client_message_id }));

function serve(extra: (req: WindowsRequest) => WindowsAnswer | undefined) {
  page = installWebyar((req) => {
    const own = extra(req);
    if (own) return own;
    if (req.path === '/api/conversation-attachments/init') {
      const name = String(req.body!.file_name);
      return uploads[name] ?? answer({ attachment_id: name });
    }
    if (MESSAGES.test(req.path)) {
      const body = String(req.body!.body);
      if (lost.delete(body)) return offline;
    }
    return answer({});
  });
}

async function openChat() {
  serve((req) => {
    if (req.path === '/api/conversations/c-1/messages') return answer({ messages: [] });
    if (req.path === '/api/conversations/c-1/notes') return answer({ notes: [] });
    if (req.path === '/api/workspace-members') return answer({ members: [] });
    return undefined;
  });
  const { app, pane } = loadWindowsApp({ app: 'renderer/src/store/app.ts', pane: 'renderer/src/features/chat/ChatPane.tsx' }, SONNER);
  app.useApp.setState({ session: { kind: 'signedIn', user: ME }, workspace: WS, detailsOpen: false });
  render(<pane.ChatPane conversation={{ id: 'c-1', workspace_id: WS.id, status: 'open', ai_state: 'human_active', contacts: { name: 'Visitor' } }} />);
  await pass();
}
async function openColleague() {
  serve((req) => {
    if (req.path === '/api/team-chat/colleagues') return answer({ colleagues: [{ user_id: 'peer', full_name: 'Sara' }] });
    if (req.path === '/api/team-chat/thread') return answer({ me: ME.id, messages: [] });
    return undefined;
  });
  const { app, section } = loadWindowsApp({ app: 'renderer/src/store/app.ts', section: 'renderer/src/features/colleagues/ColleaguesSection.tsx' }, SONNER);
  app.useApp.setState({ session: { kind: 'signedIn', user: ME }, workspace: WS, colleagueId: 'peer', section: 'colleagues' });
  render(<section.ColleaguesSection />);
  await pass();
}

const box = () => document.querySelector('textarea')!;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const waiting = () => screen.queryAllByText(/^[abc]\.pdf$/).map((e) => e.textContent);
const send = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await pass();
};
/** The person pastes three files into the composer. */
async function attach() {
  const files = ['a.pdf', 'b.pdf', 'c.pdf'].map((name) => ({ name, type: 'application/pdf', size: 1, arrayBuffer: async () => new ArrayBuffer(1) }));
  fireEvent.paste(box(), { clipboardData: { files } });
  await pass();
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem('app.language', 'en');
  uploads = {};
  lost = new Set();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

for (const [where, open] of [['a visitor chat', openChat], ['a colleague thread', openColleague]] as const) {
  describe(`Windows (Electron): several files at once in ${where}`, () => {
    it('hands back only the files that were not sent', async () => {
      await open();
      type('the caption');
      await attach();
      uploads['b.pdf'] = refusal(415);
      await send();
      expect(sentMessages()).toMatchObject([{ body: 'the caption', file: 'a.pdf' }]);
      expect(waiting()).toEqual(['b.pdf', 'c.pdf']);
      expect(box().value).toBe('');

      uploads = {};
      await send();
      expect(sentMessages()).toMatchObject([{ body: 'the caption', file: 'a.pdf' }, { body: '', file: 'b.pdf' }, { body: '', file: 'c.pdf' }]);
      expect(waiting()).toEqual([]);
    });

    it('hands the caption back with every file when the first one failed', async () => {
      await open();
      type('the caption');
      await attach();
      uploads['a.pdf'] = offline;
      await send();
      expect(sentMessages()).toEqual([]);
      expect(waiting()).toEqual(['a.pdf', 'b.pdf', 'c.pdf']);
      expect(box().value).toBe('the caption');
    });
  });
}

describe('Windows (Electron): a file on a slow line', () => {
  it('gets ten minutes to go up and to come down', async () => {
    const client = loadWindowsApp({ client: 'renderer/src/api/client.ts' }).client.api;
    serve(() => undefined);
    await client.uploadAttachment({ workspaceId: WS.id, conversationId: 'c-1', fileName: 'a.pdf', mimeType: 'application/pdf', data: new Uint8Array([1]) });
    await client.attachmentData('a.pdf');
    await client.uploadAvatar(new Uint8Array([1]), 'image/png', 'me.png');
    const limits = page.requests.filter((r) => /\/(upload|file|avatar)$/.test(r.path)).map((r) => r.timeoutMs);
    expect(limits).toEqual([600_000, 600_000, 600_000]);
  });
});

describe('Windows (Electron): a visitor message sent again', () => {
  it('keeps its key when the answer to it was lost, with and without a file', async () => {
    await openChat();
    type('hello');
    lost.add('hello');
    await send();
    expect(box().value).toBe('hello');
    await send();
    type('the caption');
    await attach();
    lost.add('the caption');
    await send();
    await send();
    const sent = sentMessages();
    expect(sent.map((m) => m.body)).toEqual(['hello', 'hello', 'the caption', 'the caption', '', '']);
    expect(sent[0].key).toBe(sent[1].key);
    expect(sent[2].key).toBe(sent[3].key);
    expect(new Set(sent.map((m) => m.key)).size).toBe(4);
  });

  it('gets a new key once it says something else', async () => {
    await openChat();
    type('hello');
    lost.add('hello');
    await send();
    type('hello there');
    await send();
    type('hello');
    await send();
    expect(new Set(sentMessages().map((m) => m.key)).size).toBe(3);
  });

  it('keeps what was typed while the send was failing', async () => {
    await openChat();
    type('first');
    lost.add('first');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    type('second');
    await pass();
    expect(box().value).toBe('first\nsecond');
  });
});
