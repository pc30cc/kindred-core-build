/**
 * PROVIDER OPERATION EXECUTOR — Channels Worker side.
 *
 * This file is the ONLY place a Telegram socket is opened for lifecycle work.
 * It runs on the unrestricted network; Core (which may be in a restricted
 * network) never calls a provider itself. The worker executes, then reports
 * FACTS to Core, which owns every canonical write.
 *
 * Invariants:
 * - the bot token is decrypted here and never leaves this process: not into a
 *   job payload, not into Core, not into a log line;
 * - ownership is decided by Core (`/connect-preflight`) BEFORE the first
 *   provider mutation, so a losing workspace never touches the bot;
 * - when Core cannot commit a connect, the worker performs the provider-side
 *   rollback (delete the new webhook, restore the previous bot's webhook),
 *   because only the worker has a socket.
 */

import {
  TelegramApiError,
  redactToken,
  type BotCredential,
} from '../../channels/providers/telegram/client.js';
import { botApiFor, type BotApi } from './botApi.js';
import { botHtmlToPlainText, botProvider, renderBotText, type BotProviderDescriptor } from '../../shared/channels/botProviders.js';
import { splitScreenText } from './outboundText.js';

/**
 * What a credential is read for. A disconnected channel's is read by its own
 * lifecycle only: a connect reads the one it staged, whatever the channel's
 * state, and a disconnect the live one, unless the channel has been connected
 * again since (it is the new connection's then).
 */
export type CredentialUse = 'traffic' | 'connect' | 'disconnect';

/** Legacy Telegram slot names, kept for callers that predate multi-provider. */
export const TOKEN_KEY = 'telegram_bot_token';
export const TOKEN_PENDING_KEY = 'telegram_bot_token_pending';

/**
 * Resolves a credential AND the API root it belongs to.
 *
 * Every provider call in this file goes through here, which is what makes the
 * same executor drive Telegram and Bale without a single `if (provider ===)`
 * in the operation bodies.
 */
async function credential(
  ctx: OperationContext,
  provider: BotProviderDescriptor,
  integrationId: string,
  use: CredentialUse = 'traffic',
): Promise<BotCredential> {
  const secretKey = use === 'connect' ? provider.secretKeys.pending : provider.secretKeys.live;
  const token = await ctx.resolveToken(integrationId, secretKey, use);
  return { token, apiRoot: provider.apiRoot };
}

function descriptorFor(operation: { provider: string }): BotProviderDescriptor {
  try {
    return botProvider(operation.provider);
  } catch {
    throw new PermanentOperationError('unsupported_provider', `unsupported provider: ${operation.provider}`);
  }
}

export type ProviderOperationRecord = {
  id: string;
  provider: string;
  operation: string;
  workspace_id: string;
  integration_id: string | null;
  installation_id: string | null;
  status?: string;
  request: Record<string, unknown>;
};

export type OperationContext = {
  /** Authenticated JSON POST to Core. Throws on non-2xx. */
  corePost: (path: string, body: unknown) => Promise<unknown>;
  /** Authenticated GET to Core. Throws on non-2xx. */
  coreGet: (path: string) => Promise<unknown>;
  /** Streams raw provider bytes to Core over the internal boundary. */
  coreUpload: (path: string, bytes: Uint8Array, contentType: string) => Promise<unknown>;
  /** Decrypts a credential for an integration. Never leaves the worker. */
  resolveToken: (integrationId: string, secretKey: string, use?: CredentialUse) => Promise<string>;
};

export class PermanentOperationError extends Error {
  readonly permanent = true;
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'PermanentOperationError';
  }
}

function fail(err: unknown): { code: string; message: string } {
  if (err instanceof TelegramApiError) {
    return {
      code: `bot_api_${err.httpStatus ?? 'error'}`,
      message: redactToken(err.message).slice(0, 500),
    };
  }
  return {
    code: 'provider_operation_failed',
    message: redactToken(err instanceof Error ? err.message : String(err)).slice(0, 500),
  };
}

/** Whether what failed (the provider, Core, the way to either) may work when asked again. */
function mayPass(err: unknown): boolean {
  if (err instanceof TelegramApiError) return err.retryable;
  const { permanent, status } = (err ?? {}) as { permanent?: unknown; status?: unknown };
  if (permanent === true) return false;
  return typeof status !== 'number' || status >= 500 || status === 429 || status === 408;
}

