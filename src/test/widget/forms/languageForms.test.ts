/**
 * A visitor who changes the widget's language with a form open
 * (docs/visitor-widget/P3A.md §5.4), with the SHIPPED runtime.js and
 * runtime-form.js: the questions and the platform's words come in the new
 * language, what was entered stays, and the answers say which language the
 * form was sent in.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, type Dict, type Harness } from '../coreFeaturesHarness';
import { chatPackOf } from '../../../../shared/visitorLanguagePack';
import { visitorLanguage } from '../../../../shared/visitorLanguages';
import { FORM_WORDS } from '../../../../shared/widgetFormWords';
import type { PublicForm } from '../../../../shared/widgetForms';
import { chatPackScript, readPack } from '../../../../scripts/build/widgetLocales.mjs';

beforeEach(() => { resetWindow(); });
afterEach(() => { vi.restoreAllMocks(); });

const pack = readPack('de') as Parameters<typeof chatPackOf>[0] & Record<string, Record<string, string>>;
const german = visitorLanguage('de')!;
const FORM = (id: string, label: string): PublicForm => ({
  id, revision: 2, title: '', intro: '',
  fields: [{ id: 'company', type: 'short_text', label, required: true }, { id: 'day', type: 'date', label: 'd', required: false }],
});
const language = (id: string) => {
  const { dir, intl } = visitorLanguage(id)!;
  return { id, dir, intl, options: ['fa', 'de'].map((o) => { const l = visitorLanguage(o)!; return { id: l.id, name: l.name, dir: l.dir }; }), packUrl: `https://cdn.test/widget/runtime-i18n-${id}.12345678.js`, styleUrl: 'https://cdn.test/widget/runtime-lang.12345678.css' };
};
const configIn = (id: string, prechat: boolean): Dict => ({
  enabled: true, locale: id, language: language(id), availability: { state: 'online', labels: {} },
  forms: { words: id === 'fa' ? FORM_WORDS.fa : pack.form, styleUrl: 'x.css', ...(prechat ? { prechat: FORM('f1', id === 'fa' ? 'نام شرکت' : 'Firma') } : {}) },
});
const styled = async (h: Harness) => { await flush(20); h.shadow.querySelectorAll('link').forEach((l) => l.dispatchEvent(new Event('load'))); await flush(10); };
const input = (h: Harness) => h.q<HTMLInputElement>('[data-gs-form] [id$="-company"]')!;
const change = async (h: Harness) => { h.runtime.__test.language!.pick('de'); await flush(40); await new Promise((r) => setTimeout(r, 80)); await flush(20); };
const start = (over: Dict, prechat: boolean, history: Record<string, Array<Record<string, unknown>>> = {}) => {
  const asked: string[] = [];
  const h = boot({
    renderer: 'default', history, conversations: Object.keys(history).map((id) => ({ id })),
    pack: () => chatPackScript('de', chatPackOf(pack, german)),
    identity: prechat ? { identity_state: 'anonymous', contact: null, prechat: { ask_email: true, require_email: true, timing: 'always' } } : undefined,
    config: { ...configIn('fa', prechat), modules: { lang: 'https://cdn.test/widget/runtime-lang.12345678.js' }, ...over },
    api: (u) => {
      if (u.includes('/api/widget/config?')) return { body: configIn(new URL(u).searchParams.get('ui_language')!, prechat) };
      if (!u.includes('/api/widget/forms/f1?')) return undefined;
      asked.push(new URL(u).searchParams.get('locale')!);
      return { body: { form: FORM('f1', asked.at(-1) === 'fa' ? 'نام شرکت' : 'Firma'), submission: null } };
    },
  });
  return { h, asked };
};

it('the pre-chat\'s own fields speak the new language, their answers kept and sent with it', async () => {
  const { h } = start({}, true);
  await styled(h); // home, with the language selector
  h.runtime.setTab('chat');
  await styled(h);
  expect(h.q('[data-gs-form] label')!.textContent).toBe('نام شرکت');
  expect(h.q<HTMLElement>('[data-gs-form] .gs-form')!.dir).toBe('rtl');
  typeInto(input(h), 'Niloofar');
  await change(h);
  expect(h.q('[data-gs-form] label')!.textContent).toBe('Firma');
  expect(h.q('[data-gs-form]')!.textContent).toContain(pack.form.month);
  expect(h.q<HTMLElement>('[data-gs-form] .gs-form')!.dir).toBe('ltr');
  expect([...h.q<HTMLSelectElement>('[data-gs-form] select')!.options].map((o) => o.textContent)).toContain('Januar');
  expect(input(h).value).toBe('Niloofar');
  typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'a@example.com');
  click(h.q('[data-prechat-submit]'));
  await flush(20);
  const [post] = h.posts.filter((p) => p.url.endsWith('/identity/prechat'));
  expect(post.body.form).toMatchObject({ locale: 'de', answers: { company: 'Niloofar' } });
});

it('a form in a thread is asked for again in the new language, and keeps its node and its answers', async () => {
  const request = { id: 'm1', sender: 'agent', body: 'x', created_at: '2026-12-20T10:00:00Z', metadata: { kind: 'form_request', v: 1, form_id: 'f1' } };
  const { h, asked } = start({}, false, { c1: [request] });
  await styled(h); // home, with the language selector
  h.runtime.setTab('chat');
  h.runtime.__test.openConversation('c1');
  await styled(h);
  typeInto(input(h), 'Niloofar');
  await change(h);
  expect(asked).toEqual(['fa', 'de']);
  expect(h.q('[data-gs-form="chat"] label')!.textContent).toBe('Firma');
  expect([...h.shadow.querySelectorAll('[data-gs-form] button')].map((b) => b.textContent)).toContain(pack.form.send);
  expect(input(h).value).toBe('Niloofar');
});
