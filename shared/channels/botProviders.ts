/**
 * BOT PROVIDER DESCRIPTORS — the single source of truth for every
 * Telegram-compatible messaging channel this platform speaks.
 *
 * PURE module: no I/O, no database, no framework imports. It is imported by
 * Core, by the Channels Gateway (which must stay database-free) and by the
 * Channels Worker alike.
 *
 * Bale (بله) implements the Telegram Bot API surface on its own API root, so
 * one runtime drives both providers. Everything that genuinely differs
 * between them lives in this table and NOWHERE else — never branch on a
 * provider id in feature code, read the capability flag instead.
 */

import { attributesOf, replaceStartTags, replaceTags, stripTags } from '../markupScan.js';

export const BOT_PROVIDER_IDS = ['telegram', 'bale', 'whatsapp', 'instagram', 'x'] as const;
export type BotProviderId = (typeof BOT_PROVIDER_IDS)[number];

/**
 * Wire protocol a provider speaks. Everything Core produces is protocol
 * neutral (text + a keyboard description); the Worker translates it into the
 * dialect right before the socket, so no feature code ever branches on ids.
 */
export type BotApiDialect = 'telegram-bot' | 'whatsapp-cloud' | 'instagram-graph' | 'x-dm';

/** Markup a provider actually renders in a chat bubble. */
export type BotTextFormat = 'html' | 'whatsapp' | 'plain';

/**
 * The longest text one message carries, as the provider counts it. A longer
 * one goes out in parts (`channels/providers/replyParts.ts`).
 */
export type BotTextLimit = {
  size: number;
  unit: 'chars' | 'utf8-bytes';
  /** The limit of a message that carries buttons, where it is lower. */
  sizeWithButtons?: number;
};

export type BotProviderDescriptor = {
  id: BotProviderId;
  label: string;
  /** Wire protocol; selects the Worker-side client implementation. */
  dialect: BotApiDialect;
  /** Bot API root; the token is appended as `/bot<token>/<method>`. */
  apiRoot: string;
  /** Accepted shape of a bot credential. */
  tokenPattern: RegExp;
  /**
   * Header the provider echoes back with the registered webhook secret.
   * `null` means the provider has no secret-token mechanism, in which case
   * authenticity rests on the unguessable 192-bit public integration id in
   * the webhook path (and the header is verified only when present).
   */
  webhookSecretHeader: string | null;
  /** Whether `setWebhook` accepts a `secret_token` parameter. */
  supportsSecretToken: boolean;
  /** `setWebhook` accepts an `allowed_updates` filter. */
  supportsAllowedUpdates: boolean;
  /** `setMyName` / `setMyDescription` / `setMyShortDescription` exist. */
  supportsBotProfile: boolean;
  /** `setMyCommands` exists (native "Menu" button next to the input). */
  supportsCommands: boolean;
  /** `sendChatAction` exists (native "typing…" bubble). */
  supportsChatAction: boolean;
  /** `getUserProfilePhotos` exists (contact avatar enrichment). */
  supportsUserProfilePhotos: boolean;
  /**
   * A message says who wrote it. Instagram's carries an id only: the Channels
   * Worker asks for the name along with the photo.
   */
  messagesNameSender: boolean;
  /**
   * `parse_mode: 'HTML'` is honoured. Bale ignores it and shows the raw tags,
   * so text destined for it must be flattened to plain text first.
   */
  supportsHtmlFormatting: boolean;
  /** Markup dialect the provider renders. */
  textFormat: BotTextFormat;
  textLimit: BotTextLimit;
  /**
   * The platform can register the webhook itself (`setWebhook`). WhatsApp
   * Cloud webhooks are configured once in the Meta app dashboard, so the UI
   * must instead SHOW the callback URL and verify token to the operator.
   */
  supportsWebhookRegistration: boolean;
  /** Inline/reply keyboards vs. WhatsApp interactive buttons + list rows. */
  keyboardStyle: 'telegram' | 'whatsapp-interactive' | 'instagram-quick-reply' | 'none';
  /** Max buttons a single screen may carry (WhatsApp caps hard). */
  maxButtonsPerScreen: number;
  /** Credential shape accepted by the connect endpoint; `x_dm` is connected on X's own sign-in page instead. */
  credentialKind: 'bot_token' | 'whatsapp_cloud' | 'instagram_graph' | 'x_dm';
  /** Plan channel entitlement key in the capability registry. */
  planChannelKey: string;
  /**
   * Encrypted credential slots in `plugin_secrets`. `registrationPin` holds
   * the six digits a number is registered with, only while a connect runs.
   * `signIn` holds a sign-in on the provider's own page until it is finished
   * (server/services/channels/x/signIn.ts).
   */
  secretKeys: { live: string; pending: string; previous: string; registrationPin?: string; signIn?: string };
  /**
   * The provider is asked for new messages (the Channels Worker's
   * self-rescheduling `x_poll_dm_events` job) instead of calling us, so there
   * is no callback address to register, show or check.
   */
  supportsPolling?: boolean;
  /**
   * What is not a picture goes out as a link in the text, which the customer
   * opens when they like. Elsewhere only the provider fetches our address of
   * a file, at once.
   */
  sendsFilesAsLinks?: boolean;
};

