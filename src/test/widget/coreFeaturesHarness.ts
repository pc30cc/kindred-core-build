/**
 * Boots the SHIPPED runtime.js in jsdom with a renderer of the test's
 * choosing, for the tests of Core's renderer-declared features
 * (coreFeatures.test.ts) and of `default` keeping today's behaviour
 * (coreFeaturesDefaultInert.test.ts).
 *
 *  - `renderer: 'default'` mounts presentation-default.js through the real
 *    registry, every surface wrapped so the test sees the view-models Core
 *    passed (behaviour unchanged: each wrapper calls the real function).
 *  - `renderer: <factory>` mounts default's renderer extended by the factory
 *    (features, extra markup, new surfaces), as a t1/t2 renderer would be.
 *  - `renderer: 't1' | 't2'` mounts that template's real renderer through
 *    the real registry, wrapped the same way.
 *
 * Network: an in-memory fake of the widget API (`fetch`), the chat module
 * replaced by a fake, the KB module the real runtime-kb.js (it fetches), the
 * renderer features the real runtime-ext.js (a script the runtime requests
 * only for a renderer that declares features; `ext` decides when it answers),
 * the late pack (the renderer's extras and the real runtime-late.js, which
 * runtime-ext.js requests after the first paint; `late` decides how they
 * answer), the emoji search's keywords (the real runtime-emoji.js; `emoji`
 * decides how it answers) and an optional realtime driver whose typing
 * events (with a payload), reaction events and message frames the test
 * fires. `api` answers a route before the fake does (the routes of
 * runtime-late.js; `raw` hands back a response object, a streamed body).
 */
import { vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const SOURCES: Record<string, string> = {};
function loadAsset(path: string) {
  SOURCES[path] = SOURCES[path] || read(path);
  new Function(SOURCES[path]).call(window);
}

/** Core's own parts (runtime.js `corePart`), each for an option of the workspace. */
export const CORE_PARTS = ['forms', 'flows', 'tickets', 'shop', 'controls', 'lang', 'home', 'calls'].map((id) => `public/widget/runtime-part-${id}.js`);

export type Dict = Record<string, unknown>;
export const win = window as unknown as Dict;

/** A renderer surface: view-model(s) in, HTML out. */
export type Surface = (...args: unknown[]) => string;
/** What a renderer returns from create(): surfaces, `features`, `format`, … */
export type Renderer = Dict;
/** default's renderer, as a test factory extends it. */
export type BaseRenderer = Record<string, Surface>;
export type RendererFactory = (base: BaseRenderer, env: Dict) => Renderer;

interface PresentationModule { id?: string; create: (env: Dict) => Renderer; prepare?: () => Promise<void> }

export interface RuntimeInstance {
  open: (quiet?: boolean) => boolean;
  close: () => boolean;
  isOpen: () => boolean;
  setTab: (key: string, articleSlug?: string) => void;
  /** Smart Engagement's panel surface (false: refused, e.g. while a conversation is active). */
  showSmart: (surface: Record<string, unknown>) => boolean;
  /** The visitor's identity read again: a repaint of the view on screen. */
  refreshIdentity: () => void;
  __test: {
    /** Core's send path itself (chatUI.sendMessage), whatever the composer shows. */
    send: (text: string) => void;
    startNew: () => void;
    openConversation: (cid: string) => void;
    setConnectionState: (state: string) => void;
    /** The thread list read again (its Retry). */
    retryConversations: () => void;
    callSurface: (patch: Dict) => void;
    /** `ctx.language`, what Core offers its menus: null while there is nothing to choose. */
    language: { options: Array<{ id: string; name: string; dir: string }>; current: string; open: () => void; pick: (id: string) => void } | null;
    chatState: () => { drafts: Record<string, string>; aiThinking: boolean; freshIntent: boolean } & Dict;
  };
}
interface RuntimeGlobal { init: (config: Dict, shell: Dict) => RuntimeInstance }
interface ChatModuleCall { conversationId: string; onResult: (r: Dict) => void }
interface DriverHooks {
  onTyping: (e: unknown) => void;
  onMessage?: (e: { messages: unknown[] }) => void;
  onConnectionState?: (state: string) => void;
  onReaction?: (p: unknown) => void;
  onSeen?: (p: unknown) => void;
  onTeam?: (p: unknown) => void;
  onReconnect?: () => void;
}
/**
 * A test's own answer for a request: `status` (default 200) and its JSON
 * `body`, or `raw`, the response object itself (a streamed body, headers).
 */
export interface ApiAnswer { status?: number; body?: unknown; raw?: unknown }

export interface Call { surface: string; args: unknown[] }

/** What POST /message answered, as runtime-chat.js hands it to the runtime. */
export interface SendAnswer {
  conversationId?: string;
  messageId?: string;
  continued?: boolean;
  introMessage?: Record<string, unknown> | null;
  openingMessage?: Record<string, unknown> | null;
}

export interface ConversationSeed {
  id: string;
  status?: string;
  unreadCount?: number;
  outbound?: boolean;
  operatorName?: string | null;
  operatorAvatar?: string | null;
  operatorOnline?: boolean;
  /** The list's one-conversation fields; left out (an older backend) when not given. */
  unreadReplies?: number;
  endedAt?: string | null;
  hasVisitorMessage?: boolean;
  /** Default: now. */
  updatedAt?: string;
}

export interface BootOptions {
  renderer?: 'default' | 't1' | 't2' | RendererFactory;
  /** The extras a factory renderer's registry descriptor names (none by default); t1 and t2 name their own. */
  extras?: string;
  /**
   * How the late pack's requests (the extras and runtime-late.js) answer:
   * 'load' (when asked, default), 'hold' (until releaseLate()), 'fail'
   * (onerror for both names, like a 404), 'fail-extras' / 'fail-late' (only
   * that file's, both names) or 'fail-hashed' (only the hashed URLs: the
   * canonical names answer).
   */
  late?: 'load' | 'hold' | 'fail' | 'fail-extras' | 'fail-late' | 'fail-hashed';
  /** What the extras request leaves as window.__gs_mod_extras: default the template's real file (a factory: nothing). */
  extrasModule?: unknown;
  /** What the runtime-late.js request leaves as window.__gs_mod_late: default the real file. */
  lateModule?: unknown;
  /**
   * How the runtime-emoji.js request (the emoji search's keywords) answers:
   * 'load' (after a tick, the real file; default), 'hold' (until
   * releaseEmoji()) or 'fail' (onerror for both names).
   */
  emoji?: 'load' | 'hold' | 'fail';
  /** runtime-home.js, -queue.js, -lang.js, -form.js, -flow.js, -shop.js, -ticket.js, -menu.js, -window.js and -print.js: the shipped file after a tick (default), or 'fail'. */
  home?: 'load' | 'fail';
  queue?: 'load' | 'fail';
  lang?: 'load' | 'fail';
  form?: 'load' | 'fail';
  flow?: 'load' | 'fail';
  shop?: 'load' | 'fail';
  ticket?: 'load' | 'fail';
  menu?: 'load' | 'fail';
  window?: 'load' | 'fail';
  print?: 'load' | 'fail';
  /** runtime-calls.js and runtime-share.js (docs/visitor-widget/P7.md): the shipped file after a tick (default), the script given, or 'fail'. */
  calls?: 'load' | 'fail' | (() => void);
  share?: 'load' | 'fail' | (() => void);
  /** The visitor languages' own files (runtime-i18n-<file>.js): the script `pack(id-file)` gives after a tick, or 'fail'. */
  pack?: ((file: string) => string) | 'fail';
  /**
   * Core's parts (runtime-part-<id>.js): 'before' (default) as the loader
   * leaves them, in before Core starts; else Core asks for them itself, and
   * they answer after a tick ('tick'), when releaseParts() says ('hold') or
   * never (onerror, 'fail').
   */
  coreParts?: 'before' | 'tick' | 'hold' | 'fail';
  config?: Record<string, unknown>;
  conversations?: ConversationSeed[];
  /** Keeps the thread list's answer until releaseConversations() (home paints its skeleton meanwhile). */
  holdConversations?: boolean;
  /** What every history says of the team having the chat (`with_team`). */
  withTeam?: boolean;
  /** Messages of a thread when its history loads. */
  history?: Record<string, Array<Record<string, unknown>>>;
  /** A history answers after a tick, as the network does (default: at once). */
  asyncHistory?: boolean;
  /** Keeps every history's answer until releaseHistory(). */
  holdHistory?: boolean;
  /**
   * 'real': the shipped runtime-chat.js talks to the fake API (fetch), so
   * `send`, `historyReads` and the emit* poll hooks do not apply; answer its
   * requests with `api`. Default: a fake module.
   */
  chat?: 'real';
  /**
   * How POST /message answers (the chat module's callbacks, after a tick):
   * undefined (default) never answers, as before. `conversationId` goes to
   * onConversation; the rest to onAccepted (runtime-chat.js's shape).
   */
  send?: (o: Dict) => SendAnswer | undefined;
  assignedOperator?: Record<string, unknown> | null;
  identity?: Record<string, unknown>;
  kb?: { categories?: unknown[]; articles?: unknown[]; article?: Record<string, unknown> };
  /** query -> results; a query not listed answers []. `hold` keeps answers until release(). */
  kbSearch?: Record<string, unknown[]>;
  holdKbSearch?: boolean;
  /** Use a realtime driver (typing events, message frames) instead of polling. */
  realtime?: boolean;
  /** Answers a request before the fake API does (undefined: the fake answers); a promise holds it. */
  api?: (url: string, init?: RequestInit) => ApiAnswer | Promise<ApiAnswer> | undefined;
  /** What the page's public event bus saw (`window.__gs_public_events`): every `message` event. */
  publicEvents?: boolean;
  /** A microphone and MediaRecorder (jsdom has neither), and uploads that succeed. */
  media?: boolean;
  open?: boolean;
  /** Seed the per-tab view hint (a reload inside a thread). */
  hint?: { tab: string; conversationId: string | null };
  /** The accent the loader put on its `.shell` (loader.js applyConfigToShell); without it Core makes its own shell. */
  shellAccent?: string;
  /**
   * How the runtime-ext.js request answers: 'load' (at once, default: the
   * module is in before any data, so a test sees the features from the
   * start), 'tick' (after a tick, as a network answers: data may come
   * first), 'hold' (until releaseExt()) or 'fail' (onerror, like a 404).
   */
  ext?: 'load' | 'tick' | 'hold' | 'fail';
}

export interface Harness {
  runtime: RuntimeInstance;
  shadow: ShadowRoot;
  panel: HTMLElement;
  body: HTMLElement;
  env: () => Dict;
  calls: Call[];
  lastCall: (surface: string) => unknown[] | undefined;
  fetches: string[];
  posts: Array<{ url: string; body: Dict }>;
  /** The chat module's history reads, in order: 'latest' (loadHistory, /identity/history) or a thread's id. */
  historyReads: string[];
  /** The realtime driver's channel changes (`realtime: true`), in order: '+<cid>' subscribed, '-<cid>' left. */
  subscriptions: string[];
  /** An operator's typing event (`realtime: true`); the payload defaults to `{ actor: 'agent' }`. */
  emitTyping: (payload?: Dict) => void;
  /** A `message_reactions` event, as the drivers hand it to the runtime (`realtime: true`). */
  emitReaction: (payload: Dict) => void;
  /** A realtime frame with these messages (`realtime: true`). */
  emitMessages: (messages: Array<Record<string, unknown>>) => void;
  /** A `seen` envelope's payload, as the drivers hand it to the runtime (`realtime: true`). */
  emitSeen: (payload: Dict) => void;
  /** Who answers the chat changed (`chat_team`: the team, or the AI again). */
  emitTeam: (payload: Dict) => void;
  /** The driver's reconnect signal (`realtime: true`). */
  emitReconnect: () => void;
  /** A /poll answer with these messages (without `realtime`: the polling transport). */
  emitPoll: (messages: Array<Record<string, unknown>>) => void;
  /** A /poll answer's conversation id and its status (onConversation; without `realtime`). */
  emitPollConversation: (cid: string, status?: string) => void;
  /** The conversation the next /poll names (null: none, so the server answers with the visitor's live one). */
  pollConversationId: () => string | null;
  /** Every count Core gave the launcher's badge (shell.setUnread). */
  unread: number[];
  /** The panel's state each time Core told the loader it changed it (shell.onOpenState). */
  openStates: boolean[];
  /** How often Core told the loader the language changed (shell.onLanguage). */
  languageChanges: () => number;
  /** The public bus's events (`publicEvents: true`). */
  events: Array<{ name: string; payload: unknown }>;
  releaseKbSearch: () => void;
  /** Every <script> src the runtime asked for, in order. */
  scripts: string[];
  /** Answers a held runtime-ext.js request (`ext: 'hold'`). */
  releaseExt: () => void;
  /** Answers the held late pack requests (`late: 'hold'`). */
  releaseLate: () => void;
  /** Answers the held requests for Core's parts (`coreParts: 'hold'`), or for those of `ids`. */
  releaseParts: (...ids: string[]) => void;
  /** The held ones do not come after all: onerror, for the canonical retry too. */
  failParts: () => void;
  /** Answers the held thread list requests (`holdConversations`). */
  releaseConversations: () => void;
  /** Answers the held history requests (`holdHistory`). */
  releaseHistory: () => void;
  /** Answers the held runtime-emoji.js request (`emoji: 'hold'`). */
  releaseEmoji: () => void;
  q: <T extends Element = HTMLElement>(sel: string) => T | null;
}

export const flush = async (n = 12) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

function jsonResponse(payload: unknown, ok = true, status = 200): Record<string, unknown> {
  return {
    ok, status,
    // fetchWith reads a 401/403's body from a copy.
    clone: () => jsonResponse(payload, ok, status),
    json: () => Promise.resolve(payload),
    text: () => Promise.resolve(JSON.stringify(payload)),
    blob: () => Promise.resolve(new Blob()),
    headers: { get: () => null },
  };
}

function wrapSurfaces(r: Renderer, calls: Call[]): Renderer {
  const out: Renderer = {};
  for (const key of Object.keys(r)) {
    const v = r[key];
    out[key] = typeof v === 'function'
      ? (...args: unknown[]) => { calls.push({ surface: key, args }); return (v as Surface).apply(r, args); }
      : v;
  }
  return out;
}

export function resetWindow() {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  try { sessionStorage.clear(); } catch { /* jsdom */ }
  for (const key of Object.keys(win)) if (key.startsWith('__gs')) delete win[key];
  win.__GS_WIDGET_TEST_HOOKS__ = true;
}

export function boot(opts: BootOptions = {}): Harness {
  const calls: Call[] = [];
  const fetches: string[] = [];
  const posts: Array<{ url: string; body: Dict }> = [];
  const historyReads: string[] = [];
  const subscriptions: string[] = [];
  let capturedEnv: Dict = {};
  let typingHook: ((e: unknown) => void) | null = null;
  let messageHook: ((e: { messages: unknown[] }) => void) | null = null;
  let reactionHook: ((p: unknown) => void) | null = null;
  let seenHook: ((p: unknown) => void) | null = null;
  let teamHook: ((p: unknown) => void) | null = null;
  let reconnectHook: (() => void) | null = null;
  let pollHook: ((msgs: unknown[]) => void) | null = null;
  let pollConvHook: ((cid: string, status?: string) => void) | null = null;
  let pollCidHook: (() => string | null) | null = null;
  const unread: number[] = [];
  const openStates: boolean[] = [];
  let languageChanges = 0;
  const events: Array<{ name: string; payload: unknown }> = [];
  if (opts.publicEvents) win.__gs_public_events = { emit: (name: string, payload: unknown) => { events.push({ name, payload }); } };
  const heldSearches: Array<() => void> = [];
  const heldHistory: Array<() => void> = [];

  if (opts.hint) sessionStorage.setItem('gs:view:ws-test', JSON.stringify(opts.hint));

  win.__gs_mod_chat = {
    sendMessage(o: Dict) {
      posts.push({ url: 'chat:sendMessage', body: o });
      const a = opts.send ? opts.send(o) : undefined;
      if (!a) return;
      setTimeout(() => {
        if (a.conversationId) (o.onConversation as (cid: string) => void)(a.conversationId);
        (o.onAccepted as (info: Dict) => void)({
          conversationId: a.conversationId || null, messageId: a.messageId || null, openingMessage: a.openingMessage || null,
          introMessage: a.introMessage || null, continued: a.continued === true,
        });
      }, 0);
    },
    loadHistory(o: ChatModuleCall) { historyReads.push('latest'); o.onResult({ conversationId: null, messages: [] }); },
    loadConversationHistory(o: ChatModuleCall) {
      historyReads.push(o.conversationId);
      const answer = () => o.onResult({
        conversationId: o.conversationId,
        messages: (opts.history || {})[o.conversationId] || [],
        assignedOperator: opts.assignedOperator ?? null,
        withTeam: opts.withTeam,
      });
      if (opts.holdHistory) heldHistory.push(answer);
      else if (opts.asyncHistory) setTimeout(answer, 0); else answer();
    },
    startPolling(o: { onMessages?: (msgs: unknown[]) => void; onConversation?: (cid: string, status?: string) => void; getConversationId?: () => string | null }) {
      pollHook = o && o.onMessages ? o.onMessages : null;
      pollConvHook = o && o.onConversation ? o.onConversation : null;
      pollCidHook = o && o.getConversationId ? o.getConversationId : null;
      return { stop() {}, pollNow() {} };
    },
  };
  if (opts.chat === 'real') new Function(read('public/widget/runtime-chat.js')).call(window);
  if (opts.realtime) {
    win.__gs_mod_rt_centrifugo = {
      create(_ctx: unknown, _resolved: unknown, hooks: DriverHooks) {
        typingHook = hooks.onTyping;
        messageHook = hooks.onMessage || null;
        reactionHook = hooks.onReaction || null;
        seenHook = hooks.onSeen || null;
        teamHook = hooks.onTeam || null;
        reconnectHook = hooks.onReconnect || null;
        return {
          connect() { if (hooks.onConnectionState) hooks.onConnectionState('connected'); },
          disconnect() {},
          subscribeConversation(cid: string) { subscriptions.push('+' + cid); },
          unsubscribeConversation(cid: string) { subscriptions.push('-' + cid); },
          sendTyping() {},
          getCapabilities() { return { supportsTyping: true }; },
          hasCapability(k: string) { return k === 'supportsTyping'; },
          getDriverName() { return 'centrifugo'; },
        };
      },
    };
  }

  if (opts.media) {
    class FakeRecorder extends EventTarget {
      mimeType = 'audio/webm';
      constructor(_stream: unknown) { super(); }
      start() {}
      stop() {
        const chunk = new Event('dataavailable') as Event & { data?: Blob };
        chunk.data = new Blob(['voice'], { type: 'audio/webm' });
        this.dispatchEvent(chunk);
        this.dispatchEvent(new Event('stop'));
      }
    }
    win.MediaRecorder = FakeRecorder;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve({ getTracks: () => [] }) },
    });
    const url = URL as unknown as Dict;
    url.createObjectURL = () => 'blob:voice';
    url.revokeObjectURL = () => {};
  }

  const scripts: string[] = [];
  const heldExt: Array<() => void> = [];
  const heldLate: Array<() => void> = [];
  const heldConversations: Array<() => void> = [];
  const heldEmoji: Array<() => void> = [];
  const heldParts: Array<{ id: string; answer: () => void; lost: () => void }> = [];
  let partsLost = false;
  const realTemplate = opts.renderer === 't1' || opts.renderer === 't2' ? opts.renderer : null;
  const realAppend = document.head.appendChild.bind(document.head);
  vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
    const script = node as unknown as HTMLScriptElement;
    if (script && script.tagName === 'SCRIPT') {
      scripts.push(script.src);
      const load = () => { if (typeof script.onload === 'function') script.onload(new Event('load')); };
      if (/runtime-ext\b/.test(script.src)) {
        // The module itself is already on window (loadAsset below), as the
        // script would leave it; only the moment the request answers varies.
        if (opts.ext === 'fail') {
          setTimeout(() => { if (typeof script.onerror === 'function') script.onerror(new Event('error')); }, 0);
          return node;
        }
        if (opts.ext === 'hold') { heldExt.push(load); return node; }
        if (opts.ext !== 'tick') { load(); return node; }
      }
      if (/runtime-emoji\b/.test(script.src)) {
        if (opts.emoji === 'fail') {
          setTimeout(() => { if (typeof script.onerror === 'function') script.onerror(new Event('error')); }, 0);
          return node;
        }
        const answer = () => { new Function(read('public/widget/runtime-emoji.js')).call(window); load(); };
        if (opts.emoji === 'hold') heldEmoji.push(answer);
        else setTimeout(answer, 0);
        return node;
      }
      // The home cards, the queue's place, the language selector, the forms, a flow, the shopping cards and the tickets: the shipped files (or an error,
      // the canonical retry included).
      const lazy = /\/runtime-(home|queue|lang|form|flow|shop|ticket|menu|window|print)\b[^/]*\.js/.exec(script.src);
      if (lazy) {
        const name = lazy[1] as 'home' | 'queue' | 'lang' | 'form' | 'flow' | 'shop' | 'ticket' | 'menu' | 'window' | 'print';
        setTimeout(() => {
          if (opts[name] === 'fail') { if (typeof script.onerror === 'function') script.onerror(new Event('error')); return; }
          new Function(read(`public/widget/runtime-${name}.js`)).call(window);
          load();
        }, 0);
        return node;
      }
      // The call center's calls in the chat, and a screen shown in a call.
      const ofCalls = /\/runtime-(calls|share)\b[^/]*\.js/.exec(script.src);
      if (ofCalls) {
        const name = ofCalls[1] as 'calls' | 'share';
        const how = opts[name];
        setTimeout(() => {
          if (how === 'fail') { if (typeof script.onerror === 'function') script.onerror(new Event('error')); return; }
          if (typeof how === 'function') how(); else new Function(read(`public/widget/runtime-${name}.js`)).call(window);
          load();
        }, 0);
        return node;
      }
      const part = /\/(runtime-part-[a-z]+)\b[^/]*\.js/.exec(script.src);
      if (part) {
        const answer = () => { loadAsset(`public/widget/${part[1]}.js`); load(); };
        const lost = () => { if (typeof script.onerror === 'function') script.onerror(new Event('error')); };
        if (opts.coreParts === 'fail' || partsLost) setTimeout(lost, 0);
        else if (opts.coreParts === 'hold') heldParts.push({ id: part[1].replace('runtime-part-', ''), answer, lost });
        else setTimeout(answer, 0);
        return node;
      }
      const own = /\/runtime-i18n-([a-z-]+?)\.[^/]*js/.exec(script.src);
      if (own) {
        setTimeout(() => {
          if (typeof opts.pack !== 'function') { if (typeof script.onerror === 'function') script.onerror(new Event('error')); return; }
          new Function(opts.pack(own[1])).call(window);
          load();
        }, 0);
        return node;
      }
      const extrasReq = /\/presentation-[a-z0-9-]+-x\b/.test(script.src);
      if (extrasReq || /runtime-late\b/.test(script.src)) {
        const fails = opts.late === 'fail' || opts.late === (extrasReq ? 'fail-extras' : 'fail-late') ||
          (opts.late === 'fail-hashed' && !/\?v=/.test(script.src));
        if (fails) {
          setTimeout(() => { if (typeof script.onerror === 'function') script.onerror(new Event('error')); }, 0);
          return node;
        }
        // The file runs when its request answers, as a script would.
        const answer = () => {
          if (extrasReq) {
            if (opts.extrasModule !== undefined) win.__gs_mod_extras = opts.extrasModule;
            else if (realTemplate) new Function(read(`public/widget/presentation-${realTemplate}-x.js`)).call(window);
          } else if (opts.lateModule !== undefined) win.__gs_mod_late = opts.lateModule;
          else new Function(read('public/widget/runtime-late.js')).call(window);
          load();
        };
        if (opts.late === 'hold') heldLate.push(answer);
        else setTimeout(answer, 0);
        return node;
      }
      setTimeout(load, 0);
      return node;
    }
    return realAppend(node);
  });

  win.fetch = vi.fn((url: string, init?: RequestInit) => {
    const u = String(url);
    fetches.push(u);
    if (init && init.method === 'POST' && init.body) {
      try { posts.push({ url: u, body: JSON.parse(String(init.body)) as Dict }); } catch { posts.push({ url: u, body: { raw: init.body } }); }
    }
    const own = opts.api ? opts.api(u, init) : undefined;
    if (own) {
      return Promise.resolve(own).then((a) => (a.raw ? a.raw : jsonResponse(a.body ?? {}, (a.status ?? 200) < 400, a.status ?? 200)));
    }
    if (u.includes('/api/widget/conversations') && u.includes('/read')) return Promise.resolve(jsonResponse({ ok: true }));
    if (u.includes('/api/widget/conversations')) {
      const answer = () => jsonResponse({
        conversations: (opts.conversations || []).map((c) => ({
          id: c.id,
          status: c.status || 'open',
          preview: 'preview ' + c.id,
          unreadCount: c.unreadCount || 0,
          outbound: !!c.outbound,
          updatedAt: c.updatedAt || new Date().toISOString(),
          lastMessageAt: c.updatedAt || new Date().toISOString(),
          operatorName: c.operatorName ?? null,
          operatorAvatar: c.operatorAvatar ?? null,
          operatorOnline: !!c.operatorOnline,
          ...(c.unreadReplies !== undefined ? { unreadReplies: c.unreadReplies } : {}),
          ...(c.endedAt !== undefined ? { endedAt: c.endedAt } : {}),
          ...(c.hasVisitorMessage !== undefined ? { hasVisitorMessage: c.hasVisitorMessage } : {}),
        })),
      });
      if (opts.holdConversations) return new Promise((res) => heldConversations.push(() => res(answer())));
      return Promise.resolve(answer());
    }
    if (u.includes('/api/realtime/connect')) {
      return Promise.resolve(jsonResponse(opts.realtime
        ? { vendor: 'centrifugo', token: 't', ws_url: 'wss://rt.test', capabilities: { supportsTyping: true, supportsRealtime: true } }
        : { vendor: 'polling_builtin' }));
    }
    if (u.includes('/api/widget/identity/me')) {
      return Promise.resolve(jsonResponse(opts.identity || { identity_state: 'anonymous', contact: null }));
    }
    if (u.includes('/api/widget/identity/prechat')) {
      return Promise.resolve(jsonResponse({ ok: true, contact_id: 'contact-1' }));
    }
    if (u.includes('/api/widget/ai-agent/qna-suggestions')) return Promise.resolve(jsonResponse({ questions: [] }));
    if (u.includes('/api/widget/ai-agent/intro')) return Promise.resolve(jsonResponse({ sent: false }));
    if (u.includes('/api/widget/kb/categories')) {
      return Promise.resolve(jsonResponse({ categories: opts.kb?.categories || [], articles: opts.kb?.articles || [] }));
    }
    if (u.includes('/api/widget/kb/article?')) {
      return Promise.resolve(jsonResponse({ article: opts.kb?.article || null }));
    }
    if (u.includes('/api/widget/kb/search')) {
      const q = new URL(u).searchParams.get('q') || '';
      const answer = () => jsonResponse({ results: (opts.kbSearch || {})[q] || [] });
      if (opts.holdKbSearch) return new Promise((res) => heldSearches.push(() => res(answer())));
      return Promise.resolve(answer());
    }
    if (u.includes('/feedback')) return Promise.resolve(jsonResponse({ ok: true, rating: 'neutral' }));
    if (u.includes('/api/widget/attachments/init')) return Promise.resolve(jsonResponse({ attachment_id: 'att-1' }));
    if (/\/api\/widget\/attachments\/[^/]+\/upload/.test(u)) return Promise.resolve(jsonResponse({ ok: true }));
    return Promise.resolve(jsonResponse({}));
  });

  loadAsset('public/widget/presentation-registry.js');
  loadAsset('public/widget/presentation-default.js');
  loadAsset('public/widget/runtime-kb.js');
  loadAsset('public/widget/runtime-ext.js');
  loadAsset('public/widget/runtime-rt-resolver.js');
  if (!opts.coreParts || opts.coreParts === 'before') CORE_PARTS.forEach(loadAsset);
  loadAsset('public/widget/runtime.js');

  const base = win.__gs_presentation_default as PresentationModule;
  let templateId = 'default';
  if (realTemplate) {
    loadAsset(`public/widget/presentation-${realTemplate}.js`);
    templateId = realTemplate;
    const key = `__gs_presentation_${realTemplate}`;
    const real = win[key] as PresentationModule;
    win[key] = Object.assign({}, real, {
      create(env: Dict) { capturedEnv = env; return wrapSurfaces(real.create(env), calls); },
    });
  } else if (typeof opts.renderer === 'function') {
    const factory = opts.renderer;
    templateId = 'tx';
    win.__gs_presentation_tx = {
      id: 'tx',
      create(env: Dict) {
        capturedEnv = env;
        const r = base.create(env);
        return wrapSurfaces(Object.assign({}, r, factory(r as BaseRenderer, env)), calls);
      },
    };
    const extras = opts.extras;
    win.__gs_presentation_registry = { resolve: () => ({ id: 'tx', globalKey: '__gs_presentation_tx', extras }) };
  } else {
    const realCreate = base.create;
    win.__gs_presentation_default = Object.assign({}, base, {
      create(env: Dict) { capturedEnv = env; return wrapSurfaces(realCreate(env), calls); },
    });
  }

  const host = document.createElement('gs-widget-test');
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });
  if (opts.shellAccent) {
    const shellDiv = document.createElement('div');
    shellDiv.className = 'shell';
    shellDiv.style.setProperty('--gs-primary', opts.shellAccent);
    shadow.appendChild(shellDiv);
  }
  const launcher = document.createElement('button');
  shadow.appendChild(launcher);

  const runtime = (win.__gs_runtime as RuntimeGlobal).init(
    {
      workspaceId: 'ws-test',
      _apiBase: 'https://api.test',
      _assetBase: 'https://cdn.test',
      _sessionToken: 'tok',
      locale: 'fa',
      templateId,
      workspaceName: 'فروشگاه نیلوفر',
      aiAgent: { visitorFacing: false, providerReady: false, introCapable: false },
      features: { chat: true, knowledgeBase: true },
      prechatEnabled: false,
      teamMembers: [
        { name: 'سارا', avatar: null, online: true },
        { name: 'مهدی', avatar: null, online: false },
      ],
      ...(opts.config || {}),
    },
    {
      shadowRoot: shadow, shellEl: host, launcher, setUnread(n: number) { unread.push(n); }, setOperatorTyping() {},
      onOpenState() { openStates.push(runtime.isOpen()); },
      onLanguage() { languageChanges += 1; },
    },
  );
  if (opts.open !== false) runtime.open();

  const panel = shadow.querySelector('.panel') as HTMLElement;
  return {
    runtime,
    shadow,
    panel,
    body: panel.querySelector('[data-body]') as HTMLElement,
    env: () => capturedEnv,
    calls,
    lastCall: (surface: string) => {
      for (let i = calls.length - 1; i >= 0; i--) if (calls[i].surface === surface) return calls[i].args;
      return undefined;
    },
    fetches,
    posts,
    historyReads,
    subscriptions,
    emitTyping: (payload?: Dict) => { if (typingHook) typingHook({ payload: payload || { actor: 'agent' } }); },
    emitReaction: (payload: Dict) => { if (reactionHook) reactionHook(payload); },
    emitMessages: (messages) => { if (messageHook) messageHook({ messages }); },
    emitSeen: (payload: Dict) => { if (seenHook) seenHook(payload); },
    emitTeam: (payload: Dict) => { if (teamHook) teamHook(payload); },
    emitReconnect: () => { if (reconnectHook) reconnectHook(); },
    emitPoll: (messages) => { if (pollHook) pollHook(messages); },
    emitPollConversation: (cid, status) => { if (pollConvHook) pollConvHook(cid, status); },
    pollConversationId: () => (pollCidHook ? pollCidHook() || null : null),
    unread,
    openStates,
    languageChanges: () => languageChanges,
    events,
    releaseKbSearch: () => { while (heldSearches.length) heldSearches.shift()!(); },
    scripts,
    releaseExt: () => { while (heldExt.length) heldExt.shift()!(); },
    releaseLate: () => { while (heldLate.length) heldLate.shift()!(); },
    releaseParts: (...ids) => {
      const now = heldParts.splice(0);
      heldParts.push(...now.filter((p) => ids.length > 0 && !ids.includes(p.id)));
      now.filter((p) => !heldParts.includes(p)).forEach((p) => p.answer());
    },
    failParts: () => { partsLost = true; heldParts.splice(0).forEach((p) => p.lost()); },
    releaseConversations: () => { while (heldConversations.length) heldConversations.shift()!(); },
    releaseHistory: () => { while (heldHistory.length) heldHistory.shift()!(); },
    releaseEmoji: () => { while (heldEmoji.length) heldEmoji.shift()!(); },
    q: <T extends Element = HTMLElement>(sel: string) => shadow.querySelector(sel) as T | null,
  };
}

/** Types into a field the way a browser does: value, then an input event. */
export function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function click(el: Element | null) {
  if (!el) throw new Error('nothing to click');
  (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

export function key(el: Element, k: string, extra: KeyboardEventInit = {}) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
}