/** The run of the job behind an operation. */
export type OperationRun = {
  /** No attempt is left after this one. */
  lastAttempt?: boolean;
  /** What earlier attempts of the job got done, kept on its row. */
  progress?: { read: () => unknown; save: (done: unknown) => Promise<void> };
};

/**
 * Runs one operation end to end and reports the outcome to Core.
 *
 * Returns nothing: any error that should cost the job a retry is rethrown, and
 * anything conclusive is already reported to Core. With no attempt left after
 * this one (`lastAttempt`), every error is conclusive.
 */
export async function executeProviderOperation(
  ctx: OperationContext,
  operationId: string,
  { lastAttempt = false, progress }: OperationRun = {},
): Promise<void> {
  const { operation } = (await ctx.coreGet(`/internal/channels/operations/${operationId}`)) as {
    operation: ProviderOperationRecord;
  };
  if (!operation) throw new PermanentOperationError('unknown_operation', 'operation not found');
  // Already reported, or closed by Core: its outcome stands, and another run
  // would only change the provider behind it.
  if (operation.status === 'succeeded' || operation.status === 'failed') return;

  switch (operation.operation) {
    case 'connect':
      return runConnect(ctx, operation);
    case 'disconnect':
      return runDisconnect(ctx, operation, lastAttempt);
    case 'webhook_repair':
      return runWebhookRepair(ctx, operation);
    case 'diagnostics':
      return runDiagnostics(ctx, operation);
    case 'profile_sync':
      return runProfileSync(ctx, operation);
    case 'media_fetch':
      return runMediaFetch(ctx, operation, lastAttempt, progress);
    case 'avatar_fetch':
      return runAvatarFetch(ctx, operation);
    default:
      throw new PermanentOperationError(
        'unsupported_operation',
        `unsupported provider operation: ${operation.operation}`,
      );
  }
}

function requireIntegration(operation: ProviderOperationRecord): string {
  if (!operation.integration_id) {
    throw new PermanentOperationError('no_integration', 'operation has no integration');
  }
  return operation.integration_id;
}

/** What Core answers to a report: `rollback` when it could not commit a connect. */
type OperationReceipt = { ok?: boolean; rollback?: boolean };

async function report(
  ctx: OperationContext,
  operation: ProviderOperationRecord,
  body: Record<string, unknown>,
): Promise<OperationReceipt | null> {
  return ctx.corePost('/internal/channels/operation-result', {
    operation_id: operation.id,
    ...body,
  }) as Promise<OperationReceipt | null>;
}

// ── connect ───────────────────────────────────────────────────────────

/** The webhook contract of a connect, and what the channel had before it. */
type ConnectPreflight = {
  webhook_url: string;
  secret_token: string;
  has_previous_token: boolean;
  open_disconnect_id?: string | null;
};

async function runConnect(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  // The staged credential — the live one is untouched until Core promotes it.
  const token = await credential(ctx, provider, integrationId, 'connect');

  let identity;
  try {
    identity = await api.getMe(token);
  } catch (err) {
    const { code, message } = fail(err);
    await report(ctx, operation, { status: 'failed', error_code: 'invalid_token', error_message: message || code });
    return;
  }

  // Ownership is decided by the DATABASE before ANY provider mutation.
  // An error is Core's rejection (duplicate_bot etc.), already recorded:
  // nothing was changed on the provider, so there is nothing to roll back.
  const preflight = (await ctx.corePost('/internal/channels/connect-preflight', {
    operation_id: operation.id,
    bot_id: identity.id,
  })) as ConnectPreflight;

  // The disconnect asked for before this connect, when it has not run yet: it
  // needs the credential this one replaces, and run later it would undo the
  // webhook set below. While it cannot be done the connect fails: the old bot
  // would post to the channel of the new one.
  if (preflight.open_disconnect_id) await executeProviderOperation(ctx, preflight.open_disconnect_id);

  // WhatsApp Cloud webhooks live in the Meta app dashboard: there is nothing
  // for the platform to register or verify, so the whole webhook handshake is
  // skipped and the connect succeeds on a validated credential alone.
  const managesWebhook = provider.supportsWebhookRegistration;

  try {
    if (managesWebhook) {
      await api.setWebhook(
        token,
        preflight.webhook_url,
        provider.supportsSecretToken ? preflight.secret_token : null,
        provider.supportsAllowedUpdates ? undefined : null,
      );
    }
  } catch (err) {
    const { message } = fail(err);
    await report(ctx, operation, {
      status: 'failed',
      error_code: 'set_webhook_failed',
      error_message: message,
    });
    await restorePreviousWebhook(ctx, operation, preflight);
    return;
  }

  // The provider CONFIRMS the exact URL — never trust the write alone.
  try {
    const info = managesWebhook ? await api.getWebhookInfo(token) : { url: preflight.webhook_url };
    if (info.url !== preflight.webhook_url) {
      await report(ctx, operation, {
        status: 'failed',
        error_code: 'webhook_url_mismatch',
        error_message: `${provider.label} reports a different webhook URL`,
      });
      await api.deleteWebhook(token).catch(() => {});
      await restorePreviousWebhook(ctx, operation, preflight);
      return;
    }
  } catch (err) {
    const { message } = fail(err);
    await report(ctx, operation, {
      status: 'failed',
      error_code: 'webhook_verify_failed',
      error_message: message,
    });
    await api.deleteWebhook(token).catch(() => {});
    await restorePreviousWebhook(ctx, operation, preflight);
    return;
  }

  const outcome = await report(ctx, operation, {
    status: 'succeeded',
    result: {
      bot_id: identity.id,
      username: identity.username ?? null,
      first_name: identity.firstName ?? null,
      webhook_url: preflight.webhook_url,
    },
  });

  // Core could not commit: undo the provider-side change we just made.
  if (outcome && outcome.ok === false && outcome.rollback) {
    await api.deleteWebhook(token).catch(() => {});
    await restorePreviousWebhook(ctx, operation, preflight);
  }
}