function secretKeys(provider: BotProviderId) {
  return {
    live: `${provider}_bot_token`,
    pending: `${provider}_bot_token_pending`,
    previous: `${provider}_bot_token_previous`,
  };
}

const DESCRIPTORS: Record<BotProviderId, BotProviderDescriptor> = {
  telegram: {
    id: 'telegram',
    label: 'Telegram',
    dialect: 'telegram-bot',
    apiRoot: 'https://api.telegram.org',
    tokenPattern: /^\d{6,}:[A-Za-z0-9_-]{20,}$/,
    webhookSecretHeader: 'X-Telegram-Bot-Api-Secret-Token',
    supportsSecretToken: true,
    supportsAllowedUpdates: true,
    supportsBotProfile: true,
    supportsCommands: true,
    supportsChatAction: true,
    supportsUserProfilePhotos: true,
    messagesNameSender: true,
    supportsHtmlFormatting: true,
    textFormat: 'html',
    textLimit: { size: 4096, unit: 'chars' },
    supportsWebhookRegistration: true,
    keyboardStyle: 'telegram',
    maxButtonsPerScreen: 20,
    credentialKind: 'bot_token',
    planChannelKey: 'telegram',
    secretKeys: secretKeys('telegram'),
  },
  bale: {
    id: 'bale',
    label: 'Bale',
    dialect: 'telegram-bot',
    apiRoot: 'https://tapi.bale.ai',
    // Bale issues Telegram-shaped tokens (`<bot_id>:<secret>`).
    tokenPattern: /^\d{6,}:[A-Za-z0-9_-]{20,}$/,
    webhookSecretHeader: null,
    supportsSecretToken: false,
    supportsAllowedUpdates: false,
    supportsBotProfile: false,
    supportsCommands: true,
    supportsChatAction: true,
    supportsUserProfilePhotos: true,
    messagesNameSender: true,
    supportsHtmlFormatting: false,
    textFormat: 'plain',
    textLimit: { size: 4096, unit: 'chars' },
    supportsWebhookRegistration: true,
    keyboardStyle: 'telegram',
    maxButtonsPerScreen: 20,
    credentialKind: 'bot_token',
    planChannelKey: 'bale',
    secretKeys: secretKeys('bale'),
  },
  whatsapp: {
    id: 'whatsapp',
    label: 'WhatsApp',
    dialect: 'whatsapp-cloud',
    // Meta Graph API. The credential is a JSON envelope (phone number id +
    // permanent access token), so the token pattern below matches JSON.
    apiRoot: 'https://graph.facebook.com',
    tokenPattern: /^\{[\s\S]*"access_token"[\s\S]*\}$/,
    // Meta signs the body with the app secret (X-Hub-Signature-256), which
    // the credential-free Gateway cannot verify: it forwards the raw body and
    // header to Core, which verifies them whenever an app secret is
    // configured (credential `app_secret` or META_APP_SECRET — see
    // server/services/channels/metaSignature.ts). Without one, authenticity
    // rests on the unguessable 192-bit public integration id in the path.
    webhookSecretHeader: null,
    supportsSecretToken: false,
    supportsAllowedUpdates: false,
    supportsBotProfile: true,
    supportsCommands: false,
    supportsChatAction: true,
    supportsUserProfilePhotos: false,
    messagesNameSender: true,
    supportsHtmlFormatting: false,
    textFormat: 'whatsapp',
    textLimit: { size: 4096, unit: 'chars', sizeWithButtons: 1024 },
    supportsWebhookRegistration: false,
    keyboardStyle: 'whatsapp-interactive',
    // Cloud API: 3 reply buttons, or 10 rows in a single list section.
    maxButtonsPerScreen: 10,
    credentialKind: 'whatsapp_cloud',
    planChannelKey: 'whatsapp',
    secretKeys: { ...secretKeys('whatsapp'), registrationPin: 'whatsapp_register_pin' },
  },
  instagram: {
    id: 'instagram',
    label: 'Instagram',
    // Instagram Messaging rides the Meta Messenger Platform: the same Graph
    // host, a different endpoint shape (`recipient`/`message`) and quick
    // replies instead of inline keyboards.
    dialect: 'instagram-graph',
    apiRoot: 'https://graph.facebook.com',
    // Credential envelope: { ig_account_id, access_token, page_id? }.
    tokenPattern: /^\{[\s\S]*"access_token"[\s\S]*\}$/,
    // Meta signs the body with the app secret (X-Hub-Signature-256); Core
    // verifies it (raw body forwarded by the Gateway) whenever an app secret
    // is configured — see server/services/channels/metaSignature.ts.
    webhookSecretHeader: null,
    supportsSecretToken: false,
    supportsAllowedUpdates: false,
    // The IG professional account name/bio are edited in the Instagram app,
    // never through the messaging API.
    supportsBotProfile: false,
    supportsCommands: false,
    // `sender_action: typing_on` exists on the Messenger Platform.
    supportsChatAction: true,
    // `GET /{igsid}?fields=profile_pic` returns the contact avatar.
    supportsUserProfilePhotos: true,
    messagesNameSender: false,
    supportsHtmlFormatting: false,
    textFormat: 'plain',
    textLimit: { size: 1000, unit: 'utf8-bytes' },
    // Webhooks are subscribed once in the Meta app dashboard.
    supportsWebhookRegistration: false,
    keyboardStyle: 'instagram-quick-reply',
    // Messenger Platform caps quick replies at 13 per message.
    maxButtonsPerScreen: 13,
    credentialKind: 'instagram_graph',
    planChannelKey: 'instagram',
    secretKeys: secretKeys('instagram'),
  },
  x: {
    id: 'x',
    label: 'X (Twitter)',
    // X's ordinary Direct Messages, API v2. The encrypted ones (X Chat) have
    // endpoints of their own and never come through these.
    dialect: 'x-dm',
    apiRoot: 'https://api.x.com',
    // Credential envelope: shared/channels/xCredential.ts. OAuth 2.0 tokens of
    // the workspace's own X app; or, of older connections, four OAuth 1.0a keys.
    tokenPattern: /^\{[\s\S]*"access_token"[\s\S]*\}$/,
    webhookSecretHeader: null,
    supportsSecretToken: false,
    supportsAllowedUpdates: false,
    // Display name/bio are edited in the X app, never through this API.
    supportsBotProfile: false,
    supportsCommands: false,
    // No typing-indicator endpoint on the DM API.
    supportsChatAction: false,
    // `GET /2/users/:id?user.fields=profile_image_url` returns an avatar URL.
    supportsUserProfilePhotos: true,
    messagesNameSender: true,
    supportsHtmlFormatting: false,
    textFormat: 'plain',
    textLimit: { size: 10_000, unit: 'chars' },
    supportsWebhookRegistration: false,
    // No quick replies / buttons on the DM API — plain text only.
    keyboardStyle: 'none',
    maxButtonsPerScreen: 0,
    credentialKind: 'x_dm',
    planChannelKey: 'x',
    secretKeys: { ...secretKeys('x'), signIn: 'x_sign_in' },
    supportsPolling: true,
    sendsFilesAsLinks: true,
  },
};

