/**
 * The preview (ModulePreview): its document, run with the widget's shipped
 * files, draws what it is told, sends nothing, and says so when it cannot;
 * and the words of the forms' screens in the panel's languages.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';
import { act, screen } from '@testing-library/react';
import { widgetFormsEn, widgetFormsFa, widgetFormsTr } from '@/i18n/widgetForms';
import { ModulePreview } from '@/features/widgetForms/ModulePreview';
import { PREVIEW_SOURCE, previewDocument, type PreviewLook } from '@/features/widgetForms/previewDocument';
import { draftPublicForm } from '@/features/widgetForms/formDraft';
import { FORM_FIELD_TYPES, FORM_PROBLEMS } from '../../../../shared/widgetForms';
import { FORM_WORDS } from '../../../../shared/widgetFormWords';
import { aForm, show, fakeServer } from './harness';

fakeServer();
const look: PreviewLook = { templateId: 'default', accent: '#0B7D6C', locale: 'en', intl: 'en-US', dir: 'ltr' };
const frames: JSDOM[] = [];
afterEach(() => { for (const one of frames.splice(0)) one.window.close(); });

/** The frame as a browser would run it, over public/; `missing` answers 404. */
async function run(options: { missing?: RegExp; look?: Partial<PreviewLook>; accent?: string } = {}) {
  const asked: string[] = [];
  class Files extends ResourceLoader {
    fetch(url: string) {
      const { pathname } = new URL(url);
      asked.push(pathname);
      const file = resolve(process.cwd(), `public${pathname}`);
      return (options.missing?.test(pathname) || !existsSync(file) ? Promise.reject(new Error('404')) : Promise.resolve(readFileSync(file))) as ReturnType<ResourceLoader['fetch']>;
    }
  }
  const said: { state: string }[] = [];
  const dom = new JSDOM(previewDocument({ ...look, ...options.look }), {
    url: 'https://panel.example/', runScripts: 'dangerously', resources: new Files(), virtualConsole: new VirtualConsole(),
    beforeParse: (window) => {
      Object.assign(window, { fetch: async () => { throw new Error('no manifest here'); } });
      // Its parent is itself in a document of its own: what it says is heard here.
      window.addEventListener('message', (e: MessageEvent) => { if ((e.data as { state?: string }).state) said.push(e.data as { state: string }); });
    },
  });
  frames.push(dom);
  await vi.waitFor(() => expect(said.map((s) => s.state)).toContain('ready'), 5000);
  const draw = async (what: unknown) => {
    said.length = 0;
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window as unknown as Window, data: { source: PREVIEW_SOURCE, draw: what } }));
    await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
    return said[0].state;
  };
  return { document: dom.window.document, asked, draw };
}

const form = (document = aForm().document) => ({ form: draftPublicForm('x', document, 'chat', { attachments: true, departments: [] }), words: FORM_WORDS.en, actions: { submit: FORM_WORDS.en.send } });

describe('the preview', () => {
  it('draws the form with the shipped module, keeps what was tried out while it is edited, and sends nothing', async () => {
    const page = await run();
    expect(await page.draw(form())).toBe('drawn');
    expect(page.document.body.textContent).toContain('Order number');
    const input = page.document.querySelector<HTMLInputElement>('#host input')!;
    input.value = 'A-12';
    input.dispatchEvent(new page.document.defaultView!.Event('input', { bubbles: true }));
    const edited = aForm().document;
    edited.fields[0] = { ...edited.fields[0], label: 'Order no.' };
    await page.draw(form(edited));
    expect(page.document.body.textContent).toContain('Order no.');
    expect(page.document.querySelector<HTMLInputElement>('#host input')!.value).toBe('A-12');
    expect(page.asked.filter((path) => !path.startsWith('/widget/'))).toEqual([]);
  });

  it('says so when the module did not load', async () => {
    const page = await run({ missing: /runtime-form\.js/ });
    expect(await page.draw(form())).toBe('missing');
  });

  it('a workspace’s colour cannot leave its place in the document', () => {
    const html = previewDocument({ ...look, accent: 'red}</style><script>alert(1)</script>', templateId: '</script><script>alert(2)</script>' });
    expect(html).not.toContain('<script>alert');
  });

  it('the panel says that there is no preview instead of an empty box', async () => {
    show(<ModulePreview look={look} draw={form()} />);
    const frame = document.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    const tell = (state: string, source: unknown) => act(async () => { window.dispatchEvent(new MessageEvent('message', { source: source as Window, data: { source: PREVIEW_SOURCE, state, height: 10 } })); });
    await tell('missing', window);
    expect(screen.queryByText(widgetFormsEn.preview.missing)).toBeNull();
    await tell('missing', frame.contentWindow);
    expect(screen.getByText(widgetFormsEn.preview.missing)).toBeTruthy();
  });
});

describe('the words', () => {
  const leaves = (value: unknown, path = ''): [string, string][] => (typeof value === 'string' ? [[path, value]] : Object.entries(value as object).flatMap(([key, child]) => leaves(child, `${path}.${key}`)));
  const holes = (value: unknown) => leaves(value).map(([path, text]) => [path, (text.match(/\{\{\w+\}\}/g) ?? []).sort().join()]);

  it('the same keys and placeholders in every language, no brand, and one for every field type and problem', () => {
    for (const words of [widgetFormsFa, widgetFormsTr]) expect(holes(words)).toEqual(holes(widgetFormsEn));
    for (const words of [widgetFormsEn, widgetFormsFa, widgetFormsTr]) {
      expect(leaves(words).filter(([, text]) => !text.trim() || /respok|webyar|وب\s?یار/i.test(text))).toEqual([]);
      expect(Object.keys(words.types).sort()).toEqual([...FORM_FIELD_TYPES].sort());
      expect(Object.keys(words.problems).sort()).toEqual([...FORM_PROBLEMS].sort());
    }
  });
});
