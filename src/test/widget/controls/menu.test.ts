/**
 * The chat's ⋯ menu in all six templates (docs/visitor-widget/P6.md §6.1, §6.2),
 * with the shipped files: a template with a menu of its own (t1, t2 and their
 * skins, runtime-late.js) and one without (default and intl, runtime-menu.js)
 * hold the same items and behave the same way.
 *
 *  - everything off: default and intl have no button, t1 and t2 the menu they
 *    had, and nothing new is asked for;
 *  - what the parts of the widget offer is drawn in its order, a disabled one
 *    with its reason, one not offered not at all, and is run by its id inside
 *    the press; an id nobody offers does nothing, whatever else is on offer;
 *  - keyboard, focus return, Escape (the menu's before the widget's), a press
 *    outside, Tab, another view, another thread and a closed panel;
 *  - a repaint keeps an open list open and the focus where it was;
 *  - closing, minimising or leaving the chat never ends the conversation.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { click, flush, key, type Dict, type Harness } from '../coreFeaturesHarness';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';
import {
  BARE, CID, PAST, SIX, active, asked, chat, closedLine, controls, csat, fresh, heard, hintOf, idOf, ids, input, isOpen, item, items, labelOf, languageOf, menu, offer, openPast, part, partIsIn,
  posted, said, sheet, styled, toggle, wait, type Item,
} from './chatControls';

beforeEach(() => { vi.useRealTimers(); fresh(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const ICON = '<svg data-test-icon viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"></svg>';
const one = (id: string, order: number, over: Partial<Item> = {}): Item => ({ id, order, label: `Part ${id}`, icon: ICON, run: () => {}, ...over });
/** The menu open, by a press on the ⋯. */
const open = async (h: Harness) => { click(toggle(h)); await flush(5); expect(isOpen(h)).toBe(true); };
/** A transcript the server offers: what an action nobody knows must never send. */
const offered = (url: string) => (url.includes('/csat') ? { body: csat({ closed_id: null, rateable: false, transcript: { available: true, to: 'a•••@example.com', confirm: 'k1' } }) } : undefined);
const NONE = { menu: true, end: false, export: false };

