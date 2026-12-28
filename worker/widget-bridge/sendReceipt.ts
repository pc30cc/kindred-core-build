/**
 * RESPOK: when a message put in a site's chat box counts as sent.
 *
 * Its bubble says nothing: Crisp draws it before the message leaves the
 * browser, and JivoChat keeps one it never sends. The widget's own socket does,
 * in the format of each vendor's public widget file (read 2026-12-28):
 * - its server has the message: confirmed at once;
 * - the message left the browser: confirmed as well, after a moment in which
 *   the server can still refuse it (owner, 2026-12-28: once it is sent in the
 *   chat box it is confirmed, and the next site starts);
 * - refused, or the connection that carried it closed first: not confirmed.
 * A typing preview carries the same text under another event name: never a send.
 */
import type { Page, WebSocket } from '@playwright/test';

/** How long the message may take to leave: Crisp's waits for a ticket first. */
const LEAVE_MS = 10_000;
/** How long the server may still refuse a message that left. */
const REFUSE_MS = 3_000;

type Told = 'left' | 'taken' | 'refused';
/** Reads one send's frames; `out` is a frame from the browser. */
type Reader = (text: string, out: boolean) => Told | undefined;

function json(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

/** A Socket.IO event (42) or the answer to one (43), and the number that ties them. */
function socketIo(text: string) {
  const head = /^4([23])(?:\/[^,]*,)?(\d*)(?=\[)/.exec(text);
  const args = head && json(text.slice(head[0].length));
  return Array.isArray(args) ? { answer: head![1] === '3', id: head![2], args } : undefined;
}

/** A send the server answers by its number; `took` reads the answer's first value. */
function answered(events: string[], took: (first: unknown) => boolean): Reader {
  const ours = new Set<string>();
  return (text, out) => {
    const packet = socketIo(text);
    if (!packet || packet.answer === out) return;
    if (out) {
      if (!events.includes(packet.args[0])) return;
      ours.add(packet.id);
      return 'left';
    }
    if (ours.has(packet.id)) return took(packet.args[0]) ? 'taken' : 'refused';
  };
}

const readers: Record<string, () => Reader> = {
  crisp: () => {
    const ours = new Set<string>();
    return (text, out) => {
      const [event, data] = socketIo(text)?.args ?? [];
      const id = String(data?.fingerprint ?? '');
      if (!id) return;
      if (out) {
        if (event !== 'message:send') return;
        ours.add(id);
        return 'left';
      }
      if (!ours.has(id)) return;
      return event === 'message:sent' ? 'taken' : event === 'message:error:rejected' ? 'refused' : undefined;
    };
  },
  // Engine.IO's 4, then a call by name; the answer names the call's number.
  'tawk-to': () => {
    const ours = new Set<string>();
    return (text, out) => {
      const packet = json(text.replace(/^4/, '')) as { c?: string; cb?: string | number; p?: unknown[] } | undefined;
      if (out) {
        if (packet?.c !== 'service' || packet.p?.[1] !== '/v1/message/visitor') return;
        ours.add(String(packet.cb));
        return 'left';
      }
      if (packet?.c === '__callback__' && ours.has(String(packet.cb))) return packet.p?.[0] ? 'refused' : 'taken';
    };
  },
  smartsupp: () => answered(['chat.message'], error => !error),
  tidio: () => answered(['visitorNewMessage', 'TicketsV2VisitorSendMessages'], ok => !!ok),
  // https://platform.text.com/docs/messaging/customer-chat-api/v3.5/rtm-reference
  livechat: () => {
    type Event = { type?: string } | undefined;
    const ours = new Set<string>();
    return (text, out) => {
      const packet = json(text) as { type?: string; request_id?: string; success?: boolean;
        payload?: { event?: Event; chat?: { thread?: { events?: Event[] } } } } | undefined;
      if (!packet?.request_id) return;
      if (out) {
        // send_event carries one event, start_chat and resume_chat a list.
        const events = packet.payload?.chat?.thread?.events ?? [packet.payload?.event];
        if (!events.some(event => event?.type === 'message')) return;
        ours.add(packet.request_id);
        return 'left';
      }
      if (packet.type === 'response' && ours.has(packet.request_id)) return packet.success ? 'taken' : 'refused';
    };
  },
  jivochat: () => {
    let ours: string | undefined;
    return (text, out) => {
      type Packet = { name?: string; private_id?: string; params?: { type?: string; body?: Packet } };
      const packet = json(text) as Packet | undefined;
      if (out) {
        if (packet?.name !== 'client_message') return;
        ours = packet.private_id;
        return 'left';
      }
      const { name, private_id: id } = packet?.params?.type ? { ...packet.params.body, name: packet.params.type } : packet ?? {};
      if (name === 'client_message_error') return 'refused';
      if (name === 'message_state' && ours && id === ours) return 'taken';
    };
  },
};

/** The message's longest run of plain words: widgets rewrite line breaks, emoji and signs. */
const plainWords = (body: string) => body.split(/[^\p{L}\p{M}\p{N} .,!?/_-]+| {2,}/u).map(run => run.trim())
  .reduce((longest, run) => run.length > longest.length ? run : longest, '');

type Heard = (socket: WebSocket, out: boolean, payload?: string | Buffer) => void;
const listeners = new WeakMap<Page, Set<Heard>>();

/** Registered before the first navigation: a widget opens its socket early. */
export function watchWidgetSockets(page: Page): void {
  if (listeners.has(page)) return;
  const heard = new Set<Heard>();
  listeners.set(page, heard);
  const tell: Heard = (...event) => { for (const hear of heard) hear(...event); };
  page.on('websocket', socket => {
    socket.on('framesent', frame => tell(socket, true, frame.payload));
    socket.on('framereceived', frame => tell(socket, false, frame.payload));
    socket.on('close', () => tell(socket, false));
  });
}

export interface SendReceipt {
  /** What was heard beside the socket: a widget's own SDK, an HTTP answer. */
  tell(told: Told): void;
  /** Whether the message counts as sent. Asked for once the widget was told to send. */
  settled(): Promise<boolean>;
  stop(): void;
}

/** Listens for one message from before it is sent. `stop` it when done. */
export function expectSend(page: Page, provider: string, body: string, timeoutMs = LEAVE_MS): SendReceipt {
  const read = readers[provider]?.();
  const words = plainWords(body);
  let settle!: (sent: boolean) => void;
  const result = new Promise<boolean>(resolve => { settle = resolve; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let left = false;
  /** The connection our message left on: only there can it be answered. */
  let carrier: WebSocket | undefined;
  /** Said in the log without the message: a widget that changed its format shows here. */
  const lose = (why: string) => {
    console.warn(`[widget-bridge] ${provider} message not confirmed: ${why}`);
    settle(false);
  };
  const tell = (told: Told) => {
    if (told === 'taken') { settle(true); return; }
    if (told === 'refused') { lose('its server refused it'); return; }
    if (left) return;
    left = true;
    clearTimeout(timer);
    timer = setTimeout(() => settle(true), Math.min(timeoutMs, REFUSE_MS));
  };
  const hear: Heard = (socket, out, payload) => {
    if (!out && socket !== carrier) return;
    if (payload === undefined) { lose('its connection closed'); return; }
    const text = String(payload);
    if (out && !text.includes(words)) return;
    const told = read?.(text, out);
    if (told === 'left') carrier = socket;
    if (told) tell(told);
  };
  const gone = () => lose('the page closed');
  listeners.get(page)?.add(hear);
  page.once('close', gone);
  return {
    tell,
    settled() {
      if (!left) timer = setTimeout(() => lose('it did not leave the browser'), Math.min(timeoutMs, LEAVE_MS));
      return result;
    },
    stop() {
      clearTimeout(timer);
      listeners.get(page)?.delete(hear);
      page.off('close', gone);
    },
  };
}
