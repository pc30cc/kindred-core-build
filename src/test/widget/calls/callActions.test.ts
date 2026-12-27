/**
 * The call center's own calls offered in the chat (docs/visitor-widget/P7.md
 * §7.2, §7.4), with the SHIPPED chat in each template and the SHIPPED call
 * widget on one page (callPage.ts):
 *
 *  - the row above the composer has what the call widget can do right now, and
 *    a press starts it there, inside the click, while the chat makes room;
 *  - while its call runs the chat offers the way back to it, and nothing else;
 *  - with nobody there, or after a call nobody answered, it says so and offers
 *    a callback: the call widget's own form;
 *  - the same for the chat's menu, and for a booking topic without a page;
 *  - one call at a time, whichever widget the other one is in;
 *  - without a call widget of this workspace that may run here there is
 *    nothing at all.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { click, flush, win, type Dict } from '../coreFeaturesHarness';
import { visitorTopics, type ChatTemplateTopic } from '../../../../shared/chatTemplateCatalog';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';
import { CALL_WORDS } from '../../../../shared/widgetCallWords';
import {
  TEMPLATES, aSecond, callServer, callWidget, callWidgetSheets, callsConfig, callsModule, chatPage, fakeEngine, invited, resetPage, speak, speaking, type Page,
  sheets,
} from './callPage';

beforeEach(() => { vi.useRealTimers(); resetPage(); });
afterEach(() => { resetPage(); vi.restoreAllMocks(); });

const NOBODY = { presence: { any_available: false } };
const W = CALL_WORDS.en;
const FORM = { pre_call_form_enabled: true, pre_call_form_schema: [{ id: 'name', type: 'text', label: 'Name', required: true }] };
const labels = (page: Page) => Array.from(page.row()?.querySelectorAll('button') ?? []).map((b) => b.textContent);
const requests = (page: Page, path = '/calls/request') => page.asked.filter((a) => a.what === `POST /api/call-widget${path}`);
const reopen = async (page: Page) => { page.runtime.open(); await flush(5); };

describe.each(TEMPLATES)('%s', (template) => {
  it('offers what the call widget can do; a press starts it there and then, and the way back stands while it runs', async () => {
    const widget = callWidget();
    const page = await chatPage(template, { server: callServer({ state: 'queued' }) });
    const row = page.row()!;
    expect(row.nextElementSibling!.hasAttribute('data-composer-zone'), 'right above the composer').toBe(true);
    expect([row.getAttribute('role'), row.getAttribute('aria-label'), row.dir, row.lang]).toEqual(['group', W.region, 'ltr', 'en']);
    expect(labels(page)).toEqual([W.voice, W.video, W.callback]);
    expect(page.says()).toBe('');

    page.press('video');
    // All of it inside the click: a microphone, a sound or a picker needs that.
    expect([widget.state, widget.open]).toEqual(['loading', true]);
    expect(requests(page).map((r) => r.body!.call_type)).toEqual(['video']);
    expect(page.runtime.isOpen(), 'the chat makes room').toBe(false);

    await flush(10);
    expect(widget.state).toBe('queue_waiting');
    await reopen(page);
    expect(labels(page)).toEqual([W.resume]);
    expect(page.menu(), 'nothing to start while it runs').toEqual([]);
    widget.open = false;
    widget.render();
    page.press('resume');
    expect([widget.state, widget.open, page.runtime.isOpen()]).toEqual(['queue_waiting', true, false]);
    expect(requests(page)).toHaveLength(1);
  });

  it('with nobody there it says so and offers the callback, which is the call widget\'s own form', async () => {
    const widget = callWidget(NOBODY);
    const page = await chatPage(template);
    expect(page.says()).toBe(W.away);
    expect(labels(page)).toEqual([W.callback]);
    page.press('callback');
    expect([widget.state, widget.open, page.runtime.isOpen()]).toEqual(['callback_form', true, false]);
    expect(requests(page, '/callbacks/request'), 'the visitor sends it there').toEqual([]);
  });

  it('a call nobody answered: said, with the callback beside the calls, until one is asked for', async () => {
    const call = { state: 'queued' };
    const widget = callWidget() as ReturnType<typeof callWidget> & { pollOnce(): Promise<void>; submitCallback(): void };
    const page = await chatPage(template, { server: callServer(call) });
    page.press('voice');
    await flush(5);
    await aSecond();
    call.state = 'missed';
    await widget.pollOnce();
    expect(widget.state).toBe('error');
    await aSecond();
    await reopen(page);
    expect(page.says()).toBe(W.missed);
    expect(page.does()).toEqual(['voice', 'video', 'callback']);
    page.press('callback');
    widget.submitCallback();
    await flush(5);
    expect(requests(page, '/callbacks/request')).toHaveLength(1);
    await reopen(page);
    expect(page.says()).toBe('');
  });

  it('the chat\'s menu gets the same, in its order, and nothing it cannot do', async () => {
    const widget = callWidget();
    const page = await chatPage(template);
    expect(page.menu().map((i) => [i.id, i.order, i.label])).toEqual([['voice', 60, W.voice], ['video', 61, W.video], ['callback', 62, W.callback]]);
    for (const item of page.menu()) expect(item.icon).toMatch(/^<svg [^>]*aria-hidden="true">/);
    page.menu().find((i) => i.id === 'callback')!.run();
    expect([widget.state, page.runtime.isOpen()]).toEqual(['callback_form', false]);

    widget.bootstrap.presence = { any_available: false };
    expect(page.menu().map((i) => i.id)).toEqual(['callback']);
    (widget.bootstrap.capabilities as Dict).callback = false;
    expect(page.menu()).toEqual([]);
  });

  it('one call at a time: an invitation is not joined while the call widget has a call, and stays for afterwards', async () => {
    const widget = callWidget() as ReturnType<typeof callWidget> & { cancelCall(): Promise<void> };
    const page = await chatPage(template, { server: callServer({ state: 'queued' }), ...invited() });
    const on = fakeEngine();
    page.press('voice');
    await flush(10);
    await reopen(page);
    const join = () => page.q<HTMLButtonElement>('[data-ci-action="join"][data-ci-id="inv-1"]')!;
    const joined = () => page.fetches.filter((u) => u.includes('/call-invitations/inv-1/join')).length;
    click(join());
    await flush(5);
    expect(joined()).toBe(0);
    expect(page.q('[data-ci-card="inv-1"] .ci-err')!.textContent).toBe(W.oneCall);
    expect(join().disabled).toBe(false);
    expect(page.q('[data-ci-card="inv-1"]')!.className).toContain('ci-status-pending');

    await widget.cancelCall();
    click(join());
    await vi.waitFor(() => expect(page.q('[data-call-surface]')).toBeTruthy(), { timeout: 4000 });
    expect(joined()).toBe(1);
    on.state('connected');
  });

  it('one call at a time: a call begun in the call widget while the chat has one brings that one back', async () => {
    const widget = callWidget();
    const page = await chatPage(template, { ...invited() });
    const on = fakeEngine();
    click(page.q('[data-ci-action="join"][data-ci-id="inv-1"]'));
    await vi.waitFor(() => expect(page.q('[data-call-surface]')).toBeTruthy(), { timeout: 4000 });
    on.state('connected');
    await flush(5);
    expect([page.row(), page.menu()], 'the chat\'s own call has the room').toEqual([null, []]);
    const host = page.q('[data-call-host]')!;
    page.runtime.__test.callSurface({ minimized: true });
    page.runtime.close();
    expect(host.classList.contains('is-mini')).toBe(true);

    widget.open = true;
    widget.startCall('voice');
    expect(requests(page)).toEqual([]);
    expect([widget.state, widget.open]).toEqual(['online_available', false]);
    expect([page.runtime.isOpen(), host.classList.contains('is-mini')]).toEqual([true, false]);
    expect(host.contains(page.shadow.activeElement), 'and the keyboard is in it').toBe(true);
    expect(page.openStates.pop(), 'the loader knows the panel is open').toBe(true);

    // Over: the call widget calls as ever, and the chat offers it again.
    page.runtime.__test.callSurface({ phase: 'idle' });
    expect(page.does()).toEqual(['voice', 'video', 'callback']);
    widget.startCall('voice');
    expect(requests(page)).toHaveLength(1);
  });

  it('one call at a time: the form that was open before the chat\'s call came does not call beside it, and keeps what was written', async () => {
    const widget = callWidget({ config: { ...FORM } }) as ReturnType<typeof callWidget> & { heldCall: Dict | null; submitCall(): void; takeCall(): void };
    const page = await chatPage(template, { server: callServer({ state: 'queued' }), ...invited() });
    const on = fakeEngine();
    page.press('voice');
    callWidgetSheets();
    expect(widget.state).toBe('pre_call_form');
    await reopen(page);
    click(page.q('[data-ci-action="join"][data-ci-id="inv-1"]'));
    await vi.waitFor(() => expect(page.q('[data-call-surface]')).toBeTruthy(), { timeout: 4000 });
    on.state('connected');
    await flush(5);
    page.runtime.close();

    // Back at the form, and sent: by its own button, as the visitor does it.
    widget.open = true;
    widget.formData.name = 'Sam';
    widget.render();
    const form = widget.root.querySelector('form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush(10);
    expect(requests(page)).toEqual([]);
    expect([widget.state, widget.open, page.runtime.isOpen()]).toEqual(['pre_call_form', false, true]);
    expect(page.q('[data-call-surface]')).toBeTruthy();
    // Nor is a call of another page taken over beside it.
    widget.heldCall = { call_id: 'cc-9', session: 'session-9', call_state: 'queued' };
    widget.takeCall();
    expect([widget.state, widget.callId]).toEqual(['pre_call_form', null]);
    widget.heldCall = null;

    // Over: the same form calls, with what was written.
    page.runtime.__test.callSurface({ phase: 'idle' });
    widget.open = true;
    widget.submitCall();
    expect(requests(page).map((r) => [r.body!.call_type, r.body!.visitor_name])).toEqual([['voice', 'Sam']]);
  });
});

// ─── "Book a time" without a page ───

const SALES = '5b0c1f7e-6f0f-4c5a-9b57-0a4d4c1f2a10';
const BOOK: ChatTemplateTopic = { label: 'Book a demo', icon: 'clock', kind: 'link', booking: true, departmentId: SALES, fallback: 'I would like a demo' };
const topics = (callback: boolean, booking: string | null = null) => ({ topics: visitorTopics([BOOK, { label: 'Track my order', icon: 'truck' }], { aiAnswers: false, locale: 'en', booking, callback }), homeTopics: true });
const chips = (page: Page) => Array.from(page.body.querySelectorAll<HTMLElement>('[data-topic]')).map((c) => c.getAttribute('data-topic'));
const chip = (page: Page, label: string) => Array.from(page.body.querySelectorAll<HTMLElement>('[data-topic]')).find((c) => c.getAttribute('data-topic') === label)!;
const sent = (page: Page) => page.posts.filter((p) => p.url === 'chat:sendMessage').map((p) => [p.body.text, p.body.departmentId ?? null]);
const listed = (url: string) => (url.includes('/api/widget/departments/visible')
  ? { body: { mode: 'single', default_department_id: SALES, visible_departments: [{ id: SALES, name: 'Sales', online: true }] } } : undefined);

describe.each(TEMPLATES)('%s: a booking topic without a page', (template) => {
  it('wears its own label while a press asks for a callback, and asks the call widget for one with its department', async () => {
    const widget = callWidget({ departments: { voice: [], video: [], callback: [{ id: SALES, name: 'Sales' }, { id: 'other', name: 'Other' }] } });
    const page = await chatPage(template, { config: { templateOptions: topics(true) }, api: listed });
    expect(chips(page)).toContain('Book a demo');
    expect(chips(page)).not.toContain('I would like a demo');
    click(chip(page, 'Book a demo'));
    expect([widget.state, widget.open, widget.formData.department_id]).toEqual(['callback_form', true, SALES]);
    expect(page.runtime.isOpen()).toBe(false);
    await flush(10);
    expect(sent(page)).toEqual([]);
  });

  it('is the conversation again, in its own words, once there is no callback to be had', async () => {
    const widget = callWidget();
    const page = await chatPage(template, { config: { templateOptions: topics(true) }, api: listed });
    expect(chips(page)).toContain('Book a demo');
    (widget.bootstrap.capabilities as Dict).callback = false;
    // Pressed before the label could change: still the conversation's words.
    const late = chip(page, 'Book a demo');
    await aSecond();
    expect(chips(page)).toContain('I would like a demo');
    expect(chips(page)).not.toContain('Book a demo');
    expect(late.isConnected).toBe(false);
    page.runtime.__test.setConnectionState('online');
    click(chip(page, 'I would like a demo'));
    await flush(20);
    expect(widget.state).toBe('online_available');
    expect(sent(page)).toEqual([['I would like a demo', SALES]]);
  });
});

it('a booking topic pressed in the moment the callback went is sent in the conversation\'s words', async () => {
  const widget = callWidget();
  const page = await chatPage('default', { config: { templateOptions: topics(true) }, api: listed });
  page.runtime.__test.setConnectionState('online');
  (widget.bootstrap.capabilities as Dict).callback = false;
  click(chip(page, 'Book a demo'));
  await flush(20);
  expect(sent(page)).toEqual([['I would like a demo', SALES]]);
});

it('a booking page wins over the callback, and a server without the switch says nothing of it', async () => {
  const open = vi.spyOn(window, 'open').mockImplementation(() => null);
  const widget = callWidget();
  let page = await chatPage('default', { config: { templateOptions: topics(true, 'https://book.example.com/demo') } });
  click(chip(page, 'Book a demo'));
  expect(open).toHaveBeenCalledTimes(1);
  expect(widget.state).toBe('online_available');
  resetPage();
  callWidget();
  page = await chatPage('default', { calls_: null, config: { templateOptions: topics(false) } });
  expect(chips(page)).toEqual(['I would like a demo', 'Track my order']);
});

// ─── Where there is nothing to offer ───

it.each(['t1', 't2'] as const)('the chat\'s menu has the calls whichever of Core\'s parts comes first, in %s', async (template) => {
  for (const first of ['calls', 'controls']) {
    resetPage();
    callWidget();
    const page = await chatPage(template, { coreParts: 'hold' });
    for (const ids of [[first], []]) {
      page.releaseParts(...ids);
      await flush(10);
      sheets(page);
      await flush(20);
    }
    expect(page.q('[data-chat-menu-toggle]'), `${first} first`).toBeTruthy();
  }
});

describe('no action at all', () => {
  const nothing = async (page: Page) => {
    expect([page.row(), page.menu()]).toEqual([null, []]);
    await aSecond();
    expect([page.row(), page.menu()]).toEqual([null, []]);
  };

  it('no call widget on the page', async () => {
    const page = await chatPage('default', { config: { templateOptions: topics(true) } });
    await nothing(page);
    expect(chips(page)).toContain('I would like a demo');
    expect(document.querySelector('#call-center-widget-host'), 'and the chat never puts one there').toBeNull();
    expect(page.scripts.filter((s) => s.includes('/call-widget/'))).toEqual([]);
  });

  it('the call widget of another workspace', async () => {
    const widget = callWidget({ workspace_id: 'ws-other' });
    await nothing(await chatPage('default'));
    expect(Object.prototype.hasOwnProperty.call(widget, 'startCall'), 'and it is left alone').toBe(false);
  });

  it.each(['domain_not_allowed', 'plan_required', 'disabled'])('a call widget its server refused (%s)', async (status) => {
    callWidget({ status });
    await nothing(await chatPage('default'));
  });

  it.each([['a string', 'widget'], ['an object of the page\'s own', { root: {}, bootstrap: { status: 'ok', workspace_id: 'ws-test' } }],
    ['one that throws', { get root() { throw new Error('not yours'); } }]])('something of the page\'s own under that name: %s', async (_name, thing) => {
    win.CallCenterWidget = thing;
    await nothing(await chatPage('default'));
  });

  it('calls off in the workspace: a hidden call widget and no callback', async () => {
    callWidget({ ...NOBODY, config: { offline_behavior: 'hide' } });
    await nothing(await chatPage('default'));
  });

  it('its callback only where it shows one itself', async () => {
    callWidget({ callback_policy: { show_when_online: false } });
    expect((await chatPage('default')).does()).toEqual(['voice', 'video']);
    resetPage();
    callWidget({ capabilities: { voice: false, video: false } });
    const page = await chatPage('default');
    expect(page.does()).toEqual(['callback']);
    expect(page.says(), 'a workspace that takes no calls has nobody away').toBe('');
  });

  it('the feature off: neither asked for, nor in the menu', async () => {
    callWidget();
    const page = await chatPage('default', { calls_: null });
    await nothing(page);
    expect(page.scripts.filter((s) => /runtime-(calls|share)/.test(s))).toEqual([]);
    expect(page.shadow.querySelector('[data-gs-call-style]')).toBeNull();
  });

  it('sharing alone brings no actions', async () => {
    callWidget();
    const page = await chatPage('default', { calls_: callsConfig({ share: true }) });
    await nothing(page);
    expect(page.scripts.filter((s) => /runtime-calls/.test(s))).toEqual([]);
  });
});

// ─── Coming, going, and the keyboard ───

it('a call widget that comes later is offered within a second, and one that goes takes its entries along', async () => {
  const page = await chatPage('default');
  expect(page.row()).toBeNull();
  const widget = callWidget();
  await aSecond();
  expect(page.does()).toEqual(['voice', 'video', 'callback']);
  delete win.CallCenterWidget;
  await aSecond();
  expect([page.row(), page.menu()]).toEqual([null, []]);
  expect(['startCall', 'submitCall', 'takeCall'].filter((name) => Object.prototype.hasOwnProperty.call(widget, name)), 'and it is as it was').toEqual([]);
});

it('the module that does not come leaves the chat as it is, and is asked for as the panel opens again', async () => {
  callWidget();
  let fails = true;
  const page = await chatPage('default', {
    calls: () => { if (!fails) callsModule(); },
  });
  const asked = () => page.scripts.filter((s) => /runtime-calls/.test(s)).length;
  const first = asked();
  expect(first).toBeGreaterThan(0);
  expect([page.row(), page.menu()]).toEqual([null, []]);
  page.runtime.setTab('home');
  page.runtime.setTab('chat');
  await flush(5);
  expect(asked(), 'not with every view').toBe(first);
  fails = false;
  page.runtime.close();
  page.runtime.open();
  await flush(10);
  expect(page.does()).toEqual(['voice', 'video', 'callback']);
});

it.each(TEMPLATES)('%s: the leave-a-message form, which has the composer\'s place, ends with the row', async (template) => {
  const widget = callWidget(NOBODY);
  // (A full quota puts the form in t1 and t2, which keep the thread while the team is away.)
  const availability = /^t/.test(template) ? { state: 'online', quota_full: true } : { state: 'offline', offline_mode: 'capture_message', next_open_at: null };
  const page = await chatPage(template, { config: { availability } });
  const form = page.q('[data-fb-submit]')!;
  expect(page.row()!.parentElement!.contains(form)).toBe(true);
  expect(page.row()!.nextElementSibling, 'under everything of the form').toBeNull();
  expect(page.says()).toBe(W.away);

  // What the visitor has written stays theirs when the row changes.
  const message = page.q<HTMLTextAreaElement>('[data-fb="message"]')!;
  message.value = 'half a message';
  widget.bootstrap.presence = { any_available: true };
  await aSecond();
  expect(page.does()).toEqual(['voice', 'video', 'callback']);
  expect(page.q('[data-fb="message"]')).toBe(message);
  page.press('callback');
  expect([widget.state, page.runtime.isOpen()]).toEqual(['callback_form', false]);
});

it('a past conversation, which is read-only, has none; the current one has it again', async () => {
  callWidget();
  const line = (cid: string) => [{ id: 'm-' + cid, conversation_id: cid, role: 'agent', sender_type: 'agent', text: 'hello', time: new Date().toISOString() }];
  const page = await chatPage('t1', {
    conversations: [{ id: 'c-live', status: 'open' }, { id: 'c-past', status: 'closed' }], history: { 'c-live': line('c-live'), 'c-past': line('c-past') },
  });
  expect(page.does()).toHaveLength(3);
  page.runtime.setTab('list');
  await flush(10);
  click(page.q('[data-conversation-open="c-past"]'));
  await flush(20);
  expect(page.q('[data-past-bar]')).toBeTruthy();
  expect(page.row()).toBeNull();
  click(page.q('[data-past-bar] [data-chat-current]'));
  await flush(20);
  expect(page.does()).toHaveLength(3);
});

it.each([['the launcher', false], ['nothing, as on a phone,', true]])('the keyboard, which %s holds meanwhile, goes into the call widget\'s panel once that is there, and stays where the visitor took it', async (_holder, dropped) => {
  const widget = callWidget();
  const page = await chatPage('default', { server: callServer({ state: 'queued' }) });
  const inside = () => widget.root.contains((document.querySelector('#call-center-widget-host')!.shadowRoot as ShadowRoot).activeElement);
  page.press('callback');
  // A phone draws no launcher while the chat is open: the browser drops the focus of the panel that closes.
  if (dropped) (page.shadow.activeElement as HTMLElement).blur();
  expect(document.activeElement === document.body).toBe(dropped);
  callWidgetSheets();
  await vi.waitFor(() => expect(inside()).toBe(true), { timeout: 3000 });

  (document.activeElement as HTMLElement).blur();
  widget.open = false;
  widget.render();
  const field = document.body.appendChild(document.createElement('input'));
  await reopen(page);
  page.press('callback');
  field.focus();
  await new Promise((r) => setTimeout(r, 300));
  expect(document.activeElement).toBe(field);
});

it('says it in the language the visitor picks, menu and topic too', async () => {
  let off = false;
  const booking = (id: 'en' | 'fa') => visitorTopics(
    [{ ...BOOK, label: id === 'fa' ? 'رزرو دمو' : 'Book a demo', fallback: id === 'fa' ? 'دمو می‌خواهم' : 'I would like a demo' }], { aiAnswers: false, locale: id, booking: null, callback: true });
  const widget = callWidget();
  const page = await chatPage('default', speaking((id) => ({ calls: off ? undefined : callsConfig({ actions: true }, id), templateOptions: { topics: booking(id) } })));
  expect(chips(page)).toEqual(['Book a demo']);
  await speak(page, 'fa');
  const fa = CALL_WORDS.fa;
  expect(labels(page)).toEqual([fa.voice, fa.video, fa.callback]);
  expect([page.row()!.dir, page.row()!.lang, page.row()!.getAttribute('aria-label')]).toEqual(['rtl', 'fa', fa.region]);
  expect(page.menu().map((i) => i.label)).toEqual([fa.voice, fa.video, fa.callback]);
  expect(chips(page)).toEqual(['رزرو دمو']);

  // Turned off meanwhile: the new language's configuration has none, and everything of it goes.
  off = true;
  await speak(page, 'en');
  expect([page.row(), page.menu(), page.panel.querySelector('[data-gs-calls]')]).toEqual([null, [], null]);
  expect(chips(page)).toEqual(['I would like a demo']);
  expect(Object.prototype.hasOwnProperty.call(widget, 'startCall')).toBe(false);
});

it('offers no call while the chat has one in another tab of this visitor\'s, and does again when it is over', async () => {
  let elsewhere = false;
  Object.defineProperty(win, '__gs_mod_window', { configurable: true, set: () => {}, get: () => ({ v: 1, create: () => ({ tell() {}, chime(_id: string, play: () => void) { play(); }, callElsewhere: () => elsewhere, language() {} }) }) });
  callWidget();
  const page = await chatPage('t1', { server: callServer({ state: 'queued' }), config: {
    controls: { menu: false, window: true, end: false, export: false, words: CONTROL_WORDS.en, styleUrl: 'https://cdn.test/widget/runtime-menu.12345678.css' },
    modules: { window: 'https://cdn.test/widget/runtime-window.12345678.js' },
  } });
  expect(labels(page)).toEqual([W.voice, W.video, W.callback]);
  elsewhere = true;
  page.press('voice'); // (the row has not heard of it yet)
  await flush(5);
  expect(requests(page)).toEqual([]);
  expect(page.runtime.isOpen()).toBe(true);
  expect(page.menu().filter((i) => /^(voice|video|callback)$/.test(i.id))).toEqual([]);
  expect(page.row()).toBeNull();
  elsewhere = false;
  await aSecond();
  expect(labels(page)).toEqual([W.voice, W.video, W.callback]);
});
