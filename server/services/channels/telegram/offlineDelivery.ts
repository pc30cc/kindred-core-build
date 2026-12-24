import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { channelStopReason } from '../../plugins/pause.js';
import { getInstallation } from '../../plugins/state.js';
import { hasPluginSecret } from '../../plugins/secrets.js';
import { botProvider, isBotProvider } from '../../../../shared/channels/botProviders.js';
import { resolveAvailability } from '../../widget/availability.js';
import { anyCustomerAvailableOperator } from '../../widget/customerAvailability.js';
import { enqueueProviderActions } from '../providerActions.js';
import { getIntegrationForInstallation } from '../integrations.js';
import { buildOfflineScreen } from './menu.js';
import { locksWritingWhenAway, parseTelegramSettings } from './settings.js';
import { getPlatformAllowedLocales } from '../../platformRegion.js';

const OFFLINE_NOTICE_COOLDOWN_MS = 10 * 60 * 1000;
const OFFLINE_LOCK_COOLDOWN_MS = 45 * 1000;

/** A conversations row read for its metadata alone. */
type MetadataRow = { metadata?: Record<string, unknown> | null } | null;

export async function isWorkspaceUnreachable(
  config: ServerConfig,
  workspaceId: string,
  locale: string,
): Promise<boolean> {
  const [availability, presence] = await Promise.all([
    resolveAvailability(config, { workspaceId, locale }).catch(() => null),
    anyCustomerAvailableOperator(config, workspaceId).catch(() => null),
  ]);
  if (availability?.state === 'offline') return true;
  if (presence && presence.memberCount > 0 && !presence.anyAvailable) return true;
  return false;
}

/**
 * The language to answer a bot conversation's user in when the caller does
 * not know it (routing, the AI hand-over): the contact's `channel_language`
 * (the Telegram user's, channels/inboundProcessing.ts) when the platform
 * offers it, else the platform's primary locale — the rule every bot reply
 * follows (runtime.ts resolveTelegramReplyLocale).
 */
