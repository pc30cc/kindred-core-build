/**
 * The visitor side of tickets as docs/visitor-widget/P5.md §5 has it, in
 * memory, for the widget's own tests: the form, what is wrong with an answer,
 * the first message and the state are the shared model's
 * (shared/visitorTickets.ts), as the server's are. Its answers are the
 * contract's; the real routes are proven by the server lane's *.pg.test.ts
 * and by e2e/ticketsFullStack.spec.ts.
 *
 * It also answers what a thread is read and written with (/history, /poll,
 * /conversations, /message, /offline-messages), for boot({ chat: 'real' }).
 */
import {
  cleanTicketForm, readTicketAnswers, ticketBody, ticketForm, ticketState,
  type PublicTicketsConfig, type TicketField, type TicketFormSetting, type TicketMode, type VisitorTicket, type VisitorTicketsAnswer,
} from '../../../../shared/visitorTickets';
import { FORM_WORDS } from '../../../../shared/widgetFormWords';
import type { FormFieldState } from '../../../../shared/widgetForms';
import { TICKET_WORDS, type TicketWordKey } from '../../../../shared/widgetTicketWords';
import type { ApiAnswer, Dict } from '../coreFeaturesHarness';

export const SALES = '77777777-7777-4777-8777-777777777777';
export const TECH = '88888888-8888-4888-8888-888888888888';

export interface TicketRow { id: string; body: string; from: 'visitor' | 'team' | 'ai' | 'system'; at: string; metadata?: Dict }
interface Thread {
  id: string;
  status: 'open' | 'pending' | 'resolved' | 'closed';
  updated: number;
  rows: TicketRow[];
  readTo: number;
  ticket?: { reference: string; subject: string; created: string; key?: string; hash?: string; follows?: string };
}

/** `config` of a widget with tickets, as GET /config has it. */
export function ticketsConfig(mode: Exclude<TicketMode, 'off'> = 'both', locale: 'en' | 'fa' | 'tr' = 'fa'): { tickets: PublicTicketsConfig } {
  return {
    tickets: {
      mode, words: TICKET_WORDS[locale], formWords: FORM_WORDS[locale],
      styleUrl: 'https://cdn.test/widget/runtime-ticket.abc.css', formStyleUrl: 'https://cdn.test/widget/runtime-form.abc.css',
    },
  };
}

export class TicketServer {
  threads: Thread[] = [];
  setting: TicketFormSetting;
  known = { name: false, email: false, phone: false };
  attachments = false;
  departments = [{ id: SALES, label: 'فروش' }, { id: TECH, label: 'فنی' }];
  /** The workspace takes no message now. */
  hidden = false;
  /** Tickets were turned off, or left the plan, after the page was loaded. */
  disabled = false;
  /** The box of the leave-a-message form must be ticked. */
  consent = false;
  /** What the next request to /tickets gets instead (in order; `lost`: it arrived, the answer did not). */
  next: Array<ApiAnswer | Promise<ApiAnswer> | 'lost' | undefined> = [];
  /** The platform's words its forms are in. */
  words: Readonly<Record<TicketWordKey, string>>;
  /** Every body of POST /tickets, and how many GETs there were. */
  posts: Dict[] = [];
  reads = 0;
  private count = 0;
  private clock = Date.now() - 60_000;

  constructor(fields: Partial<Record<TicketField, FormFieldState>> = {}, locale: 'en' | 'fa' | 'tr' = 'fa', own: Partial<Pick<TicketFormSetting, 'title' | 'intro' | 'done'>> = {}) {
    const made = cleanTicketForm({ ...own, fields });
    if (!made.ok) throw new Error('not a form');
    this.setting = made.value;
    this.words = TICKET_WORDS[locale];
  }

  private now() { this.clock += 1000; return this.clock; }
  private id(what: string) { this.count += 1; return `${what}-${this.count}`; }
  thread(cid: string) { return this.threads.find((t) => t.id === cid)!; }
  live() { return this.threads.find((t) => t.status !== 'closed'); }

