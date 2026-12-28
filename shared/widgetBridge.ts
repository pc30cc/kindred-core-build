/**
 * Browser-neutral API types; never expose encrypted browser sessions.
 *
 * `platform` is this platform's own chat widget. The server stores it under
 * its original id and maps it at the API boundary, accepting both in requests
 * (server/services/widgetBridge/providerIds.ts); responses always say `platform`.
 */
export type BridgeProvider = 'auto' | BridgeAllowedProvider;
export type BridgeListKey = 'shared' | BridgeAllowedProvider;
export interface BridgeSiteList { urls: string[]; includeShared: boolean }
export type BridgeSiteLists = Partial<Record<BridgeListKey, BridgeSiteList>>;
export interface BridgeBatchDraft { urls: string[]; provider?: BridgeAllowedProvider; body?: string }
export function normalizeBridgeUrls(values: string[]): string[] {
  return [...new Set(values.map(value => {
    const raw = value.trim();
    if (!raw) return '';
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    parsed.hash = ''; return parsed.toString();
  }).filter(Boolean))];
}
export function bridgeListDraft(lists: BridgeSiteLists, key: BridgeListKey): BridgeBatchDraft {
  const own = lists[key];
  return { urls: normalizeBridgeUrls([...(own?.urls || []), ...(key !== 'shared' && own?.includeShared ? lists.shared?.urls || [] : [])]),
    ...(key === 'shared' ? {} : { provider: key }) };
}
export interface BridgeSelectors {
  frame?: string;
  root?: string;
  launcher?: string;
  start?: string;
  name?: string;
  email?: string;
  phone?: string;
  formSubmit?: string;
  composer?: string;
  send?: string;
  inbound?: string;
  outbound?: string;
  messageIdAttribute?: string;
}
export interface BridgeIdentity { name: string; email: string; phone: string }
export const bridgeProviders = ['platform', 'crisp', 'raychat', 'goftino', 'gapify', 'chatwoot', 'muchat', 'tawk-to', 'smartsupp', 'custom'] as const;
export const respokOnlyBridgeProviders = ['livechat', 'tidio', 'jivochat'] as const;
export type BridgeAllowedProvider = typeof bridgeProviders[number] | typeof respokOnlyBridgeProviders[number];

/** Only named third-party adapters may connect in the international app.
 * Discovery also records providers without a supported adapter. */
export const internationalBridgeProviders = ['crisp', 'chatwoot', 'tawk-to', 'smartsupp', ...respokOnlyBridgeProviders] as const satisfies readonly BridgeAllowedProvider[];
/** Browser-safe subset for displaying already validated international destinations. */
export const internationalProviderDomains = ['crisp.chat', 'chatwoot.com', 'tawk.to', 'smartsupp.com', 'respok.app',
  'livechat.com', 'livechatinc.com', 'text.com', 'tidio.com', 'tidio.co', 'jivochat.com', 'jivosite.com', 'jivo.ru', 'jivochat.de', 'jivochat.com.br', 'jivochat.es'] as const;
const internationalDirectoryKeys = new Set<string>([
  ...internationalBridgeProviders, 'zendesk',
  'zoho-salesiq', 'intercom', 'liveagent', 'drift', 'freshchat', 'olark',
]);
export function isInternationalBridgeProvider(id: string): id is typeof internationalBridgeProviders[number] {
  return internationalBridgeProviders.some(provider => provider === id);
}
export function isInternationalBridgeDirectory(key: string): boolean {
  return internationalDirectoryKeys.has(key);
}

export interface BridgeSettings { enabled: boolean; identity: BridgeIdentity; allowedProviders: BridgeAllowedProvider[]; roundSize: number; intervalSeconds: number }
export interface BridgeBatch {
  id: string; body: string; status: 'running' | 'paused' | 'completed' | 'cancelled'; created_at: string;
  round_size: number; interval_seconds: number; approved_through: number; review_version: number; next_send_at: string;
  total: number; pending: number; sent: number; failed: number; uncertain: number; skipped: number; clicked?: number;
}
export interface BridgeBatchItem { url: string; position: number; contact_id: string | null; delivery: string; error: string | null; clicks?: number }

/** An imported directory list (e.g. Enamad sites with Goftino), app-wide. */
export interface BridgeDirectoryList {
  key: string; label: string; total: number; messaged: number;
  /** Sites whose last send failed: the list a resend goes to. */
  failed?: number;
  /** The adapter a batch from this list sends through; null: no automatic adapter yet. */
  provider: BridgeAllowedProvider | null;
  /** The list's default message, filled into the batch draft when it is prepared. */
  body: string | null;
}
export const bridgeDirectoryFilters = ['all', 'new', 'messaged', 'failed'] as const;
export type BridgeDirectoryFilter = typeof bridgeDirectoryFilters[number];
/** A directory site with its send state in the selected workspace (read, never stored). */
export interface BridgeDirectorySite {
  domain: string; url: string; widgets: string[]; contact_id: string | null;
  last_delivery: BridgeMessage['delivery'] | null; last_message_at: string | null; replied: boolean;
  /** Clicks on this site's campaign links (people only). */
  clicks: number;
}

