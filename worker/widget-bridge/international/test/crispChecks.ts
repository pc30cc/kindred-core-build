// Run with node --import tsx worker/widget-bridge/international/test/crispChecks.ts.
// Offline by construction. The event emitter never opens a real relay socket.
import { EventEmitter } from 'node:events';
import { strict as assert } from 'node:assert';
import { chromium, type Page } from '@playwright/test';
import { makeAdapter } from '../../adapters.js';
import { hasRespokCrisp, makeRespokCrispAdapter, watchCrispSockets } from '../../respokCrisp.js';

const identity = { name: 'Tester', email: 'test@example.invalid', phone: '' };
const empty = { name: '', email: '', phone: '' };
const body = 'سلام 👋\nA test & <text>';
const editor = '<textarea aria-label="Chat message"></textarea>';
const origin = 'wss://client.relay.crisp.chat/w/1/?EIO=4&transport=websocket';
const session = { session_id: 'session_test', website_id: 'site1', origin: 'chat' };
const echo = { ...session, fingerprint: 101, type: 'text', content: body, from: 'user' };
const ack = { ...session, fingerprints: [101] };
type History = { actions: string[]; posted: string[] };
type Fixture = typeof globalThis & {
  historyLog: History; callbacks: Record<string, (m: unknown) => void>;
  CRISP_WEBSITE_ID: string; mount(): void; $crisp: object; sid: string; hidden: boolean;
  document: { querySelector(s: string): { insertAdjacentHTML(position: string, html: string): void } };
};
const options = { respok: true, timeoutMs: 450 };
const read = (p: Page) => p.evaluate(() => (globalThis as Fixture).historyLog);

function setup(content: string, setupScript = 'mount()') {
  return `<form><input name="name"><textarea></textarea><button>Submit</button></form>
    <div class="crisp-client"><div id="crisp-chatbox" hidden>${content}</div></div>
    <script>
      window.callbacks = {};
      window.historyLog = {actions:[], posted:[]};
      window.$crisp = [];
      window.CRISP_WEBSITE_ID = "site1";
      window.sid = "session_test";
      const panel = document.querySelector('#crisp-chatbox');
      function mount() {
        window.$crisp = {
          get(key){ if (key === 'session:identifier') return window.sid },
          is(key){ return {'chat:hidden':!!window.hidden, 'chat:visible':!window.hidden, 'chat:opened':!panel.hidden}[key] || false },
          push([verb, key, payload]){
            if (verb === 'on') { callbacks[key] = payload; return }
            historyLog.actions.push(key);
            if (key === 'chat:open') panel.hidden = false;
            if (key === 'user:email') panel.querySelector('[data-valid]')?.remove();
            if (key === 'message:send') {
              historyLog.posted.push(payload[1]);
              if (!window.quiet) callbacks['message:sent']({type:payload[0],content:payload[1],fingerprint:101,from:'user'});
            }
          }
        };
      }
      ${setupScript};
    </script>`;
}

