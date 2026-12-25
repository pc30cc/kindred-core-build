/**
 * Telegram runtime behavior driven by workspace settings: slash commands,
 * the inline menu (main menu, FAQ, Knowledge Base help articles) and the
 * human_only / ai_first handling-mode gate. Kept separate from
 * `inboundProcessing.ts` so the canonical cross-channel pipeline stays
 * provider-agnostic; this module is the only Telegram-specific hook into it.
 *
 * Menu presentation lives in `menu.ts`; this file only decides WHEN a screen
 * is shown and delivers it. Callback taps edit the existing bubble, so the
 * chat never fills up with menu copies.
 */

import type { ServerConfig } from '../../../config.js';
import type { NormalizedInboundMessage } from '../inboundProcessing.js';
import { getInstallation } from '../../plugins/state.js';
import { hasPluginSecret } from '../../plugins/secrets.js';
import { botProvider } from '../../../../shared/channels/botProviders.js';
import { getIntegrationForInstallation } from '../integrations.js';
import { enqueueProviderActions, type ProviderAction } from '../providerActions.js';
import {
  channelHasMenu,
  commandKeyFromText,
  isTelegramMenuEntryEnabled,
  locksWritingWhenAway,
  messageKeyForCommand,
  parseTelegramSettings,
  resolveLocalizedMessage,
  resolveTelegramHandlingMode,
  type TelegramCommandKey,
  type TelegramSettings,
} from './settings.js';
import {
  buildArticleList,
  buildArticleView,
  buildFaqAnswer,
  buildFaqList,
  buildMainMenu,
  escapeHtml,
  listFaqItems,
  listHelpArticles,
  matchReplyKeyboardCommand,
  TELEGRAM_CALLBACK_PREFIX,
} from './menu.js';
import {
  applyDepartmentChoice,
  findTelegramConversationId,
  reopenDepartmentPicker,
  resolveDepartmentPickerScreen,
} from './departmentPicker.js';


import { getPlatformAllowedLocales } from '../../platformRegion.js';
import { getServiceClient } from '../../../supabase.js';
import { maybeQueueTelegramOfflineScreen } from './offlineDelivery.js';
export { isWorkspaceUnreachable } from './offlineDelivery.js';

/**
 * Is the workspace unreachable for a live human right now?
 *
 * Two independent signals, either of which means "nobody can answer":
 *   1. The widget availability resolver (business hours / offline mode).
 *      Note: with business hours DISABLED it always reports 'online', which
 *      is why signal 2 exists.
 *   2. Operator presence — every member force-offline / invisible / outside
 *      their personal schedule. Workspaces with zero members fail open.
 */
export type TelegramInboundFlowResult = {
  /** Whether the shared AI entry point in inboundProcessing.ts may run. */
  aiAllowed: boolean;
  /** Whether a command was recognized and replied to directly. */
  handled: boolean;
  /** Locale every outbound reply (including AI) must speak. */
  locale: string | null;
  /** The menu/slash command the visitor tapped, when recognized. */
  command?: TelegramCommandKey | null;
  /**
   * Text the AI engine should answer instead of the raw update text. Used for
   * `/start` while the assistant is live: the visitor sees an AI greeting
   * rather than the static welcome copy.
   */
  aiPrompt?: string | null;
};


async function conversationIsWaitingForHuman(
  config: ServerConfig,
  conversationId: string,
): Promise<boolean> {
  const { data, error } = await getServiceClient(config)
    .from('conversations')
    .select('ai_state, metadata')
    .eq('id', conversationId)
    .maybeSingle();
  if (error) {
    console.warn('[telegram] conversation ownership lookup failed:', error.message);
    return false;
  }
  const row = data as { ai_state?: unknown; metadata?: Record<string, unknown> | null } | null;
  const metadata = row?.metadata || {};
  const aiState = String(row?.ai_state ?? metadata.ai_state ?? '');
  return aiState === 'needs_human'
    || metadata.ai_handoff_requested === true
    || metadata.managed_by_ai === false
    || metadata.ai_managed_by_ai === false;
}


/**
 * The language the bot must answer in: the Telegram user's language when the
 * platform actually offers it, otherwise the platform's primary locale.
 * A Persian-only deployment therefore never replies in English just because
 * Telegram reported `language_code: en`.
 */