/**
 * Re-registers the webhook of the credential that is still live, so a failed
 * replacement leaves the working bot exactly as it was.
 */
async function restorePreviousWebhook(
  ctx: OperationContext,
  operation: ProviderOperationRecord,
  preflight: ConnectPreflight,
): Promise<void> {
  if (!preflight.has_previous_token || !operation.integration_id) return;
  const provider = descriptorFor(operation);
  if (!provider.supportsWebhookRegistration) return;
  const api = botApiFor(provider);
  try {
    const liveToken = await credential(ctx, provider, operation.integration_id);
    await api.setWebhook(
      liveToken,
      preflight.webhook_url,
      provider.supportsSecretToken ? preflight.secret_token : null,
      provider.supportsAllowedUpdates ? undefined : null,
    );
  } catch (err) {
    console.warn('[channels-worker] previous webhook restore failed:', fail(err).message);
  }
}

// ── disconnect / repair / diagnostics ─────────────────────────────────

async function runDisconnect(ctx: OperationContext, operation: ProviderOperationRecord, lastAttempt: boolean): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  let removed = false;
  let error: { code: string; message: string } | null = null;
  try {
    const token = await credential(ctx, provider, integrationId, 'disconnect');
    if (provider.supportsWebhookRegistration) await api.deleteWebhook(token);
    removed = true;
  } catch (err) {
    // The credential is the only way to remove the webhook, and the report
    // below destroys it: a fault that may pass is tried again first.
    if (!lastAttempt && mayPass(err)) throw err;
    error = fail(err);
  }
  // Always report: Core must destroy the credential either way.
  await report(ctx, operation, {
    status: 'succeeded',
    result: {
      webhook_removed: removed,
      error_code: error?.code ?? null,
      error_message: error?.message ?? null,
    },
  });
}

async function runWebhookRepair(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  const token = await credential(ctx, provider, integrationId);
  if (!provider.supportsWebhookRegistration) {
    // Nothing to repair: the callback URL is owned by the provider dashboard.
    await report(ctx, operation, { status: 'succeeded', result: { repaired: false, managed_externally: true } });
    return;
  }
  // Core owns the ingress contract. Repair/reconnect targets an ALREADY-OWNED
  // bot, so it must use the ownership-free contract endpoint — running the
  // connect preflight here would re-claim the account of a healthy
  // integration and reject on the bot-replacement rule.
  const contract = (await ctx
    .corePost('/internal/channels/webhook-contract', { operation_id: operation.id })
    .catch(() => null)) as { webhook_url?: string; secret_token?: string } | null;

  const target = contract?.webhook_url ?? String(operation.request?.webhook_url ?? '');
  const secret = contract?.secret_token ?? String(operation.request?.secret_token ?? '');
  if (!target || !secret) {
    await report(ctx, operation, {
      status: 'failed',
      error_code: 'ingress_unavailable',
      error_message: 'Core did not provide the webhook contract',
    });
    return;
  }


  try {
    await api.setWebhook(
      token,
      target,
      provider.supportsSecretToken ? secret : null,
      provider.supportsAllowedUpdates ? undefined : null,
    );
    const info = await api.getWebhookInfo(token);
    if (info.url !== target) throw new Error(`${provider.label} reports a different webhook URL`);
    await report(ctx, operation, { status: 'succeeded', result: { repaired: true, webhook_url: target } });
  } catch (err) {
    const { code, message } = fail(err);
    await report(ctx, operation, { status: 'failed', error_code: code, error_message: message });
  }
}

