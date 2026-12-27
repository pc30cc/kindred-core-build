/** The preview (FlowPreview): the widget's shipped flow module in the frame, answered by the panel; nothing is asked or sent. */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { widgetFlowsEn as W } from '@/i18n/widgetFlows';
import { FlowPreview } from '@/features/widgetFlows/FlowPreview';
import { previewRun, pressed, type PreviewAct, type PreviewWorld } from '@/features/widgetFlows/previewRun';
import { PREVIEW_SOURCE, previewDocument, type PreviewLook } from '@/features/widgetForms/previewDocument';
import { FLOW_WORDS } from '../../../../shared/widgetFlowWords';
import { FORM_WORDS } from '../../../../shared/widgetFormWords';
import { TICKET_WORDS } from '../../../../shared/widgetTicketWords';
import type { FlowAct, FlowDocument } from '../../../../shared/widgetFlows';
import { FORM, WS, aDocument, server, show, fakeServer } from './harness';

fakeServer();
const look: PreviewLook = { templateId: 'default', accent: '#0B7D6C', locale: 'en', intl: 'en-US', dir: 'ltr', module: 'flow' };
const world: PreviewWorld = {
  departments: [], attachments: false, aiAnswers: true, tickets: true, articles: new Set(), images: {},
  forms: new Map([[FORM, { title: '', intro: '', fields: [{ id: 'aaaaaaaa', type: 'short_text', label: 'Order number', state: 'required' }] }]]),
};
const frames: JSDOM[] = [];
afterEach(() => { for (const one of frames.splice(0)) one.window.close(); });

interface Told { state: string; act?: FlowAct; article?: boolean }
/** The frame as a browser would run it, over public/; the panel's half answers each press with the next state. */
async function run(doc: FlowDocument, templateId = 'default') {
  const asked: string[] = [];
  class Files extends ResourceLoader {
    fetch(url: string) {
      const { pathname } = new URL(url);
      asked.push(pathname);
      const file = resolve(process.cwd(), `public${pathname}`);
      return (existsSync(file) ? Promise.resolve(readFileSync(file)) : Promise.reject(new Error('404'))) as ReturnType<ResourceLoader['fetch']>;
    }
  }
  const said: Told[] = [];
  const dom = new JSDOM(previewDocument({ ...look, templateId }), {
    url: 'https://panel.example/', runScripts: 'dangerously', resources: new Files(), virtualConsole: new VirtualConsole(),
    beforeParse: (window) => {
      Object.assign(window, { fetch: async () => { throw new Error('no manifest here'); } });
      window.addEventListener('message', (e: MessageEvent) => { if ((e.data as Told).state) said.push(e.data as Told); });
    },
  });
  frames.push(dom);
  await vi.waitFor(() => expect(said.map((s) => s.state)).toContain('ready'), 5000);
  let acts: PreviewAct[] = [];
  const draw = async (now = doc) => {
    said.length = 0;
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      source: dom.window as unknown as Window, data: { source: PREVIEW_SOURCE, draw: { state: previewRun(now, acts, world)!.state, words: FLOW_WORDS.en, ticket: TICKET_WORDS.en.create, formWords: FORM_WORDS.en } },
    }));
    await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
    return said[0].state;
  };
  const press = async (el: Element | null) => {
    said.length = 0;
    (el as HTMLElement).click();
    await vi.waitFor(() => expect(said.some((s) => s.act)).toBe(true));
    acts = pressed(acts, said.find((s) => s.act)!.act!);
    await draw();
  };
  const { document } = dom.window;
  return { document: document as unknown as Document, asked, draw, press, text: () => document.getElementById('host')!.textContent! };
}

