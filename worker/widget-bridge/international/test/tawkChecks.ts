// Offline browser checks for Respok. Run with node --import tsx international/test/tawkChecks.ts.
// The only dispatch is into the local mock editor with an in-memory socket.
import { EventEmitter } from 'node:events';
import { watchPageSockets } from '../../frameWidgets.js';
import { watchWidgetSockets } from '../../sendReceipt.js';
import { strict as assert } from 'node:assert';
import { chromium } from '@playwright/test';
import { makeAdapter } from '../../adapters.js';

const identity = { name: 'Tester', email: 'test@example.com', phone: '' };
const composer = '<textarea class="tawk-chatinput-editor"></textarea>';
const login = '<form><input name="username"><input type="password"><button>Sign in</button></form>';
const contactFields = '<input name="name" required><input type="email" required>';
const prechat = (inputs: string) => `<form class="tawk-form" onsubmit="this.hidden=true">${inputs}<button type="submit">Start chat</button></form>`;
const panel = (body: string) => `<section class="tawk-chat-panel">${body}</section>`;
const sdk = (status = 'online') => `window.Tawk_API={maximize(){},getStatus(){return '${status}'}};`;

// Preserve evidence of transient interactions even if a form hides or clears its inputs.
const interactions = `<script>
  for (const type of ['input','click','submit']) {
    document.addEventListener(type, event => {
      if (type === 'submit') event.preventDefault();
      const log = document.documentElement.dataset;
      log[type] = String(Number(log[type] || 0) + 1);
    }, true);
  }
</script>`;
function frame(id: string, body: string) {
  const html = (interactions + body).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<iframe id="${id}" width="390" height="300" srcdoc="${html}"></iframe>`;
}

interface Sample {
  name: string;
  widget?: string;
  scripts?: string;
  other?: string;
  error?: RegExp;
  started?: boolean;
  submitted?: boolean;
  cancelled?: boolean;
  changes?: boolean;
}

const minimizedLiveChat = '<div id="chat-widget-container"><div hidden>' + frame('chat-widget', '') +
  '</div>' + frame('chat-widget-minimized', '<form><input name="name"><button>Chat now</button></form>') + '</div>';
const dualSdk = sdk() + 'window.LiveChatWidget={};';

const samples: Sample[] = [
  { name: 'ready even with unrelated forms', widget: composer },
  { name: 'late initialization', scripts: `setTimeout(()=>{${sdk()}},125)`, widget: composer },
  { name: 'two visible Tawk editors', widget: composer, other: frame('duplicate', panel(composer)), error: /^ambiguous_widget$/ },
  { name: 'hidden stale Tawk editor', widget: composer, other: `<div hidden>${frame('retired', panel(composer))}</div>` },
  { name: 'no SDK and no widget trace', scripts: '', error: /^widget_not_found$/ },
  { name: 'inert embed with no SDK', scripts: '', error: /^widget_load_timeout$/,
    other: '<script type="application/json" src="https://embed.tawk.to/fixture/default"></script>' },
  { name: 'unrelated local frames are not pre-chat forms', error: /^composer_unavailable$/ },
  { name: 'Text is not Tawk even with a Tawk SDK', scripts: sdk() + 'window.LiveChatWidget={};',
    other: frame('chat-widget', '<button>Chat ngay bây giờ</button><p>Powered by Text</p>'),
    error: /^widget_provider_mismatch$/ },
  { name: 'LiveChat preview when its full panel is hidden', scripts: dualSdk,
    other: minimizedLiveChat, error: /^widget_provider_mismatch$/ },
  { name: 'preview ID without LiveChat SDK is inconclusive', other: minimizedLiveChat, error: /^composer_unavailable$/ },
  { name: 'hidden LiveChat preview is inconclusive', scripts: dualSdk,
    other: '<div hidden>' + minimizedLiveChat + '</div>', error: /^composer_unavailable$/ },
  { name: 'usable Tawk editor alongside LiveChat preview', scripts: dualSdk, other: minimizedLiveChat, widget: composer },
  { name: 'offline status', scripts: sdk('offline'), widget: prechat(contactFields), error: /^tawk_offline$/ },
  { name: 'other provider even without SDK', scripts: '', other: frame('chat-widget','Powered by Text'), error: /^widget_provider_mismatch$/ },
  { name: 'offline hint with Text frame', scripts: sdk('offline'), other: frame('chat-widget','Powered by Text'), error: /^widget_provider_mismatch$/ },
  { name: 'unrelated call to action', widget: prechat(contactFields).replace('Start chat', 'Subscribe'), error: /^manual_action_required$/ },
  { name: 'newsletter action with misleading value', widget: prechat(contactFields).replace('type="submit">Start chat','type="submit" value="submit">Subscribe'), error: /^manual_action_required$/ },
  { name: 'cancelled while preparing', widget: prechat(contactFields), cancelled: true, error: /^connection_stopped$/ },
  { name: 'form changes after first field', changes: true, error: /^manual_action_required$/,
    widget: prechat(contactFields.replace('name="name"', `name="name" oninput="this.nextElementSibling.type='password'"`)) },
  { name: 'unknown required field', widget: prechat(contactFields + '<input name="order_id" required>'),
    error: /^manual_action_required$/ },
  { name: 'missing phone number', widget: prechat(contactFields + '<input type="tel" required>'),
    error: /^identity_required$/ },
  { name: 'password', widget: login, error: /^verification_required$/ },
  { name: 'consent', widget: prechat(contactFields + '<label><input type="checkbox" required>Accept terms</label>'),
    error: /^manual_action_required$/ },
  { name: 'one-time code', widget: prechat(contactFields + '<input autocomplete="one-time-code" name="otp" required>'),
    error: /^verification_required$/ },
  { name: 'valid form with no subsequent chat', widget: prechat(contactFields), submitted: true, error: /^prechat_incomplete$/ },
  { name: 'localized search and unrelated action', widget: '<form><input placeholder="Tìm kiếm"></form><button>Telegram trực tuyến</button>',
    error: /^composer_unavailable$/ },
  { name: 'localized chat action', widget: `<button onclick="this.nextElementSibling.hidden=false">Chat ngay bây giờ</button><div hidden>${composer}</div>`,
    started: true },
];

async function run() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BRIDGE_TEST_CHROMIUM || undefined });
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  const unexpected: string[] = [];
  await context.route('**/*', async route => { unexpected.push(route.request().url()); await route.abort(); });
  try {
    for (const sample of samples) {
      const page = await context.newPage();
      page.on('pageerror', err => unexpected.push(err.message));
      try {
        const unrelated = frame('login', login) + frame('notes', '<form><textarea></textarea><button>Send</button></form>');
        const widget = sample.widget ? frame('candidate', panel(sample.widget)) : '';
        await page.setContent(`<!doctype html><script>${sample.scripts ?? sdk()}</script>${unrelated}${sample.other ?? ''}${widget}`);
        const prepare = async () => {
          const adapter = await makeAdapter(page, 'tawk-to', {}, ['tawk-to'], {
            respok: true, timeoutMs: 1400,
            beforeAction: async () => { if (sample.cancelled) throw new Error('connection_stopped'); },
          });
          assert.equal(adapter.provider, 'tawk-to');
          await adapter.prepare(identity);
        };
        if (sample.error) await assert.rejects(prepare, { message: sample.error });
        else await prepare();
        for (const child of page.frames().filter(f => f !== page.mainFrame())) {
          assert.equal(child.url(), 'about:srcdoc');
          const host = await child.frameElement();
          const id = await host.getAttribute('id');
          await host.dispose();
          const root = child.locator('html');
          const count = async (type: string) => Number(await root.getAttribute('data-' + type));
          const submitted = id === 'candidate' && sample.submitted;
          const started = id === 'candidate' && sample.started;
          assert.equal(await count('click'), submitted || started ? 1 : 0, `unexpected clicks in ${id}`);
          assert.equal(await count('submit'), submitted ? 1 : 0, `unexpected submits in ${id}`);
          if (submitted) {
            assert.equal(await child.locator('input[name=name]').inputValue(), identity.name);
            assert.equal(await child.locator('input[type=email]').inputValue(), identity.email);
          } else if (sample.changes && id === 'candidate') {
            assert.equal(await child.locator('input[type=password]').inputValue(), '');
          } else {
            assert.equal(await count('input'), 0, `unexpected edits in ${id}`);
          }
        }
        if (!sample.error) assert.ok(await page.frameLocator('#candidate').locator('textarea.tawk-chatinput-editor').isVisible());
        assert.deepEqual(unexpected, []);
        console.log('PASS', sample.name);
      } catch (error) {
        console.error('FAIL', sample.name);
        throw error;
      } finally {
        await page.close();
      }
    }
    // Tawk.to's server answers the call that carried the message, then echoes it.
    for (const [receipt, sent] of [['echo', true], ['answer', true], ['refusal', false], ['nothing', false]] as const) {
      const local = await context.newPage();
      const socket = new EventEmitter();
      const submitted: string[] = [];
      watchPageSockets(local);
      watchWidgetSockets(local);
      // Simulate a Playwright socket solely in memory. Chromium stays offline.
      (local as unknown as EventEmitter).emit('websocket', socket);
      await local.exposeFunction('recordTestMessage', (message: string) => {
        submitted.push(message);
        if (receipt === 'echo') socket.emit('framereceived', { payload: JSON.stringify({ event: 'visitorMessage', ut: 'v', message }) });
        if (receipt !== 'answer' && receipt !== 'refusal') return;
        socket.emit('framesent', { payload: '4' + JSON.stringify({ c: 'service', cb: 7, p: ['visitor-chat', '/v1/message/visitor', { message }] }) });
        socket.emit('framereceived', { payload: '4' + JSON.stringify({ c: '__callback__', cb: 7, p: [receipt === 'refusal' ? { code: 400 } : null] }) });
      });
      const fakeEditor = composer.replace('<textarea ', `<textarea onkeydown="if(event.key==='Enter'){event.preventDefault();window.recordTestMessage(this.value)}" `);
      await local.setContent('<!doctype html><script>' + sdk() + '</script>' + frame('login', login) + frame('chat', panel(fakeEditor)));
      const adapter = await makeAdapter(local, 'tawk-to', {}, ['tawk-to'], { respok: true, timeoutMs: 1400 });
      await adapter.prepare(identity);
      const text = 'Offline test only — پیام آزمایشی';
      assert.equal(await adapter.send(text), sent);
      assert.deepEqual(submitted, [text]);
      assert.equal(await local.frameLocator('#login').locator('html').getAttribute('data-input'), null);
      assert.deepEqual(unexpected, []);
      await local.close();
      console.log('PASS local editor and simulated ' + receipt);
    }
    console.log(JSON.stringify({ passed: samples.length + 4, chromium: browser.version(), externalRequests: unexpected.length }));
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
