/**
 * Widget config snapshot — what POST /api/widget/bootstrap and
 * GET /api/widget/config need from the database, cached per workspace.
 *
 * WHAT IS CACHED: the INPUTS, never a finished response. Every value the two
 * endpoints read that depends neither on the visitor nor on the clock — the
 * widget_settings row, entitlements, branding, the team and its availability
 * prefs, the published smart rules, the AI agent's visitor-facing snapshot,
 * the derived logo / launcher-image / avatar URLs, the call channels.
 *
 * WHAT IS COMPUTED PER REQUEST, with no I/O (buildWidgetConfigBody,
 * bootstrapAvailability): availability at `now` (business hours and personal
 * schedules flip exactly on time), the team's online dots, the smart rules'
 * end_at filter, the platform AI kill-switch overlay (15 s cache), the
 * content-hashed asset URLs (2 s manifest cache), apiBase / assetBase from
 * the request, locale clamping. Tokens, cookies and the visitor identity are
 * never cached (they stay in the route).
 *
 * Cache rules (workspace snapshot; the machinery is lib/memoCache.ts):
 *   - Fresh for WIDGET_CONFIG_CACHE_TTL_MS, default 60 s. Every writer of an
 *     input publishes an invalidation (lib/cacheBus.ts), which reaches every
 *     backend process through PostgreSQL LISTEN/NOTIFY — so a change usually
 *     shows on the next page view. Correctness never depends on that bus:
 *     the TTL alone bounds how stale a process can be. 0 turns every cache
 *     in this file off (each request reads, as before).
 *   - Single flight per workspace; a build running when its workspace is
 *     invalidated is handed to the requests already waiting on it but never
 *     stored (it may have read the old values).
 *   - Stale-while-revalidate: past its TTL an entry is still served for up
 *     to 10 min while ONE background rebuild runs; a failed or degraded
 *     rebuild keeps it, so a database blip no longer greys every launcher.
 *   - Degraded build (a read answered with an error, or an unreadable
 *     entitlement) lives 5 s; a workspace without a widget_settings row and
 *     a workspace that does not exist live 15 s.
 *   - LRU bound WIDGET_CONFIG_CACHE_MAX (default 2000). Not-found answers
 *     have their own, smaller LRU: random workspace ids cannot push real
 *     snapshots out.
 *   - Full rebuilds (~30 queries) are rate-limited per process
 *     (WIDGET_CONFIG_REBUILDS_PER_SEC, default 25/s, burst 2×): a request
 *     over the budget waits up to 5 s for its turn, then gets 503; a
 *     background refresh over the budget is simply skipped. The existence
 *     read in front of it (one query) is not counted, so a flood of made-up
 *     ids cannot starve real workspaces. A cache hit is always free.
 *   - Keys are lower-cased workspace ids (uuid comparison is case-blind in
 *     PostgreSQL; spelling one id two ways must not double the work).
 *
 * Separate caches: the platform snapshot (widget_platform_settings, the
 * legacy pre-chat fallback, every platform_branding_localized name and the
 * Super Admin's chat widget template catalog per edition; 30 s) and
 * quota_full (60 s, it moves with usage, which has no write hook).
 */
import type { Request } from 'express';
import type { ServerConfig } from '../../config.js';
import { getServiceClient, type ServiceClient } from '../../supabase.js';
import { onInvalidate } from '../../lib/cacheBus.js';
import { MemoBusyError, MemoCache, RateGate, envNonNegativeInt, type MemoLoadContext } from '../../lib/memoCache.js';
import { canonicalWorkspaceId } from '../../lib/workspaceId.js';
import {
  getLoaderAssetBase,
  getRequestBaseUrl,
  resolveWidgetApiBase,
  resolveWidgetAssetBase,
} from './public.js';
import { getWidgetAssetName, getOptionalWidgetAssetName, getLoaderVersion, getRuntimeAssetName, runtimeDictLocale, visitorLanguageAssets, widgetAssetUrl } from './manifest.js';
import { resolveEditionWidgetTemplateId, resolveWidgetTemplateId, widgetTemplateAssetKeys } from './presentationAssets.js';
import { readChatTemplateRows } from './templateCatalog.js';
import { bookingUrlFor, readBookingRows } from './booking.js';
import { isVisitorLanguageShipped, readVisitorLanguageRows, visitorPackWords } from './visitorLanguages.js';
import {
  isPackLanguage,
  NO_VISITOR_LANGUAGE_POLICY,
  resolveVisitorLanguage,
  visitorLanguage,
  widgetVisitorLanguage,
  type VisitorLanguagePolicy,
  type WidgetVisitorLanguage,
} from '../../../shared/visitorLanguages.js';
import { EDITION_CHAT_WIDGET_TEMPLATES, chatWidgetTemplate, widgetDateHints, type ChatWidgetTemplate } from '../../../shared/widgetTemplates.js';
import {
  resolveChatTemplateCatalog,
  resolveChatTemplateOptions,
  visitorTopics,
  type ChatTemplateCatalog,
  type ChatTemplateOptions,
} from '../../../shared/chatTemplateCatalog.js';
import { NO_SNAPSHOT_FORMS, planHasForms, publicFormsConfig, type SnapshotForms } from './forms/publicForms.js';
import { readWidgetForms } from './forms/store.js';
import { planHasFlows, publicFlowsConfig, smartRulesWithFlows, startableFlows } from './flows/publicFlows.js';
import { readLiveFlowIds } from './flows/store.js';
import { publicShopConfig } from './shop/publicShop.js';
import { publicTicketsConfig } from './tickets/publicTickets.js';
import { publicControlsConfig } from './controls/controlParts.js';
import { publicCallsConfig } from './calls/publicCalls.js';
import { publicHomeCards, readHomeCards } from '../../../shared/widgetHomeCards.js';
import { INTL_BRAND } from '../../../shared/internationalMode.js';
import { resolveLauncherStyle } from '../../../shared/launcherStyles.js';
import { onlineFirst, widgetTeamMembers, widgetTeamName } from '../../../shared/widgetTeam.js';
import { WEBYAR_BRAND, isWebyarKitEdition } from '../../../shared/webyarBrand.js';
import { resolveBrandAssets } from '../platformBrandAssets.js';
import type { Edition } from '../../../shared/edition.js';
import { isAuthoredWidgetText, resolveWelcomeMessage, widgetTextDefault } from '../../../shared/widgetTextDefaults.js';
import { CONTENT_TRANSLATION_KEY } from '../../../shared/contentTranslation.js';
import { contentTextsFor, NO_CONTENT_TEXTS, type ContentTexts } from '../contentTranslation/resolve.js';
import { contentCardWords, contentHandoffPrechat, contentSmartRules, contentTemplateOptions } from './contentTexts.js';
import { widgetWireColor } from '../../../shared/widgetColor.js';
import { isPrechatFieldLocked, normalizePreChatPolicy } from '../../../shared/prechatPolicy.js';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../../shared/visitorEmail.js';
import { isPoweredByAllowedForPlan, buildPoweredByConfig } from './poweredBy.js';
import {
  resolveWidgetEntitlements,
  applyWidgetEntitlementsToSettings,
  planGives,
  templateOptionsPlan,
  type WidgetEntitlements,
} from './entitlements.js';
import { templateOptionsForPlan, WIDGET_HELP_SEARCH_KEY, WIDGET_VISITOR_LANGUAGES_KEY } from '../../../shared/visitorWidgetPlanKeys.js';
import { loadPublishedSmartRules, isSmartRuleUnexpired, type PublicSmartRule } from './smartEngagement.js';
import { resolveEffectiveAiNudgePolicy } from './aiNudge/policy.js';
import { businessHoursAllowedOf, resolveAvailability, resolveConversationQuotaFull, snapshotToWirePayload, type AvailabilitySnapshot } from './availability.js';
import {
  chatReceivingMemberIds,
  listCustomerAvailableOperators,
  readChatMemberRows,
  readGlobalAvailabilityPrefs,
  type AvailabilityPrefsRow,
  type ChatMemberRow,
  type WorkspaceAvailabilityPrefs,
} from './customerAvailability.js';
import { createStorageUrlResolver, hydrateUserAvatars, type StorageUrlResolver } from '../storage/urlResolver.js';
import { homeCardImageUrls } from './homeCardImages.js';
import { resolveAgentLogoUrl, type AgentMode } from '../ai-agent/settings.js';
import {
  getPlatformAiAgentSettings,
  isPlatformSettingsLookupFailed,
  __resetPlatformAiAgentSettingsCache,
  type PlatformAiAgentSettings,
} from '../ai-agent/platformSettings.js';
import { PLATFORM_STATUS_UNAVAILABLE } from '../ai-agent/platformGuards.js';
import { loadEffectiveCallChannels, type EffectiveCallChannels } from '../calls/controlPlane.js';
import { getPlatformAllowedLocales, getPlatformEditionOrNull } from '../platformRegion.js';
import { replyEstimateNow } from './replyEstimate.js';
import { listWorkspaceConnections } from '../commerce/connectionSelection.js';
import { getProviderDescriptor } from '../commerce/connectors/registry.js';
import { isDirectProvider } from '../commerce/providers.js';
import { getOpenCartPolicy } from '../commerce/opencartPolicy.js';
import type { CommerceConnectionRow } from '../commerce/gateway.js';
import { checkEntitlementFromDB } from '../../middleware/featureGating.js';

// ═══════════════════════════════════════════════════════════════════════
// Defaults and pre-chat policy (moved from server/routes/widget.ts)
// ═══════════════════════════════════════════════════════════════════════

// The launcher text's English seeds count as unset in a non-English widget
// (shared/widgetTextDefaults.ts holds the seeds and the localized texts).
export function resolveLocalizedDefault(
  value: unknown,
  kind: 'launcher' | 'welcome',
  locale: string | null | undefined,
): string {
  const lang = String(locale || 'en').toLowerCase().split('-')[0];
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return lang === 'en' ? '' : widgetTextDefault(kind, lang);
  if (lang === 'en') return raw;
  return isAuthoredWidgetText(raw, kind) ? raw : widgetTextDefault(kind, lang);
}

export const DEFAULT_WIDGET_SETTINGS = {
  enabled: true,
  // NULL = no colour of its own: the brand's (shared/widgetColor.ts).
  primary_color: null as string | null,
  secondary_color: '#6366f1',
  greeting_message: '',
  // NULL = the platform's or the built-in welcome (shared/widgetTextDefaults.ts).
  welcome_message: null as string | null,
  // NULL (not '') = "never authored" → the UI/widget uses its default text.
  // An explicit '' is an authored "hide this line" signal.
  reply_time_text: null as string | null,
  brand_name: null as string | null,

  placeholder_text: '',
  position: 'bottom-right',
  show_logo: true,
  show_team_avatars: true,
  show_powered_by: true,
  offline_message: '',
  auto_open_delay: 0,
  theme: 'modern',
  fab_icon: 'chat',
  fab_shape: 'circle',
  fab_label: '',
  fab_scale: 100,
  fab_icon_color: '#ffffff',
  fab_image_storage_key: null as string | null,
  fab_image_url: null as string | null,
  // Migration 460: no cards, and no measured reply time.
  home_cards: [] as unknown,
  reply_time_estimate_enabled: false,
  // Migration 463: no shopping in the chat.
  shop_cards_enabled: false,
  shop_cart_enabled: false,
  shop_coupons_enabled: false,
  // Migration 464: no tickets.
  ticket_mode: 'off',
  ticket_form: {} as Record<string, unknown>,
  // Migration 465: the chat keeps the controls it had.
  chat_menu_enabled: false,
  chat_window_enabled: false,
  end_chat_enabled: false,
  chat_export_enabled: false,
  transcript_email_enabled: false,
  rating_reminder_enabled: false,
  rating_style: 'auto',
  // Migration 466: no calls from the chat, and no screen shown in a call.
  call_actions_enabled: false,
  call_screen_share_enabled: false,
  // Migration 461c: no page to book a time on.
  booking_url: null as string | null,
  fab_text_color: '#ffffff',
  default_mode: 'chat',
  chat_enabled: true,
  kb_enabled: true,
  visitor_tracking_enabled: true,
  // P-01 (migration 281, services/widget/trackingPrivacy.ts).
  tracking_requires_consent: false,
  tracking_keep_query: false,
  support_mode: 'human_first',
  widget_language: 'auto',
  mobile_behavior: 'bottom_sheet',
  locale: 'en',
  // Phase 5 — Availability
  live_chat_enabled: true,
  offline_mode: 'capture_message',
  business_hours: { enabled: false, timezone: 'UTC', schedule: [] },
  availability_labels: {},
  // Phase 6a — Attachments (off by default)
  attachments_enabled: false,
  attachments_max_size_mb: 10,
  attachments_allowed_mimes: [
    'image/png', 'image/jpeg', 'image/webp', 'image/gif',
    'application/pdf', 'text/plain',
  ],
  // Voice notes — independent of file attachments (own toggle, own
  // fixed audio-mime allow-list server-side; see widgetAttachments.ts).
  voice_notes_enabled: false,
  // Emoji picker — client-side only, on by default.
  emoji_enabled: true,
  // Phase 7 — Read receipts (on by default; admin can disable per-workspace)
  read_receipts_enabled: true,
};

