/**
 * The mailbox of the older Windows app: a mail goes out under an id of its
 * own, the same one when it is tried again, and gets the time a mail provider
 * needs. A photo going up gets the time of a file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { answer, installWebyar, loadWindowsApp, offline, type WindowsAnswer } from './windowsElectron';

const WS = { id: 'ws-1', name: 'Shop' };
const SEND = '/api/email-inbox/ws-1/send';
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const summary = { id: 't-1', subject: 'Order', isRead: true, participants: [{ email: 'customer@example.com' }] };

let send: () => WindowsAnswer;
let page: ReturnType<typeof installWebyar>;

async function open() {
  page = installWebyar((req) => {
    if (req.path === SEND) return send();
    if (req.path === '/api/email-inbox/ws-1/threads') return answer({ threads: [summary] });
    if (req.path === '/api/email-inbox/ws-1/threads/t-1') return answer({ thread: summary, messages: [] });
    if (req.path === '/api/plugins/gmail/connection') return answer({ connection: { connected: true, emailAddress: 'shop@example.com' } });
    return answer({});
  });
  const { app, email } = loadWindowsApp(
    { app: 'renderer/src/store/app.ts', email: 'renderer/src/features/email/EmailSection.tsx' },
    { sonner: { toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) } },
  );
  app.useApp.setState({ session: { kind: 'signedIn', user: { id: 'me', email: 'me@example.com' } }, workspace: WS, emailThreadId: 't-1' });
  render(<email.EmailSection />);
  await pass();
}
const sent = () => page.sent('POST', SEND);
const ids = () => sent().map((r) => String(r.body!.client_request_id));

/** Fails twice, changes the words, then sends the same words once more after they went. */
async function tryAgain(box: () => HTMLElement, press: () => Promise<void>) {
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  send = () => offline;
  type('It is on its way');
  await press();
  await press();
  type('It left today');
  await press();
  send = () => answer();
  type('It is on its way');
  await press();
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem('app.language', 'en');
  send = () => answer();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Windows (Electron): sending an e-mail', () => {
  it('sends a reply again under its own id, and a new one once it went', async () => {
    await open();
    const box = () => document.querySelector('textarea')!;
    const press = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await pass();
    };
    await tryAgain(box, press);
    fireEvent.change(box(), { target: { value: 'It is on its way' } });
    await press();

    const [first, repeat, changed, back, next] = ids();
    expect(sent()).toHaveLength(5);
    expect(first).toMatch(/^[A-Za-z0-9-]{8,100}$/);
    expect(repeat).toBe(first);
    expect(changed).not.toBe(first);
    expect(back).toBe(first);
    expect([first, changed]).not.toContain(next);
    expect(sent().every((r) => r.timeoutMs === 60_000)).toBe(true);
  });

  it('sends a new mail again under its own id', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'New email' }));
    await pass();
    const dialog = () => screen.getByRole('dialog');
    fireEvent.change(dialog().querySelectorAll('input')[0], { target: { value: 'customer@example.com' } });
    await tryAgain(
      () => dialog().querySelector('textarea')!,
      async () => {
        fireEvent.click([...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Send')!);
        await pass();
      },
    );

    const [first, repeat, changed, back] = ids();
    expect(sent()).toHaveLength(4);
    expect(repeat).toBe(first);
    expect(changed).not.toBe(first);
    expect(back).toBe(first);
  });

  it('forgets an id an hour after its last try', () => {
    const { lib } = loadWindowsApp({ lib: 'renderer/src/lib/sendIds.ts' });
    const keys = lib.createSendIds();
    const first = keys.idFor('ws-1', { body: 'hello' });
    vi.advanceTimersByTime(59 * 60_000);
    expect(keys.idFor('ws-1', { body: 'hello' })).toBe(first);
    vi.advanceTimersByTime(61 * 60_000);
    expect(keys.idFor('ws-1', { body: 'hello' })).not.toBe(first);
  });
});

describe('Windows (Electron): files', () => {
  it('gives a file or a photo going up the time of a file', async () => {
    page = installWebyar(() => answer({ attachment_id: 'a-1', profile: {} }));
    const { client } = loadWindowsApp({ client: 'renderer/src/api/client.ts' });
    const data = new Uint8Array([1, 2, 3]);
    await client.api.uploadAvatar(data, 'image/png', 'me.png');
    await client.api.uploadAttachment({ workspaceId: 'ws-1', conversationId: null, fileName: 'a.png', mimeType: 'image/png', data });
    expect(page.sent('POST', '/api/account/avatar')[0].timeoutMs).toBe(600_000);
    expect(page.sent('POST', '/api/conversation-attachments/a-1/upload')[0].timeoutMs).toBe(600_000);
    expect(page.sent('POST', '/api/conversation-attachments/init')[0].timeoutMs).toBeUndefined();
  });
});
