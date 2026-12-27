/**
 * The Inbox composer belongs to the conversation it is written in: its text,
 * its file and a send on its way stay with that conversation, whatever is
 * opened meanwhile. Every message has its own idempotency key; one that
 * failed is back in its composer, with its file, and says so.
 *
 * The real page over the real send hook; the network is a fake whose answers
 * the test releases.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { createPanelQueryClient } from '@/lib/queryClient';

type Sent = { conversation_id: string; body: string; attachment_id: string | null; client_message_id: string; post_send_action: string };
type Held = { args: unknown; ok: (value?: unknown) => void; fail: (message: string) => void };

const net = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  sends: [] as Array<Held & { args: Sent }>,
  inits: [] as Held[],
  uploads: [] as Held[],
  patches: [] as Held[],
  deleted: [] as string[],
  suggestionSent: [] as boolean[],
}));
const toastSpy = vi.hoisted(() => vi.fn());

vi.mock('@/lib/conversations-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/conversations-api')>();
  const held = (list: 'sends' | 'inits' | 'uploads' | 'patches') => (args: unknown) => new Promise((resolve, reject) => {
    (net[list] as Held[]).push({ args, ok: (v) => resolve(v ?? { ok: true }), fail: (m) => reject(new Error(m)) });
  });
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      sendMessage: held('sends'),
      initAttachment: held('inits'),
      uploadAttachment: held('uploads'),
      patchConversation: held('patches'),
      deleteAttachment: async ({ attachment_id }: { attachment_id: string }) => { net.deleted.push(attachment_id); },
      sendTyping: async () => undefined,
    },
  };
});
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceRole', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useWorkspaceRole: () => ({ data: 'owner', isSuccess: true }) }));
vi.mock('@/hooks/useInboxDepartments', () => ({ useInboxDepartments: () => ({ data: [] }) }));
vi.mock('@/hooks/useCannedResponses', () => ({ useTrackCannedResponseUse: () => ({ mutate: () => undefined }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: [] }) }));
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => undefined }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy, useToast: () => ({ toast: toastSpy, toasts: [] }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: () => undefined, error: (title: string, more: object) => toastSpy({ title, ...more, variant: 'destructive' }) } }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ ready: true, plan: { status: 'ready', feature: () => false }, visible: () => false }),
}));
vi.mock('@/lib/planAccess', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  aiQueueVisible: () => false,
  colleaguesQueueVisible: () => false,
  needsHumanQueueVisible: () => false,
}));
// The panels around the thread read their own data; none is under test.
vi.mock('@/components/inbox/ConversationActionPanel', () => ({ ConversationActionPanel: () => null }));
vi.mock('@/components/inbox/AiGuidancePanel', () => ({ AiGuidancePanel: () => null }));
vi.mock('@/components/inbox/GuidanceComposer', () => ({ GuidanceComposer: () => null }));
vi.mock('@/components/inbox/ConversationActivityPanel', () => ({ ConversationActivityPanel: () => null }));
vi.mock('@/components/inbox/AiSuggestionCard', () => ({
  AiSuggestionCard: ({ onSendNow }: { onSendNow: (text: string) => Promise<boolean> }) => (
    <button onClick={() => { void onSendNow('suggested').then((ok) => { net.suggestionSent.push(ok); }); }}>send suggestion</button>
  ),
}));
vi.mock('@/components/inbox/OperatorAssistPanel', () => ({ OperatorAssistPanel: () => null }));
vi.mock('@/components/inbox/SidebarCallCard', () => ({ SidebarCallCard: () => null }));
vi.mock('@/components/inbox/TeamChatPanel', () => ({ default: () => null }));
vi.mock('@/components/canned-responses/CannedResponsePicker', async () => {
  const { forwardRef } = await import('react');
  return { CannedResponsePicker: forwardRef(() => null) };
});
vi.mock('@/features/contacts/ContactDrawer', () => ({ ContactDrawer: () => null }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null }));

vi.mock('@/hooks/useConversations', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useConversations: () => ({ data: net.rows, isLoading: false, isPlaceholderData: false }),
  useConversationMessages: () => ({ data: [] }),
  useDeleteAllConversations: () => ({ mutateAsync: async () => ({ deleted: 0 }), isPending: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

function row(id: string, status = 'open') {
  return {
    id, workspace_id: 'ws-1', status, channel: 'website', subject: `Chat ${id}`,
    assigned_to: 'me', metadata: {}, contacts: { name: `Visitor ${id}` }, contact_id: null,
    created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T09:00:00Z', last_message_at: '2026-10-25T09:00:00Z', unread_count: 0,
  };
}

// The whole page mounts for every case.
vi.setConfig({ testTimeout: 20_000 });

let container: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const box = () => container.querySelector('textarea') as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
async function enter() {
  fireEvent.keyDown(box(), { key: 'Enter' });
  await settle();
}
async function open(id: string) {
  fireEvent.click(container.querySelector(`[data-conv-id="${id}"]`) as HTMLElement);
  await waitFor(() => expect(container.querySelector(`[data-conv-id="${id}"][data-state="selected"]`)).toBeTruthy());
}
async function pick(name: string) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['x'], name, { type: 'image/png' })] } });
  await settle();
}
/** Attaches a file and lets its upload finish. */
async function attach(name: string, id: string) {
  await pick(name);
  await act(async () => { net.inits.at(-1)!.ok({ attachment_id: id }); });
  await act(async () => { net.uploads.at(-1)!.ok(); });
  expect(screen.getByText('inbox.attachReady')).toBeTruthy();
}
const sent = () => net.sends.map(({ args }) => [args.conversation_id, args.body, args.attachment_id]);

