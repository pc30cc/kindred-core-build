// Offline v4 layouts observed in the public widget. All controls and events
// belong to this fixture. No project IDs, user data or provider code required.
import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { chromium } from '@playwright/test';
import { makeAdapter } from '../../adapters.js';
import { watchWidgetSockets } from '../../sendReceipt.js';

const origin = 'https://widget.example.test/';
const editor = '<div class="footer-input-wrapper"><textarea id="new-message-textarea" ' +
  'data-testid="newMessageTextarea" aria-label="New message"></textarea></div>';
const home = '<div data-testid="home"><button type="button">Chat with us</button>' +
  '<div><button type="button">Home</button><button type="button" id="chat-tab">Chat</button></div></div>';
const preview = '<button type="button" id="new-message-button-fly" data-testid="flyNewMessageButton">Enter your message...</button>';
const consent = '<input type="checkbox" required>';
const survey = '<section data-testid="preChatSurvey"><textarea></textarea></section>';
const manual = 'manual_action_required';
const refused = 'connection_stopped';
const unavailable = 'composer_unavailable';
const offline = 'widget_offline';
const ambiguous = 'ambiguous_widget';
const cases: [string, string, string?][] = [
  ['direct',editor], ['home',home], ['fly',preview], ['late',home], ['auto',home],
  ['draft',editor,manual], ['survey',survey+editor,manual], ['consent',home+consent,manual],
  ['login','<input type="password">'+editor,'verification_required'],
  ['captcha','<div data-testid="captcha">Verify</div>'+home,'verification_required'],
  ['prechat',home,manual], ['multiple',editor+editor,ambiguous], ['decoy','<textarea placeholder="Message"></textarea>',unavailable],
  ['light',editor,unavailable], ['hidden',editor,unavailable], ['fake-tab',home.replace('Home','Buy'),unavailable],
  ['cta-only','<button type="button">Chat with us</button>',unavailable],
  ['mistaken-submit',home.replace('type="button" id="chat-tab"','type="submit" id="chat-tab"'),manual],
  ['blocked-tab',home,refused], ['replace-tab',home,refused], ['went-offline',editor,offline],
  ['before-offline',editor,offline], ['before-verify',editor,'verification_required'], ['before-consent',editor,manual],
  ['before-draft',editor,manual], ['before-replace',editor,refused], ['before-limit',editor,'message_too_long'],
  ['pending',editor], ['receipt',editor],
];

async function run() {
  const browser = await chromium.launch({headless:true, executablePath:process.env.BRIDGE_TEST_CHROMIUM || undefined});
  const context = await browser.newContext({offline:true, serviceWorkers:'block'});
  const unexpected: string[] = [];
  await context.route('**/*', route => {
    if (route.request().url() === origin && route.request().isNavigationRequest()) {
      return route.fulfill({contentType:'text/html',body:'<!doctype html><textarea placeholder="Message"></textarea>' +
        '<iframe id="tidio-chat-code" hidden></iframe><div id="tidio-chat"></div>'});
    }
    unexpected.push('external request');
    return route.abort();
  });
  let passed = 0;
  try {
    for (const [kind, markup, expected] of cases) {
      const page = await context.newPage();
      page.on('pageerror', err => unexpected.push(err.message));
      try {
        watchWidgetSockets(page);
        const socket = new EventEmitter();
        (page as unknown as EventEmitter).emit('websocket', socket);
        await page.exposeFunction('onSend', (message: string) => {
          if (kind !== 'receipt') return;
          socket.emit('framesent', {payload:'427' + JSON.stringify(['visitorNewMessage', {message, messageId:'m1'}])});
          socket.emit('framereceived', {payload:'437[true,{}]'});
        });
        await page.goto(origin);
        await page.addScriptTag({content:`
          const kind=${JSON.stringify(kind)}, UI=${JSON.stringify(markup)};
          const host=document.getElementById('tidio-chat');
          const tree=kind==='light'?host:host.attachShadow({mode:'open'});
          tree.innerHTML='<div id="body"><div id="tidio-chat-root" role="region" aria-label="Chat widget"></div></div>';
          const panel=tree.querySelector('#tidio-chat-root');
          const show=()=>{panel.innerHTML=UI};
          if(kind==='hidden')host.hidden=true;
          let status=kind==='late'?null:'online';
          if(kind==='late')setTimeout(()=>{status='online'},160);
          let opened=0, nav=0, wrong=0, sent=[];
          const field=()=>panel.querySelector('textarea');
          panel.addEventListener('click', e=>{
            if(!['chat-tab','new-message-button-fly'].includes(e.target.id)){wrong++;return}
            nav++;
            panel.innerHTML=kind==='prechat'?${JSON.stringify(survey)}:${JSON.stringify(editor)};
          });
          window.tidioChatApi={
            getStatus:()=>status,
            open(){opened++;if(kind==='late')setTimeout(show,90);else show();
              if(kind==='draft')field().value='existing';
            },
            on(name,f){if(name==='messageFromVisitor')this.callback=f},
            messageFromVisitor(message){
              sent.push(message);this.callback({type:'text',message});
              onSend(message);
            }
          };
        `});
        const beforeAction = async () => {
          if (kind==='blocked-tab') throw Error(refused);
          const mutations:Record<string,string> = {
            'replace-tab':'show()',
            'before-offline':'status="offline"',
            'before-draft':'field().value="visitor draft"',
            'before-replace':'field().replaceWith(field().cloneNode())',
            'before-limit':'field().maxLength=1',
            'before-verify':'panel.insertAdjacentHTML("afterbegin",\'<input autocomplete="one-time-code">\')',
            'before-consent':'panel.insertAdjacentHTML("afterbegin",\'<input type="checkbox">\')',
          };
          if (mutations[kind]) await page.evaluate(mutations[kind]);
        };
        const adapter = await makeAdapter(page,kind==='auto'?'auto':'tidio',{},['tidio'],{
          respok:true,timeoutMs:kind==='late'||kind==='auto'?1700:850,beforeAction,
        });
        if (kind==='went-offline') await page.evaluate('status="offline"');
        const exercise = async () => {
          await adapter.prepare({name:'', email:'', phone:''});
          await adapter.prepare({name:'', email:'', phone:''});
          if (kind.startsWith('before-') || kind==='receipt' || kind==='pending') {
            const result=await adapter.send('offline test');
            assert.equal(result,kind==='receipt');
            await assert.rejects(()=>adapter.send('offline test'),{message:refused});
          }
        };
        if (expected) await assert.rejects(exercise,{message:expected});
        else await exercise();
        assert.deepEqual(await page.evaluate('[opened,nav,wrong,sent]'),[
          kind==='went-offline'?0:1, ['home','auto','late','fly','prechat'].includes(kind)?1:0,0,
          kind==='pending'||kind==='receipt'?['offline test']:[],
        ]);
        assert.equal(await page.locator('body > textarea').inputValue(),'');
        if (kind==='before-draft') assert.equal(await page.evaluate('field().value'),'visitor draft');
        assert.deepEqual(unexpected,[]);
        passed++;
      } catch (e) { console.error('Tidio v4',kind); throw e; }
      finally { await page.close(); }
    }
    console.log(JSON.stringify({passed,chromium:browser.version(),externalRequests:unexpected.length}));
  } finally { await browser.close(); }
}
run().catch(e=>{ console.error(e);process.exitCode=1; });
