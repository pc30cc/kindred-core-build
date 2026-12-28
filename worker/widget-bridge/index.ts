/** Standalone opt-in browser worker. Never imported by worker/index.ts. */
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext } from '@playwright/test';
import { bridgeConfig, bridgePool } from '../../server/services/widgetBridge/config.js';
import { encryptPluginSecret, decryptPluginSecret } from '../../server/lib/pluginCrypto.js';
import { iranRouteConfig, macRouteConfig, startBridgeEgress } from './egress.js';
import { connectMacBrowser, macReaches, macReachHost, macReady, watchMac, type MacBrowser } from './macBrowser.js';
import { BridgeStore, replyCheckPending, type LeasedContact, type RouteAvailability } from './store.js';
import { makeAdapter, type BridgeAdapter } from './adapters.js';
import { watchPageSockets } from './frameWidgets.js';
import { watchWidgetSockets } from './sendReceipt.js';
import { watchTidioLoader } from './international/tidio.js';

import { assertBridgeTarget } from '../../shared/widgetBridgeTargets.js';
import { guardBridgePage } from './targetGuard.js';
import { bridgeUserAgent } from './userAgent.js';
import { SessionRelay } from './sessionRelay.js';
import { LiveView, type BridgeLiveStep } from './live.js';
import { PreviewStore, runPreview } from './preview.js';

/**
 * A database that restarts or drops a connection is waited out this long; one
 * that is still not there ends the worker, which starts afresh.
 */
export const DATABASE_WAIT_MS = 2 * 60_000;
/** A visit goes on without a renewed lease (45 seconds) only while nobody else can take its site. */
const LEASE_WAIT_MS = 30_000;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const SAFE_ERRORS = new Set(['tawk_offline','widget_provider_mismatch','widget_load_timeout','manual_action_required','prechat_incomplete',
  'tidio_not_ready','tidio_no_panel','tidio_script_missing','tidio_script_failed',
  'unsupported_widget','widget_not_found','ambiguous_widget','identity_required',
  'composer_unavailable','send_unavailable','connection_stopped','provider_not_allowed','provider_site_blocked','message_too_long','widget_offline','widget_disabled','verification_required']);
const safeError = (err: unknown, contactId?: string) => {
  if (err instanceof Error && SAFE_ERRORS.has(err.message)) return err.message;
  // The stored code stays generic; the log keeps the first line of the real
  // cause (a Playwright step or a page error) so a failure can be diagnosed.
  const cause = (err instanceof Error ? `${err.name}: ${err.message}` : String(err)).split('\n')[0].slice(0, 300);
  console.warn(`[widget-bridge] contact ${contactId ?? '-'} widget_connection_failed: ${cause}`);
  return 'widget_connection_failed';
};

/**
 * One site may take at most this long, whatever step it is on. A site whose
 * page or widget never answers used to keep its lease alive through the
 * heartbeat for ever, and with one site at a time the whole campaign waited
 * behind it (belishop.ir, 2026-12-19: 26 hours). Past it the site fails and
 * the next one starts.
 */
export const SITE_BUDGET_MS = 3 * 60_000;

