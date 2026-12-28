/**
 * Tickets in the widget page's live preview: the frame as a browser runs it,
 * with the SHIPPED runtime.js, templates, runtime-ticket.js and
 * runtime-form.js, held against the shipped Core where it draws the same way
 * in; and what the page hands it from the settings, the plan and the chat.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { WidgetLivePreview, type WidgetLivePreviewProps } from '@/components/app/widget/WidgetLivePreview';
import { NOBODY, usePreviewTickets, type PreviewTickets } from '@/features/widgetTickets/usePreviewTickets';
import { I18nProvider } from '@/i18n';
import type { WidgetSettings } from '@/types/models';
import { FORM_WORDS } from '../../../shared/widgetFormWords';
import { TICKET_WORDS } from '../../../shared/widgetTicketWords';
import { readTicketForm, ticketForm } from '../../../shared/visitorTickets';
import { boot, flush, resetWindow, type BootOptions } from '../widget/coreFeaturesHarness';
import { asked, fakeServer, runFrame, server, WS } from './harness';

fakeServer();
vi.mock('@/hooks/useEdition', () => ({
  useEdition: () => ({ edition: 'iran', isInternational: false, ready: true }),
  useKnownEdition: () => 'iran',
}));
beforeEach(() => { resetWindow(); });

const W = TICKET_WORDS.fa;
const DONE = 'تا فردا جواب می‌دهیم.';
const tickets = (mode: PreviewTickets['mode'], fields: Record<string, string> = {}): PreviewTickets => ({
  mode, words: W, formWords: FORM_WORDS.fa, done: DONE,
  form: ticketForm(readTicketForm({ fields }), { words: W, attachments: true, departments: [{ id: 'd1', label: 'فروش' }, { id: 'd2', label: 'فنی' }], known: NOBODY }),
});
type Template = 'default' | 't1' | 't2';
const NOTHING_ASKED = { ask_name: false, ask_email: false, ask_phone: false } as WidgetLivePreviewProps['prechat'];

/** The live preview's frame, painted; `nav`: where it asked the page to go. */
async function paint(templateId: Template, view: WidgetLivePreviewProps['view'], props: Partial<WidgetLivePreviewProps> = {}) {
  const { container } = render(
    <WidgetLivePreview brandName="نیلوفر" view={view} templateId={templateId} templateOptions={{}} tickets={tickets('both')} {...props}
      settings={{ widget_language: 'fa', attachments_enabled: true, ...props.settings }} />,
  );
  const html = container.querySelector('iframe')!.getAttribute('srcdoc')!;
  cleanup();
  const nav: unknown[] = [];
  const { document: doc } = runFrame(html, (data) => { if (data.nav) nav.push(data.nav); }).window;
  // (Painted at once: with its body, the view is in it.)
  const body = await vi.waitFor(() => {
    const el = doc.querySelector<HTMLElement>('.panel [data-body]');
    expect(el).not.toBeNull();
    return el!;
  }, 8000);
  const q = <E extends HTMLElement = HTMLElement>(sel: string) => body.querySelector<E>(sel);
  return {
    doc, body, nav, q, view: () => doc.querySelector('.panel')!.getAttribute('data-view'),
    press: (sel: string) => q(sel)!.click(),
    screen: () => q('[data-gs-ticket="page"] .gs-ticket')?.getAttribute('data-ticket-screen') ?? null,
    asks: () => [...body.querySelectorAll<HTMLElement>('[data-gs-form="ticket"] [id]')].map((el) => el.id.split('-').pop()),
    fill: (said: Record<string, string>) => Object.entries(said).forEach(([id, value]) => {
      const el = q<HTMLInputElement>(`[data-gs-form="ticket"] [id$="-${id}"]`)!;
      el.value = value;
      el.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
    }),
  };
}
const way = (place: string) => `[data-gs-ticket="${place}"] button`;

