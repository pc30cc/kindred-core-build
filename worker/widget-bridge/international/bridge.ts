import type { Page } from '@playwright/test';
import type { BridgeIdentity } from '../../../shared/widgetBridge.js';
import type { BridgeAdapter, RemoteMessage } from '../adapters.js';
import { SessionRelay } from '../sessionRelay.js';
import { VisitorSession, type VisitorSessionOptions } from './session.js';
import type { Provider, Result } from './sdk.js';

/** No fallback to a selector, another vendor, or an automatic campaign.
 * The relay retains the application's original identity and page guards.
 * Only a message-specific acknowledgement can map to its boolean success.
 */
class SupervisedAdapter implements BridgeAdapter<Provider> {
  private identity?: BridgeIdentity;
  private attempted = false;
  result?: Readonly<Result>;
  constructor(private readonly session: VisitorSession) {}
  get provider() { return this.session.provider; }

  async prepare(identity: BridgeIdentity) {
    if (this.session.inspectOnly) throw new Error('send_unavailable');
    const check = await this.session.probe();
    if (check.status === 'offline' && this.provider !== 'jivochat') throw new Error('widget_offline');
    if (check.status !== 'ready' && check.status !== 'offline') throw new Error('send_unavailable');
    if (this.provider === 'jivochat') {
      if (check.status !== 'offline') throw new Error('send_unavailable');
      if (!identity.name?.trim() || !identity.email?.trim()) throw new Error('verification_required');
      this.identity = {name:identity.name, email:identity.email, phone:identity.phone};
    } else if (!['tidio','zendesk','intercom'].includes(this.provider)) {
      throw new Error('send_unavailable');
    }
  }
  async send(body: string) {
    if (this.attempted) throw new Error('connection_stopped');
    this.attempted = true;
    this.result = Object.freeze(await this.session.submit(body, this.identity));
    return this.result.status === 'accepted' && !!this.result.reference;
  }
  // Visitor callbacks are not operator messages. No inbox sync is claimed.
  async receive(): Promise<RemoteMessage[]> { return []; }
}

/** For one controlled page. The caller chooses an action. Constructing the
 * connector never opens a page, creates a conversation, or submits text.
 * Use probe/open/draft for assisted workflows, relay.prepare + relay.send for
 * supervised API submissions. Always inspect the precise outcome afterwards.
 */
export function connectWidget(page: Page, options: VisitorSessionOptions, guard: () => void) {
  guard();
  const session = new VisitorSession(page, options, guard);
  const adapter = new SupervisedAdapter(session);
  const relay = new SessionRelay<Provider>(adapter, guard);
  return {
    relay,
    probe() { guard(); return session.probe(); },
    open() { guard(); return session.open(); },
    draft(body: string) { guard(); return session.draft(body); },
    get outcome() { return adapter.result; },
    dispose() { session.dispose(); },
  };
}
