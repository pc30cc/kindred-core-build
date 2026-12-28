/** Widget → Tickets (docs/visitor-widget/P5.md §8): the mode, the form's fields and texts, its preview, and what it is without the plan or the migration. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { widgetTicketsEn as W, widgetTicketsFa, widgetTicketsTr } from '@/i18n/widgetTickets';
import { widgetFormsEn, widgetFormsFa, widgetFormsTr } from '@/i18n/widgetForms';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { clearEffectiveEntitlementsCache } from '@/hooks/useEntitlements';
import { capabilityDescription, capabilityLabel } from '@/lib/capability-i18n';
import { getCapability } from '../../../server/services/billing/capabilityRegistry';
import { DEFAULT_TICKET_FIELDS, TICKET_LIMITS, TICKET_MODES, TICKET_SOURCES } from '../../../shared/visitorTickets';
import { TICKET_WORDS } from '../../../shared/widgetTicketWords';
import { drawnByWidget, fakeServer, open, saved, server, toldToFrame, WS } from './harness';

const toasts = vi.hoisted(() => [] as { title?: string; description?: string }[]);
vi.mock('@/hooks/use-toast', () => ({ toast: (said: object) => { toasts.push(said); }, useToast: () => ({ toast: () => undefined }) }));

vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => `/shop${path}`, useCurrentWorkspace: () => ({ id: WS, slug: 'shop' }) }));

fakeServer();
beforeEach(() => { toasts.length = 0; });

const mode = (one: string) => within(document.querySelector<HTMLElement>(`[data-ticket-mode="${one}"]`)!).getByRole('radio') as HTMLButtonElement;
const chosen = () => TICKET_MODES.filter((one) => mode(one).getAttribute('aria-checked') === 'true');
const field = (name: string) => document.querySelector<HTMLElement>(`[data-ticket-field="${name}"]`)!;
const state = (name: string) => within(field(name)).getByRole('combobox') as HTMLButtonElement;
const text = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const later = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
async function choose(name: string, to: string) {
  fireEvent.keyDown(state(name), { key: 'ArrowDown' });
  const option = await screen.findByRole('option', { name: to });
  await act(async () => { fireEvent.click(option); });
}
/** A stored form with these answers changed. */
const form = (patch: { title?: string; intro?: string; done?: string; fields?: Partial<typeof DEFAULT_TICKET_FIELDS> } = {}) =>
  ({ title: '', intro: '', done: '', ...patch, fields: { ...DEFAULT_TICKET_FIELDS, ...patch.fields } });

describe('how visitors open a ticket', () => {
  it('three ways, each with what a visitor sees; off is the first one, and a choice is saved at once', async () => {
    await open();
    expect(chosen()).toEqual(['off']);
    for (const one of TICKET_MODES) {
      const says = document.getElementById(mode(one).getAttribute('aria-describedby')!)!.textContent;
      expect(says).toBe(W.mode[`${one}Hint`]);
      expect(screen.getByRole('radio', { name: W.mode[one] })).toBe(mode(one));
    }
    await act(async () => { fireEvent.click(mode('prefer')); });
    expect(saved()).toEqual([{ ticket_mode: 'prefer' }]);
    expect(server.settings.ticket_mode).toBe('prefer');
    expect(chosen()).toEqual(['prefer']);
    await act(async () => { fireEvent.click(mode('off')); });
    expect(saved().at(-1)).toEqual({ ticket_mode: 'off' });
  });

  it('a refused choice goes back and says why, in the case of the missing migration too', async () => {
    await open();
    server.migrated = false;
    await act(async () => { fireEvent.click(mode('both')); });
    expect(toasts.at(-1)?.description).toBe(W.errors.tickets_migration_required);
    expect(chosen()).toEqual(['off']);
  });

  it('says what the rest of the widget makes of it, only while tickets are on', async () => {
    const T = en.widgetPage.tabs;
    const notes: [Record<string, unknown>, string | null][] = [
      [{}, null],
      [{ ticket_mode: 'off', chat_enabled: false }, null],
      [{ chat_enabled: false }, W.notes.chatOff.replace('{{tab}}', T.behavior)],
      [{ offline_mode: 'hide_widget' }, W.notes.awayHidden.replace('{{tab}}', T.availability)],
      [{ offline_mode: 'show_offline_message' }, W.notes.awayMessage.replace('{{tab}}', T.availability)],
    ];
    const settings = server.settings;
    for (const [patch, says] of notes) {
      server.settings = { ...settings, ticket_mode: 'both', ...patch };
      const view = await open();
      expect(view.container.querySelector('[data-tickets-note]')?.textContent ?? null).toBe(says);
      view.unmount();
    }
  });
});

