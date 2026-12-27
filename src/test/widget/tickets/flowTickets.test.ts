/**
 * A guided flow that ends in a ticket (docs/visitor-widget/P5.md §7.3), with
 * the SHIPPED runtime.js, runtime-flow.js, runtime-ticket.js, runtime-form.js
 * and the real templates. The two servers are the lanes' own fakes over the
 * shared models; that a run ends with the ticket that names it is
 * widgetFlowsRoutes.pg.test.ts and visitorTicketRoutes.pg.test.ts.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatPackOf } from '../../../../shared/visitorLanguagePack';
import { visitorLanguage } from '../../../../shared/visitorLanguages';
import { FLOW_WORDS } from '../../../../shared/widgetFlowWords';
import type { FlowDocument } from '../../../../shared/widgetFlows';
import { TICKET_WORDS } from '../../../../shared/widgetTicketWords';
import { chatPackScript, readPack } from '../../../../scripts/build/widgetLocales.mjs';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';
import { boot, click, flush, resetWindow, typeInto, win, type BootOptions, type Dict, type Harness } from '../coreFeaturesHarness';
import { FLOW, FlowServer, RUN } from '../flows/flowServer';
import { TECH, TicketServer, ticketsConfig } from './ticketServer';

const pages: Harness[] = [];
beforeEach(() => { resetWindow(); sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { pages.splice(0).forEach((h) => h.runtime.close()); vi.restoreAllMocks(); });

const W = TICKET_WORDS.fa;
const F = FLOW_WORDS.fa;
const KEY = 'gs:flow:ws-test';
const AWAY = { state: 'offline', offline_mode: 'capture_message', labels: {}, next_open_at: null };
const goto = (step: string) => ({ type: 'goto' as const, step });
const DOCUMENT = {
  v: 1, start: 'topics',
  steps: [
    { id: 'topics', type: 'choices', style: 'quick', text: 'درباره‌ی چیست؟', choices: [
      { id: 'broken', label: 'خرابی', action: goto('teams') }, { id: 'other', label: 'چیز دیگر', action: goto('open') },
    ] },
    { id: 'teams', type: 'department', text: 'کدام بخش؟', next: 'open' },
    { id: 'open', type: 'ticket', text: 'برایتان تیکت ثبت می‌کنیم.', department_id: '' },
  ],
} as unknown as FlowDocument;

/** Both servers as one: a ticket that names the run ends it, with what was chosen in its thread. */
class Servers {
  flow = new FlowServer(DOCUMENT);
  tickets = new TicketServer({ department: 'optional' });
  constructor() { this.flow.world.tickets = true; }
  answer = (u: string, init?: RequestInit) => {
    const flow = this.flow.answer(u, init);
    if (flow) return flow;
    const before = this.tickets.threads.length;
    const out = this.tickets.answer(u, init);
    if (init?.method === 'POST' && u.endsWith('/api/widget/tickets') && this.tickets.threads.length > before) {
      const summary = this.flow.ticketed((JSON.parse(String(init.body)) as Dict).flow_run);
      const [thread] = this.tickets.threads.slice(-1);
      if (summary) thread.rows.unshift({ id: 'summary-1', body: summary, from: 'ai', at: thread.rows[0].at, metadata: { kind: 'flow_summary', v: 1 } });
    }
    return out;
  };
}
const settle = async (h: Harness, event = 'load') => {
  for (let i = 0; i < 2; i += 1) {
    await flush(12);
    h.shadow.querySelectorAll('link[data-gs-tickets], link[data-gs-forms], link[data-gs-flows]').forEach((l) => l.dispatchEvent(new Event(event)));
    await flush(12);
  }
};
async function started(servers: Servers, opts: BootOptions = {}) {
  const { api, ...more } = opts;
  const h = boot({
    chat: 'real',
    identity: { identity_state: 'anonymous', contact: null, prechat: { ask_name: false, ask_email: true, ask_phone: false, require_email: true, timing: 'never' } },
    ...more,
    config: { flows: { ids: [FLOW], words: F, styleUrl: 'https://cdn.test/widget/runtime-flow.abc.css' }, ...ticketsConfig(), ...opts.config },
    api: (u, init) => api?.(u, init) ?? servers.answer(u, init),
  });
  pages.push(h);
  await flush(30);
  h.runtime.__test.setConnectionState('online');
  (h.runtime as Harness['runtime'] & { startFlow(id: string): void }).startFlow(FLOW);
  await settle(h);
  return h;
}
const press = async (h: Harness, sel: string) => { click(h.q(sel)); await settle(h); };
const choose = async (h: Harness, ...ids: string[]) => { for (const id of ids) await press(h, `[data-flow-current] [data-flow-choice="${id}"]`); };
const page = (h: Harness) => h.q('[data-gs-ticket="page"] .gs-ticket');
const screen = (h: Harness) => page(h)?.getAttribute('data-ticket-screen') ?? null;
const field = (h: Harness, id: string) => h.q<HTMLInputElement>(`[data-gs-form="ticket"] [id$="-${id}"]`)!;
const fill = (h: Harness) => { typeInto(field(h, 'subject'), 'یخچال'); typeInto(field(h, 'description'), 'خنک نمی‌کند'); typeInto(field(h, 'contactemail'), 'sara@example.com'); };
const notice = (h: Harness) => h.q('.gs-flow [role="status"]')!.textContent;

