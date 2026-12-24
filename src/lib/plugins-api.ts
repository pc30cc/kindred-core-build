/**
 * Plugin Platform — workspace + Super Admin client API.
 *
 * Credentials are write-only by design: a bot token can be submitted but is
 * never returned. The UI must rely on `hasToken` and never try to display or
 * cache a secret value.
 */

import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
import type { PluginAccount, PluginBlockReason, PluginState } from '../../shared/plugins/state';

const API_BASE = RESOLVED_API_BASE || '';

/**
 * A refused or failed plugin request. `code` is the server's own word for it
 * (its `reason`, else its `error`); src/features/plugins/pluginErrors.ts has
 * the sentence people read. `network` is ours: no answer came, or not all of it.
 */
export class PluginApiError extends Error {
  readonly code: string | null;
  readonly status: number;
  constructor(code: string | null, status: number, message?: string) {
    super(message || code || `HTTP ${status}`);
    this.name = 'PluginApiError';
    this.code = code;
    this.status = status;
  }
}

const textOf = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** One JSON request to our API, with the session's cookie. Throws a PluginApiError. */
export async function pluginFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
    text = await res.text();
  } catch (err) {
    throw new PluginApiError('network', 0, err instanceof Error ? err.message : undefined);
  }
  let body: { details?: unknown; error?: unknown; reason?: unknown; upgrade_required?: unknown } | null = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    // A module the plan does not have answers with this flag and an English sentence, no code.
    const code = textOf(body?.reason) ?? (body?.upgrade_required === true ? 'plan_locked' : textOf(body?.error));
    throw new PluginApiError(code, res.status, textOf(body?.details) ?? textOf(body?.error) ?? undefined);
  }
  return body as T;
}

const jsonFetch = pluginFetch;

export type PluginRolloutStatus = 'hidden' | 'coming_soon' | 'beta' | 'public';

export interface PluginCatalogItem {
  id: string;
  slug: string;
  version: string;
  category: string;
  status: 'available' | 'coming_soon';
  capabilities: string[];
  workspaceInstallable: boolean;
  hasSettings: boolean;
  supportsInbox: boolean;
  supportsAI: boolean;
  supportsMedia: boolean;
  planModuleKey: string | null;
  planChannelKey: string | null;
  enabled: boolean;
  marketplaceVisible: boolean;
  installable: boolean;
  maintenanceMode: boolean;
  featured: boolean;
  sortOrder: number;
  rolloutStatus: PluginRolloutStatus;
  planAllowed: boolean;
  installed: boolean;
  installationStatus: string | null;
  installationId: string | null;
  /**
   * Installed, but the plan no longer has it and billing locks are on
   * (phase 4): nothing is received or sent, the settings are kept.
   */
  stopped?: boolean;
  /** What it is in this workspace, in one word (shared/plugins/state.ts). */
  state: PluginState;
  /** Why it cannot be set up or connected again now; null when it can. */
  blockedReason: PluginBlockReason | null;
  /** What is connected: one entry, or one per store. */
  accounts: PluginAccount[];
  /** The platform's own switches keep the assistant from reading the connected store. Absent in an older answer. */
  readsHeld?: boolean;
  /** What a plan must have for it. */
  planKeys: { channel: string | null; modules: string[] };
}

export type TelegramLocale = 'en' | 'fa' | 'tr';
export type TelegramHandlingMode = 'human_only' | 'ai_first';
export interface TelegramLocaleMessages {
  welcome: string;
  offline: string;
  fallback: string;
  menuTitle: string;
  menuHint: string;
  back: string;
  faqTitle: string;
  faqHint: string;
  faqEmpty: string;
  guidesTitle: string;
  guidesHint: string;
  guidesEmpty: string;
  prev: string;
  next: string;
  deptTitle: string;
  deptHint: string;
  deptConfirmed: string;
  deptChange: string;
  offlineNotice: string;
  offlineLocked: string;
  offlineInputHint: string;
}
export type TelegramCommandLabels = {
  start: string;
  new: string;
  faq: string;
  guides: string;
};
export interface TelegramSettings {
  profile: { name: string; shortDescription: string; description: string; photoUrl: string };
  locales: Record<TelegramLocale, TelegramLocaleMessages>;
  commands: TelegramCommandLabels;
  commandLocales: Record<TelegramLocale, TelegramCommandLabels>;
  /** Optional menu entries the bot exposes (FAQ, help articles). */
  menu: {
    faqEnabled: boolean;
    guidesEnabled: boolean;
    /** Reply with the away screen when no operator is online. */
    offlineNoticeEnabled: boolean;
    /** Close writing while offline and the AI is not answering. */
    lockWhenOffline: boolean;
  };
  handlingMode: TelegramHandlingMode;
}


