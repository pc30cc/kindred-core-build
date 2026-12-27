// Classic script for isolated browser test pages. No SDK imports, frames or network.
(() => {
  'use strict';

  const installed = new Set();
  window.installFake = function installFake(provider, variant = 'ok') {
    for (const key of installed) delete window[key];
    installed.clear();
    const calls = window.calls = [];
    const ready = variant !== 'unready';
    const ack = ready && variant !== 'silent';
    const handlers = new Map();

    function expose(key, sdk) {
      installed.add(key);
      window[key] = sdk;
    }
    function record(name, ...args) {
      // Take a snapshot so later SDK calls cannot mutate the test evidence.
      calls.push({ name, args: structuredClone(args.filter(v => typeof v !== 'function')) });
    }
    function send(name, ...args) {
      record(name, ...args);
      if (variant === 'throw') throw new Error('Synthetic send failure');
    }
    function later(callback, ...args) {
      if (ready && typeof callback === 'function') {
        setTimeout(() => { if (window.calls === calls) callback(...args); }, 0);
      }
    }
    function on(event, callback) {
      if (typeof callback !== 'function') throw new TypeError('A listener is required');
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event).add(callback);
      return () => handlers.get(event).delete(callback);
    }
    function emit(event, ...args) {
      // Only listeners registered before the action can receive its event.
      for (const callback of handlers.get(event) || []) {
        later(() => { if (handlers.get(event).has(callback)) callback(...args); });
      }
    }
    function subscribe(event, callback) {
      if (event === 'ready') later(callback);
      else on(event, callback);
    }

    switch (provider) {
      case 'tidio': {
        expose('tidioChatApi', {
          on: subscribe,
          off(event, callback) { handlers.get(event)?.delete(callback); },
          getStatus: () => ready ? (variant === 'offline' ? 'offline' : 'online') : null,
          show() { record('show'); },
          open() { record('open'); emit('beforeOpen'); emit('open'); },
          messageFromVisitor(text) {
            send('messageFromVisitor', text);
            if (ack && typeof text === 'string' && text.trim()) {
              emit('messageFromVisitor', {
                message: variant === 'wrong' ? text + ' [different]' : text,
                fromBot: false,
                type: 'text',
              });
            }
          },
        });
        later(() => document.dispatchEvent(new Event('tidioChat-ready')));
        break;
      }
      case 'livechat': {
        const state = { availability: 'online', visibility: 'minimized' };
        function listen(event, callback) {
          if (event === 'ready') {
            if (ready) callback({ state: { ...state }, customerData: { id: 'guest' } });
          } else on(event, callback);
        }
        expose('LiveChatWidget', {
          on: listen,
          once(event, callback) {
            if (event === 'ready') return listen(event, callback);
            const off = on(event, data => { off(); callback(data); });
          },
          off(event, callback) { handlers.get(event)?.delete(callback); },
          get(key) { return ready && key === 'state' ? { ...state } : undefined; },
          call(action, ...args) {
            record(action, ...args);
            if (ready && action === 'maximize') {
              state.visibility = 'maximized';
              emit('visibility_changed', { visibility: state.visibility });
            }
          },
        });
        break;
      }
      case 'jivochat': {
        if (!ready) { expose('jivo_api', {}); break; }
        const mode = variant === 'online' ? 'online' : 'offline';
        expose('jivo_api', {
          chatMode: () => mode,
          open(...args) {
            record('open', ...args);
            later(() => window.jivo_onOpen?.());
            return { result: 'ok' };
          },
          setContactInfo(data) { record('setContactInfo', data); },
          sendOfflineMessage(data) {
            send('sendOfflineMessage', data);
            if (variant === 'reject' || mode !== 'offline' || !data?.message?.trim()) {
              return { result: 'fail', error: 'Offline message rejected' };
            }
            if (ack) return { result: 'ok' };
          },
        });
        later(() => window.jivo_onLoadCallback?.());
        break;
      }
      case 'zendesk': {
        const classic = variant === 'classic';
        const ns = classic ? 'webWidget' : 'messenger';
        let active = false;
        function zE(scope, command, ...args) {
          if (typeof scope === 'function') { later(scope); return; }
          if (scope === ns + ':on') {
            if (classic && command === 'chat:connected') later(args[0]);
            return on(command, args[0]);
          }
          if (classic && scope === 'webWidget:get' && command === 'display') return 'hidden';
          if (classic && scope === 'webWidget:get' && command === 'chat:isChatting') {
            return active;
          }
          if (!classic && scope === 'messenger:get' && command === 'config') {
            later(args[0], { canUserCreateMoreConversations: variant !== 'limited', multiConvoEnabled: true });
            return;
          }
          if (scope !== ns) return;
          if (command === 'open') {
            record(scope, command);
            emit('open', { type: 'messagingOpened', id: 'test-open', createdAt: Date.now() });
          } else if (classic && command === 'chat:send') {
            send(scope, command, ...args);
            if (ack) { active = true; emit('chat:start'); }
          } else if (!classic && ['newConversation', 'sendMessage'].includes(command)) {
            send(scope, command, ...args);
            const creating = command === 'newConversation';
            const input = creating ? args[0]?.message : args[0];
            const cb = creating ? args[1] : args[2];
            if (!ack) return;
            const valid = (creating && input === undefined) ||
              (input?.content?.type === 'text' && input.content.text?.trim());
            if (variant === 'reject' || (creating && variant === 'limited') ||
                !valid || (!creating && !args[1]?.trim())) {
              later(cb, {
                type: creating ? 'ConversationCreationError' : 'SendMessageError',
                reason: creating ? 'Conversation creation failed' : 'Message send failed',
                message: 'Synthetic rejection',
              });
            } else {
              later(cb, null, variant === 'no-id' ? {} : creating
                ? { id: 'test-conversation', status: 'active', createdAt: Date.now() }
                : variant === 'timestamp-only' ? { id: null, receivedAt: Math.floor(Date.now()/1000) }
                : variant === 'bad-timestamp' ? { id: null, receivedAt: 'invalid' }
                : { id: 'test-message', receivedAt: Date.now() });
            }
          } else record(scope, command, ...args);
        }
        zE.on = (event, callback) => on(event, callback);
        expose('zE', zE);
        break;
      }
      case 'zoho-salesiq': {
        const salesiq = ready ? {
          visitor: {
            question(text) { record('visitor.question', text); },
            name(value) { record('visitor.name', value); },
            email(value) { record('visitor.email', value); },
          },
          floatwindow: { visible(value) { record('floatwindow.visible', value); } },
          chat: { start(...args) { send('chat.start', ...args); } },
        } : {};
        expose('$zoho', { salesiq });
        later(() => salesiq.ready?.());
        break;
      }
      case 'intercom': {
        expose('Intercom', (command, ...args) => {
          if (command === 'ready') { later(args[0]); return; }
          if (['onShow', 'onConversationStart'].includes(command)) {
            on(command, args[0]);
            return;
          }
          if (command === 'startConversation') {
            send(command, ...args);
            if (ack && args[0]?.trim()) emit('onConversationStart', 'test-conversation');
          } else {
            record(command, ...args);
            if (command === 'show' || command === 'showNewMessage') emit('onShow');
          }
        });
        break;
      }
      case 'liveagent': {
        const button = { onClick(...args) { record('onClick', ...args); } };
        expose('LiveAgent', {
          createButton(...args) { record('createButton', ...args); return button; },
        });
        if (ready) expose('chatButton', button);
        break;
      }
      case 'drift': {
        const api = {
          openChat() { record('api.openChat'); emit('chatOpen'); },
          setUserAttributes(data) { record('api.setUserAttributes', data); },
        };
        expose('drift', {
          api: ready ? api : undefined,
          on(event, callback) {
            if (event === 'ready') later(callback, api, { chatOpen: false });
            else on(event, callback);
          },
        });
        break;
      }
      case 'freshchat': {
        expose('fcWidget', {
          isLoaded: () => ready,
          on(event, callback) {
            if (event === 'widget:loaded') later(callback);
            else on(event, callback);
          },
          open(...args) { record('open', ...args); emit('widget:opened'); },
          user: { setProperties(data) { record('user.setProperties', data); } },
        });
        break;
      }
      case 'olark': {
        expose('olark', (command, ...args) => {
          if (command === 'api.chat.onReady') { later(args[0]); return; }
          if (typeof args[0] === 'function') { on(command, args[0]); return; }
          record(command, ...args);
          if (command === 'api.box.expand') emit('api.box.onExpand');
        });
        break;
      }
      default: throw new Error('Unknown fixture provider ' + provider);
    }
  };
})();