export async function conversationReplyLocale(
  config: ServerConfig,
  workspaceId: string,
  conversationId: string,
): Promise<{ locale: string; fallbackLocale: string }> {
  let language: string | null = null;
  try {
    const sb = getServiceClient(config);
    const { data: conv } = await sb
      .from('conversations')
      .select('contact_id')
      .eq('id', conversationId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    const contactId = (conv as { contact_id?: string | null } | null)?.contact_id;
    if (contactId) {
      const { data: contact } = await sb
        .from('contacts')
        .select('metadata')
        .eq('id', contactId)
        .eq('workspace_id', workspaceId)
        .maybeSingle();
      const value = ((contact as { metadata?: Record<string, unknown> | null } | null)?.metadata || {}).channel_language;
      language = typeof value === 'string' ? value : null;
    }
  } catch { /* the primary locale below */ }
  // runtime.ts imports this module; loaded when first needed.
  const { resolveTelegramReplyLocale } = await import('./runtime.js');
  return resolveTelegramReplyLocale(config, language);
}

/**
 * Atomically claims and queues the one authoritative Telegram offline screen.
 * Claim-before-enqueue prevents concurrent inbound/routing/AI paths from each
 * sending a copy. The same first message carries the reduced keyboard and the
 * input placeholder, so Telegram applies the strongest lock its API supports.
 */
export async function maybeQueueTelegramOfflineScreen(
  config: ServerConfig,
  args: {
    workspaceId: string;
    conversationId: string;
    locale?: string | null;
    fallbackLocale?: string | null;
    requireUnreachable?: boolean;
    /**
     * A handoff resolver may already have selected the exact offline copy.
     * Matching that copy is an authoritative offline signal even if presence
     * briefly fails open, and lets this screen (with its keyboard) replace the
     * plain-text AI delivery.
     */
    resolvedVisitorBody?: string | null;
    /**
     * Bot provider that owns the thread (telegram | bale | …). Omitted by generic
     * callers (routing, AI handoff), in which case it is read from the
     * conversation itself.
     */
    provider?: string | null;
  },
): Promise<boolean> {
  // Not a bot conversation (every widget hand-over asks): nothing else is read.
  const provider = await resolveConversationProvider(config, args);
  if (!provider) return false;
  // Asked before the notice is claimed, or its cooldown would start for a
  // screen that a stopped channel never sends.
  if (await channelStopReason(config, args.workspaceId, provider)) return false;

  const platformLocales = await getPlatformAllowedLocales(config).catch(() => ['en']);
  // A caller that does not know the user's language (routing, the AI
  // hand-over) gets it from the conversation's contact.
  const userLocale = args.locale
    ? null
    : await conversationReplyLocale(config, args.workspaceId, args.conversationId).catch(() => null);
  const fallbackLocale = args.fallbackLocale || userLocale?.fallbackLocale || platformLocales[0] || 'en';
  const locale = args.locale || userLocale?.locale || fallbackLocale;

  const installation = await getInstallation(config, args.workspaceId, provider);
  if (!installation) return false;
  const settings = parseTelegramSettings(installation.settings);
  const locked = locksWritingWhenAway(settings, provider);
  if (settings.menu.offlineNoticeEnabled === false && !locked) return false;
  const screen = buildOfflineScreen(settings, locale, fallbackLocale, { locked });
  const bodyConfirmsOffline = typeof args.resolvedVisitorBody === 'string'
    && args.resolvedVisitorBody.trim() === screen.text.trim();
  if (args.requireUnreachable !== false
      && !bodyConfirmsOffline
      && !(await isWorkspaceUnreachable(config, args.workspaceId, locale))) return false;
  if (!(await hasPluginSecret(config, installation.id, botProvider(provider).secretKeys.live))) return false;
  const integration = await getIntegrationForInstallation(config, installation.id);
  if (!integration) return false;

  const sb = getServiceClient(config);
  const cooldown = locked ? OFFLINE_LOCK_COOLDOWN_MS : OFFLINE_NOTICE_COOLDOWN_MS;
  const claimId = crypto.randomUUID();
  let claimed = false;

  // Optimistic compare-and-swap: only one concurrent request can replace the
  // exact metadata snapshot it read. Retry when an unrelated metadata writer
  // wins; stop when another offline sender has already claimed the window.
  for (let attempt = 0; attempt < 3 && !claimed; attempt += 1) {
    const { data } = await sb
      .from('conversations')
      .select('metadata')
      .eq('id', args.conversationId)
      .eq('workspace_id', args.workspaceId)
      .maybeSingle();
    if (!data) return false;
    const metadata = (data as MetadataRow).metadata || {};
    const lastAt = Date.parse(String(metadata.telegram_offline_notice_at || '')) || 0;
    // Another concurrent path already owns this visitor-facing response.
    // Return true so callers suppress their plain-text channel fallback;
    // false would incorrectly mean "not handled" and create a duplicate job.
    if (Date.now() - lastAt < cooldown) return true;

    const now = new Date().toISOString();
    const nextMetadata = {
      ...metadata,
      telegram_offline_notice_at: now,
      telegram_offline_notice_claim: claimId,
    };
    const { data: updated, error } = await sb
      .from('conversations')
      .update({ metadata: nextMetadata })
      .eq('id', args.conversationId)
      .eq('workspace_id', args.workspaceId)
      // As JSON: an object reaches the database as "[object Object]", which it refuses.
      .eq('metadata', JSON.stringify(metadata))
      .select('id')
      .maybeSingle();
    if (error) console.warn('[channels] the away screen could not be claimed:', error.message);
    claimed = Boolean(updated);
  }
  if (!claimed) return false;

  const metadataResult = await sb
    .from('conversations')
    .select('metadata')
    .eq('id', args.conversationId)
    .maybeSingle();
  const conversationMetadata = (metadataResult.data as MetadataRow)?.metadata || {};
  const chatId = String(conversationMetadata.channel_chat_id ?? '');
  if (!chatId) return false;

  const queued = await enqueueProviderActions(config, {
    provider,
    workspaceId: args.workspaceId,
    integrationId: integration.id,
    actions: [{
      kind: 'send_message',
      chatId,
      text: screen.text,
      parseMode: 'HTML',
      replyMarkup: screen.replyMarkup,
      // No typing animation: the lock and placeholder must appear immediately.
      typing: false,
    }],
  });

  if (!queued) {
    await sb
      .from('conversations')
      .update({
        metadata: {
          ...conversationMetadata,
          telegram_offline_notice_at: null,
          telegram_offline_notice_claim: null,
        },
      })
      .eq('id', args.conversationId)
      .contains('metadata', { telegram_offline_notice_claim: claimId });
  }
  return queued;
}

/**
 * Which bot channel owns this thread. Widget conversations return null so the
 * bot-specific offline screen is never attempted for them.
 */
async function resolveConversationProvider(
  config: ServerConfig,
  args: { workspaceId: string; conversationId: string; provider?: string | null },
): Promise<string | null> {
  if (args.provider && isBotProvider(args.provider)) return args.provider;
  const { data } = await getServiceClient(config)
    .from('conversations')
    .select('metadata')
    .eq('id', args.conversationId)
    .eq('workspace_id', args.workspaceId)
    .maybeSingle();
  const channel = String(((data as MetadataRow)?.metadata ?? {}).channel ?? '');
  return isBotProvider(channel) ? channel : null;
}
