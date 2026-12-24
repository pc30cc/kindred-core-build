/**
 * A reply goes to the person the mail is with: the address the last received
 * mail asks to be answered at (Reply-To), else its sender; in a thread nobody
 * answered, whom our last mail was to; never the connected mailbox itself.
 * What is written while a mail is on its way stays in the box.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { EmailMessageView } from '@/lib/emailInbox-api';

const state = vi.hoisted(() => ({
  detail: null as unknown,
  // One object for every render, as the query cache gives.
  list: { pages: [{ threads: [] }] },
  send: vi.fn(async (_input: unknown) => ({ messageId: 'sent-1' })),
}));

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
  useGmailConnection: () => ({ data: { connection: { connected: true, emailAddress: 'team@shop.example', status: 'connected' } }, isLoading: false }),
  useYahooConnection: () => ({ data: { connection: { connected: false } }, isLoading: false }),
  useStartGmailOAuth: () => ({ mutate: vi.fn(), isPending: false }),
  useStartYahooOAuth: () => ({ mutate: vi.fn(), isPending: false }),
  useForgetOnRevoked: () => () => {},
  useEmailMailboxSync: () => {},
  threadBodyVersion: () => '1',
}));

const { default: EmailInboxPage } = await import('@/pages/app/email/EmailInboxPage');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

function mail(over: Partial<EmailMessageView>): EmailMessageView {
  return {
    id: crypto.randomUUID(), externalMessageId: '<x@y>', direction: 'inbound', fromAddress: 'Customer <customer@example.com>',
    toAddresses: [{ email: 'team@shop.example' }], ccAddresses: [], bccAddresses: [], textBody: 'hi', htmlBody: null,
    snippet: 'hi', isRead: true, deliveryStatus: 'sent', deliveryError: null, sentAt: '2026-12-01T10:00:00.000Z', attachments: [],
    ...over,
  };
}

const ours = (to: string[]) => mail({ direction: 'outbound', fromAddress: 'Shop <team@shop.example>', toAddresses: to.map((email) => ({ email })) });

function openThread(messages: EmailMessageView[], participants: string[], subject: string | null = 'Order') {
  state.detail = {
    thread: { id: 't1', provider: 'gmail', subject, participants: participants.map((email) => ({ email })), lastMessageAt: null, isRead: true, isStarred: false, labels: [], lastMessageSnippet: null },
    messages,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/email/t1']}>
        <Routes><Route path="/email/:threadId" element={<EmailInboxPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function reply(html = '<p>ok</p>'): Promise<{ to: string[]; textBody: string; htmlBody: string }> {
  fireEvent.change(screen.getByLabelText('editor'), { target: { value: html } });
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-email="composer"] button'));
  fireEvent.click(buttons[buttons.length - 1]);
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
  return state.send.mock.calls[0][0] as { to: string[]; textBody: string; htmlBody: string };
}

beforeEach(() => {
  state.send.mockClear();
  // The list and the mail side by side.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.startsWith('(min-width'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => { cleanup(); clearComposerDrafts(); vi.unstubAllGlobals(); });

describe('Email Inbox: whom a reply goes to', () => {
  it('the sender of the last received mail', async () => {
    openThread([mail({}), ours(['customer@example.com'])], ['Customer <customer@example.com>']);
    expect((await reply()).to).toEqual(['customer@example.com']);
  });

  it('the address that mail asks to be answered at, when it names one', async () => {
    openThread([mail({ fromAddress: 'Website form <forms@site.example>', replyToAddresses: [{ email: 'Sara <sara@example.com>' }] })], ['forms@site.example']);
    expect(document.querySelector('[data-email="composer-to"]')?.textContent).toContain('sara@example.com');
    expect((await reply()).to).toEqual(['sara@example.com']);
  });

  it('the sender when Reply-To names only this mailbox', async () => {
    openThread([mail({ replyToAddresses: [{ email: 'Team@Shop.example' }] })], []);
    expect((await reply()).to).toEqual(['customer@example.com']);
  });

  it('the sender when Reply-To holds no address a mail can be sent to', async () => {
    openThread([mail({ fromAddress: '"Ali \\"Shop\\" Rad" <ali@example.com>', replyToAddresses: [{ email: 'ali@gmail' }, { email: 'no address' }] })], []);
    expect((await reply()).to).toEqual(['ali@example.com']);
    expect(document.body.textContent).toContain('Ali "Shop" Rad');
  });

  it('a form that writes from this mailbox itself is answered at its Reply-To', async () => {
    openThread([mail({ fromAddress: 'team@shop.example', replyToAddresses: [{ email: 'sara@example.com' }] })], ['team@shop.example']);
    expect((await reply()).to).toEqual(['sara@example.com']);
  });

  it('with nothing received, whom our last mail was to, never this mailbox', async () => {
    openThread([ours(['first@example.com']), ours(['Ali <ali@example.com>', 'team@shop.example', 'ALI@example.com'])], ['Shop <team@shop.example>']);
    expect((await reply()).to).toEqual(['ali@example.com']);
  });

  it('no reply box when there is nobody but ourselves', () => {
    openThread([ours(['team@shop.example'])], ['team@shop.example']);
    expect(document.querySelector('[data-email="composer"]')).toBeNull();
  });
});

describe('Email Inbox: the text part of a reply', () => {
  it('has the words and lines of the mail, not its markup', async () => {
    openThread([mail({})], []);
    const sent = await reply('<p>Tom &amp; Jerry</p><p>second line</p>');
    expect(sent.textBody).toBe('Tom & Jerry\n\nsecond line');
    expect(sent.htmlBody).toBe('<div dir="auto"><p>Tom &amp; Jerry</p><p>second line</p></div>');
  });
});

describe('Email Inbox: a mail without a subject', () => {
  it('is answered without one', async () => {
    openThread([mail({})], [], null);
    expect(await reply()).toMatchObject({ threadId: 't1', subject: '' });
  });

  it('can be written: only a recipient and a text are asked for', async () => {
    openThread([ours(['team@shop.example'])], []);
    fireEvent.click(document.querySelector('[data-email="bar"] button')!);
    const dialog = await screen.findByRole('dialog');
    const send = () => Array.from(dialog.querySelectorAll('button')).find((b) => b.querySelector('.lucide-send'))!;
    fireEvent.change(dialog.querySelectorAll('input')[0], { target: { value: 'ali@example.com' } });
    expect(send().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('editor'), { target: { value: '<p>hi</p>' } });
    fireEvent.click(send());
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0]).toMatchObject({ to: ['ali@example.com'], subject: '', textBody: 'hi' });
  });
});

describe('Email Inbox: attaching to a reply', () => {
  /** An input as a browser keeps it: clearing the value empties the same list. */
  function pick(input: HTMLInputElement, file: File) {
    const files = Object.assign([file], { item: () => file });
    let value = `C:\\fakepath\\${file.name}`;
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => value,
      set: (next: string) => { value = next; files.length = 0; },
    });
    fireEvent.change(input);
  }

  it('leaves the input free, so the same file can be attached again', async () => {
    openThread([mail({})], ['customer@example.com']);
    const input = document.querySelector<HTMLInputElement>('[data-email="composer"] input[type="file"]')!;
    pick(input, new File(['x'], 'invoice.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText('invoice.pdf')).toBeTruthy();
    expect(input.value).toBe('');
  });
});