const PRECHAT_RUNTIME_KEY = 'widget_prechat_fields';
export const PRECHAT_FIELD_KEYS = {
  name: 'widget_prechat_name',
  email: 'widget_prechat_email',
  phone: 'widget_prechat_phone',
} as const;
export { normalizePreChatPolicy };

// Loads policy from widget_platform_settings (preferred) or falls back to app_runtime_config
async function loadPlatformPreChatPolicy(supabase: ServiceClient): Promise<{ value: unknown; error: boolean }> {
  const { data: platformRow, error } = await supabase
    .from('widget_platform_settings')
    .select('prechat_name_policy, prechat_email_policy, prechat_phone_policy')
    .limit(1)
    .maybeSingle();
  if (platformRow) {
    return {
      value: {
        name: platformRow.prechat_name_policy,
        email: platformRow.prechat_email_policy,
        phone: platformRow.prechat_phone_policy,
      },
      error: false,
    };
  }
  const { data: legacy, error: legacyError } = await supabase
    .from('app_runtime_config')
    .select('value')
    .eq('key', PRECHAT_RUNTIME_KEY)
    .maybeSingle();
  return { value: legacy?.value || null, error: !!error || !!legacyError };
}

/**
 * `config.preChat`: each field's platform policy as the widget's fallback form
 * reads it when /identity/me cannot be reached (runtime.js configFallback).
 * A forced field is locked, on for `force_on` and off for `force_off`; the
 * defaults follow the workspace override when one exists. What a visitor is
 * really asked comes from /identity/me (shared/prechatPolicy.ts).
 */
export function buildPreChatConfig(policyValue: unknown, workspaceFlags: Array<{ key: string; enabled: boolean | null }> = []) {
  const policy = normalizePreChatPolicy(policyValue);
  const flagMap = new Map(workspaceFlags.map((flag) => [flag.key, flag.enabled]));

  const resolveField = (field: keyof typeof PRECHAT_FIELD_KEYS) => {
    const mode = policy[field];
    const locked = isPrechatFieldLocked(mode);
    const workspaceOverride = flagMap.has(PRECHAT_FIELD_KEYS[field]) ? flagMap.get(PRECHAT_FIELD_KEYS[field]) ?? false : null;
    const enabled = locked ? mode === 'force_on' : workspaceOverride === null ? mode === 'default_on' : !!workspaceOverride;
    return { enabled, locked, mode, workspaceOverride };
  };

  return {
    name: resolveField('name'),
    email: resolveField('email'),
    phone: resolveField('phone'),
  };
}

// ═══════════════════════════════════════════════════════════════════════
// Snapshot shapes
// ═══════════════════════════════════════════════════════════════════════

function readWidgetSettingsRow(sb: ServiceClient, workspaceId: string) {
  return sb.from('widget_settings').select('*').eq('workspace_id', workspaceId).maybeSingle();
}
/** widget_settings (select '*'), loosely typed as supabase-js returns it to every route. */
export type WidgetSettingsRow = NonNullable<Awaited<ReturnType<typeof readWidgetSettingsRow>>['data']>;

/** Phase 4 — the AI Agent activation snapshot the widget uses to decide on the greeting. */
export interface WidgetAiAgentInfo {
  enabled: boolean;
  mode: string;
  introEnabled: boolean;
  suppressGreeting: boolean;
  /** AI will actually converse with the visitor (provider proven). */
  visitorFacing: boolean;
  /** AI may send the static intro first (no provider required). */
  introCapable: boolean;
  providerReady: boolean;
  /** Coarse, non-sensitive diagnosis. Never a provider/model/key. */
  reason: string;
  agentName: string | null;
  agentLogoUrl: string | null;
  disabledByPlatform: boolean;
  disabledMessage: string | null;
  // Owner-configurable text for the inline pre-chat card shown when the
  // AI hands off to a human mid-conversation. Empty = client falls back
  // to its own built-in copy.
  handoffPrechatMessageLocalized: Record<string, string>;
}

function aiAgentOff(): WidgetAiAgentInfo {
  return {
    enabled: false,
    mode: 'off',
    introEnabled: false,
    suppressGreeting: false,
    visitorFacing: false,
    introCapable: false,
    providerReady: false,
    reason: 'platform_disabled',
    agentName: null,
    agentLogoUrl: null,
    disabledByPlatform: false,
    disabledMessage: null,
    handoffPrechatMessageLocalized: {},
  };
}

// E12 — platform kill switch wins over workspace AI settings. When the
// platform disables AI Agent globally we MUST advertise it as disabled to
// the widget so it stops suppressing the generic greeting and never requests
// the AI intro.
function aiAgentDisabledByPlatform(platform: PlatformAiAgentSettings | null): WidgetAiAgentInfo {
  return {
    enabled: false,
    mode: 'off',
    introEnabled: false,
    suppressGreeting: false,
    visitorFacing: false,
    introCapable: false,
    providerReady: false,
    reason: 'platform_disabled',
    agentName: null,
    agentLogoUrl: null,
    disabledByPlatform: true,
    disabledMessage: platform?.disabled_message || null,
    handoffPrechatMessageLocalized: {},
  };
}

/**
 * The AI Agent as this request's visitor meets it. The snapshot knows the
 * settings; the answer to "does the AI answer now?" also needs the team's
 * state at this moment, so it is given here and never memoised: in the mode
 * "auto-reply when operators are offline" (runtimePolicy.ts, intro.ts) the AI
 * is silent while the team is online, and the widget then behaves as with an
 * AI that never answers visitors (the first form, or the queue, at once).
 * The platform's switch is read per request too: the snapshot may be minutes
 * old, a kill switch must not wait for it.
 */
function aiAgentNow(
  info: WidgetAiAgentInfo,
  aiPlatform: PlatformAiAgentSettings | null,
  teamState: AvailabilitySnapshot['state'],
): WidgetAiAgentInfo {
  if (aiPlatform && aiPlatform.ai_agent_enabled === false) return aiAgentDisabledByPlatform(aiPlatform);
  if (!answersOnlyWhileAway(info) || teamState === 'offline') return info;
  return { ...info, suppressGreeting: false, visitorFacing: false, introCapable: false, reason: 'operators_online' };
}

function answersOnlyWhileAway(info: WidgetAiAgentInfo): boolean {
  return info.mode === 'auto_reply_when_offline';
}

export interface TeamProfile {
  id: string;
  /**
   * The profile's own name, null without one. The stack's name is picked per
   * request, in the widget's language (shared/widgetTeam.ts widgetTeamName).
   */
  fullName: string | null;
  avatar: string | null;
}

/** What a page knows of the AI proactive nudge. */
interface PublicAiProactive {
  enabled: boolean;
  mode: string;
  /** The limits of a visit, sent while it is on (the server keeps them itself: aiNudge/evaluate.ts). */
  maxPerSession?: number;
  cooldownSeconds?: number;
  stopAfterDismiss?: boolean;
  /** Sent only when the workspace turned "stop once a conversation starts" off. */
  duringConversation?: true;
}

export interface WorkspaceWidgetSnapshot {
  builtAt: number;
  /** A read failed or an entitlement was unreadable: kept 5 s only. */
  degraded: boolean;
  /** null = the workspace does not exist (or could not be read). */
  workspace: { id: string; name: string | null } | null;
  /** The raw widget_settings row (null when missing or unreadable). */
  widgetRow: WidgetSettingsRow | null;
  /**
   * The widget_settings read failed (widgetRow is null for that reason, not
   * because there is no row): its origin allow-list is unknown, so the
   * bootstrap must not skip the origin check.
   */
  widgetRowUnreadable: boolean;
  /** DEFAULT_WIDGET_SETTINGS + the row, plan entitlements applied. */
  settings: WidgetSettingsRow | null;
  entitlements: WidgetEntitlements | null;
  branding: { logo_url?: string | null; logo_storage_key?: string | null; primary_color?: string | null } | null;
  poweredByPlanAllows: boolean;
  preChatFlags: Array<{ key: string; enabled: boolean | null }>;
  /** Published + active, sanitized; the end_at filter runs per request. */
  smart: { enabled: boolean; rules: PublicSmartRule[] };
  aiProactive: PublicAiProactive;
  aiAgent: WidgetAiAgentInfo;
  availabilityPrefs: WorkspaceAvailabilityPrefs;
  /** Lower-cased member ids, for `user:<id>` invalidation. */
  memberIds: Set<string>;
  /** The first four members' profiles, in the order they joined (shared/widgetTeam.ts); null = none. */
  team: TeamProfile[] | null;
  logoUrl: string | null;
  fabImageUrl: string | null;
  /** The uploaded pictures of the home cards, by storage key (empty without any). */
  homeImageUrls: ReadonlyMap<string, string>;
  /** The workspace's own forms that are on, with the plan (migration 462). */
  forms: SnapshotForms;
  /** The guided flows that are live, with the plan (migration 462b). */
  flowIds: string[];
  /** null = could not be read (resolves as every channel off). */
  callChannels: EffectiveCallChannels | null;
}

export interface WidgetPlatformSnapshot {
  builtAt: number;
  degraded: boolean;
  /** widget_platform_settings: the URL bases, welcome default and powered-by wording. */
  widget: Record<string, unknown> | null;
  /** The platform pre-chat policy (widget_platform_settings, else the legacy app_runtime_config key). */
  preChatPolicy: unknown;
  /** platform_branding_localized: locale → platform_name. */
  names: Map<string, string | null>;
  /**
   * The Super Admin's chat widget template catalog per edition
   * (widget_edition_settings.chat_templates, raw; shared/chatTemplateCatalog.ts
   * reads it). Empty when no edition has a row, or before migration 275.
   */
  chatTemplates: Partial<Record<Edition, unknown>>;
  /** False while widget_edition_settings does not exist (before 275). */
  chatTemplatesReady: boolean;
  /** The Super Admin's visitor languages per edition (shared/visitorLanguages.ts); empty before migration 461. */
  visitorLanguages: Partial<Record<Edition, VisitorLanguagePolicy>>;
  /** False while the column does not exist (before 461). */
  visitorLanguagesReady: boolean;
  /** Each brand's booking link (shared/widgetBooking.ts), for the platform's own workspace only; empty before migration 461c. */
  bookingUrls: Partial<Record<Edition, string>>;
  /** False while the column does not exist (before 461c). */
  bookingReady: boolean;
}

// ═══════════════════════════════════════════════════════════════════════
// Cache settings
// ═══════════════════════════════════════════════════════════════════════

const DEFAULT_TTL_MS = 60_000;
const DEGRADED_TTL_MS = 5_000;
const NEGATIVE_TTL_MS = 15_000;
const PLATFORM_TTL_MS = 30_000;
const QUOTA_TTL_MS = 60_000;
const STORE_ORDERS_TTL_MS = 60_000;
const DEFAULT_MAX_ENTRIES = 2000;
const DEFAULT_REBUILDS_PER_SEC = 25;

/** The fresh lifetime of a good workspace snapshot; 0 = caching off. */
export function widgetConfigCacheTtlMs(): number {
  return envNonNegativeInt('WIDGET_CONFIG_CACHE_TTL_MS') ?? DEFAULT_TTL_MS;
}

function cachingEnabled(): boolean {
  return widgetConfigCacheTtlMs() > 0;
}

/**
 * A lifetime capped by the configured TTL: a shorter WIDGET_CONFIG_CACHE_TTL_MS
 * shortens every cache here, 0 turns them all off.
 */
function capped(limitMs: number): number {
  const configured = envNonNegativeInt('WIDGET_CONFIG_CACHE_TTL_MS');
  return configured === null ? limitMs : Math.min(configured, limitMs);
}

function maxEntries(): number {
  const configured = envNonNegativeInt('WIDGET_CONFIG_CACHE_MAX');
  return configured && configured > 0 ? configured : DEFAULT_MAX_ENTRIES;
}

function rebuildsPerSecond(): number {
  return envNonNegativeInt('WIDGET_CONFIG_REBUILDS_PER_SEC') ?? DEFAULT_REBUILDS_PER_SEC;
}

/**
 * One key per workspace whatever the spelling (lib/workspaceId.ts); null for
 * a value that is no uuid at all, which is answered without a cache or query.
 */
function cacheKey(workspaceId: string): string | null {
  return canonicalWorkspaceId(workspaceId);
}

/** Rebuilds (waves 2-3, ~30 queries) per second, per process. */
const rebuildGate = new RateGate(
  'widget-config-snapshot',
  rebuildsPerSecond,
  () => Math.max(1, rebuildsPerSecond() * 2),
  5_000,
);

// ═══════════════════════════════════════════════════════════════════════
// Workspace snapshot
// ═══════════════════════════════════════════════════════════════════════