/** The same way in, as Core draws it: its markup and what it stands in. */
async function inCore(renderer: Template, place: 'home' | 'chat' | 'offline', opts: BootOptions = {}) {
  const h = boot({
    renderer, ...opts, api: (u) => (new URL(u).pathname === '/api/widget/tickets' ? { body: { tickets: [], form: null, closed: null } } : undefined),
    config: { tickets: { mode: 'both', words: W, formWords: FORM_WORDS.fa }, ...opts.config },
  });
  await flush(30);
  if (place !== 'home') { h.runtime.setTab('chat'); await flush(30); }
  return where(h.q(`[data-gs-ticket="${place}"]`)!);
}
const where = (el: Element) => ({
  html: el.outerHTML, in: el.parentElement!.className, first: el === el.parentElement!.firstElementChild, last: el === el.parentElement!.lastElementChild,
});

/** What a panel shows while the team is away: which form or thread, the way in beside it, and what the ticket form leads to. */
const standing = (panel: Element) => ({
  view: panel.getAttribute('data-view'),
  screen: panel.querySelector('[data-gs-ticket="page"] .gs-ticket')?.getAttribute('data-ticket-screen') ?? null,
  does: [...panel.querySelectorAll('[data-ticket-do]')].map((el) => el.getAttribute('data-ticket-do')),
  way: [...panel.querySelectorAll('[data-ticket-way]')].map((el) => el.parentElement!.getAttribute('data-gs-ticket')),
  messageForm: !!panel.querySelector('[data-fb="message"]'),
  composer: panel.querySelector<HTMLElement>('[data-input-bar]')?.style.display === 'none' ? false : !!panel.querySelector('[data-input-bar]'),
});
/** At first, then (where the ticket form offers it) after "a message instead", then after the way in there. */
async function walk(panel: Element, press: (el: HTMLElement) => Promise<void>) {
  const seen = [standing(panel)];
  for (const sel of ['[data-ticket-do="message"]', '[data-ticket-way]']) {
    const el = panel.querySelector<HTMLElement>(sel);
    if (!el) break;
    await press(el);
    seen.push(standing(panel));
  }
  return seen;
}
/** The shipped Core's walk: the chat of a new visitor while nobody is there. */
async function awayInCore(renderer: Template, mode: PreviewTickets['mode'], asks: boolean) {
  resetWindow();
  const h = boot({
    renderer,
    identity: { identity_state: 'anonymous', contact: null, prechat: { ask_name: asks, ask_email: asks, ask_phone: false, require_name: asks, require_email: asks, require_phone: false, timing: asks ? 'always' : 'never' } },
    api: (u) => (new URL(u).pathname === '/api/widget/tickets' ? { body: { tickets: [], form: tickets(mode).form, closed: null } } : undefined),
    config: { tickets: { mode, words: W, formWords: FORM_WORDS.fa }, availability: { state: 'offline', offline_mode: 'capture_message', labels: {}, next_open_at: null } },
  });
  // (jsdom loads no stylesheet; the lazy modules come with the first visit to the chat.)
  const settle = async () => {
    await flush(20);
    h.shadow.querySelectorAll('link').forEach((l) => l.dispatchEvent(new Event('load')));
    await flush(20);
  };
  for (const tab of ['chat', 'home', 'chat']) { h.runtime.setTab(tab); await settle(); }
  const seen = await walk(h.panel, async (el) => { el.click(); await settle(); });
  h.runtime.close();
  return seen;
}

