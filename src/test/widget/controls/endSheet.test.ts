/**
 * End chat in all six templates (docs/visitor-widget/P6.md §5.2, §6.4), with
 * the shipped files:
 *
 *  - it asks in the panel first, the safe answer focused, and says that what
 *    was not sent is deleted only when there is something;
 *  - staying (its button, Escape, a press beside it) sends nothing, loses
 *    nothing and gives the focus back; the widget stays open;
 *  - the focus stays between its two answers, on a phone too, where the panel
 *    has a round of its own;
 *  - an end is one request; only its success clears what was being written,
 *    then the closed line and the rating come as after any end;
 *  - a message on its way is waited for, a call refuses it in words, and a
 *    refused or lost request says so and can be tried again;
 *  - an answer that never comes holds nobody: the question can be put away,
 *    and what became of it is still said.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { click, flush, key, typeInto, type ApiAnswer, type Dict, type Harness } from '../coreFeaturesHarness';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';
import {
  CID, PAST, SIX, THREAD, active, chat, closedLine, csat, fresh, heard, hintOf, ids, input, item, offer, part, posted, said, sheet, styled, toggle,
  type ChatOptions, type Item, type Template,
} from './chatControls';

beforeEach(() => { vi.useRealTimers(); fresh(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const BODY = { workspace_id: 'ws-test' };
const DONE: ApiAnswer = { body: { ok: true, status: 'closed', closed_id: 'cl1', already: false } };
const CALL: ApiAnswer = { status: 409, body: { error: 'call_active', code: 'CALL_ACTIVE' } };
/** The request never reached the server. */
const LOST = 'lost';

