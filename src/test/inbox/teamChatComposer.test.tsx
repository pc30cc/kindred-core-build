/**
 * The team chat's composer belongs to the colleague it is written to: its text
 * and its file stay with that colleague whatever chat is opened meanwhile, a
 * message that failed is back in it and says so, and a file that did not
 * upload holds the message until it is retried or removed.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

type Held = { args: Record<string, unknown>; ok: (value?: unknown) => void; fail: (message: string) => void };

const net = vi.hoisted(() => ({
  sends: [] as Held[], inits: [] as Held[], uploads: [] as Held[], deleted: [] as string[],
  micError: null as string | null,
}));
const toastSpy = vi.hoisted(() => vi.fn());

vi.mock('@/lib/conversations-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/conversations-api')>();
  const held = (list: 'inits' | 'uploads') => (args: Record<string, unknown>) => new Promise((resolve, reject) => {
    net[list].push({ args, ok: (v) => resolve(v ?? {}), fail: (m) => reject(new Error(m)) });
  });
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      initAttachment: held('inits'),
      uploadAttachment: held('uploads'),
      deleteAttachment: async ({ attachment_id }: { attachment_id: string }) => { net.deleted.push(attachment_id); },
    },
  };
});
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy, useToast: () => ({ toast: toastSpy, toasts: [] }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }) }));
vi.mock('@/hooks/useTeamPresence', () => ({ useTeamPresence: () => ({ data: undefined }), presenceMap: () => new Map() }));
vi.mock('@/hooks/useVoiceRecorder', () => ({
  useVoiceRecorder: () => ({ recording: false, supported: true, seconds: 0, error: net.micError, start: vi.fn(), stop: vi.fn(), cancel: vi.fn() }),
}));
vi.mock('@/components/inbox/EmojiPicker', () => ({ EmojiPicker: () => null }));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ status: 'ready', feature: () => false }) }));
vi.mock('@/features/teamCalls/teamCallState', () => ({ useTeamCall: () => null }));
vi.mock('@/hooks/useTeamChat', async (orig) => {
  const colleagues = ['ana', 'ben'].map((id) => ({
    user_id: id, role: 'agent', full_name: id, email: `${id}@example.com`, avatar_url: null, unread: 0, last_message: null,
  }));
  return {
    ...(await orig<Record<string, unknown>>()),
    useColleagues: () => ({ data: { colleagues, total_unread: 0, me: 'me' }, isLoading: false }),
    useTeamThread: () => ({ data: { messages: [], me: 'me' }, isLoading: false }),
    useMarkTeamThreadRead: () => ({ mutate: vi.fn() }),
  };
});

const { default: TeamChatPanel } = await import('@/components/inbox/TeamChatPanel');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

let container: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const box = () => container.querySelector('textarea') as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
async function enter() {
  fireEvent.keyDown(box(), { key: 'Enter' });
  await settle();
}
const open = (name: string) => fireEvent.click([...container.querySelectorAll('[data-inbox="row"]')].find((r) => r.textContent?.includes(name))!);
async function pick(name: string) {
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], name, { type: 'image/png' })] } });
  await settle();
}
const sent = () => net.sends.map(({ args }) => [args.recipient_id, args.body, args.attachment_id]);
const mount = () => {
  ({ container } = render(<QueryClientProvider client={new QueryClient()}><TeamChatPanel /></QueryClientProvider>));
};

beforeEach(() => {
  Element.prototype.scrollTo = vi.fn();
  Object.assign(net, { sends: [], inits: [], uploads: [], deleted: [], micError: null });
  toastSpy.mockClear();
  clearComposerDrafts();
  vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((resolve) => {
    const answer = (status: number, body: unknown) => resolve(new Response(JSON.stringify(body), { status }));
    net.sends.push({ args: JSON.parse(String(init.body)), ok: () => answer(200, { message: {} }), fail: (error) => answer(500, { error }) });
  })));
  mount();
  open('ana');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the team chat composer', () => {
  it('keeps the text with the colleague it was written to', async () => {
    type('only for ana');
    open('ben');
    expect(box().value).toBe('');
    await enter();
    expect(net.sends).toHaveLength(0);
    open('ana');
    expect(box().value).toBe('only for ana');
    // Also when the panel was left and opened again.
    cleanup();
    mount();
    open('ana');
    expect(box().value).toBe('only for ana');
  });

  it('keeps a file still uploading with its colleague', async () => {
    await pick('contract.png');
    open('ben');
    await act(async () => { net.inits[0].ok({ attachment_id: 'att-1' }); });
    await act(async () => { net.uploads[0].ok(); });
    expect(screen.queryByText('contract.png')).toBeNull();
    type('hi');
    await enter();
    open('ana');
    expect(screen.getByText('contract.png')).toBeTruthy();
    await enter();
    expect(sent()).toEqual([['ben', 'hi', null], ['ana', '', 'att-1']]);
  });

  it('a file removed while it uploads does not come back', async () => {
    await pick('wrong.png');
    fireEvent.click(screen.getByLabelText('inbox.attachRemove'));
    await act(async () => { net.inits[0].ok({ attachment_id: 'att-1' }); });
    await settle();
    expect(screen.queryByText('inbox.attachReady')).toBeNull();
    expect(net.deleted).toEqual(['att-1']);
  });

  it('a message that failed is back with its file, and says so', async () => {
    await pick('plan.png');
    await act(async () => { net.inits[0].ok({ attachment_id: 'att-1' }); });
    await act(async () => { net.uploads[0].ok(); });
    type('see this');
    await enter();
    expect(box().value).toBe('');
    await act(async () => { net.sends[0].fail('Internal error'); });
    await settle();
    expect(box().value).toBe('see this');
    expect(screen.getByText('plan.png')).toBeTruthy();
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.sendFailed', variant: 'destructive' }));
    // Sent again as it is, it is the same message for the server; the next one is not.
    await enter();
    type('and this');
    await enter();
    const [first, again, next] = net.sends.map(({ args }) => args.client_message_id);
    expect(first).toBeTruthy();
    expect(again).toBe(first);
    expect(next).not.toBe(first);
  });

  it('a file that is uploading, or did not upload, holds the message', async () => {
    await pick('scan.png');
    type('see the attached file');
    await enter();
    expect(net.sends).toHaveLength(0);
    await act(async () => { net.inits[0].fail('no'); });
    await enter();
    expect(net.sends).toHaveLength(0);
    expect(screen.getByText('inbox.attachRetry')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'inbox.send' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('inbox.attachRemove'));
    await enter();
    expect(sent()).toEqual([['ana', 'see the attached file', null]]);
  });

  it('a message over the length limit is not sent, and says why', async () => {
    type('x'.repeat(5001));
    await enter();
    expect(net.sends).toHaveLength(0);
    expect(box().value).toHaveLength(5001);
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.sendFailed', description: 'inbox.messageTooLong' }));
  });
});

it('a microphone that cannot be used says so', () => {
  expect(toastSpy).not.toHaveBeenCalled();
  net.micError = 'Permission denied';
  fireEvent.click(screen.getByLabelText('inbox.recordVoice'));
  type('x');
  expect(toastSpy).toHaveBeenCalledWith({ title: 'inbox.micUnavailable', variant: 'destructive' });
  type('xy');
  expect(toastSpy).toHaveBeenCalledTimes(1);
});