/** Settles with `work`, or rejects with `site_timeout` after `ms` and calls `onTimeout` once. */
export function withSiteDeadline<T>(work: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The abandoned work may still settle later: never as an unhandled rejection.
  work.catch(() => {});
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { onTimeout(); reject(new Error(`site_timeout after ${Math.round(ms / 1000)}s`)); }, ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The irreversible step is fenced and marked before touching the widget.
 * Returns the message it dealt with, if one was due.
 */
export async function sendNext(store: BridgeStore, contact: LeasedContact, adapter: BridgeAdapter, persist: () => Promise<void>, guard: () => void = () => assertBridgeTarget(contact.url), onStep: (step: BridgeLiveStep) => void = () => {}, cutShort: () => Promise<boolean> = async () => false) {
  const message = await store.next(contact);
  if (!message) return null;
  let dispatching = false;
  try {
    guard();
    if (message.required_provider && message.required_provider !== adapter.provider) throw new Error('provider_not_allowed');
    onStep('filling');
    await adapter.prepare(contact.identity);
    // Save the visitor identity BEFORE any message can leave the process.
    await persist();
    if (!await store.dispatch(contact, message)) return message;
    dispatching = true;
    guard();
    onStep('sending');
    const posted = await adapter.send(message.body);
    // Straight on when the visit's end drops the session anyway.
    if (!message.discard_session) await persist();
    await store.finish(contact, message, posted ? 'sent' : 'uncertain', posted ? null : 'send_not_confirmed');
    onStep(posted ? 'sent' : 'failed');
  } catch (err) {
    // The route went away (the Mac) or the worker is stopping: nothing was sent
    // and the site is not at fault, so its message goes back to the queue. Once
    // it was dispatching it may have arrived: uncertain, as ever.
    if (!dispatching && await cutShort()) { await store.requeue(contact, message); throw err; }
    await store.finish(contact, message, dispatching ? 'uncertain' : 'failed', safeError(err, contact.id));
    onStep('failed');
  }
  return message;
}

/** Bound DB batches without marking unpersisted replies as already received. */
export async function syncReplies(store: BridgeStore, contact: LeasedContact, adapter: BridgeAdapter, received: Map<string, string>) {
  const incoming = await adapter.receive();
  const snapshot = adapter.acknowledge ? incoming.slice(0, 200) : incoming;
  const changed = snapshot.filter(message => received.get(message.key) !== message.body).slice(0, 200);
  await store.receive(contact, changed);
  for (const message of changed) received.set(message.key, message.body);
  adapter.acknowledge?.(snapshot.length);
}

export async function startWidgetBridgeWorker() {
  const config = bridgeConfig();
  const store = new BridgeStore(bridgePool(), config.appId, randomUUID());
  const previews = config.appId === 'respok' ? new PreviewStore(bridgePool()) : null;
  // WebYar only: RESPOK's worker has no Iran relay configured.
  const iran = iranRouteConfig();
  const egress = await startBridgeEgress({ iran, onIranHost: host => console.log(`[widget-bridge] ${host} goes through the Iran route`) });
  if (iran) console.log(`[widget-bridge] Iran route on (${iran.host}:${iran.port})`);
  // The routes a workspace may choose instead (owner, 2026-12-21): every
  // connection through Iran only, or the browser on the owner's Mac.
  const mac = macRouteConfig();
  const macHost = macReachHost(config.appId);
  const iranOnly = iran ? await startBridgeEgress({ only: iran }) : null;
  if (mac) console.log(`[widget-bridge] Mac route on (hub ${mac.host}:${mac.port})`);
  const routes: RouteAvailability = { iran: !!iran, mac: false };
  const egressFor = (contact: LeasedContact) =>
    contact.egress_route === 'iran' ? iranOnly : egress;
  let browser: Browser | undefined;
  let stopping = false;
  // The visit under way ends because of the worker (a stop, a redeploy), not
  // because of its site.
  let cutShort = false;
  const stop = () => { stopping = true; cutShort = true; };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  const active = new Map<string, Promise<void>>();
  // One live site per worker: round size controls count, never concurrency.
  const maxContexts = 1;
  try {
    browser = await chromium.launch({
      headless: true, chromiumSandbox: true,
      proxy: { server: egress.url },
      args: ['--proxy-bypass-list=<-loopback>', '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
    });
    const run = async (contact: LeasedContact) => {
      let context: BrowserContext | undefined;
      let lastStateHash = '';
      let stopped = false;
      let heartbeatBusy = false;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let error: string | null = null;
      let live: LiveView | undefined;
      let remote: MacBrowser | undefined;
      let unwatch: (() => void) | undefined;
      const onMac = contact.egress_route === 'mac';
      // The Mac's browser is gone, or the Mac cannot reach what its route needs
      // (macReachHost): no site is at fault. Asked once per visit, when something failed.
      let lost: Promise<boolean> | undefined;
      const routeLost = () => lost ??= (async () => onMac && (!mac || !remote?.browser.isConnected() || !await macReaches(mac, macHost)))();
      let repliesRead = false;
      try {
        await withSiteDeadline((async () => {
          assertBridgeTarget(contact.url);
          let renewedAt = Date.now();
          await store.recover(contact);
          // A slow navigation must still renew its lease. A lease that is gone, or
          // not renewed for too long, closes the context, so a partitioned worker
          // cannot keep sending indefinitely.
          const leave = () => { stopped = true; void context?.close().catch(() => {}); };
          heartbeat = setInterval(() => {
            if (Date.now() - renewedAt > LEASE_WAIT_MS) { leave(); return; }
            if (heartbeatBusy) return;
            heartbeatBusy = true;
            const askedAt = Date.now();
            void store.alive(contact).then(alive => { if (alive) renewedAt = askedAt; else leave(); })
              .catch(() => {}).finally(() => { heartbeatBusy = false; });
          }, 5000);
          const storageState = contact.session_envelope
            ? JSON.parse(decryptPluginSecret(contact.session_envelope, config.encryptionKey)) : undefined;
          // The workspace's route; claim() never hands out a site whose route is down.
          const options = { storageState, serviceWorkers: 'block' as const, acceptDownloads: false, permissions: [] };
          if (onMac) {
            if (!mac) throw new Error('connection_stopped');
            remote = await connectMacBrowser(mac);
            // Its own proxy there opens public hosts only (browser.mjs).
            context = await remote.browser.newContext({ ...options, userAgent: bridgeUserAgent(remote.browser.version(), 'mac') });
            unwatch = watchMac(() => context!.cookies(contact.url), () => remote?.close());
          } else {
            const route = egressFor(contact);
            if (!route) throw new Error('connection_stopped');
            context = await browser!.newContext({ ...options, userAgent: bridgeUserAgent(browser!.version()),
              // Loopback goes through the egress too, which refuses it.
              proxy: { server: route.url, bypass: '<-loopback>' } });
          }
          // Do not let popups create unbounded new pages. Network egress is
          // enforced below Chromium, including WebSockets and redirected frames.
          const page = await context.newPage();
          context.on('page', extra => { if (extra !== page) void extra.close(); });
          page.setDefaultTimeout(10000);
          watchPageSockets(page);
          if (config.appId === 'respok') {
            watchWidgetSockets(page);
            watchTidioLoader(page);
          }
          const guard = await guardBridgePage(page, { sitePictures: contact.provider === 'custom' });
          live = new LiveView(store, contact, page);
          live.start();
          // Many Iranian pages stall on a script from a host that does not answer
          // abroad, so their DOMContentLoaded comes late or never (abbasrafiee.com,
          // 2026-12-18) while the chat widget is already there. Go on once the
          // page has started; the adapter waits for the widget itself.
          try {
            await page.goto(contact.url, { waitUntil: 'commit', timeout: 30000 });
            await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
          }
          catch (err) { guard(); throw err; }
          guard();
          live.mark('connecting');
          const provider = config.appId === 'respok' ? await store.visitProvider(contact) : contact.provider;
          const adapter = new SessionRelay(await makeAdapter(page, provider, contact.selectors, contact.allowed_providers,
            { respok: config.appId === 'respok', beforeAction: async () => {
              guard();
              if (stopped || stopping || provider !== await store.visitProvider(contact)) throw new Error('connection_stopped');
              guard();
            } }), guard);
          guard();
          if (config.appId === 'respok') live.mark('filling');
          await adapter.prepare(contact.identity);
          const persist = async () => {
            guard();
            if (stopped || stopping) throw new Error('connection_stopped');
            const state = JSON.stringify(await context!.storageState({ indexedDB: true }));
            if (state.length > 1000000) throw new Error('widget_connection_failed');
            const hash = createHash('sha256').update(state).digest('hex');
            if (hash !== lastStateHash) {
              await store.saveSession(contact, encryptPluginSecret(state, config.encryptionKey));
              lastStateHash = hash;
            }
          };
          await persist();
          // One visit per piece of work, then on to the next site: no staying
          // on a site to listen. A reply check reads the widget's message list
          // (history included) once; a due message is sent.
          const received = new Map<string, string>();
          if (replyCheckPending(contact)) {
            live.mark('reading');
            await syncReplies(store, contact, adapter, received);
            repliesRead = true;
          }
          const message = await sendNext(store, contact, adapter, persist, guard, step => live?.mark(step), async () => cutShort || await routeLost());
          if (!message?.discard_session && !stopped && !stopping && await store.alive(contact)) await persist();
        })(), SITE_BUDGET_MS, () => { stopped = true; void context?.close().catch(() => {}); });
      } catch (err) {
        // A stop closes the browser under the visit: the site is neither failed
        // nor disabled, its message waits for the next worker.
        if (cutShort) console.log(`[widget-bridge] contact ${contact.id} waits: the worker is stopping`);
        else {
          error = safeError(err, contact.id); live?.mark('failed');
          // The same when the Mac went away during the visit: it waits for the Mac.
          if (await routeLost()) {
            routes.mac = false; error = null;
            console.log(`[widget-bridge] contact ${contact.id} waits: the Mac went away during the visit`);
          }
        }
      }
      finally {
        if (heartbeat) clearInterval(heartbeat);
        if (live) await live.stop(error === null && !(config.appId === 'respok' && !cutShort && live.terminal));
        unwatch?.();
        // Dropping the connection closes the Mac's pages; never wait on it.
        if (remote) remote.close(); else await context?.close().catch(() => {});
        await store.release(contact, error, error !== null || repliesRead).catch(() => {});
      }
    };
    let lastReap = 0;
    let lastHealth = 0;
    let lastRoutes = 0;
    let askingMac = false;
    let databaseGoneAt = 0;
    while (!stopping) {
      if (Date.now() - lastRoutes > 10000) {
        lastRoutes = Date.now();
        // Asked beside the loop: an answer can take a while on a slow line.
        // Not during a visit, which has its own watch.
        if (mac && !askingMac && !active.size) {
          askingMac = true;
          void macReady(mac, macHost).then(ready => {
            if (ready !== routes.mac) console.log(`[widget-bridge] Mac route ${ready ? 'connected' : 'not connected'}`);
            routes.mac = ready;
          }).finally(() => { askingMac = false; });
        }
        await store.reportRoutes(routes).catch(() => {});
      }
      if (!browser.isConnected()) throw new Error('browser_disconnected');
      // What failed is asked again at the next turn: after a failure one of the
      // two always is, so getting to the end means the database answers.
      try {
        if (Date.now() - lastReap > 10000) {
          await store.reap();
          await previews?.reap();
          lastReap = Date.now();
        }
        if (previews && active.size < maxContexts) {
          const preview = await previews.claim();
          if (preview) {
            const job = runPreview(browser, egress.url, previews, preview, () => stopping,
              err => err instanceof Error && SAFE_ERRORS.has(err.message) ? err.message : 'widget_connection_failed')
              .catch(() => { console.warn('[widget-bridge] Preview ended without a final frame'); })
              .finally(() => active.delete(preview.id));
            active.set(preview.id, job);
          }
        }
        if (active.size < maxContexts) {
          const contact = await store.claim(routes);
          if (contact) {
            const job = run(contact).finally(() => active.delete(contact.id));
            active.set(contact.id, job);
          }
        }
        if (databaseGoneAt) console.log('[widget-bridge] the database answers again');
        databaseGoneAt = 0;
      } catch (err) {
        if (!databaseGoneAt) {
          databaseGoneAt = Date.now();
          console.warn(`[widget-bridge] the database does not answer, trying again: ${(err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 300)}`);
        }
        if (Date.now() - databaseGoneAt > DATABASE_WAIT_MS) throw err;
      }
      if (Date.now() - lastHealth > 10000) {
        writeFileSync('/tmp/widget-bridge-health', String(Date.now())); lastHealth = Date.now();
      }
      // Straight on to the next site when this one is done.
      await pause(databaseGoneAt ? 1000 : active.size ? 500 : 250);
    }
  } finally {
    stopping = true;
    // A browser that is already gone may have been taken down by the site.
    if (browser?.isConnected()) cutShort = true;
    // Closing pages interrupts any pending navigation/send. No external action
    // is retried after an ambiguous process termination.
    await browser?.close().catch(() => {});
    await Promise.allSettled(active.values());
    await egress.close();
    await iranOnly?.close();
    await bridgePool().end();
    process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startWidgetBridgeWorker().catch(() => {
    console.error('[widget-bridge] worker stopped; check bridge database, encryption and browser sandbox configuration');
    process.exitCode = 1;
  });
}
