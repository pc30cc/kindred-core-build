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
import { isAnsweredNo } from '../../channels/providers/apiError.js';
import { splitText } from '../../channels/providers/replyParts.js';
import { botApiFor, providerErrorCode } from './botApi.js';
import { botHtmlToPlainText, botProvider, renderBotText, type BotProviderDescriptor } from '../../shared/channels/botProviders.js';
import { pluginErrorKeyOf } from '../../shared/plugins/errorCodes.js';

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
  slot: 'live' | 'pending',
  purpose: CredentialPurpose = 'use',
): Promise<BotCredential> {
  const secretKey = slot === 'pending' ? provider.secretKeys.pending : provider.secretKeys.live;
  const token = await ctx.resolveToken(integrationId, secretKey, purpose);
  return { token, apiRoot: provider.apiRoot, renew: (refused) => ctx.resolveToken(integrationId, secretKey, purpose, refused) };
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

/**
 * What a credential is resolved for. `use`: refused once the integration is
 * disconnected, so nothing runs on a bot its workspace let go. `disconnect`:
 * the clean-up after that very change, which needs the credential once more
 * to remove the provider's webhook; refused when the bot is connected again,
 * so a late clean-up cannot cut a new connection off.
 */
export type CredentialPurpose = 'use' | 'disconnect';

export type OperationContext = {
  /** Authenticated JSON POST to Core. Throws on non-2xx. */
  corePost: <T = unknown>(path: string, body: unknown) => Promise<T>;
  /** Authenticated GET to Core. Throws on non-2xx. */
  coreGet: <T = unknown>(path: string) => Promise<T>;
  /** Streams raw provider bytes to Core over the internal boundary. */
  coreUpload: <T = unknown>(path: string, bytes: Uint8Array, contentType: string) => Promise<T>;
  /**
   * Decrypts a credential for an integration. Never leaves the worker.
   * `refused`: one the provider did not take, where it can be renewed (X).
   */
  resolveToken: (integrationId: string, secretKey: string, purpose?: CredentialPurpose, refused?: string) => Promise<string>;
};

/** What the operation's job knows besides the operation itself. */
export type OperationJob = {
  integrationId?: string | null;
  /** Whether an error thrown now brings the job back a little later. */
  mayRunAgain?: boolean;
  /** What earlier attempts of the job got done, kept on its row. */
  progress?: { read: () => unknown; save: (done: unknown) => Promise<void> };
};

export class PermanentOperationError extends Error {
  readonly permanent = true;
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'PermanentOperationError';
  }
}

/** Whether trying the same again cannot help: the provider or Core refused, or there is nothing to try with. */
export function isPermanentFailure(err: unknown): boolean {
  if (err instanceof TelegramApiError) return !err.retryable;
  const { permanent, status } = (err ?? {}) as { permanent?: unknown; status?: unknown };
  if (permanent === true) return true;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429 && status !== 408;
}

const messageOf = (err: unknown): string =>
  redactToken(err instanceof Error ? err.message : String(err)).slice(0, 500);

/**
 * What went wrong, as Core stores it and the panel shows it: the provider's
 * own code where the panel has words for it, else the operation's.
 */
function fail(provider: BotProviderDescriptor, err: unknown, otherwise: string): { error_code: string; error_message: string } {
  const code = err instanceof TelegramApiError ? providerErrorCode(provider.id, err) : null;
  return { error_code: pluginErrorKeyOf(code) ? code : otherwise, error_message: messageOf(err) };
}

/**
 * Why a credential did not connect. Only the provider's own refusal says it
 * is wrong: an outage says nothing about it, and must not send people off to
 * make a new token.
 */
function connectRefusal(provider: BotProviderDescriptor, err: unknown): string {
  if (!(err instanceof TelegramApiError)) return 'provider_unreachable';
  const key = pluginErrorKeyOf(providerErrorCode(provider.id, err));
  if (err.retryable) return key === 'rate_limited' ? key : 'provider_unreachable';
  if (key === 'credential_rejected') return 'invalid_token';
  return key ?? (provider.credentialKind === 'bot_token' ? 'invalid_token' : 'invalid_credentials');
}