const keepBtn = (h: Harness) => h.q<HTMLButtonElement>('[data-sheet-keep]')!;
const goBtn = (h: Harness) => h.q<HTMLButtonElement>('[data-sheet-go]')!;
const status = (h: Harness) => h.q('[data-sheet-say]')!.textContent;
/** [the safe answer works, the other one works, a request is under way] */
const works = (h: Harness) => [keepBtn(h).getAttribute('aria-disabled') !== 'true', goBtn(h).getAttribute('aria-disabled') !== 'true', goBtn(h).getAttribute('aria-busy') === 'true'];
/** The question on screen, as the visitor gets to it. */
async function ask(h: Harness): Promise<HTMLElement> {
  click(toggle(h));
  await flush(3);
  click(item(h, 'end'));
  await flush(3);
  return sheet(h)!;
}
/** A chat whose end the test answers itself; the thread then ends with its closed line and can be rated. */
async function ending(t: Template, answers: Array<ApiAnswer | Promise<ApiAnswer> | typeof LOST>, opts: ChatOptions = {}) {
  const history: Record<string, Dict[]> = { [CID]: THREAD };
  const h = await chat(t, {
    on: { menu: true, end: true }, settle: true, history,
    route: (url) => {
      if (url.includes('/csat')) return { body: csat() };
      if (!url.endsWith('/close')) return undefined;
      const next = answers.shift() ?? { status: 500, body: {} };
      if (next === LOST) return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(next).then((a) => { if (a.body && (a.body as Dict).ok) history[CID] = [...THREAD, closedLine()]; return a; });
    },
    ...opts,
  });
  return h;
}
const clock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe.each(SIX)('$id', (t) => {
  const W = CONTROL_WORDS[t.locale];

  it('asks in the panel first: named and described, the safe answer focused, nothing sent', async () => {
    const h = await ending(t, []);
    const node = await ask(h);
    expect(h.panel.contains(node)).toBe(true);
    expect(node.getAttribute('data-chat-sheet')).toBe('end');
    expect(node.getAttribute('role')).toBe('alertdialog');
    expect(node.getAttribute('aria-modal')).toBe('true');
    const named = (attr: string) => h.shadow.getElementById(node.getAttribute(attr)!)!.textContent;
    expect(named('aria-labelledby')).toBe(W.endTitle);
    expect(named('aria-describedby')).toBe(W.endText);
    expect([keepBtn(h).textContent, goBtn(h).textContent]).toEqual([W.endStay, W.end]);
    expect(active(h)).toBe(keepBtn(h));
    expect(works(h)).toEqual([true, true, false]);
    expect(h.q('[data-sheet-say]')!.getAttribute('role')).toBe('status');
    expect(status(h)).toBe('');
    expect(toggle(h)!.getAttribute('aria-expanded')).toBe('false');
    expect(posted(h, 'close')).toEqual([]);
  });

  it('says that what is not sent goes, only when there is something', async () => {
    const h = await ending(t, []);
    typeInto(input(h), 'یک چیز دیگر');
    expect((await ask(h)).querySelector('[data-sheet-unsent]')!.textContent).toBe(W.endUnsent);
    click(keepBtn(h));
    expect(input(h).value).toBe('یک چیز دیگر');
    typeInto(input(h), '');
    expect((await ask(h)).querySelector('[data-sheet-unsent]')).toBeNull();
    click(keepBtn(h));
    // A quoted message, picked and not sent.
    h.q<HTMLElement>('[data-msg-reply="m2"]')!.click();
    await flush();
    expect((await ask(h)).querySelector('[data-sheet-unsent]')).not.toBeNull();
    click(keepBtn(h));
    expect(h.q('[data-reply-preview]')!.hidden).toBe(false);
  });

  it('staying sends nothing and gives the focus back to the ⋯; the widget stays open', async () => {
    const h = await ending(t, []);
    typeInto(input(h), 'هنوز ننوشته‌ام');
    const stay: Record<string, () => void> = {
      'its button': () => { click(keepBtn(h)); },
      Escape: () => { key(active(h)!, 'Escape'); },
      'Escape from the other answer': () => { goBtn(h).focus(); key(goBtn(h), 'Escape'); },
      'a press beside it': () => { click(sheet(h)!.parentElement); },
    };
    for (const [how, act] of Object.entries(stay)) {
      const node = await ask(h);
      click(node.querySelector('h3')); // (its own words are no answer)
      click(node.querySelector('p'));
      expect(sheet(h), how).toBe(node);
      act();
      await flush(3);
      expect(sheet(h), how).toBeNull();
      expect(active(h), how).toBe(toggle(h));
      expect(h.runtime.isOpen(), how).toBe(true);
    }
    expect(input(h).value).toBe('هنوز ننوشته‌ام');
    expect(posted(h, 'close')).toEqual([]);
    // Nothing of it stays behind: Escape is the widget's again.
    key(toggle(h)!, 'Escape');
    await flush(3);
    expect(h.runtime.isOpen()).toBe(false);
  });

  for (const phone of [false, true]) {
    it(`keeps the focus between its two answers${phone ? ' on a phone, where the panel has a round of its own' : ''}`, async () => {
      if (phone) {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width:640px') || q.includes('max-width: 640px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
        // (jsdom lays nothing out: every control is on screen.)
        vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
      }
      const h = await ending(t, []);
      await ask(h);
      expect(h.panel.getAttribute('aria-modal')).toBe(phone ? 'true' : null);
      const arrived = vi.fn();
      h.panel.addEventListener('keydown', arrived);
      const tab = (shiftKey = false) => {
        const ev = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true, composed: true });
        active(h)!.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
        return active(h);
      };
      expect([tab(), tab(), tab(true), tab(true)]).toEqual([goBtn(h), keepBtn(h), goBtn(h), keepBtn(h)]);
      expect(arrived).not.toHaveBeenCalled(); // (the panel's own round never sees it)
      // A press on its words leaves the focus in it.
      sheet(h)!.focus();
      expect(tab()).toBe(keepBtn(h));
      // Every other key is the button's own.
      key(keepBtn(h), 'a');
      expect(arrived).toHaveBeenCalledTimes(1);
    });
  }

  it('ends it with one request; done, what was being written goes, the closed line and the rating come, the focus is in the chat', async () => {
    let answer: (a: ApiAnswer) => void = () => {};
    const h = await ending(t, [new Promise<ApiAnswer>((r) => { answer = r; })]);
    typeInto(input(h), 'پیش‌نویس');
    const node = await ask(h);
    click(goBtn(h));
    click(goBtn(h));
    await flush(3);
    expect(posted(h, 'close')).toEqual([BODY]);
    expect(h.fetches.filter((u) => u.includes('/close'))).toEqual([`https://api.test/api/widget/conversations/${CID}/close`]);
    // Under way: said, nothing to press, nothing gone.
    expect(status(h)).toBe(W.endBusy);
    expect(works(h)).toEqual([false, false, true]);
    click(keepBtn(h));
    key(keepBtn(h), 'Escape');
    expect(sheet(h)).toBe(node);
    expect(h.runtime.isOpen()).toBe(true);
    expect(input(h).value).toBe('پیش‌نویس');
    answer(DONE);
    await flush(30);
    expect(sheet(h)).toBeNull();
    expect(active(h)).toBe(h.q('[data-chat-messages]'));
    expect(await heard(h)).toBe(W.endDone);
    expect(input(h).value).toBe('');
    expect(h.runtime.__test.chatState().drafts).toEqual({});
    expect(h.q('[data-csat]')).not.toBeNull();
    click(toggle(h));
    await flush(3);
    expect(ids(h)).not.toContain('end');
    expect(posted(h, 'close')).toHaveLength(1);
  });

  it('an end somebody was faster with is an end', async () => {
    const h = await ending(t, [{ body: { ok: true, status: 'closed', closed_id: 'cl1', already: true } }]);
    await ask(h);
    click(goBtn(h));
    await flush(30);
    expect(sheet(h)).toBeNull();
    expect(part().lent.thread().ended).toBe(true);
    expect(await heard(h)).toBe(W.endDone);
  });

  for (const [what, answer] of [
    ['503', { status: 503, body: { error: 'end_chat_unavailable', code: 'END_CHAT_UNAVAILABLE' } }],
    ['500', { status: 500, body: {} }],
    ['403 (switched off meanwhile)', { status: 403, body: { error: 'end_chat_disabled', code: 'END_CHAT_DISABLED' } }],
    ['429', { status: 429, body: { error: 'Too many requests' } }],
    ['no answer from the network', LOST],
  ] as Array<[string, ApiAnswer | typeof LOST]>) {
    it(`${what}: said, nothing lost, and it can be tried again`, async () => {
      const h = await ending(t, [answer, DONE]);
      typeInto(input(h), 'هنوز ننوشته‌ام');
      await ask(h);
      click(goBtn(h));
      await flush(10);
      expect(status(h)).toBe(W.endFailed);
      expect(works(h)).toEqual([true, true, false]);
      expect(input(h).value).toBe('هنوز ننوشته‌ام');
      expect(part().lent.thread().ended).toBe(false);
      click(goBtn(h));
      await flush(30);
      expect(posted(h, 'close')).toEqual([BODY, BODY]);
      expect(sheet(h)).toBeNull();
    });
  }

  it('during a call the item says what to do first; a call begun while the question stands refuses it, without a request', async () => {
    const h = await ending(t, [CALL, DONE]);
    h.runtime.__test.callSurface({ phase: 'connected' });
    await flush(3);
    click(toggle(h));
    await flush(3);
    expect(item(h, 'end')!.getAttribute('aria-disabled')).toBe('true');
    expect(hintOf(item(h, 'end'))).toBe(W.endCall);
    click(item(h, 'end'));
    expect(sheet(h)).toBeNull();
    h.runtime.__test.callSurface({ phase: 'idle' });
    await flush(3);
    expect(item(h, 'end')!.hasAttribute('aria-disabled')).toBe(false);
    expect(hintOf(item(h, 'end'))).toBeNull();
    click(item(h, 'end'));
    await flush(3);
    h.runtime.__test.callSurface({ phase: 'connecting' });
    click(goBtn(h));
    await flush(5);
    expect(status(h)).toBe(W.endCall);
    expect(posted(h, 'close')).toEqual([]);
    expect(works(h)).toEqual([true, true, false]);
    // The server knows of one this page does not: the same words, nothing lost.
    h.runtime.__test.callSurface({ phase: 'idle' });
    click(goBtn(h));
    await flush(10);
    expect(posted(h, 'close')).toHaveLength(1);
    expect(status(h)).toBe(W.endCall);
    expect(part().lent.thread().ended).toBe(false);
    click(goBtn(h));
    await flush(30);
    expect(sheet(h)).toBeNull();
  });

  it('waits for a message on its way, says so, and ends the chat once it has arrived', async () => {
    const h = await ending(t, [DONE]);
    h.runtime.__test.send('یک لحظه'); // no answer yet
    await flush(5);
    await ask(h);
    clock();
    click(goBtn(h));
    await pass(0);
    expect(status(h)).toBe(W.endSending);
    expect(works(h)).toEqual([true, false, false]); // (it can still be called off)
    await pass(3100);
    expect(posted(h, 'close')).toEqual([]);
    expect(status(h)).toBe(W.endSending);
    const sent = h.posts.find((p) => p.url === 'chat:sendMessage')!.body as unknown as { onAccepted: (info: Dict) => void };
    sent.onAccepted({ conversationId: CID, messageId: 'm7', openingMessage: null, introMessage: null, continued: false });
    await pass(1100);
    expect(posted(h, 'close')).toEqual([BODY]);
    vi.useRealTimers();
    await flush(30);
    expect(sheet(h)).toBeNull();
    expect(part().lent.thread().ended).toBe(true);
  });

  it('called off while it waits, nothing is sent later; without an end of the waiting it gives up in words', async () => {
    const h = await ending(t, [DONE]);
    h.runtime.__test.send('یک لحظه');
    await flush(5);
    await ask(h);
    clock();
    click(goBtn(h));
    await pass(1500);
    click(keepBtn(h));
    expect(sheet(h)).toBeNull();
    await pass(5000);
    expect(posted(h, 'close')).toEqual([]);
    click(toggle(h));
    await pass(5);
    click(item(h, 'end'));
    click(goBtn(h));
    await pass(19_500);
    expect(status(h)).toBe(W.endSending);
    await pass(1500);
    expect(status(h)).toBe(W.endFailed);
    expect(works(h)).toEqual([true, true, false]);
    await pass(5000);
    expect(posted(h, 'close')).toEqual([]);
  });

  it('an answer that does not come holds the question for ten seconds only; what became of it is still said', async () => {
    const give: Array<(a: ApiAnswer) => void> = [];
    const later = () => new Promise<ApiAnswer>((r) => { give.push(r); });
    const h = await ending(t, [later(), later()]);
    await ask(h);
    clock();
    click(goBtn(h));
    await pass(9900);
    expect(works(h)).toEqual([false, false, true]);
    await pass(200);
    expect(works(h)).toEqual([true, false, false]);
    click(keepBtn(h));
    expect(sheet(h)).toBeNull();
    expect(active(h)).toBe(toggle(h));
    // Asked for again meanwhile, it is the same end: no second request.
    click(toggle(h));
    await pass(5);
    click(item(h, 'end'));
    click(goBtn(h));
    await pass(5);
    expect(posted(h, 'close')).toHaveLength(1);
    expect(status(h)).toBe(W.endBusy);
    await pass(10_100);
    click(keepBtn(h));
    give[0]({ status: 503, body: {} });
    await pass(5);
    expect(h.q('[data-chat-note]')!.textContent).toBe(W.endFailed);
    // And a late success: the chat is over, whatever stands open.
    click(toggle(h));
    await pass(5);
    click(item(h, 'end'));
    click(goBtn(h));
    await pass(10_100);
    click(keepBtn(h));
    give[1](DONE);
    vi.useRealTimers();
    await flush(30);
    expect(part().lent.thread().ended).toBe(true);
    expect(sheet(h)).toBeNull();
  });

  it('ended by somebody else while the question stands: it goes by itself', async () => {
    const h = await ending(t, []);
    await ask(h);
    h.emitMessages([closedLine('cl1', 'system')]);
    await flush(10);
    expect(sheet(h)).toBeNull();
    expect(h.panel.contains(active(h))).toBe(true);
    expect(posted(h, 'close')).toEqual([]);
  });

  it('goes unanswered with another view, another thread and a closed panel, and never stands twice', async () => {
    const h = await ending(t, [], { past: 0 });
    for (const away of [() => h.runtime.setTab('home'), () => h.runtime.close(), () => h.runtime.__test.openConversation(PAST), () => h.runtime.__test.startNew()]) {
      h.runtime.open();
      h.runtime.__test.openConversation(CID);
      await flush(20);
      await ask(h);
      part().lent.ctx.menuNow().find((i) => i.id === 'end')!.run(toggle(h)!);
      expect(h.shadow.querySelectorAll('[data-chat-sheet]')).toHaveLength(1);
      away();
      await flush(10);
      expect(sheet(h)).toBeNull();
    }
    expect(posted(h, 'close')).toEqual([]);
  });

  it('leaves a call that covers it its own keys', async () => {
    const h = await ending(t, []);
    await ask(h);
    const host = document.createElement('div');
    host.setAttribute('data-call-host', '');
    host.innerHTML = '<button type="button">end call</button>';
    h.panel.appendChild(host);
    const arrived = vi.fn();
    h.panel.addEventListener('keydown', arrived);
    key(host.firstElementChild!, 'Tab');
    expect(arrived).toHaveBeenCalledTimes(1);
    expect(sheet(h)).not.toBeNull();
  });

  it('is not offered when it is off, before the visitor wrote, and once the chat is over', async () => {
    const shown = async (opts: ChatOptions) => {
      fresh();
      const h = await chat(t, opts);
      offer(() => ({ id: 'other', order: 1, label: 'other', run() {} }) as Item);
      return part().lent.ctx.menuNow().map((i) => i.id);
    };
    expect(await shown({ on: { menu: true, end: true } })).toContain('end');
    expect(await shown({ on: { menu: true, end: false } })).not.toContain('end');
    expect(await shown({ on: { menu: true, end: true }, messages: [said('m2', 'agent', 'سلام', 4)] })).not.toContain('end');
    expect(await shown({ on: { menu: true, end: true }, messages: [...THREAD, closedLine()] })).not.toContain('end');
    // Written again after it was closed, it is a chat to end again.
    expect(await shown({ on: { menu: true, end: true }, messages: [...THREAD, closedLine(), said('m9', 'visitor', 'یک سؤال دیگر', 0)] })).toContain('end');
  });

  it('the stylesheet not in: no question without its look, and no end', async () => {
    const h = await chat(t, { on: { end: true }, menu: 'fail' });
    await styled(h, 'error');
    await styled(h, 'error');
    expect(ids(h)).not.toContain('end');
    expect(sheet(h)).toBeNull();
  });
});