describe('what the form asks', () => {
  it('each field as it is stored, the description always; a change saves the whole form with the rest kept', async () => {
    server.settings.ticket_form = form({ title: 'Ask us', fields: { phone: 'optional' } });
    await open();
    const S = widgetFormsEn.states;
    expect(Object.fromEntries(Object.keys(DEFAULT_TICKET_FIELDS).map((name) => [name, state(name).textContent]))).toEqual({
      subject: S.required, department: S.optional, name: S.optional, email: S.required, phone: S.optional, attachment: S.optional,
    });
    expect(within(field('description')).queryByRole('combobox')).toBeNull();
    expect(field('description').textContent).toContain(W.fields.always);
    // In the order the visitor is asked.
    expect([...document.querySelectorAll('[data-ticket-field]')].map((el) => el.getAttribute('data-ticket-field'))).toEqual(['subject', 'department', 'description', 'name', 'email', 'phone', 'attachment']);

    await choose('email', S.hidden);
    expect(saved()).toEqual([{ ticket_form: form({ title: 'Ask us', fields: { phone: 'optional', email: 'hidden' } }) }]);
    expect(state('email').textContent).toBe(S.hidden);
    expect(field('email').textContent).toContain(W.fields.hints.emailHidden);
  });

  it('says what a state leads to: no subject, too few departments, no files', async () => {
    server.settings.ticket_form = form({ fields: { subject: 'hidden' } });
    const view = await open();
    expect(field('subject').textContent).toContain(W.fields.hints.subjectHidden);
    expect(field('department').textContent).not.toContain(W.fields.hints.departmentFew);
    expect(field('attachment').textContent).toContain(W.fields.hints.attachment);
    view.unmount();
    server.departments = [{ id: 'd1', name: 'Sales' }];
    server.settings.attachments_enabled = false;
    await open();
    expect(field('department').textContent).toContain(W.fields.hints.departmentFew);
    expect(field('attachment').textContent).toContain(W.fields.hints.attachmentOff);
  });
});

describe('the workspace’s own texts', () => {
  it('saved once the typing pauses, as one form; each says its length and what is read without it', async () => {
    await open({ language: 'fa' });
    const title = text(W.texts.heading);
    const says = document.getElementById(title.getAttribute('aria-describedby')!)!;
    expect(says.textContent).toContain(W.texts.fallback.replace('{{word}}', TICKET_WORDS.fa.create));
    expect(says.textContent).toContain(`0/${TICKET_LIMITS.title}`);
    expect(title.maxLength).toBe(TICKET_LIMITS.title);
    fireEvent.change(title, { target: { value: 'Need ' } });
    fireEvent.change(title, { target: { value: 'Need help? ' } });
    // Spaces stay while it is typed: the server tidies them.
    expect(title.value).toBe('Need help? ');
    fireEvent.change(text(W.texts.done), { target: { value: 'Thank you.' } });
    expect(saved()).toEqual([]);
    await later(700);
    expect(saved()).toEqual([{ ticket_form: { ...form(), title: 'Need help? ', done: 'Thank you.' } }]);
    expect(server.settings.ticket_form).toEqual(form({ title: 'Need help?', done: 'Thank you.' }));
    expect(says.textContent).toContain(`11/${TICKET_LIMITS.title}`);
    expect(document.querySelector('[data-tickets-done]')!.textContent).toBe('Thank you.');
  });

  it('a state chosen while a text waits to be saved takes that text along', async () => {
    await open();
    fireEvent.change(text(W.texts.intro), { target: { value: 'We answer in a day.' } });
    await choose('phone', widgetFormsEn.states.required);
    await later(700);
    expect(server.settings.ticket_form).toEqual(form({ intro: 'We answer in a day.', fields: { phone: 'required' } }));
    expect(saved()).toHaveLength(1);
  });

  it('lead to their translations, once there is a text and a second language to translate it to', async () => {
    const link = () => document.querySelector('[data-translate-link]');
    const view = await open();
    expect(link()).toBeNull();
    fireEvent.change(text(W.texts.done), { target: { value: 'Thank you.' } });
    await waitFor(() => expect(link()).toHaveAttribute('href', '/shop/translations?kind=widget_ticket_form'));
    await later(700);
    view.unmount();
    server.languages = ['en'];
    server.requests = [];
    await open();
    await waitFor(() => expect(server.requests.some((r) => r.url.includes('/content-translations/'))).toBe(true));
    await later(0);
    expect(link()).toBeNull();
  });

  it('warns about a text that asks for a password or a card', async () => {
    await open();
    expect(document.querySelector('[data-sensitive-note]')).toBeNull();
    fireEvent.change(text(W.texts.intro), { target: { value: 'Write your password here' } });
    expect(document.querySelector('[data-ticket-text="intro"] [data-sensitive-note]')!.textContent).toBe(widgetFormsEn.notes.sensitive);
  });
});

