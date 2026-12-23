/**
 * No-op publisher.
 *
 * Used when realtime is disabled, mis-configured, or the active vendor
 * has no server-side publish support. The DB write is already the source
 * of truth and React Query polling drives the inbox UI, so returning
 * `{ ok: false, reason: 'noop' }` is the desired behavior — the inbox
 * shows "saved (polling)" instead of "sent live".
 */

import type {
  ConversationEventEnvelope,
  PublishResult,
  ServerRealtimePublisher,
} from './types.js';

export class NoopPublisher implements ServerRealtimePublisher {
  readonly vendor = 'noop' as const;

  /**
   * `earlier`: the transport clients were on before the platform was switched
   * to polling. Those still connected get a copy; nobody waits for it.
   */
  constructor(private readonly earlier?: ServerRealtimePublisher) {}

  async publish(channel: string, envelope: ConversationEventEnvelope): Promise<PublishResult> {
    void this.earlier?.publish(channel, envelope);
    return { ok: false, reason: 'realtime_disabled_or_unsupported' };
  }
}
