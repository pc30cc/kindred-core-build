/**
 * Official visitor SDK calls for an explicitly selected widget on a managed site.
 * This function is passed directly to Playwright. It must not close over Node state.
 * A widget opening, taking a draft, and accepting a particular message are distinct.
 */
export const providers = [
  'tidio', 'livechat', 'jivochat', 'zendesk', 'zoho-salesiq',
  'intercom', 'liveagent', 'drift', 'freshchat', 'olark',
] as const;
export type Provider = typeof providers[number];
export type Action = 'probe' | 'open' | 'draft' | 'submit';
export type Status =
  | 'ready' | 'offline' | 'unavailable' | 'wrong_origin' | 'invalid' | 'rejected'
  | 'manual_required' | 'open_requested' | 'draft_requested' | 'submitted'
  | 'validated' | 'conversation_created' | 'accepted' | 'uncertain' | 'duplicate';
export interface Result {
  status: Status;
  reference?: string;
  reason?: 'sdk_missing' | 'sdk_not_ready' | 'button_missing' | 'unbound_button' | 'ready_timeout' | 'check_phone' | 'check_email';
}
// After an asynchronous SDK check, return a pending operation to the host.
// Only the host can recheck session lifetime and permission before running it.
export type Staged = Result | (() => Result | Promise<Result>);
export interface Input {
  provider: Provider;
  origin: string;
  action: Action;
  body?: string;
  timeoutMs?: number;
  // A Playwright handle kept in this session only, never set on window.
  memory?: Readiness;
  button?: {onClick(): void};
  identity?: {name: string; email: string; phone: string};
  // Automatic version detection is for read-only sessions only.
  zendesk?: 'classic' | 'messaging' | 'auto';
  conversationId?: string;
  topic?: string;
}
type Callback = (...args: unknown[]) => unknown;
// The worker is typechecked without the DOM library. Describe only the
// browser fields used by the callback that Playwright runs inside the page.
type DriftApi = {openChat(): void};
type DriftSdk = {on(event: string, cb: Callback): void; api?: DriftApi};
export type Readiness = {drift?: {sdk: DriftSdk; api: DriftApi}; olark?: Callback};
type SalesWindow = {visible(mode: string): void};
type LocalWindow = {
  readonly top: unknown;
  readonly location: { protocol: string; origin: string; href: string };
  tidioChatApi?: { getStatus(): unknown; open(): void; on(event: string, cb: Callback): void; messageFromVisitor(body: string): void };
  LC_API?: { open_chat_window?(): void; agents_are_available?(): boolean; chat_window_maximized?(): boolean };
  LiveChatWidget?: { get?(key: 'state'): {availability?: string; visibility?: string} | undefined; on(event: string, cb: Callback): void; call(name: string, data?: object): void };
  jivo_api?: { chatMode(): string; open(opts: {start: string}): {result: string};
    sendOfflineMessage(data: object): {result: string; error?: unknown} };
  zE?: Callback;
  $zoho?: {salesiq?: {visitor?: {question(body: string): void}; floatwindow?: SalesWindow; chatwindow?: SalesWindow;
    chat?: {start(): void}}};
  Intercom?: Callback;
  LiveAgent?: {createButton: Callback};
  chatButton?: {onClick(): void};
  drift?: DriftSdk;
  driftt?: DriftSdk;
  fcWidget?: {isLoaded(): boolean; open(opts?: object): void};
  olark?: Callback;
};

/**
 * Bounded Playwright predicate. Never initialize a widget or overwrite the
 * host's callbacks. A global may be an empty queue until loading completes.
 */
