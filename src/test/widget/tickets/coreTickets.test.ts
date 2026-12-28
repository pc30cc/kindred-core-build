/**
 * A visitor's tickets in the widget (docs/visitor-widget/P5.md §7), with the
 * SHIPPED runtime.js, runtime-chat.js, runtime-ticket.js, runtime-form.js and
 * the real templates (`intl`, `t1-intl` and `t2-intl` are the same renderers
 * over another skin). The server is ticketServer.ts: the contract's answers,
 * over the shared model.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatPackOf } from '../../../../shared/visitorLanguagePack';
import { visitorLanguage } from '../../../../shared/visitorLanguages';
import { FORM_WORDS } from '../../../../shared/widgetFormWords';
import { TICKET_WORDS } from '../../../../shared/widgetTicketWords';
import { chatPackScript, readPack } from '../../../../scripts/build/widgetLocales.mjs';
import { boot, click, flush, key, resetWindow, typeInto, type ApiAnswer, type BootOptions, type Dict, type Harness } from '../coreFeaturesHarness';
import { controls, fresh, part, styled } from '../controls/chatControls';
import { SALES, TECH, TicketServer, ticketsConfig } from './ticketServer';

/** The pages of a test: closed after it, so that none of them reads a thread of the next one's. */
const pages: Harness[] = [];
beforeEach(() => { resetWindow(); sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { pages.splice(0).forEach((h) => h.runtime.close()); vi.restoreAllMocks(); });

const W = TICKET_WORDS.fa;
const pack = readPack('de') as Parameters<typeof chatPackOf>[0] & Record<string, Record<string, string>>;
const TEMPLATES = ['default', 't1', 't2'] as const;
const HAS = 'gs:tickets:ws-test';
const DRAFT = 'gs:form:ws-test:ticket';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AWAY = { state: 'offline', offline_mode: 'capture_message', labels: {}, next_open_at: null };
const SAID = { subject: 'سفارش ۴۲ نرسید', description: 'سه هفته است که منتظرم.', contactemail: 'sara@example.com' };
const identity = (over: Dict = {}, timing = 'never') => ({
  identity_state: 'anonymous', contact: null,
  prechat: { ask_name: false, ask_email: true, ask_phone: false, require_name: false, require_email: true, require_phone: false, timing, ...over },
});

/** Lets the requests, the modules and the stylesheets (jsdom loads none) in. */
const settle = async (h: Harness, event = 'load') => {
  for (let i = 0; i < 2; i += 1) {
    await flush(12);
    h.shadow.querySelectorAll('link[data-gs-tickets], link[data-gs-forms], link[data-gs-flows]').forEach((l) => l.dispatchEvent(new Event(event)));
    await flush(12);
  }
};
async function up(server: TicketServer, opts: BootOptions = {}) {
  const h = boot({
    chat: 'real', identity: identity(), ...opts, config: { ...ticketsConfig(), ...opts.config },
    api: (u, init) => opts.api?.(u, init) ?? server.answer(u, init),
  });
  pages.push(h);
  await flush(30);
  h.runtime.__test.setConnectionState('online');
  await flush(10);
  return h;
}
const press = async (h: Harness, sel: string) => { click(h.q(sel)); await settle(h); };
const way = (place: string) => `[data-gs-ticket="${place}"] button`;
const page = (h: Harness) => h.q('[data-body] [data-gs-ticket="page"] .gs-ticket');
const screen = (h: Harness) => page(h)?.getAttribute('data-ticket-screen') ?? null;
const bar = (h: Harness) => h.q('[data-gs-ticket="bar"] .gs-ticket');
const stateIn = (el: Element | null) => el?.querySelector('[data-ticket-state]')?.getAttribute('data-ticket-state') ?? null;
const field = (h: Harness, id: string) => h.q<HTMLInputElement>(`[data-gs-form="ticket"] [id$="-${id}"]`)!;
const fill = (h: Harness, said: Partial<typeof SAID> & Dict = SAID) => Object.entries(said).forEach(([id, value]) => typeInto(field(h, id), String(value)));
const send = (h: Harness) => press(h, '[data-ticket-do="send"]');
const composer = (h: Harness) => h.q<HTMLTextAreaElement>('[data-msg-input]')!;
const canWrite = (h: Harness) => { const row = h.q<HTMLElement>('[data-input-bar]')!; return row.style.display !== 'none' && !h.q('[data-past-bar]') && !!composer(h).closest('[data-composer-zone]'); };
const chat = async (h: Harness) => { h.runtime.setTab('chat'); await settle(h); };
const home = async (h: Harness) => { h.runtime.setTab('home'); await settle(h); };
/** The tickets' page as a visitor opens it who has some. */
const list = async (h: Harness) => {
  await home(h);
  await press(h, way('home'));
  if (screen(h) === 'form') await press(h, '[data-ticket-do="back"]');
  expect(screen(h)).toBe('list');
};
const posts = (h: Harness, end: string) => h.posts.filter((p) => p.url.endsWith(end)).map((p) => p.body);
const poll = async (h: Harness) => { document.dispatchEvent(new Event('visibilitychange')); await settle(h); };
/** Everything the browser keeps of a visit. */
const stored = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
/** A new page of the same tab. */
const reload = () => {
  pages.splice(0);
  vi.restoreAllMocks();
  const kept = { ...sessionStorage };
  resetWindow();
  Object.entries(kept).forEach(([k, v]) => sessionStorage.setItem(k, String(v)));
};

for (const renderer of TEMPLATES) {
  describe(`in ${renderer}`, () => {
    it('without tickets it is what it was: no way in, no file, no request, nothing asked of a thread', async () => {
      const server = new TicketServer();
      server.seed('c1', [['visitor', 'سلام'], ['team', 'سلام']], { subject: 'یک تیکت' });
      const h = await up(server, { renderer, config: { tickets: undefined } });
      await chat(h);
      h.runtime.__test.openConversation('c1');
      await settle(h);
      expect(h.fetches.filter((u) => /\/history\?/.test(u)).length).toBeGreaterThan(0);
      expect(h.fetches.filter((u) => /tickets|ticket=/.test(u))).toEqual([]);
      expect(h.scripts.join(' ')).not.toMatch(/runtime-(ticket|form)/);
      expect(h.shadow.querySelector('[data-gs-ticket], link[data-gs-tickets]')).toBeNull();
      expect(canWrite(h)).toBe(true);
      expect(stored()).not.toContain('gs:tickets');
    });

    it('with them, nothing is fetched before the visitor wants one: only the words of the ways in are there', async () => {
      const server = new TicketServer();
      const h = await up(server, { renderer });
      expect(h.q(way('home'))!.textContent).toBe(W.create);
      await chat(h);
      expect(h.q(way('chat'))!.textContent).toBe(W.create);
      expect(server.reads).toBe(0);
      expect(h.scripts.join(' ')).not.toMatch(/runtime-(ticket|form)/);
      expect(h.shadow.querySelector('link[data-gs-tickets], link[data-gs-forms]')).toBeNull();
    });

    it('home → form → received → the thread, its line, the team\'s answer, the list', async () => {
      const server = new TicketServer();
      const h = await up(server, { renderer });
      click(h.q(way('home')));
      // Its module on its way, the page is a skeleton: no words of a page that may never come.
      expect(page(h)).toBeNull();
      expect(h.q('.wy-skeleton')).not.toBeNull();
      await settle(h);
      expect(screen(h)).toBe('form');
      expect(h.shadow.activeElement).toBe(page(h));
      expect(page(h)!.getAttribute('aria-label')).toBe(W.create);
      await send(h);
      expect(server.posts).toEqual([]);
      expect(h.shadow.activeElement).toBe(field(h, 'subject'));
      expect(page(h)!.textContent).toContain(FORM_WORDS.fa.field_required);

      fill(h);
      const { revision } = server.form();
      await send(h);
      expect(server.posts).toEqual([{
        workspace_id: 'ws-test', locale: 'fa', client_ticket_id: expect.stringMatching(UUID), revision, answers: SAID, source: 'home',
      }]);
      expect(screen(h)).toBe('done');
      const [ticket] = server.list().tickets;
      expect(page(h)!.textContent).toContain(W.done);
      expect(page(h)!.textContent).toContain(SAID.subject);
      expect(h.q('[data-ticket-ref]')!.textContent).toBe(ticket.reference);
      expect(h.shadow.activeElement).toBe(page(h));
      expect(sessionStorage.getItem(DRAFT)).toBeNull();
      expect(localStorage.getItem(HAS)).toBe('1');

      await press(h, '[data-ticket-do="open"]');
      expect(page(h)).toBeNull();
      expect(h.q('.messages')!.textContent).toContain(SAID.description);
      expect(bar(h)!.textContent).toContain(SAID.subject);
      expect(bar(h)!.textContent).toContain(ticket.reference);
      expect(stateIn(bar(h))).toBe('waiting_for_team');
      expect(h.q(way('chat'))).toBeNull();
      expect(canWrite(h)).toBe(true);

      server.write(ticket.conversation_id, 'team', 'همین امروز می‌فرستیم.');
      await poll(h);
      expect(h.q('.messages')!.textContent).toContain('همین امروز می‌فرستیم.');
      expect(stateIn(bar(h))).toBe('waiting_for_you');

      // The words of the way in, and "back" of a thread that was opened from chat's own place.
      await home(h);
      expect(h.q(way('home'))!.textContent).toBe(W.mine);
      await press(h, way('home'));
      expect(screen(h)).toBe('list');
      expect([...page(h)!.querySelectorAll('[data-ticket-row]')].map((r) => r.textContent)).toEqual([expect.stringContaining(SAID.subject)]);
      expect(page(h)!.textContent).toContain(W.busy);
      expect(h.q('[data-ticket-do="create"]')).toBeNull();
    });

    it('stands in the chat’s menu: a new one, theirs once there is one, and no new one in a ticket’s own thread', async () => {
      fresh();
      const server = new TicketServer();
      const h = await up(server, { renderer, config: controls('fa') });
      await chat(h);
      await styled(h);
      const { ctx } = part().lent;
      const offered = () => ctx.menuNow().filter((one) => /^tickets?$/.test(one.id)).map((one) => [one.id, one.order, one.label]);
      expect(offered()).toEqual([['ticket', 50, W.create]]);
      ctx.menuNow().find((one) => one.id === 'ticket')!.run();
      await settle(h);
      expect(screen(h)).toBe('form');
      fill(h);
      await send(h);
      await chat(h);
      expect(offered()).toEqual([['tickets', 55, W.mine]]);
      ctx.menuNow().find((one) => one.id === 'tickets')!.run();
      await settle(h);
      expect(screen(h)).toBe('list');
    });

    it('a thread opened from the list goes back to it, to the row it was opened from', async () => {
      const server = new TicketServer();
      server.seed('t1', [['visitor', 'الف'], ['team', 'ب']], { subject: 'قدیمی', status: 'resolved' });
      server.seed('t2', [['visitor', 'ج']], { subject: 'تازه', status: 'closed' });
      const h = await up(server, { renderer });
      await list(h);
      await press(h, '[data-ticket-row="t2"]');
      expect(h.q('.messages')!.textContent).toContain('ج');
      // The row that had the focus is gone: the line above the thread has it, and says which ticket and how it stands.
      expect(h.shadow.activeElement).toBe(bar(h));
      expect(bar(h)!.getAttribute('aria-label')).toBe(`تازه. ${W.stateClosed}`);
      const back = h.q('[data-view-back]')!;
      await press(h, '[data-view-back]');
      expect(back).not.toBeNull();
      expect(screen(h)).toBe('list');
      expect(h.shadow.activeElement?.getAttribute('data-ticket-row')).toBe('t2');
      // And from there to where the visitor came from.
      await press(h, '[data-view-back]');
      expect(h.panel.getAttribute('data-view')).toBe('home');
    });

    it('from a chat under way: that conversation becomes the ticket, and what was typed for it is in the form', async () => {
      const server = new TicketServer();
      server.seed('c1', [['visitor', 'سلام'], ['team', 'بفرمایید']]);
      const h = await up(server, { renderer });
      await chat(h);
      expect(h.q('.messages')!.textContent).toContain('بفرمایید');
      expect(bar(h)).toBeNull();
      typeInto(composer(h), 'سفارشم نرسیده');
      await press(h, way('chat'));
      expect(screen(h)).toBe('form');
      expect(field(h, 'description').value).toBe('سفارشم نرسیده');
      // Not sent, it is still there too.
      await press(h, '[data-ticket-do="back"]');
      expect(composer(h).value).toBe('سفارشم نرسیده');
      await press(h, way('chat'));
      fill(h);
      await send(h);
      expect(server.posts[0]).toMatchObject({ source: 'chat', answers: { description: SAID.description } });
      expect(server.threads).toHaveLength(1);
      await press(h, '[data-ticket-do="open"]');
      expect(h.shadow.activeElement).toBe(bar(h));
      // It went with the ticket: nothing waits to be sent twice.
      expect(composer(h).value).toBe('');
      expect(h.q('.messages')!.textContent).toContain('بفرمایید');
      expect(h.q('.messages')!.textContent).toContain(SAID.description);
      expect(stateIn(bar(h))).toBe('waiting_for_team');
      expect(h.q(way('chat'))).toBeNull();
    });

    it('a closed ticket is read, not written in, and goes on in a follow-up that names it', async () => {
      const server = new TicketServer();
      server.seed('t1', [['visitor', 'خراب است'], ['team', 'درست شد']], { subject: 'دستگاه', reference: 'AAAA-BBBB-CCCC' });
      server.close('t1');
      const h = await up(server, { renderer });
      await list(h);
      await press(h, '[data-ticket-row="t1"]');
      expect(stateIn(bar(h))).toBe('closed');
      expect(canWrite(h)).toBe(false);
      expect(bar(h)!.textContent).toContain(W.closedHint);
      await press(h, '[data-ticket-do="follow"]');
      expect(screen(h)).toBe('form');
      expect(page(h)!.textContent).toContain('AAAA-BBBB-CCCC');
      fill(h);
      await send(h);
      expect(server.posts[0]).toMatchObject({ source: 'chat', follow_up_of: 't1' });
      expect(screen(h)).toBe('done');
      expect(server.threads).toHaveLength(2);
      // The closed one is as it was.
      expect(server.thread('t1').rows).toHaveLength(3);
      await press(h, '[data-ticket-do="open"]');
      expect(stateIn(bar(h))).toBe('waiting_for_team');
      expect(canWrite(h)).toBe(true);
    });

    it('back in a follow-up shows the closed ticket again', async () => {
      const server = new TicketServer();
      server.seed('t1', [['visitor', 'خراب است']], { subject: 'دستگاه' });
      server.close('t1');
      const h = await up(server, { renderer });
      await list(h);
      await press(h, '[data-ticket-row="t1"]');
      await press(h, '[data-ticket-do="follow"]');
      await press(h, '[data-ticket-do="back"]');
      expect(screen(h)).toBe('list');
      await press(h, '[data-view-back]');
      expect(stateIn(bar(h))).toBe('closed');
      expect(canWrite(h)).toBe(false);
    });

    it('closed while it is read: the composer goes at once, what was typed waits, and a reply of the team opens it again', async () => {
      const server = new TicketServer();
      server.seed('t1', [['visitor', 'خراب است']], { subject: 'دستگاه' });
      const h = await up(server, { renderer });
      await chat(h);
      expect(stateIn(bar(h))).toBe('waiting_for_team');
      typeInto(composer(h), 'هنوز خراب است');
      server.close('t1');
      await poll(h);
      expect(stateIn(bar(h))).toBe('closed');
      expect(canWrite(h)).toBe(false);
      expect(posts(h, '/message')).toEqual([]);
      server.write('t1', 'team', 'یک چیز دیگر');
      await poll(h);
      expect(stateIn(bar(h))).toBe('waiting_for_you');
      expect(canWrite(h)).toBe(true);
      expect(composer(h).value).toBe('هنوز خراب است');
    });

    it('closed while a reply is on its way: the reply is in the follow-up, nowhere else', async () => {
      const server = new TicketServer();
      server.seed('t1', [['visitor', 'خراب است']], { subject: 'دستگاه' });
      const h = await up(server, { renderer });
      await chat(h);
      server.close('t1');
      typeInto(composer(h), 'هنوز خراب است');
      key(composer(h), 'Enter');
      await settle(h);
      expect(posts(h, '/message')).toEqual([expect.objectContaining({ conversation_id: 't1', tickets: true })]);
      expect(server.threads).toHaveLength(1);
      expect(server.thread('t1').rows).toHaveLength(2);
      expect(screen(h)).toBe('form');
      expect(page(h)!.textContent).toContain(W.closedHint);
      expect(field(h, 'description').value).toBe('هنوز خراب است');
      expect(h.shadow.activeElement).toBe(page(h));
      // The closed one says so, holds nothing that was not sent, and takes nothing.
      await press(h, '[data-view-back]');
      if (screen(h) === 'list') await press(h, '[data-ticket-row="t1"]');
      expect(stateIn(bar(h))).toBe('closed');
      expect(canWrite(h)).toBe(false);
      expect(h.q('.messages')!.textContent).not.toContain('هنوز خراب است');
      await press(h, '[data-ticket-do="follow"]');
      fill(h, { subject: SAID.subject, contactemail: SAID.contactemail });
      await send(h);
      expect(server.posts[0]).toMatchObject({ follow_up_of: 't1', answers: { description: 'هنوز خراب است' } });
      expect(posts(h, '/message')).toHaveLength(1);
    });

    it('a resolved one is written in as ever, and is waiting for the team again', async () => {
      const server = new TicketServer();
      server.seed('t1', [['visitor', 'خراب است'], ['team', 'درست شد']], { subject: 'دستگاه', status: 'resolved' });
      const h = await up(server, { renderer });
      await chat(h);
      expect(stateIn(bar(h))).toBe('resolved');
      expect(bar(h)!.textContent).toContain(W.resolvedHint);
      typeInto(composer(h), 'نه، هنوز');
      key(composer(h), 'Enter');
      await settle(h);
      expect(posts(h, '/message')).toEqual([expect.objectContaining({ conversation_id: 't1', message: 'نه، هنوز' })]);
      expect(server.thread('t1').status).toBe('open');
      expect(stateIn(bar(h))).toBe('waiting_for_team');
      expect(bar(h)!.textContent).not.toContain(W.resolvedHint);
    });

    describe('while nobody is there', () => {
      const away = { availability: AWAY };
      const left = (h: Harness, id: string) => h.q<HTMLInputElement>(`[data-fb="${id}"]`)!;

      it('both: under the leave-a-message form, which is as it was; what was typed goes along and comes back', async () => {
        const server = new TicketServer();
        const h = await up(server, { renderer, config: away, identity: identity({}, 'always') });
        await chat(h);
        typeInto(left(h, 'message'), 'کجاست؟');
        typeInto(left(h, 'email'), 'sara@example.com');
        await press(h, way('offline'));
        expect(field(h, 'description').value).toBe('کجاست؟');
        expect(field(h, 'contactemail').value).toBe('sara@example.com');
        typeInto(field(h, 'subject'), 'سفارش');
        await send(h);
        expect(server.posts[0]).toMatchObject({ source: 'offline', answers: { subject: 'سفارش', description: 'کجاست؟', contactemail: 'sara@example.com' } });
        expect(posts(h, '/offline-messages')).toEqual([]);
        expect(screen(h)).toBe('done');
      });

      it('both: a message is still left as before', async () => {
        const server = new TicketServer();
        const h = await up(server, { renderer, config: away, identity: identity({}, 'always') });
        await chat(h);
        typeInto(left(h, 'message'), 'کجاست؟');
        typeInto(left(h, 'email'), 'sara@example.com');
        await press(h, '[data-fb-submit]');
        expect(posts(h, '/offline-messages')).toEqual([expect.objectContaining({ message: 'کجاست؟', email: 'sara@example.com' })]);
        expect(server.posts).toEqual([]);
        expect(server.reads).toBe(0);
      });

      it('prefer: the ticket form in its place, that form one press away, and what was written with each', async () => {
        const server = new TicketServer();
        const h = await up(server, { renderer, config: { ...ticketsConfig('prefer'), ...away }, identity: identity({}, 'always') });
        await chat(h);
        expect(screen(h)).toBe('form');
        expect(h.q('[data-fb-submit]')).toBeNull();
        expect(h.panel.getAttribute('data-view')).toBe('chat');
        // It took nobody's focus: the visitor asked for the chat, not for it.
        expect(page(h)!.contains(h.shadow.activeElement)).toBe(false);
        fill(h);
        await press(h, '[data-ticket-do="message"]');
        expect(page(h)).toBeNull();
        expect(left(h, 'message').value).toBe(`${SAID.subject}\n\n${SAID.description}`);
        expect(left(h, 'email').value).toBe(SAID.contactemail);
        typeInto(left(h, 'message'), `${SAID.subject}\n\nاصلاح شد`);
        await press(h, way('offline'));
        expect(screen(h)).toBe('form');
        expect(field(h, 'subject').value).toBe(SAID.subject);
        expect(field(h, 'description').value).toBe('اصلاح شد');
        await send(h);
        expect(server.posts[0]).toMatchObject({ source: 'offline', answers: { ...SAID, description: 'اصلاح شد' } });
        expect(screen(h)).toBe('done');
        // The chat's place is the ticket's thread now.
        await chat(h);
        expect(stateIn(bar(h))).toBe('waiting_for_team');
        expect(h.q('.messages')!.textContent).toContain('اصلاح شد');
      });

      it('a message left in place of a ticket whose answer was lost is that ticket, once', async () => {
        const server = new TicketServer();
        const h = await up(server, { renderer, config: { ...ticketsConfig('prefer'), ...away }, identity: identity({}, 'always') });
        await chat(h);
        fill(h);
        server.next = ['lost'];
        await send(h);
        expect(page(h)!.textContent).toContain(W.failed);
        await press(h, '[data-ticket-do="message"]');
        await press(h, '[data-fb-submit]');
        expect(posts(h, '/offline-messages')).toEqual([expect.objectContaining({ client_ticket_id: server.posts[0].client_ticket_id, message: `${SAID.subject}\n\n${SAID.description}` })]);
        expect(server.threads).toHaveLength(1);
        // Its thread, with its line, the words once and the confirmation under them.
        expect(stateIn(bar(h))).toBe('waiting_for_team');
        expect(h.q('.messages')!.textContent!.split(SAID.description)).toHaveLength(2);
        const said = h.runtime.__test.chatState().messages as Dict[];
        expect(said.map((m) => (m.metadata as Dict)?.kind ?? m.sender)).toEqual(['visitor', 'offline_received_local']);
        // The next message left is none of that ticket's.
        expect(h.q('[data-fb-submit]')).toBeNull();
      });

      it('prefer: where no details are asked too, and the message instead goes where that template takes it', async () => {
        const server = new TicketServer();
        const h = await up(server, { renderer, config: { ...ticketsConfig('prefer'), ...away } });
        await chat(h);
        expect(screen(h)).toBe('form');
        fill(h, { subject: 'سفارش', description: 'نرسید' });
        await press(h, '[data-ticket-do="message"]');
        expect(screen(h)).toBeNull();
        const taken = left(h, 'message') ?? composer(h);
        expect(taken.value).toBe('سفارش\n\nنرسید');
        // Elsewhere and back, it is the ticket form again.
        await home(h);
        await chat(h);
        expect(screen(h)).toBe('form');
        expect(field(h, 'subject').value).toBe('سفارش');
      });

      it('prefer, without the module: the form that always was there', async () => {
        const server = new TicketServer();
        const h = await up(server, { renderer, ticket: 'fail', config: { ...ticketsConfig('prefer'), ...away }, identity: identity({}, 'always') });
        await chat(h);
        expect(page(h)).toBeNull();
        typeInto(left(h, 'message'), 'کجاست؟');
        typeInto(left(h, 'email'), 'sara@example.com');
        await press(h, '[data-fb-submit]');
        expect(posts(h, '/offline-messages')).toHaveLength(1);
      });
    });

    it('its module or its stylesheet does not come: the chat, with nothing lost', async () => {
      for (const how of ['script', 'style']) {
        resetWindow();
        const h = await up(new TicketServer(), { renderer, ...(how === 'script' ? { ticket: 'fail' as const } : {}) });
        click(h.q(way('home')));
        await settle(h, how === 'style' ? 'error' : 'load');
        await settle(h, how === 'style' ? 'error' : 'load');
        expect(h.panel.getAttribute('data-view'), how).toBe('chat');
        expect(page(h)).toBeNull();
        expect(canWrite(h)).toBe(true);
        vi.restoreAllMocks();
      }
    });
  });
}

describe('one submission is one ticket', () => {
  const form = async (server: TicketServer, opts: BootOptions = {}) => {
    const h = await up(server, opts);
    await press(h, way('home'));
    fill(h);
    return h;
  };
  const ids = (server: TicketServer) => server.posts.map((p) => p.client_ticket_id);

  it('a double press is one request, and the button says that it is on its way', async () => {
    const server = new TicketServer();
    let answer!: (a: ApiAnswer) => void;
    const h = await form(server);
    server.next = [new Promise<ApiAnswer>((r) => { answer = r; })];
    const button = h.q('[data-ticket-do="send"]')!;
    button.focus();
    click(button);
    click(button);
    await flush(10);
    click(button);
    // (Its second press may land on the way out, which stands where the button was once an error's line is gone.)
    click(h.q('[data-ticket-do="back"]'));
    expect(screen(h)).toBe('form');
    expect(server.posts).toHaveLength(1);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(page(h)!.getAttribute('aria-busy')).toBe('true');
    expect(h.shadow.activeElement).toBe(button);
    answer({ status: 503, body: {} });
    await settle(h);
    expect(button.getAttribute('aria-disabled')).toBe('false');
    expect(h.shadow.activeElement).toBe(button);
    expect(page(h)!.querySelector('.gk-bad')!.textContent).toBe(W.failed);
    expect(field(h, 'subject').value).toBe(SAID.subject);
  });

  it('an answer that was lost is asked again under the same id, and is that ticket', async () => {
    const server = new TicketServer();
    const h = await form(server);
    server.next = ['lost'];
    await send(h);
    expect(page(h)!.textContent).toContain(W.failed);
    await send(h);
    expect(ids(server)[1]).toBe(ids(server)[0]);
    expect(server.threads).toHaveLength(1);
    expect(screen(h)).toBe('done');
  });

  it('what was corrected before the retry goes under an id of its own', async () => {
    const server = new TicketServer();
    const h = await form(server);
    server.next = [{ status: 500, body: { error: 'internal_error' } }];
    await send(h);
    typeInto(field(h, 'subject'), 'سفارش ۴۳');
    await send(h);
    expect(new Set(ids(server)).size).toBe(2);
    expect(server.list().tickets[0].subject).toBe('سفارش ۴۳');
  });

  it('an id that was used for other words gets a new one, once', async () => {
    const server = new TicketServer();
    const h = await form(server);
    server.next = [{ status: 409, body: { error: 'ticket_key_reused' } }];
    await send(h);
    expect(new Set(ids(server)).size).toBe(2);
    expect(screen(h)).toBe('done');
    // Again and again, it is a failure like another.
    server.close(server.threads[0].id);
    await list(h);
    await press(h, '[data-ticket-do="create"]');
    fill(h, { subject: 'دیگر', description: 'یکی دیگر' }); // (the address is known by now)
    server.next = [{ status: 409, body: { error: 'ticket_key_reused' } }, { status: 409, body: { error: 'ticket_key_reused' } }];
    await send(h);
    expect(server.posts).toHaveLength(4);
    expect(page(h)!.textContent).toContain(W.failed);
  });

  it('a reload in the middle: the words come back, no contact detail and nothing of the ticket is kept', async () => {
    const server = new TicketServer();
    let h = await form(server);
    await new Promise((r) => setTimeout(r, 450));
    expect(JSON.parse(sessionStorage.getItem(DRAFT)!).values).toEqual({ subject: SAID.subject, description: SAID.description });
    expect(stored()).not.toContain(SAID.contactemail);
    server.next = ['lost'];
    click(h.q('[data-ticket-do="send"]')); // it arrived, and the page goes before the answer
    await flush(6);
    reload();
    h = await up(server);
    await press(h, way('home'));
    // It is there: shown, and not asked for again.
    expect(screen(h)).toBe('list');
    expect(server.threads).toHaveLength(1);
    expect(h.q('[data-ticket-do="create"]')).toBeNull();
  });

  it('a reload before it was sent takes the form up where it was', async () => {
    const server = new TicketServer();
    let h = await form(server);
    await new Promise((r) => setTimeout(r, 450));
    reload();
    h = await up(server);
    await press(h, way('home'));
    expect(field(h, 'subject').value).toBe(SAID.subject);
    expect(field(h, 'contactemail').value).toBe('');
    typeInto(field(h, 'contactemail'), SAID.contactemail);
    await send(h);
    expect(server.threads).toHaveLength(1);
    expect(screen(h)).toBe('done');
  });

  it('opened in another tab meanwhile: that ticket is shown, and what was written waits in its thread', async () => {
    const server = new TicketServer();
    const h = await form(server);
    server.seed('t9', [['visitor', 'از زبانه‌ی دیگر']], { subject: 'همان سفارش' });
    await send(h);
    expect(server.threads).toHaveLength(1);
    expect(screen(h)).toBe('list');
    expect(page(h)!.textContent).toContain(W.busy);
    await press(h, '[data-ticket-row="t9"]');
    expect(composer(h).value).toBe(`${SAID.subject}\n\n${SAID.description}`);
    expect(server.thread('t9').rows).toHaveLength(1);
  });

  it('that ticket is this very one (its answer was lost before a reload): nothing waits twice', async () => {
    const server = new TicketServer();
    const h = await form(server);
    const row = server.seed('t9', [['visitor', `${SAID.subject}\n\n${SAID.description}`]], { subject: SAID.subject }).rows[0];
    await send(h);
    await press(h, '[data-ticket-row="t9"]');
    expect(h.q('.messages')!.textContent).toContain(row.body.split('\n')[0]);
    expect(composer(h).value).toBe('');
  });
});

describe('what the server refuses', () => {
  const opened = async (server: TicketServer, opts: BootOptions = {}) => {
    const h = await up(server, opts);
    await press(h, way('home'));
    return h;
  };

  it('a wrong answer is said in its field; a form that changed is drawn anew with what still fits', async () => {
    const server = new TicketServer();
    const h = await opened(server);
    fill(h);
    server.next = [{ status: 400, body: { error: 'field_too_long', field: 'subject', form: true } }];
    await send(h);
    expect(page(h)!.textContent).toContain(FORM_WORDS.fa.field_too_long);
    expect(field(h, 'subject').getAttribute('aria-invalid')).toBe('true');
    server.setting = { ...server.setting, fields: { ...server.setting.fields, phone: 'required' } };
    const { revision } = server.form();
    await send(h);
    expect(page(h)!.textContent).toContain(FORM_WORDS.fa.changed);
    expect(field(h, 'subject').value).toBe(SAID.subject);
    typeInto(field(h, 'contactphone'), '09121234567');
    await send(h);
    expect(screen(h)).toBe('done');
    expect(server.posts.at(-1)).toMatchObject({ revision });
  });

  it('a day of too many, a session that ended, and no reading at all are each said, with a way on', async () => {
    const server = new TicketServer();
    const h = await opened(server);
    fill(h);
    server.next = [{ status: 429, body: { error: 'rate_limited' } }];
    await send(h);
    expect(page(h)!.textContent).toContain(W.wait);
    server.next = [{ status: 401, body: { error: 'visitor_unknown', code: 'visitor_unknown' } }];
    await send(h);
    expect(page(h)!.textContent).toContain(W.session);
    await send(h);
    expect(screen(h)).toBe('done');

    vi.restoreAllMocks(); resetWindow(); localStorage.clear();
    const other = new TicketServer();
    other.next = [{ status: 500, body: {} }];
    const h2 = await opened(other);
    expect(screen(h2)).toBe('failed');
    expect(page(h2)!.textContent).toContain(W.loadFailed);
    await press(h2, '[data-ticket-do="retry"]');
    expect(screen(h2)).toBe('form');
  });

  it('tickets that are gone (the plan, the setting) are said, and what was written goes to the chat; no way in is left', async () => {
    const server = new TicketServer();
    const h = await opened(server);
    fill(h);
    server.disabled = true;
    await send(h);
    expect(page(h)!.textContent).toContain(W.gone);
    expect(h.q('[data-ticket-do="retry"]')).toBeNull();
    await press(h, '[data-ticket-do="message"]');
    expect(h.panel.getAttribute('data-view')).toBe('chat');
    expect(composer(h).value).toBe(`${SAID.subject}\n\n${SAID.description}`);
    expect(h.q('[data-gs-ticket]')).toBeNull();
    await home(h);
    expect(h.q('[data-gs-ticket]')).toBeNull();
  });

  it('no message is taken now: what was written stays, with that beside it; an empty form gives way to the list', async () => {
    const server = new TicketServer();
    const h = await opened(server);
    fill(h);
    server.hidden = true;
    await send(h);
    const wrong = () => page(h)!.querySelector('.gk-bad')?.textContent;
    expect(wrong()).toBe(W.hidden);
    // Opened again later, it says so before anything is sent.
    await home(h);
    await press(h, way('home'));
    expect(screen(h)).toBe('form');
    expect(wrong()).toBe(W.hidden);
    expect(field(h, 'subject').value).toBe(SAID.subject);
    // And with nothing in it, there is nothing to keep: the list, which has the focus the form had.
    fill(h, { subject: '', description: '' });
    server.hidden = false;
    await home(h);
    await press(h, way('home'));
    expect(wrong()).toBe('');
    server.hidden = true;
    await home(h);
    click(h.q(way('home')));
    field(h, 'subject').focus();
    await settle(h);
    expect(screen(h)).toBe('list');
    expect(page(h)!.textContent).toContain(W.hidden);
    expect(page(h)!.textContent).toContain(W.empty);
    expect(h.shadow.activeElement).toBe(page(h));
  });

  it('the box of the leave-a-message form stands above the button, and nothing goes without it', async () => {
    const server = new TicketServer();
    server.consent = true;
    const h = await opened(server, { identity: identity({ privacy: { text: 'با حریم خصوصی موافقم', url: null, consent: true } }) });
    const box = h.q<HTMLInputElement>('[data-gs-form="ticket"] [data-prechat-privacy] input')!;
    fill(h);
    await send(h);
    expect(server.posts).toEqual([]);
    expect(h.shadow.activeElement).toBe(box);
    box.click();
    await send(h);
    expect(server.posts[0]).toMatchObject({ privacy_consent: true });
    expect(screen(h)).toBe('done');
  });

  it('a follow-up of what is no closed ticket of theirs any more is a ticket of its own', async () => {
    const server = new TicketServer();
    server.seed('t1', [['visitor', 'خراب است']], { subject: 'دستگاه' });
    server.close('t1');
    const h = await up(server);
    await list(h);
    await press(h, '[data-ticket-row="t1"]');
    await press(h, '[data-ticket-do="follow"]');
    fill(h);
    server.next = [{ status: 403, body: { error: 'CONVERSATION_ACCESS_DENIED', code: 'CONVERSATION_ACCESS_DENIED' } }];
    await send(h);
    expect(page(h)!.textContent).toContain(W.failed);
    await send(h);
    expect(server.posts.map((p) => p.follow_up_of)).toEqual(['t1', undefined]);
    expect(screen(h)).toBe('done');
  });
});

describe('the list', () => {
  it('each state in words, what is new, the newest first, and no reference in an address or in the browser', async () => {
    const server = new TicketServer();
    server.seed('a', [['visitor', '۱']], { subject: 'بسته', reference: 'AAAA-AAAA-AAAA', status: 'closed' });
    server.seed('b', [['visitor', '۱'], ['team', '۲']], { subject: 'حل شد', reference: 'BBBB-BBBB-BBBB', status: 'resolved' });
    server.seed('c', [['visitor', '۱']], { subject: 'باز', reference: 'CCCC-CCCC-CCCC' });
    const h = await up(server);
    await home(h); // (the thread it began with was read)
    server.write('c', 'team', 'پاسخ');
    server.write('c', 'ai', 'پاسخ');
    await list(h);
    const rows = [...page(h)!.querySelectorAll('.gk-row')];
    expect(rows.map((r) => r.querySelector('[data-ticket-row]')!.getAttribute('data-ticket-row'))).toEqual(['c', 'b', 'a']);
    expect(rows.map((r) => r.querySelector('[data-ticket-state]')!.textContent)).toEqual([W.stateYou, W.stateResolved, W.stateClosed]);
    expect(rows.map((r) => r.querySelector('.gk-new')?.textContent ?? null)).toEqual([W.unread.replace('{n}', '۲'), null, null]);
    expect(rows.map((r) => r.querySelector('[data-ticket-ref]')!.textContent)).toEqual(['CCCC-CCCC-CCCC', 'BBBB-BBBB-BBBB', 'AAAA-AAAA-AAAA']);
    await press(h, '[data-ticket-row="b"]');
    expect(h.fetches.join(' ')).not.toMatch(/AAAA|BBBB|CCCC/);
    expect(stored()).not.toMatch(/AAAA|BBBB|CCCC|حل شد|باز/);
    expect({ ...localStorage }).toMatchObject({ [HAS]: '1' });
  });

  it('an answer that comes while it is on screen is in it a moment later, and the focus stays', async () => {
    const server = new TicketServer();
    server.seed('t1', [['visitor', '۱']], { subject: 'باز' });
    const h = await up(server, { realtime: true });
    await list(h);
    h.q('[data-ticket-row="t1"]')!.focus();
    h.emitMessages([server.frame('t1', server.write('t1', 'team', 'پاسخ'))]);
    await new Promise((r) => setTimeout(r, 3200));
    await settle(h);
    expect(stateIn(page(h))).toBe('waiting_for_you');
    expect(page(h)!.textContent).toContain(W.unread.replace('{n}', '۱'));
    expect(h.shadow.activeElement?.getAttribute('data-ticket-row')).toBe('t1');
  });

  it('none any more: the way in says so again', async () => {
    localStorage.setItem(HAS, '1');
    const h = await up(new TicketServer());
    expect(h.q(way('home'))!.textContent).toBe(W.mine);
    await press(h, way('home'));
    expect(screen(h)).toBe('list');
    expect(page(h)!.textContent).toContain(W.empty);
    expect(localStorage.getItem(HAS)).toBeNull();
    await home(h);
    expect(h.q(way('home'))!.textContent).toBe(W.create);
  });
});

describe('a ticket that was closed is never the current conversation', () => {
  it('its composer never writes into another one: the chat begins anew, and the closed one keeps its words', async () => {
    const server = new TicketServer();
    server.seed('t1', [['visitor', 'خراب است']], { subject: 'دستگاه' });
    const h = await up(server);
    await chat(h);
    expect(stateIn(bar(h))).toBe('waiting_for_team');
    typeInto(composer(h), 'برای همان تیکت');
    server.close('t1');
    await poll(h);
    expect(canWrite(h)).toBe(false);
    // The way on that Core offers starts another conversation, without those words.
    await press(h, '[data-chat-current]');
    expect(bar(h)).toBeNull();
    expect(canWrite(h)).toBe(true);
    expect(composer(h).value).toBe('');
    typeInto(composer(h), 'یک چیز دیگر');
    key(composer(h), 'Enter');
    await settle(h);
    expect(server.threads).toHaveLength(2);
    expect(server.thread('t1').rows.map((r) => r.body)).toEqual(['خراب است', 'closed']);
  });

  it('what waited for the connection when it was closed is in the follow-up too, in order', async () => {
    const server = new TicketServer();
    server.seed('t1', [['visitor', 'خراب است']], { subject: 'دستگاه' });
    const h = await up(server);
    await chat(h);
    h.runtime.__test.setConnectionState('reconnecting');
    for (const text of ['یک', 'دو']) { typeInto(composer(h), text); key(composer(h), 'Enter'); await flush(4); }
    server.close('t1');
    h.runtime.__test.setConnectionState('online');
    await settle(h);
    await settle(h);
    expect(server.threads).toHaveLength(1);
    expect(server.thread('t1').rows).toHaveLength(2);
    if (screen(h) !== 'form') await press(h, '[data-ticket-do="follow"]');
    expect(field(h, 'description').value).toBe('یک\nدو');
  });

  it('the follow-up takes what was typed for it, once', async () => {
    const server = new TicketServer();
    server.seed('t1', [['visitor', 'خراب است']], { subject: 'دستگاه' });
    const h = await up(server);
    await chat(h);
    typeInto(composer(h), 'باز هم خراب شد');
    server.close('t1');
    await poll(h);
    await press(h, '[data-ticket-do="follow"]');
    expect(field(h, 'description').value).toBe('باز هم خراب شد');
    // What was changed in the form stays, though the visitor looked at the closed one again.
    fill(h, { subject: 'دوباره', description: 'از دیروز کار نمی‌کند' });
    await press(h, '[data-ticket-do="back"]');
    await press(h, '[data-ticket-row="t1"]');
    await press(h, '[data-ticket-do="follow"]');
    expect(field(h, 'description').value).toBe('از دیروز کار نمی‌کند');
    expect(field(h, 'subject').value).toBe('دوباره');
  });
});

describe('what was typed in the chat', () => {
  it('fills an empty description only; where one is written it stays in the composer, also when the ticket is sent', async () => {
    const server = new TicketServer();
    server.seed('c1', [['visitor', 'سلام'], ['team', 'بفرمایید']]);
    const h = await up(server);
    await chat(h);
    await press(h, way('chat'));
    fill(h);
    await press(h, '[data-ticket-do="back"]');
    typeInto(composer(h), 'راستی، ساعت کارتان؟');
    await press(h, way('chat'));
    expect(field(h, 'description').value).toBe(SAID.description);
    await send(h);
    await press(h, '[data-ticket-do="open"]');
    expect(composer(h).value).toBe('راستی، ساعت کارتان؟');
  });

  it('a page loaded in between: the description that was written is the one that stays', async () => {
    const server = new TicketServer();
    let h = await up(server);
    await chat(h);
    await press(h, way('chat'));
    fill(h);
    await new Promise((r) => setTimeout(r, 450));
    reload();
    h = await up(server);
    await chat(h);
    typeInto(composer(h), 'چیز دیگر');
    await press(h, way('chat'));
    expect(field(h, 'description').value).toBe(SAID.description);
    await press(h, '[data-ticket-do="back"]');
    expect(composer(h).value).toBe('چیز دیگر');
  });

  it('in a chat that is not begun yet, with nobody there: it goes along, and with the ticket it is gone from the chat', async () => {
    const server = new TicketServer();
    const h = await up(server, { renderer: 't1', config: { availability: AWAY } });
    // (That template's message left away is in the thread, once its late part is in: the second time.)
    await chat(h);
    await home(h);
    await chat(h);
    expect(canWrite(h)).toBe(true);
    typeInto(composer(h), 'کسی هست؟');
    await press(h, way('chat'));
    expect(field(h, 'description').value).toBe('کسی هست؟');
    fill(h, { subject: 'سفارش', contactemail: 'sara@example.com' });
    await send(h);
    expect(server.posts[0]).toMatchObject({ answers: { subject: 'سفارش', description: 'کسی هست؟' } });
    await press(h, '[data-ticket-do="open"]');
    expect(composer(h).value).toBe('');
  });
});

describe('Core around it', () => {
  it('a repaint of the panel leaves the form and its focus alone', async () => {
    const server = new TicketServer();
    const h = await up(server, { renderer: 't1' });
    await press(h, way('home'));
    const own = page(h);
    fill(h);
    field(h, 'description').focus();
    h.runtime.refreshIdentity();
    await settle(h);
    expect(page(h)).toBe(own);
    expect(h.shadow.activeElement).toBe(field(h, 'description'));
    expect(field(h, 'description').value).toBe(SAID.description);
  });

  it('another language: every word of it anew at once, and what was written stays', async () => {
    const { ticket: words, form: formWords } = pack;
    const language = (id: string) => {
      const { dir, intl } = visitorLanguage(id)!;
      return {
        id, dir, intl, options: ['fa', 'de'].map((o) => { const l = visitorLanguage(o)!; return { id: l.id, name: l.name, dir: l.dir }; }),
        packUrl: `https://cdn.test/widget/runtime-i18n-${id}.12345678.js`, styleUrl: 'https://cdn.test/widget/runtime-lang.12345678.css',
      };
    };
    const server = new TicketServer();
    server.seed('t1', [['visitor', 'خراب است']], { subject: 'دستگاه' });
    server.close('t1');
    const h = await up(server, {
      pack: () => chatPackScript('de', chatPackOf(pack, visitorLanguage('de')!)),
      config: { locale: 'fa', language: language('fa'), modules: { lang: 'https://cdn.test/widget/runtime-lang.12345678.js' } },
      api: (u) => {
        if (!u.includes('/api/widget/config?')) return undefined;
        const { tickets } = ticketsConfig();
        server.words = words as typeof W;
        return { body: { enabled: true, locale: 'de', language: language('de'), availability: { state: 'online', labels: {} }, tickets: { ...tickets, words, formWords } } };
      },
    });
    const change = async (id: string) => { h.runtime.__test.language!.pick(id); await flush(40); await new Promise((r) => setTimeout(r, 80)); await settle(h); };
    await list(h);
    await press(h, '[data-ticket-do="create"]');
    fill(h);
    await change('de');
    const own = page(h)!;
    expect([own.lang, own.dir, own.getAttribute('aria-label')]).toEqual(['de', 'ltr', words.create]);
    expect(h.q('[data-ticket-do="send"]')!.textContent).toBe(words.send);
    expect([...own.querySelectorAll('label')].map((l) => l.textContent).join(' ')).toContain(words.subject);
    expect(field(h, 'subject').value).toBe(SAID.subject);
    await press(h, '[data-ticket-do="back"]');
    expect(own.textContent).toContain(words.stateClosed);
    expect(own.textContent).not.toContain(W.mine);
    expect(h.fetches.filter((u) => u.includes('/tickets?')).at(-1)).toContain('locale=de');
    await home(h);
    expect(h.q(way('home'))!.textContent).toBe(words.mine);
    // In a thread, its line too.
    await press(h, way('home'));
    await press(h, '[data-ticket-row="t1"]');
    expect(bar(h)!.textContent).toContain(words.closedHint);
  });
});

describe('the form\'s own choices', () => {
  it('a department, a file and what the workspace knows already', async () => {
    const server = new TicketServer({ department: 'required', attachment: 'optional', name: 'optional' });
    server.attachments = true;
    server.known = { name: true, email: true, phone: false };
    const h = await up(server, { config: { attachments: { enabled: true, maxSizeMb: 5, allowedMimes: ['image/png'] } } });
    await press(h, way('home'));
    expect(h.q('[data-gs-form="ticket"] [id$="-contactemail"], [data-gs-form="ticket"] [id$="-contactname"]')).toBeNull();
    const team = h.q<HTMLSelectElement>('[data-gs-form="ticket"] select')!;
    expect([...team.options].map((o) => o.value)).toEqual(['', SALES, TECH]);
    typeInto(field(h, 'subject'), 'فاکتور');
    typeInto(field(h, 'description'), 'پیوست است');
    team.value = TECH;
    team.dispatchEvent(new Event('change', { bubbles: true }));
    const file = h.q<HTMLInputElement>('[data-gs-form="ticket"] input[type="file"]')!;
    Object.defineProperty(file, 'files', { value: [new File(['x'], 'a.png', { type: 'image/png' })], configurable: true });
    file.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    await settle(h);
    await send(h);
    expect(server.posts[0].answers).toEqual({ subject: 'فاکتور', description: 'پیوست است', department: TECH, attachment: 'att-1' });
  });

  it('the owner\'s own words head the form and thank for it', async () => {
    const server = new TicketServer({}, 'fa', { title: 'از ما بخواهید', intro: 'یک کارشناس می‌خواند.', done: 'رسید. سپاس!' });
    const h = await up(server);
    await press(h, way('home'));
    expect(page(h)!.textContent).toContain('از ما بخواهید');
    expect(page(h)!.textContent).toContain('یک کارشناس می‌خواند.');
    fill(h);
    await send(h);
    expect(page(h)!.textContent).toContain('رسید. سپاس!');
    expect(page(h)!.textContent).not.toContain(W.done);
  });
});