describe.each(['default', 't1', 't2'] as const)('in %s', (template) => {
  it('the way in stands on home and over the composer as Core draws it, in the visitor’s language', async () => {
    const home = await paint(template, 'home');
    expect(where(home.q('[data-gs-ticket="home"]')!)).toEqual(await inCore(template, 'home'));
    expect(home.q(way('home'))!.textContent).toBe(W.create);
    resetWindow();
    const chat = await paint(template, 'chat');
    expect(where(chat.q('[data-gs-ticket="chat"]')!)).toEqual(await inCore(template, 'chat'));
    expect(chat.body.querySelectorAll('[data-gs-ticket]')).toHaveLength(1);
  });

  it('a press on it opens the form over home; sent it says so in the workspace’s words, and back is home as it was', async () => {
    const p = await paint(template, 'home');
    const before = p.body.innerHTML;
    p.press(way('home'));
    expect([p.screen(), p.view()]).toEqual(['form', 'tickets']);
    expect(p.asks()).toEqual(expect.arrayContaining(['subject', 'department', 'description', 'contactname', 'contactemail', 'attachment']));
    // Not complete: the visitor is told, and nothing is said to be sent.
    p.press('[data-ticket-do="send"]');
    expect(p.screen()).toBe('form');
    expect(p.q('[data-gs-form="ticket"] [aria-invalid="true"]')).not.toBeNull();
    p.fill({ subject: 'سفارش ۴۲ نرسید', description: 'سه هفته است.', contactemail: 'sara@example.com' });
    p.press('[data-ticket-do="send"]');
    expect(p.screen()).toBe('done');
    expect(p.q('[data-gs-ticket="page"]')!.textContent).toContain(DONE);
    expect(p.q('[data-gs-ticket="page"]')!.textContent).toContain('سفارش ۴۲ نرسید');
    expect(p.nav).toEqual([]);
    p.press('[data-view-back]');
    expect(p.body.innerHTML).toBe(before);
    expect(p.view()).toBe('home');
    expect(p.doc.activeElement).toBe(p.q(way('home')));
    // Its own way back leads there too.
    p.press(way('home'));
    p.press('[data-ticket-do="back"]');
    expect(p.body.innerHTML).toBe(before);
    expect(p.nav).toEqual([]);
  });

  it('while the team is away it is what Core has there, in both modes, whether details are asked or not', async () => {
    for (const mode of ['both', 'prefer'] as const) for (const asks of [true, false]) {
      const core = await awayInCore(template, mode, asks);
      const p = await paint(template, 'offline', { tickets: tickets(mode), ...(asks ? {} : { prechat: NOTHING_ASKED }) });
      const seen = await walk(p.doc.querySelector('.panel')!, async (el) => { el.click(); });
      expect(seen, `${mode}, ${asks ? 'details asked' : 'nothing asked'}`).toEqual(core);
      expect(seen.map((s) => s.screen)).toEqual(mode === 'both' ? [null] : ['form', null, 'form']);
    }
  });

  it('where tickets are preferred their form begins with the offline message, and the message instead has the focus', async () => {
    for (const prechat of [undefined, NOTHING_ASKED]) {
      const p = await paint(template, 'offline', { tickets: tickets('prefer'), prechat, settings: { offline_message: 'فردا هستیم.' } });
      expect(p.q('.gk-lead')!.textContent).toBe('فردا هستیم.');
      expect(p.body.contains(p.doc.activeElement)).toBe(false);
      p.press('[data-ticket-do="message"]');
      expect(p.doc.activeElement).toBe(p.q('[data-fb="message"]') ?? p.q('[data-msg-input]'));
    }
  });

  it('with only the offline message shown, the way in stands alone where the composer would be', async () => {
    const settings = { offline_mode: 'show_offline_message', offline_message: 'فردا هستیم.' };
    const p = await paint(template, 'offline', { settings });
    const core = await inCore(template, 'chat', { config: { availability: { state: 'offline', offline_mode: 'show_offline_message', offline_message: 'فردا هستیم.' } } });
    expect(where(p.q('[data-gs-ticket="chat"]')!)).toEqual(core);
    expect(p.q('[data-input-bar]')!.style.display).toBe('none');
    p.press(way('chat'));
    expect(p.screen()).toBe('form');
    p.press('[data-ticket-do="back"]');
    expect(p.q(way('chat'))).not.toBeNull();
  });

  it('nothing of it without tickets or with the chat off: no way in, no module asked for; and none in a widget that is hidden while away', async () => {
    for (const [view, props] of [
      ['home', { tickets: null }], ['chat', { tickets: undefined }], ['home', { settings: { chat_enabled: false } }],
    ] as const) {
      const p = await paint(template, view, props);
      expect(p.body.querySelector('[data-gs-ticket]')).toBeNull();
      expect(asked.filter((file) => /runtime-(ticket|form)/.test(file))).toEqual([]);
      expect(asked.length).toBeGreaterThan(0);
    }
    const hidden = await paint(template, 'offline', { settings: { offline_mode: 'hide_widget' } });
    expect(hidden.body.childElementCount).toBe(0);
  });
});

