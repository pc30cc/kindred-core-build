import { chromium, type Page } from '@playwright/test';
import { strict as assert } from 'node:assert';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { connectWidget } from '../bridge.js';
import { providers, stageWidget, type Provider } from '../sdk.js';
import { VisitorSession, type VisitorSessionOptions } from '../session.js';

const origin = 'https://sandbox.example.test';
const body = 'نمونهٔ آزمایشی ۱۴۰۵ — İstanbul\nHello 👋 <b>plain text</b>';
const identity = {name:'Test visitor', email:'test@example.invalid', phone:'+12025550123'};
const receipt = {tidio:'submitted',jivochat:'validated',intercom:'conversation_created',zendesk:'conversation_created'};
const requested: Record<Provider,string> = {
  tidio:'open', livechat:'maximize', jivochat:'open', zendesk:'messenger',
  'zoho-salesiq':'floatwindow.visible', intercom:'show', liveagent:'onClick',
  drift:'api.openChat', freshchat:'open', olark:'api.box.expand',
};
type Host = typeof globalThis & {
  installFake:(name:string, variant:string)=>void;
  calls:{name:string; args:unknown[]}[];
};

async function run() {
  const executablePath = process.env.BRIDGE_TEST_CHROMIUM || undefined;
  const browser = await chromium.launch({ headless:true, executablePath });
  const results: {provider:Provider | 'session'; test:string}[] = [];
  const fixture = await readFile(fileURLToPath(new URL('./fixture.js',import.meta.url)), 'utf8');
  const context = await browser.newContext({serviceWorkers:'block'});
  const unexpected: string[] = [];
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', e=>errors.push(e.message));
  // All navigations are answered locally. Unexpected requests are blocked
  // and fail the run. No vendor scripts, accounts or customer URLs are used.
  await context.route('**/*', async route => {
    const req = route.request();
    if (req.isNavigationRequest() && [origin+'/',origin+'/moved'].includes(req.url())) {
      await route.fulfill({status:200, contentType:'text/html', body:'<!doctype html><title>isolated</title>'});
    } else {
      unexpected.push(req.url()); await route.abort();
    }
  });
  try {
    await page.goto(origin+'/');
    await page.addScriptTag({content:fixture});
    for (const provider of providers) {
      const start = results.length;
      const defaults: VisitorSessionOptions = {appId:'respok', origin, provider, timeoutMs:180,
        ...(provider==='zendesk' ? {zendesk:'messaging' as const} : {})};
      const calls = async () => page.evaluate(()=>(globalThis as Host).calls);
      const test = async (name:string, variant:string, check:(s:VisitorSession)=>Promise<void>, options:Partial<VisitorSessionOptions>={}) => {
        await page.evaluate(([p,v])=>(globalThis as Host).installFake(p,v), [provider,variant]);
        const s = new VisitorSession(page, {...defaults, ...options});
        try { await check(s); results.push({provider,test:name}); }
        catch (e) { console.error(provider, name); throw e; }
        finally { s.dispose(); }
      };
      const expectedProbe = provider==='jivochat'?'offline':provider==='liveagent'?'manual_required':'ready';
      await test('probe without mutation','ok',async s=>{
        assert.equal((await s.probe()).status,expectedProbe);
        assert.deepEqual(await calls(),[]);
      });
      await test('unready SDK','unready',async s=>{
        const result = await s.probe();
        assert.equal(result.status,'unavailable');
        if (provider==='tidio') assert.equal(result.reason,'sdk_not_ready');
        if (provider==='liveagent') assert.equal(result.reason,'button_missing');
        if (provider==='intercom'||provider==='drift'||provider==='olark') assert.equal(result.reason,'ready_timeout');
        assert.deepEqual(await calls(),[]);
      });
      await test('probe waits for a late SDK global','ok',async s=>{
        await page.evaluate(name=>{
          const host=globalThis as Host;
          // Remove the requested SDK and leave an unrelated widget on the page.
          host.installFake(name==='olark'?'tidio':'olark','unready');
          const before=host.calls;
          setTimeout(()=>{
            if (host.calls!==before) return;
            host.installFake(name,'ok');
            host.calls.unshift(...before);
          },50);
        },provider);
        assert.equal((await s.probe()).status,expectedProbe);
        assert.deepEqual(await calls(),[]);
      },{timeoutMs:600});
      if (provider==='tidio'||provider==='freshchat') {
        await test('absent embed is distinct from a pending SDK','ok',async s=>{
          await page.evaluate(()=>(globalThis as Host).installFake('olark','unready'));
          assert.deepEqual(await s.probe(),{status:'unavailable',reason:'sdk_missing'});
          assert.deepEqual(await calls(),[]);
        });
        await test('existing SDK becomes ready without a replayed event','unready',async s=>{
          await page.evaluate(name=>{
            if (name==='tidio') {
              const tidio=Reflect.get(globalThis,'tidioChatApi');
              setTimeout(()=>Object.assign(tidio,{getStatus(){return 'online';}}),50);
            } else {
              const fresh=Reflect.get(globalThis,'fcWidget');
              setTimeout(()=>Object.assign(fresh,{isLoaded(){return true;}}),50);
            }
          },provider);
          assert.equal((await s.probe()).status,'ready');
          assert.deepEqual(await calls(),[]);
        },{timeoutMs:600});
      }
      if (provider==='livechat') {
        await test('legacy button without the modern SDK','ok',async s=>{
          try {
            await page.evaluate(()=>{
              Reflect.deleteProperty(globalThis,'LiveChatWidget');
              let expanded=false;
              Object.assign(globalThis,{LC_API:{
                chat_window_maximized(){return expanded;},
                open_chat_window(...args:unknown[]){
                  expanded=true;
                  (globalThis as Host).calls.push({name:'open_chat_window',args});
                },
              }});
            });
            assert.equal((await s.probe()).status,'ready');
            assert.deepEqual(await calls(),[]);
            assert.equal((await s.open()).status,'open_requested');
            assert.equal((await s.draft(body)).status,'manual_required');
            assert.deepEqual(await calls(),[{name:'open_chat_window',args:[]}]);
          } finally {
            await page.evaluate(()=>Reflect.deleteProperty(globalThis,'LC_API'));
          }
        });
        await test('preloaded state without a ready event replay','ok',async s=>{
          await page.evaluate(()=>{
            Object.assign(Reflect.get(globalThis,'LiveChatWidget'),{on(){},once(){}});
          });
          assert.equal((await s.probe()).status,'ready');
          assert.deepEqual(await calls(),[]);
          assert.equal((await s.open()).status,'open_requested');
          assert.deepEqual(await calls(),[{name:'maximize',args:[]}]);
        });
      }
      if (provider==='zoho-salesiq') await test('chat window without visitor methods','ok',async s=>{
        await page.evaluate(()=>{
          Object.assign(globalThis,{$zoho:{salesiq:{chatwindow:{
            visible(...args:unknown[]){(globalThis as Host).calls.push({name:'chatwindow.visible',args});},
          }}}});
        });
        assert.equal((await s.probe()).status,'ready');
        assert.deepEqual(await calls(),[]);
        assert.equal((await s.open()).status,'open_requested');
        assert.equal((await s.draft(body)).status,'manual_required');
        assert.deepEqual(await calls(),[{name:'chatwindow.visible',args:['show']}]);
      });
      if (provider==='intercom') await test('ready callback after shutdown','ok',async s=>{
        await page.evaluate(()=>{
          Object.assign(globalThis,{Intercom(_command:string,ready:()=>void){
            Reflect.deleteProperty(globalThis,'Intercom');
            ready();
          }});
        });
        assert.equal((await s.probe()).status,'unavailable');
        assert.deepEqual(await calls(),[]);
      });
      if (provider==='olark') await test('a replaced SDK cannot inherit readiness','ok',async s=>{
        await page.evaluate(()=>{
          Object.assign(globalThis,{olark(_command:string,cb:()=>void){
            Object.assign(globalThis,{olark(command:string){
              if(command==='api.box.expand') (globalThis as Host).calls.push({name:command,args:[]});
            }});
            cb();
          }});
        });
        assert.equal((await s.probe()).status,'unavailable');
        assert.equal((await s.open()).status,'unavailable');
        assert.deepEqual(await calls(),[]);
      });
      if (provider==='intercom') await test('open uses the API installed in place of the boot queue','ok',async s=>{
        await page.evaluate(()=>{
          const loaded=Reflect.get(globalThis,'Intercom');
          Object.assign(globalThis,{Intercom(command:string,callback:()=>void){
            if (command!=='ready') {
              (globalThis as Host).calls.push({name:'stale queue',args:[command]});
              return;
            }
            setTimeout(()=>{
              Reflect.set(globalThis,'Intercom',loaded);
              callback();
            },0);
          }});
        });
        // Probing first would resolve the queue before the open call.
        assert.equal((await s.open()).status,'open_requested');
        assert.deepEqual(await calls(),[{name:'show',args:[]}]);
      });
      if (provider==='drift') {
        for (const mutation of ['wrapper','api','timeout']) await test('discard staged request on '+mutation,'ok',async ()=>{
          await page.evaluate(()=>Reflect.set(globalThis,'driftt',Reflect.get(globalThis,'drift')));
          const staged = await page.evaluateHandle(stageWidget,{provider,origin,action:'open',timeoutMs:mutation==='timeout'?30:1000} as const);
          try {
            if(mutation==='timeout') await new Promise(resolve=>setTimeout(resolve,70));
            const outcome = await staged.evaluate((run,change)=>{
              if (typeof run!=='function') throw new Error('expected deferred open');
              if (change==='wrapper') Reflect.set(globalThis,'drift',{});
              if (change==='api') Reflect.set(Reflect.get(globalThis,'drift'),'api',{});
              return run();
            },mutation);
            assert.equal(outcome.status,'unavailable');
            if(mutation==='timeout') assert.equal(outcome.reason,'ready_timeout');
            assert.deepEqual(await calls(),[]);
          } finally {
            await staged.dispose();
            await page.evaluate(()=>Reflect.deleteProperty(globalThis,'driftt'));
          }
        });
        await test('boot queue cannot hide the alternate loaded API','ok',async s=>{
          await page.evaluate(()=>{
            Object.assign(globalThis,{driftt:Reflect.get(globalThis,'drift'),drift:{on(){}}});
          });
          try {
            assert.equal((await s.probe()).status,'ready');
            assert.equal((await s.open()).status,'open_requested');
            assert.deepEqual(await calls(),[{name:'api.openChat',args:[]}]);
          } finally {await page.evaluate(()=>Reflect.deleteProperty(globalThis,'driftt'));}
        });
        for (const payloadOnly of [true,false]) await test(
          payloadOnly?'ready callback supplies the only API':'preloaded API without ready replay','ok',async s=>{
            await page.evaluate(onlyPayload=>{
              const sdk=Reflect.get(globalThis,'drift');
              if (onlyPayload) Reflect.deleteProperty(sdk,'api');
              else Object.assign(sdk,{on(){}});
            },payloadOnly);
            assert.equal((await s.probe()).status,'ready');
            assert.deepEqual(await calls(),[]);
            assert.equal((await s.open()).status,'open_requested');
            assert.deepEqual(await calls(),[{name:'api.openChat',args:[]}]);
          });
      }
      if (provider==='olark'||provider==='drift') await test('one-shot readiness is scoped to this session','ok',async s=>{
        await page.evaluate(name=>{
          if(name==='olark'){
            const original=Reflect.get(globalThis,'olark');
            let announced=false;
            Object.assign(globalThis,{olark(command:string,cb:()=>void){
              if(command==='api.chat.onReady'){
                if(!announced)cb();
                announced=true;
              } else original(command);
            }});
          }else{
            const sdk=Reflect.get(globalThis,'drift');
            const api=sdk.api;
            Reflect.deleteProperty(sdk,'api');
            let announced=false;
            sdk.on=function(event:string,cb:(payload:unknown)=>void){
              if(!announced&&event==='ready')cb(api);
              announced=true;
            };
          }
        },provider);
        assert.equal((await s.probe()).status,'ready');
        assert.equal((await s.open()).status,'open_requested');
        await page.evaluate(p=>(globalThis as Host).installFake(p,'unready'),provider);
        assert.equal((await s.open()).status,'unavailable');
        assert.deepEqual(await calls(),[]);
      });
      if(provider==='liveagent') await test('only the managed LiveAgent button can start a chat','ok',async s=>{
        assert.deepEqual(await s.probe(),{status:'manual_required',reason:'unbound_button'});
        assert.equal((await s.open()).status,'manual_required');
        const button = await page.evaluateHandle(()=>Reflect.get(globalThis,'chatButton'));
        const owned = new VisitorSession(page,{...defaults,liveAgentButton:button});
        try {
          assert.deepEqual(await calls(),[]);
          assert.equal((await owned.probe()).status,'ready');
          assert.equal((await owned.open()).status,'open_requested');
          assert.deepEqual(await calls(),[{name:'onClick',args:[]}]);
          await page.evaluate(()=>(globalThis as Host).installFake('liveagent','ok'));
          assert.equal((await owned.open()).status,'manual_required');
          assert.deepEqual(await calls(),[]);
        } finally { owned.dispose(); await button.dispose(); }
      });
      else await test('open does not send','ok',async s=>{
        assert.equal((await s.open()).status,'open_requested');
        const actions=await calls();
        assert.deepEqual(actions.map(c=>c.name),[requested[provider]]);
        if (provider==='zendesk') assert.deepEqual(actions[0].args,['open']);
      });
      await test('blank, oversized and NUL-containing messages','ok',async s=>{
        for (const invalid of ['  ', 'a'.repeat(2001), 'a\0b']) assert.equal((await s.submit(invalid)).status,'invalid');
        assert.deepEqual(await calls(),[]);
      });
      await test('wrong origin and brand','ok',async s=>{
        assert.throws(()=>new VisitorSession(page, {...defaults,origin:'https://example.test'}));
        assert.throws(()=>new VisitorSession(page, {...defaults,appId:'other'} as unknown as VisitorSessionOptions));
        s.dispose(); assert.equal((await s.open()).status,'wrong_origin');assert.deepEqual(await calls(),[]);
      });
      await test('foreign provider cannot receive the action','ok',async s=>{
        await page.evaluate(p=>(globalThis as Host).installFake(p,'ok'),provider==='olark'?'tidio':'olark');
        assert.equal((await s.open()).status,'unavailable');
        assert.deepEqual(await calls(),[]);
      });
      const draftCalls:Partial<Record<Provider,unknown>> = {
        livechat:[{name:'maximize',args:[{messageDraft:body}]}],
        'zoho-salesiq':[{name:'visitor.question',args:[body]},{name:'floatwindow.visible',args:['show']}],
        intercom:[{name:'showNewMessage',args:[body]}],
        freshchat:[{name:'open',args:[{replyText:body}]}],
      };
      await test('draft semantics and duplicate protection','ok',async s=>{
        const expected=draftCalls[provider];
        assert.equal((await s.draft(body)).status, expected ? 'draft_requested':'manual_required');
        assert.equal((await s.submit(body,identity)).status,'duplicate');
        assert.deepEqual(await calls(), expected ?? []);
      });
      if (['tidio','jivochat','zendesk','intercom'].includes(provider)) {
        await test('single explicit action and duplicate race','ok',async s=>{
          const [first,second]=await Promise.all([s.submit(body,identity),s.submit(body,identity)]);
          assert.equal(second.status,'duplicate');
          assert.equal(first.status,receipt[provider as keyof typeof receipt]);
          const log=await calls();
          assert.equal(log.length,1);
          const expectedCalls = {
            tidio: [{name:'messageFromVisitor',args:[body]}],
            jivochat: [{name:'sendOfflineMessage',args:[{...identity,description:'',message:body}]}],
            zendesk: [{name:'messenger',args:['newConversation',{message:{content:{type:'text',text:body}}}]}],
            intercom: [{name:'startConversation',args:[body]}],
          };
          assert.deepEqual(log,expectedCalls[provider as keyof typeof expectedCalls]);
          if (provider!=='jivochat') assert.ok(!JSON.stringify(log).includes(identity.email));
          assert.equal((await s.submit(body,identity)).status,'duplicate');
        });
        for (const v of ['silent','throw']) await test('uncertain '+v,v,async s=>{
          assert.equal((await s.submit(body,identity)).status,'uncertain');
          assert.equal((await s.submit(body,identity)).status,'duplicate');
          assert.equal((await calls()).length,1);
        });
      } else {
        await test('no undocumented submit','ok',async s=>{
          assert.equal((await s.submit(body,identity)).status,'manual_required');
          assert.deepEqual(await calls(),[]);
        });
      }
      if (provider==='tidio') {
        await test('mismatched acknowledgement','wrong',async s=>assert.equal((await s.submit(body)).status,'uncertain'));
        await test('offline','offline',async s=>{assert.equal((await s.submit(body)).status,'offline');assert.deepEqual(await calls(),[]);});
      }
      if (provider==='jivochat') {
        await test('online does not use offline form','online',async s=>{assert.equal((await s.submit(body,identity)).status,'manual_required');assert.deepEqual(await calls(),[]);});
        await test('identity required','ok',async s=>{assert.equal((await s.submit(body)).status,'invalid');assert.deepEqual(await calls(),[]);});
        await test('offline API rejected','reject',async s=>assert.equal((await s.submit(body,identity)).status,'rejected'));
        for (const field of ['phone','email']) await test('redact rejected '+field+' and never retry','ok',async s=>{
          await page.evaluate(key=>{
            const api=Reflect.get(globalThis,'jivo_api');
            api.sendOfflineMessage=(data: Record<string,string>)=>{
              (globalThis as Host).calls.push({name:'validation',args:[]});
              return {result:'fail',error:'Invalid '+key+' '+data[key]};
            };
          },field);
          assert.deepEqual(await s.submit(body,identity),{status:'rejected',reason:'check_'+field});
          assert.equal((await s.submit(body,identity)).status,'duplicate');
          assert.deepEqual(await calls(),[{name:'validation',args:[]}]);
        });
      }
      if (provider==='zendesk') {
        await test('existing conversation has message id','ok',async s=>{
          assert.deepEqual(await s.submit(body), {status:'accepted',reference:'test-message'});
          assert.deepEqual(await calls(),[{name:'messenger',args:['sendMessage',{content:{type:'text',text:body}},'known-id']}]);
        },{conversationId:'known-id'});
        await test('explicit errors do not fallback','reject',async s=>{assert.equal((await s.submit(body)).status,'rejected');assert.equal((await calls()).length,1);});
        await test('creation disabled','limited',async s=>{assert.equal((await s.submit(body)).status,'rejected');assert.deepEqual(await calls(),[]);});
        await test('no inference from ambiguous zE','classic',async s=>{
          assert.equal((await s.submit(body)).status,'unavailable');assert.deepEqual(await calls(),[]);
        });
        await test('unspecified Zendesk version permits inspection only','classic',async s=>{
          assert.equal((await s.probe()).status,'ready');
          assert.equal((await s.draft(body)).status,'manual_required');
          assert.equal((await s.submit(body)).status,'manual_required');
          assert.deepEqual(await calls(),[]);
        },{zendesk:undefined});
        await test('minimized classic launcher has a second UI signal','classic',async s=>{
          await page.evaluate(()=>{
            const original = Reflect.get(globalThis,'zE');
            Object.assign(globalThis,{zE(scope:string,method:string,...args:unknown[]){
              if (scope==='webWidget:get'&&method==='display') return 'launcher';
              return original(scope,method,...args);
            }});
          });
          assert.equal((await s.probe()).status,'ready');
          assert.deepEqual(await calls(),[]);
          assert.equal((await s.open()).status,'open_requested');
          assert.deepEqual(await calls(),[{name:'webWidget',args:['open']}]);
        },{zendesk:'auto'});
        await test('ambiguous launcher is never opened','unready',async s=>{
          await page.evaluate(()=>{
            Object.assign(globalThis,{zE(scope:string,method:string){
              if (scope==='webWidget:get'&&method==='display') return 'launcher';
              if(scope==='webWidget'||scope==='messenger') (globalThis as Host).calls.push({name:method,args:[]});
            }});
          });
          assert.equal((await s.open()).status,'unavailable');
          assert.deepEqual(await calls(),[]);
        },{zendesk:'auto'});
        for (const variant of ['ok','classic']) {
          await test('read-only Zendesk detection '+variant, variant,async s=>{
            assert.equal((await s.probe()).status,'ready');
            assert.deepEqual(await calls(),[]);
            assert.equal((await s.open()).status,'open_requested');
            assert.equal((await s.submit(body)).status,'manual_required');
            const bridge = connectWidget(page,{...defaults,zendesk:'auto'},()=>{});
            try {await assert.rejects(bridge.relay.prepare(identity),/send_unavailable/);}
            finally {bridge.dispose();}
            assert.deepEqual(await calls(),[{name:variant==='ok'?'messenger':'webWidget',args:['open']}]);
          },{zendesk:'auto'});
        }
        await test('classic is never counted as confirmed','classic',async s=>{
          assert.equal((await s.submit(body)).status,'uncertain');
          assert.deepEqual(await calls(),[{name:'webWidget',args:['chat:send',body]}]);
        },{zendesk:'classic'});
      }
      if (provider==='freshchat') await test('explicit topic','ok',async s=>{
        assert.equal((await s.draft(body)).status,'draft_requested');
        assert.deepEqual(await calls(),[{name:'open',args:[{name:'Support',replyText:body}]}]);
      },{topic:'Support'});
      if(provider==='intercom') await test('never start a new conversation for a reply','ok',async s=>{
        assert.equal((await s.submit(body)).status,'manual_required');assert.deepEqual(await calls(),[]);
      },{conversationId:'thread'});
      await test('bridge guard and identity isolation','ok',async () => {
        let allowed = true;
        const bridge = connectWidget(page, defaults, () => { if (!allowed) throw new Error('connection_stopped'); });
        try {
          assert.equal(bridge.relay.provider,provider);
          await assert.rejects(bridge.relay.send(body),/connection_stopped/);
          if (['tidio','jivochat','zendesk','intercom'].includes(provider)) {
            await bridge.relay.prepare(identity);
            await assert.rejects(bridge.relay.prepare({...identity, name:'Another'}),/connection_stopped/);
            assert.deepEqual(await bridge.relay.receive(),[]);
          }
          allowed = false;
          await assert.rejects(bridge.relay.send(body),/connection_stopped/);
          assert.throws(()=>bridge.open(), /connection_stopped/);
          assert.deepEqual(await calls(),[]);
          assert.equal(bridge.outcome,undefined);
        } finally {bridge.dispose();}
      });
      if (provider==='intercom') for (const action of ['open','draft','submit'] as const) {
        await test('permission revoked during SDK wait before '+action,'ok',async ()=>{
          await page.evaluate(()=>{
            const ic = Reflect.get(globalThis,'Intercom');
            Object.assign(globalThis,{Intercom(command:string,...args:unknown[]){
              if(command==='ready') Reflect.set(globalThis,'releaseReady',args[0]);
              else ic(command,...args);
            }});
          });
          let allowed = true;
          const guarded = new VisitorSession(page,{...defaults,timeoutMs:1000},()=>{
            if(!allowed) throw new Error('connection_stopped');
          });
          try {
            const waiting = action==='open' ? guarded.open() : guarded[action](body);
            const ready = await page.waitForFunction(()=>typeof Reflect.get(globalThis,'releaseReady')==='function',undefined,{timeout:800});
            await ready.dispose();
            allowed=false;
            await page.evaluate(()=>{
              Reflect.get(globalThis,'releaseReady')();
              Reflect.deleteProperty(globalThis,'releaseReady');
            });
            assert.ok(['unavailable','uncertain'].includes((await waiting).status));
            assert.deepEqual(await calls(),[]);
          } finally {guarded.dispose();}
        });
      }
      await test('bridge reports only message-specific acknowledgements','ok',async () => {
        const bridge = connectWidget(page, defaults, () => {});
        try {
          if (['tidio','jivochat','zendesk','intercom'].includes(provider)) {
            await bridge.relay.prepare(identity);
            assert.equal(await bridge.relay.send(body),false);
            assert.equal(bridge.outcome?.status,receipt[provider as keyof typeof receipt]);
            await assert.rejects(bridge.relay.send(body),/connection_stopped/);
            assert.equal((await calls()).length,1);
          } else {
            await assert.rejects(bridge.relay.prepare(identity),/send_unavailable/);
            await assert.rejects(bridge.relay.send(body),/connection_stopped/);
            assert.deepEqual(await calls(),[]);
            if (draftCalls[provider]) {
              assert.equal((await bridge.draft(body)).status,'draft_requested');
              assert.deepEqual(await calls(),draftCalls[provider]);
            } else if(provider==='liveagent') {
              assert.equal((await bridge.open()).status,'manual_required');
              assert.deepEqual(await calls(),[]);
            } else {
              assert.equal((await bridge.open()).status,'open_requested');
              assert.deepEqual((await calls()).map(c=>c.name),[requested[provider]]);
            }
          }
        } finally {bridge.dispose();}
      });
      if(provider==='zendesk') {
        for (const variant of ['ok','silent','reject','no-id','timestamp-only','bad-timestamp']) await test('existing thread relay '+variant,variant,async ()=>{
          const bridge=connectWidget(page,{...defaults,conversationId:'known-id'},()=>{});
          try {
            await bridge.relay.prepare(identity);
            assert.equal(await bridge.relay.send(body),variant==='ok');
            const expected=variant==='ok'?'accepted':variant==='reject'?'rejected':variant==='timestamp-only'?'submitted':'uncertain';
            assert.equal(bridge.outcome?.status,expected);
            assert.equal(bridge.outcome?.reference,variant==='ok'?'test-message':undefined);
            await assert.rejects(bridge.relay.send(body),/connection_stopped/);
            assert.equal((await calls()).length,1);
          } finally {bridge.dispose();}
        });
      }
      console.log(provider,results.length-start,'passed');
    }
    const nav = new VisitorSession(page,{appId:'respok',origin,provider:'tidio'});
    await page.goto(origin+'/moved');
    assert.equal((await nav.submit(body)).status,'wrong_origin');nav.dispose();
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    results.push({provider:'session',test:'navigation closes the previous session'});
    const summary = {passed:results.length,externalRequests:unexpected.length,chromium:browser.version(),providers:providers.length};
    if (process.env.BRIDGE_TEST_REPORT) await writeFile(process.env.BRIDGE_TEST_REPORT,JSON.stringify({...summary,results},null,2)+'\n');
    console.log(JSON.stringify(summary));
  } finally {await browser.close();}
}
run().catch(e=>{ console.error(e); process.exitCode=1; });
