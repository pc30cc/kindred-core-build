/**
 * Reopen from the Inbox's Closed tab, on a conversation the AI held with
 * nobody on it (migration 284: the system's inactivity close leaves the AI's
 * hold as it was, and only the Closed tab lists such a row). Reopened as it
 * was, it went back to the AI, unassigned, and the "all" list the Inbox
 * switches to never shows an AI-managed row, so the selection was dropped
 * under the operator's hands. Now the Inbox takes it over first, as the
 * header's Take over does: it lands with the operator and stays selected.
 *
 * Also here, on the same page: the list's next page, and a reply whose file
 * was not sent (the composer keeps it); and a form of the workspace sent
 * from the composer (docs/visitor-widget/P3A.md §7), and a discount code
 * likewise (P4.md §7.2).
 *
 * The list is a fake of the server's filter (server/routes/conversations.ts,
 * queue main): AI-managed rows only when the status asked for is `closed`.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';

type Row = {
  id: string; workspace_id: string; status: string; channel: string; subject: string;
  assigned_to: string | null; metadata: Record<string, unknown>; contacts: { name: string } | null;
  contact_id: string | null; created_at: string; updated_at: string; last_message_at: string; unread_count: number;
};

const db = vi.hoisted(() => ({
  rows: [] as Row[],
  version: 0,
  listeners: new Set<() => void>(),
  calls: [] as string[],
  takeOverFails: false,
  /** The list goes on past the rows it holds; the pages asked for. */
  hasOlder: false,
  pagesAsked: 0,
  /** What POST /send-message answers (a value) or refuses with (an Error). */
  sends: [] as Array<Record<string, unknown> | Error>,
  sent: [] as Array<{ body: string; attachmentId: string | null; clientMessageId: string; onFailed: (error: unknown) => void }>,
  uploads: 0,
  messages: [] as Record<string, unknown>[],
  /** The lists are read again only after the page has its answer, as with the real hook. */
  listsLater: false,
}));
function changed() {
  db.version += 1;
  for (const l of db.listeners) l();
}
const toastSpy = vi.hoisted(() => vi.fn());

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
vi.mock('@/components/inbox/AiSuggestionCard', () => ({ AiSuggestionCard: () => null }));
vi.mock('@/components/inbox/OperatorAssistPanel', () => ({ OperatorAssistPanel: () => null }));
vi.mock('@/components/inbox/SidebarCallCard', () => ({ SidebarCallCard: () => null }));
vi.mock('@/components/inbox/TeamChatPanel', () => ({ default: () => null }));
vi.mock('@/components/canned-responses/CannedResponsePicker', async () => {
  const { forwardRef } = await import('react');
  return { CannedResponsePicker: forwardRef(() => null) };
});
vi.mock('@/features/contacts/ContactDrawer', () => ({ ContactDrawer: () => null }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null }));

// The take-over (POST …/take-over): the operator has it, the AI stops.
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    takeOverConversation: async (_ws: string, id: string) => {
      db.calls.push(`take-over ${id}`);
      if (db.takeOverFails) throw Object.assign(new Error('already_assigned'), { status: 409, body: { error: 'already_assigned' } });
      const row = db.rows.find((r) => r.id === id)!;
      row.assigned_to = 'me';
      row.metadata = { ...row.metadata, ai_state: 'human_active' };
      changed();
      return { ok: true };
    },
  },
}));