function mount() {
  const qc = createPanelQueryClient();
  ({ container } = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/shop/inbox']}>
        <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ));
}

beforeEach(async () => {
  Object.assign(net, { rows: [row('A'), row('B')], sends: [], inits: [], uploads: [], patches: [], deleted: [], suggestionSent: [] });
  clearComposerDrafts();
  toastSpy.mockClear();
  mount();
  await open('A');
});
afterEach(async () => {
  cleanup();
  // A reply waits for the one before it in its conversation: none is left unanswered for the next case.
  clearComposerDrafts();
  net.sends.forEach((held) => held.ok());
  await settle();
});

describe('one key per message', () => {
  it('two messages sent one after the other, before an answer, are two messages', async () => {
    type('first');
    await enter();
    type('second');
    await enter();
    expect(box().value).toBe('');
    // They leave one after the other, in the order they were written.
    expect(sent()).toEqual([['A', 'first', null]]);
    await act(async () => { net.sends[0].fail('Failed to fetch'); });
    await settle();
    expect(sent()).toEqual([['A', 'first', null], ['A', 'second', null]]);
    expect(net.sends[0].args.client_message_id).not.toBe(net.sends[1].args.client_message_id);
    // Both answers are heard: the first one's failure is not lost either.
    await act(async () => { net.sends[1].ok(); });
    expect(box().value).toBe('first');
    expect(toastSpy).toHaveBeenCalledTimes(1);
  });

  it('a failed message sent again unchanged keeps its key; an edited one is a new message', async () => {
    type('hello');
    await enter();
    await act(async () => { net.sends[0].fail('Failed to fetch'); });
    expect(box().value).toBe('hello');
    await enter();
    expect(net.sends[1].args.client_message_id).toBe(net.sends[0].args.client_message_id);
    await act(async () => { net.sends[1].fail('Failed to fetch'); });
    type('hello there');
    await enter();
    expect(net.sends[2].args.body).toBe('hello there');
    expect(net.sends[2].args.client_message_id).not.toBe(net.sends[0].args.client_message_id);
    await act(async () => { net.sends[2].ok(); });
    // Sent: the same words again are a message of their own.
    type('hello there');
    await enter();
    expect(net.sends[3].args.client_message_id).not.toBe(net.sends[2].args.client_message_id);
  });
});

it('a reply that waited its turn when the session ended is not sent in the next one', async () => {
  type('first');
  await enter();
  type('second');
  await enter();
  act(() => clearComposerDrafts());
  await act(async () => { net.sends[0].ok(); });
  await settle();
  expect(sent()).toEqual([['A', 'first', null]]);
  expect(toastSpy).not.toHaveBeenCalled();
});

describe('without a network', () => {
  afterEach(() => onlineManager.setOnline(true));

  it('a message is tried at once, comes back with its notice, and is not sent later on its own', async () => {
    onlineManager.setOnline(false);
    type('are you there?');
    await enter();
    expect(net.sends).toHaveLength(1);
    await act(async () => { net.sends[0].fail('Failed to fetch'); });
    expect(box().value).toBe('are you there?');
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.replyRefused.notSentTo', variant: 'destructive' }));
    await act(async () => { onlineManager.setOnline(true); });
    await settle();
    expect(net.sends).toHaveLength(1);
  });

  it('a change of the status is tried and says it failed', async () => {
    onlineManager.setOnline(false);
    fireEvent.click(container.querySelector('button[aria-label="inbox.resolve"]') as HTMLElement);
    await settle();
    expect(net.patches).toHaveLength(1);
    await act(async () => { net.patches[0].fail('Failed to fetch'); });
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
  });
});