const snapshots = new MemoCache<WorkspaceWidgetSnapshot>({
  name: 'widget-config-snapshot',
  enabled: cachingEnabled,
  ttlMs: (snap) => {
    if (snap.degraded) return capped(DEGRADED_TTL_MS);
    // Not found, or found without a widget_settings row: a row created
    // right after (a new workspace, a SQL insert) shows within 15 s.
    if (!snap.workspace || !snap.widgetRow) return capped(NEGATIVE_TTL_MS);
    return widgetConfigCacheTtlMs();
  },
  max: maxEntries,
  isNegative: (snap) => !snap.workspace,
  negativeMax: () => Math.max(100, Math.floor(maxEntries() / 4)),
  keepPrevious: (previous, next) => next.degraded && !previous.degraded,
  // Only a good snapshot is served past its lifetime. A degraded or
  // not-found one (5 s / 15 s) is rebuilt in the foreground once it is old,
  // so a database blip, or a row created after the miss, cannot be served
  // for the 10 min stale window while background rebuilds are refused.
  serveStale: (snap) => !snap.degraded && !!snap.workspace && !!snap.widgetRow,
});

function emptySnapshot(builtAt: number, degraded: boolean): WorkspaceWidgetSnapshot {
  return {
    builtAt,
    degraded,
    workspace: null,
    widgetRow: null,
    widgetRowUnreadable: false,
    settings: null,
    entitlements: null,
    branding: null,
    poweredByPlanAllows: true,
    preChatFlags: [],
    smart: { enabled: false, rules: [] },
    aiProactive: { enabled: false, mode: 'off' },
    aiAgent: aiAgentOff(),
    availabilityPrefs: { memberIds: [], prefsByUser: new Map() },
    memberIds: new Set(),
    team: null,
    logoUrl: null,
    fabImageUrl: null,
    homeImageUrls: new Map(),
    forms: NO_SNAPSHOT_FORMS,
    flowIds: [],
    callChannels: null,
  };
}

/** The forms that are on; the departments a visitor may choose from only when one of them asks. */
async function loadSnapshotForms(config: ServerConfig, sb: ServiceClient, workspaceId: string): Promise<SnapshotForms> {
  const forms = await readWidgetForms(sb, workspaceId, { enabled: true });
  const asks = forms.some((f) => f.document.fields.some((field) => field.type === 'department' && field.state !== 'hidden'));
  if (!asks) return { forms, departments: [] };
  const { resolveWidgetVisibleDepartments } = await import('../calls/departments.js');
  const visible = await resolveWidgetVisibleDepartments(config, workspaceId, 'chat');
  return { forms, departments: visible.map((d) => ({ id: d.id, label: d.name })) };
}

async function buildAiAgentInfo(
  config: ServerConfig,
  workspaceId: string,
  platform: PlatformAiAgentSettings | null,
  aiSettings: { enabled?: unknown; mode?: unknown; ai_intro_enabled?: unknown; agent_name?: string | null; agent_logo_url?: string | null; metadata?: unknown } | null,
  handoffPrechatMessageLocalized: Record<string, string>,
  resolver: StorageUrlResolver,
): Promise<WidgetAiAgentInfo> {
  try {
    if (platform && platform.ai_agent_enabled === false) return aiAgentDisabledByPlatform(platform);
    if (!aiSettings) return aiAgentOff();
    const mode = String(aiSettings.mode || 'off');
    const introEnabled = aiSettings.ai_intro_enabled !== false;
    // P0-AI — ONE authoritative visitor-facing AI snapshot. `visitorFacing`
    // now genuinely means "the AI will converse with this visitor": it
    // requires a resolvable provider, so `provider_pending` no longer
    // suppresses the greeting for a workspace whose AI can only ever emit
    // a single canned line and then go silent. `introCapable` (all gates
    // except the provider) is what governs the static intro itself.
    const { resolveVisitorAiSnapshot } = await import('../ai-agent/visitorAiSnapshot.js');
    const aiSnapshot = await resolveVisitorAiSnapshot(config, workspaceId, {
      enabled: !!aiSettings.enabled,
      mode: mode as AgentMode,
    });
    return {
      enabled: !!aiSettings.enabled,
      mode,
      introEnabled,
      // Suppress the generic greeting only when the AI will actually
      // speak first AND can carry the conversation afterwards.
      suppressGreeting: aiSnapshot.visitorFacing && aiSnapshot.introCapable && introEnabled,
      visitorFacing: aiSnapshot.visitorFacing,
      introCapable: aiSnapshot.introCapable && introEnabled,
      providerReady: aiSnapshot.providerReady,
      reason: aiSnapshot.reason,
      agentName: aiSettings.agent_name || null,
      agentLogoUrl: await resolveAgentLogoUrl(config, workspaceId, aiSettings, resolver),
      disabledByPlatform: false,
      disabledMessage: null,
      handoffPrechatMessageLocalized,
    };
  } catch (e) {
    console.warn('[widget-config] ai_agent_settings lookup failed:', e instanceof Error ? e.message : e);
    return aiAgentOff();
  }
}

/**
 * Read everything, in parallel waves (a cold build is ~4 round trips, not
 * the ~20 sequential ones the two routes used to make per request):
 *   1. the workspace — a random id costs this one query;
 *   2. settings, branding, flags, plan, entitlements, members, AI settings,
 *      call channels;
 *   3. prefs, profiles (→ avatars), smart rules, nudge policy, AI snapshot,
 *      and ONE storage resolver for the logo, launcher image, agent logo and
 *      avatars.
 */
async function buildSnapshot(config: ServerConfig, workspaceId: string, ctx: MemoLoadContext): Promise<WorkspaceWidgetSnapshot> {
  const sb = getServiceClient(config);
  let degraded = false;
  const note = (error: unknown) => {
    if (error) degraded = true;
  };

  // ── Wave 1 ──
  const { data: workspace, error: workspaceError } = await sb
    .from('workspaces')
    .select('id, name')
    .eq('id', workspaceId)
    .maybeSingle();
  // An unreadable workspace reads as missing — as both routes always
  // treated it — but only for the degraded lifetime.
  if (workspaceError || !workspace) return emptySnapshot(Date.now(), !!workspaceError);

  // The expensive part is budgeted per process; a background refresh over
  // the budget is skipped (the stale entry stays), a request waits its turn.
  if (ctx.background) {
    if (!rebuildGate.tryAcquire()) throw new MemoBusyError('widget-config-snapshot');
  } else {
    await rebuildGate.acquire();
  }
  const builtAt = Date.now();

  // ── Wave 2 ──
  const [
    widgetResult,
    brandingResult,
    flagsResult,
    poweredByPlanAllows,
    entitlements,
    membersResult,
    aiMainResult,
    aiHandoffResult,
    callChannels,
    aiPlatform,
  ] = await Promise.all([
    readWidgetSettingsRow(sb, workspaceId),
    sb.from('workspace_branding')
      .select('logo_url, logo_storage_key, primary_color')
      .eq('workspace_id', workspaceId).maybeSingle(),
    sb.from('feature_flags').select('key, enabled').eq('workspace_id', workspaceId).in('key', Object.values(PRECHAT_FIELD_KEYS)),
    isPoweredByAllowedForPlan(sb, workspaceId),
    // Plan intersection — a downgrade must disable behaviours in widgets that
    // are already embedded on customer sites, not just hide the operator UI.
    resolveWidgetEntitlements(config, workspaceId).catch((err: unknown) => {
      console.error('[widget/config] entitlement resolution failed', err);
      return null;
    }),
    // The chat columns decide who counts for online/offline (CHAT_MEMBER_COLUMNS).
    readChatMemberRows<ChatMemberRow & { created_at?: string | null }>(sb, workspaceId, ['created_at']),
    sb.from('ai_agent_settings')
      .select('enabled, mode, ai_intro_enabled, agent_name, agent_logo_url, metadata')
      .eq('workspace_id', workspaceId)
      .maybeSingle(),
    // Best-effort, separate from the query above on purpose: this column
    // ships in a migration that may not be applied to every environment
    // yet. Fetching it in the SAME select as the fields above would make
    // one missing column fail the whole lookup — which previously broke
    // suppressGreeting entirely. Its error is therefore not "degraded".
    (async () => {
      try {
        return await sb
          .from('ai_agent_settings')
          .select('handoff_prechat_message_localized')
          .eq('workspace_id', workspaceId)
          .maybeSingle();
      } catch {
        return { data: null, error: null };
      }
    })(),
    loadEffectiveCallChannels(config, workspaceId).catch(() => {
      degraded = true;
      return null;
    }),
    getPlatformAiAgentSettings(config).catch(() => null),
  ]);

  const widgetRow = widgetResult.error ? null : widgetResult.data ?? null;
  note(widgetResult.error);
  note(brandingResult.error);
  note(flagsResult.error);
  note(membersResult.error);
  note(aiMainResult.error);
  if (!entitlements || entitlements.degraded) degraded = true;
  // An unresolved platform AI lookup reads as "AI off" — never for long.
  if (aiPlatform && isPlatformSettingsLookupFailed(aiPlatform)) degraded = true;

  const settings = widgetRow
    ? (entitlements
      ? applyWidgetEntitlementsToSettings({ ...DEFAULT_WIDGET_SETTINGS, ...widgetRow }, entitlements)
      : { ...DEFAULT_WIDGET_SETTINGS, ...widgetRow })
    : null;
  const memberRows = (membersResult.data || []) as Array<ChatMemberRow & { created_at?: string | null }>;
  const memberIds = memberRows
    .map((m) => m.user_id)
    .filter((id): id is string => !!id);
  const branding = brandingResult.data ?? null;
  const aiSettings = aiMainResult.data ?? null;
  const hpRow = aiHandoffResult.data as { handoff_prechat_message_localized?: unknown } | null;
  const handoffPrechatMessageLocalized = hpRow && hpRow.handoff_prechat_message_localized
    && typeof hpRow.handoff_prechat_message_localized === 'object'
    ? hpRow.handoff_prechat_message_localized as Record<string, string>
    : {};

  // GET /config needs the rest only for an enabled widget; bootstrap needs
  // the prefs unless the widget is switched off.
  const forConfig = !!settings && !!widgetRow?.enabled;
  const needsPrefs = widgetRow?.enabled !== false;
  const smartOn = forConfig && settings.smart_engagement_enabled === true;
  const resolver = createStorageUrlResolver(config);

  // ── Wave 3 ──
  const chatMemberIdsRead: Promise<string[] | undefined> = needsPrefs && memberIds.length
    ? chatReceivingMemberIds(config, workspaceId, memberRows)
    : Promise.resolve(undefined);
  const [prefsResult, chatMemberIds, teamResult, smart, aiProactive, aiAgent, logoUrl, fabImageUrl, homeImageUrls, forms, flowIds] = await Promise.all([
    needsPrefs && memberIds.length
      ? readGlobalAvailabilityPrefs(sb, memberIds)
      : Promise.resolve({ data: [] as AvailabilityPrefsRow[], error: null }),
    chatMemberIdsRead,
    // The team stack is the members who receive chats (shared/widgetTeam.ts),
    // the same people the widget's online/offline counts.
    forConfig
      ? chatMemberIdsRead.then((ids) => {
        const receiving = new Set(ids ?? []);
        const rows = memberRows.filter((m) => !!m.user_id && receiving.has(m.user_id));
        return loadTeam(sb, resolver, widgetTeamMembers(rows).map((m) => m.user_id as string));
      })
      : Promise.resolve({ team: null, error: false }),
    // Smart Engagement rules (active + published only). Failure here must
    // never take down /config — the helper already degrades to an empty list.
    forConfig
      ? loadPublishedSmartRules(sb, workspaceId, smartOn)
      : Promise.resolve({ enabled: false, rules: [] as PublicSmartRule[], error: false }),
    // AI Proactive Nudge — only PublicAiProactive ever reaches the browser:
    // the limits in use, so that a page stops asking when the server would
    // refuse. Guidance text, path targeting and platform ceilings stay
    // server-side;
    // POST /api/widget/nudge/evaluate re-resolves the full policy itself on
    // every call, so a stale/forged client value here can only ever waste
    // one harmless round-trip, never bypass a limit.
    smartOn
      ? resolveEffectiveAiNudgePolicy(config, workspaceId).then(
        (policy) => {
          // An unresolved policy (a failed lookup) is off, and kept briefly.
          const reason = policy.unavailableReason || '';
          if (reason === 'unresolved' || reason.endsWith(PLATFORM_STATUS_UNAVAILABLE)) degraded = true;
          return {
            enabled: policy.available,
            mode: policy.mode as string,
            ...(policy.available ? {
              maxPerSession: policy.maxPerSession,
              cooldownSeconds: policy.cooldownSeconds,
              stopAfterDismiss: policy.stopAfterDismiss,
            } : {}),
            ...(policy.available && !policy.stopAfterConversation ? { duringConversation: true as const } : {}),
          };
        },
        () => ({ enabled: false, mode: 'off' }),
      )
      : Promise.resolve({ enabled: false, mode: 'off' }),
    forConfig
      ? buildAiAgentInfo(config, workspaceId, aiPlatform, aiSettings, handoffPrechatMessageLocalized, resolver)
      : Promise.resolve(aiAgentOff()),
    // `widget_settings.logo_url` is an operator-typed external link and is
    // kept as-is; the workspace's own uploaded logo is derived from its
    // storage key so it follows a provider promotion with no row rewrite.
    forConfig
      ? (async () => settings.logo_url
        || (await resolver.workspace(workspaceId, branding?.logo_storage_key))
        || null)()
      : Promise.resolve(null),
    // Optional launcher image. DERIVED from the stored key for whichever
    // provider is primary right now, so promoting a new one needs no row
    // rewritten. The legacy `fab_image_url` tail is a deprecated read-only
    // fallback for rows uploaded before the key column existed.
    forConfig
      ? (async () => (await resolver.workspace(workspaceId, settings.fab_image_storage_key))
        ?? (typeof settings.fab_image_url === 'string' && /^https?:\/\//i.test(settings.fab_image_url.trim())
          ? settings.fab_image_url.trim()
          : null))()
      : Promise.resolve(null),
    // The home cards' uploaded pictures, derived the same way.
    homeCardImageUrls(resolver, workspaceId, forConfig ? readHomeCards(settings.home_cards, workspaceId) : []),
    // The workspace's own forms: read only for a plan that has them. A failed
    // read leaves the widget its own forms, for the degraded lifetime.
    forConfig && planHasForms(entitlements)
      ? loadSnapshotForms(config, sb, workspaceId).catch((err: unknown) => {
        console.error('[widget/config] forms read failed', err instanceof Error ? err.message : err);
        degraded = true;
        return NO_SNAPSHOT_FORMS;
      })
      : Promise.resolve(NO_SNAPSHOT_FORMS),
    // The live flows, likewise: a failed read starts none.
    forConfig && planHasFlows(entitlements)
      ? readLiveFlowIds(sb, workspaceId).catch((err: unknown) => {
        console.error('[widget/config] flows read failed', err instanceof Error ? err.message : err);
        degraded = true;
        return [] as string[];
      })
      : Promise.resolve([] as string[]),
  ]);
  note(prefsResult.error);
  if (teamResult.error || smart.error) degraded = true;

  const prefsByUser = new Map<string, AvailabilityPrefsRow>();
  for (const r of (prefsResult.data || []) as AvailabilityPrefsRow[]) {
    if (r.user_id) prefsByUser.set(r.user_id, r);
  }

  return {
    builtAt,
    degraded,
    workspace: { id: String(workspace.id), name: workspace.name ?? null },
    widgetRow,
    widgetRowUnreadable: !!widgetResult.error,
    settings,
    entitlements,
    branding,
    poweredByPlanAllows,
    preChatFlags: (flagsResult.data || []) as Array<{ key: string; enabled: boolean | null }>,
    smart: { enabled: smart.enabled, rules: smart.rules },
    aiProactive,
    aiAgent,
    availabilityPrefs: { memberIds, prefsByUser, chatMemberIds, ...(membersResult.error || prefsResult.error || widgetResult.error ? { unread: true as const } : {}) },
    memberIds: new Set(memberIds.map((id) => id.toLowerCase())),
    team: teamResult.team,
    logoUrl,
    fabImageUrl,
    homeImageUrls,
    forms,
    flowIds,
    callChannels,
  };
}

