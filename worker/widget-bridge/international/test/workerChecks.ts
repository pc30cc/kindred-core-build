import { makeAdapter } from '../../adapters.js';
// Run with node --import tsx worker/widget-bridge/international/test/workerChecks.ts.
// No network: own local origin and mocks, simulated provider frames and transport.
import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { chromium, type Page } from '@playwright/test';
import { detectInternationalProviders, makeInternationalAdapter } from '../workerAdapter.js';
import { watchTidioLoader } from '../tidio.js';
import { watchWidgetSockets } from '../../sendReceipt.js';

const brands = ['tidio', 'livechat', 'jivochat'] as const;
type Brand = typeof brands[number];
const text = 'Widget check <test> 👋\nتست محلی';
const identity = { name: 'Example', email: 'test@example.invalid', phone: '' };
const testOrigin = 'https://local.example.test/';
const opts = {respok: true, timeoutMs: 580};
const mockOrigin = 'https://secure.livechatinc.com';
const field = '<textarea id="message-input" placeholder="Message"></textarea>';
const cta = '<button type="submit">Start chat</button>';
const brandsJs = {
  tidio: `window.tidioChatApi={getStatus:()=>mode,open:()=>opened++,on(k,cb){if(k==='messageFromVisitor')this.listener=cb},
     messageFromVisitor(body){post(body);this.listener({type:'text',message:body,fromBot:false})}}`,
  jivochat: `window.jivo_api={chatMode:()=>mode,open(){opened++;return {result:'ok'}}}`,
  livechat: `window.LiveChatWidget={on(){},get:()=>({availability:mode}),call(k){if(k==='maximize')opened++}}`,
};
const wrap = (p:Brand, markup:string) => p === 'jivochat'
  ? '<jdiv style="display:block"><jdiv class="chat_wrap"><jdiv class="inputField_test">' + markup + '</jdiv></jdiv></jdiv>'
  : '<div id="' + (p === 'livechat' ? 'chat-widget-container' : 'tidio-chat') + '"><iframe id="' +
    (p === 'livechat' ? 'chat-widget' : 'tidio-chat-iframe') + '" srcdoc="' +
    markup.replace(/"/g,'&quot;') + '"></iframe></div>';

/** One message on each widget's own socket, as its public client file has it. */
const event = {type:'message',text};
const wires: Record<Brand, Record<'sent'|'taken'|'refused'|'typing', unknown>> = {
  tidio: {
    sent:'427' + JSON.stringify(['visitorNewMessage',{message:text,messageId:'m1'}]),
    taken:'437[true,{}]', refused:'437[false,{}]',
    typing:'42' + JSON.stringify(['visitorIsTyping',{message:text}]),
  },
  livechat: {
    sent:{action:'send_event',request_id:'r1',payload:{chat_id:'c1',event}},
    taken:{type:'response',action:'send_event',request_id:'r1',success:true,payload:{event_id:'e1'}},
    refused:{type:'response',action:'send_event',request_id:'r1',success:false,payload:{error:{type:'validation'}}},
    typing:{action:'send_sneak_peek',request_id:'r0',payload:{chat_id:'c1',sneak_peek_text:text}},
  },
  jivochat: {
    sent:{name:'client_message',message:text,private_id:'p1'},
    taken:{name:'message_state',private_id:'p1',status:'sent'}, refused:{name:'client_message_error',error:'spam'},
    typing:{name:'client_typing',message:text},
  },
};
function transaction(s: EventEmitter, p: Brand, variant: string) {
  const emit = (direction: string, value: unknown) => s.emit(direction, {payload:typeof value === 'string' ? value : JSON.stringify(value)});
  if (variant === 'silent') return;
  if (variant === 'typing') { emit('framesent',wires[p].typing); return; }
  emit('framesent',variant === 'start'
    ? {action:'start_chat',request_id:'r1',payload:{chat:{thread:{events:[event]}}}} : wires[p].sent);
  if (variant === 'closed') s.emit('close');
  if (variant === 'refused') emit('framereceived',wires[p].refused);
  if (variant === 'taken' || variant === 'start') emit('framereceived',wires[p].taken);
}

async function fixture(page: Page, p:Brand, variant: string) {
  const target = variant === 'wrong' ? (p === 'tidio' ? 'livechat' : 'tidio') : p;
  const inner = variant === 'form' ? '<form><input name="name">' + cta + '</form>' + field
    : variant === 'verify' ? '<input type="password">' + field
    : variant === 'search' ? '<textarea aria-label="Search"></textarea>' : variant === 'two' ? field + field : field;
  const markup = variant === 'nativeClass'
    ? '<jdiv style="display:block;width:0;height:0"><textarea style="position:fixed;right:5px;bottom:5px" class="inputField__randomSuffix"></textarea></jdiv>' : wrap(target, inner);
  await page.goto(testOrigin);
  await page.setContent('<!doctype html><style>jdiv{display:block}</style><form><input name="name"><textarea></textarea>' +
    cta + '</form><iframe id="unrelated" srcdoc="<textarea></textarea>"></iframe>' +
    (variant === 'preview' ? markup.replace('id="chat-widget"', 'id="chat-widget-minimized"') : markup));
  await page.addScriptTag({content:`
    window.mode='${variant === 'offline' ? 'offline' : 'online'}';
    window.opened=0; window.sent=[];
    document.addEventListener('submit',e=>{ e.preventDefault();throw Error('host form submitted'); });
    const root=document.querySelector('jdiv') || document.querySelector('div iframe').contentDocument.body;
    const editor=root.querySelector('textarea');
    window.post=body=>{
      sent.push(body);
      const bubble=document.createElement('div');
      bubble.textContent=body;root.appendChild(bubble);
      onPost();
    };
    editor.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();post(editor.value);editor.value=''}});
    ${brandsJs[target]};
  `});
}

async function run(){
  const browser = await chromium.launch({headless:true,executablePath: process.env.BRIDGE_TEST_CHROMIUM || undefined});
  const context = await browser.newContext({offline:true,serviceWorkers:'block'});
  const unexpected:string[]=[];
  await context.route('**/*', route => {
    if (route.request().url() === testOrigin && route.request().isNavigationRequest()) return route.fulfill({contentType:'text/html',body:'<body></body>'});
    // Chromium is offline. These synthetic URLs exercise actual cross-origin frame checks.
    const u = new URL(route.request().url());
    if (u.origin === mockOrigin && u.pathname.startsWith('/test/') && route.request().isNavigationRequest()) {
      const v = u.pathname.slice(6);
      const extra = v === 'consent' ? '<input type="checkbox">' : v === 'custom' ? '<input type="text" id="department">' :
        v === 'otp' ? '<input autocomplete="one-time-code">' : '';
      return route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><meta charset="utf-8"><form>
        <input id="name" type="text" required><input id="email" type="email" required>${extra}
        <button type="submit">${v==='action'?'Submit':'Bắt đầu chat'}</button></form>
        <script>
          window.edits=0;window.posts=0;
          document.addEventListener('input',()=>{edits++;if('${v}'==='changed'&&edits===1)
            document.querySelector('form').insertAdjacentHTML('beforeend','<input type="checkbox">')});
          document.addEventListener('submit',e=>{e.preventDefault();posts++;
            if('${v}'==='ok'){document.querySelector('form').hidden=true;document.body.insertAdjacentHTML('beforeend','${field}')}
          });
        </script>`});
    }
    if (u.href === testOrigin + 'native-jivo' && route.request().isNavigationRequest()) {
      return route.fulfill({contentType:'text/html',body:'<jdiv class="inputField_check"><textarea></textarea></jdiv>'});
    }
    unexpected.push(route.request().url()); return route.abort();
  });
  let passed = 0;
  try {
    // All loader responses are synthetic. Exercise the same page events as
    // production, including Chromium's requestfailed after a script HTTP error.
    const loader = 'https://code.tidio.co/' + 'a'.repeat(32) + '.js';
    const probeOpts = {respok:true, timeoutMs:200};
    for (const [status, message] of [
      [404,'tidio_script_missing'], [410,'tidio_script_missing'],
      [503,'tidio_script_failed'], ['abort','tidio_script_failed'], [200,'tidio_no_panel'],
    ] as const) {
      const page = await context.newPage();
      try {
        watchTidioLoader(page);
        await page.route(loader, route => status === 'abort' ? route.abort() : route.fulfill({
          status, contentType:'application/javascript',
          body:status !== 200 ? '' : `
            document.body.insertAdjacentHTML('beforeend','<iframe id="tidio-chat-code" style="width:0;height:0;border:0"></iframe>');
            window.mode=null;window.opened=0;window.sent=[];window.post=body=>sent.push(body);
            ${brandsJs.tidio};`,
        }));
        await page.goto(testOrigin);
        await page.setContent('<body><script src="'+loader+'"></script></body>');
        for (const key of ['tidio','auto'] as const) {
          await assert.rejects(makeAdapter(page,key,{},['tidio'],probeOpts),{message});
          passed++;
        }
        if (status === 404) {
          // A new document without an embed must not inherit the loader error.
          await page.goto(testOrigin);
          for (const key of ['tidio','auto'] as const) {
            await assert.rejects(makeAdapter(page,key,{},['tidio'],probeOpts),{message:'widget_not_found'});
            passed++;
          }
        }
        if (status === 200) {
          assert.deepEqual(await page.evaluate('[opened,sent]'),[0,[]]);
          // A mounted UI with a slow SDK is a distinct state. Neither that
          // nor a throwing status method authorizes an open or a submission.
          await page.evaluate('document.body.insertAdjacentHTML("beforeend",\'<div id="tidio-chat"></div>\')');
          await assert.rejects(makeAdapter(page,'tidio',{},['tidio'],probeOpts),{message:'tidio_not_ready'});
          passed++;
          await page.evaluate('document.querySelector("#tidio-chat").remove();window.previousStatus=tidioChatApi.getStatus;tidioChatApi.getStatus=()=>{throw Error()}');
          await assert.rejects(makeAdapter(page,'tidio',{},['tidio'],probeOpts),{message:'tidio_not_ready'});
          passed++;
          await page.evaluate('tidioChatApi.getStatus=previousStatus');
          await page.evaluate('mode="online"');
          for (const key of ['tidio','auto'] as const) {
            await assert.rejects(makeAdapter(page,key,{},['crisp'],probeOpts),{message:'provider_not_allowed'});
            passed++;
          }
          assert.equal((await makeAdapter(page,'tidio',{},['tidio'],opts)).provider,'tidio');
          assert.deepEqual(await page.evaluate('[opened,sent]'),[0,[]]);
          passed++;
        }
        assert.deepEqual(unexpected,[]);
      } catch (e) {console.error('FAILED Tidio loader',status);throw e} finally {await page.close()}
    }
    for(const v of ['ok','consent','custom','otp','action','blank','cancel','changed','no_editor','jivo']) {
      const page = await context.newPage();
      page.on('pageerror',e=>unexpected.push(e.message));
      try {
        const jivo = v === 'jivo';
        await page.goto(testOrigin);
        const url = jivo ? testOrigin+'native-jivo' : mockOrigin+'/test/'+v;
        await page.setContent('<iframe id="'+(jivo?'jivo_container':'chat-widget')+'" src="'+url+'"></iframe>');
        await page.addScriptTag({content:'window.mode="online";window.opened=0;'+(jivo?brandsJs.jivochat:brandsJs.livechat)});
        let guard = 0;
        const adapter = await makeInternationalAdapter(page,jivo?'jivochat':'livechat',{...opts,timeoutMs:1200,
          beforeAction:async()=>{guard++;if(v==='cancel')throw Error('connection_stopped')}});
        const prepare = ()=>adapter.prepare(v==='blank'?{name:'',email:'',phone:''}:identity);
        if (v==='ok' || jivo) await prepare();
        else {
          const fail:Record<string,string>={otp:'verification_required',blank:'identity_required',cancel:'connection_stopped',no_editor:'prechat_incomplete'};
          await assert.rejects(prepare,{message:fail[v] || 'manual_action_required'});
        }
        if (!jivo) {
          const frame = page.frames().find(f=>f.url()===url)!;
          const valid = v==='ok' || v==='no_editor';
          assert.equal(await frame.evaluate('posts'),valid?1:0);
          assert.equal(await frame.evaluate('edits'),valid?2:v==='changed'?1:0);
          if(valid) {
            assert.equal(guard,3);
            assert.equal(await frame.locator('#name').inputValue(),identity.name);
            assert.equal(await frame.locator('#email').inputValue(),identity.email);
          }
        }
        assert.deepEqual(unexpected,[]);
        passed++;
      } catch (e) {console.error('FAILED profile',v);throw e} finally {await page.close()}
    }
    for (const p of brands) {
      const page = await context.newPage();
      try {
        await fixture(page,p,'ok');
        const options = {respok:true,timeoutMs:1600};
        await assert.rejects(makeAdapter(page, p, {}, [p], {respok:false}), /provider_not_allowed/);
        await assert.rejects(makeAdapter(page, p, {}, ['crisp'], options), /provider_not_allowed/);
        const auto = await makeAdapter(page, 'auto', {}, [p,'crisp'], options);
        assert.equal(auto.provider,p);
        const explicit = await makeAdapter(page,p,{},[p],options);
        await explicit.prepare(identity);
        assert.deepEqual(await page.evaluate('sent'),[]);
        assert.equal(explicit.provider,p);
        passed++;
      } finally {await page.close()}
    }
    for(const p of brands) {
      const variants = ['taken','left','refused','closed','typing','silent','wrong','verify','offline','form','search','two','cancel','navigated'];
      if(p === 'livechat') variants.push('preview','start');
      if(p === 'jivochat') variants.push('nativeClass');
      for (const v of variants) {
        const page = await context.newPage();
        page.on('pageerror',e=>unexpected.push(e.message));
        try {
          watchWidgetSockets(page);
          const wire = new EventEmitter();
          (page as unknown as EventEmitter).emit('websocket',wire);
          await page.exposeFunction('onPost',()=>transaction(wire,p,v));
          await fixture(page,p,v);
          assert.equal((await page.evaluate(detectInternationalProviders)).includes(p),v!=='wrong');
          const setup = () => makeInternationalAdapter(page,p,{...opts,beforeAction: async()=>{if(v==='cancel')throw Error('connection_stopped')}});
          if(v==='wrong' || v==='offline') {
            await assert.rejects(setup,{message:v==='wrong'?'widget_provider_mismatch':'widget_offline'});
          } else {
            const adapter = await setup();
            assert.equal(adapter.provider,p);
            const failure: Record<string,string>={form:'manual_action_required',verify:'verification_required',search:'composer_unavailable',
              two:'ambiguous_widget',preview:'composer_unavailable'};
            if (v in failure) await assert.rejects(()=>adapter.prepare(identity),{message:failure[v]});
            else {
              await adapter.prepare(identity); await adapter.prepare(identity);
              assert.equal(await page.evaluate('opened'),1);
              assert.deepEqual(await page.evaluate('sent'),[]);
              if(v==='navigated') await page.evaluate("history.pushState({},'', '/different')");
              if(v==='cancel' || v==='navigated') await assert.rejects(()=>adapter.send(text),{message:'connection_stopped'});
              else {
                assert.equal(await adapter.send(text),['taken','left','start','nativeClass'].includes(v));
                await assert.rejects(()=>adapter.send(text),{message:'connection_stopped'});
                assert.deepEqual(await page.evaluate('sent'),[text]);
              }
            }
          }
          if (['wrong','form','search','two','preview','verify','offline','cancel','navigated'].includes(v)) {
            assert.deepEqual(await page.evaluate('sent'),[]);
          }
          assert.equal(await page.locator('form').first().locator('textarea').inputValue(),'');
          assert.equal(await page.frameLocator('#unrelated').locator('textarea').inputValue(),'');
          assert.deepEqual(unexpected,[]);
          passed++;
        } catch (e) {console.error('FAILED',p,v);throw e} finally {await page.close()}
      }
    }
    console.log(JSON.stringify({passed,chromium:browser.version(),externalRequests:unexpected.length}));
  } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
