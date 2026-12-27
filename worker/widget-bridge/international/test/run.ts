import { chromium, type Page } from '@playwright/test';
import { strict as assert } from 'node:assert';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { connectWidget } from '../bridge.js';
import { providers, type Provider } from '../sdk.js';
import { VisitorSession, type VisitorSessionOptions } from '../session.js';

const origin = 'https://sandbox.example.test';
const body = 'نمونهٔ آزمایشی ۱۴۰۵ — İstanbul\nHello 👋 <b>plain text</b>';
const identity = {name:'Test visitor', email:'test@example.invalid', phone:'+12025550123'};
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
      await test('ready without mutation','ok',async s=>{
        assert.equal((await s.probe()).status,provider==='jivochat'?'offline':'ready');
        assert.deepEqual(await calls(),[]);
      });
      await test('unready SDK','unready',async s=>{
        assert.equal((await s.probe()).status,'unavailable');
        assert.deepEqual(await calls(),[]);
      });
      await test('open does not send','ok',async s=>{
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
          assert.equal(first.status, ['zendesk','intercom'].includes(provider)?'conversation_created':'submitted');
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
      await test('bridge reports only message-specific acknowledgements','ok',async () => {
        const bridge = connectWidget(page, defaults, () => {});
        try {
          if (['tidio','jivochat','zendesk','intercom'].includes(provider)) {
            await bridge.relay.prepare(identity);
            assert.equal(await bridge.relay.send(body),false);
            assert.equal(bridge.outcome?.status,['intercom','zendesk'].includes(provider)?'conversation_created':'submitted');
            await assert.rejects(bridge.relay.send(body),/connection_stopped/);
            assert.equal((await calls()).length,1);
          } else {
            await assert.rejects(bridge.relay.prepare(identity),/send_unavailable/);
            await assert.rejects(bridge.relay.send(body),/connection_stopped/);
            assert.deepEqual(await calls(),[]);
            if (draftCalls[provider]) {
              assert.equal((await bridge.draft(body)).status,'draft_requested');
              assert.deepEqual(await calls(),draftCalls[provider]);
            } else {
              assert.equal((await bridge.open()).status,'open_requested');
              assert.deepEqual((await calls()).map(c=>c.name),[requested[provider]]);
            }
          }
        } finally {bridge.dispose();}
      });
      if(provider==='zendesk') {
        for (const variant of ['ok','silent','reject','no-id']) await test('existing thread relay '+variant,variant,async ()=>{
          const bridge=connectWidget(page,{...defaults,conversationId:'known-id'},()=>{});
          try {
            await bridge.relay.prepare(identity);
            assert.equal(await bridge.relay.send(body),variant==='ok');
            const expected=variant==='ok'?'accepted':variant==='reject'?'rejected':'uncertain';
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
