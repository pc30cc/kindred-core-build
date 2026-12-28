/**
 * What the panels around a thread hold belongs to the conversation it was made
 * in: the AI's draft, a private note, the guidance and the question it
 * answers, a tag being typed. Another conversation opens with its own, an
 * answer that comes late changes nothing in it, and a text not sent yet is
 * there again on return.
 *
 * The real page and the real panels; the AI's and the notes' answers are the
 * test's to release.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

type Held = { id: string; args: unknown; ok: (value?: unknown) => void; fail: (message: string) => void };

const net = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  calls: {} as Record<string, Held[]>,
}));
const toastSpy = vi.hoisted(() => vi.fn());
/** A call whose answer the test gives: kept under its name, with the conversation it is about. */
const hold = vi.hoisted(() => (name: string, id: string, args: unknown) => new Promise((resolve, reject) => {
  (net.calls[name] ??= []).push({ id, args, ok: (v) => resolve(v ?? {}), fail: (m) => reject(new Error(m)) });
}));

vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    suggestReply: (a: { conversationId: string }) => hold('suggest', a.conversationId, a),
    submitAssistFeedback: async () => ({}),
    getConversationGuidance: (id: string) => hold('guidance', id, null),
    getReplyNowEligibility: (id: string) => hold('eligibility', id, null),
    createConversationGuidance: (id: string, a: unknown) => hold('save', id, a),
    aiReplyNow: (id: string, a: unknown) => hold('replyNow', id, a),
    aiSayNow: (id: string, a: unknown) => hold('sayNow', id, a),
  },
}));
vi.mock('@/hooks/useConversationNotes', async () => {
  const { useMutation } = await import('@tanstack/react-query');
  return {
    useConversationNotes: () => ({ data: [], isLoading: false, isError: false }),
    useCreateNote: (id: string) => useMutation({ mutationFn: (body: string) => hold('note', id, body) }),
    useUpdateNote: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useDeleteNote: () => ({ mutateAsync: vi.fn(), isPending: false }),
  };
});
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/useAiAgentCapabilities', () => ({ useAiAgentCapabilities: () => ({ data: { ai_agent_enabled: true } }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: 'owner', isSuccess: true }) }));
vi.mock('@/hooks/useInboxDepartments', () => ({ useInboxDepartments: () => ({ data: [] }) }));
vi.mock('@/hooks/useCannedResponses', () => ({ useTrackCannedResponseUse: () => ({ mutate: () => undefined }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: [] }) }));
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => undefined }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy, useToast: () => ({ toast: toastSpy, toasts: [] }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ ready: true, plan: { status: 'ready', feature: () => true, module: () => false }, visible: () => true }),
}));
vi.mock('@/components/inbox/ConversationAssignee', () => ({ ConversationAssignee: () => null }));
vi.mock('@/components/inbox/TimelineSection', () => ({ TimelineSection: () => null }));
vi.mock('@/components/inbox/AiSuggestionCard', () => ({ AiSuggestionCard: () => null }));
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
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');

