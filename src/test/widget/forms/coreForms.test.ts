/**
 * The workspace's own forms in the widget (docs/visitor-widget/P3A.md §5),
 * with the SHIPPED runtime.js, runtime-form.js and the real templates
 * (`intl`, `t1-intl` and `t2-intl` are the same renderers over another skin).
 * The server is the harness's: its answers here are the contract's.
 *
 *  - the extra fields stand in the pre-chat and in the leave-a-message form
 *    of every template, above the privacy line and the button, and go with
 *    it in ONE request; what is missing is said in the form and nothing goes;
 *  - a module or a stylesheet that does not come leaves today's form;
 *  - a retry after a failure carries the same submission id; an answer the
 *    server refuses is said in its field, a form changed meanwhile is drawn
 *    anew with what still fits;
 *  - what was corrected before a retry goes under an id of its own;
 *  - the workspace's fields alone are a pre-chat form too;
 *  - in a thread the newest request of each form is live, in the place of its
 *    message; a repaint keeps the node, the values and the focus; after
 *    sending, the answers may be changed while the server says so;
 *  - a draft without contact details, agreements and files survives a reload.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { boot, click, flush, key, resetWindow, typeInto, type ApiAnswer, type BootOptions, type Dict, type Harness } from '../coreFeaturesHarness';
import { FORM_WORDS } from '../../../../shared/widgetFormWords';
import type { PublicForm } from '../../../../shared/widgetForms';

beforeEach(() => { resetWindow(); sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const W = FORM_WORDS.fa;
const TEMPLATES = ['default', 't1', 't2'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FORM: PublicForm = {
  id: '11111111-1111-4111-8111-111111111111', revision: 3, title: 'چند پرسش کوتاه', intro: '',
  fields: [
    { id: 'company', type: 'short_text', label: 'نام شرکت', required: true, editable: true },
    { id: 'size', type: 'dropdown', label: 'اندازه', required: false, editable: true, options: [{ id: 's', label: 'کوچک' }, { id: 'l', label: 'بزرگ' }] },
    { id: 'mail2', type: 'email', label: 'ایمیل دوم', required: false, contact: true },
    { id: 'news', type: 'agreement', label: 'خبرنامه', required: false, purpose: 'marketing' },
    { id: 'doc', type: 'attachment', label: 'فایل', required: false },
  ],
};
const formsConfig = (over: Dict) => ({ forms: { words: W, styleUrl: 'https://cdn.test/widget/runtime-form.abc.css', ...over }, attachments: { enabled: true, maxSizeMb: 5, allowedMimes: ['image/png'] } });
const identity = (over: Dict = {}, timing = 'always') => ({
  identity_state: 'anonymous', contact: null,
  prechat: { ask_name: false, ask_email: true, ask_phone: false, require_name: false, require_email: true, require_phone: false, timing, ...over },
});
/** The stylesheet's answer (jsdom loads none). */
const styled = async (h: Harness, event = 'load') => {
  await flush(20);
  h.shadow.querySelectorAll('link[data-gs-forms]').forEach((l) => l.dispatchEvent(new Event(event)));
  await flush(10);
};
async function chat(opts: BootOptions, style = 'load') {
  const h = boot(opts);
  await flush(30);
  h.runtime.setTab('chat');
  await flush(30);
  h.runtime.__test.setConnectionState('online');
  await styled(h, style);
  if (style === 'error') await styled(h, 'error'); // the canonical name too
  return h;
}
const form = (h: Harness) => h.q('[data-gs-form] .gs-form');
const input = (h: Harness, id: string) => h.q<HTMLInputElement>(`[data-gs-form] [id$="-${id}"]`)!;
const posts = (h: Harness, end: string) => h.posts.filter((p) => p.url.endsWith(end)).map((p) => p.body);
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const focused = (h: Harness) => h.shadow.activeElement as HTMLElement | null;