describe('the preview', () => {
  it('is the form of a visitor nobody knows, drawn by the shipped module, with the button of a ticket', async () => {
    server.settings.ticket_form = form({ title: 'Ask us', intro: 'We answer in a day.', fields: { phone: 'required', name: 'hidden' } });
    await open();
    const host = await drawnByWidget({}, await toldToFrame());
    const words = TICKET_WORDS.en;
    expect(host.textContent).toContain('Ask us');
    expect(host.textContent).toContain('We answer in a day.');
    for (const label of [words.subject, words.department, words.description, words.email, words.phone, words.attachment]) expect(host.textContent).toContain(label);
    expect([...host.querySelectorAll('label, legend')].some((el) => el.textContent!.startsWith(words.name))).toBe(false);
    expect(host.textContent).toContain('Support');
    expect([...host.querySelectorAll('button')].some((button) => button.textContent === words.send)).toBe(true);
    // Once it was sent, in the platform's words while the workspace has none of its own.
    expect(document.querySelector('[data-tickets-done]')!.textContent).toBe(words.done);
  });

  it('speaks the widget’s language, and asks for no file and no department where there is none', async () => {
    server.departments = [];
    server.settings.attachments_enabled = false;
    await open({ language: 'fa' });
    const host = await drawnByWidget({ locale: 'fa', intl: 'fa-IR', dir: 'rtl' }, await toldToFrame());
    expect(host.textContent).toContain(TICKET_WORDS.fa.subject);
    expect(host.textContent).not.toContain(TICKET_WORDS.fa.department);
    expect(host.textContent).not.toContain(TICKET_WORDS.fa.attachment);
    expect([...host.querySelectorAll('button')].some((button) => button.textContent === TICKET_WORDS.fa.send)).toBe(true);
    expect(document.querySelector('[data-tickets-done]')!.getAttribute('lang')).toMatch(/^fa/);
  });
});

describe('what it says plainly', () => {
  const facts = () => document.querySelector('[data-tickets-facts]')!;
  it('one conversation of the inbox, closed after the workspace’s own time, without a mail of its own', async () => {
    await open();
    expect(facts().textContent).toContain(W.facts.inbox);
    expect(facts().textContent).toContain(W.facts.one);
    expect(facts().textContent).toContain(W.facts.close.replace('{{count}}', '24'));
    expect(facts().textContent).toContain(W.facts.mail.replace('{{name}}', en.widgetPage.behavior.visitorReplyEmail));
    expect(within(facts() as HTMLElement).getByRole('link').getAttribute('href')).toMatch(/\/widget\?tab=behavior$/);
  });

  it('straight to the team and not to the AI, said only where there is one', async () => {
    const view = await open();
    expect(facts().textContent).toContain(W.facts.ai);
    view.unmount();
    clearEffectiveEntitlementsCache();
    server.ai = false;
    await open();
    expect(facts().textContent).not.toContain(W.facts.ai);
  });

  it('with the workspace’s own hours, one of them, and while the platform closes nothing', async () => {
    server.settings.inactivity_close_hours = 1;
    const view = await open();
    expect(facts().textContent).toContain(W.facts.close_one.replace('{{count}}', '1'));
    view.unmount();
    server.closing.inactivity_close_enabled = false;
    await open();
    expect(facts().textContent).toContain(W.facts.closeOff);
  });
});

