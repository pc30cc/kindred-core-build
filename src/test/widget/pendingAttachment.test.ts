/**
 * The composer's one pending attachment (a picked file, a pasted picture or a
 * recorded voice note), driven through the shipped runtime.js:
 *  - what the visitor removed is gone, whatever its upload answers later;
 *  - one press on the microphone opens one device, and it is always let go;
 *  - it records only while the composer that shows it is in front of the
 *    visitor, and the note then waits there;
 *  - text pasted with a picture of itself is pasted as text;
 *  - a voice note that failed, or a microphone refused, says so in every
 *    template and can be tried again.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, type ApiAnswer, type BootOptions, type Harness } from './coreFeaturesHarness';

beforeEach(() => { resetWindow(); });
afterEach(() => { vi.restoreAllMocks(); });

const RENDERERS = ['default', 't1', 't2'] as const;
const ATTACHMENTS = { enabled: true, voiceNotesEnabled: true, allowedMimes: ['image/png', 'application/pdf'], maxSizeMb: 1 };

async function openChat(opts: BootOptions = {}): Promise<Harness> {
  const h = boot({ media: true, ...opts, config: { attachments: ATTACHMENTS, ...(opts.config || {}) } });
  await flush(20);
  h.runtime.__test.setConnectionState('online');
  h.runtime.setTab('chat');
  await flush(20);
  return h;
}

const pdf = (name: string) => new File([name], name, { type: 'application/pdf' });
function pick(h: Harness, file: File) {
  const input = h.q('[data-attach-input]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  input.dispatchEvent(new Event('change'));
}
/** The upload reads the file with a FileReader, which takes jsdom a few real milliseconds. */
const settle = async () => { await new Promise((r) => setTimeout(r, 60)); await flush(20); };

const hidden = (h: Harness, sel: string) => h.q<HTMLElement>(sel)!.hidden;
const text = (h: Harness, sel: string) => h.q(sel)!.textContent || '';
const sent = (h: Harness) => h.posts.filter((p) => p.url === 'chat:sendMessage').map((p) => ({ text: p.body.text, attachmentId: p.body.attachmentId ?? null }));
const uploads = (h: Harness) => h.posts.filter((p) => /\/attachments\/[^/]+\/upload/.test(p.url)).map((p) => p.url);

/** Every /attachments/init waits for its own release; its id is the file's name. */
function heldInits() {
  const release: Array<() => void> = [];
  const api = (url: string, init?: RequestInit): Promise<ApiAnswer> | undefined => {
    if (!url.includes('/attachments/init')) return undefined;
    const name = (JSON.parse(String(init!.body)) as { file_name: string }).file_name;
    return new Promise((res) => { release.push(() => res({ body: { attachment_id: 'id-of-' + name } })); });
  };
  return { api, release };
}

/** Microphones the test hands out: each press's stream waits for its own answer. */
function microphones() {
  const asked: Array<{ stopped: boolean; allow: () => void; refuse: () => void }> = [];
  const media = navigator.mediaDevices as unknown as { getUserMedia: () => Promise<unknown> };
  media.getUserMedia = () => new Promise((res, rej) => {
    const mic = {
      stopped: false,
      allow: () => res({ getTracks: () => [{ stop() { mic.stopped = true; } }] }),
      refuse: () => rej(new Error('NotAllowedError')),
    };
    asked.push(mic);
  });
  return asked;
}

