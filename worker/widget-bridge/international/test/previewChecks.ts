// No real sites. The network is disabled, including when exercising remote frames.
import { strict as assert } from 'node:assert';
import { chromium } from '@playwright/test';
import { preparePreview } from '../../previewAdapter.js';
import { watchTidioLoader } from '../tidio.js';

const origin = 'https://preview.example.test/';
const embed = 'https://chat.example.test/widget?website_token=fixture';
const loader = 'https://code.tidio.co/'+'a'.repeat(32)+'.js';
const box = '<textarea placeholder="Message"></textarea>';
const form = '<form><input required type="email"><button type="submit">Start chat</button></form>';
const frame = (attrs:string, html:string) => '<iframe '+attrs+' srcdoc="'+html.replace(/"/g,'&quot;')+'"></iframe>';
const tidioBox = '<textarea id="new-message-textarea" data-testid="newMessageTextarea"></textarea>';
const brands = {
  tidio: 'window.tidioChatApi={open:show,getStatus:()=>mode,messageFromVisitor:write}',
  livechat: 'window.LiveChatWidget={get:()=>({availability:mode}),on(){},call:v=>v==="maximize"?show():write()}',
  jivochat: 'window.jivo_api={chatMode:()=>mode,open:show,sendOfflineMessage:write}',
  crisp: `window.CRISP_WEBSITE_ID="local";
    window.$crisp={get(){},is:key=>key==="chat:hidden"?mode==="disabled":opened>0,
      push:args=>args.length===2&&args.join()==="do,chat:open"?show():write()}`,
  'tawk-to': 'window.Tawk_API={maximize:show,getStatus:()=>mode,setAttributes:write}',
  chatwoot: 'window.$chatwoot={toggle:v=>v==="open"?show():write(),setUser:write}',
  smartsupp: 'window.smartsupp=v=>v==="chat:open"?show():write()',
};
const manual = 'manual_action_required';
const unavailable = 'composer_unavailable';
const offline = 'widget_offline';
const verify = 'verification_required';
const cases: [keyof typeof brands,string,string?][] = [
  ['tidio','home'],['tidio','old'],['tidio','form',manual],['tidio','draft',manual],
  ['tidio','captcha',verify],['tidio','late'],['tidio','pending','tidio_no_panel'],['tidio','offline',offline],
  ['tidio','cancel','connection_stopped'],['tidio','missing','widget_not_found'],
  ['livechat','direct'],['livechat','form',manual],['livechat','offline',offline],
  ['jivochat','direct'],['jivochat','offline',offline],
  ['crisp','direct'],['crisp','disabled','widget_disabled'],['crisp','form',manual],
  ['crisp','captcha',verify],['crisp','covered',unavailable],['crisp','two','ambiguous_widget'],
  ['chatwoot','direct'],['chatwoot','unrelated',unavailable],
  ['tawk-to','direct'],['tawk-to','form',manual],['tawk-to','offline','tawk_offline'],
  ['smartsupp','direct'],['smartsupp','unrelated',unavailable],['smartsupp','draft',manual],
];
async function run() {
  const browser = await chromium.launch({headless:true,executablePath:process.env.BRIDGE_TEST_CHROMIUM||undefined});
  const context = await browser.newContext({offline:true,serviceWorkers:'block'});
  const unexpected:string[] = [];
  await context.route('**/*', route=>{
    const url=route.request().url();
    if (url===origin) return route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><body><textarea>host draft</textarea></body>'});
    if (url===embed) return route.fulfill({contentType:'text/html',body:'<textarea class="user-message-input"></textarea>'});
    if (url===loader) return route.fulfill({contentType:'application/javascript',body:brands.tidio});
    unexpected.push('network');return route.abort();
  });
  let passed=0;
  try {
    for (const [brand,variant,error] of cases) {
      const page=await context.newPage();
      page.on('pageerror',e=>unexpected.push(e.message));
      try {
        watchTidioLoader(page);
        await page.goto(origin);
        const extra=variant==='form'?form:variant==='captcha'?'<input type="password">':'';
        const content=extra+(variant==='draft'?box.replace('</textarea>','draft</textarea>'):variant==='two'?box+box:box);
        const panels={
          tidio:variant==='missing'?'':variant==='old'?frame('id="tidio-chat-iframe"',box):
            variant==='pending'?'<iframe hidden id="tidio-chat-code"></iframe>':'<div id="tidio-chat"></div>',
          crisp:'<div class="crisp-client">'+content+'</div>',
          jivochat:'<jdiv style="display:block">'+content+'</jdiv>',
          livechat:frame('id="chat-widget"',content),
          smartsupp:frame(variant==='unrelated'?'':'id="smartsupp-widget"',content),
          chatwoot:'<iframe '+(variant==='unrelated'?'':'id="chatwoot_live_chat_widget"')+' src="'+embed+'"></iframe>',
          'tawk-to':frame('','<div class="tawk-chat-panel">'+extra+'<textarea class="tawk-chatinput-editor"></textarea></div>'),
        };
        const overlay=variant==='covered'?'<div style="position:fixed;inset:0;z-index:10"></div>':'';
        await page.setContent('<!DOCTYPE html><body><textarea>host draft</textarea>'+panels[brand]+overlay+'</body>');
        await page.addScriptTag({content:`
          let mode=${JSON.stringify(variant==='offline'||variant==='disabled'?variant:variant==='pending'||variant==='late'?null:'online')};
          let opened=0,clicked=0,writes=0;
          window.show=()=>{opened++};
          window.write=()=>{writes++};
          if ('${variant}'==='late') setTimeout(()=>mode='online',100);
          if ('${brand}'==='tidio'&&document.getElementById('tidio-chat')){
            const tree=document.getElementById('tidio-chat').attachShadow({mode:'open'});
            tree.innerHTML='<div id="tidio-chat-root" role="region"></div>';
            const panel=tree.firstElementChild;
            const editor=${JSON.stringify(extra+tidioBox)};
            panel.innerHTML=editor;
            if ('${variant}'==='draft')panel.querySelector('textarea').value='existing draft';
            if ('${variant}'==='home'){
              panel.innerHTML='<div data-testid="home"><button type="button">Home</button><button type="button">Chat</button></div>';
              panel.querySelector('button:last-child').onclick=()=>{clicked++;panel.innerHTML=editor};
            }
          }
          ${['missing','pending'].includes(variant)?'':brands[brand]}
        `});
        if (variant==='pending') await page.addScriptTag({url:loader});
        for (const frame of page.frames()) await frame.evaluate(()=>{
          const w=globalThis as unknown as {addEventListener(event:string,cb:()=>void,capture:boolean):void; touches:number};
          w.touches=0;
          for (const event of ['submit','keydown','input','change','click']) w.addEventListener(event,()=>{w.touches++},true);
        });
        let checks=0;
        const guard=()=>{checks++;if (variant==='cancel'&&checks===2) throw Error('connection_stopped')};
        const visit=()=>preparePreview(page,brand,guard,['unrelated','pending','missing','covered'].includes(variant)?400:2000);
        if (error) await assert.rejects(visit,{message:error});
        else await visit();
        assert.ok(checks>=2);
        assert.deepEqual(await page.evaluate('[writes,opened,clicked]'),[
          0,['pending','missing','cancel','disabled','offline'].includes(variant)?0:1,variant==='home'?1:0,
        ]);
        for (const f of page.frames()) assert.equal(await f.evaluate('window.touches || 0'),
          variant==='home'&&f===page.mainFrame()?1:0);
        assert.equal(await page.locator('body > textarea').inputValue(),'host draft');
        assert.deepEqual(unexpected,[]);
        passed++;
      } catch(e) { console.error(brand,variant);throw e; }
      finally { await page.close(); }
    }
    const page=await context.newPage();
    await page.goto(origin);
    await assert.rejects(preparePreview(page,'auto',()=>{}),/provider_not_allowed/);
    await assert.rejects(preparePreview(page,'goftino',()=>{}),/provider_not_allowed/);
    console.log(JSON.stringify({passed:passed+2,externalRequests:unexpected.length,chromium:browser.version()}));
  } finally {await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1});