  /** A conversation of theirs; with a subject it is a ticket. */
  seed(cid: string, said: Array<[TicketRow['from'], string]>, more: { subject?: string; reference?: string; status?: Thread['status'] } = {}): Thread {
    const thread: Thread = { id: cid, status: 'open', updated: 0, rows: [], readTo: 0 };
    this.threads.push(thread);
    said.forEach(([from, body]) => this.write(cid, from, body));
    thread.readTo = this.clock;
    thread.status = more.status ?? 'open';
    if (more.subject) thread.ticket = { reference: more.reference ?? `AAAA-BBBB-${String(this.threads.length + 1).repeat(4)}`, subject: more.subject, created: new Date(this.clock).toISOString() };
    return thread;
  }
  write(cid: string, from: TicketRow['from'], body: string, metadata?: Dict): TicketRow {
    const at = this.now();
    const row = { id: this.id('m'), body, from, at: new Date(at).toISOString(), ...(metadata ? { metadata } : {}) };
    const thread = this.thread(cid);
    thread.rows.push(row);
    thread.updated = at;
    // As the routes have it: a visitor's message opens a resolved one, a reply of the team a closed one.
    if (from === 'visitor' && thread.status !== 'closed') thread.status = 'open';
    if (from === 'team' && thread.status === 'closed') thread.status = 'open';
    return row;
  }
  /** Closed by the team, with the line a visitor reads of it. */
  close(cid: string): TicketRow {
    const row = this.write(cid, 'system', 'closed', { kind: 'conversation_closed' });
    this.thread(cid).status = 'closed';
    return row;
  }

  ticket(thread: Thread): VisitorTicket {
    const t = thread.ticket!;
    const last = [...thread.rows].reverse().find((r) => r.from !== 'system');
    return {
      reference: t.reference, subject: t.subject, state: ticketState(thread.status, !last ? null : last.from === 'visitor' ? 'visitor' : 'team'),
      conversation_id: thread.id, created_at: t.created, updated_at: new Date(thread.updated).toISOString(),
      unread: thread.rows.filter((r) => (r.from === 'team' || r.from === 'ai') && Date.parse(r.at) > thread.readTo).length,
    };
  }
  form() {
    return ticketForm(this.setting, { words: this.words, attachments: this.attachments, departments: this.departments, known: this.known });
  }
  list(): VisitorTicketsAnswer {
    const tickets = this.threads.filter((t) => t.ticket).sort((a, b) => b.updated - a.updated).map((t) => this.ticket(t));
    const closed = this.live()?.ticket ? 'busy' : this.hidden ? 'hidden' : null;
    return { tickets, form: closed ? null : this.form(), closed };
  }

  private post(body: Dict): ApiAnswer {
    this.posts.push(body);
    const hash = JSON.stringify([body.answers, body.source, body.follow_up_of ?? null]);
    const sent = this.threads.find((t) => t.ticket?.key === body.client_ticket_id);
    if (sent) {
      return sent.ticket!.hash === hash ? { body: { ticket: this.ticket(sent), text: this.setting.done, continued: false, replayed: true } } : { status: 409, body: { error: 'ticket_key_reused' } };
    }
    if (this.hidden) return { status: 403, body: { error: 'offline_capture_disabled', code: 'offline_capture_disabled' } };
    const live = this.live();
    if (live?.ticket) return { status: 409, body: { error: 'ticket_open', ticket: this.ticket(live) } };
    if (this.consent && body.privacy_consent !== true) return { status: 400, body: { error: 'privacy_consent_required', field: 'privacy' } };
    if (body.follow_up_of) {
      const of = this.threads.find((t) => t.id === body.follow_up_of);
      if (!of?.ticket || of.status !== 'closed') return { status: 403, body: { error: 'CONVERSATION_ACCESS_DENIED', code: 'CONVERSATION_ACCESS_DENIED' } };
    }
    const form = this.form();
    const read = readTicketAnswers(form, body.answers, { today: '2026-12-27', hasEmail: this.known.email, hasPhone: this.known.phone });
    if (read.ok === false) return body.revision !== form.revision ? { status: 409, body: { error: 'form_changed', form } } : { status: 400, body: { error: read.error, field: read.field, form: true } };
    const thread = live ?? this.seed(this.id('conv'), []);
    this.write(thread.id, 'visitor', ticketBody(read.value));
    thread.ticket = {
      reference: `TTTT-TTTT-${String(this.threads.length + 1).repeat(4)}`, subject: read.value.subject, created: new Date(this.clock).toISOString(),
      key: String(body.client_ticket_id), hash, ...(body.follow_up_of ? { follows: String(body.follow_up_of) } : {}),
    };
    if (read.value.email) this.known = { ...this.known, email: true };
    return { body: { ticket: this.ticket(thread), text: this.setting.done, continued: !!live } };
  }

