/**
 * A visitor who changes the widget's language inside a guided flow
 * (docs/visitor-widget/P3B.md §6), with the SHIPPED runtime.js and
 * runtime-flow.js: the steps and the platform's words come in the new
 * language, from the same place, and the next act names it.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, type Dict } from '../coreFeaturesHarness';
import { chatPackOf } from '../../../../shared/visitorLanguagePack';
import { visitorLanguage } from '../../../../shared/visitorLanguages';
import { FLOW_WORDS } from '../../../../shared/widgetFlowWords';
import { chatPackScript, readPack } from '../../../../scripts/build/widgetLocales.mjs';
import { FLOW, FlowServer } from './flowServer';

beforeEach(() => { resetWindow(); });
afterEach(() => { vi.restoreAllMocks(); });

it('speaks the new language from the step the visitor stands on', async () => {
  const pack = readPack('de') as Parameters<typeof chatPackOf>[0] & Record<string, Record<string, string>>;
  const options = ['fa', 'de'].map((o) => { const l = visitorLanguage(o)!; return { id: l.id, name: l.name, dir: l.dir }; });
  const configIn = (id: string): Dict => {
    const { dir, intl } = visitorLanguage(id)!;
    return {
      enabled: true, locale: id, availability: { state: 'online', labels: {} },
      language: { id, dir, intl, options, packUrl: `https://cdn.test/widget/runtime-i18n-${id}.12345678.js`, styleUrl: 'https://cdn.test/widget/runtime-lang.css' },
      flows: { ids: [FLOW], words: id === 'fa' ? FLOW_WORDS.fa : pack.flow, styleUrl: 'https://cdn.test/widget/runtime-flow.css' },
    };
  };
  const server = new FlowServer();
  const asked: string[] = [];
  const h = boot({
    renderer: 'default', pack: () => chatPackScript('de', chatPackOf(pack, visitorLanguage('de')!)),
    config: { ...configIn('fa'), modules: { lang: 'https://cdn.test/widget/runtime-lang.12345678.js' } },
    api: (u, init) => {
      if (u.includes('/api/widget/config?')) return { body: configIn(new URL(u).searchParams.get('ui_language')!) };
      if (u.includes('/flows/current')) {
        asked.push(new URL(u).searchParams.get('locale')!);
        const state = server.state();
        return { body: { state: { ...state, blocks: state.blocks.map((b) => ({ ...b, text: `[de] ${b.text}` })) } } };
      }
      return server.answer(u, init);
    },
  });
  const styled = async () => { await flush(20); h.shadow.querySelectorAll('link').forEach((l) => l.dispatchEvent(new Event('load'))); await flush(20); };
  await styled(); // home, with the language selector
  (h.runtime as unknown as { startFlow(id: string): void }).startFlow(FLOW);
  await styled();
  click(h.q('[data-flow-choice="returns"]'));
  await flush(20);
  const flow = h.q('.gs-flow')!;
  expect([flow.dir, flow.lang]).toEqual(['rtl', 'fa']);

  h.runtime.__test.language!.pick('de');
  await flush(40);
  await new Promise((r) => setTimeout(r, 80));
  await flush(20);
  expect(h.q('.gs-flow')).toBe(flow);
  expect([flow.dir, flow.lang, flow.getAttribute('aria-label')]).toEqual(['ltr', 'de', pack.flow.region]);
  expect(asked).toEqual(['de']);
  expect(h.q('[data-flow-current]')!.textContent).toContain('[de] ');
  expect(h.q('[data-flow-do="back"]')!.textContent).toBe(pack.flow.back);
  expect(server.acts).toHaveLength(1);
  click(h.q('[data-flow-do="back"]'));
  await flush(20);
  expect(server.acts[1]).toMatchObject({ do: 'back', step: 1, node: 'reason', locale: 'de' });
});
