/**
 * runtime-ticket.js by itself: what it draws of each screen
 * (docs/visitor-widget/P5.md §7.1). Everything around it, and what its page
 * makes of the server's answers, is coreTickets.test.ts.
 *
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VisitorTicket } from '../../../../shared/visitorTickets';
import { TICKET_WORDS } from '../../../../shared/widgetTicketWords';

interface View { screen: string; [key: string]: unknown }
interface Ui { node: HTMLElement; formHost: HTMLElement; set(next: Record<string, unknown>): void; focus(cid?: string): void; destroy(): void }
const made = () => (window as unknown as { __gs_mod_ticket: { v: number; create(o: Record<string, unknown>): Ui } }).__gs_mod_ticket;

beforeEach(() => {
  document.body.innerHTML = '';
  new Function(readFileSync('public/widget/runtime-ticket.js', 'utf8'))();
});

const W = TICKET_WORDS.fa;
const TICKET: VisitorTicket = {
  reference: 'ABCD-EFGH-2345', subject: 'سفارش ۴۲', state: 'waiting_for_team', conversation_id: 'c1',
  created_at: '2026-12-20T10:00:00.000Z', updated_at: '2026-12-21T10:00:00.000Z', unread: 0,
};
const ON = ['create', 'open', 'follow', 'send', 'back', 'retry', 'message'] as const;
function draw(view: View, over: Record<string, unknown> = {}) {
  const on = Object.fromEntries(ON.map((k) => [k, vi.fn()])) as Record<typeof ON[number], ReturnType<typeof vi.fn>>;
  const ui = made().create({ words: W, locale: 'fa', dir: 'rtl', intl: 'fa-IR-u-ca-persian', view, on, ...over });
  document.body.appendChild(ui.node);
  return { ui, on, q: (sel: string) => ui.node.querySelector<HTMLElement>(sel) };
}
const does = (node: HTMLElement) => [...node.querySelectorAll('[data-ticket-do]')].map((b) => b.getAttribute('data-ticket-do'));

describe('what stands on each screen', () => {
  it('on its way: busy, with no word that may not come true', () => {
    const { ui } = draw({ screen: 'loading' });
    expect(ui.node.getAttribute('aria-busy')).toBe('true');
    expect(ui.node.textContent).toBe('');
  });

  it('a list: each with its state in words, its day in their calendar, its reference to copy, and what is new', () => {
    const { ui, on, q } = draw({ screen: 'list', closed: null, tickets: [
      { ...TICKET, unread: 12, state: 'waiting_for_you' }, { ...TICKET, conversation_id: 'c2', subject: 'Old one', state: 'closed', updated_at: '2025-03-21T10:00:00.000Z' },
    ] });
    const rows = [...ui.node.querySelectorAll('li')];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain(W.stateYou);
    expect(rows[0].textContent).toContain('۳۰ آذر');
    expect(rows[0].textContent).not.toContain('۱۴۰۵');
    expect(rows[0].textContent).toContain(W.unread.replace('{n}', '۱۲'));
    // Of another year, the year too.
    expect(rows[1].textContent).toContain('۱۴۰۴');
    expect(rows[1].querySelector('.gk-new')).toBeNull();
    const ref = rows[0].querySelector('[data-ticket-ref]')!;
    expect([ref.tagName, ref.getAttribute('dir'), ref.textContent]).toEqual(['BDI', 'ltr', TICKET.reference]);
    // (Outside the button: a press on it opens nothing, so that it can be selected.)
    expect(ref.closest('button')).toBeNull();
    expect([rows[1].querySelector('bdi')!.textContent, rows[1].querySelector('bdi')!.getAttribute('dir')]).toEqual(['Old one', 'auto']);
    q('[data-ticket-row="c2"]')!.click();
    expect(on.open).toHaveBeenCalledWith('c2');
    q('[data-ticket-do="create"]')!.click();
    expect(on.create).toHaveBeenCalledTimes(1);
  });

  it('a list without any, and one where no other can be opened, says why', () => {
    expect(draw({ screen: 'list', tickets: [], closed: null }).ui.node.textContent).toContain(W.empty);
    for (const closed of ['busy', 'hidden'] as const) {
      const { ui } = draw({ screen: 'list', tickets: [], closed });
      expect(ui.node.textContent).toContain(W[closed]);
      expect(does(ui.node)).toEqual([]);
    }
  });

  it('a form: its host stands over the button, what is wrong is heard, and while it is sent nothing is pressed twice', () => {
    const { ui, on, q } = draw({ screen: 'form', of: 'ABCD-EFGH-2345', lead: 'الان نیستیم.', way: 'message' });
    expect(ui.node.getAttribute('aria-label')).toBe(W.create);
    expect(ui.formHost.parentNode).toBe(ui.node);
    expect(ui.node.textContent).toContain(W.followOf.replace('{ref}', 'ABCD-EFGH-2345'));
    expect(ui.node.textContent!.indexOf('الان نیستیم.')).toBeLessThan(ui.node.textContent!.indexOf(W.send));
    expect(does(ui.node)).toEqual(['send', 'message']);
    const send = q('[data-ticket-do="send"]')!, alert = q('[role="alert"]')!;
    send.focus();
    ui.set({ view: { screen: 'form', of: 'ABCD-EFGH-2345', lead: 'الان نیستیم.', way: 'message', busy: true } });
    // While it is sent no button of it is one: the line above them is gone, and the second press of two may land on the other.
    send.click();
    q('[data-ticket-do="message"]')!.click();
    expect(on.send).not.toHaveBeenCalled();
    expect(on.message).not.toHaveBeenCalled();
    ui.set({ view: { screen: 'form', of: 'ABCD-EFGH-2345', lead: 'الان نیستیم.', way: 'message', problem: 'failed' } });
    // The same nodes: the focus never moved, and the message is said in the place that is listened to.
    expect(document.activeElement).toBe(send);
    expect(q('[role="alert"]')).toBe(alert);
    expect(alert.textContent).toBe(W.failed);
    send.click();
    q('[data-ticket-do="message"]')!.click();
    expect(on.send).toHaveBeenCalledTimes(1);
    expect(on.message).toHaveBeenCalledTimes(1);
  });

  it('received: the owner\'s own words, or ours, with the subject and the reference', () => {
    expect(draw({ screen: 'done', ticket: TICKET, text: '' }).ui.node.textContent).toContain(W.done);
    const { ui, on, q } = draw({ screen: 'done', ticket: TICKET, text: 'Danke!' });
    expect(ui.node.textContent).not.toContain(W.done);
    expect(ui.node.getAttribute('aria-label')).toBe('Danke!');
    expect(ui.node.textContent).toContain(TICKET.reference);
    q('[data-ticket-do="open"]')!.click();
    expect(on.open).toHaveBeenCalledWith('c1');
  });

  it('above a thread: what is to be done with a resolved one, and with a closed one', () => {
    const { ui, on, q } = draw({ screen: 'bar', ticket: TICKET });
    expect(does(ui.node)).toEqual([]);
    ui.set({ view: { screen: 'bar', ticket: { ...TICKET, state: 'resolved' } } });
    expect(ui.node.textContent).toContain(W.resolvedHint);
    ui.set({ view: { screen: 'bar', ticket: { ...TICKET, state: 'closed' } } });
    expect(ui.node.textContent).toContain(W.closedHint);
    expect(ui.node.textContent).not.toContain(W.resolvedHint);
    q('[data-ticket-do="follow"]')!.click();
    expect(on.follow).toHaveBeenCalledWith('c1');
  });

  it('what failed can be tried again, except what is gone for good', () => {
    const { ui } = draw({ screen: 'failed', problem: 'loadFailed' });
    expect(does(ui.node)).toEqual(['retry']);
    expect(ui.node.querySelector('[role="alert"]')!.textContent).toBe(W.loadFailed);
    ui.set({ view: { screen: 'failed', problem: 'gone', way: 'message' } });
    expect(does(ui.node)).toEqual(['message']);
    expect(ui.node.querySelector('[role="alert"]')!.textContent).toBe(W.gone);
  });
});

it('what people wrote is text, never markup', () => {
  const bad = '<img src=x onerror="window.__bad=1"><b>x</b>';
  for (const view of [
    { screen: 'list', closed: null, tickets: [{ ...TICKET, subject: bad, reference: bad, conversation_id: bad }] },
    { screen: 'form', of: bad, lead: bad }, { screen: 'done', ticket: { ...TICKET, subject: bad }, text: bad }, { screen: 'bar', ticket: { ...TICKET, subject: bad } },
  ]) {
    const { ui } = draw(view);
    expect(ui.node.querySelector('img, b')).toBeNull();
    expect(ui.node.textContent).toContain(bad);
    ui.destroy();
  }
});

it('drawn again, the control that had the focus has it, or the screen has when it is gone', () => {
  const tickets = [TICKET, { ...TICKET, conversation_id: 'c2' }];
  const { ui, q } = draw({ screen: 'list', closed: null, tickets });
  q('[data-ticket-row="c2"]')!.focus();
  ui.set({ view: { screen: 'list', closed: 'busy', tickets: [tickets[1], tickets[0]] } });
  expect(document.activeElement!.getAttribute('data-ticket-row')).toBe('c2');
  ui.set({ view: { screen: 'list', closed: 'busy', tickets: [tickets[0]] } });
  expect(document.activeElement).toBe(ui.node);
  // It is put where the visitor was, or on the screen itself.
  ui.set({ view: { screen: 'list', closed: 'busy', tickets } });
  ui.focus('c2');
  expect(document.activeElement!.getAttribute('data-ticket-row')).toBe('c2');
  ui.focus('none of theirs');
  expect(document.activeElement).toBe(ui.node);
});

it('a new language is every word anew; without one of these, nothing is touched', () => {
  const ticket = { ...TICKET, subject: 'Order 42' };
  const view = { screen: 'list', closed: null, tickets: [ticket] };
  const { ui, q } = draw(view);
  const row = q('[data-ticket-row]');
  ui.set({ view: { ...view, tickets: [{ ...ticket }] } });
  expect(q('[data-ticket-row]')).toBe(row);
  ui.set({ words: TICKET_WORDS.en, locale: 'en', dir: 'ltr', intl: 'en' });
  expect([ui.node.lang, ui.node.dir, ui.node.getAttribute('aria-label')]).toEqual(['en', 'ltr', TICKET_WORDS.en.mine]);
  expect(ui.node.textContent).toContain(TICKET_WORDS.en.stateTeam);
  expect(ui.node.textContent).toContain('Dec 21');
  expect(ui.node.textContent).not.toMatch(/[۰-۹]|در انتظار/);
});