export async function resolveTelegramReplyLocale(
  config: ServerConfig,
  senderLanguage: string | null | undefined,
): Promise<{ locale: string; fallbackLocale: string }> {
  const allowed = await getPlatformAllowedLocales(config).catch(() => ['en']);
  const fallbackLocale = allowed[0] || 'en';
  const normalized = (senderLanguage || '').toLowerCase().split('-')[0];
  return { locale: allowed.includes(normalized) ? normalized : fallbackLocale, fallbackLocale };
}


/**
 * The opening line handed to the AI engine when a visitor taps /start while
 * the assistant is live — a plain greeting in the visitor's language so the
 * assistant answers naturally instead of parroting the raw command.
 */
export function telegramGreetingPrompt(
  locale: string | null | undefined,
  fallbackLocale?: string | null,
): string {
  const map: Record<string, string> = {
    fa: 'سلام',
    tr: 'Merhaba',
    en: 'Hello',
  };
  return map[(locale || '').toLowerCase()] || map[(fallbackLocale || '').toLowerCase()] || 'Hello';
}

export { escapeHtml };


/**
 * A command screen: the operator-authored copy on top, the inline menu
 * underneath so the next action is always one tap away.
 */
export function renderCommandScreen(
  settings: TelegramSettings,
  command: TelegramCommandKey,
  locale: string | null | undefined,
  fallbackLocale?: string | null,
): { text: string; replyMarkup: Record<string, unknown> } {
  const body = escapeHtml(
    resolveLocalizedMessage(settings, locale, messageKeyForCommand(command), fallbackLocale),
  );
  const menu = buildMainMenu(settings, locale, fallbackLocale);
  return { text: `${body}\n\n${menu.text}`, replyMarkup: menu.replyMarkup };
}


/**
 * The menu command a message is (a slash command, or the label of a reply
 * keyboard button), or null when it is content: one reading for the flow
 * below and for isTelegramMenuInput. Where there is no menu (X), every
 * message is content.
 */
export function menuCommandOf(provider: string, settings: TelegramSettings, text: string): TelegramCommandKey | null {
  if (!channelHasMenu(provider)) return null;
  return commandKeyFromText(text) ?? matchReplyKeyboardCommand(settings, text);
}

/**
 * Whether the message is a menu tap, read before a conversation is chosen:
 * a customer message that raced an inactivity close brings that conversation
 * back (inboundProcessing.ts, migration 286), navigation never does. The same
 * reading as handleTelegramInboundFlow's, so without an installation it is
 * content. Never throws: an installation that cannot be read counts as a
 * tap, so nothing is brought back and the message starts a new conversation,
 * as it did before.
 */
export async function isTelegramMenuInput(
  config: ServerConfig,
  input: Pick<NormalizedInboundMessage, 'provider' | 'workspaceId' | 'text'>,
): Promise<boolean> {
  try {
    const provider = input.provider || 'telegram';
    const installation = await getInstallation(config, input.workspaceId, provider);
    if (!installation) return false;
    return menuCommandOf(provider, parseTelegramSettings(installation.settings), input.text) !== null;
  } catch (err) {
    console.warn('[telegram] menu check failed:', err instanceof Error ? err.message : err);
    return true;
  }
}

/**
 * Resolves the workspace's Telegram settings, answers the slash commands
 * inline, and reports whether `ai_first` (entitlement-gated) is in effect so
 * the caller can decide whether to invoke the AI engine.
 * Never throws — a Telegram-specific hiccup must not break inbound
 * processing for the message itself.
 */