export function hasVisitorSdk(input: Pick<Input, 'provider' | 'origin'>): boolean {
  const w = globalThis as unknown as LocalWindow;
  if (w !== w.top || w.location.origin !== input.origin) return false;
  try {
    switch (input.provider) {
      case 'tidio': return typeof w.tidioChatApi?.open === 'function'
        && ['online','offline'].includes(String(w.tidioChatApi.getStatus()));
      case 'livechat': return (typeof w.LiveChatWidget?.on === 'function' && typeof w.LiveChatWidget.call === 'function')
        || (typeof w.LC_API?.open_chat_window === 'function' && typeof w.LC_API.chat_window_maximized === 'function');
      case 'jivochat': return typeof w.jivo_api?.open === 'function'
        && ['online','offline'].includes(w.jivo_api.chatMode());
      case 'zendesk': return typeof w.zE === 'function';
      case 'zoho-salesiq': return typeof w.$zoho?.salesiq?.floatwindow?.visible === 'function'
        || typeof w.$zoho?.salesiq?.chatwindow?.visible === 'function';
      case 'intercom': return typeof w.Intercom === 'function';
      case 'liveagent': return typeof w.LiveAgent?.createButton === 'function' && typeof w.chatButton?.onClick === 'function';
      case 'drift': return [w.drift, w.driftt].some(sdk => typeof sdk?.api?.openChat === 'function' || typeof sdk?.on === 'function');
      case 'freshchat': return typeof w.fcWidget?.open === 'function' && w.fcWidget.isLoaded() === true;
      case 'olark': return typeof w.olark === 'function';
      default: return false;
    }
  } catch { return false; } // Some stubs throw before their ready event.
}

/** A timeout alone does not distinguish a missing embed from a boot queue. */
export function describeTimeout(input: Pick<Input,'provider'|'origin'>): Result {
  const w = globalThis as unknown as LocalWindow;
  if (w !== w.top || w.location.origin !== input.origin) return {status:'wrong_origin'};
  if (input.provider === 'liveagent' && typeof w.LiveAgent?.createButton === 'function'
      && typeof w.chatButton?.onClick !== 'function') return {status:'unavailable',reason:'button_missing'};
  const present = {
    tidio: 'tidioChatApi' in w, livechat: 'LiveChatWidget' in w || 'LC_API' in w,
    jivochat: 'jivo_api' in w, zendesk: 'zE' in w, 'zoho-salesiq': '$zoho' in w,
    intercom: 'Intercom' in w, liveagent: 'LiveAgent' in w, drift: 'drift' in w || 'driftt' in w,
    freshchat: 'fcWidget' in w, olark: 'olark' in w,
  };
  return {status:'unavailable', reason:present[input.provider] ? 'sdk_not_ready' : 'sdk_missing'};
}