describe('in the pre-chat form', () => {
  for (const renderer of TEMPLATES) {
    it(`${renderer}: above the privacy line and the button, checked, and sent in the same request`, async () => {
      const h = await chat({ renderer, config: formsConfig({ prechat: FORM }), identity: identity({ privacy: { text: null, url: null, consent: false } }) });
      const host = h.q('[data-gs-form="prechat"]')!;
      expect(form(h)!.textContent).toContain('نام شرکت');
      expect(before(h.q('.prechat-fields')!, host)).toBe(true);
      expect(before(host, h.q('[data-prechat-privacy]')!)).toBe(true);
      expect(before(host, h.q('[data-prechat-submit]')!)).toBe(true);

      typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
      click(h.q('[data-prechat-submit]'));
      await flush(10);
      expect(posts(h, '/identity/prechat')).toEqual([]);
      expect(input(h, 'company').getAttribute('aria-invalid')).toBe('true');
      expect(form(h)!.textContent).toContain(W.field_required);
      expect(focused(h)).toBe(input(h, 'company'));

      typeInto(input(h, 'company'), 'نیلوفر');
      key(input(h, 'company'), 'Enter');
      await flush(20);
      const [body] = posts(h, '/identity/prechat');
      expect(body.email).toBe('sara@example.com');
      expect(body.form).toEqual({
        id: FORM.id, client_submission_id: expect.stringMatching(UUID), revision: 3, locale: 'fa', answers: { company: 'نیلوفر', news: false },
        asked: ['company', 'size', 'mail2', 'news', 'doc'], sentences: { news: 'خبرنامه' },
      });
      // Taken: the form is gone and nothing of it stays in the browser.
      expect(h.q('[data-gs-form]')).toBeNull();
      expect(sessionStorage.getItem(`gs:form:ws-test:${FORM.id}`)).toBeNull();
    });

    it(`${renderer}: a visitor who is in it stays there when the opened panel gives its focus`, async () => {
      const h = await chat({ renderer, config: formsConfig({ prechat: FORM }), identity: identity() });
      input(h, 'company').focus();
      await new Promise((done) => setTimeout(done, 400)); // (300 ms after the opening, 200 ms after who they are)
      expect(focused(h)).toBe(input(h, 'company'));
    });

    it(`${renderer}: without the module, or without its stylesheet, it is today's form`, async () => {
      for (const how of [{ form: 'fail' as const, style: 'load' }, { form: 'load' as const, style: 'error' }]) {
        resetWindow();
        const h = await chat({ renderer, form: how.form, config: formsConfig({ prechat: FORM }), identity: identity() }, how.style);
        expect(form(h)).toBeNull();
        typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
        click(h.q('[data-prechat-submit]'));
        await flush(20);
        const sent = posts(h, '/identity/prechat');
        expect(sent).toHaveLength(1);
        expect(sent[0]).not.toHaveProperty('form');
        vi.restoreAllMocks();
      }
    });
  }

  it('a failure keeps every answer, and the retry is the same submission', async () => {
    const answers: ApiAnswer[] = [{ status: 503, body: { error: 'x' } }];
    const h = await chat({ renderer: 'default', config: formsConfig({ prechat: FORM }), identity: identity(), api: (u) => (u.endsWith('/identity/prechat') ? answers.shift() : undefined) });
    typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
    typeInto(input(h, 'company'), 'نیلوفر');
    click(h.q('[data-prechat-submit]'));
    await flush(20);
    expect(input(h, 'company').value).toBe('نیلوفر');
    click(h.q('[data-prechat-submit]'));
    await flush(20);
    const ids = posts(h, '/identity/prechat').map((b) => (b.form as Dict).client_submission_id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it('what was corrected before the retry is another submission, beside the workspace\'s own fields too', async () => {
    const h = await chat({ renderer: 'default', config: formsConfig({ prechat: FORM }), identity: identity(), api: (u) => (u.endsWith('/identity/prechat') ? { status: 503, body: {} } : undefined) });
    const send = async () => { click(h.q('[data-prechat-submit]')); await flush(20); };
    typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@exmaple.com');
    typeInto(input(h, 'company'), 'نیلوفر');
    await send();
    typeInto(input(h, 'company'), 'نرگس');
    await send();
    typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
    await send();
    await send();
    const ids = posts(h, '/identity/prechat').map((b) => (b.form as Dict).client_submission_id);
    expect(new Set(ids.slice(0, 3)).size).toBe(3);
    expect(ids[3]).toBe(ids[2]);
  });

  it('nothing of it asked any more (its last question went): the details go on without it', async () => {
    const answers: ApiAnswer[] = [{ status: 409, body: { error: 'form_changed', form: { ...FORM, fields: [] } } }];
    const h = await chat({ renderer: 't2', config: formsConfig({ prechat: FORM }), identity: identity(), api: (u) => (u.endsWith('/identity/prechat') ? answers.shift() : undefined) });
    typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
    typeInto(input(h, 'company'), 'نیلوفر');
    click(h.q('[data-prechat-submit]')); await flush(20);
    expect(h.q('[data-gs-form]')).toBeNull();
    click(h.q('[data-prechat-submit]')); await flush(20);
    expect(posts(h, '/identity/prechat')[1]).not.toHaveProperty('form');
  });

  const NONE = { ask_email: false, require_email: false };
  for (const renderer of TEMPLATES) {
    for (const timing of ['always', 'after_handoff']) {
      it(`${renderer}, ${timing}: asked with the workspace's fields alone, no name, email or phone`, async () => {
        const h = await chat({ renderer, config: formsConfig({ prechat: FORM }), identity: identity(NONE, timing) });
        expect(h.q('[data-prechat]')).toBeNull();
        typeInto(input(h, 'company'), 'نیلوفر');
        click(h.q('[data-prechat-submit]')); await flush(20);
        expect(posts(h, '/identity/prechat')).toEqual([expect.objectContaining({ email: null, form: expect.objectContaining({ answers: { company: 'نیلوفر', news: false } }) })]);
        expect(h.q('[data-gs-form]')).toBeNull();
      });
    }
    it(`${renderer}: never means never, for the workspace's fields too`, async () => {
      const h = await chat({ renderer, config: formsConfig({ prechat: FORM }), identity: identity(NONE, 'never') });
      expect(h.q('[data-gs-form], [data-prechat-submit]')).toBeNull();
    });
  }

  it('the card after a hand-over can be passed by only while no field of the workspace\'s is required', async () => {
    for (const renderer of ['t1', 't2'] as const) {
      for (const fields of [FORM.fields, FORM.fields.slice(1)]) {
        const h = boot({
          renderer, config: formsConfig({ prechat: { ...FORM, fields } }), identity: identity({ require_email: false }, 'after_handoff'), conversations: [{ id: 'c1' }],
          history: { c1: [{ id: 'm1', body: 'سلام', sender: 'operator', sender_name: 'Sara', created_at: new Date().toISOString() }] },
        });
        await flush(20);
        h.runtime.__test.setConnectionState('online');
        h.runtime.__test.openConversation('c1');
        await flush(30);
        expect(h.q('.hc-card [data-gs-form]'), renderer).not.toBeNull();
        expect(!!h.q('[data-prechat-skip]'), renderer).toBe(fields !== FORM.fields);
      }
    }
  });

  it('the stepped pre-chat with the workspace\'s fields alone begins with them', async () => {
    for (const file of ['presentation-t1-x', 'runtime-late']) new Function(readFileSync(resolve(process.cwd(), `public/widget/${file}.js`), 'utf8')).call(window);
    const h = await chat({
      renderer: 't1', identity: identity(NONE), config: { ...formsConfig({ prechat: FORM }), templateOptions: { prechatMode: 'steps' } },
    });
    expect(h.q('[data-prechat-step]')).toBeNull();
    expect(h.q('[data-chat-messages]')!.textContent).not.toMatch(/undefined|ایمیل(?! دوم)/);
    typeInto(input(h, 'company'), 'نیلوفر');
    click([...h.shadow.querySelectorAll('[data-gs-form] button')].find((b) => b.textContent === W.send)!); await flush(20);
    expect(posts(h, '/identity/prechat')).toEqual([expect.objectContaining({ form: expect.objectContaining({ answers: { company: 'نیلوفر', news: false } }) })]);
    expect(h.q('[data-gs-form]')).toBeNull();
    expect(h.q<HTMLElement>('[data-input-bar]')!.style.display).not.toBe('none');
  });

  it('an answer the server refuses is said in its field; a form changed meanwhile is drawn anew with what fits', async () => {
    const changed: PublicForm = { ...FORM, revision: 4, fields: [FORM.fields[0], { id: 'city', type: 'short_text', label: 'شهر', required: true }] };
    const answers: ApiAnswer[] = [{ status: 400, body: { error: 'field_too_long', field: 'company', form: true } }, { status: 409, body: { error: 'form_changed', form: changed } }];
    const h = await chat({ renderer: 't1', config: formsConfig({ prechat: FORM }), identity: identity(), api: (u) => (u.endsWith('/identity/prechat') ? answers.shift() : undefined) });
    typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
    typeInto(input(h, 'company'), 'نیلوفر');
    click(h.q('[data-prechat-submit]'));
    await flush(20);
    expect(form(h)!.textContent).toContain(W.field_too_long);
    click(h.q('[data-prechat-submit]'));
    await flush(20);
    expect(form(h)!.textContent).toContain(W.changed);
    expect(input(h, 'company').value).toBe('نیلوفر');
    typeInto(input(h, 'city'), 'یزد');
    click(h.q('[data-prechat-submit]'));
    await flush(20);
    expect((posts(h, '/identity/prechat').at(-1)!.form as Dict)).toMatchObject({ revision: 4, answers: { company: 'نیلوفر', city: 'یزد' } });
  });

  it('a file is uploaded with the widget\'s own routes, and sending waits for it', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const h = await chat({
      renderer: 'default', config: formsConfig({ prechat: FORM }), identity: identity(),
      api: (u) => (/attachments\/att-1\/upload$/.test(u) ? held.then(() => ({ body: { ok: true } })) : undefined),
    });
    typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
    typeInto(input(h, 'company'), 'نیلوفر');
    const file = h.q<HTMLInputElement>('[data-gs-form] input[type="file"]')!;
    expect(file.accept).toBe('image/png');
    Object.defineProperty(file, 'files', { value: [new File(['x'], 'a.png', { type: 'image/png' })], configurable: true });
    file.dispatchEvent(new Event('change', { bubbles: true }));
    await flush(20);
    expect(posts(h, '/attachments/init')).toEqual([expect.objectContaining({ file_name: 'a.png', mime_type: 'image/png' })]);
    click(h.q('[data-prechat-submit]'));
    await flush(20);
    expect(posts(h, '/identity/prechat')).toEqual([]);
    await new Promise((r) => setTimeout(r, 30)); // the file is read
    release();
    await new Promise((r) => setTimeout(r, 30));
    await flush(20);
    expect((posts(h, '/identity/prechat')[0].form as { answers: Dict }).answers.doc).toBe('att-1');
  });

  it('a draft without contact details and agreements comes back after a reload', async () => {
    const opts: BootOptions = { renderer: 'default', config: formsConfig({ prechat: FORM }), identity: identity() };
    let h = await chat(opts);
    typeInto(input(h, 'company'), 'نیلوفر');
    typeInto(input(h, 'mail2'), 'b@example.com');
    const news = h.q<HTMLInputElement>('[data-gs-form] input[type="checkbox"]')!;
    news.click();
    await new Promise((r) => setTimeout(r, 450));
    expect(JSON.parse(sessionStorage.getItem(`gs:form:ws-test:${FORM.id}`)!)).toEqual({ revision: 3, values: { company: 'نیلوفر' } });
    expect(JSON.stringify({ ...localStorage })).not.toContain('b@example.com');
    vi.restoreAllMocks();
    const kept = { ...sessionStorage };
    resetWindow();
    Object.entries(kept).forEach(([k, v]) => sessionStorage.setItem(k, v));
    h = await chat(opts);
    expect(input(h, 'company').value).toBe('نیلوفر');
    expect(input(h, 'mail2').value).toBe('');
    expect(h.q<HTMLInputElement>('[data-gs-form] input[type="checkbox"]')!.checked).toBe(false);
    expect(form(h)!.textContent).toContain(W.draftBack);
  });

  it('the stepped pre-chat asks it as its last step, and everything goes at once', async () => {
    const answers: ApiAnswer[] = [{ status: 503, body: {} }];
    // The late pack already on the page, as an earlier paint brings it (prechatSteps.test.ts).
    for (const file of ['presentation-t1-x', 'runtime-late']) new Function(readFileSync(resolve(process.cwd(), `public/widget/${file}.js`), 'utf8')).call(window);
    const h = await chat({
      renderer: 't1', identity: identity({ ask_name: true, require_name: true }),
      config: { ...formsConfig({ prechat: FORM }), templateOptions: { prechatMode: 'steps' } },
      api: (u) => (u.endsWith('/identity/prechat') ? answers.shift() : undefined),
    });
    const step = () => h.q<HTMLInputElement>('[data-prechat-step-input]')!;
    expect(h.q('[data-gs-form]')).toBeNull();
    expect(h.q('[data-prechat-step] .prog')!.textContent).toContain('۳');
    typeInto(step(), 'سارا'); key(step(), 'Enter'); await flush(10);
    typeInto(step(), 'sara@example.com'); key(step(), 'Enter');
    await styled(h);
    expect(step()).toBeNull();
    expect(posts(h, '/identity/prechat')).toEqual([]);
    expect(h.q('[data-chat-messages] [data-gs-form="prechat"] .gs-form')).not.toBeNull();
    expect(focused(h)).toBe(input(h, 'company'));
    const send = () => click([...h.shadow.querySelectorAll('[data-gs-form] button')].find((b) => b.textContent === W.send)!);
    send();
    await flush(10);
    expect(posts(h, '/identity/prechat')).toEqual([]);
    typeInto(input(h, 'company'), 'نیلوفر');
    send();
    await flush(20);
    expect(form(h)!.textContent).toContain(W.failed);
    send();
    await flush(20);
    const sent = posts(h, '/identity/prechat');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ name: 'سارا', email: 'sara@example.com', form: { id: FORM.id, answers: { company: 'نیلوفر' } } });
    expect(h.q('[data-gs-form]')).toBeNull();
    expect(h.q<HTMLElement>('[data-input-bar]')!.style.display).not.toBe('none');
  });

  it('nothing is asked for, drawn or loaded where the workspace has no form', async () => {
    const h = await chat({ renderer: 'default', identity: identity() });
    expect(h.q('[data-gs-form], link[data-gs-forms]')).toBeNull();
    expect(h.scripts.some((s) => /runtime-form/.test(s))).toBe(false);
  });
});