/**
 * The team stack's members (shared/widgetTeam.ts: the first four to join,
 * `teamIds` in that order) with their names and avatars, in that order
 * whatever order the profiles come back in.
 */
async function loadTeam(
  sb: ServiceClient,
  resolver: StorageUrlResolver,
  teamIds: string[],
): Promise<{ team: TeamProfile[] | null; error: boolean }> {
  if (!teamIds.length) return { team: null, error: false };
  const { data: profiles, error } = await sb
    .from('profiles').select('id, full_name, avatar_storage_key')
    .in('id', teamIds);
  if (!profiles) return { team: null, error: !!error };
  const byId = new Map((await hydrateUserAvatars(resolver, profiles)).map((p) => [p.id, p]));
  return {
    team: teamIds.filter((id) => byId.has(id)).map((id) => {
      const p = byId.get(id);
      return { id: p.id, fullName: p.full_name || null, avatar: p.avatar_url };
    }),
    error: !!error,
  };
}

/**
 * The workspace's snapshot: from memory when fresh, else (single flight)
 * built. Throws only when a build throws and no entry ≤10 min old exists.
 */
export function getWorkspaceWidgetSnapshot(config: ServerConfig, workspaceId: string): Promise<WorkspaceWidgetSnapshot> {
  const key = cacheKey(workspaceId);
  // Not a uuid in any spelling: no such workspace, and nothing to cache.
  if (!key) return Promise.resolve(emptySnapshot(Date.now(), false));
  return snapshots.get(key, (ctx) => buildSnapshot(config, key, ctx));
}

export { MemoBusyError as WidgetConfigBusyError };

// ═══════════════════════════════════════════════════════════════════════
// Platform snapshot and quota
// ═══════════════════════════════════════════════════════════════════════

const platformCache = new MemoCache<WidgetPlatformSnapshot>({
  name: 'widget-platform-snapshot',
  enabled: cachingEnabled,
  ttlMs: (snap) => capped(snap.degraded ? DEGRADED_TTL_MS : PLATFORM_TTL_MS),
  max: () => 1,
  keepPrevious: (previous, next) => next.degraded && !previous.degraded,
  serveStale: (snap) => !snap.degraded,
});

/**
 * The last catalog read that succeeded in this process. It outlives
 * `platformCache.clear()` (every `platform` publish, a Super Admin save
 * included), so a failed read right after one keeps the workspaces' templates
 * instead of switching every visitor to the edition default for the degraded
 * lifetime. A process that has never read it has nothing to keep.
 */
let lastGoodChatTemplates: { builtAt: number; byEdition: Partial<Record<Edition, unknown>>; ready: boolean } | null = null;
/** The visitor languages' last good read, for the same reason. */
let lastGoodVisitorLanguages: { builtAt: number; byEdition: Partial<Record<Edition, VisitorLanguagePolicy>>; ready: boolean } | null = null;
/** The booking links' last good read, likewise. */
let lastGoodBooking: { builtAt: number; byEdition: Partial<Record<Edition, string>>; ready: boolean } | null = null;

async function loadPlatformSnapshot(config: ServerConfig): Promise<WidgetPlatformSnapshot> {
  const builtAt = Date.now();
  const sb = getServiceClient(config);
  const [widgetResult, preChat, namesResult, templateRows, languageRows, bookingRows] = await Promise.all([
    // Single source of truth for widget URLs — never read platform_domains/branding for these.
    sb.from('widget_platform_settings')
      .select('widget_loader_base_url, widget_asset_base_url, widget_public_base_url, widget_api_base_url, default_welcome_message, powered_by_enabled, powered_by_text, powered_by_brand_text, powered_by_url')
      .limit(1).maybeSingle(),
    loadPlatformPreChatPolicy(sb),
    // Platform identity for the powered-by footer and platform_display_name.
    // NEVER the workspace row. platform_name lives on
    // platform_branding_localized ('en' is the terminal fallback).
    sb.from('platform_branding_localized').select('locale, platform_name'),
    // The chat widget template catalog: its own read, tolerant of a database
    // from before migration 275 (no table = no catalog = the edition's
    // default template, as before). A failed read marks the snapshot
    // degraded (5 s) and serves the last good catalog meanwhile.
    readChatTemplateRows(sb),
    // The visitor languages, read apart: their column is newer (461).
    readVisitorLanguageRows(sb),
    // The brands' booking links, apart for the same reason (461c).
    readBookingRows(sb),
  ]);
  // An older build finishing late never replaces a newer good read.
  if (!templateRows.error && (!lastGoodChatTemplates || lastGoodChatTemplates.builtAt <= builtAt)) {
    lastGoodChatTemplates = { builtAt, byEdition: templateRows.byEdition, ready: templateRows.ready };
  }
  const catalogRows = templateRows.error && lastGoodChatTemplates ? lastGoodChatTemplates : templateRows;
  if (!languageRows.error && (!lastGoodVisitorLanguages || lastGoodVisitorLanguages.builtAt <= builtAt)) {
    lastGoodVisitorLanguages = { builtAt, byEdition: languageRows.byEdition, ready: languageRows.ready };
  }
  const languages = languageRows.error && lastGoodVisitorLanguages ? lastGoodVisitorLanguages : languageRows;
  if (!bookingRows.error && (!lastGoodBooking || lastGoodBooking.builtAt <= builtAt)) {
    lastGoodBooking = { builtAt, byEdition: bookingRows.byEdition, ready: bookingRows.ready };
  }
  const booking = bookingRows.error && lastGoodBooking ? lastGoodBooking : bookingRows;
  if (namesResult.error) {
    console.warn('[widget] platform brand name lookup failed:', namesResult.error.message);
  }
  const names = new Map<string, string | null>();
  for (const row of (namesResult.data || []) as Array<{ locale?: string | null; platform_name?: string | null }>) {
    if (row.locale) names.set(row.locale, row.platform_name ?? null);
  }
  return {
    builtAt,
    degraded: !!widgetResult.error || preChat.error || !!namesResult.error || templateRows.error || languageRows.error || bookingRows.error,
    widget: (widgetResult.data as Record<string, unknown> | null) ?? null,
    preChatPolicy: preChat.value,
    names,
    chatTemplates: catalogRows.byEdition,
    chatTemplatesReady: catalogRows.ready,
    visitorLanguages: languages.byEdition,
    visitorLanguagesReady: languages.ready,
    bookingUrls: booking.byEdition,
    bookingReady: booking.ready,
  };
}

export function getWidgetPlatformSnapshot(config: ServerConfig): Promise<WidgetPlatformSnapshot> {
  return platformCache.get('platform', () => loadPlatformSnapshot(config));
}

/** The edition's chat widget template catalog, from a platform snapshot (no I/O). */
export function chatTemplateCatalogOf(platform: WidgetPlatformSnapshot, edition: Edition | null): ChatTemplateCatalog {
  return resolveChatTemplateCatalog(edition, platform.chatTemplates?.[edition ?? 'iran']);
}

/**
 * The running platform's chat widget template catalog, as visitors get it
 * (the platform snapshot, 30 s; a Super Admin save clears it everywhere).
 * `ready` is false before migration 275. For the dashboard routes.
 */
export async function getChatTemplateCatalog(
  config: ServerConfig,
): Promise<{ catalog: ChatTemplateCatalog; edition: Edition | null; ready: boolean }> {
  const [platform, edition] = await Promise.all([getWidgetPlatformSnapshot(config), getPlatformEditionOrNull(config)]);
  return { catalog: chatTemplateCatalogOf(platform, edition), edition, ready: platform.chatTemplatesReady !== false };
}

export interface EffectiveChatTemplate {
  id: string;
  /** null only for an id no descriptor knows (never one the catalog resolves). */
  descriptor: ChatWidgetTemplate | null;
  options: ChatTemplateOptions;
}

/**
 * The chat widget template a workspace's visitors wear and its options (no
 * I/O): the workspace's choice while the edition's catalog has it enabled
 * (`settings` has the plan applied: without widget_appearance the choice reads
 * as none), else the catalog's default. The same answer GET /config gives.
 */
export function resolveEffectiveChatTemplate(
  platform: WidgetPlatformSnapshot,
  edition: Edition | null,
  settings: WidgetSettingsRow | null,
  /** The plan's answer for the options that have a key of their own, whoever set them; null (unread): none of them. */
  entitlements: WidgetEntitlements | null,
): EffectiveChatTemplate {
  const catalog = chatTemplateCatalogOf(platform, edition);
  const chosen = settings as { widget_template_id?: string | null; widget_template_options?: unknown } | null;
  const id = resolveWidgetTemplateId(resolveEditionWidgetTemplateId(edition, chosen?.widget_template_id, catalog));
  return {
    id,
    descriptor: chatWidgetTemplate(id),
    options: templateOptionsForPlan(id, resolveChatTemplateOptions(catalog, id, chosen?.widget_template_options), templateOptionsPlan(entitlements)),
  };
}

/**
 * The visitor's preferred language (an Accept-Language header, by its
 * q-values, ties in order) among `platformLocales`, as a base tag; '' when
 * none of them is wanted. Reads at most 20 entries.
 */
export function preferredPlatformLocale(header: unknown, platformLocales: readonly string[]): string {
  if (typeof header !== 'string' || !header) return '';
  const wanted = header.split(',').slice(0, 20).map((part, i) => {
    const [tag, ...params] = part.trim().split(';');
    const qParam = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    return { base: (tag || '').trim().toLowerCase().split('-')[0], q: Number.isFinite(q) ? q : 0, i };
  }).filter((w) => w.base && w.base !== '*' && w.q > 0).sort((a, b) => b.q - a.q || a.i - b.i);
  for (const w of wanted) if (platformLocales.includes(w.base)) return w.base;
  return '';
}

/** A visitor's language, never past the platform's: its base tag when offered, else the platform's first. */
const clampToPlatform = (loc: string | null | undefined, platformLocales: readonly string[]): string => {
  const base = String(loc || '').toLowerCase().split('-')[0];
  return base && platformLocales.includes(base) ? base : platformLocales[0] || 'en';
};

/**
 * The language a visitor's widget speaks: the workspace's own choice, else
 * ('auto', the default) the visitor's browser language when the platform
 * offers it, else the workspace's.
 */
