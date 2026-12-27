/**
 * The chat's text by email, in all six templates (docs/visitor-widget/P6.md
 * §5.5, §6.6), with the shipped files. It has a switch of its own
 * (`controls.transcript`): without it nothing of it is drawn or asked for,
 * whatever the server says of the conversation. On, and offered for this
 * visitor, it asks first, naming the masked address, and sends only after a
 * yes, with the confirmation the server gave for that very address; the
 * address having changed meanwhile, it asks again. The rating card's link
 * (t2 and its skin) is the same question.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { click, flush, key, type ApiAnswer, type Dict, type Harness } from '../coreFeaturesHarness';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';
import {
  CID, PAST, SIX, THREAD, active, chat, closedLine, csat, fresh, ids, item, openPast, part, posted, sheet, toggle, type ChatOptions, type Template,
} from './chatControls';

beforeEach(() => { vi.useRealTimers(); fresh(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** The request never reached the server. */
const LOST = 'lost';
const TO = 'a•••@example.com';
const NEW = 'z•••@example.org';
const OFFER = { available: true, to: TO, confirm: 'k1' };
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const ON = { menu: true, end: true, export: true, transcript: true };
/** `text` with the address as its own left-to-right run, as plain text shows it. */
const isolated = (text: string, to = TO) => text.replace('{email}', `\u2066${to}\u2069`);
const plain = (text: string, to = TO) => text.replace('{email}', to);

const reads = (h: Harness, cid = CID) => h.fetches.filter((u) => u.includes(`/conversations/${cid}/csat?`)).length;
const keepBtn = (h: Harness) => h.q<HTMLButtonElement>('[data-sheet-keep]')!;
const goBtn = (h: Harness) => h.q<HTMLButtonElement>('[data-sheet-go]')!;
const say = (h: Harness) => h.q('[data-sheet-say]')!;
const label = (h: Harness) => item(h, 'transcript')!.querySelector('span')!.textContent;
/** A chat still going on, whose transcript the server offers; `answers` are what POST …/transcript gets, in turn. */
const going = (t: Template, answers: Array<ApiAnswer | Promise<ApiAnswer> | typeof LOST> = [], opts: ChatOptions & { transcript?: Dict } = {}) => chat(t, {
  on: ON, settle: true, identity: { identity_state: 'identified', contact: { name: 'علی', email: 'ali@example.com' } },
  route: (url) => {
    if (url.includes('/csat')) return { body: csat({ closed_id: null, rateable: false, transcript: opts.transcript ?? OFFER }) };
    if (!url.endsWith('/transcript')) return undefined;
    const next = answers.shift() ?? { status: 500, body: {} };
    return next === LOST ? Promise.reject(new TypeError('Failed to fetch')) : next;
  },
  ...opts,
});
const openMenu = async (h: Harness) => { click(toggle(h)); await flush(10); };
/** The question on screen, from the menu. */
async function ask(h: Harness): Promise<HTMLElement> {
  await openMenu(h);
  click(item(h, 'transcript'));
  await flush(3);
  return sheet(h)!;
}

