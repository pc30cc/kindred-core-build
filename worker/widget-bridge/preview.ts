import { randomUUID } from 'node:crypto';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { Queryable } from '../../server/db/postgrest/types.js';
import { isSafeOutboundUrl } from '../../shared/net/hostGuard.js';
import { isInternationalBridgeProvider, type BridgePreview } from '../../shared/widgetBridge.js';
import { assertBridgeTarget } from '../../shared/widgetBridgeTargets.js';
import { guardBridgePage } from './targetGuard.js';
import { bridgeUserAgent } from './userAgent.js';
import { watchInternationalSockets } from './international/workerAdapter.js';
import { preparePreview } from './previewAdapter.js';

export interface PreviewJob extends Pick<BridgePreview,'id'|'provider'|'url'> {
  owner_id:string; workspace_id:string; worker_id:string;
}
type Stage = 'opening' | 'connecting' | 'checking' | 'ready' | 'failed';
const scope = `p.app_id='respok' AND p.owner_id=$1 AND p.workspace_id=$2 AND p.id=$3
  AND p.worker_id=$4 AND p.status='running' AND p.expires_at>now()`;
const eligible = `EXISTS (SELECT 1 FROM widget_bridge_settings s JOIN widget_bridge_live l USING(app_id,owner_id,workspace_id)
  WHERE s.app_id=p.app_id AND s.workspace_id=p.workspace_id AND s.owner_id=p.owner_id
  AND s.enabled AND NOT s.deleting AND s.egress_route='auto' AND s.allowed_providers ? p.provider AND l.watch_until>now())
  AND NOT EXISTS (SELECT 1 FROM widget_bridge_batches b WHERE b.app_id=p.app_id AND b.owner_id=p.owner_id
    AND b.workspace_id=p.workspace_id AND b.status IN ('running','paused'))`;
const args = (job:PreviewJob) => [job.owner_id,job.workspace_id,job.id,job.worker_id];

// This store cannot create a message, claim a contact, save a visitor session
// or dispatch anything. Both the random claim token and the request ID fence
// writes from a slow visit after Stop or a replacement request.
export class PreviewStore {
  constructor(private readonly db: Queryable) {}
  async claim(): Promise<PreviewJob | undefined> {
    const {rows} = await this.db.query<PreviewJob>(`WITH next AS (
      SELECT p.app_id,p.owner_id,p.workspace_id,p.id FROM widget_bridge_previews p
      WHERE p.app_id='respok' AND p.status='queued' AND p.expires_at>now() AND ${eligible}
      AND EXISTS(SELECT 1 FROM widget_bridge_directory_sites d WHERE d.app_id=p.app_id
        AND d.list_key=p.provider AND d.domain=split_part(p.url,'/',3) AND d.url=p.url)
      ORDER BY p.created_at FOR UPDATE OF p SKIP LOCKED LIMIT 1
    ) UPDATE widget_bridge_previews p SET status='running',worker_id=$1,updated_at=now()
      FROM next n WHERE p.app_id=n.app_id AND p.owner_id=n.owner_id AND p.workspace_id=n.workspace_id AND p.id=n.id
      RETURNING p.id,p.owner_id,p.workspace_id,p.provider,p.url,p.worker_id`,[randomUUID()]);
    return rows[0];
  }
  async alive(job:PreviewJob) {
    const {rows}=await this.db.query(`SELECT 1 FROM widget_bridge_previews p WHERE ${scope} AND ${eligible}`,args(job));
    return rows.length===1;
  }
  async publish(job:PreviewJob, step:Stage, frame:Buffer|null, error:string|null=null) {
    const {rowCount}=await this.db.query(`UPDATE widget_bridge_previews p SET step=$5,
      status=CASE WHEN $5 IN ('ready','failed') THEN $5 ELSE 'running' END,
      frame=COALESCE($6::bytea,p.frame),captured_at=CASE WHEN $6::bytea IS NULL THEN p.captured_at ELSE now() END,
      error=$7,updated_at=now(),expires_at=CASE WHEN $5 IN ('ready','failed') THEN now()+interval '60 seconds' ELSE p.expires_at END
      WHERE ${scope} AND ${eligible}`,[...args(job),step,frame,error]);
    return rowCount===1;
  }
  async abandon(job: PreviewJob) {
    await this.db.query(`UPDATE widget_bridge_previews p SET status='stopped',step='stopped',updated_at=now(),
      expires_at=now()+interval '60 seconds',frame=NULL,captured_at=NULL WHERE ${scope}`,args(job));
  }
  async reap() {
    await this.db.query(`DELETE FROM widget_bridge_previews WHERE app_id='respok' AND expires_at<=now()
      AND status IN ('ready','failed','stopped')`);
    await this.db.query(`UPDATE widget_bridge_previews SET status='failed',step='failed',error='widget_load_timeout',
      expires_at=now()+interval '60 seconds',updated_at=now() WHERE app_id='respok' AND status IN ('queued','running')
      AND (expires_at<=now() OR (status='running' AND updated_at<now()-interval '25 seconds'))`);
  }
}

