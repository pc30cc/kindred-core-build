/**
 * A messenger's connection and settings as the server has them
 * (GET /api/plugins/bot/:provider/status). Under the `plugins` key, so
 * whatever refreshes the plugins (usePlugins.ts) refreshes it too.
 */
import { useQuery } from '@tanstack/react-query';
import { pluginsApi, type TelegramStatus } from '@/lib/plugins-api';
import { webhookWorks } from './messenger';

export const botStatusKey = (provider: string, workspaceId: string) => ['plugins', 'bot', provider, workspaceId] as const;

const WAITING_POLL_MS = 10_000;

/**
 * Something will change without anyone here pressing a button: a connect
 * still running, or Meta calling the address, which can be entered there
 * before the account is connected here.
 */
function isWaiting(status: TelegramStatus | undefined): boolean {
  if (status?.connecting) return true;
  const integration = status?.integration;
  return !!integration?.managesWebhookExternally && !!integration.webhookUrl && !webhookWorks(integration);
}

export function useBotStatus(workspaceId: string, provider: string) {
  return useQuery({
    queryKey: botStatusKey(provider, workspaceId),
    queryFn: () => pluginsApi.telegramStatus(workspaceId, provider),
    refetchInterval: (query) => (isWaiting(query.state.data) ? WAITING_POLL_MS : false),
  });
}