describe('beside the leave-a-message form', () => {
  it('the way in stands under it as Core has it; what was typed there is still there on the way back', async () => {
    const p = await paint('default', 'offline');
    const core = await inCore('default', 'offline', { config: { availability: { state: 'offline', offline_mode: 'capture_message', labels: {}, next_open_at: null } } });
    expect(where(p.q('[data-gs-ticket="offline"]')!)).toEqual(core);
    p.q<HTMLTextAreaElement>('[data-fb="message"]')!.value = 'کسی هست؟';
    p.press(way('offline'));
    expect([p.screen(), p.view()]).toEqual(['form', 'tickets']);
    p.press('[data-ticket-do="back"]');
    expect(p.q<HTMLTextAreaElement>('[data-fb="message"]')!.value).toBe('کسی هست؟');
  });

  it('without tickets the away view of each template is the one it always had', async () => {
    for (const [template, form] of [['default', true], ['t1', false], ['t2', false]] as const) {
      const p = await paint(template, 'offline', { tickets: null });
      expect(standing(p.doc.querySelector('.panel')!)).toEqual({ view: 'chat', screen: null, does: [], way: [], messageForm: form, composer: !form });
    }
  });

  it('a module that does not come leaves the message where the template takes it', async () => {
    for (const [template, prechat, takes] of [['default', NOTHING_ASKED, '[data-fb="message"]'], ['t1', undefined, '[data-fb="message"]'], ['t1', NOTHING_ASKED, '[data-composer-zone] [data-msg-input]']] as const) {
      const { container } = render(<WidgetLivePreview brandName="نیلوفر" view="offline" templateId={template} templateOptions={{}} tickets={tickets('prefer')} prechat={prechat} settings={{ widget_language: 'fa' }} />);
      const html = container.querySelector('iframe')!.getAttribute('srcdoc')!;
      cleanup();
      const { document: doc } = runFrame(html.replaceAll("'runtime-ticket'", "'runtime-ticket-gone'")).window;
      await vi.waitFor(() => expect(doc.querySelector(takes)).not.toBeNull(), 8000);
      expect(doc.querySelector('.gs-ticket')).toBeNull();
    }
  });
});

describe('what the page hands the preview', () => {
  const read = (settings: Partial<WidgetSettings>, plan: { tickets?: boolean; attachments?: boolean } = {}, language = 'fa') => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}><I18nProvider initialLocale="en">{children}</I18nProvider></QueryClientProvider>;
    return renderHook(() => usePreviewTickets(WS, settings, { tickets: true, attachments: true, ...plan }, language), { wrapper }).result;
  };
  const on: Partial<WidgetSettings> = { chat_enabled: true, attachments_enabled: true, ticket_mode: 'both', ticket_form: { done: DONE, fields: { phone: 'required', name: 'hidden' } } };

  it('is the form of a visitor nobody knows, as it is being edited, in the widget’s language', async () => {
    const got = read(on);
    await waitFor(() => expect(got.current?.form.fields.map((f) => f.id)).toEqual(['subject', 'department', 'description', 'contactemail', 'contactphone', 'attachment']));
    expect(got.current).toMatchObject({ mode: 'both', words: { create: W.create }, formWords: { send: FORM_WORDS.fa.send }, done: DONE });
    expect(read({ ...on, ticket_mode: 'prefer' }, {}, 'tr').current).toMatchObject({ mode: 'prefer', words: { create: TICKET_WORDS.tr.create } });
    for (const none of [read(on, { attachments: false }), read({ ...on, attachments_enabled: false })]) expect(none.current?.form.fields.map((f) => f.id)).not.toContain('attachment');
  });

  it('is nothing without the plan, with tickets or the chat off, or before the migration; and then nothing is read for it', () => {
    expect([read(on, { tickets: false }), read({ ...on, ticket_mode: 'off' }), read({ ...on, chat_enabled: false }), read({ chat_enabled: true }), read({})].map((r) => r.current)).toEqual([null, null, null, null, null]);
    expect(server.requests.filter((r) => /departments|directory/.test(r.url))).toEqual([]);
  });
});