async function runDiagnostics(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const descriptor = descriptorFor(operation);
  const api = botApiFor(descriptor);
  try {
    const token = await credential(ctx, descriptor, integrationId);
    const info = descriptor.supportsWebhookRegistration
      ? await api.getWebhookInfo(token)
      : { url: '', pending_update_count: 0, last_error_message: undefined, last_error_date: undefined };
    await report(ctx, operation, {
      status: 'succeeded',
      result: {
        webhook_url: info.url || null,
        pending_update_count: info.pending_update_count ?? 0,
        last_error_message: info.last_error_message ? redactToken(info.last_error_message) : null,
        last_error_at: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
      },
    });
  } catch (err) {
    const { code, message } = fail(err);
    await report(ctx, operation, { status: 'failed', error_code: code, error_message: message });
  }
}

/** The bot's public profile as Core asks for it. */
type BotProfile = {
  name?: string | null;
  short_description?: string | null;
  description?: string | null;
  commands?: Array<{ command: string; description: string }>;
};

async function runProfileSync(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  const token = await credential(ctx, provider, integrationId);
  const profile = (operation.request?.profile ?? {}) as BotProfile;
  const applied: string[] = [];
  // Providers without a bot-profile API (Bale) silently skip those fields
  // instead of failing the whole sync — commands still apply.
  const canProfile = provider.supportsBotProfile;

  try {
    if (profile.name && canProfile) {
      await api.setMyName(token, String(profile.name));
      applied.push('name');
    }
    if (profile.short_description && canProfile) {
      await api.setMyShortDescription(token, String(profile.short_description));
      applied.push('short_description');
    }
    if (profile.description && canProfile) {
      await api.setMyDescription(token, String(profile.description));
      applied.push('description');
    }
    if (Array.isArray(profile.commands) && provider.supportsCommands) {
      await api.setMyCommands(token, profile.commands);
      applied.push('commands');
    }
  } catch (err) {
    const { code, message } = fail(err);
    await report(ctx, operation, { status: 'failed', error_code: code, error_message: message });
    return;
  }

  await report(ctx, operation, {
    status: 'succeeded',
    result: { applied, name: profile.name ?? null },
  });
}

// ── media ─────────────────────────────────────────────────────────────

/** A file of the customer's message, and what became of it. */
type RequestedFile = { file_id?: string; kind?: string; file_name?: string | null; mime_type?: string | null };
type FileOutcome = { fileId: string; kind: string; status: string; error?: string; limitMb?: number };

async function runMediaFetch(
  ctx: OperationContext,
  operation: ProviderOperationRecord,
  lastAttempt: boolean,
  progress: OperationRun['progress'],
): Promise<void> {
  const integrationId = requireIntegration(operation);
  const descriptor = descriptorFor(operation);
  const api = botApiFor(descriptor);
  const token = await credential(ctx, descriptor, integrationId);
  const request = (operation.request ?? {}) as { max_bytes?: number; attachments?: RequestedFile[] };
  const maxBytes = Number(request.max_bytes ?? 25 * 1024 * 1024);
  const attachments: RequestedFile[] = Array.isArray(request.attachments) ? request.attachments : [];
  // A file that is stored, or cannot be had, is settled: a later attempt of
  // the job goes on with the others only.
  const saved = progress?.read();
  const outcomes: FileOutcome[] = Array.isArray(saved) ? [...saved] : [];
  let unsettled: unknown = null;

  for (const attachment of attachments) {
    const fileId = String(attachment?.file_id ?? '');
    const kind = String(attachment?.kind ?? 'document');
    if (!fileId || outcomes.some((outcome) => outcome?.fileId === fileId)) continue;
    try {
      const meta = await api.getFile(token, fileId);
      if (meta.file_size && meta.file_size > maxBytes) throw new PermanentOperationError('file_too_large', 'file_too_large');
      const bytes = await api.downloadFile(token, meta.file_path, maxBytes);

      // Core validates and persists; only bot-agnostic metadata crosses.
      const query = new URLSearchParams({
        operation_id: operation.id,
        file_id: fileId,
        kind,
        file_path: meta.file_path,
      });
      if (attachment?.file_name) query.set('file_name', String(attachment.file_name));
      if (attachment?.mime_type) query.set('mime_type', String(attachment.mime_type));

      const response = (await ctx.coreUpload(
        `/internal/channels/media-ingest?${query.toString()}`,
        bytes,
        'application/octet-stream',
      )) as { outcome?: FileOutcome } | null;
      outcomes.push(response?.outcome ?? { fileId, kind, status: 'stored' });
    } catch (err) {
      // A Core that is being replaced costs no attempt, so the last one waits
      // for it as well.
      if ((err as { infrastructure?: unknown } | null | undefined)?.infrastructure === true) throw err;
      if (!lastAttempt && mayPass(err)) {
        unsettled ??= err;
        continue;
      }
      const tooLarge = err instanceof PermanentOperationError
        ? err.code === 'file_too_large'
        : err instanceof TelegramApiError && err.httpStatus === 413;
      outcomes.push({
        fileId, kind, status: 'failed',
        ...(tooLarge ? { error: 'file_too_large', limitMb: Math.floor(maxBytes / (1024 * 1024)) } : { error: fail(err).message.slice(0, 200) }),
      });
    }
    await progress?.save(outcomes);
  }
  if (unsettled) throw unsettled;

  await report(ctx, operation, { status: 'succeeded', result: { outcomes } });
}

