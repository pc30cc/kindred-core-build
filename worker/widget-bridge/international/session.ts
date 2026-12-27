import type { Page } from '@playwright/test';
import type { BridgeIdentity } from '../../../shared/widgetBridge.js';
import { invokeWidget, providers, type Provider, type Result, type Input } from './sdk.js';

export interface VisitorSessionOptions {
  appId: 'respok';
  provider: Provider;
  /** Explicit HTTPS origin of a site under the operator's control. No wildcard or auto-discovery. */
  origin: string;
  zendesk?: 'classic' | 'messaging';
  conversationId?: string;
  topic?: string;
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
  private readonly onNav = (frame: ReturnType<Page['mainFrame']>) => {
    if (frame === this.page.mainFrame()) this.dispose();
  };
  constructor(private readonly page: Page, options: VisitorSessionOptions) {
    const url = new URL(options.origin);
    if (options.appId !== 'respok' || !providers.includes(options.provider) ||
        url.origin !== options.origin || url.protocol !== 'https:' ||
        new URL(page.url()).origin !== options.origin ||
        (options.provider === 'zendesk' && !['classic','messaging'].includes(options.zendesk ?? ''))) {
      throw new Error('provider_not_allowed');
    }
    this.options = Object.freeze({
      appId:'respok', origin:options.origin, provider:options.provider, zendesk:options.zendesk,
      conversationId:options.conversationId, topic:options.topic, timeoutMs:options.timeoutMs,
    });
    page.on('framenavigated', this.onNav);
  }
  get provider() { return this.options.provider; }
  dispose(): void {
    if (!this.closed) this.page.off('framenavigated', this.onNav);
    this.closed = true;
  }
  private async run(action: Input['action'], body?: string, identity?: BridgeIdentity): Promise<Result> {
    if (this.closed || this.page.isClosed() || new URL(this.page.url()).origin !== this.options.origin) {
      return {status:'wrong_origin'};
    }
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
    try {
      const result = await this.page.evaluate(invokeWidget, request);
      if (this.closed) return {status: action === 'submit' ? 'uncertain' : 'wrong_origin'};
      return result;
    } catch {
      return {status:action === 'submit' ? 'uncertain' : 'unavailable'};
    } finally { this.busy = false; }
  }
  probe() { return this.run('probe'); }
  open() { return this.run('open'); }
  draft(body: string) { return this.run('draft', body); }
  submit(body: string, identity?: BridgeIdentity) { return this.run('submit', body, identity); }
}