export async function handleTelegramInboundFlow(
  config: ServerConfig,
  input: NormalizedInboundMessage,
  conversationId: string,
): Promise<TelegramInboundFlowResult> {
  const { locale, fallbackLocale } = await resolveTelegramReplyLocale(config, input.senderLanguage);
  try {
    const provider = input.provider || 'telegram';
    const installation = await getInstallation(config, input.workspaceId, provider);
    const parsed = parseTelegramSettings(installation?.settings);
    const { mode } = await resolveTelegramHandlingMode(config, input.workspaceId, parsed.handlingMode, provider);
    // The plugin may remain in ai_first while this particular conversation
    // has already been handed to a human. In that state AI is not a live
    // responder and must not suppress the away notice / offline lock.
    const waitingForHuman = mode === 'ai_first'
      ? await conversationIsWaitingForHuman(config, conversationId)
      : false;
    const aiAllowed = mode === 'ai_first' && !waitingForHuman;
    // Menu visibility follows the RESOLVED mode, not the stored request.
    const settings = { ...parsed, handlingMode: mode };

    const command = menuCommandOf(provider, settings, input.text);
    if (!installation) return { aiAllowed, handled: false, locale, command: null };

    if (!command) {
      // Nobody online and no AI to cover → tell the visitor, instead of
      // leaving the message in a silent void. Resolved BEFORE the department
      // picker so a closed workspace never asks "which team?" first.
      const away = !aiAllowed
        ? await maybeQueueTelegramOfflineScreen(config, {
            workspaceId: input.workspaceId,
            conversationId,
            locale,
            fallbackLocale,
          }).catch(() => false)
        : false;

      // Department routing — a workspace with several chat departments asks the
      // visitor once, on the first real message, so the thread reaches the right
      // team. Skipped while writing is closed (a locked bot must not ask).
      const locked = locksWritingWhenAway(settings, provider);
      if (!aiAllowed && !(away && locked)) {
        const picker = await resolveDepartmentPickerScreen(config, {
          provider,
          settings,
          workspaceId: input.workspaceId,
          conversationId,
          locale,
          fallbackLocale,
        });
        if (picker) {
          await sendTelegramScreen(config, installation.id, input.externalChatId, picker, provider);
        }
      }

      return { aiAllowed, handled: away, locale, command: null };
    }

    // `/start` with a live assistant: the AI greets the visitor itself, so the
    // static welcome screen is skipped entirely. When AI is off (or the thread
    // already belongs to a human) the operator-authored welcome still shows.
    if (command === 'start' && aiAllowed) {
      return {
        aiAllowed,
        handled: false,
        locale,
        command,
        aiPrompt: telegramGreetingPrompt(locale, fallbackLocale),
      };
    }

    let screen: { text: string; replyMarkup: Record<string, unknown> };

    if (!isTelegramMenuEntryEnabled(settings, command) && command !== 'start') {
      // Retired or switched-off command — never a dead end, show the menu.
      screen = buildMainMenu(settings, locale, fallbackLocale);
    } else if (command === 'faq' && isTelegramMenuEntryEnabled(settings, 'faq')) {
      const faq = await listFaqItems(config, input.workspaceId, locale, fallbackLocale).catch(() => []);
      screen = buildFaqList(settings, faq, locale, fallbackLocale, { provider });
    } else if (command === 'guides' && isTelegramMenuEntryEnabled(settings, 'guides')) {
      const articles = await listHelpArticles(config, input.workspaceId, locale, fallbackLocale).catch(() => []);
      screen = buildArticleList(settings, articles, locale, fallbackLocale, { provider });
    } else if (command === 'faq' || command === 'guides') {
      // Switched off in the plugin settings — never a dead end, show the menu.
      screen = buildMainMenu(settings, locale, fallbackLocale);
    } else {
      screen = renderCommandScreen(settings, command, locale, fallbackLocale);
    }

    const sent = await sendTelegramScreen(config, installation.id, input.externalChatId, screen, provider);
    return { aiAllowed, handled: sent, locale, command };

  } catch (err) {
    console.warn('[telegram] inbound flow error:', err instanceof Error ? err.message : err);
    return { aiAllowed: false, handled: false, locale, command: null };
  }


}

/**
 * The part of a callback update (Telegram, Bale; WhatsApp's and Instagram's
 * as toBotUpdate.ts maps them) read below. There, a button that is not one of
 * our menu's never gets this far: it is a message (normalize.ts,
 * pressedButtonAsMessage).
 */
type TelegramCallbackUpdate = {
  callback_query?: {
    id?: string | number;
    data?: unknown;
    from?: { language_code?: string | null; user_ref?: string | null };
    message?: { message_id?: number; chat?: { id?: string | number | null } };
  };
};

/**
 * Inline-button taps. Returns true when the update was a callback query we
 * consumed, so the caller must NOT run it through the message pipeline.
 * Never throws.
 */
