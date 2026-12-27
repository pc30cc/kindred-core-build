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
  | 'conversation_created' | 'accepted' | 'uncertain' | 'duplicate';
export interface Result { status: Status; reference?: string }
export interface Input {
  provider: Provider;
  origin: string;
  action: Action;
  body?: string;
  timeoutMs?: number;
  identity?: {name: string; email: string; phone: string};
  zendesk?: 'classic' | 'messaging';
  conversationId?: string;
  topic?: string;
}
type Callback = (...args: unknown[]) => unknown;
// The worker is typechecked without the DOM library. Describe only the
// browser fields used by the callback that Playwright runs inside the page.
type LocalWindow = {
  readonly top: unknown;
  readonly location: { protocol: string; origin: string; href: string };
  tidioChatApi?: { getStatus(): unknown; open(): void; on(event: string, cb: Callback): void; messageFromVisitor(body: string): void };
  LiveChatWidget?: { on(event: string, cb: Callback): void; call(name: string, data?: object): void };
  jivo_api?: { chatMode(): string; open(opts: {start: string}): {result: string};
    sendOfflineMessage(data: object): {result: string} };
  zE?: Callback;
  $zoho?: {salesiq?: {visitor: {question(body: string): void}; floatwindow: {visible(mode: string): void};
    chat?: {start(): void}}};
  Intercom?: Callback;
  LiveAgent?: {createButton: Callback};
  chatButton?: {onClick(): void};
  drift?: {on(event: string, cb: Callback): void; api?: {openChat(): void}};
  fcWidget?: {isLoaded(): boolean; open(opts?: object): void};
  olark?: Callback;
};

export async function invokeWidget(input: Input): Promise<Result> {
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
  const timeout = Math.max(50, Math.min(15000, input.timeoutMs ?? 5000));
  // No send action is performed in any readiness callback. A late callback
  // after a timeout can only resolve its own, already settled promise.
  const helpers = {
    async event(register: (done: (result: Result) => void) => void, afterSend = false) {
      return new Promise<Result>(resolve => {
        const deadline = setTimeout(() => resolve({status: afterSend ? 'uncertain' : 'unavailable'}), timeout);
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
        const lc = w.LiveChatWidget;
        if (!lc || typeof lc.on !== 'function' || typeof lc.call !== 'function') return unavailable;
        if (submitting) return manual;
        const state = await helpers.event(done => lc.on('ready', () => done(ready)));
        if (state.status !== 'ready' || action === 'probe') return state;
        if (helpers.wrongOrigin()) return wrong;
        if (drafting) lc.call('maximize', {messageDraft:body}); else lc.call('maximize');
        return drafting ? draft : opened;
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
        return {status:result?.result === 'ok' ? 'submitted' : result?.result === 'fail' ? 'rejected' : 'uncertain'};
      }
      case 'zendesk': {
        // zE is also a bootstrap queue. Never infer the generation from that function.
        const ze = w.zE;
        if (typeof ze !== 'function' || !['messaging','classic'].includes(input.zendesk ?? '')) return unavailable;
        if (drafting) return manual;
        if (input.zendesk === 'classic') {
          if (action === 'open') { ze('webWidget','open'); return opened; }
          const state = await helpers.event(done => ze('webWidget:on','chat:connected', () => done(ready)));
          if (!submitting || state.status !== 'ready') return state;
          if (helpers.wrongOrigin()) return wrong;
          attempted = true;
          ze('webWidget','chat:send',body);
          return {status:'uncertain'};
        }
        const state = await helpers.event(done => ze('messenger:get','config', (raw: unknown) => {
          const config = raw as {canUserCreateMoreConversations?:boolean} | null;
          if (typeof config?.canUserCreateMoreConversations !== 'boolean') { done(unavailable); return; }
          if (submitting && !conversationId && !config.canUserCreateMoreConversations) { done({status:'rejected'}); return; }
          done(ready);
        }));
        if (state.status !== 'ready' || action === 'probe') return state;
        if (helpers.wrongOrigin()) return wrong;
        if (action === 'open') { ze('messenger','open'); return opened; }
        if (conversationId !== undefined && !helpers.validReference(conversationId)) return {status:'invalid'};
        const message = {content: {type:'text',text:body}};
        return helpers.event(done => {
          const receiver = { callback(error: unknown, result: unknown) {
            if (error) { done({status:'rejected'}); return; }
            const id = (result as {id?:unknown} | null)?.id;
            done(helpers.validReference(id) ? {status:conversationId ? 'accepted' : 'conversation_created', reference:id} : {status:'uncertain'});
          } };
          attempted = true;
          if (conversationId) ze('messenger','sendMessage',message,conversationId,receiver.callback);
          else ze('messenger','newConversation',{message},receiver.callback);
        }, true);
      }
      case 'zoho-salesiq': {
        const api = w.$zoho?.salesiq;
        if (typeof api?.floatwindow?.visible !== 'function' || typeof api.visitor?.question !== 'function') return unavailable;
        if (action === 'probe') return ready;
        // chat.start is restricted to the host site's click handler.
        if (submitting) return manual;
        if (drafting) api.visitor.question(body);
        api.floatwindow.visible('show');
        return drafting ? draft : opened;
      }
      case 'intercom': {
        const ic = w.Intercom;
        if (typeof ic !== 'function') return unavailable;
        const state = await helpers.event(done => ic('ready', () => done(ready)));
        if (state.status !== 'ready' || action === 'probe') return state;
        if (helpers.wrongOrigin()) return wrong;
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
      }
      case 'liveagent': {
        if (typeof w.LiveAgent?.createButton !== 'function' || typeof w.chatButton?.onClick !== 'function') return unavailable;
        if (action === 'probe') return ready;
        if (action !== 'open') return manual;
        w.chatButton.onClick();
        return opened;
      }
      case 'drift': {
        const sdk = w.drift;
        if (typeof sdk?.on !== 'function') return unavailable;
        if (drafting || submitting) return manual;
        const state = await helpers.event(done => sdk.on('ready', () => done(
          typeof sdk.api?.openChat === 'function' ? ready : unavailable)));
        if (state.status !== 'ready' || action === 'probe') return state;
        if (helpers.wrongOrigin()) return wrong;
        sdk.api!.openChat();
        return opened;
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
        const state = await helpers.event(done => olark('api.chat.onReady', () => done(ready)));
        if (state.status !== 'ready' || action === 'probe') return state;
        if (helpers.wrongOrigin()) return wrong;
        olark('api.box.expand');
        return opened;
      }
      default: return unavailable;
    }
  } catch {
    return {status: attempted ? 'uncertain' : 'unavailable'};
  }
}