async function screenshot(page:Page) {
  if(page.isClosed() || page.url()==='about:blank') return null;
  const bytes=await page.screenshot({type:'jpeg',quality:58,scale:'css',timeout:3000}).catch(()=>null);
  return bytes && bytes.length<=1500000 ? bytes : null;
}

export async function runPreview(browser:Browser, proxy:string, store:PreviewStore, job:PreviewJob,
    stopping:()=>boolean, errorCode:(err:unknown)=>string) {
  let context:BrowserContext|undefined;
  let page:Page|undefined;
  let stage:Stage='opening';
  let halted=false;
  let finished=false;
  let checking=false;
  let inFlight: Promise<void> | undefined;
  let guard=()=>{};
  const cancel=()=>{ halted=true;void context?.close().catch(()=>{}); };
  const check=()=>{ if(halted||stopping())throw Error('connection_stopped');guard(); };
  const monitor=setInterval(()=>{
    if(stopping())cancel();
    if(checking||halted||finished)return;
    checking=true;
    void store.alive(job).then(alive=>{ if(!alive&&!finished)cancel(); })
      .catch(cancel).finally(()=>{ checking=false; });
  },600);
  const timeout=setTimeout(cancel,76000);
  const capture=async()=>{
    if(inFlight||halted||finished||!page)return;
    const current=page;
    inFlight=(async()=>{
      const bytes=await screenshot(current);
      if(halted||finished)return;
      if(bytes)check();
      if(!await store.publish(job,stage,bytes))cancel();
    })().catch(cancel).finally(()=>{inFlight=undefined;});
    await inFlight;
  };
  const timer=setInterval(()=>{ void capture(); },1100);
  let error:string|null=null;
  try {
    if(!isInternationalBridgeProvider(job.provider)||!isSafeOutboundUrl(job.url)||new URL(job.url).port)
      throw Error('provider_not_allowed');
    assertBridgeTarget(job.url);
    if(!await store.alive(job))return;
    context=await browser.newContext({acceptDownloads:false,permissions:[],serviceWorkers:'block',
      userAgent:bridgeUserAgent(browser.version()),proxy:{server:proxy,bypass:'<-loopback>'}});
    check();
    page=await context.newPage();
    context.on('page',extra=>{if(extra!==page)void extra.close().catch(()=>{});});
    page.setDefaultTimeout(4000);
    watchInternationalSockets(page);
    guard=await guardBridgePage(page);
    // Empty isolated browser, no saved sender data and no HTML form submissions.
    await page.addInitScript(()=>{
      const w=globalThis as unknown as {
        addEventListener(type:string, listener:(e:{preventDefault():void;stopImmediatePropagation():void})=>void,capture:boolean):void;
        HTMLFormElement:{prototype:{submit():void;requestSubmit():void}};
      };
      w.addEventListener('submit',e=>{e.preventDefault();e.stopImmediatePropagation();},true);
      // Calling form.submit() directly skips the submit event.
      w.HTMLFormElement.prototype.submit=()=>{};
      w.HTMLFormElement.prototype.requestSubmit=()=>{};
    });
    if(halted||stopping())throw Error('connection_stopped');
    const response=await page.goto(job.url,{waitUntil:'commit',timeout:25000});
    check();
    await capture();
    if(response && response.status()>=400)throw Error('widget_connection_failed');
    await page.waitForLoadState('domcontentloaded',{timeout:12000}).catch(()=>{});
    check();
    stage='connecting';
    void capture();
    if(/just a moment|attention required|captcha|verify you are human|are you a robot|access denied/i.test(await page.title()))
      throw Error('verification_required');
    check();
    stage='checking';
    await preparePreview(page,job.provider,check,25000);
    check();
  } catch(err) {
    error=errorCode(err);
  } finally {
    clearInterval(timer);
    await inFlight;
    try {
      let last:Buffer|null=null;
      if(!halted&&!stopping()&&page&&!page.isClosed()&&page.url()!=='about:blank') {
        try { check(); last=await screenshot(page); check(); } catch { last=null;error='connection_stopped'; }
      }
      finished=true;
      if(halted||stopping()||!await store.publish(job,error?'failed':'ready',last,error)) {
        await store.abandon(job);
      }
    } finally {
      clearInterval(monitor);
      clearTimeout(timeout);
      await context?.close().catch(()=>{});
    }
  }
}