vi.mock('@/hooks/useConversations', () => ({
  // The server's list (queue main): an AI-managed row only when the status
  // asked for is exactly `closed`.
  useConversations: (_ws: string, status?: string) => {
    const version = useSyncExternalStore(
      (l: () => void) => { db.listeners.add(l); return () => db.listeners.delete(l); },
      () => db.version,
    );
    const data = useMemo(() => db.rows
      .filter((r) => (status ? status.split(',').includes(r.status) : true))
      .filter((r) => status === 'closed' || r.metadata.ai_state !== 'ai_managed')
      .map((r) => ({ ...r })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, status]);
    return { data, isLoading: false, isPlaceholderData: false, hasOlder: db.hasOlder, loadingOlder: false, loadOlder: async () => { db.pagesAsked += 1; } };
  },
  useConversationMessages: () => ({ data: db.messages }),
  useSendMessage: () => ({
    isPending: false,
    mutateAsync: async (vars: (typeof db.sent)[number]) => {
      db.sent.push(vars);
      const answer = db.sends.shift();
      if (answer instanceof Error) {
        vars.onFailed(answer);
        throw answer;
      }
      return answer ?? { ok: true };
    },
  }),
  // PATCH status: a move out of closed takes over only when someone has it.
  useUpdateConversation: () => ({
    mutate: () => undefined,
    isPending: false,
    mutateAsync: async (vars: { id: string; status?: string }) => {
      db.calls.push(`patch ${vars.id} ${vars.status}`);
      const row = db.rows.find((r) => r.id === vars.id)!;
      if (vars.status) row.status = vars.status;
      if (row.assigned_to) row.metadata = { ...row.metadata, ai_state: 'human_active' };
      if (db.listsLater) setTimeout(changed, 0);
      else changed();
      return row;
    },
  }),
  useDeleteAllConversations: () => ({ mutateAsync: async () => ({ deleted: 0 }), isPending: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
  useMessageReaction: () => ({ mutate: () => undefined }),
}));

vi.mock('@/lib/conversations-api', async (orig) => {
  const real = await orig<typeof import('@/lib/conversations-api')>();
  return {
    ...real,
    conversationsApi: {
      ...real.conversationsApi,
      initAttachment: async () => ({ attachment_id: `att-${++db.uploads}` }),
      uploadAttachment: async () => undefined,
      sendTyping: async () => undefined,
    },
  };
});

const { default: InboxPage } = await import('@/pages/app/InboxPage');
const { clearEffectiveEntitlementsCache } = await import('@/hooks/useEntitlements');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

function row(id: string, over: Partial<Row>): Row {
  return {
    id, workspace_id: 'ws-1', status: 'closed', channel: 'website', subject: `Chat ${id}`,
    assigned_to: null, metadata: {}, contacts: { name: `Visitor ${id}` }, contact_id: null,
    created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T09:00:00Z', last_message_at: '2026-10-25T09:00:00Z', unread_count: 0,
    ...over,
  };
}

const where = { search: '' };
function Where() {
  where.search = useLocation().search;
  return null;
}

function mount(status = 'closed') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/shop/inbox?status=${status}`]}>
        <Routes><Route path="/:slug/inbox" element={<><InboxPage /><Where /></>} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function selectAndReopen(container: HTMLElement, id: string) {
  const item = container.querySelector(`[data-conv-id="${id}"]`) as HTMLElement;
  expect(item).toBeTruthy();
  fireEvent.click(item);
  await waitFor(() => expect(container.querySelector(`[data-conv-id="${id}"][data-state="selected"]`)).toBeTruthy());
  const reopen = container.querySelector('button[aria-label="inbox.reopen"]') as HTMLButtonElement;
  expect(reopen).toBeTruthy();
  await act(async () => { fireEvent.click(reopen); });
}

afterEach(() => {
  cleanup();
  clearComposerDrafts();
  db.rows = [];
  db.calls = [];
  db.takeOverFails = false;
  db.hasOlder = false;
  db.pagesAsked = 0;
  db.sends = [];
  db.sent = [];
  db.uploads = 0;
  db.listsLater = false;
  toastSpy.mockClear();
});

describe('Inbox Reopen on a closed conversation the AI held with nobody on it', () => {
  it('takes it over first, so it lands with the operator and stays selected in the "all" list', async () => {
    db.rows = [row('c-ai', { metadata: { ai_state: 'ai_managed' } })];
    const { container } = mount();
    await selectAndReopen(container, 'c-ai');
    await waitFor(() => expect(where.search).toContain('status=all'));
    // Still in the list the Inbox switched to, still the one open.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(container.querySelector('[data-conv-id="c-ai"][data-state="selected"]')).toBeTruthy();
    expect(container.querySelector('button[aria-label="inbox.reopen"]')).toBeNull();
    expect(db.calls).toEqual(['take-over c-ai', 'patch c-ai open']);
    expect(db.rows[0]).toMatchObject({ status: 'open', assigned_to: 'me', metadata: { ai_state: 'human_active' } });
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it('a failed take-over sends no reopen and says so', async () => {
    db.rows = [row('c-ai', { metadata: { ai_state: 'ai_managed' } })];
    db.takeOverFails = true;
    const { container } = mount();
    await selectAndReopen(container, 'c-ai');
    await waitFor(() => expect(toastSpy).toHaveBeenCalled());
    expect(toastSpy.mock.calls[0][0]).toMatchObject({ title: 'inbox.takeOverFailed', variant: 'destructive' });
    expect(db.calls).toEqual(['take-over c-ai']);
    expect(db.rows[0]).toMatchObject({ status: 'closed', assigned_to: null });
    expect(where.search).toContain('status=closed');
    expect(container.querySelector('[data-conv-id="c-ai"][data-state="selected"]')).toBeTruthy();
  });

  it('a closed conversation someone has, or the AI never held, is only reopened', async () => {
    db.rows = [
      row('c-mine', { assigned_to: 'me', metadata: { ai_state: 'ai_managed' } }),
      row('c-plain', {}),
    ];
    const { container } = mount();
    await selectAndReopen(container, 'c-mine');
    await waitFor(() => expect(where.search).toContain('status=all'));
    await waitFor(() => expect(container.querySelector('[data-conv-id="c-plain"]')).toBeTruthy());
    fireEvent.click(container.querySelector('[data-conv-id="c-plain"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-conv-id="c-plain"][data-state="selected"]')).toBeTruthy());
    await act(async () => { fireEvent.click(container.querySelector('button[aria-label="inbox.reopen"]') as HTMLButtonElement); });
    await waitFor(() => expect(db.calls).toEqual(['patch c-mine open', 'patch c-plain open']));
    expect(container.querySelector('[data-conv-id="c-plain"][data-state="selected"]')).toBeTruthy();
  });
});

describe('the Inbox list past the rows it holds', () => {
  it('offers the next page under the rows, and under a search that matches none of them', async () => {
    db.rows = [row('c-1', {})];
    db.hasOlder = true;
    const { container } = mount();
    const more = () => container.querySelector('[data-inbox="list-load-older"] button') as HTMLButtonElement | null;
    expect(more()).toBeTruthy();
    expect(container.querySelector('[data-inbox="list-count"]')!.textContent).toBe('1+');
    fireEvent.click(more()!);
    expect(db.pagesAsked).toBe(1);

    fireEvent.change(container.querySelector('[data-inbox="search"] input') as HTMLInputElement, { target: { value: 'nobody by this name' } });
    await waitFor(() => expect(container.querySelector('[data-conv-id]')).toBeNull());
    expect(more()).toBeTruthy();
  });

  it('offers nothing at the end of the list', () => {
    db.rows = [row('c-1', {})];
    const { container } = mount();
    expect(container.querySelector('[data-inbox="list-load-older"]')).toBeNull();
    expect(container.querySelector('[data-inbox="list-count"]')!.textContent).toBe('1');
  });
});

describe('a reply with a file', () => {
  const send = (container: HTMLElement) => container.querySelector('[data-inbox="send"]') as HTMLButtonElement;
  const composer = (container: HTMLElement) => container.querySelector('[data-inbox="composer"]') as HTMLElement;
  /** Opens `id` and attaches a file to the draft. */
  async function openWithFile(container: HTMLElement, id: string) {
    fireEvent.click(container.querySelector(`[data-conv-id="${id}"]`) as HTMLElement);
    await waitFor(() => expect(container.querySelector(`[data-conv-id="${id}"][data-state="selected"]`)).toBeTruthy());
    const file = new File(['pdf'], 'invoice.pdf', { type: 'application/pdf' });
    await act(async () => { fireEvent.change(composer(container).querySelector('input[type="file"]')!, { target: { files: [file] } }); });
    await waitFor(() => expect(composer(container).textContent).toContain('inbox.attachReady'));
  }
  const unavailable = () => Object.assign(new Error('This file can no longer be sent. Attach it again.'), { code: 'attachment_unavailable' });

  it('whose file can no longer be sent keeps the file, says so, and sends it once uploaded again', async () => {
    db.rows = [row('c-1', { assigned_to: 'me', status: 'open' })];
    db.sends = [unavailable()];
    const { container } = mount('all');
    await openWithFile(container, 'c-1');
    fireEvent.click(send(container));
    await waitFor(() => expect(composer(container).textContent).toContain('inbox.attachNotSent'));
    expect(composer(container).textContent).toContain('invoice.pdf');
    expect(send(container).disabled).toBe(true);

    const retry = [...composer(container).querySelectorAll('button')].find((b) => b.textContent === 'inbox.attachRetry')!;
    await act(async () => { fireEvent.click(retry); });
    await waitFor(() => expect(composer(container).textContent).toContain('inbox.attachReady'));
    fireEvent.click(send(container));
    expect(db.sent.map((s) => s.attachmentId)).toEqual(['att-1', 'att-2']);
    expect(composer(container).textContent).not.toContain('invoice.pdf');
  });

  it('that failed for another reason keeps the file ready, under the same key', async () => {
    db.rows = [row('c-1', { assigned_to: 'me', status: 'open' })];
    db.sends = [new Error('Failed to fetch')];
    const { container } = mount('all');
    await openWithFile(container, 'c-1');
    fireEvent.click(send(container));
    await waitFor(() => expect(composer(container).textContent).toContain('inbox.attachReady'));
    fireEvent.click(send(container));
    expect(db.sent.map((s) => s.attachmentId)).toEqual(['att-1', 'att-1']);
    expect(new Set(db.sent.map((s) => s.clientMessageId)).size).toBe(1);
  });

  it('whose text went without the file: the operator is told', async () => {
    db.rows = [row('c-1', { assigned_to: 'me', status: 'open' })];
    db.sends = [{ ok: true, attachment_unavailable: true }];
    const { container } = mount('all');
    await openWithFile(container, 'c-1');
    fireEvent.click(send(container));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: 'inbox.attachNotSent', variant: 'destructive' }));
  });
});

describe('one of the workspace’s forms, from the composer', () => {
  const form = { id: '11111111-1111-4111-8111-111111111111', placement: 'chat', name: 'Return request', enabled: true, revision: 1, document: { title: '', intro: '', fields: [{ id: 'aaaaaaaa', type: 'short_text', label: 'Order', state: 'optional' }] } };
  const answered = { id: 's-1', form_id: form.id, form_name: 'Return request', placement: 'chat', answers: [{ field: 'aaaaaaaa', type: 'short_text', label: 'Order', value: 'A-12' }], language: 'en', revision: 1, conversation_id: 'c-1', message_id: null, created_at: '2026-10-25T09:00:00Z', updated_at: '2026-10-25T09:00:00Z' };
  const asked: string[] = [];
  beforeEach(() => {
    asked.length = 0;
    // Wide: the details stand beside the thread.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('min-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(url);
      const body = url.includes('/submissions') ? { submissions: [answered] }
        : url.includes('/api/widget-forms/') ? { available: true, forms: [form] }
          : url.includes('/effective') ? { modules: {}, channels: {}, limits: {}, features: { advanced_forms: { value: true } } } : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());
  const button = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('[data-send-form]');
  const open = async (container: HTMLElement, id: string) => {
    fireEvent.click(container.querySelector(`[data-conv-id="${id}"]`) as HTMLElement);
    await waitFor(() => expect(container.querySelector(`[data-conv-id="${id}"][data-state="selected"]`)).toBeTruthy());
  };

  it('reopens a closed conversation first, sends the form alone and leaves the written draft in its box; the answers stand beside', async () => {
    db.rows = [row('c-1', { assigned_to: 'me' })];
    db.listsLater = true;
    const { container } = mount();
    await open(container, 'c-1');
    const box = container.querySelector<HTMLTextAreaElement>('[data-inbox="composer"] textarea')!;
    fireEvent.change(box, { target: { value: 'half a sentence' } });
    await waitFor(() => expect(button(container)).toBeTruthy());
    await waitFor(() => expect(document.querySelector('[data-submission="s-1"]')?.textContent).toContain('A-12'));
    fireEvent.keyDown(button(container)!, { key: 'Enter' });
    await waitFor(() => expect(document.querySelector('[data-send-form-id]')).toBeTruthy());
    await act(async () => { fireEvent.click(document.querySelector('[data-send-form-id]')!); });
    await waitFor(() => expect(db.sent).toHaveLength(1));
    expect(db.calls).toEqual(['patch c-1 open']);
    expect(db.sent[0]).toMatchObject({ formId: form.id, conversationId: 'c-1', body: '' });
    expect(db.sent[0].attachmentId).toBeUndefined();
    await waitFor(() => expect(container.querySelector('[data-conv-id="c-1"][data-state="selected"]')).toBeTruthy());
    expect(container.querySelector<HTMLTextAreaElement>('[data-inbox="composer"] textarea')?.value).toBe('half a sentence');
  });

  it('is not offered, and no answers are asked for, in a conversation of another channel', async () => {
    db.rows = [row('c-tg', { status: 'open', assigned_to: 'me', metadata: { channel: 'telegram' } })];
    const { container } = mount('all');
    await open(container, 'c-tg');
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(button(container)).toBeNull();
    expect(asked.filter((url) => url.includes('/submissions'))).toEqual([]);
  });
});

describe('one of the workspace’s discount codes, from the composer', () => {
  const coupon = { id: '22222222-2222-4222-8222-222222222222', title: 'Ten percent off', code: 'WELCOME', ends_at: null };
  let planned: boolean;
  const asked: string[] = [];
  beforeEach(() => {
    planned = true;
    asked.length = 0;
    clearEffectiveEntitlementsCache();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(url);
      const body = url.includes('/sendable') ? { coupons: [coupon] }
        : url.includes('/effective') ? { modules: {}, channels: {}, limits: {}, features: { widget_coupons: { value: planned } } } : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    db.messages = [{
      id: 'm-1', conversation_id: 'c-1', sender_type: 'agent', sender_id: 'me', body: 'Discount code: Ten percent off', created_at: '2026-10-25T09:00:00Z',
      metadata: { shop: { v: 1, coupon: { id: coupon.id } } },
    }];
  });
  afterEach(() => { db.messages = []; clearEffectiveEntitlementsCache(); vi.unstubAllGlobals(); });
  const open = async (container: HTMLElement) => {
    fireEvent.click(container.querySelector('[data-conv-id="c-1"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-conv-id="c-1"][data-state="selected"]')).toBeTruthy());
  };

  it('goes out alone and leaves the draft; a refusal is said in its own words, and the menu is read again', async () => {
    db.rows = [row('c-1', { status: 'open', assigned_to: 'me' })];
    const { container } = mount('all');
    await open(container);
    fireEvent.change(container.querySelector<HTMLTextAreaElement>('[data-inbox="composer"] textarea')!, { target: { value: 'half a sentence' } });
    await waitFor(() => expect(container.querySelector('[data-send-coupon]')).toBeTruthy());
    // Under the message that had one: which card it was.
    expect(container.querySelector('[data-inbox="bubble"] [data-shop-note]')?.textContent).toContain('widgetShop.inbox.couponNamed');
    db.sends = [new Error('coupon_not_active')];
    fireEvent.keyDown(container.querySelector('[data-send-coupon]')!, { key: 'Enter' });
    await waitFor(() => expect(document.querySelector('[data-send-coupon-id]')).toBeTruthy());
    await act(async () => { fireEvent.click(document.querySelector('[data-send-coupon-id]')!); });
    await waitFor(() => expect(db.sent).toHaveLength(1));
    expect(db.sent[0]).toMatchObject({ couponId: coupon.id, conversationId: 'c-1', body: '' });
    expect(toastSpy).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'widgetShop.inbox.failed', description: 'widgetShop.errors.coupon_not_active' }));
    await waitFor(() => expect(asked.filter((url) => url.includes('/sendable'))).toHaveLength(2));
    expect(container.querySelector<HTMLTextAreaElement>('[data-inbox="composer"] textarea')?.value).toBe('half a sentence');
  });

  it('is neither offered nor asked for without the plan or in another channel', async () => {
    planned = false;
    db.rows = [row('c-1', { status: 'open', assigned_to: 'me' })];
    let view = mount('all');
    await open(view.container);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(view.container.querySelector('[data-send-coupon]')).toBeNull();
    view.unmount();
    planned = true;
    clearEffectiveEntitlementsCache();
    db.rows = [row('c-1', { status: 'open', assigned_to: 'me', metadata: { channel: 'telegram' } })];
    view = mount('all');
    await open(view.container);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(view.container.querySelector('[data-send-coupon]')).toBeNull();
    expect(asked.filter((url) => url.includes('/sendable'))).toEqual([]);
  });
});
