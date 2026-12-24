/**
 * The Email inbox page: a mail shows its own pictures in their places, read
 * from our attachment route only; a new mail names the address it cannot be
 * sent to; what is written goes in its own direction; and a mailbox that did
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
import type { EmailAttachmentView, EmailMessageView } from '@/lib/emailInbox-api';

const state = vi.hoisted(() => ({
  detail: null as unknown,
  list: { pages: [{ threads: [] }] },
  yahoo: false,
  send: vi.fn(async (_input: unknown) => ({ messageId: 'sent-1' })),
  toast: vi.fn(),
}));

vi.mock('@/hooks/use-toast', () => ({ toast: state.toast }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'shop' } }),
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
  useGmailConnection: () => ({ data: { connection: { connected: !state.yahoo, emailAddress: 'team@shop.example' } }, isLoading: false }),
  useYahooConnection: () => ({ data: { connection: { connected: state.yahoo, emailAddress: 'team@shop.example' } }, isLoading: false }),
  useStartGmailOAuth: () => ({ mutate: vi.fn(), isPending: false }),
  useEmailMailboxSync: () => {},
  threadBodyVersion: () => '1',
}));

const { default: EmailInboxPage } = await import('@/pages/app/email/EmailInboxPage');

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
  render(
    <QueryClientProvider client={new QueryClient()}>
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
  state.send.mockClear();
  state.toast.mockClear();
  state.yahoo = false;
  asked = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(String(url));
    return { ok: !String(url).includes('gone'), blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
  it.each([
    ['gmail', 'gmail_insufficient_scope', en.emailInbox.oauthError.scope],
    ['gmail', 'gmail_access_denied', en.emailInbox.oauthError.denied],
    ['yahoo', 'yahoo_account_already_connected', en.emailInbox.oauthError.elsewhere],
    ['gmail', 'gmail_invalid_state', en.emailInbox.oauthError.expired],
    ['gmail', 'Anything%20in%20the%20address', en.plugins.error.generic],
  ])('%s, %s: says what to do', async (provider, reason, words) => {
    open(`/email?${provider}=error&reason=${reason}`);
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    expect(state.toast.mock.calls[0][0].description).toBe(words.replace('{{provider}}', provider === 'yahoo' ? 'Yahoo Mail' : 'Gmail'));
  });
});
