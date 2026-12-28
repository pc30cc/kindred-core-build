import type { JSHandle, Page } from '@playwright/test';
import type { BridgeIdentity } from '../../../shared/widgetBridge.js';
import { describeTimeout, hasVisitorSdk, stageWidget, providers, type Provider, type Result, type Input, type Readiness, type Staged } from './sdk.js';

export interface VisitorSessionOptions {
  appId: 'respok';
  provider: Provider;
  /** Explicit HTTPS origin of a site under the operator's control. No wildcard or auto-discovery. */
  origin: string;
  /** Defaults to read-only detection. Only explicit versions can submit. */
  zendesk?: Input['zendesk'];
  conversationId?: string;
  topic?: string;
  /** A LiveAgent button may initiate a chat. Only bind a known, managed button. */
  liveAgentButton?: JSHandle<{onClick(): void}>;
  timeoutMs?: number;
}

/**
 * A single supervised visitor session. The page and conversation are supplied
 * by the host. No navigation, workspace lookup, discovery list or batch access.
 * Create a new session after navigation. Never replay a timed-out submission.
 */
export class VisitorSession {
  private readonly options: Readonly<VisitorSessionOptions>;
  private closed = false;
  private used = false;
  private busy = false;
  // Some SDKs announce readiness once and do not replay it on open.
  private memory?: JSHandle<Readiness>;
  private readonly onNav = (frame: ReturnType<Page['mainFrame']>) => {
    if (frame === this.page.mainFrame()) this.dispose();
  };
  constructor(private readonly page: Page, options: VisitorSessionOptions, private readonly guard?: () => void) {
    const url = new URL(options.origin);
    if (options.appId !== 'respok' || !providers.includes(options.provider) ||
        url.origin !== options.origin || url.protocol !== 'https:' ||
        new URL(page.url()).origin !== options.origin ||
        (options.provider === 'zendesk' && !['classic','messaging','auto'].includes(options.zendesk ?? 'auto'))) {
      throw new Error('provider_not_allowed');
    }
    this.options = Object.freeze({
      appId:'respok', origin:options.origin, provider:options.provider,
      zendesk:options.provider === 'zendesk' ? options.zendesk ?? 'auto' : undefined,
      conversationId:options.conversationId, topic:options.topic, timeoutMs:options.timeoutMs,
      liveAgentButton:options.provider === 'liveagent' ? options.liveAgentButton : undefined,
    });
    page.on('framenavigated', this.onNav);
  }
  get provider() { return this.options.provider; }
  get inspectOnly() { return this.options.provider === 'zendesk' && this.options.zendesk === 'auto'; }
  dispose(): void {
    if (!this.closed) this.page.off('framenavigated', this.onNav);
    this.closed = true;
    void this.memory?.dispose().catch(() => undefined);
    this.memory = undefined;
  }
  private async run(action: Input['action'], body?: string, identity?: BridgeIdentity): Promise<Result> {
    if (this.closed || this.page.isClosed() || new URL(this.page.url()).origin !== this.options.origin) {
      return {status:'wrong_origin'};
    }
    if (this.inspectOnly && (action === 'submit' || action === 'draft')) return {status:'manual_required'};
    if (this.busy || (this.used && (action === 'submit' || action === 'draft'))) return {status:'duplicate'};
    if ((action === 'submit' || action === 'draft') &&
        (typeof body !== 'string' || !body.trim() || body.length > 2000 || body.includes('\0'))) return {status:'invalid'};
    this.busy = true;
    const {provider, origin, zendesk, conversationId, topic, timeoutMs} = this.options;
    const request: Input = {provider, origin, action, zendesk, conversationId, topic, timeoutMs};
    if (body !== undefined) request.body = body;
    if (provider === 'jivochat' && action === 'submit' && identity) {
      request.identity = {name:identity.name, email:identity.email, phone:identity.phone};
    }
    // A pending pre-chat draft may be submitted by the visitor later. Do not
    // also submit it behind their back. Fence before crossing the page boundary.
    if (action === 'submit' || action === 'draft') this.used = true;
    let pending: JSHandle<Staged> | undefined;
    let deadline: number | undefined;
    try {
      this.guard?.();
      if (action === 'probe' || action === 'open') {
        // One deadline includes SDK loading and readiness. Never poll or
        // replay an action that contains text.
        const limit = provider === 'tidio' ? 25000 : 15000;
        const budget = Number.isFinite(timeoutMs) ? Math.max(50, Math.min(limit, timeoutMs!)) : 8000;
        deadline = Date.now() + budget;
        try {
          const loaded = await this.page.waitForFunction(hasVisitorSdk, {provider,origin}, {
            polling: Math.min(100, Math.ceil(budget/4)), timeout:budget,
          });
          await loaded.dispose();
        } catch (error) {
          if (this.closed || this.page.isClosed()) return {status:'wrong_origin'};
          if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
          this.guard?.();
          return await this.page.evaluate(describeTimeout,{provider,origin});
        }
        if (this.closed || this.page.isClosed() || new URL(this.page.url()).origin !== origin) return {status:'wrong_origin'};
        if ((provider === 'olark' || provider === 'drift') && !this.memory) {
          const handle = await this.page.evaluateHandle(() => ({}));
          if (this.closed) {
            await handle.dispose();
            return {status:'wrong_origin'};
          }
          this.memory = handle;
        }
        this.guard?.();
        request.timeoutMs = deadline - Date.now();
        if (request.timeoutMs <= 0) return {status:'unavailable'};
      }
      const memory = action === 'open' || action === 'probe' ? this.memory : undefined;
      const button = action === 'open' || action === 'probe' ? this.options.liveAgentButton : undefined;
      pending = await this.page.evaluateHandle<Staged, Omit<Input,'memory'|'button'> & {
        memory?: JSHandle<Readiness>; button?: VisitorSessionOptions['liveAgentButton'];
      }>(stageWidget, {...request, memory, button});
      if (this.closed || this.page.isClosed() || new URL(this.page.url()).origin !== origin) {
        return {status:action === 'submit' ? 'uncertain' : 'wrong_origin'};
      }
      this.guard?.();
      // A guard can stop the connection while a vendor's ready callback is
      // pending. Check the original deadline before allowing any delayed effect.
      const expired = deadline !== undefined && Date.now() >= deadline;
      const result = await pending.evaluate<Result,boolean>((staged,late) => {
        if (typeof staged !== 'function') return staged;
        return late ? {status:'unavailable',reason:'ready_timeout'} : staged();
      },expired);
      if (this.closed) return {status: action === 'submit' ? 'uncertain' : 'wrong_origin'};
      return result;
    } catch {
      if (this.closed && action !== 'submit') return {status:'wrong_origin'};
      return {status:action === 'submit' ? 'uncertain' : 'unavailable'};
    } finally {
      await pending?.dispose().catch(() => undefined);
      this.busy = false;
    }
  }
  probe() { return this.run('probe'); }
  open() { return this.run('open'); }
  draft(body: string) { return this.run('draft', body); }
  submit(body: string, identity?: BridgeIdentity) { return this.run('submit', body, identity); }
}
