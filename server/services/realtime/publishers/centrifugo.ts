/**
 * Centrifugo publisher.
 *
 * Wraps the existing `CentrifugoDriver.publish()` HTTP API call. The
 * envelope is sent as-is so the widget runtime
 * (public/widget/runtime-rt-centrifugo.js) and the inbox client adapter
 * (src/realtime/providers/centrifugo.ts) receive the same shape they
 * already parse today.
 */

import type { CentrifugoDriver } from '../centrifugo.js';
import type {
  ConversationEventEnvelope,
  PublishResult,
  ServerRealtimePublisher,
} from './types.js';

/** The first endpoint and one stand-in. */
const MAX_ENDPOINTS = 2;

export class CentrifugoPublisher implements ServerRealtimePublisher {
  readonly vendor = 'centrifugo' as const;

  /**
   * `endpoints`: the cluster's API endpoints in order (apiEndpoints.ts), read
   * at each publish so a node known to be down is not asked. The nodes share
   * one broker, so any of them reaches every client.
   */
  constructor(private readonly endpoints: () => Promise<Array<Pick<CentrifugoDriver, 'publish'>>>) {}

  async publish(channel: string, envelope: ConversationEventEnvelope): Promise<PublishResult> {
    try {
      let reason = 'centrifugo_not_configured';
      for (const driver of (await this.endpoints()).slice(0, MAX_ENDPOINTS)) {
        const result = await driver.publish(channel, envelope as unknown as Record<string, unknown>);
        if (result.ok) return { ok: true };
        reason = result.error || 'centrifugo_publish_failed';
        if (!result.nodeDown) break;
      }
      return { ok: false, reason };
    } catch (err) {
      return { ok: false, reason: (err as Error)?.message || 'centrifugo_publish_error' };
    }
  }
}
