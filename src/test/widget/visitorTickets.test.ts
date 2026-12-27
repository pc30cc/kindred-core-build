// @vitest-environment node
/**
 * Visitor tickets, the rules without the database (shared/visitorTickets.ts;
 * docs/visitor-widget/P5.md): the workspace's setting, the form a visitor is
 * asked, their answers, the reference and the state they read.
 */
import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  cleanTicketForm, DEFAULT_TICKET_FIELDS, readTicketAnswers, readTicketForm, TICKET_FIELD_IDS, TICKET_REFERENCE, ticketBody, ticketForm, ticketMode, ticketReference,
  ticketState, type TicketFormContext,
} from '../../../shared/visitorTickets';
import { FORM_ITEM_ID } from '../../../shared/widgetForms';
import { TICKET_WORDS } from '../../../shared/widgetTicketWords';

const SALES = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TECH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FILE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const context = (over: Partial<TicketFormContext> = {}): TicketFormContext => ({
  words: TICKET_WORDS.en, attachments: true, departments: [{ id: SALES, label: 'Sales' }, { id: TECH, label: 'Technical' }],
  known: { name: false, email: false, phone: false }, ...over,
});
const form = (stored: unknown = {}, over: Partial<TicketFormContext> = {}) => ticketForm(readTicketForm(stored), context(over));
const asked = (...args: Parameters<typeof form>) => form(...args).fields.map((f) => `${f.id}${f.required ? '!' : ''}`);
const ANSWER = { today: '2026-12-27', hasEmail: false, hasPhone: false };

describe('the setting', () => {
  it('{} is the default, and what is saved is tidy and whole', () => {
    expect(cleanTicketForm({})).toEqual({ ok: true, value: { title: '', intro: '', done: '', fields: DEFAULT_TICKET_FIELDS } });
    expect(cleanTicketForm({ title: '  Tell \n us ', intro: 'a\r\n\r\n\r\n\r\nb', done: null, fields: { phone: 'required' } }))
      .toEqual({ ok: true, value: { title: 'Tell us', intro: 'a\n\nb', done: '', fields: { ...DEFAULT_TICKET_FIELDS, phone: 'required' } } });
  });

  it.each([
    [[], 'invalid', ''], [null, 'invalid', ''], [{ html: 'x' }, 'invalid', 'html'], [{ title: 5 }, 'invalid', 'title'], [{ title: 'a'.repeat(81) }, 'too_long', 'title'],
    [{ intro: 'a'.repeat(100_000) }, 'too_long', 'intro'], [{ fields: [] }, 'invalid', 'fields'], [{ fields: { description: 'hidden' } }, 'invalid', 'fields.description'],
    [{ fields: { email: 'maybe' } }, 'invalid', 'fields.email'],
  ])('refuses %j', (input, problem, at) => {
    expect(cleanTicketForm(input)).toEqual({ ok: false, problem, at });
  });

  it('reads whatever the row holds', () => {
    for (const stored of [null, 'x', [], { fields: 7 }, { fields: { email: 'maybe' }, title: 9 }]) expect(readTicketForm(stored)).toEqual({ title: '', intro: '', done: '', fields: DEFAULT_TICKET_FIELDS });
  });

  it('is off without the plan, with the chat off, and before the column exists', () => {
    const on = { widget_tickets: true };
    expect(ticketMode(on, { ticket_mode: 'prefer' })).toBe('prefer');
    expect(ticketMode(on, { ticket_mode: 'both', chat_enabled: true })).toBe('both');
    for (const [features, settings] of [[{ widget_tickets: false }, { ticket_mode: 'both' }], [null, { ticket_mode: 'both' }], [on, null], [on, {}], [on, { ticket_mode: 'x' }], [on, { ticket_mode: 'both', chat_enabled: false }]] as const) {
      expect(ticketMode(features, settings)).toBe('off');
    }
  });
});