export function isBotProvider(value: unknown): value is BotProviderId {
  return typeof value === 'string' && (BOT_PROVIDER_IDS as readonly string[]).includes(value);
}

/** Descriptor lookup. Unknown providers are a programming error. */
export function botProvider(provider: string): BotProviderDescriptor {
  const descriptor = DESCRIPTORS[provider as BotProviderId];
  if (!descriptor) throw new Error(`unknown bot provider: ${provider}`);
  return descriptor;
}

/** Descriptor lookup that tolerates unknown ids (returns null). */
export function findBotProvider(provider: string): BotProviderDescriptor | null {
  return DESCRIPTORS[provider as BotProviderId] ?? null;
}

export const BOT_PROVIDERS: readonly BotProviderDescriptor[] = Object.freeze(
  BOT_PROVIDER_IDS.map((id) => DESCRIPTORS[id]),
);

/**
 * Whether the owner enters our callback address in the provider's own
 * dashboard (WhatsApp, Instagram). A valid credential proves nothing about
 * that step.
 */
export function hasManualWebhook(provider: string): boolean {
  const descriptor = findBotProvider(provider);
  return !!descriptor && !descriptor.supportsWebhookRegistration && !descriptor.supportsPolling;
}

/** Decodes the handful of entities our own HTML escaping and the article editor can produce. */
export function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Bot-API HTML → readable plain text (line breaks and bullets preserved). A
 * link's address follows its text, unless `links` is off.
 */