// The wide layout: the details are beside the thread, not in a closed drawer.
window.matchMedia = ((query: string) => ({
  matches: query.includes('min-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
})) as unknown as typeof window.matchMedia;
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

vi.setConfig({ testTimeout: 20_000 });

function row(id: string, ai: boolean) {
  const state = ai ? { ai_state: 'ai_managed' } : {};
  return {
    id, workspace_id: 'ws-1', status: 'open', channel: 'website', subject: null, ...state,
    assigned_to: ai ? null : 'me', metadata: state, contacts: { name: `Visitor ${id}` }, contact_id: null,
    created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T09:00:00Z', last_message_at: '2026-10-25T09:00:00Z', unread_count: 0,
  };
}

let container: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const calls = (name: string, id: string) => (net.calls[name] ?? []).filter((c) => c.id === id);
async function answer(call: Held, value?: unknown) {
  await act(async () => { call.ok(value); });
  await settle();
}
async function open(id: string) {
  fireEvent.click(container.querySelector(`[data-conv-id="${id}"]`) as HTMLElement);
  await waitFor(() => expect(container.querySelector(`[data-conv-id="${id}"][data-state="selected"]`)).toBeTruthy());
  await settle();
}
const field = (placeholder: string) => screen.getByPlaceholderText(placeholder) as HTMLTextAreaElement;
const write = (placeholder: string, text: string) => fireEvent.change(field(placeholder), { target: { value: text } });

async function mount(ai: boolean) {
  net.rows = [row('A', ai), row('B', ai)];
  ({ container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/shop/inbox']}>
        <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  await open('A');
}

beforeEach(() => {
  net.calls = {};
  clearComposerDrafts();
  toastSpy.mockClear();
});
afterEach(() => cleanup());

describe("the AI's draft for a reply", () => {
  const draft = { assist_run_id: 'run-1', suggestion: 'Order 17 of A is on its way', confidence: 0.8, selected_sources: [{ id: 's1' }], safety_notes: [] };
  const generate = async () => {
    fireEvent.click(screen.getByRole('button', { name: /inbox\.aiAssist\.trigger/ }));
    fireEvent.click(screen.getByRole('button', { name: /inbox\.aiAssist\.generate/ }));
    await settle();
  };

  it('is offered in the conversation it was written for only', async () => {
    await mount(false);
    await generate();
    await answer(calls('suggest', 'A')[0], draft);
    expect(screen.getByText(draft.suggestion)).toBeTruthy();
    await open('B');
    expect(screen.queryByText(draft.suggestion)).toBeNull();
  });

  it('and does not appear in another one when it comes late', async () => {
    await mount(false);
    await generate();
    await open('B');
    await answer(calls('suggest', 'A')[0], draft);
    expect(screen.queryByText(draft.suggestion)).toBeNull();
  });
});

describe('the private guidance of an AI conversation', () => {
  const question = (id: string) => ({
    items: [{ id: `g-${id}`, kind: 'fact', body: `Guidance of ${id}` }],
    requests: [{ id: `q-${id}`, status: 'pending', question: `Question of ${id}` }],
  });

  it('is the open conversation\'s, also when another one\'s is read late', async () => {
    await mount(true);
    await open('B');
    await answer(calls('guidance', 'B')[0], question('B'));
    await answer(calls('guidance', 'A')[0], question('A'));
    expect(screen.getByText('Question of B')).toBeTruthy();
    expect(screen.queryByText('Question of A')).toBeNull();
    expect(screen.queryByText('Guidance of A')).toBeNull();
  });

  it('is not another one\'s while its own is read', async () => {
    await mount(true);
    await answer(calls('guidance', 'A')[0], question('A'));
    expect(screen.getByText('Question of A')).toBeTruthy();
    await open('B');
    expect(screen.queryByText('Question of A')).toBeNull();
  });

  it('a save that ends after the switch leaves the other text and its question alone', async () => {
    await mount(true);
    write('inbox.guidance.placeholder', 'for A');
    fireEvent.click(screen.getByRole('button', { name: /inbox\.guidance\.save/ }));
    await open('B');
    await answer(calls('guidance', 'B')[0], question('B'));
    fireEvent.click(screen.getByText('inbox.guidance.answer'));
    write('inbox.guidance.answerPlaceholder', 'for B');
    await answer(calls('save', 'A')[0]);
    expect(field('inbox.guidance.answerPlaceholder').value).toBe('for B');
    fireEvent.click(screen.getByRole('button', { name: /inbox\.guidance\.save/ }));
    expect(calls('save', 'B')[0].args).toMatchObject({ body: 'for B', requestId: 'q-B' });
    // Sent once: it does not wait in A for a second time.
    await open('A');
    expect(field('inbox.guidance.placeholder').value).toBe('');
  });

  it('the reply button follows the open conversation', async () => {
    await mount(true);
    await open('B');
    const button = () => screen.getByRole('button', { name: /inbox\.guidance\.replyNow/ }) as HTMLButtonElement;
    await answer(calls('eligibility', 'B')[0], { eligible: false, reason: 'human_active' });
    expect(button().disabled).toBe(true);
    await answer(calls('eligibility', 'A')[0], { eligible: true });
    expect(button().disabled).toBe(true);
  });

  it('an AI reply being written is waited for on return, not asked for twice', async () => {
    await mount(true);
    const button = () => screen.getByRole('button', { name: /inbox\.guidance\.(replyNow|generating)/ }) as HTMLButtonElement;
    await answer(calls('eligibility', 'A')[0], { eligible: true });
    fireEvent.click(button());
    await open('B');
    await answer(calls('eligibility', 'B')[0], { eligible: true });
    expect(button().disabled).toBe(false);
    await open('A');
    await answer(calls('eligibility', 'A')[1], { eligible: true });
    expect(button().disabled).toBe(true);
    await answer(calls('replyNow', 'A')[0], { ok: true, action: 'replied' });
    expect(button().disabled).toBe(false);
    expect(calls('replyNow', 'A')).toHaveLength(1);
  });

  it('what is written while the AI says a message stays for the next one', async () => {
    await mount(true);
    fireEvent.click(screen.getByRole('button', { name: 'inbox.guidance.modeSayNow' }));
    write('inbox.guidance.sayNowPlaceholder', 'It ships tomorrow');
    fireEvent.click(screen.getByRole('button', { name: 'inbox.guidance.sayNowAction' }));
    write('inbox.guidance.sayNowPlaceholder', 'And it is free');
    await answer(calls('sayNow', 'A')[0]);
    expect(field('inbox.guidance.sayNowPlaceholder').value).toBe('And it is free');
  });

  it('a message the AI is to say, sent again unchanged, is the same message', async () => {
    await mount(true);
    fireEvent.click(screen.getByRole('button', { name: 'inbox.guidance.modeSayNow' }));
    write('inbox.guidance.sayNowPlaceholder', 'It ships tomorrow');
    const say = () => fireEvent.click(screen.getByRole('button', { name: 'inbox.guidance.sayNowAction' }));
    say();
    await act(async () => { calls('sayNow', 'A')[0].fail('x'); });
    await settle();
    say();
    const ids = calls('sayNow', 'A').map((c) => (c.args as { client_message_id?: string }).client_message_id);
    expect(ids[0]).toBeTruthy();
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it('a text not saved, or refused, is there again on return', async () => {
    await mount(true);
    write('inbox.guidance.placeholder', 'tell A the price');
    await open('B');
    expect(field('inbox.guidance.placeholder').value).toBe('');
    await open('A');
    expect(field('inbox.guidance.placeholder').value).toBe('tell A the price');
    fireEvent.click(screen.getByRole('button', { name: /inbox\.guidance\.save/ }));
    await open('B');
    await act(async () => { calls('save', 'A')[0].fail('x'); });
    expect(field('inbox.guidance.placeholder').value).toBe('');
    await open('A');
    expect(field('inbox.guidance.placeholder').value).toBe('tell A the price');
  });
});

describe('an internal note', () => {
  const activity = () => fireEvent.click(screen.getByText('inbox.activity'));
  const add = () => fireEvent.click(screen.getByRole('button', { name: /inbox\.addNote/ }));

  it('is saved on the conversation it was written in, and waits there', async () => {
    await mount(false);
    activity();
    write('inbox.notePlaceholder', 'A pays late');
    await open('B');
    expect(field('inbox.notePlaceholder').value).toBe('');
    await open('A');
    expect(field('inbox.notePlaceholder').value).toBe('A pays late');
    add();
    await settle();
    await open('B');
    write('inbox.notePlaceholder', 'about B');
    await answer(calls('note', 'A')[0]);
    expect(field('inbox.notePlaceholder').value).toBe('about B');
    expect(calls('note', 'A').map((c) => c.args)).toEqual(['A pays late']);
    expect(calls('note', 'B')).toEqual([]);
  });

  it('that was not saved is back in its conversation, and says so', async () => {
    await mount(false);
    activity();
    write('inbox.notePlaceholder', 'A pays late');
    add();
    await settle();
    await open('B');
    await act(async () => { calls('note', 'A')[0].fail('x'); });
    await settle();
    expect(field('inbox.notePlaceholder').value).toBe('');
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.noteCreateFailed', variant: 'destructive' }));
    await open('A');
    expect(field('inbox.notePlaceholder').value).toBe('A pays late');
  });
});

it('a tag being typed does not move to another conversation', async () => {
  await mount(false);
  write('inbox.addTag', 'vip');
  await open('B');
  expect(field('inbox.addTag').value).toBe('');
});