export interface TelegramStatus {
  installed: boolean;
  status?: string;
  settings?: TelegramSettings;
  /** The texts and labels a bot starts with, for "back to the original text". */
  defaults?: TelegramSettings;
  aiAvailable?: boolean;
  aiAgent?: {
    platformAllowed: boolean;
    platformReason: string | null;
    agentEnabled: boolean;
    agentMode: string | null;
  } | null;
  hasToken?: boolean;
  /** A connect the server has not finished yet: ask for its result (operation()). */
  connecting?: { operationId: string } | null;
  /** Channels connected on the provider's own sign-in page (X): what the owner's app there needs, and what we have of it. */
  signIn?: { callbackUrl: string | null; clientId: string | null } | null;

  integration?: {
    status: string;
    botUsername: string | null;
    botName: string | null;
    webhookRegisteredAt: string | null;
    webhookVerifiedAt: string | null;
    lastInboundAt: string | null;
    lastOutboundAt: string | null;
    lastErrorCode: string | null;
    lastErrorAt: string | null;
    webhookUrl: string | null;
    /** WhatsApp and Instagram: what the owner enters beside the callback address. */
    verifyToken?: string | null;
    managesWebhookExternally?: boolean;
    /** Something the owner still has to do or put right (shared/plugins/errorCodes.ts); null while all is well. */
    problem?: string | null;
    /** Meta signs what it sends and we check it: the App secret was given. */
    signatureChecked?: boolean;
  } | null;
}

/** One piece of work the channels service does for a page: a connect, a repair, a check. */
export interface PluginOperation {
  id: string;
  operation: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed';
  errorCode: string | null;
}

/** The channels service has not finished yet (HTTP 202): ask for its result (waitForOperation). */
export type PendingOperation = { ok: false; pending: true; operationId: string };

/** What a check of a messenger's connection found (server: telegramDiagnosticsView). */
export interface BotDiagnostics {
  connected: boolean;
  /** Not connected: which part is missing. */
  reason?: string;
  /** Whether the provider answered to our credential; anything but succeeded or failed means "not yet". */
  probeStatus?: string;
  probeError?: string | null;
  /** The provider sends messages to our address (Telegram, Bale: registered by us). */
  webhookMatches?: boolean;
  /** Messages that wait at the provider for that address. */
  pendingUpdateCount?: number;
  /** The owner's own step at the provider (WhatsApp, Instagram). */
  webhookVerifiedAt?: string | null;
  /** WhatsApp, Instagram; null when Meta did not say or it does not apply. */
  numberRegistered?: boolean | null;
  accountSubscribed?: boolean | null;
  lastInboundAt?: string | null;
}

/** What a connect answers: done, or still being worked on (HTTP 202). */
export type BotConnectResult =
  | {
      ok: true;
      operationId: string;
      bot: { id: string | number; username: string | null; name: string | null };
      /** Connected, but one step at the provider is still open (e.g. account_not_subscribed). */
      setupWarning?: string | null;
    }
  | PendingOperation;

/** The credential each messaging channel connects with. */
export type BotCredentialInput = {
  telegram: { bot_token: string };
  bale: { bot_token: string };
  whatsapp: { phone_number_id: string; business_account_id: string; access_token: string; app_secret?: string; pin?: string };
  instagram: { ig_account_id: string; access_token: string; page_id?: string; app_secret?: string };
};
/** Channels connected by pasting a credential. X is connected on its own sign-in page (startXSignIn). */
export type BotProviderId = keyof BotCredentialInput;

/** The providers whose consent page sends the browser back to the panel. */
export type ConsentProvider = 'gmail' | 'yahoo' | 'x';

export interface TelegramProfilePatch {
  name?: string;
  short_description?: string;
  description?: string;
  commands?: { command: string; description: string }[];
}

export interface ChannelIntegrationRow {
  id: string;
  workspace_id: string;
  provider: string;
  status: string;
  username: string | null;
  display_name: string | null;
  external_account_id: string | null;
  webhook_registered_at: string | null;
  webhook_verified_at: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  last_error_code: string | null;
  last_error_at: string | null;
  created_at: string;
}

export interface PluginLogEntry {
  id: string;
  kind: 'job' | 'inbound';
  provider: string;
  type: string;
  /** What a `provider_operation` was: `connect`, `media_fetch`, `avatar_fetch`… An older API does not say it. */
  operation?: string | null;
  status: string;
  attempts: number | null;
  error: string | null;
  workspaceId: string | null;
  at: string;
}