export function botHtmlToPlainText(html: string, { links = true }: { links?: boolean } = {}): string {
  const lines = html
    .replace(/<br\s*\/?>(\s*<\/br>)?/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n');
  const items = replaceStartTags(lines, 'li', '• ');
  return decodeEntities(stripTags(links ? writeOutLinks(items) : items, ''))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function writeOutLinks(html: string): string {
  let href = '';
  return replaceTags(html, ({ name, attrs, closing }) => {
    if (name !== 'a') return closing ? `</${name}${attrs}>` : `<${name}${attrs}>`;
    const written = closing && href ? ` (${href.replace(/&/g, '&amp;').replace(/</g, '&lt;')})` : '';
    href = closing ? '' : attributesOf(attrs).get('href') ?? '';
    return written;
  });
}

/**
 * Bot-API HTML → WhatsApp markup (`*bold*`, `_italic_`, `~strike~`).
 * WhatsApp renders no tags at all, but it does render its own light markup,
 * so headings stay visually distinct instead of collapsing into flat text.
 */
export function botHtmlToWhatsAppText(html: string): string {
  const marked = html
    .replace(/<\s*(b|strong)\s*>/gi, '*')
    .replace(/<\s*\/\s*(b|strong)\s*>/gi, '*')
    .replace(/<\s*(i|em)\s*>/gi, '_')
    .replace(/<\s*\/\s*(i|em)\s*>/gi, '_')
    .replace(/<\s*(s|del)\s*>/gi, '~')
    .replace(/<\s*\/\s*(s|del)\s*>/gi, '~')
    .replace(/<\s*code\s*>/gi, '`')
    .replace(/<\s*\/\s*code\s*>/gi, '`');
  return botHtmlToPlainText(marked);
}

/**
 * Adapts generated bot copy to what the target provider can actually render.
 * Providers without HTML support receive flattened text and no `parse_mode`,
 * so tags never leak into the chat.
 */
export function renderBotText<T extends string | undefined>(
  providerId: string,
  text: string,
  parseMode: T,
): { text: string; parseMode: T | undefined } {
  const descriptor = findBotProvider(providerId);
  if (parseMode !== 'HTML' || descriptor?.supportsHtmlFormatting !== false) {
    return { text, parseMode };
  }
  const flattened =
    descriptor?.textFormat === 'whatsapp' ? botHtmlToWhatsAppText(text) : botHtmlToPlainText(text);
  return { text: flattened, parseMode: undefined };
}