async function run() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BRIDGE_TEST_CHROMIUM || undefined });
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  const errors: string[] = [];
  await ctx.route('**/*', async route => { errors.push(route.request().url()); await route.abort(); });
  let passed = 0;
  async function test(name: string, html: string, work: (p: Page) => Promise<void>) {
    const p = await ctx.newPage();
    try {
      p.on('pageerror', err => errors.push(err.message));
      watchCrispSockets(p);
      await p.setContent(html);
      await work(p);
      assert.deepEqual(errors, []);
      assert.equal(await p.locator('body > form input').inputValue().catch(() => ''), '');
      console.log('PASS', name);
      passed++;
    } finally { await p.close(); }
  }

  try {
    await test('explicit selection and automatic detection use Crisp in Respok', setup(editor), async p => {
      const opts = { respok:true, timeoutMs:1700 };
      const one = await makeAdapter(p, 'auto', {}, ['crisp','livechat'], opts);
      assert.equal(one.provider, 'crisp');
      await p.evaluate("window.Tawk_API={maximize(){}}");
      await assert.rejects(makeAdapter(p, 'auto', {}, ['tawk-to','crisp'], opts), /ambiguous_widget/);
      const selected = await makeAdapter(p, 'crisp', {}, ['tawk-to','crisp'], opts);
      assert.equal(selected.provider, 'crisp');
      await assert.rejects(makeAdapter(p, 'crisp', {}, ['livechat'], opts), /provider_not_allowed/);
      await assert.rejects(makeAdapter(p, 'goftino', {}, ['goftino'], opts), /provider_not_allowed/);
      assert.deepEqual((await read(p)).actions, []);
    });
    await test('only recognized visitor profile fields are identified', setup('<div data-valid><input name="name"><input type="email"></div>' + editor), async p => {
      const a = await makeRespokCrispAdapter(p, options);
      await a.prepare(identity);
      assert.deepEqual((await read(p)).actions, ['chat:open', 'user:nickname', 'user:email']);
    });
    await test('missing visitor name', setup('<input name="name" required>' + editor), async p => {
      const a = await makeRespokCrispAdapter(p, options);
      await assert.rejects(a.prepare(empty), /identity_required/);
      assert.deepEqual((await read(p)).actions, ['chat:open']);
    });
    await test('inert queue times out', setup(editor, ''), async p => {
      assert.equal(await hasRespokCrisp(p), false);
      await assert.rejects(makeRespokCrispAdapter(p, options), /widget_load_timeout/);
    });
    await test('other provider stays untouched', setup('<iframe id="chat-widget-minimized"></iframe>', 'panel.hidden=false'), async p => {
      await assert.rejects(makeRespokCrispAdapter(p, options), /widget_provider_mismatch/);
      assert.deepEqual((await read(p)).actions, []);
    });
    await test('late SDK, exact identity, no sender side effect', setup(editor, 'setTimeout(mount,80)'), async p => {
      const a = await makeRespokCrispAdapter(p, options);
      assert.equal(a.provider, 'crisp');
      await a.prepare(identity);
      await a.prepare(identity);
      assert.equal(await hasRespokCrisp(p), true);
      assert.deepEqual(await read(p), { actions: ['chat:open', 'user:nickname', 'user:email'], posted: [] });
    });
    await test('chat message form with optional file upload', setup('<form><input type=file>' + editor + '</form>'), async p => {
      const a = await makeRespokCrispAdapter(p, options);
      await a.prepare(empty);
      assert.equal(await p.locator('input[type=file]').inputValue(), '');
      assert.deepEqual((await read(p)).actions, ['chat:open']);
    });
    await test('SDK accepts contact detail without submitting a form', setup('<input data-valid type=email>' + editor), async p => {
      const a = await makeRespokCrispAdapter(p, options);
      await a.prepare(identity);
      assert.equal((await read(p)).posted.length, 0);
    });
    for (const [name, markup, expected] of [
      ['verification', '<input autocomplete="one-time-code">' + editor, /verification_required/],
      ['login', '<input type=password>' + editor, /verification_required/],
      ['custom form', '<input name=order>' + editor, /manual_action_required/],
      ['mandatory upload', '<input type=file required>' + editor, /manual_action_required/],
      ['unchecked consent', '<input type=checkbox>' + editor, /manual_action_required/],
      ['multiple editors', editor + editor, /ambiguous_widget/],
      ['required telephone', '<input type=tel required>' + editor, /identity_required/],
      ['unresolved contact form', '<input type=email>' + editor, /prechat_incomplete/],
      ['disabled composer', '<textarea disabled></textarea>', /composer_unavailable/],
      ['draft stays untouched', '<textarea>Visitor draft</textarea>', /manual_action_required/],
      ['search only', '<textarea role="searchbox"></textarea>', /composer_unavailable/],
    ] as const) {
      await test(name, setup(markup), async p => {
        const a = await makeRespokCrispAdapter(p, options);
        await assert.rejects(a.prepare(identity), expected);
        const history = await read(p);
        assert.deepEqual(history.posted, []);
        if (name !== 'unresolved contact form') assert.deepEqual(history.actions, ['chat:open']);
      });
    }
    await test('hidden widget is never forced open', setup(editor, 'window.hidden=true;mount()'), async p => {
      const a = await makeRespokCrispAdapter(p, options);
      await assert.rejects(a.prepare(identity), /widget_disabled/);
      assert.deepEqual((await read(p)).actions, []);
    });
    await test('cancel before identity', setup(editor), async p => {
      const a = await makeRespokCrispAdapter(p, { ...options, beforeAction: async () => { throw new Error('connection_stopped'); } });
      await assert.rejects(a.prepare(identity), /connection_stopped/);
      assert.deepEqual((await read(p)).actions, ['chat:open']);
    });
    await test('cancel before dispatch', setup(editor), async p => {
      const a = await makeRespokCrispAdapter(p, { ...options, beforeAction: async () => { throw new Error('connection_stopped'); } });
      await a.prepare(empty);
      await assert.rejects(a.send(body), /connection_stopped/);
      assert.deepEqual((await read(p)).posted, []);
    });
    await test('honour widget character limit', setup('<textarea maxlength="3"></textarea>'), async p => {
      const a = await makeRespokCrispAdapter(p, options);
      await a.prepare(empty);
      await assert.rejects(a.send(body), /message_too_long/);
      assert.deepEqual((await read(p)).posted, []);
    });
    for (const target of ['site', 'session', 'SDK', 'consent', 'draft']) {
      await test('refuse changed ' + target, setup(editor), async p => {
        const a = await makeRespokCrispAdapter(p, options);
        await a.prepare(empty);
        await p.evaluate(target => {
          const w = globalThis as Fixture;
          if (target === 'site') w.CRISP_WEBSITE_ID = 'site2';
          if (target === 'session') w.sid = 'session_next';
          if (target === 'SDK') w.mount();
          if (target === 'consent') w.document.querySelector('.crisp-client')!.insertAdjacentHTML('beforeend','<input type=checkbox>');
          if (target === 'draft') w.document.querySelector('.crisp-client textarea')!.insertAdjacentHTML('afterbegin','hello');
        }, target);
        await assert.rejects(a.send(body), /connection_stopped|manual_action_required/);
        assert.deepEqual((await read(p)).posted, []);
      });
    }
    await test('reply queue and durable acknowledgement', setup(editor), async p => {
      const a = await makeRespokCrispAdapter(p, options);
      await a.prepare(empty);
      await p.evaluate(() => {
        const callback = (globalThis as Fixture).callbacks['message:received'];
        callback({ content: 'user text', from: 'user', type: 'text', fingerprint: 1 });
        callback({ type: 'text', content: 'operator reply', from: 'operator', fingerprint: 2 });
      });
      const expected = [{ key: 'crisp:2', body: 'operator reply' }];
      assert.deepEqual(await a.receive(), expected);
      assert.deepEqual(await a.receive(), expected);
      a.acknowledge!(1);
      assert.deepEqual(await a.receive(), []);
    });

    const sent = 'message:send';
    const delivered = 'message:acknowledge:delivered';
    interface Sample { name: string; event: string; data: object; ok?: boolean; socket?: string; wire?: boolean; early?: boolean }
    const cases: Sample[] = [
      { name: 'matching echo', event: sent, data: echo, ok: true },
      { name: 'delivered receipt', event: delivered, data: ack, ok: true },
      { name: 'wire fingerprint with silent SDK', event: delivered, data: ack, wire: true, ok: true },
      { name: 'local callback only', event: 'noop', data: echo },
      { name: 'wrong host', socket: origin.replace('.chat/', '.chat.example.invalid/'), event: sent, data: echo },
      { name: 'wrong text', event: sent, data: { ...echo, content: 'other' } },
      { name: 'other sender', event: sent, data: { ...echo, from: 'operator' } },
      { name: 'different session', event: delivered, data: { ...ack, session_id: 'other' } },
      { name: 'different website', event: sent, data: { ...echo, website_id: 'site2' } },
      { name: 'different fingerprint', event: delivered, data: { ...ack, fingerprints: [200] } },
      { name: 'replayed receipt', event: sent, data: echo, early: true },
    ];
    for (const sample of cases) {
      await test(sample.name, setup(editor, sample.wire ? 'window.quiet=true;mount()' : 'mount()'), async p => {
        const socket = Object.assign(new EventEmitter(), { url: () => sample.socket ?? origin });
        (p as unknown as EventEmitter).emit('websocket', socket);
        const a = await makeRespokCrispAdapter(p, options);
        await a.prepare(empty);
        const deliver = () => socket.emit('framereceived', { payload: '42' + JSON.stringify([sample.event, sample.data]) });
        if (sample.early) deliver();
        const result = a.send(body);
        await p.waitForFunction(() => (globalThis as Fixture).historyLog.posted.length === 1, undefined, { timeout: 2000 });
        if (sample.wire) socket.emit('framesent', { payload: '42' + JSON.stringify([sent, echo]) });
        if (!sample.early) deliver();
        assert.equal(await result, !!sample.ok, sample.name);
        await assert.rejects(a.send(body), /connection_stopped/);
        assert.deepEqual((await read(p)).posted, [body]);
      });
    }
    console.log(JSON.stringify({ passed, chromium: browser.version(), externalRequests: errors.length }));
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