describe.each(SIX)('$id', (t) => {
  const W = CONTROL_WORDS[t.locale];

  it('switched off: not drawn, not asked for, not sent, whatever the server offers', async () => {
    const off = { menu: true, end: true, export: true, rating: 'stars' };
    const h = await going(t, [], { on: off });
    await openMenu(h);
    expect(ids(h)).toEqual(['sound', 'pdf', 'end']);
    expect(reads(h)).toBe(0);
    // Asked for all the same (a press that stood there before), it is nothing.
    part().ui.transcript(toggle(h)!);
    expect(sheet(h)).toBeNull();
    fresh();
    const over = await going(t, [], { on: off, messages: [...THREAD, closedLine()], route: (url) => (url.includes('/csat') ? { body: csat({ transcript: OFFER }) } : undefined) });
    expect(over.q('[data-csat]')).not.toBeNull();
    expect(over.q('[data-csat-transcript]')).toBeNull();
    await openMenu(over);
    expect(ids(over)).toEqual(['sound', 'pdf']);
    expect([...posted(h, 'transcript'), ...posted(over, 'transcript')]).toEqual([]);
  });

  it('on, and not for this visitor: no item', async () => {
    for (const transcript of [{ available: false, to: null }, { available: true, to: null }]) {
      fresh();
      const h = await going(t, [], { transcript });
      await openMenu(h);
      expect(ids(h)).toEqual(['sound', 'pdf', 'end']);
      expect(reads(h)).toBe(1); // (asked, and answered no)
    }
  });

  it('asks first, with the masked address; saying no sends nothing', async () => {
    const h = await going(t);
    await openMenu(h);
    expect(ids(h)).toEqual(['sound', 'pdf', 'transcript', 'end']);
    expect(label(h)).toBe(W.transcript);
    expect(reads(h)).toBe(1);
    click(toggle(h));
    for (const no of [() => click(keepBtn(h)), () => key(active(h)!, 'Escape'), () => click(sheet(h)!.parentElement)]) {
      const node = await ask(h);
      expect(node.getAttribute('data-chat-sheet')).toBe('transcript');
      expect(node.getAttribute('role')).toBe('dialog');
      expect(h.shadow.getElementById(node.getAttribute('aria-labelledby')!)!.textContent).toBe(W.transcript);
      expect(h.shadow.getElementById(node.getAttribute('aria-describedby')!)!.textContent).toBe(plain(W.transcriptAsk));
      // The address is a run of its own, whatever way the sentence reads.
      expect([node.querySelector('b')!.textContent, node.querySelector('b')!.getAttribute('dir')]).toEqual([TO, 'ltr']);
      expect(h.panel.textContent).not.toContain('ali@example.com');
      expect([keepBtn(h).textContent, goBtn(h).textContent]).toEqual([W.cancel, W.transcriptSend]);
      expect(goBtn(h).hasAttribute('data-danger')).toBe(false);
      expect(active(h)).toBe(keepBtn(h));
      no();
      await flush(3);
      expect(sheet(h)).toBeNull();
      expect(active(h)).toBe(toggle(h));
      expect(h.runtime.isOpen()).toBe(true);
    }
    expect(posted(h, 'transcript')).toEqual([]);
    expect(reads(h)).toBe(1);
  });

  it('sends once after a yes, with the confirmation of that address, and says where it went', async () => {
    let answer: (a: ApiAnswer) => void = () => {};
    const h = await going(t, [new Promise<ApiAnswer>((r) => { answer = r; })]);
    await ask(h);
    click(goBtn(h));
    click(goBtn(h));
    await flush(5);
    expect(posted(h, 'transcript')).toEqual([{ workspace_id: 'ws-test', confirm: 'k1', locale: t.locale, tz: TZ }]);
    expect([keepBtn(h).getAttribute('aria-disabled'), goBtn(h).getAttribute('aria-busy')]).toEqual(['true', 'true']);
    expect(item(h, 'transcript')!.getAttribute('aria-disabled')).toBe('true');
    answer({ body: { ok: true, to: TO } });
    await flush(10);
    expect(say(h).textContent).toBe(plain(W.transcriptSent));
    expect(say(h).querySelector('b')!.getAttribute('dir')).toBe('ltr');
    expect(goBtn(h).hidden).toBe(true);
    expect(active(h)).toBe(keepBtn(h));
    expect(keepBtn(h).textContent).not.toBe(W.cancel); // (nothing is left to cancel: it closes)
    click(keepBtn(h));
    await flush(3);
    expect(sheet(h)).toBeNull();
    expect(active(h)).toBe(toggle(h));
    // The item says it too, and sends nothing more.
    await openMenu(h);
    expect(label(h)!.replace(/[\u2066\u2069]/g, '')).toBe(plain(W.transcriptSent));
    if (!t.own) expect(label(h)).toBe(isolated(W.transcriptSent));
    expect(item(h, 'transcript')!.getAttribute('aria-disabled')).toBe('true');
    click(item(h, 'transcript'));
    await flush(5);
    expect(sheet(h)).toBeNull();
    expect(posted(h, 'transcript')).toHaveLength(1);
  });

  it('the address changed meanwhile: asked again with the new one, and nothing was sent to it unasked', async () => {
    const h = await going(t, [{ status: 409, body: { error: 'recipient_changed', code: 'RECIPIENT_CHANGED', to: NEW, confirm: 'k2' } }, { body: { ok: true, to: NEW } }]);
    const node = await ask(h);
    click(goBtn(h));
    await flush(10);
    expect(say(h).textContent).toBe(plain(W.transcriptChanged, NEW));
    expect(node.querySelector('h3 + div')!.hasAttribute('hidden')).toBe(true); // (the old address is not on screen any more)
    expect(active(h)).toBe(keepBtn(h));
    expect(goBtn(h).getAttribute('aria-disabled')).toBe('false');
    expect(posted(h, 'transcript')).toHaveLength(1);
    click(goBtn(h));
    await flush(10);
    expect(posted(h, 'transcript').map((b) => b.confirm)).toEqual(['k1', 'k2']);
    expect(say(h).textContent).toBe(plain(W.transcriptSent, NEW));
  });

  for (const [what, answer] of [
    ['502', { status: 502, body: { error: 'send_failed' } }],
    ['500', { status: 500, body: {} }],
    ['429 rate_limited', { status: 429, body: { error: 'rate_limited', retry_after: 300 } }],
    ['no answer from the network', LOST],
  ] as Array<[string, ApiAnswer | typeof LOST]>) {
    it(`${what}: said, and it can be tried again`, async () => {
      const h = await going(t, [answer, { body: { ok: true, to: TO } }]);
      await ask(h);
      click(goBtn(h));
      await flush(10);
      expect(say(h).textContent).toBe(W.transcriptFailed);
      expect([keepBtn(h).getAttribute('aria-disabled'), goBtn(h).getAttribute('aria-disabled'), goBtn(h).hidden]).toEqual(['false', 'false', false]);
      click(keepBtn(h));
      await ask(h); // from the menu again, too
      click(goBtn(h));
      await flush(10);
      expect(posted(h, 'transcript')).toHaveLength(2);
      expect(say(h).textContent).toBe(plain(W.transcriptSent));
    });
  }

  for (const [status, error] of [[429, 'limit_reached'], [429, 'workspace_limit'], [409, 'no_email'], [409, 'nothing_to_send'], [403, 'transcript_disabled'], [503, 'email_unavailable']] as const) {
    it(`${status} ${error}: said, and nothing is left to press`, async () => {
      const h = await going(t, [{ status, body: { error } }]);
      await ask(h);
      click(goBtn(h));
      await flush(10);
      expect(say(h).textContent).toBe(W.transcriptFailed);
      expect(goBtn(h).hidden).toBe(true);
      click(keepBtn(h));
      await openMenu(h);
      expect(item(h, 'transcript')!.getAttribute('aria-disabled')).toBe('true');
      click(item(h, 'transcript'));
      await flush(3);
      expect(sheet(h)).toBeNull();
      expect(posted(h, 'transcript')).toHaveLength(1);
    });
  }

  it('the question put away before the answer: one line says what became of it', async () => {
    let answer: (a: ApiAnswer) => void = () => {};
    const h = await going(t, [new Promise<ApiAnswer>((r) => { answer = r; })]);
    await ask(h);
    click(goBtn(h));
    h.runtime.setTab('home');
    await flush(5);
    expect(sheet(h)).toBeNull();
    answer({ body: { ok: true, to: TO } });
    await flush(10);
    expect(h.q('[data-chat-note]')!.textContent).toBe(isolated(W.transcriptSent));
  });

  it('for an earlier chat too, about that chat', async () => {
    const h = await going(t, [{ body: { ok: true, to: TO } }], { past: 0 });
    await openPast(h);
    await openMenu(h);
    expect(ids(h)).toEqual(['pdf', 'transcript']);
    click(item(h, 'transcript'));
    await flush(3);
    click(goBtn(h));
    await flush(5);
    expect(h.posts.filter((p) => p.url.endsWith('/transcript')).map((p) => p.url)).toEqual([`https://api.test/api/widget/conversations/${PAST}/transcript`]);
  });
});