describe('the form', () => {
  it('asks by default for a subject, a description and an e-mail, in one order, with ids the forms module takes', () => {
    expect(asked()).toEqual(['subject!', 'department', 'description!', 'contactname', 'contactemail!', 'attachment']);
    for (const id of Object.values(TICKET_FIELD_IDS)) expect(id).toMatch(FORM_ITEM_ID);
    expect(form().title).toBe('Create a ticket');
  });

  it('leaves out what is known, what cannot be chosen and what cannot be sent', () => {
    expect(asked({}, { known: { name: true, email: true, phone: true }, departments: [{ id: SALES, label: 'Sales' }], attachments: false })).toEqual(['subject!', 'description!']);
    expect(asked({ fields: { subject: 'hidden', phone: 'required', department: 'required' } })).toEqual(['department!', 'description!', 'contactname', 'contactemail!', 'contactphone!', 'attachment']);
  });

  it('has another revision once it asks something else, not once it is said in other words', () => {
    const one = form().revision;
    expect(form({}, { words: TICKET_WORDS.fa, departments: [{ id: SALES, label: 'فروش' }, { id: TECH, label: 'فنی' }] }).revision).toBe(one);
    expect(form({ title: 'Other', intro: 'Words' }).revision).toBe(one);
    const others = [form({ fields: { subject: 'optional' } }), form({ fields: { phone: 'optional' } }), form({}, { departments: [{ id: TECH, label: 'x' }, { id: SALES, label: 'y' }] })].map((f) => f.revision);
    expect(new Set([one, ...others]).size).toBe(4);
    expect(one).toBeLessThan(2 ** 32);
  });

  it('says the owner\'s own words, in the visitor\'s language where they were translated', () => {
    const own = form({ title: 'Tell us', intro: 'We read all of them.' }, { text: (field, original) => (field === 'title' ? 'Bize yazın' : original) });
    expect([own.title, own.intro]).toEqual(['Bize yazın', 'We read all of them.']);
  });
});

describe('the answers', () => {
  const full = { subject: ' Broken   parcel ', department: TECH, description: 'It came open.\nTwice.', contactname: 'A', contactemail: 'A@Example.test', attachment: FILE };

  it('are read by the forms\' own rule', () => {
    const read = readTicketAnswers(form(), full, ANSWER);
    expect(read).toMatchObject({ ok: true, value: { subject: 'Broken parcel', description: 'It came open.\nTwice.', departmentId: TECH, name: 'A', phone: null, attachmentId: FILE } });
    expect(readTicketAnswers(form(), { ...full, department: FILE }, ANSWER)).toMatchObject({ ok: false, field: 'department' });
    expect(readTicketAnswers(form(), { ...full, contactemail: 'nobody' }, ANSWER)).toMatchObject({ ok: false, field: 'contactemail' });
    expect(readTicketAnswers(form(), { ...full, description: '  ' }, ANSWER)).toEqual({ ok: false, error: 'field_required', field: 'description' });
  });

  it('without a subject its first line is one', () => {
    const bare = form({ fields: { subject: 'optional' } });
    const subjectOf = (description: string) => {
      const read = readTicketAnswers(bare, { ...full, subject: '', description }, ANSWER);
      return read.ok === true ? read.value.subject : read;
    };
    expect(subjectOf('\n\n  It came   open.\nTwice.')).toBe('It came open.');
    const long = subjectOf('word '.repeat(60)) as string;
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(80);
  });

  it('read as one plain message everywhere', () => {
    expect(ticketBody({ subject: 'Broken parcel', description: 'It came open.' })).toBe('Broken parcel\n\nIt came open.');
    expect(ticketBody({ subject: 'Hello', description: 'Hello' })).toBe('Hello');
  });
});

describe('the reference', () => {
  it('is random, readable aloud, and never the same twice here', () => {
    const many = Array.from({ length: 2000 }, () => ticketReference(randomBytes(12)));
    expect(many.filter((r) => !TICKET_REFERENCE.test(r))).toEqual([]);
    expect(new Set(many).size).toBe(many.length);
    expect(many.join('')).not.toMatch(/[01ILOU]/);
    expect(() => ticketReference(randomBytes(11))).toThrow();
  });
});

describe('the state', () => {
  it('is the conversation\'s, and whose turn it is', () => {
    expect([ticketState('open', 'visitor'), ticketState('open', null), ticketState('open', 'team'), ticketState('pending', 'visitor'), ticketState('resolved', 'visitor'), ticketState('closed', 'team')])
      .toEqual(['waiting_for_team', 'waiting_for_team', 'waiting_for_you', 'waiting_for_you', 'resolved', 'closed']);
  });
});
