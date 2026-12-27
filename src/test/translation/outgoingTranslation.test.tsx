/**
 * A reply in a translated conversation of the Inbox: seen in the visitor's
 * language before anything is sent, corrected or sent as written by a click,
 * kept when anything fails, and never mixed up with another conversation's.
 *
 * The real page, composer and send hook; the network is a fake whose answers
 * the test gives.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createPanelQueryClient } from '@/lib/queryClient';
import { fakeTranslationServer, held, outboundView, refusal, say, settingsOf, viewOf } from './fakeTranslationServer';

type Sent = {
  conversation_id: string; body: string; attachment_id: string | null; client_message_id: string;
  post_send_action: string; translation?: { id: string };
};
const net = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  messages: {} as Record<string, Array<Record<string, unknown>>>,
  sends: [] as Array<{ args: unknown; ok: () => void; fail: (code: string) => void }>,
  suggestionSent: [] as boolean[],
  planOn: true,
}));
const toastSpy = vi.hoisted(() => vi.fn());
const copySpy = vi.hoisted(() => vi.fn(async (_text: string) => true));

vi.mock('@/lib/conversations-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/conversations-api')>();
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      sendMessage: (args: unknown) => new Promise((resolve, reject) => {
        net.sends.push({ args, ok: () => resolve({ ok: true }), fail: (code) => reject(Object.assign(new Error(code), { code })) });
      }),
      sendTyping: async () => undefined,
    },
  };
});
vi.mock('@/i18n', async () => {
  const { say: t } = await import('./fakeTranslationServer');
  return { useTranslation: () => ({ t, dir: 'ltr', locale: 'en' }) };
});
vi.mock('@/lib/clipboard', () => ({ copyText: copySpy }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceRole', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useWorkspaceRole: () => ({ data: 'agent', isPending: false, isSuccess: true }) }));
vi.mock('@/hooks/useInboxDepartments', () => ({ useInboxDepartments: () => ({ data: [] }) }));
vi.mock('@/hooks/useCannedResponses', () => ({ useTrackCannedResponseUse: () => ({ mutate: () => undefined }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: [] }) }));
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => undefined }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy, useToast: () => ({ toast: toastSpy, toasts: [] }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: () => undefined, error: (title: string, more: object) => toastSpy({ title, ...more, variant: 'destructive' }) } }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ ready: true, plan: { status: 'ready', feature: (key: string) => net.planOn && key === 'ai_message_translation', module: () => true }, visible: () => false }),
}));
vi.mock('@/lib/planAccess', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), aiQueueVisible: () => false, colleaguesQueueVisible: () => false, needsHumanQueueVisible: () => false,
}));
vi.mock('@/components/inbox/ConversationActionPanel', () => ({ ConversationActionPanel: () => null }));
vi.mock('@/components/inbox/AiGuidancePanel', () => ({ AiGuidancePanel: () => null }));
vi.mock('@/components/inbox/GuidanceComposer', () => ({ GuidanceComposer: () => null }));
vi.mock('@/components/inbox/ConversationActivityPanel', () => ({ ConversationActivityPanel: () => null }));
vi.mock('@/components/inbox/AiSuggestionCard', () => ({
  AiSuggestionCard: ({ onSendNow, onInsert }: { onSendNow: (text: string, action?: string) => Promise<boolean>; onInsert: (text: string) => void }) => (
    <>
      <button onClick={() => { void onSendNow('Önerilen yanıt', 'resolve').then((ok) => { net.suggestionSent.push(ok); }); }}>suggestion: send now</button>
      <button onClick={() => onInsert('Eklenen öneri')}>suggestion: insert</button>
    </>
  ),
}));
vi.mock('@/components/inbox/OperatorAssistPanel', () => ({ OperatorAssistPanel: () => null }));
vi.mock('@/components/inbox/SidebarCallCard', () => ({ SidebarCallCard: () => null }));
vi.mock('@/components/inbox/TeamChatPanel', () => ({ default: () => null }));
vi.mock('@/components/canned-responses/CannedResponsePicker', async () => {
  const { forwardRef } = await import('react');
  return {
    CannedResponsePicker: forwardRef(({ onSelect }: { onSelect: (row: object) => void }, _ref) => (
      <button onClick={() => onSelect({ id: 'canned-1', body: 'Hazır yanıt' })}>canned</button>
    )),
  };
});
vi.mock('@/features/contacts/ContactDrawer', () => ({ ContactDrawer: () => null }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null }));
vi.mock('@/hooks/useConversations', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useConversations: () => ({ data: net.rows, isLoading: false, isPlaceholderData: false }),
  useConversationMessages: (id: string) => ({ data: net.messages[id] ?? NONE }),
  useDeleteAllConversations: () => ({ mutateAsync: async () => ({ deleted: 0 }), isPending: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
}));
const NONE: never[] = [];

const { default: InboxPage } = await import('@/pages/app/InboxPage');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

const server = fakeTranslationServer();
const row = (id: string, metadata: object = {}) => ({
  id, workspace_id: 'ws-1', status: 'open', subject: `Chat ${id}`, assigned_to: 'me', metadata, contacts: { name: `Visitor ${id}` }, contact_id: null,
  created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T09:00:00Z', last_message_at: '2026-10-25T09:00:00Z', unread_count: 0,
});

vi.setConfig({ testTimeout: 20_000 });

let container: HTMLElement;
let qc: QueryClient;
const settle = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const box = () => container.querySelector('[data-inbox="composer-box"] textarea') as HTMLTextAreaElement;
const card = () => container.querySelector('[data-translation="preview"]') as HTMLElement | null;
const state = () => card()?.dataset.translationState;
const correction = () => within(card()!).getByRole('textbox') as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const press = async (name: string) => { fireEvent.click(within(card()!).getByRole('button', { name })); await settle(); };
async function enter(more: object = {}) {
  fireEvent.keyDown(box(), { key: 'Enter', ...more });
  await settle();
}
async function open(id: string) {
  fireEvent.click(container.querySelector(`[data-conv-id="${id}"]`) as HTMLElement);
  await waitFor(() => expect(container.querySelector(`[data-conv-id="${id}"][data-state="selected"]`)).toBeTruthy());
  await settle();
}
const sent = (n = 0) => net.sends[n].args as Sent;
const previews = () => server.of('POST /preview').map((call) => call.body);

function mount() {
  qc = createPanelQueryClient();
  ({ container } = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/shop/inbox']}>
        <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ));
}
const barIsOn = () => waitFor(() => expect(container.querySelector('[data-translation="bar"][data-translation-state="on"]')).toBeTruthy());

beforeEach(async () => {
  Object.assign(net, { rows: [row('A'), row('B')], messages: {}, sends: [], suggestionSent: [], planOn: true });
  clearComposerDrafts();
  toastSpy.mockClear();
  copySpy.mockClear();
  server.reset();
  server.settings.A = settingsOf();
  server.settings.B = settingsOf({ enabled: false });
  vi.stubGlobal('fetch', server.fetch);
});
afterEach(async () => {
  cleanup();
  clearComposerDrafts();
  net.sends.forEach((one) => one.ok());
  await settle();
  vi.unstubAllGlobals();
});
async function start() {
  mount();
  await open('A');
  await barIsOn();
}

describe('without translation', () => {
  it('a send is exactly what it was: no new field, no preview, no request', async () => {
    net.planOn = false;
    mount();
    await open('A');
    type('hello');
    await enter();
    expect(sent()).toEqual({
      workspace_id: 'ws-1', conversation_id: 'A', body: 'hello', attachment_id: null, post_send_action: 'none',
      client_message_id: expect.any(String), metadata: { source: 'inbox' },
    });
    expect(server.calls).toEqual([]);
    expect(container.querySelector('[data-translation]')).toBeNull();
  });

  it('where it is off, a reply goes at once', async () => {
    mount();
    await open('B');
    type('hello');
    await enter();
    expect(sent()).toMatchObject({ conversation_id: 'B', body: 'hello' });
    expect(sent()).not.toHaveProperty('translation');
    expect(previews()).toEqual([]);
  });
});

describe('a reply while translation is on', () => {
  it('Enter shows it in the visitor’s language, Enter again sends exactly that', async () => {
    await start();
    type('  Siparişiniz yolda.  ');
    await enter();
    expect(net.sends).toHaveLength(0);
    expect(previews()).toEqual([{ workspace_id: 'ws-1', conversation_id: 'A', draft_id: expect.stringMatching(/^[0-9a-f-]{36}$/), text: 'Siparişiniz yolda.' }]);
    expect(state()).toBe('ready');
    expect(correction().value).toBe('[de] Siparişiniz yolda.');
    expect([correction().dir, correction().lang]).toEqual(['ltr', 'de']);
    expect(box().value).toBe('  Siparişiniz yolda.  ');

    await enter();
    expect(sent()).toMatchObject({ body: '[de] Siparişiniz yolda.', translation: { id: expect.any(String) }, post_send_action: 'none' });
    expect(box().value).toBe('');
    expect(card()).toBeNull();
    expect(server.of('PATCH *')).toEqual([]);

    // The next reply is another one, also when it says the same.
    await act(async () => { net.sends[0].ok(); });
    type('Siparişiniz yolda.');
    await enter();
    expect(previews()[1].draft_id).not.toBe(previews()[0].draft_id);
  });

  it('a correction is saved first, and is what goes', async () => {
    await start();
    type('Ödeme https://shop.test/x adresinde.');
    await enter();
    fireEvent.change(correction(), { target: { value: 'Die Zahlung ist dort.' } });
    // What the correction lost is said, and does not stop it.
    expect(card()!.querySelector('[data-translation-missing]')!.textContent).toContain('https://shop.test/x');
    await press('Send translation');
    expect(server.of('PATCH *').map((c) => c.body)).toEqual([{ workspace_id: 'ws-1', text: 'Die Zahlung ist dort.' }]);
    expect(sent()).toMatchObject({ body: 'Die Zahlung ist dort.', translation: { id: server.of('PATCH *')[0].path.slice(1) } });
  });

  it('a correction that is not saved sends nothing and keeps everything', async () => {
    server.routes['PATCH *'] = () => refusal(503, 'translation_unavailable');
    await start();
    type('Merhaba');
    await enter();
    fireEvent.change(correction(), { target: { value: 'Guten Tag' } });
    await press('Send translation');
    expect(net.sends).toHaveLength(0);
    expect(correction().value).toBe('Guten Tag');
    expect(card()!.textContent).toContain(say('messageTranslation.errors.translation_unavailable'));
    expect(box().value).toBe('Merhaba');
  });

  it('"Send original" sends what was written, by that click only', async () => {
    await start();
    type('Merhaba');
    await enter();
    await press('Send original');
    expect(sent()).toMatchObject({ body: 'Merhaba' });
    expect(sent()).not.toHaveProperty('translation');
  });

  it('one already in the visitor’s language says so and goes as it is; it can be translated anyway', async () => {
    server.routes['POST /preview'] = (call) => ({ body: { translation: call.body.retry ? outboundView('Danke') : outboundView('Danke', { status: 'skipped', text: null, skip_reason: 'same_language' }) } });
    await start();
    type('Danke');
    await enter();
    expect(state()).toBe('skipped');
    expect(card()!.textContent).toContain('This is already in German');
    await press('Translate anyway');
    expect(previews()[1].retry).toBe(true);
    expect(state()).toBe('ready');

    type('Danke schön');
    await enter();
    expect(state()).toBe('skipped');
    await enter();
    expect(sent()).toMatchObject({ body: 'Danke schön' });
    expect(sent()).not.toHaveProperty('translation');
  });

  it('a file alone goes without a preview', async () => {
    const { conversationsApi } = await import('@/lib/conversations-api');
    Object.assign(conversationsApi, { initAttachment: async () => ({ attachment_id: 'file-1' }), uploadAttachment: async () => ({ ok: true }) });
    await start();
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'plan.png', { type: 'image/png' })] } });
    await settle(10);
    await enter();
    expect(sent()).toMatchObject({ body: '', attachment_id: 'file-1' });
    expect(previews()).toEqual([]);
  });

  it('Enter that picks a word of an input method sends and translates nothing', async () => {
    await start();
    type('こんにちは');
    await enter({ isComposing: true });
    await enter({ keyCode: 229 });
    expect(previews()).toEqual([]);
    await open('B');
    type('こんにちは');
    await enter({ isComposing: true });
    expect(net.sends).toHaveLength(0);
    await enter();
    expect(net.sends).toHaveLength(1);
  });

  it('a canned reply and a taken suggestion are seen first too', async () => {
    await start();
    fireEvent.click(screen.getByText('canned'));
    await enter();
    expect(previews()[0].text).toBe('Hazır yanıt');
    expect(net.sends).toHaveLength(0);
    type('');
    fireEvent.click(screen.getByText('suggestion: insert'));
    await enter();
    expect(previews()[1].text).toBe('Eklenen öneri');
    expect(net.sends).toHaveLength(0);
  });
});

describe('a suggestion’s "Send now"', () => {
  it('shows it first, leaves the box alone, and answers its card once it was sent, with its own action', async () => {
    await start();
    type('kendi yazdığım');
    fireEvent.click(screen.getByText('suggestion: send now'));
    await settle();
    expect(net.sends).toHaveLength(0);
    expect(net.suggestionSent).toEqual([]);
    expect(card()!.textContent).toContain('The suggestion in German');
    await press('Send translation');
    expect(sent()).toMatchObject({ body: '[de] Önerilen yanıt', post_send_action: 'resolve', translation: { id: expect.any(String) } });
    expect(net.suggestionSent).toEqual([]);
    await act(async () => { net.sends[0].ok(); });
    await settle();
    expect(net.suggestionSent).toEqual([true]);
    expect(box().value).toBe('kendi yazdığım');
  });

  it('refused, it is shown again and goes as the same message; closed, its card is told it was not sent', async () => {
    await start();
    fireEvent.click(screen.getByText('suggestion: send now'));
    await settle();
    await press('Send translation');
    await act(async () => { net.sends[0].fail('bad gateway'); });
    await settle();
    expect(state()).toBe('ready');
    await press('Send translation');
    expect(sent(1)).toEqual(sent(0));
    await act(async () => { net.sends[1].fail('bad gateway'); });
    await settle();
    await press('Close');
    expect(net.suggestionSent).toEqual([false]);
    expect(previews()).toHaveLength(1);
  });
});

describe('when it cannot be translated', () => {
  it.each(['ai_unavailable', 'ai_allowance_exhausted', 'protected_text_changed'] as const)('%s: the draft stays, nothing is sent, Enter does nothing, and a click tries again', async (error) => {
    server.routes['POST /preview'] = () => ({ body: { translation: outboundView('Merhaba', { status: 'failed', text: null, error }) } });
    await start();
    type('Merhaba');
    await enter();
    expect(state()).toBe('failed');
    expect(card()!.textContent).toContain(say(`messageTranslation.errors.${error}`));
    await enter();
    expect(net.sends).toHaveLength(0);
    expect(previews()).toHaveLength(1);
    expect(box().value).toBe('Merhaba');

    delete server.routes['POST /preview'];
    await press('Try again');
    expect(previews()[1]).toMatchObject({ retry: true, draft_id: previews()[0].draft_id });
    expect(state()).toBe('ready');
  });

  it('the visitor’s language is not known: it says to choose it, and goes on once it is chosen', async () => {
    server.routes['POST /preview'] = () => refusal(409, 'visitor_language_unknown');
    await start();
    type('Merhaba');
    await enter();
    expect(card()!.textContent).toContain(say('messageTranslation.errors.visitor_language_unknown'));
    await press('Send original');
    expect(sent()).toMatchObject({ body: 'Merhaba' });
  });

  it('it is not known yet whether this conversation is translated: the reply waits', async () => {
    const answer = held();
    server.routes['GET /settings'] = () => answer.answer;
    mount();
    await open('A');
    type('Merhaba');
    await enter();
    expect(net.sends).toHaveLength(0);
    expect((container.querySelector('[data-inbox="send"]') as HTMLButtonElement).disabled).toBe(true);
    answer.give({ body: settingsOf({ enabled: false }) });
    await settle(10);
    await enter();
    expect(sent()).toMatchObject({ body: 'Merhaba' });
  });

  it('it cannot be read whether it is translated: only "Send original" sends', async () => {
    server.routes['GET /settings'] = () => refusal(400, 'broken');
    mount();
    await open('A');
    await waitFor(() => expect(container.querySelector('[data-translation="bar"][data-translation-state="error"]')).toBeTruthy());
    type('Merhaba');
    await enter();
    await waitFor(() => expect(state()).toBe('failed'));
    await enter();
    expect(net.sends).toHaveLength(0);
    await press('Send original');
    expect(sent()).toMatchObject({ body: 'Merhaba' });
  });
});

describe('a send that is refused', () => {
  it('brings the operator’s own words back, keeps the preview, and goes again as the same message with the same translation', async () => {
    await start();
    type('Merhaba');
    await enter();
    fireEvent.change(correction(), { target: { value: 'Guten Tag' } });
    await press('Send translation');
    expect(box().value).toBe('');
    await act(async () => { net.sends[0].fail('bad gateway'); });
    await settle();
    expect(box().value).toBe('Merhaba');
    expect(state()).toBe('ready');
    expect(correction().value).toBe('Guten Tag');
    await enter();
    expect(sent(1)).toEqual(sent(0));
    expect(previews()).toHaveLength(1);
    expect(server.of('PATCH *')).toHaveLength(1);
  });

  it('says why when it was the translation, which is then read again', async () => {
    await start();
    type('Merhaba');
    await enter();
    await enter();
    await act(async () => { net.sends[0].fail('translation_changed'); });
    await settle();
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining(say('messageTranslation.errors.translation_changed')) }));
    expect(card()).toBeNull();
    expect(box().value).toBe('Merhaba');
    await enter();
    expect(previews()[1].draft_id).toBe(previews()[0].draft_id);
    expect(net.sends).toHaveLength(1);
  });

  it('an answer that was lost: a correction made since is told that the first went out, and then goes as a new message', async () => {
    await start();
    type('Merhaba');
    await enter();
    await enter();
    await act(async () => { net.sends[0].fail('bad gateway'); });
    await settle();
    expect(state()).toBe('ready');
    server.routes['PATCH *'] = () => refusal(409, 'translation_already_sent');
    fireEvent.change(correction(), { target: { value: 'Guten Tag' } });
    await press('Send translation');
    expect(state()).toBe('failed');
    expect(card()!.textContent).toContain(say('messageTranslation.errors.translation_already_sent'));
    expect(net.sends).toHaveLength(1);
    await press('Try again');
    await enter();
    expect(previews()[1].draft_id).not.toBe(previews()[0].draft_id);
    expect(sent(1).client_message_id).not.toBe(sent(0).client_message_id);
  });

  it('two Enters at once send one message', async () => {
    await start();
    type('Merhaba');
    await enter();
    fireEvent.change(correction(), { target: { value: 'Guten Tag' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await settle(10);
    expect(net.sends).toHaveLength(1);
    expect(server.of('PATCH *')).toHaveLength(1);
  });
});

describe('"Send original" after a translated send whose answer was lost', () => {
  it('goes as a message of its own: under the first one\'s key it would be answered with that one', async () => {
    await start();
    type('Merhaba');
    await enter();
    await enter();
    await act(async () => { net.sends[0].fail('bad gateway'); });
    await settle();
    await press('Send original');
    expect(sent(1)).toMatchObject({ body: 'Merhaba' });
    expect(sent(1)).not.toHaveProperty('translation');
    expect(sent(1).client_message_id).not.toBe(sent(0).client_message_id);
    // Refused too, it goes again as the same message.
    await act(async () => { net.sends[1].fail('bad gateway'); });
    await settle();
    expect(box().value).toBe('Merhaba');
  });

  it('a suggestion\'s too', async () => {
    await start();
    fireEvent.click(screen.getByText('suggestion: send now'));
    await settle();
    await press('Send translation');
    await act(async () => { net.sends[0].fail('bad gateway'); });
    await settle();
    await press('Send original');
    expect(sent(1)).toMatchObject({ body: 'Önerilen yanıt' });
    expect(sent(1).client_message_id).not.toBe(sent(0).client_message_id);
  });
});

describe('Enter held down', () => {
  it('never sends what nobody has read, a translation or a reply that needs none', async () => {
    await start();
    type('Merhaba');
    await enter();
    expect(state()).toBe('ready');
    await enter({ repeat: true });
    expect(net.sends).toHaveLength(0);
    await enter();
    expect(net.sends).toHaveLength(1);

    server.routes['POST /preview'] = () => ({ body: { translation: outboundView('Danke', { status: 'skipped', text: null, skip_reason: 'same_language' }) } });
    type('Danke');
    await enter();
    await enter({ repeat: true });
    expect(state()).toBe('skipped');
    expect(net.sends).toHaveLength(1);
  });
});

describe('a file that is not ready', () => {
  it('its reply can be read, and its buttons wait for the file instead of doing nothing', async () => {
    const { conversationsApi } = await import('@/lib/conversations-api');
    const upload = held();
    Object.assign(conversationsApi, { initAttachment: async () => ({ attachment_id: 'file-1' }), uploadAttachment: () => upload.answer });
    await start();
    type('Merhaba');
    await enter();
    const button = (name: string) => within(card()!).getByRole('button', { name }) as HTMLButtonElement;
    expect(button('Send translation').disabled).toBe(false);
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'plan.png', { type: 'image/png' })] } });
    await settle(10);
    expect([button('Send translation').disabled, button('Send original').disabled]).toEqual([true, true]);
    expect(card()!.textContent).not.toContain(say('messageTranslation.preview.enterSends'));
    upload.give({ body: {} });
    await settle(10);
    expect([button('Send translation').disabled, button('Send original').disabled]).toEqual([false, false]);
  });
});

describe('without a view of the screen', () => {
  const said = () => card()!.querySelector('[aria-live="polite"]')!.textContent;
  it('says that the translation is there and what Enter does; the box\'s reply only', async () => {
    await start();
    type('Merhaba');
    await enter();
    expect(said()).toBe('The translation into German is ready. Press Enter in the message box to send it.');
    fireEvent.click(screen.getByText('suggestion: send now'));
    await settle();
    expect(said()).toBe('The translation into German is ready.');
  });

  it.each(['Close', 'Send translation', 'Send original'])('after "%s" the focus is in the message box', async (name) => {
    await start();
    type('Merhaba');
    await enter();
    within(card()!).getByRole('button', { name }).focus();
    await press(name);
    expect(document.activeElement).toBe(box());
  });

  it('after "Try again" too', async () => {
    server.routes['POST /preview'] = () => ({ body: { translation: outboundView('Merhaba', { status: 'failed', text: null, error: 'ai_unavailable' }) } });
    await start();
    type('Merhaba');
    await enter();
    await press('Try again');
    expect(document.activeElement).toBe(box());
  });
});

describe('answers that come late', () => {
  it('a late result stays with the conversation it was asked in', async () => {
    const answer = held();
    server.routes['POST /preview'] = () => answer.answer;
    server.settings.B = settingsOf({ visitor_language: 'fr' });
    await start();
    type('Merhaba A');
    await enter();
    expect(state()).toBe('translating');
    await open('B');
    type('Merhaba B');
    answer.give({ body: { translation: outboundView('Merhaba A') } });
    await settle(10);
    // Nothing of it here: the box is as it was, and Enter asks for this one's own.
    expect(card()).toBeNull();
    expect(box().value).toBe('Merhaba B');
    delete server.routes['POST /preview'];
    await enter();
    expect(previews()[1]).toMatchObject({ conversation_id: 'B', text: 'Merhaba B' });
    expect(net.sends).toHaveLength(0);
    // It waits where it belongs.
    await open('A');
    expect(correction().value).toBe('[de] Merhaba A');
    await enter();
    expect(sent()).toMatchObject({ conversation_id: 'A', body: '[de] Merhaba A' });
  });

  it('one for words changed meanwhile is dropped', async () => {
    const answer = held();
    server.routes['POST /preview'] = () => answer.answer;
    await start();
    type('Merhaba');
    await enter();
    type('Merhaba, nasılsınız?');
    answer.give({ body: { translation: outboundView('Merhaba') } });
    await settle(10);
    expect(card()).toBeNull();
    // Back to the same words: they are looked at again, not sent unseen.
    delete server.routes['POST /preview'];
    type('Merhaba');
    expect(card()).toBeNull();
    await enter();
    expect(net.sends).toHaveLength(0);
    expect(state()).toBe('ready');
  });

  it('one for words changed and asked again is not taken for the new ones, and nothing goes with it', async () => {
    const [first, second] = [held(), held()];
    let asked = 0;
    server.routes['POST /preview'] = () => (asked++ ? second : first).answer;
    await start();
    type('Merhaba');
    await enter();
    type('İyi günler');
    await enter();
    expect(previews().map((body) => body.text)).toEqual(['Merhaba', 'İyi günler']);
    expect(state()).toBe('translating');
    first.give({ body: { translation: outboundView('Merhaba') } });
    await settle(10);
    // Still asked for: the card shows nothing of the old one, and Enter sends nothing.
    expect(state()).toBe('translating');
    expect(card()!.textContent).not.toContain('[de] Merhaba');
    await enter();
    expect(net.sends).toHaveLength(0);
    second.give({ body: { translation: outboundView('İyi günler') } });
    await settle(10);
    expect(correction().value).toBe('[de] İyi günler');
    await enter();
    expect(sent()).toMatchObject({ body: '[de] İyi günler' });
    expect(net.sends).toHaveLength(1);
  });

  it('a failure that comes late says nothing about the newer reply', async () => {
    const [first, second] = [held(), held()];
    let asked = 0;
    server.routes['POST /preview'] = () => (asked++ ? second : first).answer;
    await start();
    type('Merhaba');
    await enter();
    type('İyi günler');
    await enter();
    first.give(refusal(503, 'translation_unavailable'));
    await settle(10);
    expect(state()).toBe('translating');
    second.give({ body: { translation: outboundView('İyi günler') } });
    await settle(10);
    expect(state()).toBe('ready');
    expect(correction().value).toBe('[de] İyi günler');
  });

  it('one for a session that ended reaches nobody', async () => {
    const answer = held();
    server.routes['POST /preview'] = () => answer.answer;
    await start();
    type('Merhaba');
    await enter();
    act(() => clearComposerDrafts());
    answer.give({ body: { translation: outboundView('Merhaba') } });
    await settle(10);
    expect(card()).toBeNull();
  });
});

it('the chat is given to a colleague: a send refused for it brings the words back to their writer, never to the colleague’s box', async () => {
  await start();
  type('Merhaba');
  await enter();
  await enter();
  await open('B');
  await act(async () => { net.sends[0].fail('already_assigned'); });
  await settle();
  expect(box().value).toBe('');
  expect(card()).toBeNull();
  expect(toastSpy).toHaveBeenCalledTimes(1);
  await open('A');
  expect(box().value).toBe('Merhaba');
  expect(correction().value).toBe('[de] Merhaba');
});

it('a new language of the visitor asks for the reply again: it never goes in the old one', async () => {
  await start();
  type('Merhaba');
  await enter();
  expect(state()).toBe('ready');
  server.settings.A = settingsOf({ visitor_language: 'fr', visitor_language_source: 'operator' });
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); await qc.invalidateQueries({ queryKey: ['thread-translation'] }); });
  await waitFor(() => expect(card()).toBeNull());
  server.routes['POST /preview'] = () => ({ body: { translation: outboundView('Merhaba', { target_language: 'fr', text: 'Bonjour' }) } });
  await enter();
  expect(net.sends).toHaveLength(0);
  expect(correction().value).toBe('Bonjour');
});

it('a colleague turns translation off with a preview open: it is said, and the words stay in the box', async () => {
  await start();
  type('Merhaba');
  await enter();
  server.settings.A = settingsOf({ enabled: false });
  await act(async () => { await qc.invalidateQueries({ queryKey: ['thread-translation'] }); });
  await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: say('messageTranslation.errors.translation_off') }));
  expect(card()).toBeNull();
  expect(box().value).toBe('Merhaba');
  expect(net.sends).toHaveLength(0);
});

describe('the thread reads in the operator’s language', () => {
  afterEach(() => localStorage.clear());
  beforeEach(() => {
    net.messages.A = [
      { id: 'm1', body: 'Wo ist meine Bestellung?', sender_type: 'contact', created_at: '2026-10-25T09:00:00Z', metadata: {}, translation: viewOf({ text: 'Siparişim nerede?' }) },
      { id: 'm2', body: '> Anna: Wo ist …\n\nUnterwegs.', sender_type: 'agent', sender_id: 'me', created_at: '2026-10-25T09:01:00Z', metadata: {}, translation: outboundView('> Anna: Wo ist …\n\nYolda.') },
    ];
  });
  const log = () => within(screen.getByRole('log'));
  const bubbles = () => [...screen.getByRole('log').querySelectorAll('[data-translation="bubble"]')].map((one) => [...one.querySelectorAll('p')].map((p) => [p.textContent, p.dir, p.lang]));

  it('with the other text under it, the visitor’s message and the reply alike; the quote of a reply once, and Copy takes the first', async () => {
    await start();
    expect(bubbles()).toEqual([
      [['Siparişim nerede?', 'ltr', 'tr'], ['Wo ist meine Bestellung?', 'ltr', 'de']],
      [['Yolda.', 'ltr', 'tr'], ['Unterwegs.', 'ltr', 'de']],
    ]);
    expect(log().getAllByText('Wo ist …')).toHaveLength(1);
    expect(log().queryByRole('button', { name: /^Show/ })).toBeNull();
    fireEvent.click(log().getAllByRole('button', { name: say('inbox.copy') })[0]);
    await waitFor(() => expect(copySpy).toHaveBeenCalledWith('Siparişim nerede?'));
    fireEvent.click(log().getAllByRole('button', { name: say('inbox.copy') })[1]);
    await waitFor(() => expect(copySpy).toHaveBeenLastCalledWith(expect.stringContaining('Yolda.')));
    // What is stored is not asked for again.
    expect(server.of('POST /messages')).toEqual([]);
  });

  it('one at a time for who chose it: the other on a click, and Copy takes what is on screen', async () => {
    localStorage.setItem('inbox.translatedTexts.me', 'one');
    await start();
    expect(bubbles()).toEqual([[['Siparişim nerede?', 'ltr', 'tr']], [['Unterwegs.', 'ltr', 'de']]]);
    fireEvent.click(log().getByRole('button', { name: 'Show what was written' }));
    fireEvent.click(log().getByRole('button', { name: 'Show original' }));
    expect(bubbles()).toEqual([[['Wo ist meine Bestellung?', 'ltr', 'de']], [['Yolda.', 'ltr', 'tr']]]);
    fireEvent.click(log().getAllByRole('button', { name: say('inbox.copy') })[0]);
    await waitFor(() => expect(copySpy).toHaveBeenCalledWith('Wo ist meine Bestellung?'));
    expect(server.of('POST /messages')).toEqual([]);
  });

  it('where nothing was translated a message is as it always was, whatever was chosen', async () => {
    server.settings.A = settingsOf({ enabled: false });
    net.messages.A = net.messages.A.map((message) => ({ ...message, translation: null }));
    mount();
    await open('A');
    const drawn = () => screen.getByRole('log').innerHTML.replace(/radix-[^"]*/g, '');
    const both = drawn();
    expect(screen.getByRole('log').querySelector('[data-translation]')).toBeNull();
    cleanup();
    localStorage.setItem('inbox.translatedTexts.me', 'one');
    mount();
    await open('A');
    expect(drawn()).toBe(both);
  });
});