describe.each(SIX)('$id', (t) => {
  const W = CONTROL_WORDS[t.locale];

  it('with everything off it has what it had before, and asks for nothing', async () => {
    const h = await chat(t, { on: null, route: offered, languages: true });
    expect(asked(h, 'menu')).toBe(0);
    expect(partIsIn()).toBe(false);
    expect(h.panel.querySelector('.gs-ctl, [data-chat-note], [data-chat-sheet]')).toBeNull();
    if (!t.own) { expect(toggle(h)).toBeNull(); return; }
    await open(h);
    // (The transcript by email has a switch of its own now, controls.transcript.)
    expect(ids(h)).toEqual(['sound']);
    expect(h.fetches.filter((u) => u.includes('/csat'))).toEqual([]);
  });

  it('holds what the widget\'s parts offer, in its order: words, icon, reason and danger', async () => {
    const h = await chat(t, { languages: true, past: 2 });
    await offer(
      () => one('callback', 62, { label: 'Ask for a <i>call</i>' }),
      () => [one('ticket', 50), one('tickets', 55, { hint: 'One answer is new' })],
      () => null,
      () => one('voice', 60, { disabled: true, hint: 'Nobody answers calls now' }),
    )();
    await open(h);
    expect(ids(h)).toEqual(['history', 'sound', 'language', 'ticket', 'tickets', 'voice', 'callback', 'pdf', 'end']);
    expect(labelOf(item(h, 'ticket'))).toBe('Part ticket');
    expect(item(h, 'ticket')!.querySelector('[data-test-icon]')).not.toBeNull();
    expect(hintOf(item(h, 'ticket'))).toBeNull();
    expect(hintOf(item(h, 'tickets'))).toBe('One answer is new');
    expect(item(h, 'voice')!.getAttribute('aria-disabled')).toBe('true');
    expect(hintOf(item(h, 'voice'))).toBe('Nobody answers calls now');
    // Words are words, never markup.
    expect(labelOf(item(h, 'callback'))).toBe('Ask for a <i>call</i>');
    expect(item(h, 'callback')!.querySelector('i')).toBeNull();
    expect(labelOf(item(h, 'pdf'))).toBe(W.pdf);
    expect(labelOf(item(h, 'end'))).toBe(W.end);
    expect(items(h).filter((el) => el.hasAttribute('data-danger')).map(idOf)).toEqual(['end']);
    expect(items(h).filter((el) => el.getAttribute('aria-disabled') === 'true').map(idOf)).toEqual(['voice']);
    // The language's own name, as a visitor who cannot read this one knows it.
    expect(hintOf(item(h, 'language'))).toBe({ fa: 'فارسی', en: 'English' }[t.locale]);
  });

  it('is a menu by name and role for a screen reader', async () => {
    const h = await chat(t, { languages: true });
    expect(toggle(h)!.tagName).toBe('BUTTON');
    expect(toggle(h)!.getAttribute('aria-label')).toBe(W.more);
    expect(toggle(h)!.getAttribute('aria-haspopup')).toBe('menu');
    expect(toggle(h)!.getAttribute('aria-expanded')).toBe('false');
    expect(menu(h)!.hidden).toBe(true);
    expect(menu(h)!.getAttribute('role')).toBe('menu');
    expect(menu(h)!.getAttribute('aria-label')).toBe(W.more);
    await open(h);
    expect(items(h).map((el) => [idOf(el), el.getAttribute('role'), el.getAttribute('aria-checked'), el.tabIndex]))
      .toEqual([['sound', 'menuitemcheckbox', 'true', -1], ['language', 'menuitem', null, -1], ['pdf', 'menuitem', null, -1], ['end', 'menuitem', null, -1]]);
    // Only pictures are hidden from it, and every item has words.
    expect(items(h).every((el) => labelOf(el).length > 0 && [...el.querySelectorAll('svg')].every((s) => s.getAttribute('aria-hidden') === 'true'))).toBe(true);
  });

  it('opens on its first item; the arrows go round, Home and End to the ends; Escape closes it alone, a second one the widget', async () => {
    const h = await chat(t, { settle: true });
    toggle(h)!.focus();
    await open(h);
    expect(idOf(active(h))).toBe('sound');
    const at = (k: string) => { key(active(h)!, k); return idOf(active(h)); };
    expect([at('ArrowDown'), at('ArrowDown'), at('ArrowDown'), at('ArrowUp'), at('Home'), at('End')]).toEqual(['pdf', 'end', 'sound', 'end', 'sound', 'end']);
    key(active(h)!, 'Escape');
    await flush(3);
    expect(isOpen(h)).toBe(false);
    expect(active(h)).toBe(toggle(h));
    expect(h.runtime.isOpen()).toBe(true);
    // From the ⋯ itself the arrows go into an open list.
    await open(h);
    toggle(h)!.focus();
    key(toggle(h)!, 'ArrowUp');
    expect(idOf(active(h))).toBe('end');
    key(active(h)!, 'Escape');
    key(active(h)!, 'Escape');
    await flush(3);
    expect(h.runtime.isOpen()).toBe(false);
    expect(posted(h, 'close')).toEqual([]);
  });

  it('runs an item by its id inside the press, closed by then, with the ⋯ to give the focus back to; a disabled one not at all', async () => {
    const h = await chat(t, { settle: true });
    let pressing = false;
    const ran: Array<{ id: string; inside: boolean; open: boolean; opener: HTMLElement | undefined }> = [];
    const run = (id: string) => (opener?: HTMLElement) => { ran.push({ id, inside: pressing, open: isOpen(h), opener }); };
    await offer(() => [one('window', 40, { run: run('window') }), one('voice', 60, { disabled: true, hint: 'x', run: run('voice') })])();
    await open(h);
    click(item(h, 'voice'));
    await flush(3);
    expect(ran).toEqual([]);
    expect(isOpen(h)).toBe(true);
    pressing = true;
    click(item(h, 'window')!.querySelector('span')); // (what is pressed is inside it)
    pressing = false;
    expect(ran).toMatchObject([{ id: 'window', inside: true, open: false }]);
    await flush(5);
    expect(active(h)).toBe(toggle(h));
    // The part gives the focus back when it is done, also to a bar painted since.
    h.q<HTMLElement>('[data-msg-input]')!.focus();
    h.emitTyping();
    await flush(3);
    ran[0].opener!.focus();
    expect(active(h)).toBe(toggle(h));
  });

  it('an id nobody offers, or not any more, does nothing, and never mails a transcript', async () => {
    const h = await chat(t, { on: { menu: true, transcript: true }, route: offered });
    let there = true;
    const run = vi.fn();
    await offer(() => (there ? one('share', 65, { run }) : null))();
    await flush(10);
    await open(h);
    expect(ids(h)).toContain('transcript'); // (on offer, so a mail could be sent)
    there = false; // gone without a word: its button still stands
    click(item(h, 'share'));
    await flush(3);
    expect(item(h, 'share')).toBeNull(); // (now it does not)
    expect(isOpen(h)).toBe(true);
    const stray = document.createElement('button');
    stray.setAttribute('data-chat-menu-action', 'nobody');
    menu(h)!.appendChild(stray);
    click(stray);
    const nameless = document.createElement('button');
    nameless.setAttribute('data-chat-menu-action', '');
    menu(h)!.appendChild(nameless);
    click(nameless);
    await flush(10);
    expect(run).not.toHaveBeenCalled();
    expect(sheet(h)).toBeNull();
    expect(h.posts.filter((p) => /\/(transcript|close|csat)$/.test(p.url))).toEqual([]);
  });

  it('follows another answer while it is open, with the focus on the same item; gone, on the ⋯', async () => {
    const h = await chat(t, { settle: true });
    let state: Item | null = one('tickets', 55, { hint: 'Nothing new' });
    const tell = offer(() => state);
    await tell();
    await open(h);
    item(h, 'tickets')!.focus();
    state = one('tickets', 55, { hint: 'One answer is new' });
    await tell();
    expect(isOpen(h)).toBe(true);
    expect(hintOf(item(h, 'tickets'))).toBe('One answer is new');
    expect(idOf(active(h))).toBe('tickets');
    // The bar painted anew by something else (the operator types).
    h.emitTyping();
    await flush(5);
    expect(isOpen(h)).toBe(true);
    expect(idOf(active(h))).toBe('tickets');
    state = null;
    await tell();
    expect(item(h, 'tickets')).toBeNull();
    expect(isOpen(h)).toBe(true);
    expect(active(h)).toBe(toggle(h));
  });

  it('asks again by itself when the chat changed (Core\'s registry)', async () => {
    const h = await chat(t);
    offer(() => (part().lent.thread().ended ? null : one('live', 60)));
    h.emitMessages([said('m3', 'agent', 'سلام', 0)]);
    await flush(5);
    expect(ids(h)).toContain('live');
    expect(ids(h)).toContain('end');
    h.emitMessages([closedLine('cl1', 'system')]);
    await flush(5);
    expect(ids(h)).not.toContain('live');
    expect(ids(h)).not.toContain('end');
  });

  it('a press outside, the focus leaving it, another view, another thread and a closed panel close it', async () => {
    const h = await chat(t, { settle: true, past: 0 });
    await open(h);
    click(h.q('[data-chat-messages]'));
    await flush(3);
    expect(isOpen(h)).toBe(false);
    await open(h);
    h.q<HTMLElement>('[data-msg-input]')!.focus(); // (Tab)
    await flush(3);
    expect(isOpen(h)).toBe(false);
    await open(h);
    click(toggle(h)); // the ⋯ again
    await flush(3);
    expect(isOpen(h)).toBe(false);
    await open(h);
    h.runtime.setTab('home');
    await flush(5);
    h.runtime.setTab('chat');
    await flush(10);
    expect(isOpen(h)).toBe(false);
    await open(h);
    h.runtime.close();
    h.runtime.open();
    await flush(10);
    expect(isOpen(h)).toBe(false);
    await open(h);
    h.runtime.__test.openConversation(PAST);
    await flush(20);
    expect(isOpen(h)).toBe(false);
  });

  it('opened before the opening panel gives its focus (Core, 300 ms later), the menu and its question keep it', async () => {
    const h = await chat(t, { settle: true });
    const again = async () => { h.runtime.close(); await flush(3); h.runtime.open(); await flush(3); await open(h); };
    await again();
    await wait(330);
    expect(isOpen(h)).toBe(true);
    expect(idOf(active(h))).toBe('sound');
    await again();
    click(item(h, 'end'));
    await wait(330);
    expect(sheet(h)).not.toBeNull();
    expect(active(h)?.matches('[data-sheet-keep]')).toBe(true);
  });

  it('closing, minimising or leaving the chat never ends it', async () => {
    const h = await chat(t, { settle: true });
    const leave: Array<() => void> = [
      () => { h.runtime.close(); },
      () => { click(h.q('[data-panel-close]')); },
      () => { key(input(h), 'Escape'); },
      () => { h.runtime.setTab('home'); },
      () => { h.runtime.setTab('list'); },
      () => { click(toggle(h)); click(item(h, 'end')); h.runtime.close(); },
      () => { click(toggle(h)); click(item(h, 'end')); h.runtime.setTab('home'); },
      () => { click(toggle(h)); click(item(h, 'end')); click(h.q('[data-panel-close]')); },
      () => { window.dispatchEvent(new Event('pagehide')); document.dispatchEvent(new Event('visibilitychange')); },
    ];
    for (const go of leave) {
      go();
      await flush(5);
      h.runtime.open();
      h.runtime.setTab('chat');
      await flush(10);
      expect(sheet(h)).toBeNull();
    }
    expect(h.fetches.filter((u) => u.includes('/close'))).toEqual([]);
    expect(part().lent.thread()).toMatchObject({ cid: CID, ended: false });
    expect(ids(h)).toContain('end');
  });

  it('a chat without a message has no End chat and no printout; a past one is only read', async () => {
    const h = await chat(t, { languages: true, past: 0 });
    h.runtime.__test.startNew();
    await flush(10);
    await open(h);
    expect(ids(h)).toEqual(['history', 'sound', 'language']);
    await openPast(h);
    expect(part().lent.thread()).toMatchObject({ cid: PAST, past: true });
    await open(h);
    expect(ids(h)).toEqual(['language', 'pdf']);
  });

  it('nobody the visitor wrote to yet: nothing to end, but to print', async () => {
    const h = await chat(t, { messages: [said('m2', 'agent', 'سلام، کمکی از ما برمی‌آید؟', 4)] });
    expect(part().lent.thread()).toMatchObject({ wrote: false, any: true });
    await open(h);
    expect(ids(h)).toEqual(['sound', 'pdf']);
    // A conversation that is there and has no message yet: nothing to print either.
    fresh();
    const empty = await chat(t, { messages: [] });
    expect(part().lent.thread()).toMatchObject({ cid: CID, any: false });
    // (a template with a ⋯ of its own has none yet, as ever: a printout on offer would bring it)
    expect(!!toggle(empty)).toBe(!t.own);
    expect(ids(empty)).toEqual(t.own ? [] : ['sound']);
  });

  it('the language item opens the list of languages on home', async () => {
    const h = await chat(t, { languages: true });
    await open(h);
    click(item(h, 'language'));
    await flush(20);
    await styled(h);
    expect(h.q('[data-chat-menu-toggle][aria-expanded="true"]')).toBeNull();
    const list = h.shadow.querySelector('.gs-lang [aria-expanded="true"]');
    expect(list).not.toBeNull();
    // One language: nothing to choose, no item.
    fresh();
    const single = await chat(t);
    await open(single);
    expect(ids(single)).not.toContain('language');
  });

  it('speaks the language the visitor picked', async () => {
    const h = await chat(t, {
      languages: true,
      route: (url) => (url.includes('/api/widget/config?')
        ? { body: { enabled: true, locale: 'tr', language: languageOf('tr'), modules: { lang: 'https://cdn.test/widget/runtime-lang.12345678.js' }, ...controls('tr', { menu: true, end: true, export: true }), features: { chat: true, knowledgeBase: true } } }
        : undefined),
    });
    expect(toggle(h)!.getAttribute('aria-label')).toBe(W.more);
    h.runtime.__test.language!.pick('tr');
    await flush(40);
    h.runtime.setTab('chat');
    await flush(20);
    expect(toggle(h)!.getAttribute('aria-label')).toBe(CONTROL_WORDS.tr.more);
    await open(h);
    expect(labelOf(item(h, 'end'))).toBe(CONTROL_WORDS.tr.end);
    expect(labelOf(item(h, 'pdf'))).toBe(CONTROL_WORDS.tr.pdf);
    expect(hintOf(item(h, 'language'))).toBe('Türkçe');
  });

  it('earlier chats open the history, and its way back is the chat', async () => {
    const h = await chat(t, { past: 2 });
    await open(h);
    click(item(h, 'history'));
    await flush(10);
    expect(h.q(`[data-conversation-open="${PAST}"]`)).not.toBeNull();
    expect(h.q('[data-view-back="chat"]')).not.toBeNull();
    fresh();
    const none = await chat(t);
    await open(none);
    expect(ids(none)).not.toContain('history');
  });

  it('the printout says that it is on its way, once, and what became of it', async () => {
    let answer: (a: Dict) => void = () => {};
    const h = await chat(t, { settle: true, print: 'fail', route: (url) => (url.includes('/export?') ? new Promise((r) => { answer = r; }) : undefined) });
    await open(h);
    click(item(h, 'pdf'));
    await flush(3);
    expect(h.q('[data-chat-note]')!.textContent).toBe(W.pdfWait);
    expect(await heard(h)).toBe(W.pdfWait);
    await open(h);
    expect(h.q('[data-chat-note]')).toBeNull(); // (it would lie over the list, which says it too)
    expect(item(h, 'pdf')!.getAttribute('aria-disabled')).toBe('true');
    expect(hintOf(item(h, 'pdf'))).toBe(W.pdfWait);
    click(item(h, 'pdf'));
    answer({ status: 503, body: { error: 'export_unavailable', code: 'EXPORT_UNAVAILABLE' } });
    await flush(20);
    expect(h.q('[data-chat-note]')!.textContent).toBe(W.pdfFailed);
    expect(h.fetches.filter((u) => u.includes('/export?'))).toHaveLength(1);
    expect(item(h, 'pdf')!.hasAttribute('aria-disabled')).toBe(false);
    // Nothing of the visitor's in an address: the conversation's own path, no text, no name.
    expect(h.fetches.filter((u) => u.includes('/export?'))[0]).toBe(`https://api.test/api/widget/conversations/${CID}/export?workspace_id=ws-test`);
  });

  it('the module not in: what the template has by itself, no End chat, no error', async () => {
    const h = await chat(t, { menu: 'fail' });
    await styled(h);
    expect(partIsIn()).toBe(false);
    if (t.own) { await open(h); expect(ids(h)).toEqual(['sound']); } else expect(toggle(h)).toBeNull();
    expect(h.q('[data-msg-input]')).not.toBeNull();
  });
});