describe('the frame', () => {
  it.each(['default', 't1', 't2'])('draws the flow with the shipped module in %s and walks through it without a request', async (templateId) => {
    const page = await run(aDocument(), templateId);
    expect(await page.draw()).toBe('drawn');
    expect(page.text()).toContain('What is wrong?');
    await page.press(page.document.querySelector('[data-flow-choice="nothin"]'));
    expect(page.text()).toContain('Goodbye.');
    expect(page.asked.filter((path) => !path.startsWith('/widget/'))).toEqual([]);
    // An edit is drawn over the same place.
    const edited = aDocument();
    edited.steps[2].text = 'See you soon.';
    await page.draw(edited);
    expect(page.text()).toContain('See you soon.');
  });

  it('a form step is the form’s own module, and sending it goes on', async () => {
    const page = await run({ v: 1, start: 'formaa', steps: [{ id: 'formaa', type: 'form', text: 'Your order', form_id: FORM, next: 'byeaaa' }, { id: 'byeaaa', type: 'finish', text: 'Thank you.' }] });
    await page.draw();
    const input = page.document.querySelector<HTMLInputElement>('#host input')!;
    expect(page.text()).toContain('Order number');
    input.value = 'A-12';
    input.dispatchEvent(new page.document.defaultView!.Event('input', { bubbles: true }));
    const submit = Array.from(page.document.querySelectorAll<HTMLButtonElement>('#host button')).find((b) => b.textContent === FORM_WORDS.en.send)!;
    await page.press(submit);
    expect(page.text()).toContain('Thank you.');
  });

  it('a ticket step is a button in the widget’s word for a ticket, and pressing it ends the flow', async () => {
    const page = await run({ v: 1, start: 'ticket', steps: [{ id: 'ticket', type: 'ticket', text: 'Tell us more', department_id: '' }] });
    await page.draw();
    const button = page.document.querySelector('[data-flow-ticket]')!;
    expect(button.textContent).toBe(TICKET_WORDS.en.create);
    await page.press(button);
    expect(page.text()).toContain('Tell us more');
    expect(page.document.querySelector('[data-flow-ticket]')).toBeNull();
  });
});

describe('the panel’s half', () => {
  it('answers a press only from its own frame, says where the visitor leaves the flow, and starts again', async () => {
    show(<FlowPreview workspaceId={WS} doc={aDocument()} world={world} languages={['en', 'fa']} language="en" />);
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    const frame = document.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame.closest('[data-module-preview]')!.getAttribute('data-module-preview')).toBe('flow');
    const before = server.requests.length;
    const tell = (told: object, source: unknown) => act(async () => { window.dispatchEvent(new MessageEvent('message', { source: source as Window, data: { source: PREVIEW_SOURCE, state: 'drawn', height: 10, ...told } })); });
    const note = () => document.querySelector('[data-preview-note]')?.textContent;
    await tell({ act: { do: 'choose', choice: 'sizeaa' } }, window);
    expect(note()).toBeUndefined();
    await tell({ act: { do: 'choose', choice: 'sizeaa' } }, frame.contentWindow);
    expect(note()).toBe(W.preview.human);
    await act(async () => { fireEvent.click(document.querySelector('[data-preview-restart]')!); });
    expect(note()).toBeUndefined();
    await tell({ article: true }, frame.contentWindow);
    expect(note()).toBe(W.preview.article);
    expect(server.requests.slice(before).filter((r) => r.method !== 'GET')).toEqual([]);
  });

  it('gives a ticket step the button’s word in the language shown, and says where the ticket goes', async () => {
    const doc: FlowDocument = { v: 1, start: 'ticket', steps: [{ id: 'ticket', type: 'ticket', text: '', department_id: '' }] };
    show(<FlowPreview workspaceId={WS} doc={doc} world={world} languages={['en', 'fa']} language="fa" />);
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    const { contentWindow } = document.querySelector('iframe')!;
    const post = vi.spyOn(contentWindow!, 'postMessage').mockImplementation(() => undefined);
    const tell = (told: object) => act(async () => { window.dispatchEvent(new MessageEvent('message', { source: contentWindow, data: { source: PREVIEW_SOURCE, state: 'drawn', height: 10, ...told } })); });
    const note = () => document.querySelector('[data-preview-note]')?.textContent;
    await tell({ state: 'ready' });
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect((post.mock.lastCall![0] as { draw: object }).draw).toMatchObject({ ticket: TICKET_WORDS.fa.create, words: { back: FLOW_WORDS.fa.back } });
    expect(note()).toBe(W.preview.ticket);
    await tell({ act: { do: 'ticket' } });
    expect(note()).toBe(W.preview.ticketSent);
  });
});