describe('in the leave-a-message form', () => {
  const AWAY = { state: 'offline', offline_mode: 'capture_message', labels: {}, next_open_at: null };
  for (const renderer of TEMPLATES) {
    it(`${renderer}: its answers go with the message; a repaint takes nothing`, async () => {
      const h = await chat({
        renderer, late: 'hold', config: { ...formsConfig({ offline: FORM }), availability: AWAY }, identity: identity({}, 'never'),
        api: (u) => (u.endsWith('/api/widget/offline-messages') ? { body: { ok: true, captured: true, conversation_id: 'c-off', transitioning: false } } : undefined),
      });
      const node = h.q('[data-gs-form="offline"]')!;
      expect(before(node, h.q('[data-fb-submit]')!)).toBe(true);
      typeInto(input(h, 'company'), 'نیلوفر');
      input(h, 'company').focus();
      h.runtime.refreshIdentity();
      await flush(20);
      expect(h.q('[data-gs-form="offline"]')).toBe(node);
      expect(focused(h)).toBe(input(h, 'company'));
      typeInto(h.q<HTMLInputElement>('[data-fb="email"]')!, 'sara@example.com');
      typeInto(h.q<HTMLTextAreaElement>('[data-fb="message"]')!, 'سلام');
      click(h.q('[data-fb-submit]'));
      await flush(20);
      expect(posts(h, '/offline-messages')).toEqual([expect.objectContaining({
        message: 'سلام', form: expect.objectContaining({ id: FORM.id, answers: { company: 'نیلوفر', news: false } }),
      })]);
    });
  }

  it('a message corrected before the retry is another submission', async () => {
    const h = await chat({
      renderer: 'default', config: { ...formsConfig({ offline: FORM }), availability: AWAY }, identity: identity({}, 'never'),
      api: (u) => (u.endsWith('/api/widget/offline-messages') ? { status: 503, body: {} } : undefined),
    });
    const send = async () => { click(h.q('[data-fb-submit]')); await flush(20); };
    typeInto(input(h, 'company'), 'نیلوفر');
    typeInto(h.q<HTMLInputElement>('[data-fb="email"]')!, 'sara@example.com');
    typeInto(h.q<HTMLTextAreaElement>('[data-fb="message"]')!, 'سلام');
    await send(); await send();
    typeInto(h.q<HTMLTextAreaElement>('[data-fb="message"]')!, 'سلام، ساعت ۵');
    await send();
    const ids = posts(h, '/offline-messages').map((b) => (b.form as Dict).client_submission_id);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  for (const renderer of ['t1', 't2'] as const) {
    it(`${renderer}: with no details to ask for, the message is taken in the thread, but never past the workspace's own fields`, async () => {
      const away = (config: Dict) => {
        // (A visitor who comes back: the late pack is there before the panel opens.)
        for (const f of [`presentation-${renderer}-x.js`, 'runtime-late.js']) new Function(readFileSync(resolve(process.cwd(), 'public/widget', f), 'utf8')).call(window);
        return chat({ renderer, config: { ...config, availability: AWAY }, identity: identity({ ask_email: false, require_email: false }, 'never') });
      };
      expect((await away({})).q('[data-fb="message"]')).toBeNull();
      const h = await away(formsConfig({ offline: FORM }));
      expect(h.q('[data-fb="message"]')).not.toBeNull();
      expect(input(h, 'company')).not.toBeNull();
    });
  }
});

describe('in a thread', () => {
  const REQUEST = { id: 'm-ask', sender: 'agent', body: 'چند پرسش کوتاه\nنام شرکت', created_at: '2026-12-20T10:00:00Z', metadata: { kind: 'form_request', v: 1, form_id: FORM.id } };
  const ANSWERS = { id: 'm-ans', sender: 'visitor', body: 'نام شرکت: نیلوفر', created_at: '2026-12-20T10:01:00Z', metadata: { kind: 'form_answers', v: 1, submission_id: 'sub-1' } };
  const submission = (over: Dict = {}) => ({ id: 'sub-1', revision: 1, editable: true, answers: [{ field: 'company', type: 'short_text', label: 'نام شرکت', value: 'نیلوفر', text: 'نیلوفر' }], ...over });
  const history: Record<string, Array<Record<string, unknown>>> = {};
  type Answers = { get?: () => ApiAnswer; post?: () => ApiAnswer; patch?: () => ApiAnswer };
  const requests: Array<{ method: string; url: string; body: Dict | null }> = [];
  async function thread(renderer: (typeof TEMPLATES)[number], server: Answers = {}, messages: Array<Record<string, unknown>> = [REQUEST], more: BootOptions = {}) {
    history.c1 = messages;
    requests.length = 0;
    const h = boot({
      renderer, conversations: [{ id: 'c1', hasVisitorMessage: true }], history, config: formsConfig({}), ...more,
      api: (u, init) => {
        if (!u.includes('/api/widget/forms/')) return undefined;
        const method = init?.method || 'GET';
        requests.push({ method, url: u, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (method === 'GET') return server.get ? server.get() : { body: { form: FORM, submission: null } };
        if (method === 'POST') return server.post ? server.post() : { body: { submission: submission(), message_id: 'm-ans' } };
        return server.patch!();
      },
    });
    await flush(30);
    h.runtime.setTab('chat');
    h.runtime.__test.openConversation('c1');
    await flush(20);
    h.runtime.__test.setConnectionState('online');
    await styled(h);
    return h;
  }
  const button = (h: Harness, label: string) => [...h.shadow.querySelectorAll('[data-gs-form] button')].find((b) => b.textContent === label) ?? null;
  const row = (h: Harness, id: string) => h.q(`[data-chat-messages] [data-msg-reply="${id}"]`)?.closest('.msg-row') ?? null;

  for (const renderer of TEMPLATES) {
    it(`${renderer}: in the place of its message, sent once, then the answers and "edit"`, async () => {
      const h = await thread(renderer);
      expect(requests).toEqual([expect.objectContaining({ method: 'GET', url: expect.stringContaining(`/forms/${FORM.id}?`) })]);
      expect(requests[0].url).toContain('conversation_id=c1');
      expect(requests[0].url).toContain('locale=fa');
      const host = h.q('[data-gs-form="chat"]')!;
      expect(row(h, 'm-ask')!.nextSibling).toBe(host);
      expect(row(h, 'm-ask')!.classList.contains('gs-form-asked')).toBe(true);

      // Another message meanwhile: the same node, the same words, the focus.
      typeInto(input(h, 'company'), 'نیلوفر');
      input(h, 'company').focus();
      input(h, 'company').setSelectionRange(2, 2);
      h.emitPoll([{ id: 'm-2', sender: 'agent', body: 'هر وقت آماده بودید', created_at: '2026-12-20T10:00:30Z' }]);
      await flush(20);
      expect(h.shadow.textContent).toContain('هر وقت آماده بودید');
      expect(h.q('[data-gs-form="chat"]')).toBe(host);
      expect(focused(h)).toBe(input(h, 'company'));
      expect(input(h, 'company').selectionStart).toBe(2);

      history.c1 = [REQUEST, { id: 'm-2', sender: 'agent', body: 'هر وقت آماده بودید', created_at: '2026-12-20T10:00:30Z' }, ANSWERS];
      click(button(h, W.send));
      click(button(h, W.sending));
      await flush(30);
      const posted = requests.filter((r) => r.method === 'POST');
      expect(posted).toHaveLength(1);
      expect(posted[0].url).toBe(`https://api.test/api/widget/forms/${FORM.id}/submissions`);
      expect(posted[0].body).toEqual({
        workspace_id: 'ws-test', conversation_id: 'c1', client_submission_id: expect.stringMatching(UUID), revision: 3, locale: 'fa', answers: { company: 'نیلوفر', news: false },
        asked: ['company', 'size', 'mail2', 'news', 'doc'], sentences: { news: 'خبرنامه' },
      });
      expect(form(h)).toBeNull();
      expect(row(h, 'm-ask')!.classList.contains('gs-form-asked')).toBe(false);
      expect(row(h, 'm-ans')!.nextSibling).toBe(h.q('[data-gs-form="chat"]'));
      expect(h.q('[data-gs-form="chat"]')!.textContent).toBe(W.sent + W.edit);
    });
  }

  it('a failed send keeps the form and its answers; the retry carries the same id', async () => {
    const answers: ApiAnswer[] = [{ status: 500, body: { error: 'x' } }, { body: { submission: submission(), message_id: 'm-ans' } }];
    const h = await thread('t2', { post: () => answers.shift()! });
    typeInto(input(h, 'company'), 'نیلوفر');
    click(button(h, W.send)); await flush(20);
    expect(form(h)!.textContent).toContain(W.failed);
    expect(input(h, 'company').value).toBe('نیلوفر');
    click(button(h, W.send)); await flush(20);
    const ids = requests.filter((r) => r.method === 'POST').map((r) => r.body!.client_submission_id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
    expect(h.q('[data-gs-form="chat"]')!.textContent).toContain(W.sent);
  });

  it('answers corrected before the retry go under another id, an edit\'s too', async () => {
    const h = await thread('default', { post: () => ({ status: 500, body: {} }), patch: () => ({ status: 500, body: {} }) });
    typeInto(input(h, 'company'), 'نیلوفر');
    click(button(h, W.send)); await flush(20);
    typeInto(input(h, 'company'), 'نرگس');
    click(button(h, W.send)); await flush(20);
    const [first, second] = requests.filter((r) => r.method === 'POST').map((r) => r.body!.client_submission_id);
    expect(second).not.toBe(first);

    vi.restoreAllMocks(); resetWindow();
    const e = await thread('default', { get: () => ({ body: { form: FORM, submission: submission() } }), patch: () => ({ status: 500, body: {} }) }, [REQUEST, ANSWERS]);
    click(button(e, W.edit)); await styled(e);
    for (const value of ['لاله', 'لاله', 'نرگس']) { typeInto(input(e, 'company'), value); click(button(e, W.save)); await flush(20); }
    const ids = requests.filter((r) => r.method === 'PATCH').map((r) => r.body!.client_edit_id);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('an answer that is emptied is sent as emptied', async () => {
    const answers = [{ field: 'company', type: 'short_text', label: '', value: 'نیلوفر' }, { field: 'size', type: 'dropdown', label: '', value: 's' }];
    const h = await thread('default', { get: () => ({ body: { form: FORM, submission: submission({ answers }) } }), patch: () => ({ body: { submission: submission({ revision: 2 }) } }) }, [REQUEST, ANSWERS]);
    click(button(h, W.edit)); await styled(h);
    const size = h.q<HTMLSelectElement>('[data-gs-form] select')!;
    expect(size.value).toBe('s');
    size.value = ''; size.dispatchEvent(new Event('change', { bubbles: true }));
    click(button(h, W.save)); await flush(20);
    expect(requests.at(-1)!.body!.answers).toEqual({ company: 'نیلوفر', size: null });
  });

  it('two forms wait side by side; answering one leaves the other as it is being filled in', async () => {
    const OTHER: PublicForm = { ...FORM, id: '22222222-2222-4222-8222-222222222222', title: 'دوم', fields: [{ id: 'city', type: 'short_text', label: 'شهر', required: true }] };
    const second = { ...REQUEST, id: 'm-ask2', created_at: '2026-12-20T10:00:10Z', metadata: { ...REQUEST.metadata, form_id: OTHER.id } };
    const h = await thread('t2', { get: () => ({ body: { form: requests.at(-1)!.url.includes(OTHER.id) ? OTHER : FORM, submission: null } }) }, [REQUEST, second]);
    expect(h.shadow.querySelectorAll('[data-gs-form="chat"] .gs-form')).toHaveLength(2);
    expect(row(h, 'm-ask')!.nextSibling).toBe(input(h, 'company').closest('[data-gs-form]'));
    expect(row(h, 'm-ask2')!.nextSibling).toBe(input(h, 'city').closest('[data-gs-form]'));
    typeInto(input(h, 'company'), 'نیلوفر');
    typeInto(input(h, 'city'), 'یزد');
    history.c1 = [REQUEST, second, ANSWERS];
    click([...input(h, 'city').closest('[data-gs-form]')!.querySelectorAll('button')].find((b) => b.textContent === W.send)!); await flush(30);
    expect(requests.filter((r) => r.method === 'POST').map((r) => [r.url.includes(OTHER.id), r.body!.answers])).toEqual([[true, { city: 'یزد' }]]);
    expect(input(h, 'city')).toBeNull();
    expect(input(h, 'company').value).toBe('نیلوفر');
  });

  it('asked again while it is being filled in: the same form goes on, once, at the new place', async () => {
    const h = await thread('default');
    typeInto(input(h, 'company'), 'نیلوفر');
    const node = form(h);
    h.emitPoll([{ ...REQUEST, id: 'm-ask2', created_at: '2026-12-20T10:03:00Z' }]);
    await flush(30);
    expect(h.shadow.querySelectorAll('[data-gs-form]')).toHaveLength(1);
    expect(form(h)).toBe(node);
    expect(input(h, 'company').value).toBe('نیلوفر');
    expect(row(h, 'm-ask2')!.nextSibling).toBe(h.q('[data-gs-form="chat"]'));
    expect(row(h, 'm-ask')!.classList.contains('gs-form-asked')).toBe(false);
  });

  it('a form switched off, or a server that does not know it, reads as its message', async () => {
    const h = await thread('default', { get: () => ({ status: 404, body: { error: 'form_not_found' } }) });
    expect(h.q('[data-gs-form]')).toBeNull();
    expect(row(h, 'm-ask')!.classList.contains('gs-form-asked')).toBe(false);
    expect(row(h, 'm-ask')!.textContent).toContain('نام شرکت');
    vi.restoreAllMocks(); resetWindow();
    const off = await thread('default', { post: () => ({ status: 404, body: { error: 'form_not_found' } }) });
    typeInto(input(off, 'company'), 'نیلوفر');
    click(button(off, W.send)); await flush(20);
    expect(off.q('[data-gs-form="chat"]')!.textContent).toBe(W.gone);
    expect(row(off, 'm-ask')!.classList.contains('gs-form-asked')).toBe(false);
  });

  it('without the module the message stays readable', async () => {
    const h = await thread('t1', {}, [REQUEST], { form: 'fail' });
    expect(h.q('[data-gs-form]')).toBeNull();
    expect(row(h, 'm-ask')!.classList.contains('gs-form-asked')).toBe(false);
  });

  it('an ended conversation asks nothing', async () => {
    await thread('default', {}, [REQUEST, { id: 'm-end', sender: 'system', sender_type: 'system', body: '', created_at: '2026-12-20T11:00:00Z', metadata: { kind: 'conversation_closed' } }]);
    expect(requests).toEqual([]);
  });

  it('a request sent again after its answers is asked again', async () => {
    const again = { ...REQUEST, id: 'm-ask2', created_at: '2026-12-20T10:05:00Z' };
    const h = await thread('default', { get: () => ({ body: { form: FORM, submission: submission() } }) }, [REQUEST, ANSWERS, again]);
    expect(form(h)).not.toBeNull();
    expect(row(h, 'm-ask2')!.nextSibling).toBe(h.q('[data-gs-form="chat"]'));
    expect(row(h, 'm-ask')!.classList.contains('gs-form-asked')).toBe(false);
  });

  it('the answers are changed in place: only what may change, against the revision seen', async () => {
    const patches: ApiAnswer[] = [
      { status: 409, body: { error: 'form_conflict', submission: submission({ revision: 2, answers: [{ field: 'company', type: 'short_text', label: '', value: 'لاله', text: 'لاله' }] }) } },
      { body: { submission: submission({ revision: 3, editable: false }), message_id: 'm-3' } },
    ];
    const h = await thread('default', { get: () => ({ body: { form: FORM, submission: submission() } }), patch: () => patches.shift()! }, [REQUEST, ANSWERS]);
    expect(form(h)).toBeNull();
    click(button(h, W.edit));
    await styled(h);
    expect(input(h, 'company').value).toBe('نیلوفر');
    expect(input(h, 'mail2')).toBeNull();
    // Taken back: the answers as they were.
    click(button(h, W.cancel)); await flush(10);
    expect(form(h)).toBeNull();
    click(button(h, W.edit)); await flush(10);
    typeInto(input(h, 'company'), 'نرگس');
    click(button(h, W.save)); await flush(20);
    // Changed in another tab: those answers, to look at again.
    expect(form(h)!.textContent).toContain(W.changed);
    expect(input(h, 'company').value).toBe('لاله');
    typeInto(input(h, 'company'), 'نرگس');
    click(button(h, W.save)); await flush(20);
    const sent = requests.filter((r) => r.method === 'PATCH');
    expect(sent.map((r) => r.body!.expected_revision)).toEqual([1, 2]);
    expect(sent[1].url).toBe('https://api.test/api/widget/forms/submissions/sub-1');
    expect(sent[1].body).toMatchObject({ client_edit_id: expect.stringMatching(UUID), answers: { company: 'نرگس' }, locale: 'fa' });
    // Not editable any more.
    expect(button(h, W.edit)).toBeNull();
  });

  it('leaving the conversation and coming back keeps what was entered', async () => {
    const h = await thread('default', {}, [REQUEST], { conversations: [{ id: 'c1' }, { id: 'c2' }] });
    history.c2 = [{ id: 'x1', sender: 'agent', body: 'سلام', created_at: '2026-12-20T09:00:00Z' }];
    typeInto(input(h, 'company'), 'نیلوفر');
    h.runtime.__test.openConversation('c2'); await flush(20);
    expect(h.q('[data-gs-form]')).toBeNull();
    h.runtime.__test.openConversation('c1'); await flush(20);
    expect(input(h, 'company').value).toBe('نیلوفر');
  });
});