describe.each(BARE)('$id: the ⋯ the module draws', (t) => {
  const W = CONTROL_WORDS[t.locale];

  it('stands in the chat\'s header once, before the panel\'s own close, and goes with the last thing offered', async () => {
    const h = await chat(t, { on: { ...NONE, menu: false }, settle: true, config: { features: { chat: true, knowledgeBase: true, notificationSound: false } } });
    expect(toggle(h)).toBeNull();
    let there = true;
    const tell = offer(() => (there ? one('ticket', 50) : null));
    await tell();
    expect(h.shadow.querySelectorAll('[data-chat-menu-toggle]')).toHaveLength(1);
    await open(h);
    expect(idOf(active(h))).toBe('ticket');
    there = false;
    await tell();
    expect(toggle(h)).toBeNull();
    expect(active(h)).toBe(h.q('[data-chat-messages]'));
    there = true;
    await tell();
    expect(isOpen(h)).toBe(false);
    expect(h.shadow.querySelectorAll('[data-chat-menu-toggle]')).toHaveLength(1);
  });

  it('without `controls.menu` it holds the parts that are on, and nothing of its own', async () => {
    const h = await chat(t, { on: { end: true }, languages: true, past: 1 });
    await open(h);
    expect(ids(h)).toEqual(['end']);
  });

  it('the sounds are the visitor\'s own choice in this browser; the list stays open on it', async () => {
    const h = await chat(t, { on: NONE, settle: true });
    await open(h);
    const sound = () => item(h, 'sound')!;
    expect(sound().getAttribute('aria-checked')).toBe('true');
    click(sound());
    await flush(3);
    expect(sound().getAttribute('aria-checked')).toBe('false');
    expect(isOpen(h)).toBe(true);
    expect(idOf(active(h))).toBe('sound');
    expect(localStorage.getItem('gs:sound:ws-test')).toBe('0');
    // The next page starts with it off.
    fresh();
    localStorage.setItem('gs:sound:ws-test', '0');
    const next = await chat(t, { on: NONE });
    await open(next);
    expect(item(next, 'sound')!.getAttribute('aria-checked')).toBe('false');
    click(item(next, 'sound'));
    await flush(3);
    expect(localStorage.getItem('gs:sound:ws-test')).toBeNull();
    // A workspace without the chime has no such item.
    fresh();
    const quiet = await chat(t, { on: { ...NONE, export: true }, config: { features: { chat: true, knowledgeBase: true, notificationSound: false } } });
    await open(quiet);
    expect(ids(quiet)).toEqual(['pdf']);
  });

  it('says how many earlier answers are new, in the visitor\'s digits', async () => {
    const h = await chat(t, { past: 2 });
    await open(h);
    expect(hintOf(item(h, 'history'))).toBe(W.newReplies.replace('{n}', t.locale === 'fa' ? '۲' : '2'));
    fresh();
    const none = await chat(t, { past: 0 });
    await open(none);
    expect(hintOf(item(none, 'history'))).toBeNull();
  });

  it('a press on the open ⋯ takes no focus from the list before its click closes it', async () => {
    const h = await chat(t, { settle: true });
    await open(h);
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    toggle(h)!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    click(toggle(h));
    await flush(3);
    expect(isOpen(h)).toBe(false);
    const first = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    toggle(h)!.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(false);
  });

  it('one line for what happens outside the thread stands for a while, then goes', async () => {
    const h = await chat(t);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    part().ui.note(W.windowBlocked);
    expect(h.q('[data-chat-note]')!.textContent).toBe(W.windowBlocked);
    part().ui.note(W.windowBusy);
    expect(h.shadow.querySelectorAll('[data-chat-note]')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5900);
    expect(h.q('[data-chat-note]')!.textContent).toBe(W.windowBusy);
    await vi.advanceTimersByTimeAsync(200);
    expect(h.q('[data-chat-note]')).toBeNull();
  });
});