export async function stageWidget(input: Input): Promise<Staged> {
  const w = globalThis as unknown as LocalWindow;
  const { action, provider, origin, body = '', identity, conversationId } = input;
  if (w !== w.top || w.location.protocol !== 'https:' || w.location.origin !== origin) return {status:'wrong_origin'};
  if (!['probe','open','draft','submit'].includes(action)) return {status:'invalid'};
  const initialUrl = w.location.href;
  const submitting = action === 'submit';
  const drafting = action === 'draft';
  if ((submitting || drafting) && (typeof body !== 'string' || !body.trim() || body.length > 2000 || body.includes('\0'))) {
    return {status:'invalid'};
  }
  const timeout = Math.max(1, Math.min(15000, input.timeoutMs ?? 5000));
  const deadline = performance.now() + timeout;
  // No send action is performed in any readiness callback. A late callback
  // after a timeout can only resolve its own, already settled promise.
  const helpers = {
    async event(register: (done: (result: Result) => void) => void, afterSend = false) {
      return new Promise<Result>(resolve => {
        const deadline = setTimeout(() => resolve(afterSend ? {status:'uncertain'}
          : {status:'unavailable',reason:'ready_timeout'}), timeout);
        try {
          register(result => { clearTimeout(deadline); resolve(result); });
        } catch {
          clearTimeout(deadline);
          resolve({status: afterSend ? 'uncertain' : 'unavailable'});
        }
      });
    },
    validReference(id: unknown): id is string {
      return typeof id === 'string' && id.trim().length > 0 && id.length <= 256;
    },
    wrongOrigin() { return w.location.href !== initialUrl || w.location.origin !== origin || w !== w.top; },
    defer(run: () => Result | Promise<Result>): Staged {
      return () => {
        if (helpers.wrongOrigin()) return {status:'wrong_origin'};
        if (performance.now() >= deadline) return {status:'unavailable',reason:'ready_timeout'};
        return run();
      };
    },
  };
  const ready: Result = {status:'ready'};
  const manual: Result = {status:'manual_required'};
  const unavailable: Result = {status:'unavailable'};
  const opened: Result = {status:'open_requested'};
  const draft: Result = {status:'draft_requested'};
  const wrong: Result = {status:'wrong_origin'};
  let attempted = false;
  try {
    switch (provider) {
      case 'tidio': {
        const api = w.tidioChatApi;
        if (!api || typeof api.getStatus !== 'function' || typeof api.open !== 'function') return unavailable;
        const status = api.getStatus();
        if (status !== 'online' && status !== 'offline') return unavailable;
        if (action === 'open') { api.open(); return opened; }
        if (status === 'offline') return {status:'offline'};
        if (action === 'probe') return ready;
        if (drafting) return manual;
        if (typeof api.on !== 'function' || typeof api.messageFromVisitor !== 'function') return unavailable;
        return helpers.event(done => {
          api.on('messageFromVisitor', event => {
            const e = event as { type?: string; message?: string; fromBot?: boolean } | null;
            if (attempted && e?.type === 'text' && e.fromBot !== true && e.message === body) done({status:'submitted'});
          });
          if (helpers.wrongOrigin()) { done(wrong); return; }
          attempted = true;
          api.messageFromVisitor(body);
        }, true);
      }
      case 'livechat': {
        if (submitting) return manual;
        const lc = w.LiveChatWidget;
        const legacy = w.LC_API;
        const modern = typeof lc?.on === 'function' && typeof lc.call === 'function';
        // Only the embedded legacy API can be verified with its getters.
        if (!modern && typeof legacy?.open_chat_window === 'function'
            && typeof legacy.chat_window_maximized === 'function') {
          if (drafting) return manual;
          const expanded = legacy.chat_window_maximized();
          if (typeof expanded !== 'boolean') return unavailable;
          if (action === 'probe') return legacy.agents_are_available?.() === false ? {status:'offline'} : ready;
          if (!expanded) legacy.open_chat_window();
          return opened;
        }
        if (!modern || !lc) return unavailable;
        let state: Result | undefined;
        try {
          const current = lc.get?.('state');
          if (current?.availability === 'online') state = ready;
          if (current?.availability === 'offline') state = {status:'offline'};
        } catch { /* A queue stub can throw before its ready event. */ }
        state ??= await helpers.event(done => lc.on('ready', raw => {
          const payload = raw as {state?:{availability?: string}} | undefined;
          done(payload?.state?.availability === 'offline' ? {status:'offline'} : ready);
        }));
        if (action === 'probe' || !['ready','offline'].includes(state.status)) return state;
        if (helpers.wrongOrigin()) return wrong;
        const live = w.LiveChatWidget;
        if (typeof live?.call !== 'function') return unavailable;
        return helpers.defer(() => {
          if (w.LiveChatWidget !== live) return unavailable;
          if (drafting) live.call('maximize', {messageDraft:body}); else live.call('maximize');
          return drafting ? draft : opened;
        });
      }
      case 'jivochat': {
        const api = w.jivo_api;
        if (!api || typeof api.chatMode !== 'function' || typeof api.open !== 'function') return unavailable;
        const mode = api.chatMode();
        if (mode !== 'online' && mode !== 'offline') return unavailable;
        if (action === 'probe') return mode === 'offline' ? {status:'offline'} : ready;
        if (action === 'open') return api.open({start:'chat'})?.result === 'fail' ? {status:'rejected'} : opened;
        if (drafting || mode !== 'offline') return manual;
        if (!identity?.name?.trim() || !identity.email?.trim() || typeof api.sendOfflineMessage !== 'function') return {status:'invalid'};
        attempted = true;
        const result = api.sendOfflineMessage({name:identity.name,email:identity.email,phone:identity.phone,description:'',message:body});
        // The SDK validates the fields locally. Do not expose a vendor error
        // (which can contain contact details) or retry with made-up fields.
        if (result?.result === 'ok') return {status:'validated'};
        if (result?.result !== 'fail') return {status:'uncertain'};
        if (typeof result.error === 'string') {
          if (/phone/i.test(result.error)) return {status:'rejected',reason:'check_phone'};
          if (/e-?mail/i.test(result.error)) return {status:'rejected',reason:'check_email'};
        }
        return {status:'rejected'};
      }
      case 'zendesk': {
        // zE is also a bootstrap queue. Never infer the generation from that function.
        const ze = w.zE;
        if (typeof ze !== 'function' || !['messaging','classic','auto'].includes(input.zendesk ?? '')) return unavailable;
        if (drafting || (submitting && input.zendesk === 'auto')) return manual;
        // A returning Classic widget may already have fired chat:connected.
        // Display is evidence of a UI only, never authority to submit.
        if (!submitting && input.zendesk !== 'messaging') {
          let display: unknown;
          try { display = ze('webWidget:get','display'); } catch { /* Different API on Messaging. */ }
          // Minimized Classic can return "launcher". Confirm this observed
          // value with a second Classic getter before choosing a namespace.
          const launcher = display === 'launcher' && typeof ze('webWidget:get','chat:isChatting') === 'boolean';
          if (launcher || (typeof display === 'string' &&
              ['helpCenter','chat','contactForm','talk','contactOptions','answerBot','hidden'].includes(display))) {
            if (action === 'probe') return ready;
            if (helpers.wrongOrigin()) return wrong;
            ze('webWidget','open'); return opened;
          }
        }
        if (input.zendesk === 'classic') {
          if (action === 'open') { ze('webWidget','open'); return opened; }
          const state = await helpers.event(done => ze('webWidget:on','chat:connected', () => done(ready)));
          if (!submitting || state.status !== 'ready') return state;
          return helpers.defer(() => {
            if (w.zE !== ze) return unavailable;
            ze('webWidget','chat:send',body);
            return {status:'uncertain'};
          });
        }
        const state = await helpers.event(done => ze('messenger:get','config', (raw: unknown) => {
          const config = raw as {canUserCreateMoreConversations?:boolean} | null;
          if (typeof config?.canUserCreateMoreConversations !== 'boolean') { done(unavailable); return; }
          if (submitting && !conversationId && !config.canUserCreateMoreConversations) { done({status:'rejected'}); return; }
          done(ready);
        }));
        if (state.status !== 'ready') return state;
        if (helpers.wrongOrigin()) return wrong;
        if (w.zE !== ze) return unavailable;
        if (action === 'probe') return ready;
        return helpers.defer(() => {
          if (w.zE !== ze) return unavailable;
          if (action === 'open') { ze('messenger','open'); return opened; }
          if (conversationId !== undefined && !helpers.validReference(conversationId)) return {status:'invalid'};
          const message = {content: {type:'text',text:body}};
          return helpers.event(done => {
            const receiver = { callback(error: unknown, result: unknown) {
              if (error) { done({status:'rejected'}); return; }
              const response = result as {id?:unknown;receivedAt?:unknown} | null;
              const id = response?.id;
              // Messaging can acknowledge an existing-thread send with a
              // timestamp but no ID. Never promote it to a verified message.
              if (conversationId && error === null && id === null && Number.isFinite(response?.receivedAt)) {
                done({status:'submitted'}); return;
              }
              done(helpers.validReference(id) ? {status:conversationId ? 'accepted' : 'conversation_created', reference:id} : {status:'uncertain'});
            } };
            if (conversationId) ze('messenger','sendMessage',message,conversationId,receiver.callback);
            else ze('messenger','newConversation',{message},receiver.callback);
          }, true);
        });
      }
      case 'zoho-salesiq': {
        const api = w.$zoho?.salesiq;
        const panel = typeof api?.floatwindow?.visible === 'function' ? api.floatwindow : api?.chatwindow;
        if (typeof panel?.visible !== 'function') return unavailable;
        if (action === 'probe') return ready;
        // chat.start is restricted to the host site's click handler.
        if (submitting) return manual;
        if (drafting) {
          if (typeof api?.visitor?.question !== 'function') return manual;
          api.visitor.question(body);
        }
        panel.visible('show');
        return drafting ? draft : opened;
      }
      case 'intercom': {
        const queue = w.Intercom;
        if (typeof queue !== 'function') return unavailable;
        const state = await helpers.event(done => queue('ready', () => done(ready)));
        if (state.status !== 'ready') return state;
        if (helpers.wrongOrigin()) return wrong;
        // The loader can replace the queue function during boot.
        const ic = w.Intercom;
        if (typeof ic !== 'function') return unavailable;
        if (action === 'probe') return ready;
        return helpers.defer(() => {
          if (w.Intercom !== ic) return unavailable;
          if (action === 'open') { ic('show'); return opened; }
          if (drafting) { ic('showNewMessage',body); return draft; }
          if (conversationId !== undefined) return manual;
          return helpers.event(done => {
            ic('onConversationStart', (id: unknown) => {
              if (attempted && helpers.validReference(id)) done({status:'conversation_created',reference:id});
            });
            if (helpers.wrongOrigin()) { done(wrong); return; }
            attempted = true;
            ic('startConversation',body);
          }, true);
        });
      }
      case 'liveagent': {
        if (typeof w.LiveAgent?.createButton !== 'function' || typeof w.chatButton?.onClick !== 'function') return unavailable;
        if (!input.button || input.button !== w.chatButton) return {status:'manual_required',reason:'unbound_button'};
        if (action === 'probe') return ready;
        if (action !== 'open') return manual;
        input.button.onClick();
        return opened;
      }
      case 'drift': {
        if (drafting || submitting) return manual;
        const candidates = [w.drift,w.driftt] as const;
        const previous = input.memory?.drift;
        const sdk = candidates.find(s => typeof s?.api?.openChat === 'function')
          ?? (previous && candidates.includes(previous.sdk) ? previous.sdk : undefined)
          ?? candidates.find(s => typeof s?.on === 'function');
        if (!sdk) return unavailable;
        let api = typeof sdk.api?.openChat === 'function' ? sdk.api : (previous?.sdk === sdk ? previous.api : undefined);
        if (typeof api?.openChat !== 'function') {
          if (typeof sdk.on !== 'function') return unavailable;
          const state = await helpers.event(done => sdk.on('ready', raw => {
            const loaded = raw as DriftApi | undefined;
            api = typeof loaded?.openChat === 'function' ? loaded : sdk.api;
            done(typeof api?.openChat === 'function' ? ready : unavailable);
          }));
          if (state.status !== 'ready') return state;
        }
        if (helpers.wrongOrigin()) return wrong;
        if (typeof api?.openChat !== 'function' || w.drift !== candidates[0] || w.driftt !== candidates[1]) return unavailable;
        if (input.memory) input.memory.drift = {sdk,api};
        if (action === 'probe') return ready;
        const active = api;
        const selectedApi = sdk.api;
        return helpers.defer(() => {
          if (w.drift !== candidates[0] || w.driftt !== candidates[1] || sdk.api !== selectedApi) return unavailable;
          active.openChat();
          return opened;
        });
      }
      case 'freshchat': {
        const fc = w.fcWidget;
        if (typeof fc?.isLoaded !== 'function' || typeof fc.open !== 'function' || !fc.isLoaded()) return unavailable;
        if (action === 'probe') return ready;
        if (submitting) return manual;
        if (drafting) fc.open({replyText:body, ...(input.topic ? {name:input.topic} : {})});
        else fc.open();
        return drafting ? draft : opened;
      }
      case 'olark': {
        const olark = w.olark;
        if (typeof olark !== 'function') return unavailable;
        if (drafting || submitting) return manual;
        const state = input.memory?.olark === olark ? ready
          : await helpers.event(done => olark('api.chat.onReady', () => done(ready)));
        if (state.status !== 'ready') return state;
        if (helpers.wrongOrigin()) return wrong;
        if (w.olark !== olark) return unavailable;
        if (input.memory) input.memory.olark = olark;
        if (action === 'probe') return ready;
        return helpers.defer(() => {
          if (w.olark !== olark) return unavailable;
          olark('api.box.expand');
          return opened;
        });
      }
      default: return unavailable;
    }
  } catch {
    return {status: attempted ? 'uncertain' : 'unavailable'};
  }
}