  private rows(thread: Thread) {
    return thread.rows.map((r) => ({
      id: r.id, text: r.body, time: r.at, metadata: r.metadata ?? {}, seen_at: null, reply_to_message_id: null,
      role: r.from === 'visitor' ? 'visitor' : r.from === 'system' ? 'system' : 'agent',
      sender_type: r.from === 'visitor' ? 'contact' : r.from === 'team' ? 'agent' : r.from,
    }));
  }
  /** What the realtime channel carries of `row`. */
  frame(cid: string, row: TicketRow) {
    return { id: row.id, conversation_id: cid, body: row.body, sender_type: row.from === 'visitor' ? 'contact' : row.from === 'team' ? 'agent' : row.from, created_at: row.at, metadata: row.metadata ?? {} };
  }

  private chat(url: URL, init?: RequestInit): ApiAnswer | undefined {
    const at = url.pathname.split('/api/widget/')[1];
    const cid = url.searchParams.get('conversation_id');
    const body = init?.body ? JSON.parse(String(init.body)) as Dict : {};
    if (at === 'history') {
      const thread = this.thread(cid!);
      if (!thread) return { status: 403, body: { code: 'CONVERSATION_ACCESS_DENIED' } };
      const asked = url.searchParams.get('ticket') === '1' && !this.disabled && thread.ticket;
      return { body: { messages: this.rows(thread), with_team: true, ...(asked ? { ticket: this.ticket(thread) } : {}) } };
    }
    if (at === 'poll') {
      const thread = cid ? this.thread(cid) : this.live();
      return { body: thread ? { status: thread.status, messages: this.rows(thread), conversation_id: thread.id, with_team: true } : { status: 'unknown', messages: [], conversation_id: null } };
    }
    if (/^conversations\/[^/]+\/read$/.test(at)) { this.thread(at.split('/')[1]).readTo = this.clock; return { body: { ok: true } }; }
    if (at === 'conversations') {
      return { body: { conversations: [...this.threads].sort((a, b) => b.updated - a.updated).map((t) => ({
        id: t.id, status: t.status, preview: t.rows.at(-1)?.body ?? '', unreadCount: 0, unreadReplies: t.ticket ? this.ticket(t).unread : 0, outbound: false,
        updatedAt: new Date(t.updated).toISOString(), lastMessageAt: new Date(t.updated).toISOString(), hasVisitorMessage: true, endedAt: t.status === 'closed' ? new Date(t.updated).toISOString() : null,
      })) } };
    }
    if (at === 'message') {
      const given = body.conversation_id ? this.thread(String(body.conversation_id)) : this.live();
      if (given?.ticket && given.status === 'closed' && body.tickets && !this.disabled) {
        return { status: 409, body: { error: 'ticket_closed', code: 'ticket_closed', ticket: this.ticket(given) } };
      }
      const thread = given && given.status !== 'closed' ? given : this.live() ?? this.seed(this.id('conv'), []);
      const row = this.write(thread.id, 'visitor', String(body.message));
      return { body: { success: true, conversation_id: thread.id, message_id: row.id } };
    }
    if (at === 'offline-messages') {
      // Sent in place of a ticket whose answer was lost: that one, when it was made.
      const sent = body.client_ticket_id ? this.threads.find((t) => t.ticket?.key === body.client_ticket_id) : undefined;
      if (sent) {
        if (sent.rows[0].body !== body.message) this.write(sent.id, 'visitor', String(body.message));
        return { body: { ok: true, captured: true, conversation_id: sent.id, message_id: sent.rows.at(-1)!.id, transitioning: false, continued: true } };
      }
      const thread = body.client_message_id ? this.live() ?? this.seed(this.id('conv'), []) : this.seed(this.id('conv'), []);
      this.write(thread.id, 'visitor', String(body.message));
      return { body: { success: true, conversation_id: thread.id } };
    }
    return undefined;
  }

  /** `api` of the harness's boot(). */
  answer = (u: string, init?: RequestInit): ApiAnswer | Promise<ApiAnswer> | undefined => {
    const url = new URL(u);
    if (url.pathname !== '/api/widget/tickets') return this.chat(url, init);
    if (init?.method !== 'POST') this.reads += 1;
    const forced = this.next.shift();
    if (forced && forced !== 'lost') { if (init?.method === 'POST') this.posts.push(JSON.parse(String(init.body)) as Dict); return forced; }
    const out: ApiAnswer = this.disabled ? { status: 403, body: { error: 'tickets_disabled', code: 'tickets_disabled' } }
      : init?.method === 'POST' ? this.post(JSON.parse(String(init.body)) as Dict) : { body: this.list() };
    return forced === 'lost' ? Promise.reject(new Error('lost')) : out;
  };
}