/**
 * Runs one operation end to end and reports the outcome to Core.
 *
 * Returns nothing: any error that should cost the job a retry is rethrown, and
 * anything conclusive is already reported to Core.
 */
export async function executeProviderOperation(
  ctx: OperationContext,
  operationId: string,
  job: OperationJob = {},
): Promise<void> {
  const { operation } = (await ctx.coreGet(`/internal/channels/operations/${operationId}`)) as {
    operation: ProviderOperationRecord;
  };
  if (!operation) throw new PermanentOperationError('unknown_operation', 'operation not found');
  // A Core of before 47bd7d8 does not find the account of a file's or a photo's fetch; the job names it too.
  operation.integration_id ??= job.integrationId ?? null;
  // Already reported, or closed by Core: its outcome stands, and another run
  // would only change the provider behind it.
  if (operation.status === 'succeeded' || operation.status === 'failed') return;

  switch (operation.operation) {
    case 'connect':
      return runConnect(ctx, operation);
    case 'disconnect':
      return runDisconnect(ctx, operation);
    case 'webhook_repair':
      return runWebhookRepair(ctx, operation);
    case 'diagnostics':
      return runDiagnostics(ctx, operation);
    case 'profile_sync':
      return runProfileSync(ctx, operation);
    case 'media_fetch':
      return runMediaFetch(ctx, operation, job);
    case 'avatar_fetch':
      return runAvatarFetch(ctx, operation);
    default:
      throw new PermanentOperationError(
        'unsupported_operation',
        `unsupported provider operation: ${operation.operation}`,
      );
  }
}

/**
 * Tells Core that an operation's job ended without a result of its own (a
 * credential that could not be read, retries used up). Core rolls the attempt
 * back and frees the integration for the next one; an operation it already
 * closed is left as it is. `outcomes` are the files a fetch settled before it
 * ended: they keep what became of them.
 */
export async function reportOperationFailure(
  ctx: OperationContext,
  operationId: string,
  message: string,
  providerCode: string | null = null,
  outcomes: unknown = null,
): Promise<void> {
  await ctx.corePost('/internal/channels/operation-result', {
    operation_id: operationId,
    status: 'failed',
    error_code: pluginErrorKeyOf(providerCode) ? providerCode : 'provider_operation_failed',
    error_message: redactToken(message).slice(0, 500),
    ...(Array.isArray(outcomes) ? { result: { outcomes } } : {}),
  });
}

function requireIntegration(operation: ProviderOperationRecord): string {
  if (!operation.integration_id) {
    throw new PermanentOperationError('no_integration', 'operation has no integration');
  }
  return operation.integration_id;
}