/** What the channel says of this person: their photo and, where its messages carry none, their name. */
type Profile = { photoFileId: string | null; named: { profile?: { name: string | null; username: string | null } } };

/**
 * A profile the channel does not give (the person's own settings, an account
 * that is gone) is a person without a photo or a name. A lookup that was not
 * answered (the way there, the provider's 5xx and limits, a token that ran
 * out) says nothing about them: it is thrown, and Core asks again later.
 */
async function lookUpProfile(api: BotApi, token: BotCredential, userId: string): Promise<Profile> {
  try {
    if (!api.getUserProfile) return { photoFileId: await api.getUserProfilePhotoFileId(token, userId), named: {} };
    const { photoFileId, name, username } = await api.getUserProfile(token, userId);
    return { photoFileId, named: { profile: { name, username } } };
  } catch (err) {
    // 190: the Graph API's code of an access token that is no longer valid.
    const refused = err instanceof TelegramApiError && !err.retryable && err.httpStatus !== 401 && err.errorCode !== 190;
    if (!refused) throw err;
    return { photoFileId: null, named: {} };
  }
}

async function runAvatarFetch(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  const token = await credential(ctx, provider, integrationId);
  const request = (operation.request ?? {}) as {
    telegram_user_id?: string | number;
    bot_user_id?: string | number;
    max_bytes?: number;
  };
  const userId = String(request.telegram_user_id ?? request.bot_user_id ?? '');
  const maxBytes = Number(request.max_bytes ?? 2 * 1024 * 1024);

  // Told with every outcome: a photo that fails does not cost the name.
  let named: Profile['named'] = {};
  try {
    let fileId: string | null = null;
    if (userId && provider.supportsUserProfilePhotos) {
      ({ photoFileId: fileId, named } = await lookUpProfile(api, token, userId));
    }
    if (!fileId) {
      await report(ctx, operation, { status: 'succeeded', result: { no_photo: true, ...named } });
      return;
    }
    const meta = await api.getFile(token, fileId);
    if (meta.file_size && meta.file_size > maxBytes) {
      await report(ctx, operation, { status: 'succeeded', result: { no_photo: true, ...named } });
      return;
    }
    const bytes = await api.downloadFile(token, meta.file_path, maxBytes);
    const query = new URLSearchParams({
      operation_id: operation.id,
      kind: 'avatar',
      file_key_hint: `${userId}-${fileId.slice(-12)}`,
    });
    await ctx.coreUpload(`/internal/channels/media-ingest?${query.toString()}`, bytes, 'image/jpeg');
    await report(ctx, operation, { status: 'succeeded', result: { stored: true, ...named } });
  } catch (err) {
    const { code, message } = fail(err);
    await report(ctx, operation, { status: 'failed', error_code: code, error_message: message, result: named });
  }
}

// ── bot UI actions (menus, edits, callback acks) ──────────────────────

/** The buttons of a keyboard, inline or below the input. */
function hasButtons(replyMarkup: unknown): boolean {
  const markup = (replyMarkup ?? {}) as { inline_keyboard?: unknown; keyboard?: unknown };
  return [markup.inline_keyboard, markup.keyboard].some((rows) => Array.isArray(rows) && rows.flat().length > 0);
}

