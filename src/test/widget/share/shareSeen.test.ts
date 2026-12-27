/**
 * What a screen shown in a call looks like to the visitor (docs/visitor-
 * widget/P7.md §7.3), with the SHIPPED runtime-share.js:
 *
 *  - the operator's screen, as the room brings it, whole and as it is;
 *  - the visitor's own, small, and never the whole screen with itself in it;
 *  - the line that says it is shown, and the operator's question, both where
 *    the visitor is, whatever the widget's own size;
 *  - what a small card has no room for;
 *  - what assistive technology is told, and the visitor's keyboard.
 *
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settle } from '../../callWidget/mountCallWidget';
import { SCREEN_SHARE_LIMITS, SHARE_TOPIC, readShareMessage, shareMessage } from '../../../../shared/callScreenShare';
import { W, closeSharePages, fakeTimers, sharePage, sharing, wait, words, type SharePage } from './sharePage';

beforeEach(() => { fakeTimers(); });
afterEach(() => { closeSharePages(); vi.useRealTimers(); });

const video = (p: SharePage, fig: 'shown' | 'preview') => p.node.querySelector<HTMLVideoElement>(`[data-share-${fig}] video`)!;
const hidden = (p: SharePage, fig: 'shown' | 'preview') => p.node.querySelector<HTMLElement>(`[data-share-${fig}]`)!.hidden;

describe('the operator\'s screen', () => {
  it.each(['is there already', 'comes later'])('%s: in its picture, with whose it is, and nothing to start beside it', async (when) => {
    const p = await sharePage({ ...(when === 'comes later' ? {} : { before: (room) => { room.show('operator:a1'); } }) });
    if (when === 'comes later') {
      expect(hidden(p, 'shown')).toBe(true);
      p.room.show('operator:a1');
      expect(p.changed()).toBe(1);
    }
    const track = [...p.room.remoteParticipants.get('operator:a1')!.trackPublications.values()].find((pub) => pub.source === 'screen_share')!.track as unknown as { on: Set<unknown> };
    expect([...track.on]).toEqual([video(p, 'shown')]);
    expect(p.ui.state()).toEqual({ mine: 'off', shown: 'theirs', can: true, why: W.screen_share_busy });
    expect(p.node.getAttribute('data-shown')).toBe('theirs');
    expect(p.node.querySelector('[data-share-shown] figcaption')!.textContent).toBe(W.viewing);
    expect(p.button('start')).toBeNull();
    expect([p.text('why'), p.text('warn')]).toEqual(['', '']);
    // It makes no sound of its own, and plays without a gesture on a phone.
    expect([video(p, 'shown').muted, video(p, 'shown').hasAttribute('playsinline'), video(p, 'shown').hasAttribute('autoplay')]).toEqual([true, true, true]);
  });

  it('a phone and a browser that cannot show one see it the same way', async () => {
    const p = await sharePage({ picks: undefined });
    expect(p.node.hidden).toBe(true);
    p.room.show('operator:a1');
    expect(p.node.hidden).toBe(false);
    expect(hidden(p, 'shown')).toBe(false);
    expect(p.text('shown')).toContain(W.viewing);
  });

  it('a camera and a microphone are the call\'s own, never its', async () => {
    const p = await sharePage();
    const o = p.room.join('operator:b2', { video: true });
    for (const pub of o.trackPublications.values()) p.room.emit('trackSubscribed', pub.track, pub, o);
    expect(hidden(p, 'shown')).toBe(true);
    expect(p.ui.state().shown).toBeNull();
    for (const pub of o.trackPublications.values()) p.room.emit('trackUnsubscribed', pub.track, pub, o);
    expect(p.changed()).toBe(0);
  });

  it('it is over: the picture goes, the button is back, and the server is asked who may show now', async () => {
    const p = await sharePage({ view: { holder: 'operator', mine: false, blocked: 'screen_share_busy' }, before: (room) => { room.show('operator:a1'); } });
    p.room.hide('operator:a1');
    expect(p.ui.state()).toEqual({ mine: 'off', shown: null, can: true, why: '' });
    expect(p.button('start')!.hasAttribute('aria-disabled')).toBe(false);
    await wait(500);
    expect(p.asked.map((a) => a.what)).toEqual(['GET']);
  });

  it('another one takes its place without a moment of the old picture', async () => {
    const p = await sharePage();
    p.room.join('operator:b2');
    const first = p.room.show('operator:a1');
    const second = p.room.show('operator:b2');
    expect([first.on.size, second.on.size]).toEqual([0, 1]);
    p.room.hide('operator:a1');
    expect(p.ui.state().shown).toBe('theirs');
    p.room.hide('operator:b2');
    expect(p.ui.state().shown).toBeNull();
  });

  it('full screen by a press, where the browser can; left when the picture goes', async () => {
    const p = await sharePage({ fullscreen: true, before: (room) => { room.show('operator:a1'); } });
    expect(p.button('full')!.textContent).toBe(W.full);
    p.press('full');
    expect((video(p, 'shown').requestFullscreen as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    p.room.hide('operator:a1');
    expect(p.doc.exitFullscreen).toHaveBeenCalledTimes(1);
    const other = await sharePage({ before: (room) => { room.show('operator:a1'); } });
    expect(other.button('full')).toBeNull();
  });

  it('an iPhone\'s own full screen: by the picture\'s own way in and out', async () => {
    const p = await sharePage({ before: (room) => { room.show('operator:a1'); } });
    const v = video(p, 'shown') as HTMLVideoElement & { webkitEnterFullscreen?: () => void; webkitExitFullscreen?: () => void; webkitDisplayingFullscreen?: boolean };
    v.webkitEnterFullscreen = vi.fn(() => { v.webkitDisplayingFullscreen = true; });
    v.webkitExitFullscreen = vi.fn();
    p.ui.set({});
    p.press('full');
    expect(v.webkitEnterFullscreen).toHaveBeenCalledTimes(1);
    p.room.hide('operator:a1');
    expect(v.webkitExitFullscreen).toHaveBeenCalledTimes(1);
  });

  it('a browser that refuses full screen leaves the picture as it was', async () => {
    const p = await sharePage({ fullscreen: true, before: (room) => { room.show('operator:a1'); } });
    video(p, 'shown').requestFullscreen = () => Promise.reject(new TypeError('not allowed'));
    p.press('full');
    video(p, 'shown').requestFullscreen = () => { throw new TypeError('not allowed'); };
    p.press('full');
    await settle();
    expect(p.ui.state().shown).toBe('theirs');
  });
});

describe('the visitor\'s own screen', () => {
  it.each(['window', 'browser'] as const)('a %s they picked: small, beside Stop', async (picks) => {
    const p = await sharing({ picks });
    expect(p.ui.state()).toMatchObject({ mine: 'live', shown: 'preview', why: '' });
    expect([...p.screen().on]).toEqual([video(p, 'preview')]);
    expect(p.node.querySelector('[data-share-preview] figcaption')!.textContent).toBe(W.preview);
    p.ui.stop();
    expect(p.screen().on.size).toBe(0);
    expect(p.ui.state().shown).toBeNull();
  });

  it('the whole screen: no picture, which would show itself without an end', async () => {
    const p = await sharing({ picks: 'monitor' });
    expect(p.ui.state()).toMatchObject({ mine: 'live', shown: null });
    expect(hidden(p, 'preview')).toBe(true);
    expect(p.screen().on.size).toBe(0);
    expect(p.button('stop')).not.toBeNull();
  });
});

describe('the line that says it is shown', () => {
  it('stands outside the call\'s own screen, loud once, as a call surface, from the first moment the others see it', async () => {
    const p = await sharePage({ publishing: () => new Promise<void>((r) => { shown = r; }) });
    let shown!: () => void;
    p.press('start');
    await settle();
    expect(p.bar.hidden).toBe(true);
    shown();
    await settle();
    expect(p.bar.hidden).toBe(false);
    expect(p.bar.parentElement).toBe(p.doc.body);
    expect(p.bar.hasAttribute('data-call-surface')).toBe(true);
    const line = p.bar.querySelector('[data-share-line]')!;
    expect([line.getAttribute('role'), line.textContent]).toEqual(['alert', W.live]);
    // Nothing of the question stands in it.
    expect([...p.bar.querySelectorAll<HTMLElement>('button')].filter((b) => !b.hidden).map((b) => b.textContent)).toEqual([W.stop]);
    // It does not say it again while it goes on.
    const heard = new p.win.MutationObserver(() => {});
    heard.observe(line, { childList: true, characterData: true, subtree: true });
    await wait(4 * SCREEN_SHARE_LIMITS.checkEveryMs);
    p.ui.set({});
    expect(heard.takeRecords()).toEqual([]);
  });
});

describe('the operator asks to see the screen', () => {
  const ask = shareMessage('ask');

  it('a line, what others will see, and two answers; nothing starts by itself, and it goes after a minute', async () => {
    const p = await sharePage();
    p.room.say('operator:a1', ask);
    expect(p.bar.getAttribute('data-mode')).toBe('asked');
    expect(p.text('line')).toBe(W.asked);
    expect(p.bar.textContent).toContain(W.warn);
    expect([p.button('accept')!.textContent, p.button('decline')!.textContent]).toEqual([W.share, W.decline]);
    await wait(SCREEN_SHARE_LIMITS.askShownMs - 100);
    expect(p.bar.hidden).toBe(false);
    await wait(200);
    expect(p.bar.hidden).toBe(true);
    expect(p.lk.captures).toEqual([]);
    expect(p.posts()).toEqual([]);
    // Silence is no answer to the operator either.
    expect(p.room.localParticipant.sent).toEqual([]);
  });

  it('yes is the click that starts it, with the browser\'s own question', async () => {
    const p = await sharePage();
    p.room.say('operator:a1', ask);
    p.button('accept')!.focus();
    p.press('accept');
    expect(p.lk.captures).toHaveLength(1);
    expect(p.bar.hidden).toBe(true);
    await settle();
    expect(p.ui.state().mine).toBe('live');
    // (Whoever answered with the keyboard is at Stop, not nowhere: the button they pressed is gone.)
    p.button('stop');
    expect(p.room.localParticipant.sent).toEqual([]);
  });

  it('no is told to the room, and is all that happens', async () => {
    const p = await sharePage();
    p.room.say('operator:a1', ask);
    p.press('decline');
    expect(p.bar.hidden).toBe(true);
    expect(p.room.localParticipant.sent).toEqual([{ text: shareMessage('no'), reliable: true, topic: SHARE_TOPIC }]);
    expect(readShareMessage(p.room.localParticipant.sent[0].text)).toBe('no');
    expect(p.lk.captures).toEqual([]);
    // Asked again, it stands again.
    p.room.say('operator:a1', ask);
    expect(p.bar.hidden).toBe(false);
  });

  it('a room that cannot carry the answer: the question goes all the same', async () => {
    const p = await sharePage();
    p.room.localParticipant.publishData = () => { throw new Error('no data channel'); };
    p.room.say('operator:a1', ask);
    p.press('decline');
    p.room.localParticipant.publishData = () => Promise.reject(new Error('no data channel'));
    p.room.say('operator:a1', ask);
    p.press('decline');
    await settle();
    expect(p.bar.hidden).toBe(true);
  });

  it.each([
    ['another topic', 'operator:a1', ask, 'chat'],
    ['another word', 'operator:a1', '{"v":1,"t":"no"}', SHARE_TOPIC],
    ['another version', 'operator:a1', '{"v":2,"t":"ask"}', SHARE_TOPIC],
    ['no JSON', 'operator:a1', 'ask', SHARE_TOPIC],
    ['null', 'operator:a1', 'null', SHARE_TOPIC],
    ['a long one', 'operator:a1', `{"v":1,"t":"ask","x":"${'y'.repeat(300)}"}`, SHARE_TOPIC],
    ['another visitor', 'visitor:x', ask, SHARE_TOPIC],
    ['a name that only contains it', 'visitor:operator:x', ask, SHARE_TOPIC],
    ['nobody in the room', 'operator:unknown', ask, SHARE_TOPIC],
  ])('%s asks nothing', async (_name, who, text, topic) => {
    const p = await sharePage();
    p.room.join('visitor:x');
    p.room.join('visitor:operator:x');
    p.room.say(who, text, topic);
    expect(p.bar.hidden).toBe(true);
  });

  it('nobody is asked for what they cannot do: a phone, a share that is on, a screen on show, a recording', async () => {
    const phone = await sharePage({ picks: undefined });
    phone.room.say('operator:a1', ask);
    const on = await sharing();
    on.room.say('operator:a1', ask);
    const theirs = await sharePage({ before: (room) => { room.show('operator:a1'); } });
    theirs.room.say('operator:a1', ask);
    const recorded = await sharePage({ before: (room) => { room.isRecording = true; } });
    recorded.room.say('operator:a1', ask);
    expect([phone, on, theirs, recorded].map((p) => p.bar.getAttribute('data-mode'))).toEqual([null, 'live', null, null]);
  });

  it('while the server\'s last word was no it is asked first: the question shows when that is over, and not while it stands', async () => {
    const p = await sharePage({ view: { holder: null, mine: false, blocked: 'call_recording' } });
    p.room.say('operator:a1', ask);
    expect(p.bar.hidden).toBe(true);
    await settle();
    expect(p.asked.map((a) => a.what)).toEqual(['GET']);
    expect([p.bar.hidden, p.text('line')]).toEqual([false, W.asked]);

    const saved = await sharePage({ view: { holder: null, mine: false, blocked: 'call_recording' } });
    saved.server.recording = true;
    saved.room.say('operator:a1', ask);
    await settle();
    expect(saved.bar.hidden).toBe(true);
    // Over within the question's minute: it is still open for the operator, so it shows.
    saved.server.recording = false;
    await wait(SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(saved.bar.hidden).toBe(false);
    await wait(SCREEN_SHARE_LIMITS.askShownMs - SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(saved.bar.hidden).toBe(true);
    expect([p, saved].flatMap((one) => one.lk.captures)).toEqual([]);
  });

  it('it goes when it can no longer be answered', async () => {
    const p = await sharePage();
    p.room.say('operator:a1', ask);
    p.room.record(true);
    expect(p.bar.hidden).toBe(true);
    p.room.record(false);
    expect(p.bar.hidden).toBe(true);
    p.room.say('operator:a1', ask);
    expect(p.bar.hidden).toBe(false);
    p.room.emit('signalReconnecting');
    expect(p.bar.hidden).toBe(true);
  });

  it('an admin who supervises may ask too', async () => {
    const p = await sharePage();
    p.room.join('admin:z9');
    p.room.say('admin:z9', ask);
    expect(p.bar.hidden).toBe(false);
  });
});

describe('a question while a screen is shown', () => {
  it('has nothing to ask, and does not wait for the end of it', async () => {
    const p = await sharing();
    p.room.say('operator:a1', shareMessage('ask'));
    expect(p.bar.getAttribute('data-mode')).toBe('live');
    expect(p.bar.textContent).toBe(`${W.live}${W.stop}`);
    p.ui.stop();
    await settle();
    expect(p.bar.hidden).toBe(true);
  });
});

describe('the call is a small card', () => {
  it('the picture alone: no button, no sentence, no preview; the line stays where it is', async () => {
    const p = await sharing({ picks: 'window' });
    p.ui.set({ mini: true });
    expect(p.node.hasAttribute('data-mini')).toBe(true);
    expect([...p.node.querySelectorAll<HTMLElement>('button')].filter((b) => !b.hidden)).toEqual([]);
    expect(p.ui.state()).toMatchObject({ mine: 'live', shown: null });
    expect(p.screen().on.size).toBe(0);
    expect(p.node.hidden).toBe(true);
    expect(p.bar.hidden).toBe(false);
    expect(p.bar.querySelector<HTMLElement>('[data-share-stop]')!.hidden).toBe(false);
    p.ui.set({ mini: false });
    expect(p.ui.state().shown).toBe('preview');

    const seen = await sharePage({ fullscreen: true, before: (room) => { room.show('operator:a1'); } });
    seen.ui.set({ mini: true });
    expect(seen.node.hidden).toBe(false);
    expect(hidden(seen, 'shown')).toBe(false);
    expect(seen.button('full')).toBeNull();
    expect(seen.node.querySelector<HTMLElement>('[data-share-shown] figcaption')!.hidden).toBe(true);
  });

  it('a question asked meanwhile is answered from there', async () => {
    const p = await sharePage();
    p.ui.set({ mini: true });
    p.room.say('operator:a1', shareMessage('ask'));
    p.press('accept');
    await settle();
    expect(p.ui.state().mine).toBe('live');
  });
});

describe('moved in the page', () => {
  it('a picture that was taken out of it plays again when the host says so', async () => {
    const p = await sharePage({ before: (room) => { room.show('operator:a1'); } });
    const play = p.win.HTMLMediaElement.prototype.play as ReturnType<typeof vi.fn>;
    play.mockClear();
    p.doc.body.appendChild(p.node);
    p.ui.set({});
    // (jsdom's pictures are paused; only the one on show is asked to play.)
    expect(play.mock.contexts).toEqual([video(p, 'shown')]);
    play.mockImplementation(() => Promise.reject(new Error('not yet')));
    p.ui.set({});
    await settle();
  });
});

describe('what assistive technology is told', () => {
  it('news in a status line that is always in the page; the reason and what others see describe the button', async () => {
    const p = await sharePage();
    const say = p.node.querySelector<HTMLElement>('[data-share-say]')!;
    expect([say.getAttribute('role'), say.hidden, say.textContent]).toEqual(['status', false, '']);
    const start = p.button('start')!;
    expect(start.type).toBe('button');
    const told = start.getAttribute('aria-describedby')!.split(' ').map((id) => p.q(`#${id}`)!);
    expect(told.map((el) => el.textContent)).toContain(W.warn);
    for (const svg of p.doc.querySelectorAll('.gs-share svg, .gs-share-bar svg')) expect(svg.getAttribute('aria-hidden')).toBe('true');
    // Every button has words, whatever is on show; none is an icon alone.
    p.press('start');
    await settle();
    for (const b of p.doc.querySelectorAll<HTMLButtonElement>('button')) if (!b.closest('[hidden]')) expect(b.textContent!.trim()).not.toBe('');
  });

  it('the keyboard stays where it was while the button becomes Stop and Start again', async () => {
    const p = await sharePage();
    const start = p.button('start')!;
    start.focus();
    p.press('start');
    await settle();
    expect(p.doc.activeElement).toBe(p.node.querySelector('[data-share-stop]'));
    expect(p.doc.activeElement).toBe(start);
    p.press('stop');
    expect(p.doc.activeElement).toBe(p.button('start'));
  });

  it('who answered the question with the keyboard stands at Stop once it is shown', async () => {
    const p = await sharePage();
    p.room.say('operator:a1', shareMessage('ask'));
    const accept = p.button('accept')!;
    accept.focus();
    p.press('accept');
    // A browser takes the focus off a button that is hidden; jsdom leaves it there.
    accept.blur();
    await settle();
    expect(p.doc.activeElement).toBe(p.bar.querySelector('[data-share-stop]'));
  });

  it('the bar goes and the keyboard that was in it is at the call\'s own button: after Stop, after "not now", and when it is ended from elsewhere', async () => {
    const p = await sharing();
    p.button('stop');
    const halt = p.bar.querySelector<HTMLElement>('[data-share-stop]')!;
    halt.focus();
    halt.click();
    expect(p.bar.hidden).toBe(true);
    expect(p.doc.activeElement).toBe(p.button('start'));
    p.room.say('operator:a1', shareMessage('ask'));
    p.button('decline')!.focus();
    p.press('decline');
    expect(p.doc.activeElement).toBe(p.button('start'));

    const other = await sharing();
    const larger = other.node.parentElement!.insertBefore(other.doc.createElement('button'), other.node);
    other.bar.querySelector<HTMLElement>('[data-share-stop]')!.focus();
    other.room.emit('signalReconnecting');
    // (The line is down, so there is no button to share: the first one of the call's screen.)
    expect(other.doc.activeElement).toBe(larger);
    // Whoever is somewhere else stays there.
    const third = await sharing();
    const field = third.doc.body.appendChild(third.doc.createElement('input'));
    field.focus();
    third.ui.stop();
    expect(third.doc.activeElement).toBe(field);
  });

  it('on the small card it is at the card\'s own first button, and a picker that was closed brings it back as well', async () => {
    const p = await sharing();
    const large = p.node.parentElement!.insertBefore(p.doc.createElement('button'), p.node);
    p.ui.set({ mini: true });
    p.bar.querySelector<HTMLElement>('[data-share-stop]')!.focus();
    p.ui.stop();
    expect(p.doc.activeElement).toBe(large);

    const refused = await sharePage({ picks: 'NotAllowedError' });
    refused.room.say('operator:a1', shareMessage('ask'));
    const accept = refused.button('accept')!;
    accept.focus();
    refused.press('accept');
    accept.blur(); // as a browser does with a button that is hidden
    await settle();
    expect(refused.ui.state().mine).toBe('off');
    expect(refused.doc.activeElement).toBe(refused.button('start'));
  });

  it('says it only when something changed', async () => {
    const p = await sharing();
    const n = p.changed();
    p.ui.set({});
    p.room.permit(true);
    await wait(2 * SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(p.changed()).toBe(n);
    p.ui.stop();
    expect(p.changed()).toBe(n + 1);
  });
});

describe('both brands\' builds', () => {
  it.each(['iran', 'respok'] as const)('%s: the same module, with the words it is given', async (shipped) => {
    const p = await sharing({ shipped, words: words('tr'), locale: 'tr', picks: 'window' });
    expect(p.text('line')).toBe(words('tr').live);
    p.room.emit('signalReconnecting');
    await settle();
    expect(p.posts()).toEqual(['claim', 'stop interrupted']);
    expect(p.text('say')).toBe(words('tr').interrupted);
  }, 60_000);

  it('it reaches no network and no storage by itself', () => {
    const source = readFileSync(resolve(process.cwd(), 'public/widget/runtime-share.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(source).not.toMatch(/\bfetch\b|XMLHttpRequest|localStorage|sessionStorage|indexedDB|cookie|console\./);
  });
});