async function report(
  ctx: OperationContext,
  operation: ProviderOperationRecord,
  body: Record<string, unknown>,
): Promise<{ ok?: boolean; rollback?: boolean } | null> {
  return ctx.corePost('/internal/channels/operation-result', {
    operation_id: operation.id,
    ...body,
  });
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
  const token = await credential(ctx, provider, integrationId, 'pending');
  const registrationPin = operation.request?.has_registration_pin
    ? await ctx.resolveToken(integrationId, provider.secretKeys.registrationPin!)
    : null;

  let identity;
  try {
    identity = await api.getMe(token);
  } catch (err) {
    await report(ctx, operation, { status: 'failed', error_code: connectRefusal(provider, err), error_message: messageOf(err) });
    return;
  }

  // Ownership is decided by the DATABASE before ANY provider mutation. When
  // this throws, Core has recorded the rejection (duplicate_bot etc.) and
  // nothing was changed on the provider, so there is nothing to roll back.
  const preflight = await ctx.corePost<ConnectPreflight>(
    '/internal/channels/connect-preflight',
    { operation_id: operation.id, bot_id: identity.id },
  );

  // The disconnect asked for before this connect, when it has not run yet: it
  // needs the credential this one replaces. While it cannot be done the
  // connect fails: the old bot would post to the channel of the new one.
  if (preflight.open_disconnect_id) await executeProviderOperation(ctx, preflight.open_disconnect_id);

  // WhatsApp and Instagram webhooks live in the Meta app dashboard: there is
  // nothing for the platform to register or verify, so the webhook handshake
  // is skipped, and the number or account is prepared for messages instead.
  const managesWebhook = provider.supportsWebhookRegistration;
  let setupWarning: string | null = null;

  try {
    if (managesWebhook) {
      await api.setWebhook(
        token,
        preflight.webhook_url,
        provider.supportsSecretToken ? preflight.secret_token : null,
        provider.supportsAllowedUpdates ? undefined : null,
      );
    } else if (api.finishSetup) {
      setupWarning = (await api.finishSetup(token, { registrationPin })).warning;
    }
  } catch (err) {
    await report(ctx, operation, {
      status: 'failed',
      error_code: managesWebhook ? 'set_webhook_failed' : connectRefusal(provider, err),
      error_message: messageOf(err),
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
    await report(ctx, operation, {
      status: 'failed',
      error_code: 'webhook_verify_failed',
      error_message: messageOf(err),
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
      setup_warning: setupWarning,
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
    const liveToken = await credential(ctx, provider, operation.integration_id, 'live');
    await api.setWebhook(
      liveToken,
      preflight.webhook_url,
      provider.supportsSecretToken ? preflight.secret_token : null,
      provider.supportsAllowedUpdates ? undefined : null,
    );
  } catch (err) {
    console.warn('[channels-worker] previous webhook restore failed:', messageOf(err));
  }
}

// ── disconnect / repair / diagnostics ─────────────────────────────────

async function runDisconnect(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  let refusal: { error_code: string; error_message: string } | null = null;
  try {
    const token = await credential(ctx, provider, integrationId, 'live', 'disconnect');
    if (provider.supportsWebhookRegistration) {
      // The bot may be connected elsewhere by now, and this clean-up must not
      // cut that off: only the address it is about is taken away.
      const ours = operation.request?.public_integration_id;
      const registered = ours ? (await api.getWebhookInfo(token))?.url : null;
      if (!registered || registered.endsWith(`/${ours}`)) await api.deleteWebhook(token);
    }
  } catch (err) {
    // An outage is waited out (the job is tried again): giving up at once
    // would leave the webhook registered for good. When the tries are used
    // up, Core finishes the disconnect without the provider (index.ts).
    if (!isPermanentFailure(err)) throw err;
    refusal = fail(provider, err, 'webhook_delete_failed');
  }
  // Refused or not, Core must destroy the credential.
  await report(ctx, operation, { status: 'succeeded', result: { webhook_removed: !refusal, ...refusal } });
}

async function runWebhookRepair(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  const token = await credential(ctx, provider, integrationId, 'live');
  if (!provider.supportsWebhookRegistration) {
    // No address of ours to register (the owner enters it in the provider's
    // dashboard, or messages are polled): what can be put right is a step
    // still open there, or a stale error, once the credential is accepted.
    let setup: { warning: string | null } | undefined;
    try {
      await api.getMe(token);
      setup = await api.finishSetup?.(token, { registrationPin: null });
    } catch (err) {
      await report(ctx, operation, { status: 'failed', ...fail(provider, err, 'webhook_repair_failed') });
      return;
    }
    await report(ctx, operation, {
      status: 'succeeded',
      result: { repaired: true, managed_externally: true, setup_warning: setup?.warning ?? null },
    });
    return;
  }
  // Core owns the ingress contract. Repair/reconnect targets an ALREADY-OWNED
  // bot, so it must use the ownership-free contract endpoint — running the
  // connect preflight here would re-claim the account of a healthy
  // integration and reject on the bot-replacement rule.
  const contract: { webhook_url?: string; secret_token?: string } | null = await ctx
    .corePost('/internal/channels/webhook-contract', { operation_id: operation.id })
    .catch(() => null);
  if (!contract?.webhook_url || !contract.secret_token) {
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
      contract.webhook_url,
      provider.supportsSecretToken ? contract.secret_token : null,
      provider.supportsAllowedUpdates ? undefined : null,
    );
    const info = await api.getWebhookInfo(token);
    if (info.url !== contract.webhook_url) throw new Error(`${provider.label} reports a different webhook URL`);
  } catch (err) {
    await report(ctx, operation, { status: 'failed', ...fail(provider, err, 'webhook_repair_failed') });
    return;
  }
  await report(ctx, operation, { status: 'succeeded', result: { repaired: true, webhook_url: contract.webhook_url } });
}

async function runDiagnostics(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  let result: Record<string, unknown>;
  try {
    const token = await credential(ctx, provider, integrationId, 'live');
    if (provider.supportsWebhookRegistration) {
      const info = await api.getWebhookInfo(token);
      result = {
        webhook_url: info.url || null,
        pending_update_count: info.pending_update_count ?? 0,
        last_error_message: info.last_error_message ? redactToken(info.last_error_message) : null,
        last_error_at: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
      };
    } else {
      // Without an address to ask about, the credential itself is what is
      // checked, and what it still needs at the provider.
      await api.getMe(token);
      result = { ...(await api.inspectSetup?.(token)) };
    }
  } catch (err) {
    await report(ctx, operation, { status: 'failed', ...fail(provider, err, 'diagnostics_failed') });
    return;
  }
  await report(ctx, operation, { status: 'succeeded', result });
}

async function runProfileSync(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  const token = await credential(ctx, provider, integrationId, 'live');
  const profile = (operation.request?.profile ?? {}) as {
    name?: unknown;
    short_description?: unknown;
    description?: unknown;
    commands?: Array<{ command: string; description: string }>;
  };
  const applied: string[] = [];
  // Providers without a bot-profile API (Bale) silently skip those fields
  // instead of failing the whole sync — commands still apply.
  const canProfile = provider.supportsBotProfile;

  try {
    if (profile.name && canProfile) {
      await api.setMyName(token, String(profile.name));
      applied.push('name');
    }
    // An empty description is a wish too: it takes the present one away.
    if (typeof profile.short_description === 'string' && canProfile) {
      await api.setMyShortDescription(token, String(profile.short_description));
      applied.push('short_description');
    }
    if (typeof profile.description === 'string' && canProfile) {
      await api.setMyDescription(token, String(profile.description));
      applied.push('description');
    }
    if (Array.isArray(profile.commands) && provider.supportsCommands) {
      await api.setMyCommands(token, profile.commands);
      applied.push('commands');
    }
  } catch (err) {
    await report(ctx, operation, { status: 'failed', ...fail(provider, err, 'profile_update_failed') });
    return;
  }

  await report(ctx, operation, {
    status: 'succeeded',
    result: { applied, name: profile.name ?? null },
  });
}

// ── media ─────────────────────────────────────────────────────────────

/** What became of a file of the customer's message. */
type FileOutcome = { fileId: string; kind: string; status: string; error?: string; limitMb?: number };

/**
 * The files of one message, from the messenger to Core. One that fails for the
 * moment only is asked for again with the job; one that is stored, or cannot
 * be had, is settled, and a later attempt goes on with the others.
 */
async function runMediaFetch(ctx: OperationContext, operation: ProviderOperationRecord, { mayRunAgain, progress }: OperationJob): Promise<void> {
  const integrationId = requireIntegration(operation);
  const descriptor = descriptorFor(operation);
  const api = botApiFor(descriptor);
  const token = await credential(ctx, descriptor, integrationId, 'live');
  const request = (operation.request ?? {}) as {
    max_bytes?: unknown;
    attachments?: Array<{ file_id?: unknown; kind?: unknown; file_name?: unknown; mime_type?: unknown } | null>;
  };
  const maxBytes = Number(request.max_bytes ?? 25 * 1024 * 1024);
  const attachments = Array.isArray(request.attachments) ? request.attachments : [];
  const settled = progress?.read();
  const outcomes: FileOutcome[] = Array.isArray(settled) ? [...settled] : [];
  let again: unknown = null;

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

      const response = await ctx.coreUpload<{ outcome?: FileOutcome } | null>(
        `/internal/channels/media-ingest?${query.toString()}`,
        bytes,
        'application/octet-stream',
      );
      outcomes.push(response?.outcome ?? { fileId, kind, status: 'stored' });
    } catch (err) {
      // A Core that is being replaced costs no attempt, so the last one waits
      // for it as well.
      if ((err as { infrastructure?: unknown } | null | undefined)?.infrastructure === true) throw err;
      if (mayRunAgain && !isPermanentFailure(err)) {
        again ??= err;
        continue;
      }
      const tooLarge = err instanceof PermanentOperationError
        ? err.code === 'file_too_large'
        : err instanceof TelegramApiError && err.httpStatus === 413;
      outcomes.push({
        fileId, kind, status: 'failed',
        ...(tooLarge ? { error: 'file_too_large', limitMb: Math.floor(maxBytes / (1024 * 1024)) } : { error: messageOf(err).slice(0, 200) }),
      });
    }
    await progress?.save(outcomes);
  }

  if (again) throw again;
  await report(ctx, operation, { status: 'succeeded', result: { outcomes } });
}

async function runAvatarFetch(ctx: OperationContext, operation: ProviderOperationRecord): Promise<void> {
  const integrationId = requireIntegration(operation);
  const provider = descriptorFor(operation);
  const api = botApiFor(provider);
  const token = await credential(ctx, provider, integrationId, 'live');
  const request = operation.request ?? {};
  const userId = String(request.telegram_user_id ?? request.bot_user_id ?? '');
  const maxBytes = Number(request.max_bytes ?? 2 * 1024 * 1024);

  let profile: Awaited<ReturnType<NonNullable<typeof api.getUserProfile>>> = null;
  // Reported whatever becomes of the photo; empty when the provider did not say.
  let who: { name?: string | null; username?: string | null } = {};

  try {
    let fileId: string | null = null;
    if (api.getUserProfile) {
      // Throws when the lookup was not answered: Core asks again later.
      profile = userId ? await api.getUserProfile(token, userId) : null;
      who = { name: profile?.name ?? null, username: profile?.username ?? null };
      fileId = profile?.photo ?? null;
    } else if (userId && provider.supportsUserProfilePhotos) {
      // A photo the provider does not give (the person's own settings, an
      // account that is gone) is no photo; a lookup that was not answered
      // says nothing about them.
      fileId = await api.getUserProfilePhotoFileId(token, userId).catch((err: unknown) => {
        if (isAnsweredNo(err)) return null;
        throw err;
      });
    }
    const meta = fileId ? await api.getFile(token, fileId) : null;
    if (!meta || (meta.file_size && meta.file_size > maxBytes)) {
      // Of whom the provider says nothing for now, it did not say that there is no photo.
      const isUnknown = !!api.getUserProfile && !profile;
      await report(ctx, operation, { status: 'succeeded', result: isUnknown ? who : { ...who, no_photo: true } });
      return;
    }
    const bytes = await api.downloadFile(token, meta.file_path, maxBytes);
    const query = new URLSearchParams({
      operation_id: operation.id,
      kind: 'avatar',
      file_key_hint: `${userId}-${fileId.slice(-12)}`,
    });
    await ctx.coreUpload(`/internal/channels/media-ingest?${query.toString()}`, bytes, 'image/jpeg');
    await report(ctx, operation, { status: 'succeeded', result: { ...who, stored: true } });
  } catch (err) {
    if (profile) {
      await report(ctx, operation, { status: 'succeeded', result: who });
      return;
    }
    await report(ctx, operation, { status: 'failed', ...fail(provider, err, 'provider_operation_failed') });
  }
}

// ── bot UI actions (menus, edits, callback acks) ──────────────────────

/** One action as `serializeAction` of server/services/channels/providerActions.ts writes it. */
type OutboundAction = {
  kind?: string;
  chat_id?: string | number;
  message_id?: number;
  callback_query_id?: string;
  text?: string | null;
  parse_mode?: string | null;
  reply_markup?: Record<string, unknown> | null;
  typing?: boolean;
  send_on_edit_failure?: boolean;
};

/**
 * A text as its provider shows it. Markup is never cut, so of a screen longer
 * than one message, which the provider counts without its markup, the words go
 * out and the client sends them in parts.
 */
function fitting(provider: BotProviderDescriptor, text: string, parseMode: 'HTML' | 'MarkdownV2' | undefined) {
  if (parseMode !== 'HTML' || text.length <= provider.textLimit.size) return { text, parseMode };
  const shown = botHtmlToPlainText(text, { links: provider.textFormat !== 'html' });
  return shown.length <= provider.textLimit.size ? { text, parseMode } : { text: botHtmlToPlainText(text), parseMode: undefined };
}

/** How far a job got with its screens: how many are out, and what is left of the text of the next one. */
export type ActionProgress = { next: number; textLeft: string | null };

/**
 * Shows the bot's screens, in order, and tells `onProgress` after each what is
 * out, so that a run after a failure goes on instead of showing them again.
 */
export async function executeOutboundActions(
  ctx: OperationContext,
  integrationId: string,
  actions: OutboundAction[],
  providerId = 'telegram',
  from: ActionProgress & { onProgress?: (progress: ActionProgress) => Promise<void> } = { next: 0, textLeft: null },
): Promise<void> {
  const provider = descriptorFor({ provider: providerId });
  const api = botApiFor(provider);
  const token = await credential(ctx, provider, integrationId, 'live');

  for (const [index, action] of actions.entries()) {
    if (index < from.next) continue;
    const kind = String(action?.kind ?? '');
    // Providers that ignore `parse_mode` (Bale) must never receive markup —
    // flatten it here, once, for every outbound screen.
    const rendered = renderBotText(provider.id, String(action?.text ?? ''), action?.parse_mode ?? undefined);
    // Only plain text is ever cut into parts, so the rest of one is plain too.
    const rest = index === from.next ? from.textLeft : null;
    const { text, parseMode } = rest === null
      ? fitting(provider, rendered.text, rendered.parseMode as 'HTML' | 'MarkdownV2' | undefined)
      : { text: rest, parseMode: undefined };
    const send = (words = text) =>
      api.sendMessage(token, {
        chatId: action.chat_id,
        text: words,
        parseMode,
        replyMarkup: action.reply_markup ?? undefined,
        onPart: (left) => from.onProgress?.({ next: index, textLeft: left }) ?? Promise.resolve(),
      });
    try {
      if (kind === 'answer_callback') {
        await api.answerCallbackQuery(token, String(action.callback_query_id), action.text ?? undefined);
      } else if (kind === 'send_message') {
        if (action.typing) await api.sendChatAction(token, action.chat_id, 'typing').catch(() => undefined);
        await send();
      } else if (kind === 'edit_message') {
        // The bubble takes the first part, and the rest follows it with the
        // buttons. What an earlier run left of it is only the rest.
        const [first] = parseMode || rest !== null ? [] : splitText(text, provider.textLimit.size, (character) => character.length);
        const left = first?.left || null;
        let edited = false;
        if (rest === null && provider.dialect === 'telegram-bot') {
          try {
            await api.editMessageText(token, {
              chatId: action.chat_id,
              messageId: Number(action.message_id),
              text: left ? first.text : text,
              parseMode,
              replyMarkup: left ? undefined : action.reply_markup ?? undefined,
            });
            edited = true;
          } catch (err) {
            // Telegram refuses to edit old/unchanged bubbles; a fresh screen is
            // strictly better than a dead menu.
            if (!action.send_on_edit_failure) throw err;
          }
        }
        if (!edited) {
          await send();
        } else if (left) {
          await from.onProgress?.({ next: index, textLeft: left });
          await send(left);
        }
      }
    } catch (err) {
      // Callback acknowledgements are cosmetic and must not discard a screen
      // queued after them. Message delivery is not cosmetic: propagate its
      // failure so the durable job retries instead of being marked succeeded.
      if (kind === 'answer_callback') {
        console.warn(`[channels-worker] provider action ${kind} failed:`, messageOf(err));
        continue;
      }
      throw err;
    }
    // After the last one the job itself ends.
    if (kind !== 'answer_callback' && index < actions.length - 1) await from.onProgress?.({ next: index + 1, textLeft: null });
  }
}