/**
 * A screen as the messages it goes out in. The provider counts the text
 * without its markup; one over the limit is flattened, so a cut never falls
 * inside a tag.
 */
function screenParts(
  provider: BotProviderDescriptor,
  text: string,
  parseMode: 'HTML' | 'MarkdownV2' | undefined,
  replyMarkup: unknown,
): { parts: string[]; parseMode: 'HTML' | 'MarkdownV2' | undefined } {
  const isHtml = parseMode === 'HTML';
  const split = (visible: string) => splitScreenText(visible, provider.textLimit, hasButtons(replyMarkup));
  const counted = isHtml ? botHtmlToPlainText(text, { links: provider.textFormat !== 'html' }) : text;
  if (split(counted).length <= 1) return { parts: [text], parseMode };
  return { parts: split(isHtml ? botHtmlToPlainText(text) : text), parseMode: undefined };
}

/** A queued action, as Core writes it (server/services/channels/providerActions.ts). */
type OutboundAction = {
  kind?: string;
  chat_id?: string | number;
  text?: string;
  parse_mode?: string;
  reply_markup?: Record<string, unknown>;
  typing?: boolean;
  message_id?: number;
  send_on_edit_failure?: boolean;
  callback_query_id?: string;
};

/**
 * Runs a screen's actions in order. `progress` counts the messages that went
 * out, so a retry goes on with the next instead of repeating the screen.
 */
export async function executeOutboundActions(
  ctx: OperationContext,
  integrationId: string,
  actions: unknown[],
  providerId = 'telegram',
  progress: { sent: number; record: (sent: number) => Promise<void> } = { sent: 0, record: async () => undefined },
): Promise<void> {
  const provider = descriptorFor({ provider: providerId });
  const api = botApiFor(provider);
  const token = await credential(ctx, provider, integrationId);
  let position = 0;
  /** Runs one message, unless an earlier run of the job already did. */
  const once = async (deliver: () => Promise<unknown>): Promise<void> => {
    position += 1;
    if (position <= progress.sent) return;
    await deliver();
    await progress.record(position);
  };

  for (const action of actions as OutboundAction[]) {
    const kind = String(action?.kind ?? '');
    // Providers that ignore `parse_mode` (Bale) must never receive markup —
    // flatten it here, once, for every outbound screen.
    const rendered = renderBotText(
      provider.id,
      String(action?.text ?? ''),
      (action?.parse_mode as string | undefined) ?? undefined,
    );
    const { parts, parseMode } = screenParts(
      provider,
      rendered.text,
      rendered.parseMode as 'HTML' | 'MarkdownV2' | undefined,
      action?.reply_markup,
    );
    /** One part as a message; the buttons go with the last. */
    const messageOf = (index: number) => ({
      chatId: action.chat_id,
      text: parts[index],
      parseMode,
      replyMarkup: index === parts.length - 1 ? action.reply_markup ?? undefined : undefined,
    });
    try {
      if (kind === 'answer_callback') {
        await api.answerCallbackQuery(token, String(action.callback_query_id), action.text ?? undefined);
      } else if (kind === 'send_message') {
        if (action.typing) await api.sendChatAction(token, action.chat_id, 'typing').catch(() => undefined);
        for (const index of parts.keys()) await once(() => api.sendMessage(token, messageOf(index)));
      } else if (kind === 'edit_message') {
        await once(async () => {
          try {
            if (provider.dialect !== 'telegram-bot') throw new Error('edit_unsupported');
            await api.editMessageText(token, { ...messageOf(0), messageId: Number(action.message_id) });
          } catch (err) {
            // Telegram refuses to edit old/unchanged bubbles; a fresh screen is
            // strictly better than a dead menu.
            if (action.send_on_edit_failure || provider.dialect !== 'telegram-bot') {
              await api.sendMessage(token, messageOf(0));
            } else {
              throw err;
            }
          }
        });
        // The bubble holds the first part; the rest follow it.
        for (const index of parts.keys()) if (index > 0) await once(() => api.sendMessage(token, messageOf(index)));
      }
    } catch (err) {
      // Callback acknowledgements are cosmetic and must not discard a screen
      // queued after them. Message delivery is not cosmetic: propagate its
      // failure so the durable job retries instead of being marked succeeded.
      if (kind === 'answer_callback') {
        console.warn(`[channels-worker] provider action ${kind} failed:`, fail(err).message);
        continue;
      }
      throw err;
    }
  }
}