export interface ChannelsHealth {
  queue: {
    pending: number;
    running: number;
    failed: number;
    oldestPendingAgeSeconds: number | null;
  };
  workers: { worker_id: string; worker_kind: string; last_seen_at: string; code_version: string | null; alive: boolean }[];
  workersAlive: number;
  deadLetters: { id: string; provider: string; job_type: string; attempt_count: number; last_error: string | null; updated_at: string }[];
}


const OPERATION_POLL_MS = 2_000;

/** The question got lost, or our service was busy or being replaced: asked again, it may be answered. */
const isPassing = (error: unknown): boolean =>
  error instanceof PluginApiError && (error.status === 0 || error.status === 429 || error.status >= 500);

/**
 * Waits for an operation the server is still working on. The channels
 * service picks work up within seconds, or within half a minute after a
 * quiet spell; past `timeoutMs` it is answered as it stands, never guessed.
 * A question that goes unanswered says nothing about the work: it is asked
 * again until then.
 */
export async function waitForOperation(
  workspaceId: string,
  operationId: string,
  { timeoutMs = 90_000, signal }: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<PluginOperation> {
  const until = Date.now() + timeoutMs;
  const over = () => Date.now() >= until || signal?.aborted === true;
  for (;;) {
    try {
      const operation = await pluginsApi.operation(workspaceId, operationId);
      if (operation.status === 'succeeded' || operation.status === 'failed' || over()) return operation;
    } catch (error) {
      if (!isPassing(error) || over()) throw error;
    }
    await new Promise((resolve) => window.setTimeout(resolve, OPERATION_POLL_MS));
  }
}

export const pluginsApi = {
  catalog: (workspaceId: string) =>
    jsonFetch<{ items: PluginCatalogItem[] }>(
      `/api/plugins/catalog?workspace_id=${encodeURIComponent(workspaceId)}`,
    ),

  install: (workspaceId: string, pluginId: string) =>
    jsonFetch<{ installation: { id: string; pluginId: string; status: string } }>(
      '/api/plugins/install',
      { method: 'POST', body: JSON.stringify({ workspace_id: workspaceId, plugin_id: pluginId }) },
    ),

  uninstall: (workspaceId: string, pluginId: string) =>
    jsonFetch<{ ok: true }>('/api/plugins/uninstall', {
      method: 'POST',
      body: JSON.stringify({ workspace_id: workspaceId, plugin_id: pluginId }),
    }),

  /** Switches a connected plugin on or off; `connectionId` is one store of a plugin that holds several. */
  setEnabled: (workspaceId: string, pluginId: string, enabled: boolean, connectionId?: string | null) =>
    jsonFetch<{ ok: true }>(enabled ? '/api/plugins/enable' : '/api/plugins/disable', {
      method: 'POST',
      body: JSON.stringify({ workspace_id: workspaceId, plugin_id: pluginId, ...(connectionId ? { connection_id: connectionId } : {}) }),
    }),

  /** How a connect, a repair or a check that is still running is doing. */
  operation: (workspaceId: string, operationId: string) =>
    jsonFetch<PluginOperation>(
      `/api/plugins/operations/${encodeURIComponent(operationId)}?workspace_id=${encodeURIComponent(workspaceId)}`,
    ),

  /** Connects a messaging channel, or replaces its credential. */
  botConnect: <P extends BotProviderId>(workspaceId: string, provider: P, credential: BotCredentialInput[P]) =>
    jsonFetch<BotConnectResult>(`/api/plugins/bot/${provider}/connect`, {
      method: 'POST',
      body: JSON.stringify({ workspace_id: workspaceId, ...credential }),
    }),

  /**
   * Where to send the browser to sign in to X with the owner's own app there.
   * Without `app`, the one already stored is used (reconnect).
   */
  startXSignIn: (workspaceId: string, app?: { clientId: string; clientSecret: string }) =>
    jsonFetch<{ url: string }>('/api/plugins/x/oauth/start', {
      method: 'POST',
      body: JSON.stringify({
        workspace_id: workspaceId,
        ...(app ? { client_id: app.clientId, client_secret: app.clientSecret } : {}),
      }),
    }),

  /** Finishes a consent as the signed-in member who started it. X answers like a connect, mailboxes with `ok` only. */
  completeConsent: (provider: ConsentProvider, state: string, code: string) =>
    jsonFetch<{ workspace_id: string } & (BotConnectResult | { ok: true })>(`/api/plugins/${provider}/oauth/complete`, {
      method: 'POST',
      body: JSON.stringify({ state, code }),
    }),

  // Telegram and Bale share one bot implementation; `provider` selects the
  // API namespace (`/api/plugins/bot/:provider/*`).
  telegramStatus: (workspaceId: string, provider = 'telegram') =>
    jsonFetch<TelegramStatus>(
      `/api/plugins/bot/${provider}/status?workspace_id=${encodeURIComponent(workspaceId)}`,
    ),

  telegramDiagnostics: (workspaceId: string, provider = 'telegram') =>
    jsonFetch<BotDiagnostics>(`/api/plugins/bot/${provider}/diagnostics`, {
      method: 'POST',
      body: JSON.stringify({ workspace_id: workspaceId }),
    }),

  telegramReconnect: (workspaceId: string, provider = 'telegram') =>
    jsonFetch<{ ok: true } | PendingOperation>(`/api/plugins/bot/${provider}/reconnect`, {
      method: 'POST',
      body: JSON.stringify({ workspace_id: workspaceId }),
    }),

  telegramDisconnect: (workspaceId: string, provider = 'telegram') =>
    jsonFetch<{ ok: true }>(`/api/plugins/bot/${provider}/disconnect`, {
      method: 'POST',
      body: JSON.stringify({ workspace_id: workspaceId }),
    }),

  telegramProfile: (workspaceId: string, patch: TelegramProfilePatch, provider = 'telegram') =>
    jsonFetch<{ ok: true } | PendingOperation>(`/api/plugins/bot/${provider}/profile`, {
      method: 'POST',
      body: JSON.stringify({ workspace_id: workspaceId, ...patch }),
    }),

  logs: (workspaceId: string, pluginId: string) =>
    jsonFetch<{ items: PluginLogEntry[] }>(
      `/api/plugins/logs?workspace_id=${encodeURIComponent(workspaceId)}&plugin_id=${encodeURIComponent(pluginId)}`,
    ),

  /** Answers a messenger's settings as they were kept: AI first falls back to the team where the AI cannot answer. */
  updateSettings: (workspaceId: string, pluginId: string, settings: Partial<TelegramSettings>) =>
    jsonFetch<{ ok: true; settings?: TelegramSettings }>('/api/plugins/settings', {
      method: 'PUT',
      body: JSON.stringify({ workspace_id: workspaceId, plugin_id: pluginId, settings }),
    }),
};

export interface AdminPluginItem extends Omit<
  PluginCatalogItem,
  'planAllowed' | 'installed' | 'installationStatus' | 'installationId' | 'stopped' | 'state' | 'blockedReason' | 'accounts' | 'planKeys'
> {
  policy: Record<string, unknown>;
}

export const adminPluginsApi = {
  list: () => jsonFetch<{ items: AdminPluginItem[] }>('/api/plugins/admin'),
  update: (
    pluginId: string,
    patch: Partial<{
      enabled: boolean;
      marketplace_visible: boolean;
      installable: boolean;
      maintenance_mode: boolean;
      featured: boolean;
      sort_order: number;
      rollout_status: PluginRolloutStatus;
      policy: Record<string, unknown>;
    }>,
  ) =>
    jsonFetch<{ state: unknown }>(`/api/plugins/admin/${encodeURIComponent(pluginId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  gmailEnvStatus: () =>
    jsonFetch<{
      googleOAuthClientConfigured: boolean;
      gmailRedirectUriConfigured: boolean;
      pubsubTopicConfigured: boolean;
      pubsubPushAudienceConfigured: boolean;
      pubsubPushServiceAccountConfigured: boolean;
      fullyConfigured: boolean;
    }>('/api/plugins/admin/gmail/env-status'),

  yahooEnvStatus: () =>
    jsonFetch<{
      yahooOAuthClientConfigured: boolean;
      yahooRedirectUriConfigured: boolean;
      fullyConfigured: boolean;
    }>('/api/plugins/admin/yahoo/env-status'),

  channelIntegrations: () =>
    jsonFetch<{ items: ChannelIntegrationRow[] }>('/api/plugins/admin/channels/integrations'),

  logs: (pluginId: string) =>
    jsonFetch<{ items: PluginLogEntry[] }>(`/api/plugins/admin/${encodeURIComponent(pluginId)}/logs`),

  channelsHealth: () => jsonFetch<ChannelsHealth>('/api/plugins/admin/channels/health'),

  retryChannelJobs: (jobIds: string[]) =>
    jsonFetch<{ ok: true; requeued: number }>('/api/plugins/admin/channels/jobs/retry', {
      method: 'POST',
      body: JSON.stringify({ job_ids: jobIds }),
    }),

  forceDisconnect: (integrationId: string) =>
    jsonFetch<{ ok: true }>(
      `/api/plugins/admin/channels/integrations/${encodeURIComponent(integrationId)}/disconnect`,
      { method: 'POST' },
    ),
};