describe('an attachment the visitor removed', () => {
  it('does not come back when its upload answers, and is not sent with the next message', async () => {
    const inits = heldInits();
    const h = await openChat({ api: inits.api });
    pick(h, pdf('wrong.pdf'));
    await flush();
    expect(hidden(h, '[data-attach-preview]')).toBe(false);

    click(h.q('[data-attach-remove]'));
    inits.release[0]();
    await settle();
    expect(hidden(h, '[data-attach-preview]')).toBe(true);
    expect(uploads(h)).toEqual([]);

    typeInto(h.q<HTMLTextAreaElement>('[data-msg-input]')!, 'hello');
    click(h.q('[data-send-btn]'));
    await flush(20);
    expect(sent(h)).toEqual([{ text: 'hello', attachmentId: null }]);
  });

  it('nor when its upload fails after the removal', async () => {
    let fail: () => void = () => {};
    const h = await openChat({
      api: (url) => (/\/attachments\/[^/]+\/upload/.test(url)
        ? new Promise((res) => { fail = () => res({ status: 500, body: {} }); })
        : undefined),
    });
    pick(h, pdf('wrong.pdf'));
    await settle();
    expect(uploads(h)).toHaveLength(1);
    click(h.q('[data-attach-remove]'));
    fail();
    await settle();
    expect(hidden(h, '[data-attach-preview]')).toBe(true);
  });

  it('never stands in for the file picked after it: the one on screen is the one sent', async () => {
    const inits = heldInits();
    const h = await openChat({ api: inits.api });
    pick(h, pdf('A.pdf'));
    await flush();
    click(h.q('[data-attach-remove]'));
    pick(h, pdf('B.pdf'));
    await flush();

    inits.release[0]();
    await settle();
    expect(text(h, '[data-attach-name]')).toBe('B.pdf');
    click(h.q('[data-send-btn]'));
    await flush(20);
    expect(sent(h)).toEqual([]); // B is still on its way

    inits.release[1]();
    await settle();
    click(h.q('[data-send-btn]'));
    await flush(20);
    expect(sent(h)).toEqual([{ text: '', attachmentId: 'id-of-B.pdf' }]);
  });

  it('a deleted voice note stays deleted', async () => {
    const inits = heldInits();
    const h = await openChat({ api: inits.api });
    click(h.q('[data-mic-btn]'));
    await flush();
    click(h.q('[data-rec-stop]'));
    await flush();
    expect(hidden(h, '[data-vn-bar]')).toBe(false);
    click(h.q('[data-vn-delete]'));
    inits.release[0]();
    await settle();
    expect(hidden(h, '[data-vn-bar]')).toBe(true);
    expect(hidden(h, '[data-attach-preview]')).toBe(true);
    typeInto(h.q<HTMLTextAreaElement>('[data-msg-input]')!, 'hello');
    click(h.q('[data-send-btn]'));
    await flush(20);
    expect(sent(h)).toEqual([{ text: 'hello', attachmentId: null }]);
  });
});

describe('the microphone', () => {
  it('is asked for once, however often the button is pressed while the browser asks', async () => {
    const h = await openChat();
    const mics = microphones();
    click(h.q('[data-mic-btn]'));
    click(h.q('[data-mic-btn]'));
    expect(mics).toHaveLength(1);
    mics[0].allow();
    await flush();
    expect(hidden(h, '[data-rec-bar]')).toBe(false);
    click(h.q('[data-rec-stop]'));
    await flush(20);
    expect(mics.map((m) => m.stopped)).toEqual([true]);

    // The next note asks again.
    click(h.q('[data-vn-delete]'));
    click(h.q('[data-mic-btn]'));
    expect(mics).toHaveLength(2);
  });

  it('is let go when a file took the place of the note meanwhile', async () => {
    const h = await openChat({ api: heldInits().api });
    const mics = microphones();
    click(h.q('[data-mic-btn]'));
    pick(h, pdf('A.pdf'));
    await flush();
    mics[0].allow();
    await flush();
    expect(mics[0].stopped).toBe(true);
    expect(hidden(h, '[data-rec-bar]')).toBe(true);
    expect(text(h, '[data-attach-name]')).toBe('A.pdf');
  });

  it('is let go when the recorder cannot start', async () => {
    const h = await openChat();
    const mics = microphones();
    vi.spyOn((window as unknown as { MediaRecorder: { prototype: { start: () => void } } }).MediaRecorder.prototype, 'start')
      .mockImplementation(() => { throw new Error('NotSupportedError'); });
    click(h.q('[data-mic-btn]'));
    mics[0].allow();
    await flush();
    expect(mics[0].stopped).toBe(true);
    expect(hidden(h, '[data-rec-bar]')).toBe(true);
    expect(hidden(h, '[data-attach-preview]')).toBe(false);
  });

  for (const renderer of RENDERERS) {
    it(`refused, it says so and can be asked again, with file attachments off too (${renderer})`, async () => {
      const h = await openChat({ renderer, config: { attachments: { ...ATTACHMENTS, enabled: false } } });
      expect(h.q('[data-attach-btn]')).toBeNull();
      const mics = microphones();
      click(h.q('[data-mic-btn]'));
      mics[0].refuse();
      await flush();
      expect(hidden(h, '[data-attach-preview]')).toBe(false);
      expect(text(h, '[data-attach-sub]')).toBe('دسترسی به میکروفون رد شد');

      click(h.q('[data-mic-btn]'));
      expect(mics).toHaveLength(2);
      expect(hidden(h, '[data-attach-preview]')).toBe(true);
      mics[1].allow();
      await flush();
      expect(hidden(h, '[data-rec-bar]')).toBe(false);
    });
  }
});

