/**
 * The composer of the older Windows app: a voice note that did not go is kept,
 * the microphone never stays open behind the person's back, and a saved-reply
 * search that answers late changes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { answer, installWebyar, loadWindowsApp, offline, type WindowsAnswer } from './windowsElectron';

const WS = { id: 'ws-1', name: 'Shop' };
const SAY = /\/ai-say-now$/;
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const chat = (id: string, ai_state = 'human_active') => ({ id, workspace_id: WS.id, status: 'open', ai_state, contacts: { name: id } });
/** An answer the test gives when it wants to. */
function later<T>() {
  let give!: (value: T) => void;
  const promise = new Promise<T>((r) => { give = r; });
  return { promise, give: (value: T) => act(async () => { give(value); await vi.advanceTimersByTimeAsync(0); }) };
}

let page: ReturnType<typeof installWebyar>;
let upload: () => WindowsAnswer | Promise<WindowsAnswer>;
let sayNow: () => WindowsAnswer | Promise<WindowsAnswer>;
let canned: (q: string) => WindowsAnswer | Promise<WindowsAnswer>;
let show: (id: string, ai_state?: string) => Promise<void>;

async function open(id: string, ai_state?: string) {
  page = installWebyar((req) => {
    if (req.path === '/api/conversation-attachments/init') return upload();
    if (SAY.test(req.path)) return sayNow();
    if (req.path === '/api/canned-responses') return canned(String(req.query?.q ?? ''));
    if (/\/messages$/.test(req.path)) return answer({ messages: [] });
    if (/\/notes$/.test(req.path)) return answer({ notes: [] });
    if (req.path === '/api/workspace-members') return answer({ members: [] });
    return answer({});
  });
  const { app, pane } = loadWindowsApp(
    { app: 'renderer/src/store/app.ts', pane: 'renderer/src/features/chat/ChatPane.tsx' },
    { sonner: { toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) } },
  );
  app.useApp.setState({ session: { kind: 'signedIn', user: { id: 'me', email: 'me@example.com' } }, workspace: WS, detailsOpen: false });
  const view = render(<pane.ChatPane key={id} conversation={chat(id, ai_state)} />);
  await pass();
  show = async (next, state) => {
    view.rerender(<pane.ChatPane key={next} conversation={chat(next, state)} />);
    await pass();
  };
}
const box = () => document.querySelector('textarea')!;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await pass();
};
const notes = () => screen.queryAllByText(/^voice-\d+\.webm$/);

// The microphone and the recorder, as far as the composer uses them.
let microphone: () => Promise<MediaStream>;
let tracks: { live: boolean; stop: () => void }[];
let recorders: FakeRecorder[];
class FakeRecorder {
  static isTypeSupported = () => true;
  ondataavailable: (e: { data: Blob }) => void = () => undefined;
  onstop: () => void = () => undefined;
  constructor() { recorders.push(this); }
  start() {}
  stop() {
    this.ondataavailable({ data: Object.assign(new Blob(['voice']), { arrayBuffer: async () => new ArrayBuffer(5) }) });
    this.onstop();
  }
}
function openTrack(): MediaStream {
  const track = { live: true, stop: () => { track.live = false; } };
  tracks.push(track);
  return { getTracks: () => [track] } as unknown as MediaStream;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem('app.language', 'en');
  tracks = [];
  recorders = [];
  microphone = async () => openTrack();
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => microphone() } });
  Blob.prototype.arrayBuffer ??= async () => new ArrayBuffer(5);
  upload = () => answer({ attachment_id: 'a-1' });
  sayNow = () => answer();
  canned = () => answer({ items: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.useRealTimers();
});

