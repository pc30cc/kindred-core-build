/** What GET /api/plugins/bot/:provider/status answers about a messenger, for the tests of its panel and its page. */
import type { TelegramStatus } from '@/lib/plugins-api';
import { defaultTelegramSettings } from '../../../server/services/channels/telegram/settings';
import { hasManualWebhook } from '../../../shared/channels/botProviders';

type Integration = NonNullable<TelegramStatus['integration']>;

/** Before it is connected there is no row, unless the test says what is on it. */
export function statusOf(id: string, connected: boolean, integration: Partial<Integration> = {}): TelegramStatus {
  const manual = hasManualWebhook(id);
  const row: Integration = {
    status: connected ? 'connected' : 'pending',
    botUsername: null, botName: null, webhookRegisteredAt: null, webhookVerifiedAt: null, lastInboundAt: null, lastOutboundAt: null,
    lastErrorCode: null, lastErrorAt: null, problem: null, managesWebhookExternally: manual,
    webhookUrl: manual ? 'https://channels.example.com/hook' : null, verifyToken: manual ? 'verify-me' : null,
    ...(connected && {
      botUsername: id === 'whatsapp' ? '+1 631-555-0100' : 'example_shop', botName: 'Example Shop',
      webhookVerifiedAt: '2026-12-02T10:00:00Z', lastInboundAt: '2026-12-03T10:00:00Z',
      ...(manual && { signatureChecked: true }),
    }),
    ...integration,
  };
  return {
    installed: true,
    status: 'installed',
    settings: defaultTelegramSettings(),
    defaults: defaultTelegramSettings(),
    aiAvailable: true,
    aiAgent: { platformAllowed: true, platformReason: null, agentEnabled: true, agentMode: 'auto_reply_always' },
    hasToken: connected,
    connecting: null,
    signIn: id === 'x' ? { callbackUrl: 'https://api.example.com/x/callback', clientId: connected ? 'stored-client' : null } : null,
    integration: connected || Object.keys(integration).length ? row : null,
  };
}