describe('Email Inbox: what is written while a mail is on its way', () => {
  const box = () => screen.getByLabelText('editor') as HTMLTextAreaElement;
  const write = (html: string) => fireEvent.change(box(), { target: { value: html } });
  function hold() {
    let done = () => {};
    state.send.mockImplementationOnce(() => new Promise((resolve) => { done = () => resolve({ messageId: 'sent-1' }); }));
    return () => act(async () => { done(); });
  }
  const attach = (name: string) => fireEvent.change(document.querySelector('[data-email="composer"] input[type="file"]')!, {
    target: { files: [new File(['x'], name)] },
  });

  it('stays in the reply, a file attached meanwhile with it; what went leaves', async () => {
    openThread([mail({})], ['customer@example.com']);
    attach('sent.pdf');
    await screen.findByText('sent.pdf');
    const arrive = hold();
    await reply('<p>ok</p>');
    write('<p>ok</p><p>and Friday?</p>');
    attach('next.pdf');
    await screen.findByText('next.pdf');
    await arrive();
    expect(box().value).toBe('<p>and Friday?</p>');
    expect(screen.queryByText('sent.pdf')).toBeNull();
    expect(screen.getByText('next.pdf')).toBeTruthy();
  });

  it('a reply nothing was added to leaves the box empty', async () => {
    openThread([mail({})], ['customer@example.com']);
    const arrive = hold();
    await reply('<p>ok</p>');
    await arrive();
    expect(box().value).toBe('');
  });

  it('keeps the new mail open with it, and with whom it is to', async () => {
    openThread([ours(['team@shop.example'])], []);
    fireEvent.click(document.querySelector('[data-email="bar"] button')!);
    const dialog = await screen.findByRole('dialog');
    const to = () => dialog.querySelectorAll('input')[0];
    fireEvent.change(to(), { target: { value: 'ali@example.com' } });
    write('<p>hi</p>');
    const arrive = hold();
    fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => b.querySelector('.lucide-send'))!);
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    write('<p>hi</p><p>one more thing</p>');
    await arrive();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect([to().value, box().value]).toEqual(['ali@example.com', '<p>one more thing</p>']);
  });
});