describe('a file that cannot be sent', () => {
  const pickFile = async (file: File) => {
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    await settle();
  };

  it('is refused when it is empty, before anything is uploaded', async () => {
    await pickFile(new File([], 'empty.txt', { type: 'text/plain' }));
    expect(net.inits).toHaveLength(0);
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.attachEmpty', variant: 'destructive' }));
  });

  it('of another type is told without the type\'s code', async () => {
    await pickFile(new File(['x'], 'setup.exe', { type: 'application/x-msdownload' }));
    expect(net.inits).toHaveLength(0);
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.attachInvalidType', description: 'inbox.attachInvalidTypeDesc' }));
  });
});

describe('a draft belongs to its conversation', () => {
  it('stays in it when another one is opened, and is there on return', async () => {
    type('for A only');
    await open('B');
    expect(box().value).toBe('');
    type('for B');
    await open('A');
    expect(box().value).toBe('for A only');
    await open('B');
    expect(box().value).toBe('for B');
    await enter();
    expect(sent()).toEqual([['B', 'for B', null]]);
  });

  it('a send that fails after the switch goes back to its own conversation', async () => {
    type('for A');
    await enter();
    await open('B');
    type('typing for B');
    await act(async () => { net.sends[0].fail('Failed to fetch'); });
    expect(box().value).toBe('typing for B');
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.replyRefused.notSentTo', variant: 'destructive' }));
    await open('A');
    expect(box().value).toBe('for A');
  });

  it('what was written since stays, and failed messages come back in their order', async () => {
    type('one');
    await enter();
    type('two');
    await enter();
    await act(async () => { net.sends[0].fail('x'); });
    await settle();
    await act(async () => { net.sends[1].fail('x'); });
    await settle();
    expect(box().value).toBe('one\ntwo');
    await enter();
    type('three');
    await act(async () => { net.sends[2].fail('x'); });
    expect(box().value).toBe('one\ntwo\nthree');
  });

  it('several that come back stand in their order, then what is being written', async () => {
    for (const text of ['one', 'two', 'three']) { type(text); await enter(); }
    type('half');
    await act(async () => { net.sends[0].fail('x'); });
    await settle();
    expect(box().value).toBe('one\nhalf');
    // Written on meanwhile, at its end.
    type('one\nhalf written');
    await act(async () => { net.sends[1].fail('x'); });
    await settle();
    expect(box().value).toBe('one\ntwo\nhalf written');
    await act(async () => { net.sends[2].fail('x'); });
    await settle();
    expect(box().value).toBe('one\ntwo\nthree\nhalf written');
    // Several messages in one are a new message.
    await enter();
    expect(net.sends[3].args.body).toBe('one\ntwo\nthree\nhalf written');
    expect(net.sends.slice(0, 3).map((s) => s.args.client_message_id)).not.toContain(net.sends[3].args.client_message_id);
  });

  it('a returned message that was edited is what the person writes from there on', async () => {
    for (const text of ['one', 'two']) { type(text); await enter(); }
    await act(async () => { net.sends[0].fail('x'); });
    await settle();
    type('one, in other words');
    await act(async () => { net.sends[1].fail('x'); });
    expect(box().value).toBe('two\none, in other words');
  });

  it('a reply to a closed conversation goes to it, though another one was opened while it reopened', async () => {
    cleanup();
    net.rows = [row('A', 'closed'), row('B', 'closed')];
    mount();
    await open('A');
    type('for A only');
    await enter();
    expect(net.patches).toHaveLength(1);
    await open('B');
    await act(async () => { net.patches[0].ok({ ok: true, conversation: {} }); });
    await settle();
    expect(sent()).toEqual([['A', 'for A only', null]]);
    expect(box().value).toBe('');
  });

  it('a reopen that fails leaves the draft where it was', async () => {
    cleanup();
    net.rows = [row('A', 'closed')];
    mount();
    await open('A');
    type('still here');
    await enter();
    await act(async () => { net.patches[0].fail('x'); });
    await settle();
    expect(net.sends).toHaveLength(0);
    expect(box().value).toBe('still here');
  });
});

