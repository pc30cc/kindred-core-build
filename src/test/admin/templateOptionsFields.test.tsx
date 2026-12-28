/**
 * Template 1's bottom menu label choice (src/components/app/widget/TemplateOptionsFields.tsx),
 * and the on/off options of issue #340 (Template 2's rating after a chat, the
 * transcript by email) with Template 1's pre-chat form.
 * Only the floating dock (`vb`) draws the label modes; the other bars keep
 * their own labels (presentation-t1.css scopes `.nv-both/.nv-icon/.nv-text`
 * to `.vb`), so with another style the field offers only what changes the
 * widget, says why, and shows a saved dock-only mode as what is drawn.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import { TemplateOptionsFields, type TopicBooking } from '@/components/app/widget/TemplateOptionsFields';
import { drawableTemplateOptions, templateOptionsSavable } from '@/components/app/widget/topicDraft';
import en from '@/i18n/locales/en';
import { CHAT_TEMPLATE_TOPIC_CONTACT, type ChatTemplateOptions } from '../../../shared/chatTemplateCatalog';

// The transcript by email / the away email step as they come back once
// visitor email is switched on (shared/visitorEmail.ts; off since 2026-10-21,
// checked as such in src/test/widget/visitorEmailSwitch.test.ts).
vi.mock('../../../shared/visitorEmail.js', () => ({ VISITOR_EMAIL_FEATURES_ENABLED: true, VISITOR_EMAIL_TEMPLATE_OPTIONS: ['transcriptEmail'] }));

beforeAll(() => {
  // What Radix's Select asks of a browser.
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

async function mount(value: ChatTemplateOptions, inherited: ChatTemplateOptions = {}) {
  render(
    <I18nProvider initialLocale="en">
      <TemplateOptionsFields templateId="t1" value={value} inherited={inherited} onChange={() => {}} idPrefix="x" />
    </I18nProvider>,
  );
  await waitFor(() => expect(document.getElementById('x-nav-mode')).not.toBeNull());
  return {
    mode: () => document.getElementById('x-nav-mode')!.textContent,
    hint: () => document.querySelector('[data-nav-mode-hint]'),
  };
}

describe('TemplateOptionsFields: bottom menu labels', () => {
  it('the floating dock offers every label mode', async () => {
    const f = await mount({ navStyle: 'vb', navMode: 'text' });
    expect(f.mode()).toBe('Labels only');
    expect(f.hint()).toBeNull();
  });

  it('another style shows a dock-only mode as its own labels, and says the choices are the dock\'s', async () => {
    const f = await mount({ navMode: 'text' }, { navStyle: 'vc' });
    expect(f.mode()).toBe('As this style draws them');
    expect(f.hint()!.textContent).toBe('The other label choices are for the Floating dock style only.');
  });

  it('"No menu" still applies to every style', async () => {
    expect((await mount({ navStyle: 'va', navMode: 'none' })).mode()).toBe('No menu');
  });
});

describe('TemplateOptionsFields: the after-chat options and the pre-chat form', () => {
  async function render2(templateId: string, value: ChatTemplateOptions, inherited: ChatTemplateOptions = {}, allowReset = false) {
    const changes: ChatTemplateOptions[] = [];
    render(
      <I18nProvider initialLocale="en">
        <TemplateOptionsFields templateId={templateId} value={value} inherited={inherited} allowReset={allowReset} onChange={(v) => changes.push(v)} idPrefix="y" />
      </I18nProvider>,
    );
    await waitFor(() => expect(document.querySelector(`[data-tpl-options="${templateId}"]`)).not.toBeNull());
    return changes;
  }
  const toggle = (key: string) => document.querySelector(`[data-tpl-toggle="${key}"] [role="switch"]`) as HTMLButtonElement | null;

  it('Template 2: the rating and the transcript switches, on unless a level turned them off', async () => {
    const changes = await render2('t2', {}, { csat: false });
    expect(toggle('csat')!.getAttribute('aria-checked')).toBe('false');
    expect(toggle('transcriptEmail')!.getAttribute('aria-checked')).toBe('true');
    expect(document.body.textContent).toContain('When a conversation ends (an operator closes it, the visitor ends it, or it closes after a quiet period), the visitor is asked to rate it.');
    expect(document.getElementById('y-prechat-mode')).toBeNull();
    fireEvent.click(toggle('csat')!);
    fireEvent.click(toggle('transcriptEmail')!);
    expect(changes).toEqual([{ csat: true }, { transcriptEmail: false }]);
  });

  it('Template 1: the rating and transcript switches and the pre-chat form', async () => {
    await render2('t1', {});
    expect(toggle('csat')!.getAttribute('aria-checked')).toBe('true');
    expect(toggle('transcriptEmail')).not.toBeNull();
    expect(document.getElementById('y-prechat-mode')!.textContent).toBe('Every question on one card');
  });

  it('a value this level sets can be handed back to the level above', async () => {
    const changes = await render2('t2', { csat: false, transcriptEmail: true }, {}, true);
    const reset = document.querySelector('[data-tpl-toggle="csat"] button:not([role="switch"])') as HTMLButtonElement;
    expect(reset.textContent).toBe('Use the default');
    fireEvent.click(reset);
    expect(changes).toEqual([{ transcriptEmail: true }]);
  });

  it('default and intl: the rating (on), the place in the queue (off) and quick topics, no menu or form choice', async () => {
    for (const id of ['default', 'intl']) {
      const changes = await render2(id, {});
      expect(Array.from(document.querySelectorAll('[data-tpl-toggle]')).map((el) => el.getAttribute('data-tpl-toggle'))).toEqual(['csat', 'queuePlace']);
      expect(toggle('csat')!.getAttribute('aria-checked')).toBe('true');
      expect(toggle('queuePlace')!.getAttribute('aria-checked')).toBe('false');
      expect(document.body.textContent).toContain('Quick topics');
      expect(document.getElementById('y-prechat-mode')).toBeNull();
      expect(document.getElementById('y-nav-mode')).toBeNull();
      fireEvent.click(toggle('csat')!);
      fireEvent.click(toggle('queuePlace')!);
      expect(changes).toEqual([{ csat: false }, { queuePlace: true }]);
      cleanup();
    }
  });
});

describe('TemplateOptionsFields: what a topic does', () => {
  function Live({ start, seen, locale, ...rest }: { start: ChatTemplateOptions; seen: ChatTemplateOptions[]; locale?: string; templateId?: string; booking?: TopicBooking | 'each' | null }) {
    const [value, setValue] = useState(start);
    return <TemplateOptionsFields templateId="default" value={value} onChange={(v) => { seen.push(v); setValue(v); }} idPrefix="z" visitorLocale={locale} bookingField={<i data-booking-field />} {...rest} />;
  }
  async function live(start: ChatTemplateOptions, locale?: string, rest: { templateId?: string; booking?: TopicBooking | 'each' | null } = {}) {
    const seen: ChatTemplateOptions[] = [];
    render(<I18nProvider initialLocale="en" initialTranslations={en}><Live start={start} seen={seen} locale={locale} {...rest} /></I18nProvider>);
    await waitFor(() => expect(document.querySelector('[data-topic-row="0"]')).not.toBeNull());
    return seen;
  }

  it('a plain topic has no page, no second label and no note', async () => {
    await live({ topics: [{ label: 'Prices', icon: 'card' }] });
    expect(screen.getByRole('combobox', { name: 'What topic 1 does' }).textContent).toBe('Starts a conversation');
    expect(screen.queryByLabelText('Page address of topic 1')).toBeNull();
    expect(screen.queryByLabelText('Label of topic 1 when it is not available')).toBeNull();
    expect(document.querySelector('[data-topic-note]')).toBeNull();
  });

  it('one that asks the AI says what visitors read while the AI does not answer: its label, else the widget\'s in the visitors\' language', async () => {
    const seen = await live({ topics: [{ label: 'Try it', icon: 'chat', kind: 'ai' }] }, 'fa');
    expect(document.querySelector('[data-topic-note]')!.textContent).toContain(`“${CHAT_TEMPLATE_TOPIC_CONTACT.fa}”`);
    fireEvent.change(screen.getByLabelText('Label of topic 1 when it is not available'), { target: { value: 'Talk to us' } });
    expect(document.querySelector('[data-topic-note]')!.textContent).toContain('“Talk to us”');
    expect(seen.at(-1)).toEqual({ topics: [{ label: 'Try it', icon: 'chat', kind: 'ai', fallback: 'Talk to us' }] });
  });

  it('one with a page: a missing address is said, a wrong one is marked, a right one is quiet', async () => {
    const seen = await live({ topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link' }] });
    const url = () => screen.getByLabelText('Page address of topic 1') as HTMLInputElement;
    expect(document.querySelector('[data-topic-note]')!.textContent).toContain('Without a page');
    expect(url().getAttribute('aria-invalid')).toBeNull();
    fireEvent.change(url(), { target: { value: 'http://example.com' } });
    expect(url().getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(url().getAttribute('aria-describedby')!)!.textContent).toBe('Give a full address that starts with https://, at most 300 characters.');
    expect(templateOptionsSavable(seen.at(-1))).toBe(false);
    fireEvent.change(url(), { target: { value: 'https://example.com/book' } });
    expect(url().getAttribute('aria-invalid')).toBeNull();
    expect(document.querySelector('[data-topic-note]')).toBeNull();
    expect(templateOptionsSavable(seen.at(-1))).toBe(true);
  });

  const DEPT = { id: '33333333-3333-4333-8333-333333333333', name: 'Sales' };
  const actions = async (n = 1) => {
    fireEvent.keyDown(screen.getByRole('combobox', { name: `What topic ${n} does` }), { key: 'Enter' });
    return (await screen.findAllByRole('option')).map((el) => el.textContent);
  };
  const note = () => document.querySelector('[data-topic-note]')?.textContent;

  it('booking a time is offered where the server has it; picked, it asks for no page and shows the link\'s field once', async () => {
    const seen = await live({ topics: [{ label: 'Visit us', icon: 'clock' }] }, 'en', { booking: { url: null, departments: [] } });
    expect(document.querySelector('[data-booking-field]')).toBeNull();
    expect(await actions()).toEqual(['Starts a conversation', 'Asks the AI assistant', 'Opens a page', 'Books a time']);
    fireEvent.click(screen.getByRole('option', { name: 'Books a time' }));
    expect(seen.at(-1)).toEqual({ topics: [{ label: 'Visit us', icon: 'clock', kind: 'link', booking: true }] });
    expect(screen.queryByLabelText('Page address of topic 1')).toBeNull();
    expect(document.querySelectorAll('[data-booking-field]')).toHaveLength(1);
    expect(note()).toContain('starts a conversation with your team');
    expect(templateOptionsSavable(seen.at(-1))).toBe(true);
    cleanup();
    await live({ topics: [{ label: 'Visit us', icon: 'clock' }] });
    expect(await actions()).not.toContain('Books a time');
  });

  it('with a link it says where it goes; without one the department its conversation is for can be chosen', async () => {
    const topics = [{ label: 'Book', icon: 'clock', kind: 'link', booking: true, departmentId: DEPT.id }] as ChatTemplateOptions['topics'];
    await live({ topics }, 'en', { booking: { url: 'https://example.com/book', departments: [DEPT] } });
    expect(note()).toBe('Opens example.com in a new tab.');
    expect(screen.queryByRole('combobox', { name: 'Department for topic 1' })).toBeNull();
    cleanup();
    const seen = await live({ topics }, 'en', { booking: { url: null, departments: [DEPT] } });
    expect(note()).toContain('starts a conversation with Sales');
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Department for topic 1' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: 'No particular department' }));
    expect(seen.at(-1)!.topics![0].departmentId).toBeUndefined();
    expect(note()).toContain('with your team');
    cleanup();
    // The department is gone: none is shown as chosen.
    await live({ topics }, 'en', { booking: { url: null, departments: [{ id: 'x', name: 'Other' }] } });
    expect(screen.getByRole('combobox', { name: 'Department for topic 1' }).textContent).toBe('No particular department');
  });

  it('Super Admin\'s defaults: each workspace\'s own link, no department, and no topics on a home nobody asked for', async () => {
    await live({ topics: [{ label: 'Book', icon: 'clock', kind: 'link', booking: true }] }, 'en', { booking: 'each', templateId: 't1' });
    expect(note()).toContain('Opens the booking link of each workspace');
    expect(screen.queryByRole('combobox', { name: 'Department for topic 1' })).toBeNull();
    expect(document.querySelector('[data-tpl-toggle="homeTopics"]')).toBeNull();
  });

  it('Template 1\'s topics on the home: off, turned on by hand, and only once there is a topic', async () => {
    const homeTopics = () => document.querySelector<HTMLButtonElement>('[data-tpl-toggle="homeTopics"] [role="switch"]');
    const seen = await live({ topics: [{ label: 'Prices', icon: 'card' }] }, 'en', { templateId: 't1' });
    expect(homeTopics()!.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(homeTopics()!);
    expect(seen.at(-1)).toEqual({ topics: [{ label: 'Prices', icon: 'card' }], homeTopics: true });
    cleanup();
    render(<I18nProvider initialLocale="en" initialTranslations={en}><Live start={{}} seen={[]} templateId="t1-intl" /></I18nProvider>);
    expect(homeTopics()!.disabled).toBe(true);
    expect(document.querySelector('[data-tpl-toggle="homeTopics"]')!.textContent).toContain(en.widgetCatalog.options.homeTopicsNone);
    cleanup();
    await live({ topics: [{ label: 'Prices', icon: 'card' }] }, 'en', { templateId: 't2' });
    expect(homeTopics()).toBeNull();
  });

  it('an address being typed leaves the preview\'s chips where they are (without the address)', () => {
    const typed = { csat: true, topics: [{ label: 'A', icon: 'card' }, { label: 'B', icon: 'clock', kind: 'link', url: 'https:/' }] };
    expect(drawableTemplateOptions(typed).topics).toEqual([{ label: 'A', icon: 'card' }, { label: 'B', icon: 'clock', kind: 'link', url: '' }]);
    const fine = { topics: [{ label: 'A', icon: 'card' }] };
    expect(drawableTemplateOptions(fine)).toBe(fine);
  });
});