describe('a recording the visitor turns away from', () => {
  const noteWaits = (h: Harness) => !hidden(h, '[data-vn-bar]') && hidden(h, '[data-rec-bar]');
  async function recording(opts: BootOptions = {}) {
    const h = await openChat(opts);
    if (opts.conversations) { h.runtime.__test.openConversation(opts.conversations[0].id); await flush(20); }
    const mics = microphones();
    click(h.q('[data-mic-btn]'));
    mics[0].allow();
    await flush();
    expect(hidden(h, '[data-rec-bar]')).toBe(false);
    expect(mics[0].stopped).toBe(false);
    return { h, mic: mics[0] };
  }

  for (const renderer of RENDERERS) {
    it(`stops with the chat, on another tab and with the panel closed, and the note waits in the composer (${renderer})`, async () => {
      for (const leave of [(h: Harness) => h.runtime.setTab('home'), (h: Harness) => { h.runtime.close(); }]) {
        resetWindow();
        vi.restoreAllMocks();
        const { h, mic } = await recording({ renderer });
        leave(h);
        expect(mic.stopped).toBe(true);
        await settle();
        expect(sent(h)).toEqual([]);
        h.runtime.open();
        h.runtime.setTab('chat');
        await flush(20);
        expect(noteWaits(h)).toBe(true);
        expect(sent(h)).toEqual([]);
        click(h.q('[data-vn-send]'));
        await flush(20);
        expect(sent(h)).toEqual([{ text: '', attachmentId: 'att-1' }]);
      }
    }, 20_000);
  }

  it('stops under a call that covers the chat, and goes on beside a small one', async () => {
    const { h, mic } = await recording();
    h.runtime.__test.callSurface({ phase: 'connecting', minimized: true });
    await flush();
    expect(mic.stopped).toBe(false);
    h.runtime.__test.callSurface({ minimized: false });
    await flush();
    expect(mic.stopped).toBe(true);
  });

  for (const renderer of RENDERERS) {
    it(`stops when the pre-chat card takes the composer (${renderer})`, async () => {
      const { h, mic } = await recording({
        renderer, realtime: true, conversations: [{ id: 'c1' }], history: { c1: [{ id: 'm1', sender_type: 'contact', role: 'visitor', text: 'hi' }] },
        config: { aiAgent: { visitorFacing: true, providerReady: true, introCapable: true, suppressGreeting: true } },
        identity: { identity_state: 'anonymous', contact: null, prechat: { ask_email: true, require_email: false, timing: 'after_handoff' } },
      });
      h.emitMessages([{ id: 'm2', sender_type: 'agent', role: 'agent', text: 'hello', conversation_id: 'c1', time: new Date().toISOString() }]);
      await flush(20);
      expect(h.q('[data-prechat="email"]')).not.toBeNull();
      expect(mic.stopped).toBe(true);
    });
  }

  it('goes on through what repaints the chat', async () => {
    const { h, mic } = await recording({ realtime: true, conversations: [{ id: 'c1' }] });
    h.emitMessages([{ id: 'm1', sender_type: 'agent', role: 'agent', text: 'hello', conversation_id: 'c1', time: new Date().toISOString() }]);
    h.runtime.__test.setConnectionState('connecting');
    h.runtime.setTab('chat');
    await flush(20);
    expect(mic.stopped).toBe(false);
    expect(hidden(h, '[data-rec-bar]')).toBe(false);
  });

  it('does not begin when the browser\'s question is answered after the visitor left', async () => {
    for (const leave of [(h: Harness) => h.runtime.setTab('help'), (h: Harness) => { h.runtime.close(); }]) {
      resetWindow();
      vi.restoreAllMocks();
      const h = await openChat();
      const mics = microphones();
      click(h.q('[data-mic-btn]'));
      leave(h);
      mics[0].allow();
      await flush();
      expect(mics[0].stopped).toBe(true);
      h.runtime.open();
      h.runtime.setTab('chat');
      await flush(20);
      expect(hidden(h, '[data-rec-bar]')).toBe(true);
      expect(hidden(h, '[data-attach-preview]')).toBe(true);
      // The next press asks again.
      click(h.q('[data-mic-btn]'));
      expect(mics).toHaveLength(2);
    }
  }, 20_000);

  it('one just dropped is not kept by leaving', async () => {
    const h = await openChat();
    // As browsers do: `state` changes at once, the events come later.
    const Recorder = (window as unknown as { MediaRecorder: { prototype: { start: () => void; stop: () => void } } }).MediaRecorder;
    const stop = Recorder.prototype.stop;
    vi.spyOn(Recorder.prototype, 'start').mockImplementation(function (this: { state?: string }) { this.state = 'recording'; });
    vi.spyOn(Recorder.prototype, 'stop').mockImplementation(function (this: { state?: string }) {
      if (this.state !== 'recording') return;
      this.state = 'inactive';
      setTimeout(() => stop.call(this), 0);
    });
    click(h.q('[data-mic-btn]'));
    await flush();
    click(h.q('[data-rec-cancel]'));
    h.runtime.close();
    await settle();
    h.runtime.open();
    await flush(20);
    expect(hidden(h, '[data-rec-bar]')).toBe(true);
    expect(hidden(h, '[data-vn-bar]')).toBe(true);
    expect(uploads(h)).toEqual([]);
  });
});