/** The inbox lists only sites this inbox has messaged (sent or uncertain) or that wrote to it. */
export const bridgeInboxFilters = ['all', 'replied', 'unanswered', 'clicked', 'ai'] as const;
export type BridgeInboxFilter = typeof bridgeInboxFilters[number];
export interface BridgeInboxSite {
  id: string; name: string; url: string; enabled: boolean; deleting: boolean; last_error: string | null;
  ai_replied_at: string | null; ai_reply_label: string | null;
  /** First and latest message this inbox posted (sent or uncertain). */
  first_sent_at: string | null; last_sent_at: string | null; sent: number; uncertain: number;
  replies: number; last_reply_at: string | null;
  /** Clicks on this site's campaign links (people only), and the first one. */
  clicks: number; first_click_at: string | null;
  /** The latest message either way, for the row preview. */
  last_direction: 'inbound' | 'outbound'; last_body: string; last_delivery: BridgeMessage['delivery']; last_at: string;
}
export interface BridgeInboxCounts { all: number; replied: number; unanswered: number; clicked: number; ai: number }

/** A reply check of one site: `checking` while the worker has not visited it since the request. */
export interface BridgeReplyCheck { check_requested_at: string | null; checked_at: string | null; checking: boolean }

/** What the worker's browser is doing right now for this inbox, while the panel watches. */
export const bridgeLiveSteps = ['opening', 'connecting', 'checking', 'ready', 'stopped', 'filling', 'sending', 'sent', 'failed', 'listening', 'reading'] as const;
export type BridgeLiveStep = typeof bridgeLiveSteps[number];
/** A preview is a browser-only check. It never has a message or a contact. */
export interface BridgePreview {
  id: string;
  status: 'queued' | 'running' | 'ready' | 'failed' | 'stopped';
  provider: BridgeAllowedProvider;
  url: string;
  step: BridgeLiveStep;
  error: string | null;
}
export interface BridgeLiveFrame {
  /** True while the worker has a session for this inbox and wrote a frame in the last few seconds. */
  live: boolean;
  contactId: string | null; url: string | null; step: BridgeLiveStep | null; capturedAt: string | null;
  /** A JPEG data URL of the page, or null. */
  image: string | null;
}

/**
 * Why a running or paused campaign is (not) moving, for the live view:
 * `next` the next site is due now, `wait` its gap has not passed, and while
 * paused: `uncertain` (the last send was not confirmed), `failures` (5 failed
 * sites in a row), `round` (the approved round is done) or `stopped` (paused
 * otherwise, e.g. by a worker restart).
 */
export const bridgeCampaignStates = ['next', 'wait', 'uncertain', 'failures', 'round', 'stopped'] as const;
export interface BridgeLiveCampaign {
  id: string; status: 'running' | 'paused'; state: typeof bridgeCampaignStates[number];
  review_version: number; total: number; done: number; sent: number; failed: number;
  next_position: number | null; next_url: string | null; next_send_at: string;
  last_url: string | null; last_error: string | null;
}

export interface BridgeContact {
  id: string;
  name: string;
  url: string;
  provider: BridgeProvider;
  selectors: BridgeSelectors;
  enabled: boolean;
  deleting: boolean;
  status: string;
  last_error: string | null;
  last_seen_at: string | null;
  ai_replied_at?: string | null;
  ai_reply_label?: string | null;
  ai_reply_source?: 'widget_label' | 'manual' | null;
}
export interface BridgeMessage {
  id: string;
  contact_id: string;
  direction: 'inbound' | 'outbound';
  body: string;
  delivery: 'queued' | 'preparing' | 'dispatching' | 'sent' | 'received' | 'failed' | 'uncertain' | 'cancelled';
  dedupe_key: string;
  ai_label?: string | null;
  /** When the widget confirmed an outbound message (or its result became unknown). */
  delivered_at?: string | null;
  required_provider?: BridgeAllowedProvider | null;
  batch_id?: string | null;
  batch_position?: number | null;
  error: string | null;
  created_at: string;
}

/**
 * Where a workspace's visits leave from (owner, 2026-12-21): this server
 * (sites that do not answer abroad through Iran, as before), only the Iran
 * relay, or only the owner's Mac. The browser is the server's in every case.
 */
export const bridgeEgressRoutes = ['auto', 'iran', 'mac'] as const;
export type BridgeEgressRoute = typeof bridgeEgressRoutes[number];
export interface BridgeRouteState {
  route: BridgeEgressRoute;
  /** Whether each forced route can carry a visit now, as the worker last saw it. */
  available: { iran: boolean; mac: boolean };
}