export async function handleTelegramCallbackQuery(
  config: ServerConfig,
  ctx: { workspaceId: string; update: TelegramCallbackUpdate; provider?: string },
): Promise<boolean> {
  const query = ctx.update?.callback_query;
  if (!query?.id) return false;

  const chatId = query.message?.chat?.id;
  const messageId = query.message?.message_id;
  const data = typeof query.data === 'string' ? query.data : '';

  try {
    const provider = ctx.provider || 'telegram';
    const installation = await getInstallation(config, ctx.workspaceId, provider);
    if (!installation) return true;
    if (!(await hasPluginSecret(config, installation.id, botProvider(provider).secretKeys.live))) return true;
    const integration = await getIntegrationForInstallation(config, installation.id);
    if (!integration) return true;

    // Acknowledge the tap first so the button stops spinning, then render.
    const actions: ProviderAction[] = [{ kind: 'answer_callback', callbackQueryId: String(query.id) }];
    const flush = () =>
      enqueueProviderActions(config, {
        provider,
        workspaceId: ctx.workspaceId,
        integrationId: integration.id,
        actions,
      });

    if (chatId === undefined || chatId === null || !messageId || !data.startsWith(TELEGRAM_CALLBACK_PREFIX)) {
      await flush();
      return true;
    }

    const parsedSettings = parseTelegramSettings(installation.settings);
    const { mode } = await resolveTelegramHandlingMode(config, ctx.workspaceId, parsedSettings.handlingMode, provider);
    const settings = { ...parsedSettings, handlingMode: mode };
    const { locale, fallbackLocale } = await resolveTelegramReplyLocale(config, query.from?.language_code);

    const payload = data.slice(TELEGRAM_CALLBACK_PREFIX.length);
    let screen: { text: string; replyMarkup: Record<string, unknown> } | null;
    if (payload === 'dept' || payload.startsWith('dept:')) {
      screen = await resolveDepartmentCallback(config, {
        provider,
        settings,
        workspaceId: ctx.workspaceId,
        integrationId: integration.id,
        chatId: String(chatId),
        userRef: query.from?.user_ref,
        payload,
        locale,
        fallbackLocale,
      });
    } else {
      screen = await resolveCallbackScreen(config, { provider, workspaceId: ctx.workspaceId, settings, payload, locale, fallbackLocale });
    }
    if (!screen) {
      await flush();
      return true;
    }
    const view = screen;

    // A persistent reply keyboard cannot be attached to an edited message —
    // those screens are delivered as a fresh message instead. The worker
    // falls back to a fresh message when an old bubble refuses the edit.
    if (view.replyMarkup?.keyboard) {
      actions.push({
        kind: 'send_message',
        chatId,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
      });
    } else {
      actions.push({
        kind: 'edit_message',
        chatId,
        messageId,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
        sendOnEditFailure: true,
      });
    }
    await flush();
    return true;


  } catch (err) {
    console.warn('[telegram] callback error:', err instanceof Error ? err.message : err);
    return true;
  }
}

/** The page a "previous" or "next" button asks for: `faq:p:2`, `kb:p:1`. */
const pageOf = (payload: string): number => Number.parseInt(payload.split(':p:')[1] ?? '', 10) || 0;

/**
 * `tg:dept` (re-open picker), `tg:dept:p:<n>` (its page) and `tg:dept:<id>`
 * (choose department) taps.
 * The conversation is resolved from the channel's chat id so the choice is
 * stored on the very thread the operator sees in the Inbox.
 */
async function resolveDepartmentCallback(
  config: ServerConfig,
  args: {
    provider: string;
    settings: TelegramSettings;
    workspaceId: string;
    integrationId: string;
    chatId: string;
    userRef: string | null | undefined;
    payload: string;
    locale: string;
    fallbackLocale: string;
  },
): Promise<{ text: string; replyMarkup: Record<string, unknown> } | null> {
  if (args.payload === 'dept' || args.payload.startsWith('dept:p:')) {
    return reopenDepartmentPicker(config, {
      settings: args.settings,
      workspaceId: args.workspaceId,
      locale: args.locale,
      fallbackLocale: args.fallbackLocale,
      view: { provider: args.provider, page: pageOf(args.payload) },
    });
  }
  const departmentId = args.payload.slice('dept:'.length);
  if (!departmentId) return null;
  const conversationId = await findTelegramConversationId(config, {
    provider: args.provider,
    workspaceId: args.workspaceId,
    integrationId: args.integrationId,
    chatId: args.chatId,
    userRef: args.userRef,
  });
  return applyDepartmentChoice(config, {
    provider: args.provider,
    settings: args.settings,
    workspaceId: args.workspaceId,
    conversationId,
    departmentId,
    locale: args.locale,
    fallbackLocale: args.fallbackLocale,
  });
}