describe('a paste that brings a picture', () => {
  function paste(h: Harness, data: Record<string, string>, name = 'image.png') {
    const ev = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
      clipboardData: {
        files: [new File(['x'], name, { type: 'image/png' })], items: [],
        types: [...Object.keys(data), 'Files'], getData: (type: string) => data[type] || '',
      },
    });
    h.q('[data-msg-input]')!.dispatchEvent(ev);
    return ev.defaultPrevented;
  }

  it('of the copied text itself (a spreadsheet, a document): the text is pasted', async () => {
    const h = await openChat();
    const cells = '<html><head><style>td{color:red}</style></head><body><!--StartFragment--><table><tr><td>1024</td><td>Ali</td></tr></table><!--EndFragment--></body></html>';
    expect(paste(h, { 'text/plain': '1024\tAli', 'text/html': cells })).toBe(false);
    await settle();
    expect(hidden(h, '[data-attach-preview]')).toBe(true);
    expect(uploads(h)).toEqual([]);
  });

  it('alone, with its address or as a file with its name: the picture is attached', async () => {
    const pictures: Array<Record<string, string>> = [
      {},
      { 'text/html': '<meta charset="utf-8"><img src="https://shop.test/a.png" alt="A shoe">' },
      { 'text/plain': 'https://shop.test/a.png', 'text/html': '<img src="https://shop.test/a.png">' },
      { 'text/plain': 'shot.png' },
    ];
    for (const data of pictures) {
      resetWindow();
      vi.restoreAllMocks();
      const h = await openChat();
      expect(paste(h, data, 'shot.png'), JSON.stringify(data)).toBe(true);
      await settle();
      expect(text(h, '[data-attach-name]')).toBe('shot.png');
    }
  }, 20_000);
});

describe('a voice note whose upload failed', () => {
  async function failedNote(renderer: (typeof RENDERERS)[number], config?: BootOptions['config']) {
    let ok = false;
    const h = await openChat({
      renderer, config,
      api: (url) => (url.includes('/attachments/init') && !ok ? { status: 500, body: { error: 'x' } } : undefined),
    });
    click(h.q('[data-mic-btn]'));
    await flush();
    click(h.q('[data-rec-stop]'));
    await settle();
    return { h, recover: () => { ok = true; } };
  }

  for (const renderer of RENDERERS) {
    it(`says so, with a retry that brings the note back to its own preview (${renderer})`, async () => {
      const { h, recover } = await failedNote(renderer, { attachments: { ...ATTACHMENTS, enabled: false } });
      expect(hidden(h, '[data-vn-bar]')).toBe(true);
      expect(hidden(h, '[data-attach-preview]')).toBe(false);
      expect(text(h, '[data-attach-sub]')).not.toBe('');
      expect(hidden(h, '[data-attach-retry]')).toBe(false);

      recover();
      click(h.q('[data-attach-retry]'));
      await settle();
      expect(hidden(h, '[data-attach-preview]')).toBe(true);
      expect(hidden(h, '[data-vn-bar]')).toBe(false);
      click(h.q('[data-vn-send]'));
      await flush(20);
      expect(sent(h)).toEqual([{ text: '', attachmentId: 'att-1' }]);
    });
  }

  it('gives way to a new recording', async () => {
    const { h } = await failedNote('default');
    const mics = microphones();
    click(h.q('[data-mic-btn]'));
    expect(mics).toHaveLength(1);
    expect(hidden(h, '[data-attach-preview]')).toBe(true);
  });

  it('and to a picked or pasted file, which is previewed as a file', async () => {
    const { h, recover } = await failedNote('default');
    recover();
    pick(h, pdf('A.pdf'));
    await settle();
    expect(hidden(h, '[data-vn-bar]')).toBe(true);
    expect(hidden(h, '[data-attach-preview]')).toBe(false);
    expect(text(h, '[data-attach-name]')).toBe('A.pdf');

    const again = await failedNote('default');
    again.recover();
    const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
      clipboardData: { files: [new File(['x'], 'shot.png', { type: 'image/png' })], items: [], types: ['Files'], getData: () => '' },
    });
    again.h.q('[data-msg-input]')!.dispatchEvent(paste);
    await settle();
    expect(text(again.h, '[data-attach-name]')).toBe('shot.png');
    expect(hidden(again.h, '[data-attach-preview]')).toBe(false);
  });
});