export function widgetLocaleFor(
  ws: { widget_language?: string | null; locale?: string | null },
  acceptLanguage: unknown,
  platformLocales: readonly string[],
): string {
  const auto = !ws.widget_language || ws.widget_language === 'auto';
  return clampToPlatform(auto ? preferredPlatformLocale(acceptLanguage, platformLocales) || ws.locale : ws.widget_language, platformLocales);
}

/** The Super Admin's visitor languages of an edition, from a platform snapshot; none for an edition that cannot be read. */
export function editionVisitorLanguagePolicy(platform: WidgetPlatformSnapshot, edition: Edition | null): VisitorLanguagePolicy {
  return (edition && platform.visitorLanguages?.[edition]) || NO_VISITOR_LANGUAGE_POLICY;
}

/** The same for one workspace: none while its plan does not have them, or cannot be read. */
export function visitorLanguagePolicyOf(
  platform: WidgetPlatformSnapshot, edition: Edition | null, entitlements: WidgetEntitlements | null,
): VisitorLanguagePolicy {
  if (!planGives(entitlements, WIDGET_VISITOR_LANGUAGES_KEY)) return NO_VISITOR_LANGUAGE_POLICY;
  return editionVisitorLanguagePolicy(platform, edition);
}

/**
 * The language a visitor reads the chat widget in (`ui_language` in the body
 * of POST /bootstrap or the query of GET /config is their own pick), or null
 * while the Super Admin has set none up: the widget then speaks as
 * widgetLocaleFor says.
 */
export function visitorLanguageOf(
  req: Request,
  settings: { widget_language?: unknown; widget_languages?: unknown; locale?: unknown },
  platform: WidgetPlatformSnapshot,
  edition: Edition | null,
  entitlements: WidgetEntitlements | null,
): WidgetVisitorLanguage | null {
  const asked = (req?.body as { ui_language?: unknown } | undefined)?.ui_language ?? req?.query?.ui_language;
  return widgetVisitorLanguage({
    policy: visitorLanguagePolicyOf(platform, edition, entitlements),
    workspace: settings,
    choice: typeof asked === 'string' ? asked.slice(0, 35) : undefined,
    header: req?.headers?.['accept-language'],
    shipped: isVisitorLanguageShipped,
  });
}

/**
 * The language of the bootstrap's own availability: the visitor's, else what
 * the request says as before: a language only a pack has is then one the
 * widget does not know (`und`), read as English and never as the pack's words
 * or as what the owner wrote for English visitors.
 */
export function bootstrapLocaleHint(
  req: Request, hint: string, { settings, entitlements }: Pick<WorkspaceWidgetSnapshot, 'settings' | 'entitlements'>, platform: WidgetPlatformSnapshot, edition: Edition | null,
): string {
  const language = settings ? visitorLanguageOf(req, settings as never, platform, edition, entitlements) : null;
  return language?.id ?? (isPackLanguage(resolveVisitorLanguage(hint)) ? 'und' : hint);
}

/**
 * widgetLocaleFor a request of the widget, from the cached snapshot; null when
 * the settings cannot be read. This is the AI's reading (and the offline
 * form's): the region's languages only, never the visitor's own pick of a
 * widget language. A workspace that fixed its widget to a language the region
 * does not have reads as automatic here, not as the region's first one.
 */
export async function visitorWidgetLocale(
  config: ServerConfig, workspaceId: string, acceptLanguage: unknown,
): Promise<string | null> {
  try {
    const [snap, platformLocales] = await Promise.all([
      getWorkspaceWidgetSnapshot(config, workspaceId), getPlatformAllowedLocales(config),
    ]);
    if (!snap.settings) return null;
    const settings = snap.settings as { widget_language?: string | null; locale?: string | null };
    const outside = isPackLanguage(settings.widget_language) && !platformLocales.includes(String(settings.widget_language).toLowerCase());
    return widgetLocaleFor(outside ? { ...settings, widget_language: 'auto' } : settings, acceptLanguage, platformLocales);
  } catch {
    return null;
  }
}

/**
 * resolveEffectiveChatTemplate for a workspace, from the cached snapshots (no
 * query on a hit): what the server reads before serving or writing anything
 * for a template's feature (the closed line, the rating after a chat, the
 * transcript by email), so it never disagrees with the widget the visitor
 * has. Throws only when the snapshot build does (as GET /config would fail).
 *
 * Without widget settings (no row, or a read that failed: the degraded
 * snapshot's few seconds) GET /config serves no widget, and the choice is
 * unknown: it reads as the edition's own template (`default` / `intl`), never
 * the catalog's default, so a workspace that chose `default` is not taken
 * for Template 2 while its row cannot be read.
 */
export async function workspaceChatTemplate(config: ServerConfig, workspaceId: string): Promise<EffectiveChatTemplate> {
  const [snap, platform, edition] = await Promise.all([
    getWorkspaceWidgetSnapshot(config, workspaceId),
    getWidgetPlatformSnapshot(config),
    getPlatformEditionOrNull(config),
  ]);
  if (!snap.settings) {
    const id = EDITION_CHAT_WIDGET_TEMPLATES[edition ?? 'iran'].default;
    return { id, descriptor: chatWidgetTemplate(id), options: {} };
  }
  return resolveEffectiveChatTemplate(platform, edition, snap.settings, snap.entitlements);
}

const quotaCache = new MemoCache<boolean | null>({
  name: 'widget-quota-full',
  enabled: cachingEnabled,
  ttlMs: () => capped(QUOTA_TTL_MS),
  max: maxEntries,
});

/** resolveConversationQuotaFull, cached 60 s per workspace (usage has no write hook). */
export function getQuotaFull(config: ServerConfig, workspaceId: string): Promise<boolean | null> {
  const key = cacheKey(workspaceId);
  if (!key) return Promise.resolve(null);
  return quotaCache.get(key, () => resolveConversationQuotaFull(config, key));
}

// ─── Track order (t2 home row): `config.commerce` ──────────────────────

/** Healths in which the gateway (or the store) refuses every call. */
const UNUSABLE_STORE_HEALTH: ReadonlySet<string> = new Set([
  'disconnected', 'protocol_mismatch', 'plugin_outdated', 'stale_origin', 'authentication_error',
]);

/**
 * Can this connection answer the track-order row's message (an order-status
 * question about the visitor's latest order)? The plan entitlement that turn
 * needs, or null: the same gates the AI's commerce stage meets on that turn
 * (commerce-tools/runner.ts, directRunner.ts, commerce/gateway.ts), read
 * from the row alone.
 *
 *  - a store-family provider (WHMCS is billing: no), not revoked and not
 *    switched off in Plugins, in a health the gateway accepts, with
 *    `orders.read` negotiated;
 *  - the owner allows orders, and, for an indexed store (WooCommerce), the
 *    customer's order history (the latest-order read) on a synced catalogue;
 *  - a direct store (OpenCart) only while the platform's OpenCart policy is
 *    on and does not switch orders off.
 */
export function trackOrderEntitlementFor(
  row: Pick<CommerceConnectionRow, 'provider_type' | 'revoked_at' | 'paused' | 'health' | 'capabilities' | 'permissions' | 'catalog_ready'> | null | undefined,
  openCartPolicy: { enabled: boolean; sections: Record<string, boolean> } | null,
): 'commerce_customer_history' | 'commerce_orders' | null {
  if (!row || row.revoked_at || row.paused) return null;
  const descriptor = getProviderDescriptor(String(row.provider_type ?? ''));
  if (!descriptor || descriptor.family !== 'store') return null;
  if (UNUSABLE_STORE_HEALTH.has(String(row.health ?? ''))) return null;
  if (!Array.isArray(row.capabilities) || !row.capabilities.includes('orders.read')) return null;
  const permissions = (row.permissions ?? {}) as Record<string, unknown>;
  if (permissions.orders !== true) return null;
  if (isDirectProvider(row.provider_type)) {
    if (!openCartPolicy?.enabled || openCartPolicy.sections.orders === false) return null;
    return 'commerce_orders';
  }
  if (row.catalog_ready !== true || permissions.customer_history !== true) return null;
  return 'commerce_customer_history';
}

interface StoreOrdersAnswer {
  trackOrder: boolean;
  /** A read failed: answered "no row" for a few seconds only. */
  degraded: boolean;
}

const storeOrdersCache = new MemoCache<StoreOrdersAnswer>({
  name: 'widget-store-orders',
  enabled: cachingEnabled,
  ttlMs: (answer) => capped(answer.degraded ? DEGRADED_TTL_MS : STORE_ORDERS_TTL_MS),
  serveStale: (answer) => !answer.degraded,
  max: maxEntries,
});

async function resolveStoreOrders(config: ServerConfig, workspaceId: string): Promise<StoreOrdersAnswer> {
  try {
    const rows = await listWorkspaceConnections(config, workspaceId);
    if (!rows.length) return { trackOrder: false, degraded: false };
    const policy = rows.some((r) => isDirectProvider(r.provider_type)) ? await getOpenCartPolicy(config) : null;
    const features = new Set<string>();
    for (const row of rows) {
      const feature = trackOrderEntitlementFor(row, policy);
      if (feature) features.add(feature);
    }
    if (!features.size) return { trackOrder: false, degraded: false };
    const entitled = (feature: string) => checkEntitlementFromDB(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, feature, {
      selfHostBillingUnlimited: config.selfHostBillingUnlimited,
    }).then((r) => r.allowed === true);
    const [moduleOk, ...featureOk] = await Promise.all([entitled('commerce'), ...[...features].map(entitled)]);
    return { trackOrder: moduleOk && featureOk.some(Boolean), degraded: false };
  } catch (err) {
    console.warn('[widget-config] store order check failed:', err instanceof Error ? err.message : err);
    return { trackOrder: false, degraded: true };
  }
}

/**
 * Whether the workspace has a store the AI can answer "track my order" for
 * (trackOrderEntitlementFor + the plan), cached 60 s per workspace and
 * dropped on `widget:<ws>` (published on a connection's disconnect,
 * permission change, pairing and health change; what the sync worker finds
 * rides the TTL). Never throws: any failure reads as false.
 */