describe('without the plan', () => {
  beforeEach(() => { server.planned = false; });

  it('everything is there to read, nothing can be changed but turning tickets off', async () => {
    server.settings.ticket_mode = 'both';
    server.settings.ticket_form = form({ title: 'Ask us' });
    await open();
    expect(document.querySelector('[data-plan-read-only="widget_tickets"]')!.textContent).toContain(capabilityLabel('widget_tickets', 'en'));
    expect(document.querySelector('[data-tickets-locked]')!.textContent).toBe(`${W.notes.locked} ${W.notes.lockedOff}`);
    expect(chosen()).toEqual(['both']);
    expect(TICKET_MODES.map((one) => mode(one).disabled)).toEqual([false, true, true]);
    for (const name of Object.keys(DEFAULT_TICKET_FIELDS)) expect(state(name).disabled, name).toBe(true);
    for (const label of [W.texts.heading, W.texts.intro, W.texts.done]) expect(text(label).disabled, label).toBe(true);
    expect(text(W.texts.heading).value).toBe('Ask us');
    await act(async () => { fireEvent.click(mode('off')); });
    expect(server.settings.ticket_mode).toBe('off');
    expect(server.settings.ticket_form).toEqual(form({ title: 'Ask us' }));
    expect(document.querySelector('[data-tickets-locked]')!.textContent).toBe(W.notes.locked);
    expect(toasts).toEqual([]);
  });
});

describe('before the migration', () => {
  it('says that it is on its way, with nothing to change', async () => {
    server.settings = { workspace_id: WS, chat_enabled: true };
    await open();
    expect(document.querySelector('[data-tickets-updating]')!.textContent).toBe(W.updating);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(server.requests.map((r) => r.url).filter((url) => !url.includes('/widget-settings/'))).toEqual([]);
  });
});

describe('the words', () => {
  const leaves = (value: unknown, path = ''): [string, string][] => (typeof value === 'string' ? [[path, value]] : Object.entries(value as object).flatMap(([key, child]) => leaves(child, `${path}.${key}`)));
  const holes = (value: unknown) => leaves(value).map(([path, said]) => [path, (said.match(/\{\{\w+\}\}/g) ?? []).sort().join()]);

  it('the same keys and placeholders in every language, no brand, and one for every mode, field and source', () => {
    for (const words of [widgetTicketsFa, widgetTicketsTr]) expect(holes(words)).toEqual(holes(W));
    for (const words of [W, widgetTicketsFa, widgetTicketsTr]) {
      expect(leaves(words).filter(([, said]) => !said.trim() || /respok|webyar|وب\s?یار/i.test(said))).toEqual([]);
      expect(Object.keys(words.fields.names).sort()).toEqual([...Object.keys(DEFAULT_TICKET_FIELDS), 'description'].sort());
      expect(Object.keys(words.inbox.sources).sort()).toEqual([...TICKET_SOURCES].sort());
    }
  });

  it('in each language the section is in that language, and the plan editor sends to the tab by its name', async () => {
    for (const [locale, words, forms, all] of [['en', W, widgetFormsEn, en], ['fa', widgetTicketsFa, widgetFormsFa, fa], ['tr', widgetTicketsTr, widgetFormsTr, tr]] as const) {
      const view = await open({ locale });
      expect(screen.getByRole('radio', { name: words.mode.prefer })).toBeTruthy();
      expect(state('email').textContent).toBe(forms.states.required);
      expect(view.container.textContent).not.toMatch(/widgetTickets\.|widgetForms\.|\{\{/);
      view.unmount();
      expect(capabilityDescription('widget_tickets', locale, getCapability('widget_tickets')!.description)).toContain(all.widgetPage.tabs.tickets);
    }
  });
});
