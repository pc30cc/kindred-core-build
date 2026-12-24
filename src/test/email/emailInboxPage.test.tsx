/**
 * The Email inbox page: a mail shows its own pictures in their places, read
 * from our attachment route only; a new mail names the address it cannot be
 * sent to; what is written goes in its own direction; a mail that did not go
 * out says why in the panel's language; and a mailbox that did
 * not connect says what to do.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import { readRecipients } from '@/lib/emailReply';
import { mailFailureReason } from '../../../shared/channels/mailFailure';
import { GMAIL_ERROR_MESSAGES } from '../../../server/services/channels/gmail/types';
import { YAHOO_ERROR_MESSAGES } from '../../../server/services/channels/yahoo/types';
import type { EmailAttachmentView, EmailMessageView } from '@/lib/emailInbox-api';
import { pluginCatalogKey } from '@/features/plugins/usePlugins';
import { mailCatalog } from './mailCatalog';

const state = vi.hoisted(() => ({
  detail: null as unknown,
  list: { pages: [{ threads: [] }] },
  yahoo: false,
  connected: true,
  send: vi.fn(async (_input: unknown) => ({ messageId: 'sent-1' })),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/toast', () => ({ toast: state.toast }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'shop' } }),
  useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop' }),
  useWorkspacePath: () => (path: string) => path,
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'classic' }) }));
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({
  default: ({ value, onChange, dir }: { value: string; onChange: (html: string) => void; dir?: string }) => (
    <textarea aria-label="editor" dir={dir} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('@/hooks/useEmailInbox', () => ({
  useEmailThreads: () => ({ data: state.list, isLoading: false, isFetching: false, refetch: vi.fn(), hasNextPage: false }),
  useEmailThread: () => ({ data: state.detail, isLoading: false }),
  useSetEmailThreadRead: () => ({ mutate: vi.fn() }),
  useSetEmailThreadStarred: () => ({ mutate: vi.fn() }),
  useSendEmail: () => ({ mutateAsync: state.send, isPending: false }),
  useForgetOnRevoked: () => () => {},
  useEmailMailboxSync: () => {},
  threadBodyVersion: () => '1',
}));

const { default: EmailInboxPage } = await import('@/pages/app/email/EmailInboxPage');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

const PATH = '/api/email-inbox/ws-1/attachments';
const picture = (id: string, over: Partial<EmailAttachmentView> = {}): EmailAttachmentView => ({
  id, filename: `${id}.png`, contentType: 'image/png', sizeBytes: 3, contentId: `<${id}@mail>`, url: `${PATH}/${id}/file`, downloadPath: `${PATH}/${id}/file`, ...over,
});

function mail(over: Partial<EmailMessageView>): EmailMessageView {
  return {
    id: crypto.randomUUID(), externalMessageId: '<x@y>', direction: 'inbound', fromAddress: 'customer@example.com',
    toAddresses: [{ email: 'team@shop.example' }], ccAddresses: [], bccAddresses: [], textBody: 'hi', htmlBody: null,
    snippet: 'hi', isRead: true, deliveryStatus: 'sent', deliveryError: null, sentAt: '2026-12-01T10:00:00.000Z', attachments: [], ...over,
  };
}

function open(path = '/email', messages: EmailMessageView[] = [], locale: 'en' | 'fa' = 'en') {
  state.detail = {
    thread: { id: 't1', provider: 'gmail', subject: 'Order', participants: [], lastMessageAt: null, isRead: true, isStarred: false, labels: [], lastMessageSnippet: null },
    messages,
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(pluginCatalogKey('ws-1'), mailCatalog(!state.connected ? {} : state.yahoo ? { yahoo: 'team@shop.example' } : { gmail: 'team@shop.example' }));
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale} initialTranslations={locale === 'fa' ? fa : en}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/email/:threadId" element={<EmailInboxPage />} />
            <Route path="/email" element={<EmailInboxPage />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const frame = () => new DOMParser().parseFromString(document.querySelector('iframe')!.getAttribute('srcdoc')!, 'text/html');
const sources = () => Array.from(frame().querySelectorAll('img')).map((i) => i.getAttribute('src'));
let asked: string[];

beforeEach(() => {
  // The list and the mail side by side.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.startsWith('(min-width'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  state.send.mockClear();
  state.toast.error.mockClear();
  state.yahoo = false;
  state.connected = true;
  asked = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(String(url));
    return { ok: !String(url).includes('gone'), blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) };
  }));
});
afterEach(() => { cleanup(); clearComposerDrafts(); vi.unstubAllGlobals(); });

describe('the pictures inside a mail', () => {
  it('stand in their places, in the open message and the earlier ones', async () => {
    open('/email/t1', [
      mail({ htmlBody: '<p>old <img src="cid:sign@mail"></p>', attachments: [picture('sign')] }),
      mail({ htmlBody: '<p>new <img alt="Logo" src="CID:Logo%40mail"></p>', attachments: [picture('logo')] }),
    ]);
    await waitFor(() => expect(sources()).toEqual(['data:image/png;base64,AQID', 'data:image/png;base64,AQID']));
    expect(asked.map((u) => new URL(u, 'http://x').pathname)).toEqual([`${PATH}/logo/file`, `${PATH}/sign/file`]);
    expect(document.querySelector('iframe')!.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');
  });

  it('are read from our own route only, and nothing else in the mail changes', async () => {
    const html = '<p onclick="x()">a <img src="https://shop.example/a.png"> <img src="cid:none@mail"> <img src="cid:page@mail"> <img src="cid:far@mail"> <img src="cid:gone@mail"> <img src="cid:ok@mail"><script>x()</script></p>';
    open('/email/t1', [mail({
      htmlBody: html,
      attachments: [
        picture('page', { contentType: 'text/html' }), picture('far', { downloadPath: undefined, url: 'https://files.example/far.png' }),
        picture('gone'), picture('ok'),
      ],
    })]);
    await waitFor(() => expect(sources()).toContain('data:image/png;base64,AQID'));
    expect(sources()).toEqual(['https://shop.example/a.png', 'cid:none@mail', 'cid:page@mail', 'cid:far@mail', 'cid:gone@mail', 'data:image/png;base64,AQID']);
    expect(asked.map((u) => new URL(u, 'http://x').pathname)).toEqual([`${PATH}/gone/file`, `${PATH}/ok/file`]);
    expect(frame().querySelector('script, [onclick]')).toBeNull();
  });

  it('come in a new frame: one that loads a second document would take a Back of its own', async () => {
    open('/email/t1', [mail({ htmlBody: '<img src="cid:logo@mail">', attachments: [picture('logo')] })]);
    const first = document.querySelector('iframe')!;
    await waitFor(() => expect(sources()).toEqual(['data:image/png;base64,AQID']));
    expect(first.isConnected).toBe(false);
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
  });

  it('and the files under it are asked for in the open mailbox', async () => {
    state.yahoo = true;
    open('/email/t1', [mail({ htmlBody: '<img src="cid:logo@mail">', attachments: [picture('logo')] })]);
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toContain('?provider=yahoo');
    expect(frame().querySelector('a.file')!.getAttribute('href')).toContain('?provider=yahoo');
  });
});

describe('whom a new mail goes to', () => {
  it.each([
    ['a@x.com، b@y.com', ['a@x.com', 'b@y.com'], []],
    ['a@x.com; b@y.com؛c@z.com,', ['a@x.com', 'b@y.com', 'c@z.com'], []],
    ['a@x.com\nb@y.com\r\nA@x.com', ['a@x.com', 'b@y.com'], []],
    ['\u200fSara <sara@x.com>\u200e, ali@', ['sara@x.com'], ['ali@']],
    ['a@@x.com b@y.com, a..b@x.com, سارا@x.com', [], ['a@@x.com b@y.com', 'a..b@x.com', 'سارا@x.com']],
  ])('%j', (text, list, wrong) => {
    expect(readRecipients(text)).toEqual({ list, wrong });
  });

  async function compose(to: string, locale: 'en' | 'fa' = 'en') {
    open('/email', [], locale);
    fireEvent.click(document.querySelector('[data-email="bar"] button')!);
    const dialog = await screen.findByRole('dialog');
    const field = dialog.querySelectorAll('input')[0];
    fireEvent.change(field, { target: { value: to } });
    fireEvent.change(screen.getByLabelText('editor'), { target: { value: '<p>سلام.</p>' } });
    const send = () => fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => b.querySelector('.lucide-send'))!);
    return { field, send };
  }

  it('names the wrong address on its field and sends nothing until it is right', async () => {
    const { field, send } = await compose('ali@example.com، sara@', 'fa');
    expect(screen.queryByRole('alert')).toBeNull();
    send();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent!.replace(/[\u2068\u2069]/g, '')).toBe('این آدرس درست نیست: sara@');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(state.send).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'ali@example.com، sara@example.com' } });
    expect(screen.queryByRole('alert')).toBeNull();
    send();
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0]).toMatchObject({ to: ['ali@example.com', 'sara@example.com'], htmlBody: '<div dir="auto"><p>سلام.</p></div>' });
  });

  it('a pasted column of addresses stays apart', async () => {
    const { field } = await compose('');
    const paste = createEvent.paste(field, { clipboardData: { getData: () => 'a@x.com\r\nb@y.com\n' } });
    fireEvent(field, paste);
    expect(paste.defaultPrevented).toBe(true);
    expect(field.value).toBe('a@x.com, b@y.com');
  });
});

describe('a mail that did not go out', () => {
  const failed = (deliveryError: string | null) => mail({ direction: 'outbound', deliveryStatus: 'failed', deliveryError });
  const box = () => frame().querySelector('.err')?.textContent;

  it.each([
    ['Yahoo Mail returned an SMTP error while sending', 'refused'],
    ['send_outcome_unknown: an earlier attempt handed this mail to the provider', 'unknown'],
    ['Some words of the vendor', 'other'],
    [null, 'other'],
  ] as const)('says what to do in the panel\'s language, never the stored text (%s)', (stored, reason) => {
    state.yahoo = true;
    open('/email/t1', [failed(stored)], 'fa');
    const words = fa.emailInbox.notSent[reason].replace('{{provider}}', 'Yahoo Mail');
    expect(box()).toBe(words);
    expect(document.querySelector('[data-email="message-header"] [title]')).toHaveAttribute('title', words);
    if (stored) expect(document.documentElement.outerHTML).not.toContain(stored);
  });

  it('in Gmail too, and nothing at a mail that went', () => {
    open('/email/t1', [failed('Access to this Gmail account was revoked — please reconnect')]);
    expect(box()).toBe(en.emailInbox.notSent.disconnected);
    cleanup();
    open('/email/t1', [mail({ direction: 'outbound' })]);
    expect(box()).toBeUndefined();
  });

  it('every fixed sentence the server stores for a send has its own words', () => {
    const kinds = (messages: Record<string, string>, codes: string[]) => codes.map((c) => mailFailureReason(messages[c]));
    expect(kinds(YAHOO_ERROR_MESSAGES, ['yahoo_token_revoked', 'yahoo_auth_failed', 'yahoo_not_connected', 'yahoo_timeout', 'yahoo_network_error', 'yahoo_smtp_error']))
      .toEqual(['disconnected', 'disconnected', 'disconnected', 'unanswered', 'unanswered', 'refused']);
    expect(kinds(GMAIL_ERROR_MESSAGES, ['gmail_token_revoked', 'gmail_auth_failed', 'gmail_not_connected', 'gmail_insufficient_scope', 'gmail_timeout', 'gmail_network_error', 'gmail_rate_limited']))
      .toEqual(['disconnected', 'disconnected', 'disconnected', 'disconnected', 'unanswered', 'unanswered', 'unanswered']);
    // As the worker reports it: the mailbox's code, then what was said (its detail when there is one).
    expect(Object.keys({ ...YAHOO_ERROR_MESSAGES, ...GMAIL_ERROR_MESSAGES }).filter((code) => /token_revoked|auth_failed|not_connected|insufficient_scope|timeout|network_error|rate_limited|smtp_error/.test(code))
      .map((code) => [code, mailFailureReason(`${code}: 550 5.1.1 as the server said it`)])
      .filter(([, reason]) => reason === 'other')).toEqual([]);
    expect(mailFailureReason('yahoo_smtp_error: 550 5.1.1 no such user')).toBe('refused');
    expect(mailFailureReason('gmail_timeout: Gmail request timed out')).toBe('unanswered');
    expect(['integration disconnected', 'integration not found', 'credential missing', 'attachment_unreadable: a.pdf (HTTP 404)'].map(mailFailureReason))
      .toEqual(['disconnected', 'disconnected', 'disconnected', 'file']);
  });
});

describe('the direction of a mail', () => {
  it('is the panel\'s in an empty box and then that of what is written', () => {
    open('/email/t1', [mail({})], 'fa');
    const box = screen.getByLabelText('editor');
    expect(box).toHaveAttribute('dir', 'rtl');
    fireEvent.change(box, { target: { value: '<p>hello</p>' } });
    expect(box).toHaveAttribute('dir', 'auto');
  });
});

describe('a mailbox that did not connect', () => {
  const { errors } = en.plugins;
  it.each([
    ['gmail', 'gmail_insufficient_scope', errors.mail_permission_missing],
    ['gmail', 'gmail_access_denied', errors.mail_access_denied],
    ['yahoo', 'yahoo_account_already_connected', errors.mail_account_in_use],
    ['gmail', 'gmail_invalid_state', errors.mail_link_expired],
    ['gmail', 'Anything%20in%20the%20address', errors.generic],
  ])('%s, %s: says what to do', async (provider, reason, words) => {
    state.connected = false;
    open(`/email?${provider}=error&reason=${reason}`);
    const name = provider === 'yahoo' ? 'Yahoo Mail' : 'Gmail';
    expect(await screen.findByText(words.title.replace(/\{\{provider\}\}/g, name))).toBeTruthy();
    expect(document.body.textContent).toContain(words.body.replace(/\{\{provider\}\}/g, name));
    expect(document.body.textContent).not.toContain('Anything');
  });
});