async function resolveCallbackScreen(
  config: ServerConfig,
  args: {
    provider: string;
    workspaceId: string;
    settings: TelegramSettings;
    payload: string;
    locale: string;
    fallbackLocale: string;
  },
): Promise<{ text: string; replyMarkup: Record<string, unknown> } | null> {
  const { provider, workspaceId, settings, payload, locale, fallbackLocale } = args;
  const view = { provider, page: pageOf(payload) };

  if (payload === 'menu') return buildMainMenu(settings, locale, fallbackLocale);

  if (payload.startsWith('cmd:')) {
    const command = payload.slice(4) as TelegramCommandKey;
    if (!['start', 'new'].includes(command)) return null;
    if (!isTelegramMenuEntryEnabled(settings, command)) {
      return buildMainMenu(settings, locale, fallbackLocale);
    }
    return renderCommandScreen(settings, command, locale, fallbackLocale);
  }

  if (payload === 'faq' || payload.startsWith('faq:')) {
    if (!isTelegramMenuEntryEnabled(settings, 'faq')) return buildMainMenu(settings, locale, fallbackLocale);
    const faq = await listFaqItems(config, workspaceId, locale, fallbackLocale).catch(() => []);
    const asked = payload.startsWith('faq:q:')
      ? faq.findIndex((item) => item.id === payload.slice('faq:q:'.length))
      // A list from when its buttons went by their place in it.
      : Number.parseInt(payload.slice('faq:'.length), 10);
    return asked >= 0
      ? buildFaqAnswer(settings, faq, locale, asked, fallbackLocale, view)
      : buildFaqList(settings, faq, locale, fallbackLocale, view);
  }

  if (payload === 'kb' || payload.startsWith('kb:')) {
    if (!isTelegramMenuEntryEnabled(settings, 'guides')) return buildMainMenu(settings, locale, fallbackLocale);
    const articles = await listHelpArticles(config, workspaceId, locale, fallbackLocale).catch(() => []);
    if (payload.startsWith('kb:a:')) {
      // `kb:a:<id>`, or a page of it: `kb:a:<id>:p:<n>`.
      const [id] = payload.slice('kb:a:'.length).split(':');
      const article = articles.find((item) => item.id === id);
      if (article) return buildArticleView(settings, article, locale, fallbackLocale, pageOf(payload));
    }
    return buildArticleList(settings, articles, locale, fallbackLocale, view);
  }

  return null;
}

/**
 * Queues a bot screen for delivery. Core does NOT talk to Telegram: the
 * Channels Worker picks the action up and performs the socket work.
 */
async function sendTelegramScreen(
  config: ServerConfig,
  installationId: string,
  chatId: string,
  screen: { text: string; replyMarkup: Record<string, unknown> },
  provider = 'telegram',
): Promise<boolean> {
  if (!(await hasPluginSecret(config, installationId, botProvider(provider).secretKeys.live))) {
    console.warn('[telegram] screen not queued: credential missing');
    return false;
  }
  const integration = await getIntegrationForInstallation(config, installationId);
  if (!integration) {
    console.warn('[telegram] screen not queued: integration missing');
    return false;
  }
  const queued = await enqueueProviderActions(config, {
    provider,
    workspaceId: integration.workspace_id,
    integrationId: integration.id,
    actions: [
      {
        kind: 'send_message',
        chatId,
        text: screen.text,
        parseMode: 'HTML',
        replyMarkup: screen.replyMarkup,
        typing: true,
      },
    ],
  });
  if (!queued) console.warn('[telegram] screen not queued: provider action enqueue failed');
  return queued;
}