/** `ctx`, as the chat menu's module gets it (this one draws nothing). */
let lent: { ctx: { menuNow(): Array<{ id: string; run(): void }> }; end(done: (what: string) => void): void; unsaved(): boolean } | null = null;
const withMenu = () => {
  lent = null;
  const mod = { v: 1, create(l: typeof lent) { lent = l; return { refresh() {}, close() {}, language() {}, note() {}, transcript() {} }; } };
  Object.defineProperty(win, '__gs_mod_menu', { configurable: true, get: () => mod, set: () => {} });
  return { controls: { menu: true, window: false, end: true, export: false, words: CONTROL_WORDS.fa, styleUrl: 'https://cdn.test/widget/runtime-menu.abc.css' } };
};

for (const renderer of ['default', 't1', 't2'] as const) {
  describe(`in ${renderer}`, () => {
    it('its last step opens the form with what was chosen; the ticket ends it, and its thread says the path', async () => {
      const servers = new Servers();
      const h = await started(servers, { renderer });
      await choose(h, 'broken', TECH);
      const step = h.q('[data-flow-current]')!;
      expect(step.textContent).toContain('برایتان تیکت ثبت می‌کنیم.');
      expect(h.q('[data-flow-ticket]')!.textContent).toBe(W.create);
      // The way in above the composer would be the same thing twice; the composer is there as in any step.
      expect(h.q('[data-gs-ticket="chat"]')).toBeNull();
      expect(h.q('[data-input-bar]')!.style.display).toBe('flex');
      expect(h.q('[data-flow-do="back"]')).not.toBeNull();
      expect(servers.tickets.reads).toBe(0);

      await press(h, '[data-flow-ticket]');
      expect(screen(h)).toBe('form');
      expect(h.shadow.activeElement).toBe(page(h));
      expect(h.q<HTMLSelectElement>('[data-gs-form="ticket"] select')!.value).toBe(TECH);
      fill(h);
      await press(h, '[data-ticket-do="send"]');
      expect(servers.tickets.posts).toEqual([expect.objectContaining({
        source: 'flow', flow_run: RUN, answers: { subject: 'یخچال', description: 'خنک نمی‌کند', contactemail: 'sara@example.com', department: TECH },
      })]);
      expect(screen(h)).toBe('done');
      expect(sessionStorage.getItem(KEY)).toBeNull();
      await press(h, '[data-ticket-do="open"]');
      const thread = h.q('.messages')!.textContent!;
      expect(thread).toContain('خنک نمی‌کند');
      expect(thread).toContain('فنی');
      expect(h.q('[data-flow-ticket], [data-flow-do]')).toBeNull();
      expect(h.q('[data-gs-ticket="bar"] [data-ticket-state]')!.getAttribute('data-ticket-state')).toBe('waiting_for_team');
    });

    it('from the chat\'s menu in the middle of it: the ticket has its department and its path, and ends it', async () => {
      const servers = new Servers();
      const h = await started(servers, { renderer, config: withMenu() });
      await choose(h, 'broken', TECH);
      h.shadow.querySelectorAll('link[data-gs-part]').forEach((l) => l.dispatchEvent(new Event('load')));
      await flush(12);
      lent!.ctx.menuNow().find((i) => i.id === 'ticket')!.run();
      await settle(h);
      expect(h.q<HTMLSelectElement>('[data-gs-form="ticket"] select')!.value).toBe(TECH);
      fill(h);
      await press(h, '[data-ticket-do="send"]');
      expect(servers.tickets.posts).toEqual([expect.objectContaining({ source: 'chat', flow_run: RUN, answers: expect.objectContaining({ department: TECH }) })]);
      expect(sessionStorage.getItem(KEY)).toBeNull();
    });

    it('back in the form is that step again, still going on, and what was written waits in the form', async () => {
      const servers = new Servers();
      const h = await started(servers, { renderer });
      await choose(h, 'other');
      await press(h, '[data-flow-ticket]');
      fill(h);
      await press(h, '[data-ticket-do="back"]');
      expect(page(h)).toBeNull();
      expect(h.panel.getAttribute('data-view')).toBe('chat');
      expect(JSON.parse(sessionStorage.getItem(KEY)!)).toEqual({ run: RUN, v: 1 });
      expect(servers.tickets.posts).toEqual([]);
      await press(h, '[data-flow-ticket]');
      expect(field(h, 'subject').value).toBe('یخچال');
      expect(field(h, 'contactemail').value).toBe('sara@example.com');
    });

    it('while nobody is there: a person asked for in it is the ticket form, where a ticket is preferred, under the path', async () => {
      const servers = new Servers();
      servers.flow.online = false;
      const h = await started(servers, { renderer, config: { ...ticketsConfig('prefer'), availability: AWAY } });
      await choose(h, 'broken', TECH);
      await press(h, '[data-flow-do="human"]');
      expect(screen(h)).toBe('form');
      expect(h.q('[data-fb-submit]')).toBeNull();
      const path = h.q('.gs-flow')!;
      expect(path.textContent).toContain('فنی');
      expect(!!(path.compareDocumentPosition(page(h)!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
      expect(h.q<HTMLSelectElement>('[data-gs-form="ticket"] select')!.value).toBe(TECH);
      fill(h);
      await press(h, '[data-ticket-do="send"]');
      expect(servers.tickets.posts).toEqual([expect.objectContaining({ source: 'flow', flow_run: RUN })]);
      expect(h.posts.filter((p) => p.url.endsWith('/offline-messages'))).toEqual([]);
      expect(screen(h)).toBe('done');
      expect(sessionStorage.getItem(KEY)).toBeNull();
    });

    it('back in the flow from there leaves the form', async () => {
      const servers = new Servers();
      servers.flow.online = false;
      const h = await started(servers, { renderer, config: { ...ticketsConfig('prefer'), availability: AWAY } });
      await choose(h, 'other');
      await press(h, '[data-flow-do="human"]');
      expect(screen(h)).toBe('form');
      await press(h, '[data-flow-do="back"]');
      expect(page(h)).toBeNull();
      expect(h.q('[data-flow-current]')).not.toBeNull();
    });

    it('its module does not come: said at the step, whose other ways stay', async () => {
      const servers = new Servers();
      const h = await started(servers, { renderer, ticket: 'fail' });
      await choose(h, 'other');
      await press(h, '[data-flow-ticket]');
      expect(h.panel.getAttribute('data-view')).toBe('chat');
      expect(notice(h)).toBe(F.failed);
      expect(h.q('[data-flow-do="human"]')).not.toBeNull();
      expect(h.q('[data-input-bar]')!.style.display).toBe('flex');
    });
  });
}

it('a page that has no tickets draws the step without its button, and asks for no module', async () => {
  const servers = new Servers();
  const h = await started(servers, { config: { tickets: undefined } });
  await choose(h, 'other');
  expect(h.q('[data-flow-current]')!.textContent).toContain('برایتان تیکت ثبت می‌کنیم.');
  expect(h.q('[data-flow-ticket]')).toBeNull();
  expect(h.q('[data-flow-do="human"]')).not.toBeNull();
  expect(h.scripts.join(' ')).not.toContain('runtime-ticket');
});

it('while a ticket cannot be opened, the server leads the step to the team instead', async () => {
  const servers = new Servers();
  servers.flow.world.tickets = false;
  const h = await started(servers);
  await choose(h, 'other');
  expect(h.q('[data-flow-ticket]')).toBeNull();
  expect(servers.flow.run).toMatchObject({ status: 'ended', outcome: 'human' });
  expect(notice(h)).toBe(F.handed);
});

it('a ticket opened in another tab meanwhile: theirs is shown, and the flow is still where it was', async () => {
  const servers = new Servers();
  const h = await started(servers);
  await choose(h, 'other');
  await press(h, '[data-flow-ticket]');
  fill(h);
  servers.tickets.seed('t9', [['visitor', 'از زبانه‌ی دیگر']], { subject: 'همان' });
  await press(h, '[data-ticket-do="send"]');
  expect(screen(h)).toBe('list');
  expect(page(h)!.textContent).toContain(W.busy);
  expect(JSON.parse(sessionStorage.getItem(KEY)!)).toEqual({ run: RUN, v: 1 });
});

it('another language: the button speaks it with the step', async () => {
  const pack = readPack('de') as Parameters<typeof chatPackOf>[0] & Record<string, Record<string, string>>;
  const flows = { ids: [FLOW], styleUrl: 'https://cdn.test/widget/runtime-flow.abc.css' };
  const { tickets } = ticketsConfig();
  const inLanguage = (id: string): Dict => {
    const { dir, intl } = visitorLanguage(id)!;
    return {
      enabled: true, locale: id, availability: { state: 'online', labels: {} },
      language: {
        id, dir, intl, options: ['fa', 'de'].map((o) => { const l = visitorLanguage(o)!; return { id: l.id, name: l.name, dir: l.dir }; }),
        packUrl: `https://cdn.test/widget/runtime-i18n-${id}.12345678.js`, styleUrl: 'https://cdn.test/widget/runtime-lang.css',
      },
      flows: { ...flows, words: id === 'fa' ? F : pack.flow },
      tickets: { ...tickets, words: id === 'fa' ? W : pack.ticket, formWords: id === 'fa' ? tickets.formWords : pack.form },
    };
  };
  const servers = new Servers();
  const h = await started(servers, {
    pack: () => chatPackScript('de', chatPackOf(pack, visitorLanguage('de')!)),
    config: { ...inLanguage('fa'), modules: { lang: 'https://cdn.test/widget/runtime-lang.12345678.js' } },
    api: (u) => (u.includes('/api/widget/config?') ? { body: inLanguage(new URL(u).searchParams.get('ui_language')!) } : undefined),
  });
  await choose(h, 'other');
  expect(h.q('[data-flow-ticket]')!.textContent).toBe(W.create);
  h.runtime.__test.language!.pick('de');
  await flush(40);
  await new Promise((r) => setTimeout(r, 80));
  await settle(h);
  expect(h.q('[data-flow-ticket]')!.textContent).toBe(pack.ticket.create);
  await press(h, '[data-flow-ticket]');
  expect(page(h)!.getAttribute('aria-label')).toBe(pack.ticket.create);
});