describe('the file of a draft', () => {
  it('removed while its upload starts, it does not come back and is taken off the server', async () => {
    await pick('passport.png');
    fireEvent.click(screen.getByLabelText('inbox.attachRemove'));
    await act(async () => { net.inits[0].ok({ attachment_id: 'att-1' }); });
    await settle();
    expect(screen.queryByText('passport.png')).toBeNull();
    expect(screen.queryByText('inbox.attachReady')).toBeNull();
    expect(net.uploads).toHaveLength(0);
    expect(net.deleted).toEqual(['att-1']);
  });

  it('uploading while another conversation is opened, it is ready in its own and never in the other', async () => {
    await pick('passport.png');
    await open('B');
    await act(async () => { net.inits[0].ok({ attachment_id: 'att-A' }); });
    await act(async () => { net.uploads[0].ok(); });
    expect(screen.queryByText('passport.png')).toBeNull();
    type('hi');
    await enter();
    expect(sent()).toEqual([['B', 'hi', null]]);
    await open('A');
    expect(screen.getByText('passport.png')).toBeTruthy();
    await enter();
    expect(sent()[1]).toEqual(['A', '', 'att-A']);
  });

  it('comes back with a failed reply, a file-only one too, with the reason', async () => {
    await attach('invoice.png', 'att-1');
    await enter();
    expect(screen.queryByText('invoice.png')).toBeNull();
    await act(async () => { net.sends[0].fail('plan_locked'); });
    expect(screen.getByText('invoice.png')).toBeTruthy();
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({
      title: 'inbox.replyRefused.notSentTo', description: 'billing.locks.errors.plan_locked inbox.replyRefused.fileBack', variant: 'destructive',
    }));
    await enter();
    expect(sent()).toEqual([['A', '', 'att-1'], ['A', '', 'att-1']]);
    expect(net.sends[1].args.client_message_id).toBe(net.sends[0].args.client_message_id);
    // A message may hold it by now: taking it out of the composer deletes nothing.
    await act(async () => { net.sends[1].fail('x'); });
    fireEvent.click(screen.getByLabelText('inbox.attachRemove'));
    expect(net.deleted).toEqual([]);
  });

  it('one that did not upload holds the message until it is retried or removed', async () => {
    await pick('scan.png');
    await act(async () => { net.inits[0].fail('no'); });
    type('see the file');
    await enter();
    expect(net.sends).toHaveLength(0);
    expect(box().value).toBe('see the file');
    fireEvent.click(screen.getByText('inbox.attachRetry'));
    await act(async () => { net.inits[1].ok({ attachment_id: 'att-2' }); });
    await act(async () => { net.uploads[0].ok(); });
    await enter();
    expect(sent()).toEqual([['A', 'see the file', 'att-2']]);
  });
});

it('a suggestion that could not be sent says so', async () => {
  fireEvent.click(screen.getByText('send suggestion'));
  await settle();
  await act(async () => { net.sends[0].fail('x'); });
  await settle();
  expect(net.suggestionSent).toEqual([false]);
  expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.replyRefused.notSentTo', variant: 'destructive' }));
  fireEvent.click(screen.getByText('send suggestion'));
  await settle();
  expect(net.sends[1].args.client_message_id).toBe(net.sends[0].args.client_message_id);
});

it('every button of the chat header has a name', () => {
  const header = container.querySelector('[data-inbox="chat-header"]') as HTMLElement;
  const nameless = [...header.querySelectorAll('button')].filter((b) => !b.getAttribute('aria-label') && !b.textContent?.trim());
  expect(nameless).toEqual([]);
});

it('the mark of an assistant-held chat says its words by name and tooltip, icon alone or not', async () => {
  cleanup();
  net.rows = [{ ...row('A'), metadata: { ai_state: 'ai_managed' } }];
  mount();
  await open('A');
  const mark = container.querySelector('[data-inbox="chat-header"] [data-inbox="ai-managed"]') as HTMLElement;
  expect(mark.title).toBe('inbox.aiManaged');
  expect(mark.textContent).toBe('inbox.aiManaged');
  expect(mark.querySelector('span')!.className).toContain('sr-only');
});

it('the message box is as tall as the draft in it, each conversation’s own', async () => {
  // jsdom has no layout: 20px for each line.
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLTextAreaElement) { return this.value.split('\n').length * 20; } });
  try {
    type('one\ntwo\nthree');
    expect(box().style.height).toBe('60px');
    await open('B');
    expect(box().style.height).toBe('20px');
    await open('A');
    expect(box().style.height).toBe('60px');
  } finally {
    delete (HTMLTextAreaElement.prototype as { scrollHeight?: number }).scrollHeight;
  }
});