describe.each(SIX.filter((t) => t.own))('$id: the workspace\'s own "transcript by email" option', (t) => {
  it('off, there is none of it', async () => {
    const h = await going(t, [], { config: { templateOptions: { transcriptEmail: false } } });
    await openMenu(h);
    expect(ids(h)).toEqual(['sound', 'pdf', 'end']);
    expect(reads(h)).toBe(0);
  });
});

describe.each(SIX.filter((t) => t.renderer === 't2'))('$id: the rating card\'s link', (t) => {
  const W = CONTROL_WORDS[t.locale];
  const over = (answers: ApiAnswer[], extra: ChatOptions = {}) => going(t, answers, {
    messages: [...THREAD, closedLine()],
    route: (url) => (url.includes('/csat') ? { body: csat({ transcript: OFFER }) } : url.endsWith('/transcript') ? answers.shift() : undefined), ...extra,
  });
  const link = (h: Harness) => h.q<HTMLButtonElement>('[data-csat] [data-csat-transcript]');

  it('is the same question; the focus comes back to the link, or to the card once it is gone', async () => {
    const h = await over([{ body: { ok: true, to: TO } }]);
    link(h)!.focus();
    click(link(h));
    await flush(3);
    expect(sheet(h)!.getAttribute('data-chat-sheet')).toBe('transcript');
    expect(posted(h, 'transcript')).toEqual([]);
    h.emitTyping(); // (the card may be painted anew under it)
    await flush(5);
    click(keepBtn(h));
    await flush(3);
    expect(active(h)).toBe(link(h));
    click(link(h));
    await flush(3);
    click(goBtn(h));
    await flush(10);
    expect(posted(h, 'transcript')).toMatchObject([{ confirm: 'k1' }]);
    click(keepBtn(h));
    await flush(3);
    expect(link(h)).toBeNull();
    expect(h.q('[data-csat]')!.textContent!.replace(/[\u2066\u2069]/g, '')).toContain(plain(W.transcriptSent));
    expect(active(h)).toBe(h.q('[data-csat]'));
  });

  it('comes with the module that asks, not before it', async () => {
    const h = await over([], { menu: 'fail' });
    expect(h.q('[data-csat]')).not.toBeNull();
    expect(link(h)).toBeNull();
  });
});
