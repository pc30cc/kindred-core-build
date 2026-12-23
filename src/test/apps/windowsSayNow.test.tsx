/**
 * "Send with AI" in the older Windows app: the server may take its time, a
 * repeat keeps its key, and a chat the AI no longer holds gets the normal
 * composer with the text still in it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { answer, installWebyar, loadWindowsApp, offline, refusal, type WindowsAnswer } from './windowsElectron';

const WS = { id: 'ws-1', name: 'Shop' };
const SAY = '/api/ai-agent/conversations/c-1/ai-say-now';
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const chat = (ai_state: string) => ({ id: 'c-1', workspace_id: WS.id, status: 'open', ai_state, contacts: { name: 'Visitor' } });

let say: () => WindowsAnswer;
let listed: ReturnType<typeof chat>[];
let page: ReturnType<typeof installWebyar>;

async function open() {
  page = installWebyar((req) => {
    if (req.path === SAY) return say();
    if (req.path === '/api/conversations') return answer({ conversations: listed });
    if (req.path === '/api/conversations/c-1/messages') return answer({ messages: [] });
    if (req.path === '/api/conversations/c-1/notes') return answer({ notes: [] });
    if (req.path === '/api/workspace-members') return answer({ members: [] });
    return answer({});
  });
  const { app, inbox } = loadWindowsApp(
    { app: 'renderer/src/store/app.ts', inbox: 'renderer/src/features/inbox/InboxSection.tsx' },
    { sonner: { toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) } },
  );
  app.useApp.setState({ session: { kind: 'signedIn', user: { id: 'me', email: 'me@example.com' } }, workspace: WS, conversationId: 'c-1', detailsOpen: false });
  render(<inbox.InboxSection />);
  await pass();
}
const box = () => document.querySelector('textarea')!;
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await pass();
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem('app.language', 'en');
  listed = [chat('ai_managed')];
  say = () => answer();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Windows (Electron): "Send with AI"', () => {
  it('waits 90 seconds and repeats a lost request under the same key', async () => {
    await open();
    fireEvent.change(box(), { target: { value: 'we are on it' } });
    say = () => offline;
    await press('Send with AI');
    expect(box().value).toBe('we are on it');
    say = () => answer();
    await press('Send with AI');
    expect(box().value).toBe('');
    fireEvent.change(box(), { target: { value: 'we are on it' } });
    await press('Send with AI');

    const sent = page.sent('POST', SAY);
    expect(sent.map((r) => r.timeoutMs)).toEqual([90_000, 90_000, 90_000]);
    const keys = sent.map((r) => String(r.body!.client_message_id));
    expect(keys[0].length).toBeGreaterThanOrEqual(8);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('keeps the text and shows the normal composer when the AI no longer holds the chat', async () => {
    await open();
    fireEvent.change(box(), { target: { value: 'we are on it' } });
    say = () => refusal(409, 'not_ai_managed');
    listed = [];
    await press('Send with AI');
    expect(box().value).toBe('we are on it');
    expect(screen.queryByRole('button', { name: 'Send with AI' })).toBeNull();
    await press('Send');
    expect(page.sent('POST', '/api/conversations/send-message')[0].body).toMatchObject({ body: 'we are on it' });
  });
});