describe('Windows (Electron): a voice note', () => {
  it('is kept to send again when it did not go', async () => {
    await open('c-1');
    await press('Voice note');
    upload = () => offline;
    await press('Send');
    expect(notes()).toHaveLength(1);
    upload = () => answer({ attachment_id: 'a-1' });
    await press('Send');
    expect(notes()).toHaveLength(0);
    expect(page.sent('POST', '/api/conversations/send-message')).toHaveLength(1);
  });

  it('waits in its own chat when the person has moved to another one', async () => {
    await open('c-1');
    const up = later<WindowsAnswer>();
    upload = () => up.promise;
    await press('Voice note');
    await press('Send');
    await show('c-2');
    await up.give(offline);
    expect(notes()).toHaveLength(0);
    await show('c-1');
    expect(notes()).toHaveLength(1);
  });

  it('appears in its chat when the person is back there before it fails', async () => {
    await open('c-1');
    const up = later<WindowsAnswer>();
    upload = () => up.promise;
    await press('Voice note');
    await press('Send');
    await show('c-2');
    await show('c-1');
    type('meanwhile');
    await up.give(offline);
    expect(notes()).toHaveLength(1);
    expect(box().value).toBe('meanwhile');
  });
});

describe('Windows (Electron): the microphone', () => {
  it('closes when the person leaves the chat while it is opening', async () => {
    await open('c-1');
    const mic = later<MediaStream>();
    microphone = () => mic.promise;
    await press('Voice note');
    await show('c-2');
    await mic.give(openTrack());
    expect(tracks.map((t) => t.live)).toEqual([false]);
    expect(recorders).toHaveLength(0);
  });

  it('closes when the recording is discarded while it is opening, and records the next one', async () => {
    await open('c-1');
    const mic = later<MediaStream>();
    microphone = () => mic.promise;
    await press('Voice note');
    await press('Discard');
    microphone = async () => openTrack();
    await press('Voice note');
    await mic.give(openTrack());
    expect(tracks.map((t) => t.live)).toEqual([true, false]);
    expect(recorders).toHaveLength(1);
    await press('Discard');
    expect(tracks.some((t) => t.live)).toBe(false);
  });
});

describe('Windows (Electron): the saved-reply search', () => {
  const reply = answer({ items: [{ id: 'r-1', shortcut: 'hi', title: 'Greeting', body: 'Welcome!' }] });

  it('offers the reply that is searched for', async () => {
    await open('c-1');
    canned = () => reply;
    type('/hi');
    await pass(200);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe('Welcome!');
  });

  it('leaves a message alone when it answers after the search is over', async () => {
    await open('c-1');
    const search = later<WindowsAnswer>();
    canned = () => search.promise;
    type('/hi');
    await pass(200);
    type('your parcel is on its way');
    await search.give(reply);
    fireEvent.keyDown(box(), { key: 'Enter' });
    await pass();
    expect(page.sent('POST', '/api/conversations/send-message').map((r) => r.body!.body)).toEqual(['your parcel is on its way']);
  });

  it('shows the picker what was asked for last, whichever answer comes first', async () => {
    await open('c-1');
    const first = later<WindowsAnswer>();
    canned = (q) => (q === 'bye' ? answer({ items: [{ id: 'r-2', shortcut: 'bye', title: 'Farewell', body: 'Goodbye!' }] }) : first.promise);
    await press('Shortcuts (/)');
    await pass(300);
    fireEvent.change(document.querySelector('input')!, { target: { value: 'bye' } });
    await pass(300);
    await first.give(reply);
    expect(screen.queryByText('Farewell')).not.toBeNull();
    expect(screen.queryByText('Greeting')).toBeNull();
  });
});

describe('Windows (Electron): "Send with AI" while the person moves on', () => {
  it('leaves no copy of a message that went', async () => {
    await open('c-1', 'ai_managed');
    const said = later<WindowsAnswer>();
    sayNow = () => said.promise;
    type('we are on it');
    await press('Send with AI');
    await show('c-2');
    await said.give(answer());
    await show('c-1', 'ai_managed');
    expect(box().value).toBe('');
  });

  it('keeps what was written after it while the AI worked', async () => {
    await open('c-1', 'ai_managed');
    const said = later<WindowsAnswer>();
    sayNow = () => said.promise;
    type('we are on it');
    await press('Send with AI');
    type('we are on it\nit left today');
    await said.give(answer());
    expect(box().value).toBe('it left today');
  });

  it('keeps the key of a message whose answer was lost when the person comes back to send it again', async () => {
    await open('c-1', 'ai_managed');
    sayNow = () => offline;
    type('we are on it');
    await press('Send with AI');
    await show('c-2');
    await show('c-1', 'ai_managed');
    await press('Send with AI');
    const keys = page.requests.filter((r) => SAY.test(r.path)).map((r) => r.body!.client_message_id);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });
});