export async function getStoreOrders(config: ServerConfig, workspaceId: string): Promise<boolean> {
  const key = cacheKey(workspaceId);
  if (!key) return false;
  try {
    return (await storeOrdersCache.get(key, () => resolveStoreOrders(config, key))).trackOrder;
  } catch {
    return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// Per-request payloads (no I/O)
// ═══════════════════════════════════════════════════════════════════════

export interface WidgetConfigInputs {
  config: ServerConfig;
  req: Request;
  workspaceId: string;
  snap: WorkspaceWidgetSnapshot;
  platform: WidgetPlatformSnapshot;
  edition: Edition | null;
  platformLocales: string[];
  /** getPlatformAiAgentSettings(), or null when it failed. */
  aiPlatform: PlatformAiAgentSettings | null;
  quotaFull: boolean | null;
  now: Date;
}

/**
 * The language a text for the visitor is written in when it has only the
 * region's languages (the AI's, an e-mail's): the one the page says
 * (`asked`), as far as the region has it, else visitorWidgetLocale. A widget
 * that speaks a visitor language pack says that one here.
 */
export async function visitorTextLocale(
  config: ServerConfig, workspaceId: string, asked: unknown, acceptLanguage: unknown,
): Promise<string | null> {
  const base = typeof asked === 'string' ? asked.trim().toLowerCase().split(/[-_]/)[0] : '';
  if (base && (await getPlatformAllowedLocales(config)).includes(base)) return base;
  return visitorWidgetLocale(config, workspaceId, acceptLanguage);
}

/** `config.language`: the language the widget speaks and, while the visitor may choose, the choices. */
export interface WidgetLanguageConfig {
  id: string;
  dir: 'ltr' | 'rtl';
  intl: string;
  /** The loader's own sentences (loader.js LOADER_STRINGS), for a pack language only: it carries en, fa and tr. */
  loader?: Record<string, string>;
  /** Two or more languages to choose from, this one included; absent = no selector. */
  options?: Array<{ id: string; name: string; dir: 'ltr' | 'rtl' }>;
  /** This language's own file (`window.__gs_i18n[id]`), which a switch in the page loads; with `options` only. */
  packUrl?: string;
  /** The selector's stylesheet; with `options` only. */
  styleUrl?: string;
}

function visitorLanguageConfig(ui: WidgetVisitorLanguage, assetUrl: (name: string | null) => string | null): WidgetLanguageConfig {
  const { id, dir, intl } = visitorLanguage(ui.id);
  const loader = visitorPackWords(id, 'loader');
  // Only a language whose own file this build has can be switched to.
  const options = ui.options.filter((option) => !!assetUrl(visitorLanguageAssets(option)?.pack ?? null));
  const packUrl = assetUrl(visitorLanguageAssets(id)?.pack ?? null);
  return {
    id, dir, intl,
    ...(loader ? { loader } : {}),
    ...(options.length > 1 && packUrl ? {
      options: options.map((option) => { const row = visitorLanguage(option); return { id: row.id, name: row.name, dir: row.dir }; }),
      packUrl,
      styleUrl: assetUrl(getWidgetAssetName('runtime-lang.css')) ?? undefined,
    } : {}),
  };
}

/**
 * The GET /api/widget/config body (and POST /bootstrap's inline `config`),
 * from the snapshot. Moved from the route; the output is unchanged apart
 * from the asset URLs (widgetAssetUrl) and the additive `modules.rt_*`.
 */
export async function buildWidgetConfigBody(input: WidgetConfigInputs): Promise<{ status: number; body: Record<string, unknown> }> {
  const { config, req, workspaceId, snap, platform, edition, platformLocales, aiPlatform, quotaFull, now } = input;
  const widget = snap.widgetRow;
  if (!widget) {
    return { status: 404, body: { error: 'Widget not found or not configured' } };
  }

  if (!widget.enabled) {
    return { status: 200, body: { enabled: false } };
  }

  const ws = snap.settings;
  const widgetEntitlements = snap.entitlements;
  const branding = snap.branding;
  const platformWidget = platform.widget as Record<string, string | boolean | null> | null;
  const platformBranding = platform.names.has('en') ? { platform_name: platform.names.get('en') } : null;
  const poweredByPlanAllows = snap.poweredByPlanAllows;
  const workspace = snap.workspace;

  const smartPayload = {
    enabled: snap.smart.enabled,
    rules: snap.smart.rules.filter((rule) => isSmartRuleUnexpired(rule, now.getTime())),
  };

  // The platform switches are read per request (15 s cache): the snapshot
  // may be minutes old, a kill switch must not wait for it (aiAgentNow too).
  const aiProactiveSnapshot: PublicAiProactive = aiPlatform?.ai_proactive_nudge_enabled !== true
    ? { enabled: false, mode: 'off' }
    : { ...snap.aiProactive };

  // The team, with who of it is online; named below, in the widget's language.
  let teamOnline: Array<{ profile: TeamProfile; online: boolean }> = [];
  if (snap.team) {
    // (Their status unread: nobody gets a dot, as the panel says neither online nor away.)
    // Resolve who's online right now so the widget can render a green status
    // dot on each avatar. Visitor-facing dots follow CUSTOMER availability
    // (manual status + schedule), never connection state.
    const presenceByUser = new Map<string, 'online' | 'offline'>();
    try {
      const { available } = snap.availabilityPrefs.unread ? { available: [] } : await listCustomerAvailableOperators(config, workspaceId, now, snap.availabilityPrefs);
      for (const op of available) presenceByUser.set(op.user_id, 'online');
    } catch { /* presence is cosmetic — never fail the bootstrap */ }
    teamOnline = snap.team.map((p) => ({ profile: p, online: presenceByUser.get(p.id) === 'online' }));
  }

  const apiBase = resolveWidgetApiBase({
    widgetApiBaseUrl: platformWidget?.widget_api_base_url as string | null | undefined,
    platformApiBaseUrl: null,
    requestBaseUrl: getRequestBaseUrl(req),
    allowRequestFallback: !platformWidget?.widget_api_base_url,
  });
  const assetBase = resolveWidgetAssetBase({
    widgetBaseUrl: platformWidget?.widget_asset_base_url as string | null | undefined,
    widgetLoaderBaseUrl: platformWidget?.widget_loader_base_url as string | null | undefined,
    widgetPublicBaseUrl: platformWidget?.widget_public_base_url as string | null | undefined,
    assetBaseUrl: platformWidget?.widget_asset_base_url as string | null | undefined,
    loaderAssetBase: getLoaderAssetBase(req),
  });

  const runtimeCssName = getWidgetAssetName('runtime.css');
  const callRuntimeJsName = getWidgetAssetName('runtime-call.js');
  // Presentation layer — registry + active template assets. Widget Core
  // ships no markup, so these are part of the required boot payload.
  // The platform's edition and the Super Admin's catalog pick the template
  // (shared/chatTemplateCatalog.ts): the workspace's choice while it is
  // enabled (`ws` has the plan applied: without widget_appearance the choice
  // reads as none), else the catalog's default. With no catalog — no row, a
  // database from before migration 275 — the Iranian edition, and an
  // edition that cannot be read, wear `default` exactly as before; the
  // International edition wears `intl`. The browser registry resolves the
  // same ids. Its options ride along; the template's display name never does.
  const {
    id: templateId,
    descriptor: templateDescriptor,
    options: resolvedTemplateOptions,
  } = resolveEffectiveChatTemplate(platform, edition, ws, widgetEntitlements);
  // The track-order row (t2 home): asked only for a template with Core
  // features, so `default` / `intl` neither read commerce_connections nor
  // carry the key.
  const trackOrder = templateDescriptor?.coreFeatures ? await getStoreOrders(config, workspaceId) : false;

  const templateAssets = widgetTemplateAssetKeys(templateId);
  const presentationRegistryJsName = getWidgetAssetName('presentation-registry.js');
  const presentationJsName = getWidgetAssetName(templateAssets.script);
  const presentationCssName = getWidgetAssetName(templateAssets.style);
  // A skin template's own stylesheet, loaded after the base one (none in
  // the Iranian edition).
  const presentationSkinCssName = templateAssets.skin ? getOptionalWidgetAssetName(templateAssets.skin) : null;
  // Optional, template-owned font asset (hashed). Resolved existence-aware:
  // templates that ship no font asset yield `null`, so the loader never
  // requests a 404. The loader stays generic either way.
  const presentationFontsCssName = getOptionalWidgetAssetName(templateAssets.fonts);

  const chatModuleName = getWidgetAssetName('runtime-chat.js');
  const kbModuleName = getWidgetAssetName('runtime-kb.js');
  const smartEngineName = getWidgetAssetName('smart-engine.js');
  // Self-hosted LiveKit JS SDK. Hashed at build time so we can serve it
  // with `immutable, max-age=1y`. The widget never contacts a CDN for
  // this asset — see scripts/widget-hash.js VENDOR_FILES.
  const livekitSdkName = getWidgetAssetName('vendor/livekit-client.umd.min.js');
  const loaderVersion = getLoaderVersion();
  const preChat = buildPreChatConfig(platform.preChatPolicy, snap.preChatFlags || []);
  // Platform region lock — a single-language deployment must serve the
  // widget only in that language, whatever the workspace row still holds.
  // Every server-side text of the payload (availability labels, the welcome,
  // the team's names) follows it, and so does the AI when a message does not
  // say its language (visitorWidgetLocale).
  // Once the Super Admin has set visitor languages up, they decide instead
  // (visitorLanguageOf), and a pack language's words come from its pack.
  const visitorUi = visitorLanguageOf(req, ws, platform, edition, widgetEntitlements);
  const effectiveLocale = visitorUi?.id ?? widgetLocaleFor(ws, req?.headers?.['accept-language'], platformLocales);
  const packServer = visitorUi ? visitorPackWords(effectiveLocale, 'server') : null;
  // The workspace's own texts in that language, published and allowed by the
  // plan (docs/visitor-widget/P2D.md §5.2). NO_CONTENT_TEXTS, which is most
  // workspaces, changes nothing below: the body keeps its bytes. What the
  // plan took out of `ws` has no translation either (an empty original).
  const texts = await contentTextsFor(config, workspaceId, effectiveLocale, {
    allowed: widgetEntitlements?.features[CONTENT_TRANSLATION_KEY],
  });
  const packOperator = packServer ? visitorPackWords(effectiveLocale, 'core')?.operator : undefined;
  // Online operators first so the stack leads with available staff; a member
  // without a name of their own is the widget's word for an operator, in
  // the language the widget speaks (`locale`; a `widgetLanguage` that names
  // one is the same).
  const teamMembers = onlineFirst(teamOnline.map(({ profile, online }) => ({
    name: widgetTeamName(profile.fullName, effectiveLocale, packOperator),
    avatar: profile.avatar,
    online,
  })));
  const forms = publicFormsConfig({
    snapshot: snap.forms,
    entitlements: widgetEntitlements,
    attachments: ws.attachments_enabled === true,
    texts,
    language: effectiveLocale,
    styleUrl: widgetAssetUrl(assetBase, getWidgetAssetName('runtime-form.css'), loaderVersion),
  });
  const startable = startableFlows(snap.flowIds, widgetEntitlements, ws.chat_enabled ?? true);
  const flows = publicFlowsConfig(startable, effectiveLocale, widgetAssetUrl(assetBase, getWidgetAssetName('runtime-flow.css'), loaderVersion));
  const shop = publicShopConfig({
    entitlements: widgetEntitlements,
    settings: ws,
    language: effectiveLocale,
    styleUrl: widgetAssetUrl(assetBase, getWidgetAssetName('runtime-shop.css'), loaderVersion),
  });
  const tickets = publicTicketsConfig({
    entitlements: widgetEntitlements,
    settings: ws,
    language: effectiveLocale,
    styleUrl: widgetAssetUrl(assetBase, getWidgetAssetName('runtime-ticket.css'), loaderVersion),
    formStyleUrl: widgetAssetUrl(assetBase, getWidgetAssetName('runtime-form.css'), loaderVersion),
  });
  const calls = await publicCallsConfig(config, {
    entitlements: widgetEntitlements,
    settings: ws,
    language: effectiveLocale,
    styleUrls: {
      actions: widgetAssetUrl(assetBase, getWidgetAssetName('runtime-calls.css'), loaderVersion),
      share: widgetAssetUrl(assetBase, getWidgetAssetName('runtime-share.css'), loaderVersion),
    },
  });
  const controls = publicControlsConfig({
    entitlements: widgetEntitlements,
    settings: ws,
    templateId,
    language: effectiveLocale,
    styleUrl: widgetAssetUrl(assetBase, getWidgetAssetName('runtime-menu.css'), loaderVersion),
    printStyleUrl: widgetAssetUrl(assetBase, getWidgetAssetName('runtime-print.css'), loaderVersion),
    // Their items stand in the chat's menu, and a template without one gets it from here.
    needed: !templateDescriptor?.coreFeatures && !!tickets,
  });
  const effectiveWidgetLanguage = visitorUi
    ? (ws.widget_language && ws.widget_language !== 'auto' ? effectiveLocale : 'auto')
    : platformLocales.length === 1
      ? platformLocales[0]
      : ws.widget_language && ws.widget_language !== 'auto'
        ? effectiveLocale
        : 'auto';
  // A content-hashed name is its own version (no query); an unhashed
  // fallback name keeps ?v=<loaderVersion> (see widgetAssetUrl).
  const assetUrl = (name: string | null) => widgetAssetUrl(assetBase, name, loaderVersion);
  // Powered-by footer — platform admin owns wording, brand and link;
  // plans decide who sees it. The workspace may only hide it when its plan
  // grants `widget_powered_by_toggle` (default preference: shown).
  const workspaceMayHidePoweredBy = widgetEntitlements?.features?.widget_powered_by_toggle === true;
  const workspaceWantsPoweredBy = workspaceMayHidePoweredBy
    ? ws.show_powered_by !== false
    : true;
  // The platform's own name (the panel's source, platform_branding_
  // localized): in the International edition in the widget's language,
  // else — and in the Iranian edition — the English row.
  const platformBrandName = (() => {
    if (edition === 'international' && effectiveLocale && effectiveLocale !== 'en') {
      const name = String(platform.names.get(effectiveLocale) || '').trim();
      if (name) return name;
    }
    return String(platformBranding?.platform_name || '').trim();
  })();
  const poweredBy = buildPoweredByConfig(
    platformWidget as Record<string, unknown>,
    // Iran (and an unknown edition) credits the English platform name, as
    // it always did; International credits it in the widget's language.
    edition === 'international' ? platformBrandName : platformBranding?.platform_name || '',
    poweredByPlanAllows && workspaceWantsPoweredBy,
  );
  // The Super Admin's prefix is one text for every language: a pack language
  // says its own (an empty prefix is the widget's own word).
  if (poweredBy && packServer) poweredBy.text = '';
  // The International template credits the platform with its logo (the
  // RESPOK kit's horizontal mark, the one the app's launch screen wears;
  // the "color" variant, drawn for the widget's light surface). Absolute:
  // the widget runs on customers' sites.
  if (poweredBy && edition === 'international' && assetBase) {
    (poweredBy as typeof poweredBy & { logo?: string }).logo = `${assetBase}${INTL_BRAND.horizontal.light}`;
    // A template wearing the Open logo (its option logoDirection, t1-intl /
    // t2-intl only) credits with the Open lockup, so the footer agrees with
    // the launcher.
    if ((resolvedTemplateOptions as { logoDirection?: unknown }).logoDirection === 'open') {
      (poweredBy as typeof poweredBy & { logo?: string }).logo = `${assetBase}${INTL_BRAND.horizontalOpen.light}`;
    }
  }
  // The Iranian edition (region_mode = 'iran' exactly; an edition that
  // cannot be read keeps the text) credits WebYar with the brand kit's
  // Persian logotype ("color", for the widget's light surface); its name
  // stays the alt text and the fallback if the image cannot load.
  if (poweredBy && isWebyarKitEdition(edition) && assetBase) {
    (poweredBy as typeof poweredBy & { logo?: string }).logo = `${assetBase}${WEBYAR_BRAND.logo.light}`;
  }
  // A logo the Super Admin uploaded (server/services/platformBrandAssets.ts)
  // credits the platform in both editions, in every template and logo
  // direction: its light file, absolute on the storage provider. The public
  // config memo holds it, so this costs no query on a warm process.
  if (poweredBy && edition) {
    const brandAssets = await resolveBrandAssets(config, { edition, base: assetBase }).catch(() => null);
    if (brandAssets?.source === 'custom') (poweredBy as typeof poweredBy & { logo?: string }).logo = brandAssets.logo.light;
  }
  const availability = await resolveAvailability(config, {
    workspaceId,
    locale: effectiveLocale,
    // The raw row (not the entitlement-applied `ws`, whose other columns
    // the resolver does not read), with the plan's business-hours answer.
    settingsRow: widget,
    businessHoursAllowed: businessHoursAllowedOf(snap.entitlements),
    availabilityPrefs: snap.availabilityPrefs,
    now,
    texts,
  });
  // Dates: Jalali in Tehran time for Persian in the Iranian edition (as
  // before); Gregorian in the visitor's own zone in the International one.
  const dateHints = widgetDateHints(edition);
  // The launcher's look (shared/launcherStyles.ts): what the row says,
  // normalised (an unknown icon is `chat`, a pill needs its text). `ws` has
  // the plan applied, so without widget_launcher_icon it is a chat circle.
  const aiAgent = aiAgentNow(snap.aiAgent, aiPlatform, availability.state);
  // A topic that names the AI, or a page, is only that while it is there
  // (visitorTopics); `topics` is absent where the template has none.
  const optionsInLanguage = contentTemplateOptions(texts, resolvedTemplateOptions);
  const templateOptions = optionsInLanguage.topics
    ? {
      ...optionsInLanguage,
      topics: visitorTopics(optionsInLanguage.topics, {
        aiAnswers: aiAgent.visitorFacing,
        locale: effectiveLocale,
        contact: packServer?.topicContact,
        booking: await bookingUrlFor(config, { platform, edition, workspaceId, settings: ws, topics: optionsInLanguage.topics }),
        flows: startable,
        callback: calls?.actions === true,
      }),
    }
    : optionsInLanguage;
  const homeCards = publicHomeCards({
    cards: readHomeCards(ws.home_cards, workspaceId),
    locales: [effectiveLocale, ws.locale],
    imageUrl: (key) => snap.homeImageUrls.get(key),
    chatEnabled: ws.chat_enabled ?? true,
    kbEnabled: ws.kb_enabled ?? true,
    flows: startable,
    words: contentCardWords(texts, effectiveLocale),
  });
  // The estimated reply time (P1 §5): opt-in, and only while the owner wrote
  // no reply time of their own ('' hides the line).
  const replyEstimate = ws.reply_time_estimate_enabled === true && typeof ws.reply_time_text !== 'string'
    ? await replyEstimateNow(config, workspaceId, ws, now)
    : null;
  const language = visitorUi ? visitorLanguageConfig(visitorUi, assetUrl) : null;
  const launcher = resolveLauncherStyle({ shape: ws.fab_shape, icon: ws.fab_icon, label: ws.fab_label });
  // Only a text the owner wrote has a translation; the defaults are the widget's own words in every language.
  const welcome = isAuthoredWidgetText(ws.welcome_message, 'welcome')
    ? texts.find('widget_text', '', 'welcome', ws.welcome_message)
    : null;
  const widgetConfig = {
    enabled: true,
    workspaceId,
    apiBase,
    assetBase,
    debugMode: ws.debug_mode ?? false,
    // Workspace identity owns all widget headers. Platform identity is
    // intentionally separate and is used only by the powered-by footer.
    // An explicit empty string means the workspace cleared the display name.
    brandName: typeof ws.brand_name === 'string'
      ? ws.brand_name.trim()
      : (workspace?.name || 'Support'),

    // Explicit platform brand for the "powered by" footer. The footer must
    // ALWAYS name the platform, never the workspace's own brand.
    platformName: poweredBy?.brand || '',
    poweredBy,
    showPoweredBy: !!poweredBy,

    // The platform's edition and identity (additive). `edition` is null
    // when the platform settings could not be read; the widget then
    // behaves as the Iranian edition, as it always did.
    edition,
    platformBrandName,
    calendar: dateHints.calendar,
    timeZone: dateHints.timeZone,


    // The widget's own colour, else the workspace branding's, else the seeded
    // #3B82F6, which the widget reads as "the brand's" (shared/widgetColor.ts).
    primaryColor: widgetWireColor(ws.primary_color, branding?.primary_color),
    secondaryColor: ws.secondary_color || '#6366f1',
    // `widget_settings.logo_url` (an operator-typed external link) or the
    // workspace's own logo derived from its storage key — snapshot.
    logoUrl: snap.logoUrl,
    launcherText: packServer
      ? (isAuthoredWidgetText(ws.launcher_text, 'launcher') ? ws.launcher_text.trim() : packServer.launcher)
      : resolveLocalizedDefault(
        ws.launcher_text,
        'launcher',
        effectiveLocale,
      ),
    // The workspace's own welcome, else the Super Admin's platform default,
    // else the built-in one in the widget's language: one rule with the
    // panel's placeholder (shared/widgetTextDefaults.ts). An English seed
    // left in a row counts as unset in every language.
    welcomeMessage: welcome?.trim() ?? (packServer
      ? (isAuthoredWidgetText(ws.welcome_message, 'welcome') ? ws.welcome_message.trim() : packServer.welcome)
      : resolveWelcomeMessage(ws.welcome_message, platformWidget?.default_welcome_message, effectiveLocale)),
    // Workspace-authored reply-time note for the widget header. An explicit
    // empty string means "hide it"; NULL (never configured) falls back to
    // the locale default in the presentation layer.
    replyTimeText: typeof ws.reply_time_text === 'string'
      ? texts.text('widget_text', '', 'reply_time', ws.reply_time_text).trim()
      : null,
    // Additive, only with something to say (shared/replyEstimate.ts): minutes
    // the widget then says beside whether the team is there.
    ...(replyEstimate ? { replyEstimate } : {}),

    greetingMessage: ws.greeting_message || '',
    placeholderText: texts.text('widget_text', '', 'placeholder', ws.placeholder_text) || '',
    offlineMessage: texts === NO_CONTENT_TEXTS ? ws.offline_message || '' : availability.offline_message,
    position: ws.position || 'bottom-right',
    locale: effectiveLocale,
    widgetLanguage: effectiveWidgetLanguage,
    // Additive, only once the Super Admin has set visitor languages up
    // (docs/visitor-widget/P2A.md §5.2).
    ...(language ? { language } : {}),
    loaderVersion,
    theme: ws.theme || 'modern',
    fab: {
      icon: launcher.icon,
      helpIcon: ws.fab_help_icon || 'help_circle',
      shape: launcher.shape,
      // The agent's face is a person's silhouette (runtime-fab.css), never a
      // letter (owner, 2026-10-24): no `initial` is sent, not even the
      // workspace's.
      label: texts.text('widget_text', '', 'launcher_label', ws.fab_label) || '',
      chatLabel: ws.fab_chat_label || '',
      helpLabel: ws.fab_help_label || '',
      scale: ws.fab_scale ?? 100,
      iconColor: ws.fab_icon_color || '#ffffff',
      textColor: ws.fab_text_color || '#ffffff',
      animation: ws.fab_animation ?? true,
      // Optional launcher image, derived from its storage key (snapshot).
      // The storage key itself is never sent to a visitor. On hover the
      // runtime circle-reveals the configured icon underneath.
      imageUrl: snap.fabImageUrl,
    },
    // Additive, only for a launcher wearing a style (a pill, the bubble, two
    // bubbles, the agent's face): its stylesheet, which the loader requests
    // then. Absent otherwise, so other payloads are unchanged.
    ...(launcher.styled ? { fabStyleUrl: assetUrl(getWidgetAssetName('runtime-fab.css')) } : {}),
    features: {
      chat: ws.chat_enabled ?? true,
      knowledgeBase: ws.kb_enabled ?? true,
      visitorTracking: ws.visitor_tracking_enabled ?? true,
    },
    // P-01: the loader waits for the page's `consent` before tracking, and
    // keeps a tracked page's query string (services/widget/trackingPrivacy.ts).
    // Only while one is on, so other payloads are unchanged.
    ...(ws.tracking_requires_consent === true || ws.tracking_keep_query === true
      ? { privacy: { consent: ws.tracking_requires_consent === true, keepQuery: ws.tracking_keep_query === true } }
      : {}),
    preChat,
    // Phase 8 — Server-authoritative availability. Computed via resolver
    // so runtime never has to interpret weekly schedules. Locked rules
    // (availability.ts):
    //  - business_hours.enabled === false  =>  no schedule: online while an
    //    operator is customer-available, offline (offline_mode) otherwise.
    //  - offline_message comes from offline_message_localized (per-locale)
    //    with legacy offline_message as fallback. No translation pipeline.
    //  - a plan without widget_business_hours wears no schedule and the
    //    default offline behaviour, whatever the row stores.
    // `quota_full` (phase 4) only while billing locks are on: the monthly
    // chat quota is full, so a new conversation goes to the
    // leave-a-message form (see resolveConversationQuotaFull).
    availability: snapshotToWirePayload(availability, { quota_full: quotaFull }),
    // Phase 6a — Attachment config exposed to the widget runtime.
    // The widget enforces these as a UX guard; the backend re-validates.
    attachments: {
      enabled: ws.attachments_enabled === true,
      maxSizeMb: Math.max(1, Math.min(25, ws.attachments_max_size_mb ?? 10)),
      allowedMimes: Array.isArray(ws.attachments_allowed_mimes) && ws.attachments_allowed_mimes.length > 0
        ? ws.attachments_allowed_mimes
        : ['image/png','image/jpeg','image/webp','image/gif','application/pdf','text/plain'],
      maxCount: 1, // v1: single file per message
      // Voice notes — independent toggle from file attachments (own
      // fixed audio-mime allow-list is enforced server-side, not
      // configurable via allowedMimes above).
      voiceNotesEnabled: ws.voice_notes_enabled === true,
    },
    composer: {
      emojiEnabled: ws.emoji_enabled !== false,
    },
    // Phase 7 — Read receipts toggle. When false, the widget shows only
    // sending/sent (no "Seen" indicator). The widget never invents seen
    // state; it only renders what the backend has actually recorded.
    readReceipts: {
      enabled: ws.read_receipts_enabled !== false,
    },
    supportMode: ws.support_mode || 'human_first',
    defaultMode: ws.default_mode || 'chat',
    mobileBehavior: ws.mobile_behavior || 'bottom_sheet',
    autoOpenDelay: ws.auto_open_delay || 0,
    showLogo: ws.show_logo ?? true,
    showTeamAvatars: ws.show_team_avatars !== false,
    workspaceName: typeof ws.brand_name === 'string'
      ? ws.brand_name.trim()
      : (workspace?.name || ''),

    teamMembers,
    onlineOperators: 0, // Resolved client-side from realtime presence when supported.
    // The runtime in the language the widget speaks (the build's
    // runtime-<locale>.js, from the same `widgetLanguage` and `locale` this
    // body gives it), else the full runtime.js (manifest.ts).
    runtimeUrl: assetUrl((packServer && visitorLanguageAssets(effectiveLocale)?.runtime)
      || getRuntimeAssetName(runtimeDictLocale(effectiveWidgetLanguage, effectiveLocale))),
    styleUrl: assetUrl(runtimeCssName),
    callRuntimeUrl: assetUrl(callRuntimeJsName),
    templateId,
    // Additive: the template's options (shared/chatTemplateCatalog.ts), `{}`
    // for a template without any (the Iranian `default`).
    templateOptions,
    // Additive, only for a Core-features template whose workspace has a
    // store that can answer order questions (getStoreOrders); absent
    // otherwise, so other payloads are unchanged.
    ...(trackOrder ? { commerce: { trackOrder: true } } : {}),
    // Additive, only while the workspace has cards to show at the end of the
    // home screen (shared/widgetHomeCards.ts): the cards in the widget's
    // language and their stylesheet, which Core asks for with `modules.home`
    // when the home screen is first drawn in an open panel.
    ...(homeCards.length ? { homeCards, homeStyleUrl: assetUrl(getWidgetAssetName('runtime-home.css')) } : {}),
    // Additive, only for a workspace with a form of its own that is on and a
    // plan that has them (docs/visitor-widget/P3A.md §4), with `modules.form`.
    ...(forms ? { forms } : {}),
    // Additive, only for a workspace with a live guided flow and a plan that
    // has them (docs/visitor-widget/P3B.md §4.1), with `modules.flow`.
    ...(flows ? { flows } : {}),
    // Additive, only while the workspace turned shopping in the chat on and
    // its plan has it (docs/visitor-widget/P4.md §4), with `modules.shop`.
    ...(shop ? { shop } : {}),
    // Additive, only while the workspace offers tickets and its plan has them
    // (docs/visitor-widget/P5.md §4), with `modules.ticket` and `modules.form`.
    ...(tickets ? { tickets } : {}),
    // Additive, only while the workspace turned one of the chat's own controls
    // on and its plan has it (docs/visitor-widget/P6.md §4), with `modules.menu`.
    ...(controls ? { controls } : {}),
    // Additive, only while the workspace turned calls from the chat or a shown
    // screen on and its plan has it (docs/visitor-widget/P7.md §5.1), with
    // `modules.calls` and `modules.share`.
    ...(calls ? { calls } : {}),
    // Additive, only for a plan with it: the help list's search field in the
    // templates that had none (t1 and t2 always draw theirs).
    ...(!templateDescriptor?.coreFeatures && planGives(widgetEntitlements, WIDGET_HELP_SEARCH_KEY) ? { helpSearch: true } : {}),
    // Additive, only while visitor email is switched on (shared/visitorEmail.ts;
    // off since 2026-10-21): the away thread's "where should the reply go"
    // email step (runtime-late.js) is drawn only then. Absent otherwise.
    ...(VISITOR_EMAIL_FEATURES_ENABLED ? { visitorEmail: true } : {}),
    presentationRegistryUrl: assetUrl(presentationRegistryJsName),
    presentationUrl: assetUrl(presentationJsName),
    presentationStyleUrl: assetUrl(presentationCssName),
    // Additive: the template's skin stylesheet, loaded after the base one;
    // null when the template has none (the Iranian `default`).
    presentationSkinUrl: assetUrl(presentationSkinCssName),
    presentationFontsUrl: assetUrl(presentationFontsCssName),

    // Pass 1 — explicit LiveKit SDK URL. Self-hosted, hashed asset. The
    // call runtime MUST consume this and never fall back to a CDN. When
    // assetBase is unresolved (very unusual — most likely a misconfigured
    // deploy) we surface `null` so the widget can render a clear
    // `provider_not_ready` error instead of silently breaking.
    livekitSdkUrl: assetUrl(livekitSdkName),
    // Lazy runtime modules, keyed by runtime.js's ModuleLoader names
    // ('rt_' + vendor for the realtime drivers). Additive: an older runtime
    // ignores the keys it does not know and loads the canonical names.
    modules: {
      chat: assetUrl(chatModuleName),
      kb: assetUrl(kbModuleName),
      // Core's renderer features (runtime-ext.js), named only for a template
      // whose renderer declares some (shared/widgetTemplates.ts
      // `coreFeatures`): the loader fetches it with that template's files.
      // `default` and `intl` never get it, so their payload is as before.
      ...(templateDescriptor?.coreFeatures ? { ext: assetUrl(getWidgetAssetName('runtime-ext.js')) } : {}),
      // The emoji keyword data (runtime-emoji.js), requested by Core only
      // when a visitor first uses the picker's search; Core-features
      // templates only.
      ...(templateDescriptor?.coreFeatures ? { emoji: assetUrl(getWidgetAssetName('runtime-emoji.js')) } : {}),
      // The late pack of such a template whose renderer has extras: the
      // extras and Core's late module, which runtime-ext.js requests after
      // the first paint (the loader never does). `default` and `intl` have
      // none.
      ...(templateDescriptor?.coreFeatures && templateDescriptor.extras ? {
        late: assetUrl(getWidgetAssetName('runtime-late.js')),
        extras: assetUrl(getWidgetAssetName(templateDescriptor.extras)),
      } : {}),
      ...(homeCards.length ? { home: assetUrl(getWidgetAssetName('runtime-home.js')) } : {}),
      // The place in the queue for a template without Core features (the
      // others have it in their late pack), only while its option is on;
      // requested when the server says the visitor is waiting.
      ...(templateOptions.queuePlace && !templateDescriptor?.coreFeatures ? { queue: assetUrl(getWidgetAssetName('runtime-queue.js')) } : {}),
      // The language selector, only while the visitor has something to choose.
      ...(language?.options ? { lang: assetUrl(getWidgetAssetName('runtime-lang.js')) } : {}),
      ...(forms || tickets ? { form: assetUrl(getWidgetAssetName('runtime-form.js')) } : {}),
      ...(flows ? { flow: assetUrl(getWidgetAssetName('runtime-flow.js')) } : {}),
      ...(shop ? { shop: assetUrl(getWidgetAssetName('runtime-shop.js')) } : {}),
      ...(tickets ? { ticket: assetUrl(getWidgetAssetName('runtime-ticket.js')) } : {}),
      ...(controls ? { menu: assetUrl(getWidgetAssetName('runtime-menu.js')) } : {}),
      ...(controls?.window ? { window: assetUrl(getWidgetAssetName('runtime-window.js')) } : {}),
      ...(controls?.export ? { print: assetUrl(getWidgetAssetName('runtime-print.js')) } : {}),
      ...(calls?.actions ? { calls: assetUrl(getWidgetAssetName('runtime-calls.js')) } : {}),
      ...(calls?.share ? { share: assetUrl(getWidgetAssetName('runtime-share.js')) } : {}),
      // Core's own parts for these (runtime.js `corePart`): the loader brings
      // them with the files of the first open.
      ...(forms || tickets ? { 'part-forms': assetUrl(getWidgetAssetName('runtime-part-forms.js')) } : {}),
      ...(flows ? { 'part-flows': assetUrl(getWidgetAssetName('runtime-part-flows.js')) } : {}),
      ...(shop ? { 'part-shop': assetUrl(getWidgetAssetName('runtime-part-shop.js')) } : {}),
      ...(tickets ? { 'part-tickets': assetUrl(getWidgetAssetName('runtime-part-tickets.js')) } : {}),
      ...(controls || tickets || (calls && templateDescriptor?.coreFeatures) ? { 'part-controls': assetUrl(getWidgetAssetName('runtime-part-controls.js')) } : {}),
      ...(language?.options ? { 'part-lang': assetUrl(getWidgetAssetName('runtime-part-lang.js')) } : {}),
      ...(homeCards.length ? { 'part-home': assetUrl(getWidgetAssetName('runtime-part-home.js')) } : {}),
      ...(calls ? { 'part-calls': assetUrl(getWidgetAssetName('runtime-part-calls.js')) } : {}),
      rt_resolver: assetUrl(getWidgetAssetName('runtime-rt-resolver.js')),
      rt_centrifugo: assetUrl(getWidgetAssetName('runtime-rt-centrifugo.js')),
      rt_supabase: assetUrl(getWidgetAssetName('runtime-rt-supabase.js')),
    },
    // Smart Engagement — proactive rules. The payload is already
    // sanitized and stripped of management fields; evaluation happens in
    // the browser with the shared engine bundle.
    smart: {
      enabled: smartPayload.enabled,
      engineUrl: smartPayload.enabled
        ? assetUrl(smartEngineName)
        : null,
      rules: smartRulesWithFlows(contentSmartRules(texts, smartPayload.rules, effectiveLocale), startable),
      // AI Proactive Nudge — PublicAiProactive only, see resolveEffectiveAiNudgePolicy.
      aiProactive: aiProactiveSnapshot,
    },
    // Phase 4 — AI Agent snapshot. Used by the widget runtime to decide
    // whether to suppress the generic welcome greeting (the AI intro will
    // take its place after pre-chat).
    aiAgent: texts === NO_CONTENT_TEXTS ? aiAgent : {
      ...aiAgent,
      handoffPrechatMessageLocalized: contentHandoffPrechat(texts, aiAgent.handoffPrechatMessageLocalized, effectiveLocale),
    },
  };

  return { status: 200, body: widgetConfig };
}

/**
 * GET /config's body for `workspaceId`: gathers the inputs (all cached) in
 * parallel and builds it. POST /bootstrap passes what it already holds.
 */
export async function resolveWidgetConfigBody(
  config: ServerConfig,
  req: Request,
  workspaceId: string,
  known: {
    snap?: WorkspaceWidgetSnapshot;
    platform?: WidgetPlatformSnapshot;
    edition?: Edition | null;
    quotaFull?: boolean | null;
    now?: Date;
  } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const [snap, platform, edition, platformLocales, aiPlatform, quotaFull] = await Promise.all([
    known.snap ?? getWorkspaceWidgetSnapshot(config, workspaceId),
    known.platform ?? getWidgetPlatformSnapshot(config),
    'edition' in known ? known.edition : getPlatformEditionOrNull(config),
    getPlatformAllowedLocales(config),
    getPlatformAiAgentSettings(config).catch(() => null),
    'quotaFull' in known ? known.quotaFull : getQuotaFull(config, workspaceId),
  ]);
  return buildWidgetConfigBody({
    config,
    req,
    workspaceId,
    snap,
    platform,
    edition,
    platformLocales,
    aiPlatform,
    quotaFull,
    now: known.now ?? new Date(),
  });
}

/**
 * Phase 8 — the bootstrap's server-authoritative availability, from the
 * snapshot (the raw row, the plan and the prefs) at `now`; no I/O.
 */
export async function bootstrapAvailability(
  config: ServerConfig,
  workspaceId: string,
  snap: WorkspaceWidgetSnapshot,
  localeHint: string,
  now: Date,
  quotaFull: boolean | null,
  /** The workspace's published texts for this visitor (visitorContentTexts). */
  texts?: ContentTexts,
): Promise<ReturnType<typeof snapshotToWirePayload>> {
  const availability = await resolveAvailability(config, {
    workspaceId,
    locale: localeHint,
    settingsRow: snap.widgetRow,
    businessHoursAllowed: businessHoursAllowedOf(snap.entitlements),
    availabilityPrefs: snap.availabilityPrefs,
    now,
    texts,
  });
  return snapshotToWirePayload(availability, { quota_full: quotaFull });
}

/** What a page's `aiAgent` changes to when the team comes or goes (GET /availability). */
export type WidgetAiAgentChange = Pick<WidgetAiAgentInfo, 'suppressGreeting' | 'visitorFacing' | 'introCapable'>;

/**
 * Whether the AI speaks to visitors with the team in `teamState` (asked only
 * when it matters), for a page that is already open: the same answer /config
 * gives, null when it does not depend on the team (the page keeps what it was
 * given).
 */
export async function aiAgentWhileTeamIs(
  config: ServerConfig,
  snap: WorkspaceWidgetSnapshot,
  teamState: () => AvailabilitySnapshot['state'] | Promise<AvailabilitySnapshot['state']>,
): Promise<WidgetAiAgentChange | null> {
  if (!answersOnlyWhileAway(snap.aiAgent)) return null;
  const [aiPlatform, state] = await Promise.all([getPlatformAiAgentSettings(config).catch(() => null), teamState()]);
  const { suppressGreeting, visitorFacing, introCapable } = aiAgentNow(snap.aiAgent, aiPlatform, state);
  return { suppressGreeting, visitorFacing, introCapable };
}

// ═══════════════════════════════════════════════════════════════════════
// Invalidation (lib/cacheBus.ts). Handlers are local and never publish.
// ═══════════════════════════════════════════════════════════════════════

// A resync (the bus reconnected; nothing known changed) expires instead of
// dropping: each workspace's next page view is answered from its old copy
// while ONE gated background rebuild runs, instead of every active workspace
// rebuilding in the foreground at once.
onInvalidate('widget', (workspaceId, { resync }) => {
  if (!workspaceId) {
    if (resync) {
      snapshots.expireAll();
      quotaCache.expireAll();
      storeOrdersCache.expireAll();
    } else {
      snapshots.clear();
      quotaCache.clear();
      storeOrdersCache.clear();
    }
    return;
  }
  const key = cacheKey(workspaceId);
  if (!key) return;
  snapshots.invalidate(key);
  quotaCache.invalidate(key);
  storeOrdersCache.invalidate(key);
});

// A profile (name, avatar) or availability change: every snapshot whose
// team holds that user. Builds already running may have read the old row.
onInvalidate('user', (userId, { resync }) => {
  if (!userId) {
    if (resync) snapshots.expireAll();
    else snapshots.clear();
    return;
  }
  const id = userId.toLowerCase();
  snapshots.invalidateWhere((snap) => snap.memberIds.has(id));
});

// Platform-wide inputs: the platform snapshot, and the platform AI settings
// a snapshot build reads (a rebuild right after an invalidation must not
// see the 15 s cached old row).
onInvalidate('platform', (_key, { resync }) => {
  if (resync) platformCache.expireAll();
  else platformCache.clear();
  __resetPlatformAiAgentSettingsCache();
});

/** Test-only — forget every snapshot, the platform snapshot, quota and store-order answers. */
export function __resetWidgetConfigCachesForTests(): void {
  snapshots.clear();
  platformCache.clear();
  lastGoodChatTemplates = null;
  lastGoodVisitorLanguages = null;
  lastGoodBooking = null;
  quotaCache.clear();
  storeOrdersCache.clear();
  rebuildGate.reset();
}

/** Test-only — the cached snapshot of a workspace, without building one. */
export function __peekWidgetSnapshotForTests(workspaceId: string): WorkspaceWidgetSnapshot | undefined {
  const key = cacheKey(workspaceId);
  return key ? snapshots.peek(key) : undefined;
}
