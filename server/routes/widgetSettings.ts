/**
 * Operator + platform-admin widget configuration routes.
 *
 * Replaces direct browser `supabase.from('widget_settings' | 'widget_prechat_settings'
 * | 'widget_platform_settings')` calls, which relied on RLS evaluating
 * `auth.uid()` against a Supabase Auth JWT the browser no longer holds
 * (first-party auth uses the `gs_session` cookie instead). Authorization here
 * mirrors the RLS policies being replaced exactly, including the
 * `workspace_owner_phone_verified` gate on workspace-level writes
 * (supabase/migrations/20260801214300_...sql).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { boundedArray, boundedRecord } from '../lib/boundedZod.js';
import { FAB_ICON_IDS, FAB_SHAPES } from '../../shared/launcherStyles.js';
import { HOME_CARD_LIMITS, cleanHomeCardsInput, homeCardImageKeys, isHomeImageKey, readHomeCards } from '../../shared/widgetHomeCards.js';
import { WIDGET_COLOR_PATTERN, widgetOwnColor } from '../../shared/widgetColor.js';
import { resolveWelcomeMessage } from '../../shared/widgetTextDefaults.js';
import type { ServerConfig } from '../config.js';
import { insertAuditLogRows } from '../services/auditLog.js';
import { getServiceClient } from '../supabase.js';
import { authorizeWorkspaceAccess, requirePlatformAdmin } from '../lib/workspaceAuth.js';
import { assertPhoneVerificationSatisfied } from '../services/phoneVerification/index.js';
import { PhoneVerificationError } from '../services/phoneVerification/types.js';
import { invalidateWorkspaceOriginCache } from '../services/widget/public.js';
import {
  resolveWidgetCapability,
  resolveWidgetEntitlements,
  guardWidgetSettingsPatch,
  planGives,
  templateOptionsPlan,
  widgetBusinessHoursAllowed,
} from '../services/widget/entitlements.js';
import {
  templateOptionsDenied,
  templateOptionsForPlan,
  VISITOR_FLOWS_KEY,
  VISITOR_MAIL_LANGUAGES_KEY,
  WIDGET_REPLY_ESTIMATE_KEY,
  WIDGET_VISITOR_LANGUAGES_KEY,
} from '../../shared/visitorWidgetPlanKeys.js';
import { resolveAvailability } from '../services/widget/availability.js';
import { listCustomerAvailableOperators, loadWorkspaceAvailabilityPrefs } from '../services/widget/customerAvailability.js';
import { DAY_KEYS, MAX_INTERVALS_PER_DAY, isValidTimeZone, parseHHMM } from '../../shared/callbackSlots.js';
import { validateAvatarBytes } from '../services/ai-agent/customerSafe.js';
import { uploadForOwner, deleteForOwner } from '../services/storage/index.js';
import { widgetAssetKey } from '../services/storage/keys.js';
import { createStorageUrlResolver } from '../services/storage/urlResolver.js';
import { deletedHomeImageAt, deleteUnusedHomeImages, withHomeCardImages, withHomeCardTurn } from '../services/widget/homeCardImages.js';
import { storageUploadAllowed } from '../services/billing/planStops.js';
import { invalidatePlatformPublicConfig } from '../services/platformPublicConfig.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { followEditedLabels } from '../services/contentTranslation/edit.js';
import { isPlatformWorkspace } from '../services/platformHosts.js';
import { readReplyEstimate, replyEstimateSummary } from '../services/widget/replyEstimate.js';
import { changedFieldProblems } from '../../shared/platformFields.js';
import { PLATFORM_TUNING_RANGES } from '../../shared/platformTuning.js';
import {
  aiAgentWhileTeamIs,
  bootstrapAvailability,
  getChatTemplateCatalog,
  getWidgetPlatformSnapshot,
  getWorkspaceWidgetSnapshot,
} from '../services/widget/configSnapshot.js';
import { prechatPolicyInputs } from '../services/widget/prechatEffective.js';
import {
  PRECHAT_FIELDS,
  defaultPrechatRow,
  PRIVACY_NOTICE_MAX,
  PRIVACY_URL_MAX,
  privacyPolicyUrl,
  isPrechatFieldLocked,
  normalizePreChatPolicy,
  normalizePrechatTiming,
  requireOnlyAsked,
  type PrechatSettingsRow,
} from '../../shared/prechatPolicy.js';
import {
  isVisitorLanguageShipped,
  isWidgetLanguagesColumnMissing,
  platformVisitorLanguages,
  readVisitorMailSwitch,
  unofferedVisitorLanguage,
  visitorLanguageRows,
  visitorPackWords,
  VISITOR_LANGUAGES_MIGRATION_REQUIRED,
} from '../services/widget/visitorLanguages.js';
import { BOOKING_MIGRATION_REQUIRED, isBookingColumnMissing, withKnownTopicDepartments } from '../services/widget/booking.js';
import { resolveWidgetVisibleDepartments } from '../services/calls/departments.js';
import { respondEditionUnavailable } from '../services/editionSettings.js';
import { getPlatformEditionOrNull } from '../services/platformRegion.js';
import { isPackLanguage, resolveVisitorLanguage, visitorLanguage } from '../../shared/visitorLanguages.js';
import { parseBookingUrl } from '../../shared/widgetBooking.js';
import { cleanTicketForm, TICKET_MODES, TICKETS_MIGRATION_REQUIRED } from '../../shared/visitorTickets.js';
import { SHOP_MIGRATION_REQUIRED, SHOP_SWITCHES } from '../../shared/widgetShop.js';
import { CONTROL_COLUMNS, CONTROL_MAIL_COLUMNS, CONTROLS_MIGRATION_REQUIRED, RATING_STYLES } from '../../shared/widgetControls.js';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../shared/visitorEmail.js';
import { CALLS_MIGRATION_REQUIRED, CALL_SWITCHES } from '../../shared/callScreenShare.js';
import { isChosenTemplateUnavailable, isTemplateColumnMissing, TEMPLATE_CATALOG_MIGRATION_REQUIRED } from '../services/widget/templateCatalog.js';
import {
  CHAT_TEMPLATE_LOCALES,
  canonicalChatTemplateId,
  cleanTemplateOptionsInput,
  enabledChatTemplateIds,
  readTemplateOptions,
  resolveChatTemplateOptions,
  resolveWorkspaceChatTemplate,
  type ChatTemplateLocale,
} from '../../shared/chatTemplateCatalog.js';
import { INACTIVITY_CLOSE_MAX_HOURS, INACTIVITY_CLOSE_MIN_HOURS } from '../../shared/inactivityClose.js';
import { invalidateInactivityCloseSettings } from '../services/widget/platformSettings.js';


export const widgetSettingsRouter = Router();

function serverConfigOf(req: Request): ServerConfig {
  return (req as Request & { serverConfig: ServerConfig }).serverConfig;
}

/** The answer a save of the inactivity close's settings gives while 284 is not applied. */
const INACTIVITY_CLOSE_MIGRATION_REQUIRED = { error: 'inactivity_close_migration_required' } as const;

/** A widget_settings / widget_platform_settings inactivity_close_* column does not exist yet (before 284). */
function isInactivityColumnMissing(error: { code?: string; message?: string; details?: string } | null | undefined): boolean {
  const code = String(error?.code || '');
  return (code === '42703' || code === 'PGRST204') && /inactivity_close_/.test(`${error?.message || ''} ${error?.details || ''}`);
}

async function requireManageWithPhoneVerified(
  req: Request,
  res: Response,
  workspaceId: string,
): Promise<{ userId: string } | null> {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return null;
  try {
    await assertPhoneVerificationSatisfied(serverConfigOf(req), {
      actorUserId: auth.userId,
      purpose: 'widget_access',
      workspaceId,
    });
  } catch (err) {
    if (err instanceof PhoneVerificationError) {
      res.status(err.status).json({ error: err.code });
      return null;
    }
    throw err;
  }
  return { userId: auth.userId };
}

// ── widget_settings (per workspace) ───────────────────────────────

widgetSettingsRouter.get('/:workspaceId', async (req, res) => {
  const config = serverConfigOf(req);
  // Widget configuration is an owner/admin surface: operators are denied at
  // the API layer, not only in the sidebar/route guards.
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true });
  if (!auth) return;
  const sb = getServiceClient(config);
  let planRead = true;
  const [{ data, error }, retention, platformLanguages, languagesPlanned, mailPlanned] = await Promise.all([
    sb
      .from('widget_settings')
      .select('*')
      .eq('workspace_id', req.params.workspaceId)
      .single(),
    // The platform's period for visitor tracking data (migration 281), which
    // a workspace's visitor_data_retention_days replaces: what Settings →
    // Privacy requests offers as "the default". Null when unreadable.
    sb
      .from('data_retention_policies')
      .select('hot_retention_days, enabled')
      .eq('policy_key', 'visitor_page_views')
      .maybeSingle(),
    // The languages the Super Admin lets widgets speak (migration 449); null
    // when they cannot be read, and the page then changes no language.
    platformVisitorLanguages(config).catch(() => null),
    resolveWidgetCapability(config, req.params.workspaceId, WIDGET_VISITOR_LANGUAGES_KEY, () => { planRead = false; }),
    resolveWidgetCapability(config, req.params.workspaceId, VISITOR_MAIL_LANGUAGES_KEY, () => { planRead = false; }),
  ]);
  // A plan without them: the widget speaks as before there were any, and the
  // page says which plan switch is missing (`locked`; never of a plan that could not be read).
  const languages = platformLanguages && !languagesPlanned ? { on: false, offered: [], fallback: null } : platformLanguages;
  const locked = planRead && platformLanguages?.on === true && !languagesPlanned;
  // The reply e-mail in them has a switch of the Super Admin's too: without it no plan gives anything.
  const mailLocked = planRead && platformLanguages?.on === true && !mailPlanned
    && await getPlatformEditionOrNull(config).then(async (edition) => !!edition && (await readVisitorMailSwitch(config, edition)).enabled).catch(() => false);
  if (error) return res.status(500).json({ error: error.message });
  const policy = retention.error ? null : (retention.data as { hot_retention_days?: number | null; enabled?: boolean } | null);
  return res.json({
    settings: await withDerivedFabImageUrl(config, req.params.workspaceId, data),
    visitor_retention: policy ? { default_days: policy.hot_retention_days ?? null, enabled: policy.enabled === true } : null,
    visitor_languages: languages ? { on: languages.on, offered: visitorLanguageRows(languages.offered), fallback: languages.fallback, ...(locked ? { locked } : {}), ...(mailLocked ? { mail_locked: true } : {}) } : null,
  });
});

// ── chat widget templates (per workspace) ─────────────────────────
//
// What Widget → Appearance → Widget template shows: the templates the Super
// Admin keeps enabled for the running edition (shared/chatTemplateCatalog.ts),
// in their order, each with its display name in `?locale=` (fa, en, tr; null
// = the dashboard's own default name) and its option defaults; the
// workspace's stored choice and options; and what its visitors wear now. The
// catalog is the one the widget reads (the platform snapshot), so the page
// and the widget never disagree. `canChoose` needs two or more templates
// enabled, migration 275, and a plan with widget_appearance. A frontend shows
// the picker only once this answers, so it works with an older backend too.
// `booking` is what the "book a time" topic needs: whether a link can be
// stored (migration 449c), the brand's link (the platform's own workspace
// only) and the departments its conversation may go to.
widgetSettingsRouter.get('/:workspaceId/templates', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  const sb = getServiceClient(config);
  const [{ catalog, edition, ready }, platform, rowResult, entitlements, ownWorkspace, departments] = await Promise.all([
    getChatTemplateCatalog(config),
    // The same snapshot: the brand's booking link.
    getWidgetPlatformSnapshot(config),
    sb.from('widget_settings').select('*').eq('workspace_id', workspaceId).maybeSingle(),
    resolveWidgetEntitlements(config, workspaceId),
    // The ready-made topics and cards are written for the platform's own
    // site: only its workspace is offered them, and only its widget opens the
    // brand's booking link.
    isPlatformWorkspace(config, workspaceId).catch(() => false),
    // What a visitor's picker offers for a chat: those a topic may name.
    resolveWidgetVisibleDepartments(config, workspaceId, 'chat').catch(() => []),
  ]);
  if (rowResult.error) return res.status(500).json({ error: rowResult.error.message });
  const row = (rowResult.data ?? {}) as Record<string, unknown>;
  const columnReady = 'widget_template_id' in row || !rowResult.data;
  const asked = String(req.query.locale || '').toLowerCase();
  const locale: ChatTemplateLocale = (CHAT_TEMPLATE_LOCALES as readonly string[]).includes(asked)
    ? (asked as ChatTemplateLocale)
    : (edition ?? 'iran') === 'iran' ? 'fa' : 'en';
  const planAllowsChoice = entitlements.features.widget_appearance !== false;
  const optionsPlan = templateOptionsPlan(entitlements);
  const enabled = enabledChatTemplateIds(catalog);
  const selectedId = typeof row.widget_template_id === 'string' ? row.widget_template_id : null;
  const selectedOptions = readTemplateOptions(row.widget_template_options);
  const effectiveId = resolveWorkspaceChatTemplate(catalog, selectedId, planAllowsChoice);
  return res.json({
    edition: catalog.edition,
    ready: ready && columnReady,
    defaultId: catalog.defaultId,
    templates: catalog.entries.filter((e) => e.enabled).map((e) => ({
      id: e.id,
      name: e.name[locale] ?? null,
      isDefault: e.id === catalog.defaultId,
      options: e.options,
    })),
    selectedId,
    selectedOptions,
    selectedUnavailable: isChosenTemplateUnavailable(catalog, selectedId),
    effectiveId,
    effectiveOptions: templateOptionsForPlan(
      effectiveId, resolveChatTemplateOptions(catalog, effectiveId, planAllowsChoice ? selectedOptions : {}), optionsPlan,
    ),
    // Which of the options with a plan switch of their own the plan gives.
    plan: optionsPlan,
    planAllowsChoice,
    canChoose: ready && columnReady && enabled.length >= 2 && planAllowsChoice,
    starterExamples: ownWorkspace && optionsPlan.quickTopics,
    booking: {
      ready: platform.bookingReady !== false && ('booking_url' in row || !rowResult.data),
      brandUrl: (ownWorkspace && edition && platform.bookingUrls?.[edition]) || null,
      departments: departments.map(({ id, name }) => ({ id, name })),
    },
  });
});

// ── what visitors see right now (Widget → Availability's "Now" card) ──
//
// The panel's own guess used to say "always online" whenever business hours
// were off, while visitors were offline as soon as no operator was available.
// This answers with the resolver the widget itself uses (business hours, the
// operators' own status and personal hours, the plan), for the saved
// settings, plus how many operators visitors may consider reachable, out of
// the members who count for it (customerAvailability.ts: the owner and team
// roles with "Receive chats" on, not suspended or seat-paused; never staff).
widgetSettingsRouter.get('/:workspaceId/availability', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  const asked = String(req.query.locale || '').toLowerCase();
  const locale = ['en', 'fa', 'tr'].includes(asked) ? asked : 'en';
  try {
    const now = new Date();
    // One entitlement (the card refreshes every minute), null when unreadable.
    const [businessHoursAllowed, prefs] = await Promise.all([
      widgetBusinessHoursAllowed(config, workspaceId),
      loadWorkspaceAvailabilityPrefs(config, workspaceId),
    ]);
    const [snapshot, operators] = await Promise.all([
      resolveAvailability(config, { workspaceId, locale, now, businessHoursAllowed, availabilityPrefs: prefs }),
      listCustomerAvailableOperators(config, workspaceId, now, prefs),
    ]);
    return res.json({
      state: snapshot.state,
      reason: snapshot.reason,
      next_open_at: snapshot.next_open_at,
      timezone: snapshot.timezone,
      offline_mode: snapshot.offline_mode,
      business_hours_allowed: businessHoursAllowed !== false,
      operators: { members: prefs.chatMemberIds?.length ?? operators.memberCount, available: operators.available.length },
      checked_at: now.toISOString(),
    });
  } catch (err) {
    console.error('[widget-settings] availability failed:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'availability_unavailable' });
  }
});

/**
 * Widget → Behavior, beside "show the estimated reply time": the figures the
 * widget would say it from at this hour, for the whole workspace
 * (services/widget/replyEstimate.ts), whether or not the switch is on.
 * `unavailable` is an answer of its own: the rest of the page works.
 */
widgetSettingsRouter.get('/:workspaceId/reply-estimate', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  if (!await resolveWidgetCapability(config, workspaceId, WIDGET_REPLY_ESTIMATE_KEY)) {
    return res.status(403).json({ error: 'plan_upgrade_required', denied: [WIDGET_REPLY_ESTIMATE_KEY] });
  }
  // The hours as the widget reads them (the plan applied). Without them the
  // figures would be of other hours than the visitors', so none are given.
  const read = await getWorkspaceWidgetSnapshot(config, workspaceId)
    .then((snap) => readReplyEstimate(config, workspaceId, snap.settings))
    .catch((err: unknown) => {
      console.error('[widget-settings] reply estimate failed:', err instanceof Error ? err.message : err);
      return null;
    });
  return res.json(replyEstimateSummary(read));
});

/**
 * Widget → Appearance's welcome field: what visitors read while the field is
 * empty (`default_text`: the Super Admin's platform default, else the
 * built-in one in `?locale=`, shared/widgetTextDefaults.ts, the rule GET
 * /config uses), and whether the AI agent's own greeting replaces the
 * message (`ai_greeting`: every template then draws no welcome; /config's
 * aiAgent.suppressGreeting, from the same cached snapshots, so with an AI
 * that answers only while the team is away it is the answer of this moment).
 */
widgetSettingsRouter.get('/:workspaceId/welcome', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  const asked = visitorLanguage(req.query.locale)?.id;
  const locale = asked && isVisitorLanguageShipped(asked) ? asked : 'en';
  try {
    const [platform, snapshot] = await Promise.all([
      getWidgetPlatformSnapshot(config),
      getWorkspaceWidgetSnapshot(config, workspaceId),
    ]);
    const whileTeamIs = await aiAgentWhileTeamIs(config, snapshot, async () => (
      await bootstrapAvailability(config, workspaceId, snapshot, locale, new Date(), null)
    ).state);
    return res.json({
      // A visitor language pack says its own welcome, as /config does.
      default_text: visitorPackWords(locale, 'server')?.welcome
        ?? resolveWelcomeMessage(null, platform.widget?.default_welcome_message, locale),
      ai_greeting: (whileTeamIs ?? snapshot.aiAgent)?.suppressGreeting === true,
      // A quick topic that names the AI keeps its label only then (visitorTopics).
      ai_answers: (whileTeamIs ?? snapshot.aiAgent)?.visitorFacing === true,
    });
  } catch (err) {
    console.error('[widget-settings] welcome failed:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'welcome_unavailable' });
  }
});

/**
 * `fab_image_url` is DERIVED from `fab_image_storage_key` for whichever
 * storage provider is primary right now, so promoting a new one rewrites no
 * row. The key itself never leaves the server.
 *
 * The `?? row.fab_image_url` tail is a LEGACY READ FALLBACK (deprecated):
 * rows uploaded before this endpoint existed hold a provider URL and no
 * key, and would otherwise render a broken launcher during rollout. It is
 * read-only — nothing creates a new value for that column — and goes away
 * with the column itself.
 */
async function withDerivedFabImageUrl(
  config: ServerConfig,
  workspaceId: string,
  row: Record<string, unknown> | null,
): Promise<Record<string, unknown> | null> {
  if (!row) return row;
  const key = typeof row.fab_image_storage_key === 'string' ? row.fab_image_storage_key : null;
  const derived = await createStorageUrlResolver(config).workspace(workspaceId, key);
  const { fab_image_storage_key: _key, ...safe } = row;
  return withHomeCardImages(config, workspaceId, { ...safe, fab_image_url: derived ?? row.fab_image_url ?? null });
}

/**
 * Explicit allowlist of columns a workspace owner/admin may write on their
 * own `widget_settings` row via this generic PATCH — fail-closed by
 * construction (`.strict()`): any key not named here, including one added
 * to the table by a future migration, is REJECTED (400), never silently
 * dropped or passed through. This replaces a prior `z.object({}).passthrough()`
 * that accepted and wrote whatever columns a request body named — the
 * mass-assignment hole that let `debug_mode` (which makes the widget
 * verbose for every visitor) reach a production workspace with no
 * dedicated UI and no audit trail.
 *
 * Every field below is verified against the ACTUAL current caller
 * (src/pages/app/WidgetPage.tsx's `setField`/`handleToggle`/domain-list/
 * business-hours writers, cross-checked against server/services/widget/
 * entitlements.ts's own WIDGET_SETTING_CAPABILITY /
 * WIDGET_CUSTOMIZATION_CAPABILITY maps) — not guessed. A field the UI does
 * not currently write (e.g. `launcher_text`, `theme`, `secondary_color`,
 * `greeting_message`, the `fab_*` styling columns beyond label/scale/icon/
 * shape/image, `read_receipts_enabled`, `mobile_behavior`) is deliberately left
 * OUT: adding real UI for one of those later means deliberately adding it
 * here too, which is the point.
 *
 * Explicitly and permanently excluded, whatever the UI ever does: `id`,
 * `workspace_id`, `created_at`, `updated_at` (identity/ownership/managed by
 * the server), `debug_mode` (platform-support only — see the dedicated
 * `/debug` endpoint below), `round_robin_cursor_user_id` (server-internal
 * routing state), and any platform-owned URL/config column (those live on
 * `widget_platform_settings`, a different table this router already keeps
 * separate).
 */
/**
 * widget_settings.business_hours as a save may store it (the chat's
 * BusinessHoursConfig; read by server/services/widget/availability.ts). While
 * the hours are on, every time is HH:mm and each interval ends after it
 * starts (one that does not never matches, so the day would silently be
 * closed), and the time zone is one this server knows; hours that are off
 * apply to nothing, so turning them off is never refused for what they
 * hold. At most MAX_INTERVALS_PER_DAY a day, dated overrides. Keys the
 * resolver does not read are dropped.
 */
const hoursInterval = z.object({ from: z.string().max(8), to: z.string().max(8) });
const hoursDay = boundedArray(hoursInterval, MAX_INTERVALS_PER_DAY);
const businessHoursSchema = z.object({
  enabled: z.boolean().optional(),
  timezone: z.string().max(64).optional(),
  weekly: z.object(
    Object.fromEntries(DAY_KEYS.map((day) => [day, hoursDay.optional()])) as Record<(typeof DAY_KEYS)[number], z.ZodOptional<typeof hoursDay>>,
  ).optional(),
  overrides: boundedArray(z.object({
    date: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/),
    closed: z.boolean().optional(),
    intervals: hoursDay.optional(),
    label: z.string().max(120).optional(),
  }), 366).optional(),
}).superRefine((hours, ctx) => {
  if (hours.enabled !== true) return;
  if (hours.timezone !== undefined && !isValidTimeZone(hours.timezone)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['timezone'], message: 'invalid_timezone' });
  }
  const check = (list: Array<{ from?: string; to?: string }> | undefined, path: Array<string | number>) => {
    (list || []).forEach((it, i) => {
      const f = parseHHMM(it.from);
      const t = parseHHMM(it.to);
      if (!f || !t) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, i], message: 'invalid_time' });
      } else if (f.h * 60 + f.m >= t.h * 60 + t.m) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, i], message: 'interval_end_before_start' });
      }
    });
  };
  for (const day of DAY_KEYS) check(hours.weekly?.[day], ['weekly', day]);
  (hours.overrides || []).forEach((ov, i) => { if (ov.closed !== true) check(ov.intervals, ['overrides', i, 'intervals']); });
});

const widgetSettingsPatchSchema = z.object({
  // Appearance. The colour is `#RRGGBB` or null ("Brand colour"); the
  // seeded #3B82F6 is the brand colour on the wire, so it is stored as null
  // (shared/widgetColor.ts).
  primary_color: z.string().trim().regex(WIDGET_COLOR_PATTERN, 'invalid_color').nullable()
    .transform((v) => (v === null ? null : widgetOwnColor(v))).optional(),
  brand_name: z.string().max(200).nullable().optional(),
  reply_time_text: z.string().max(500).nullable().optional(),
  welcome_message: z.string().max(2000).nullable().optional(),
  placeholder_text: z.string().max(500).nullable().optional(),
  position: z.enum(['bottom-right', 'bottom-left']).optional(),
  // Read by the AI, the e-mails and the help center, which have the region's
  // languages only: never a visitor language pack.
  locale: z.string().max(16).refine((v) => !isPackLanguage(resolveVisitorLanguage(v)), 'visitor_language_locale').optional(),
  // The widget's language: 'auto' (the visitor's browser, among the
  // platform's languages, else `locale`) or one language, which /config
  // clamps to the platform's.
  // A visitor language is stored by its exact id (`pt-BR`, shared/visitorLanguages.ts).
  widget_language: z.string().trim().max(16)
    .transform((v) => visitorLanguage(v)?.id ?? v.toLowerCase())
    .pipe(z.string().regex(/^(auto|[a-z]{2}|[a-z]{2}-[A-Z][A-Za-z]{1,3})$/)).optional(),
  // Which of the platform's visitor languages this widget offers while it is
  // on automatic (migration 449); null = all of them. Unknown ids are refused.
  widget_languages: boundedArray(z.string().trim().max(16)
    .refine((v) => !!visitorLanguage(v), 'visitor_language_unknown')
    .transform((v) => visitorLanguage(v).id), 60, 1)
    .transform((ids) => [...new Set(ids)]).nullable().optional(),
  // The legacy logo link (no field writes it any more) can only be cleared:
  // the widget then shows the logo uploaded in Settings → General.
  logo_url: z.null().optional(),
  show_logo: z.boolean().optional(),
  show_team_avatars: z.boolean().optional(),
  show_powered_by: z.boolean().optional(),
  // Chat widget template (migration 275): the id must be one the Super Admin
  // keeps enabled (checked below); null follows the catalog's default. The
  // options are validated per key (shared/chatTemplateCatalog.ts); unknown
  // keys are dropped.
  widget_template_id: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,31}$/).nullable().optional(),
  widget_template_options: z.record(z.string(), z.unknown()).optional(),
  // The home screen's cards (migration 448), each checked by
  // shared/widgetHomeCards.ts below: [] clears them on any plan.
  home_cards: boundedArray(z.record(z.string(), z.unknown()), HOME_CARD_LIMITS.cards).optional(),
  // The estimated reply time (migration 448), while reply_time_text is null.
  reply_time_estimate_enabled: z.boolean().optional(),
  // Shopping in the chat (migration 451, shared/widgetShop.ts): the product
  // cards, "Add to cart" on them, and the workspace's coupons.
  shop_cards_enabled: z.boolean().optional(),
  shop_cart_enabled: z.boolean().optional(),
  shop_coupons_enabled: z.boolean().optional(),
  // Tickets (migration 452, shared/visitorTickets.ts): how visitors are offered
  // them, and what the form asks. {} is the default form, and stays {}: the
  // plan guard takes it back on any plan.
  ticket_mode: z.enum(TICKET_MODES).optional(),
  ticket_form: z.unknown().transform((value, ctx) => {
    const form = cleanTicketForm(value);
    if (form.ok === true) return Object.keys(value as object).length ? form.value : {};
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: form.problem, path: form.at ? form.at.split('.') : [] });
    return z.NEVER;
  }).optional(),
  // What a visitor can do with their chat (migration 453, shared/widgetControls.ts):
  // the menu, the separate window, "End chat", the printout, the two mails
  // (only while the platform sends visitors any) and the look of a rating.
  chat_menu_enabled: z.boolean().optional(),
  chat_window_enabled: z.boolean().optional(),
  end_chat_enabled: z.boolean().optional(),
  chat_export_enabled: z.boolean().optional(),
  transcript_email_enabled: z.boolean().optional(),
  rating_reminder_enabled: z.boolean().optional(),
  rating_style: z.enum(RATING_STYLES).optional(),
  // Calls from the chat, and a screen shown in a live call (migration 454,
  // shared/callScreenShare.ts).
  call_actions_enabled: z.boolean().optional(),
  call_screen_share_enabled: z.boolean().optional(),
  // The page "book a time" opens (migration 449c, shared/widgetBooking.ts);
  // '' and null clear it.
  booking_url: z.string().max(2000).nullable().transform((value, ctx) => {
    const booking = parseBookingUrl(value);
    if (booking.ok === true) return booking.url;
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: booking.code });
    return z.NEVER;
  }).optional(),
  // Launcher (FAB)
  fab_label: z.string().max(100).nullable().optional(),
  fab_scale: z.number().min(50).max(300).optional(),
  // The launcher's style (shared/launcherStyles.ts): known values only, so a
  // stored icon can never be a name such as "constructor".
  fab_icon: z.enum(FAB_ICON_IDS).nullable().optional(),
  fab_shape: z.enum(FAB_SHAPES).optional(),
  // NO fab_image_url. The launcher image is uploaded to WebYar storage
  // through POST /:workspaceId/fab-image, which records only
  // `fab_image_storage_key`; the link is derived on read. A settings PATCH
  // that could write an arbitrary image URL would reopen exactly the
  // manual-URL path this platform does not have — and because this schema
  // is `.strict()`, a client still sending the field gets a 400 naming it.
  // Master + per-feature toggles
  enabled: z.boolean().optional(),
  chat_enabled: z.boolean().optional(),
  kb_enabled: z.boolean().optional(),
  visitor_tracking_enabled: z.boolean().optional(),
  attachments_enabled: z.boolean().optional(),
  voice_notes_enabled: z.boolean().optional(),
  emoji_enabled: z.boolean().optional(),
  live_chat_enabled: z.boolean().optional(),
  smart_engagement_enabled: z.boolean().optional(),
  store_raw_ip: z.boolean().optional(),
  // Visitor privacy (P-01, migration 281; Settings → Privacy requests):
  // wait for the visitor's consent before tracking, keep tracked pages'
  // query strings, and how long visitor tracking data is kept (null: the
  // platform's default, data_retention_policies).
  tracking_requires_consent: z.boolean().optional(),
  tracking_keep_query: z.boolean().optional(),
  visitor_data_retention_days: z.number().int().min(30).max(1095).nullable().optional(),
  // Domains
  allowed_domains: boundedArray(z.string().max(255), 1000).optional(),
  allow_subdomains: z.boolean().optional(),
  // Assignment / availability
  assignment_mode: z.enum(['auto', 'round_robin', 'manual']).optional(),
  // Chat routing (migration 278): the returning visitor's operator, the
  // default capacity per operator and the first-response timeout (0 = off).
  last_agent_routing_enabled: z.boolean().optional(),
  last_agent_window_days: z.number().int().min(1).max(365).optional(),
  default_max_concurrent_chats: z.number().int().min(1).max(50).optional(),
  first_response_timeout_minutes: z.number().int().min(0).max(60).optional(),
  // The inactivity close (migration 284): hours a widget conversation may go
  // without an exchange before the system closes it, or null for the
  // platform's default. Not plan gated (every workspace has it; no off).
  inactivity_close_hours: z.number().int().min(INACTIVITY_CLOSE_MIN_HOURS).max(INACTIVITY_CLOSE_MAX_HOURS).nullable().optional(),
  // The visitor's "your message has a reply" email (migration 310; every plan).
  visitor_reply_email: z.boolean().optional(),
  offline_mode: z.enum(['hide_widget', 'show_offline_message', 'capture_message']).optional(),
  // The panel's fields carry the same caps (maxLength), so a save is never
  // refused for a length the field allowed.
  offline_message_localized: boundedRecord(z.string().max(2000), 50).nullable().optional(),
  availability_labels: boundedRecord(boundedRecord(z.string().max(100), 50), 50).nullable().optional(),
  business_hours: businessHoursSchema.optional(),
}).strict();

widgetSettingsRouter.patch('/:workspaceId', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const parsed = widgetSettingsPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid input',
      // Zod names exactly which key(s) were rejected (unknown, wrong type,
      // out of range) — surfaced so a legitimate caller can see what to fix,
      // without ever echoing the rejected VALUE back.
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const auth = await requireManageWithPhoneVerified(req, res, workspaceId);
  if (!auth) return;

  // Plan enforcement — never let the operator UI (or a crafted request) turn
  // on a widget behaviour the workspace plan does not grant, or exceed the
  // embed-domain cap.
  const entitlements = await resolveWidgetEntitlements(config, workspaceId);
  const sb = getServiceClient(config);
  const refuseForPlan = (denied: string[]) => (entitlements.degraded
    // A plan that could not be read refuses nothing for good: try again.
    ? res.status(503).json({ error: 'entitlements_unavailable' })
    : res.status(403).json({ error: 'plan_upgrade_required', denied, maxWidgetDomains: entitlements.maxDomains }));
  /** The row as it is, for a switch that only refuses what this save turns on; null when unreadable. */
  const storedRow = async (): Promise<Record<string, unknown> | null> => {
    const { data, error } = await sb.from('widget_settings').select('*').eq('workspace_id', workspaceId).maybeSingle();
    return error ? null : (data ?? {}) as Record<string, unknown>;
  };
  // The two mails to a visitor are nobody's to turn on while the platform
  // sends visitors none (shared/visitorEmail.ts), whatever the plan says.
  if (!VISITOR_EMAIL_FEATURES_ENABLED) {
    const asked = CONTROL_MAIL_COLUMNS.filter((column) => (parsed.data as Record<string, unknown>)[column] === true);
    const stored = asked.length ? await storedRow() : {};
    if (!stored) return res.status(500).json({ error: 'settings_unreadable' });
    if (asked.some((column) => stored[column] !== true)) return res.status(403).json({ error: 'visitor_email_disabled' });
  }
  let guard = guardWidgetSettingsPatch(parsed.data as Record<string, unknown>, entitlements);
  if (!guard.ok) {
    // What is stored already may be sent back, or made less of.
    const stored = await storedRow();
    if (!stored) return res.status(500).json({ error: 'settings_unreadable' });
    guard = guardWidgetSettingsPatch(parsed.data as Record<string, unknown>, entitlements, stored);
    if (!guard.ok) return refuseForPlan(guard.denied);
  }

  // The powered-by footer may only be switched OFF by the workspace when the
  // plan grants that right; otherwise it stays forced ON.
  const patch = { ...(parsed.data as Record<string, unknown>) };
  if ('show_powered_by' in patch && entitlements.features.widget_powered_by_toggle !== true) {
    patch.show_powered_by = true;
  }

  // A template may be chosen only while the Super Admin keeps it enabled for
  // the running edition (the catalog the widget reads); it is stored under
  // its current id. Before migration 275 there is nowhere to store either
  // field: 409, not a refusal of the id itself.
  if ('widget_template_id' in patch || 'widget_template_options' in patch) {
    const { catalog, ready } = await getChatTemplateCatalog(config);
    if (!ready) return res.status(409).json(TEMPLATE_CATALOG_MIGRATION_REQUIRED);
    if (typeof patch.widget_template_id === 'string') {
      const id = canonicalChatTemplateId(catalog.edition, patch.widget_template_id);
      if (!id || !enabledChatTemplateIds(catalog).includes(id)) {
        return res.status(400).json({
          error: 'template_not_available',
          issues: [{ path: 'widget_template_id', message: 'template_not_available' }],
        });
      }
      patch.widget_template_id = id;
    }
  }
  if ('widget_template_options' in patch) {
    const options = cleanTemplateOptionsInput(patch.widget_template_options);
    if (options.ok === false) {
      return res.status(400).json({
        error: options.problem,
        issues: [{ path: options.key ? `widget_template_options.${options.key}` : 'widget_template_options', message: options.problem }],
      });
    }
    // A topic's department that is gone, or another workspace's, is dropped.
    patch.widget_template_options = await withKnownTopicDepartments(sb, workspaceId, options.value);
    // An option with a plan switch of its own is refused only when this save turns it on.
    const plan = templateOptionsPlan(entitlements);
    if (Object.values(plan).includes(false)) {
      const [stored, { catalog }] = await Promise.all([storedRow(), getChatTemplateCatalog(config)]);
      if (!stored) return res.status(500).json({ error: 'settings_unreadable' });
      const templateId = resolveWorkspaceChatTemplate(catalog, patch.widget_template_id ?? stored.widget_template_id, entitlements.features.widget_appearance !== false);
      // Compared with what the page shows: the Super Admin's defaults under the
      // workspace's own. The page sends a list back whole, inherited topics included.
      const denied = templateOptionsDenied(templateId, options.value, resolveChatTemplateOptions(catalog, templateId, stored.widget_template_options), plan);
      if (denied.length) return refuseForPlan(denied);
    }
  }

  // A visitor language only while the platform offers it; what the row holds
  // already never blocks another save.
  const askedLanguages = [
    ...(typeof patch.widget_language === 'string' && patch.widget_language !== 'auto' ? [patch.widget_language] : []),
    ...((patch.widget_languages as string[] | null | undefined) ?? []),
  ];
  if (askedLanguages.some(isPackLanguage) && !planGives(entitlements, WIDGET_VISITOR_LANGUAGES_KEY)) {
    const stored = await storedRow();
    if (!stored) return res.status(500).json({ error: 'settings_unreadable' });
    const kept = [stored.widget_language, ...((stored.widget_languages as unknown[] | null | undefined) ?? [])];
    if (askedLanguages.some((id) => isPackLanguage(id) && !kept.includes(id))) return refuseForPlan([WIDGET_VISITOR_LANGUAGES_KEY]);
  }
  if (askedLanguages.length) {
    try {
      const languages = await platformVisitorLanguages(config);
      if (!languages.ready && askedLanguages.some(isPackLanguage)) return res.status(409).json(VISITOR_LANGUAGES_MIGRATION_REQUIRED);
      if (unofferedVisitorLanguage(languages, askedLanguages)) {
        const stored = await sb.from('widget_settings').select('*').eq('workspace_id', workspaceId).maybeSingle();
        if (stored.error) return res.status(500).json({ error: stored.error.message });
        const row = stored.data as { widget_language?: string | null; widget_languages?: string[] | null } | null;
        const id = (typeof patch.widget_language === 'string' && patch.widget_language !== 'auto'
          ? unofferedVisitorLanguage(languages, [patch.widget_language], [row?.widget_language]) : null)
          ?? unofferedVisitorLanguage(languages, (patch.widget_languages as string[] | null | undefined) ?? [], row?.widget_languages ?? []);
        if (id) return res.status(400).json({ error: 'visitor_language_not_offered', id });
      }
    } catch (err) {
      // en, fa and tr need no list: they are saved as before while it cannot be read.
      if (askedLanguages.some(isPackLanguage)) {
        if (respondEditionUnavailable(res, err)) return;
        return res.status(500).json({ error: (err as Error).message });
      }
    }
  }

  const store = async () => {
    let storedHomeCards: unknown = null;
    if ('home_cards' in patch) {
      const cards = cleanHomeCardsInput(patch.home_cards, workspaceId);
      if (cards.ok === false) {
        const path = ['home_cards', cards.index, cards.field].filter((part) => part !== null).join('.');
        return res.status(400).json({ error: 'invalid_home_cards', issues: [{ path, message: cards.problem }] });
      }
      patch.home_cards = cards.value;
      // What the save drops is deleted after it. Unreadable (before 448 there is
      // no column): nothing is deleted, and the save below answers.
      storedHomeCards = (await sb.from('widget_settings').select('home_cards').eq('workspace_id', workspaceId).maybeSingle()).data?.home_cards;
      // A card that starts a guided flow is that plan switch's: only one that is new, or names another flow, is refused.
      if (!planGives(entitlements, VISITOR_FLOWS_KEY)) {
        const known = new Set(readHomeCards(storedHomeCards, workspaceId).flatMap((c) => (c.type === 'contact' && c.flow_id ? [`${c.id} ${c.flow_id}`] : [])));
        if (cards.value.some((c) => c.type === 'contact' && c.flow_id && !known.has(`${c.id} ${c.flow_id}`))) return refuseForPlan([VISITOR_FLOWS_KEY]);
      }
      // A list from a window opened earlier may still name a picture that a later save deleted.
      const gone = await deletedHomeImageAt(config, workspaceId, storedHomeCards, cards.value);
      if (gone >= 0) {
        return res.status(400).json({ error: 'invalid_home_cards', issues: [{ path: `home_cards.${gone}.image_key`, message: 'image_deleted' }] });
      }
    }

    const labelsSaved = 'widget_template_options' in patch ? await followEditedLabels(config, workspaceId) : null;
    const { data, error } = await sb
      .from('widget_settings')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .select()
      .single();
    if (error) {
      // A database from before migration 275 has no template columns yet.
      if (isTemplateColumnMissing(error)) return res.status(409).json(TEMPLATE_CATALOG_MIGRATION_REQUIRED);
      // Before migration 284 there is no inactivity_close_hours column.
      if ('inactivity_close_hours' in patch && isInactivityColumnMissing(error)) {
        return res.status(409).json(INACTIVITY_CLOSE_MIGRATION_REQUIRED);
      }
      // Before migration 310 there is no visitor_reply_email column.
      if ('visitor_reply_email' in patch && ['42703', 'PGRST204'].includes(String(error.code)) && /visitor_reply_email/.test(error.message)) {
        return res.status(409).json({ error: 'visitor_reply_email_migration_required' });
      }
      // Before migration 448 there are neither home cards nor an estimated reply time.
      if (['42703', 'PGRST204'].includes(String(error.code))) {
        if ('home_cards' in patch && /home_cards/.test(error.message)) return res.status(409).json({ error: 'home_cards_migration_required' });
        if ('reply_time_estimate_enabled' in patch && /reply_time_estimate_enabled/.test(error.message)) {
          return res.status(409).json({ error: 'reply_estimate_migration_required' });
        }
        // Before migration 451 there is no shopping in the chat.
        if (Object.values(SHOP_SWITCHES).some(({ column }) => column in patch && error.message.includes(column))) return res.status(409).json(SHOP_MIGRATION_REQUIRED);
        // Before migration 452 there are no tickets.
        if (['ticket_mode', 'ticket_form'].some((column) => column in patch && error.message.includes(column))) return res.status(409).json(TICKETS_MIGRATION_REQUIRED);
        // Before migration 453 there is nothing a visitor can do with their chat.
        if (CONTROL_COLUMNS.some((column) => column in patch && error.message.includes(column))) return res.status(409).json(CONTROLS_MIGRATION_REQUIRED);
        // Before migration 454 there are neither calls from the chat nor a shown screen.
        if (Object.values(CALL_SWITCHES).some(({ column }) => column in patch && error.message.includes(column))) return res.status(409).json(CALLS_MIGRATION_REQUIRED);
        // Before migration 449c there is no booking link.
        if ('booking_url' in patch && isBookingColumnMissing(error)) return res.status(409).json(BOOKING_MIGRATION_REQUIRED);
        // Before migration 449 there is no list of offered languages.
        if ('widget_languages' in patch && isWidgetLanguagesColumnMissing(error)) return res.status(409).json(VISITOR_LANGUAGES_MIGRATION_REQUIRED);
      }
      return res.status(500).json({ error: error.message });
    }
    // An edited topic keeps its translations (docs/visitor-widget/P2D.md §8).
    await labelsSaved?.();
    // Embed allow-list / subdomain policy is read on every widget request from
    // a short-lived cache — drop it now so the change is live immediately
    // instead of after the TTL. The widget config snapshot too, on every node.
    invalidateWorkspaceOriginCache(workspaceId);
    publishCacheInvalidation([`widget:${workspaceId}`, `origin:${workspaceId}`]);
    if ('home_cards' in patch) await deleteUnusedHomeImages(config, workspaceId, storedHomeCards);
    return res.json({ settings: await withDerivedFabImageUrl(config, workspaceId, data) });
  };
  return 'home_cards' in patch ? withHomeCardTurn(workspaceId, store) : store();
});

// ── widget launcher (FAB) image ───────────────────────────────────
//
// The ONE way this file's bytes get into the platform. It is deliberately
// NOT the generic storage API plus a settings PATCH: that shape let the
// browser choose the object key AND then persist whatever provider URL the
// upload returned, so the row recorded a vendor hostname with no key behind
// it and a provider promotion silently broke every launcher.
//
// Here the server owns every part of it: it authorizes `manage`, validates
// the bytes, BUILDS THE KEY ITSELF (the client cannot influence it), uploads
// through the workspace-owned primitive, and stores only the key. The URL in
// the response is derived from that key, exactly as every later read derives
// it.

const FAB_IMAGE_MIMES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};
const FAB_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

export const fabImageSchema = z.object({
  contentType: z.string().max(80),
  /** base64 — the same transport the account-avatar and branding uploads use. */
  data: z.string().min(1),
  /** Sent by the panel; the stored object is named by its own type. */
  fileName: z.string().max(160).optional(),
}).strict();

/**
 * An uploaded picture's bytes and its own type, or null once it was refused
 * (the answer is sent). The bytes decide the type (a JPEG saved as .png is
 * still a JPEG): the type and the name sent with them go no further.
 */
export function decodedImage(
  res: Response, input: { contentType?: string; data?: string }, name: string, maxBytes: number,
): { buffer: Buffer; contentType: string; ext: string } | null {
  const refuse = (status: number, error: string) => { res.status(status).json({ error }); return null; };
  if (!FAB_IMAGE_MIMES[String(input.contentType).toLowerCase()]) return refuse(415, 'unsupported_image_type');
  const buffer = Buffer.from(String(input.data), 'base64');
  if (buffer.length === 0) return refuse(400, 'empty_file');
  if (buffer.length > maxBytes) return refuse(413, 'file_too_large');
  const image = Object.entries(FAB_IMAGE_MIMES).find(([mime, ext]) => validateAvatarBytes({
    filename: `${name}.${ext}`, declaredMime: mime, buf: buffer, maxBytes,
  }).ok);
  return image ? { buffer, contentType: image[0], ext: image[1] } : refuse(415, 'unsupported_image_type');
}

widgetSettingsRouter.post('/:workspaceId/fab-image', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const parsed = fabImageSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid input',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const auth = await requireManageWithPhoneVerified(req, res, workspaceId);
  if (!auth) return;
  // The launcher image is a launcher style, under the capability of the
  // icon choice (a plan without it wears the chat circle; /config then
  // serves no image either: WIDGET_CUSTOMIZATION_CAPABILITY). Removing one
  // stays possible on any plan.
  const fabEntitlements = await resolveWidgetEntitlements(config, workspaceId);
  if (fabEntitlements.features.widget_launcher_icon === false) {
    return res.status(403).json({ error: 'plan_upgrade_required', denied: ['widget_launcher_icon'] });
  }

  const image = decodedImage(res, parsed.data, 'launcher', FAB_IMAGE_MAX_BYTES);
  if (!image) return;
  const { buffer, contentType, ext } = image;
  // The image counts toward storage_mb: over the plan's limit no new file is
  // stored (simple billing phase 4; only while billing locks are on).
  if (!(await storageUploadAllowed(config, workspaceId, res))) return;

  const sb = getServiceClient(config);
  const { data: previous } = await sb
    .from('widget_settings')
    .select('fab_image_storage_key')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const previousKey = typeof previous?.fab_image_storage_key === 'string'
    ? previous.fab_image_storage_key
    : null;

  // Server-built key. `widgetAssetKey` roots it at
  // workspace/<id>/widget/launcher/, which is what migration 190's
  // ownership CHECK on this column requires.
  const fileKey = widgetAssetKey({
    workspaceId,
    category: 'launcher',
    fileName: `launcher.${ext}`,
  });

  const uploaded = await uploadForOwner(config, {
    owner: { kind: 'workspace', workspaceId },
    fileKey,
    data: buffer,
    contentType,
  });
  if (!uploaded.success) {
    return res.status(502).json({ error: 'upload_failed', details: uploaded.error });
  }

  // KEY ONLY. The legacy URL column is cleared in the same statement so a
  // value written by the old browser-upload path cannot outlive the key
  // that replaces it.
  const { data: saved, error } = await sb
    .from('widget_settings')
    .update({
      fab_image_storage_key: fileKey,
      fab_image_url: null,
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_id', workspaceId)
    .select()
    .single();
  if (error) return res.status(500).json({ error: error.message });
  publishCacheInvalidation([`widget:${workspaceId}`]);

  if (previousKey && previousKey !== fileKey) {
    await deleteForOwner(config, { kind: 'workspace', workspaceId }, previousKey).catch(() => undefined);
  }

  return res.json({ settings: await withDerivedFabImageUrl(config, workspaceId, saved) });
});

widgetSettingsRouter.delete('/:workspaceId/fab-image', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const auth = await requireManageWithPhoneVerified(req, res, workspaceId);
  if (!auth) return;

  const sb = getServiceClient(config);
  const { data: previous } = await sb
    .from('widget_settings')
    .select('fab_image_storage_key')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const previousKey = typeof previous?.fab_image_storage_key === 'string'
    ? previous.fab_image_storage_key
    : null;

  const { data: saved, error } = await sb
    .from('widget_settings')
    .update({
      fab_image_storage_key: null,
      // Also clears any legacy URL, so removing the image removes it for
      // rows that predate the key column too.
      fab_image_url: null,
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_id', workspaceId)
    .select()
    .single();
  if (error) return res.status(500).json({ error: error.message });
  publishCacheInvalidation([`widget:${workspaceId}`]);

  if (previousKey) {
    await deleteForOwner(config, { kind: 'workspace', workspaceId }, previousKey).catch(() => undefined);
  }

  return res.json({ settings: await withDerivedFabImageUrl(config, workspaceId, saved) });
});

// ── a home card's uploaded picture ────────────────────────────────
//
// The launcher image's way (the server checks the bytes and builds the key),
// except that no row is written: the card names the key once the cards are
// saved (PATCH), which also deletes a picture they stop naming.
widgetSettingsRouter.post('/:workspaceId/home-image', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const parsed = fabImageSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid input',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const auth = await requireManageWithPhoneVerified(req, res, workspaceId);
  if (!auth) return;
  const entitlements = await resolveWidgetEntitlements(config, workspaceId);
  if (entitlements.features.widget_home_cards === false) {
    // A plan that could not be read refuses nothing for good: try again.
    if (entitlements.degraded) return res.status(503).json({ error: 'entitlements_unavailable' });
    return res.status(403).json({ error: 'plan_upgrade_required', denied: ['widget_home_cards'] });
  }
  const image = decodedImage(res, parsed.data, 'card', HOME_CARD_LIMITS.imageBytes);
  if (!image) return;
  if (!(await storageUploadAllowed(config, workspaceId, res))) return;

  const key = widgetAssetKey({ workspaceId: workspaceId.toLowerCase(), category: 'home', fileName: `card.${image.ext}` });
  const uploaded = await uploadForOwner(config, {
    owner: { kind: 'workspace', workspaceId },
    fileKey: key,
    data: image.buffer,
    contentType: image.contentType,
  });
  if (!uploaded.success) return res.status(502).json({ error: 'upload_failed', details: uploaded.error });
  const url = await createStorageUrlResolver(config).workspace(workspaceId, key);
  return res.json({ key, url });
});

/** Gives up a picture that no saved card names (one uploaded and then replaced or removed before the save). */
widgetSettingsRouter.delete('/:workspaceId/home-image', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const auth = await requireManageWithPhoneVerified(req, res, workspaceId);
  if (!auth) return;
  const key: unknown = (req.body as { key?: unknown } | undefined)?.key;
  if (!isHomeImageKey(key, workspaceId)) return res.status(400).json({ error: 'invalid_key' });
  return withHomeCardTurn(workspaceId, async () => {
    const { data, error } = await getServiceClient(config)
      .from('widget_settings').select('*').eq('workspace_id', workspaceId).maybeSingle();
    // Not known to be unused: kept.
    if (error) return res.status(500).json({ error: error.message });
    if (homeCardImageKeys(readHomeCards((data as { home_cards?: unknown } | null)?.home_cards, workspaceId)).includes(key)) {
      return res.status(409).json({ error: 'in_use' });
    }
    await deleteForOwner(config, { kind: 'workspace', workspaceId }, key).catch(() => undefined);
    return res.json({ ok: true });
  });
});

// ── widget_settings.debug_mode (per workspace, platform-admin only) ──
// Deliberately isolated from the generic PATCH above — see the comment
// there. Flips widget diagnostics on/off for EVERY visitor of this
// workspace; a platform-support tool for actively troubleshooting one
// customer, gated the same way as the platform-wide settings further
// below (requirePlatformAdmin), never the workspace's own `manage` check.
// Kept as its own tiny endpoint/schema rather than folded into the
// generic one so it can never be set as a side effect of an unrelated
// settings save.
const widgetDebugModeSchema = z.object({ debug_mode: z.boolean() }).strict();

widgetSettingsRouter.patch('/:workspaceId/debug', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const parsed = widgetDebugModeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input — expects { debug_mode: boolean }' });
  const actorUserId = await requirePlatformAdmin(req, res);
  if (!actorUserId) return;
  const sb = getServiceClient(config);

  // Read the current value first — the audit event below needs old AND new,
  // and this also lets us skip both the write and the audit row when the
  // request is a genuine no-op (already at the requested value).
  const { data: before, error: beforeErr } = await sb
    .from('widget_settings')
    .select('debug_mode')
    .eq('workspace_id', workspaceId)
    .single();
  if (beforeErr) return res.status(500).json({ error: beforeErr.message });

  const oldValue = !!before?.debug_mode;
  const newValue = parsed.data.debug_mode;

  // A genuine no-op (already at the requested value) does neither the
  // widget_settings UPDATE nor the audit_logs INSERT — there is no state
  // change to persist or to audit, and skipping the UPDATE also avoids
  // bumping updated_at for nothing.
  if (oldValue === newValue) {
    return res.json({ settings: { workspace_id: workspaceId, debug_mode: oldValue } });
  }

  const { data, error } = await sb
    .from('widget_settings')
    .update({ debug_mode: newValue, updated_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId)
    .select('workspace_id, debug_mode')
    .single();
  if (error) return res.status(500).json({ error: error.message });
  publishCacheInvalidation([`widget:${workspaceId}`]);

  // Durable audit trail — reuses the existing audit_logs table (the SAME
  // one server/routes/adminManagement.ts's audit viewer already reads),
  // not a second audit subsystem. This field flips widget diagnostics on
  // for every visitor of the workspace, so who changed it and when is a
  // compliance-relevant fact worth its own row, not just an updated_at
  // bump on widget_settings. No token, session, or visitor PII is ever
  // in scope here — old_value/new_value are strictly {debug_mode: boolean}.
  // Supabase/PostgREST resolves query failures as {data, error} rather
  // than throwing — inspect `error` explicitly, matching every other
  // writer in this file, rather than relying on a try/catch that a normal
  // failure response would never trigger. Best-effort either way: a
  // logging failure must never fail the actual setting change.
  const { error: auditError } = await insertAuditLogRows(config, sb, {
    workspace_id: workspaceId,
    user_id: actorUserId,
    entity_type: 'widget_settings',
    entity_id: workspaceId,
    action: 'widget_settings.debug_mode_changed',
    old_value: { debug_mode: oldValue },
    new_value: { debug_mode: newValue },
  });
  if (auditError) {
    console.warn('[widget-settings-debug] audit_logs insert failed:', auditError.message);
  }

  return res.json({ settings: data });
});

// ── widget_prechat_settings (per workspace) ───────────────────────

widgetSettingsRouter.get('/:workspaceId/prechat', async (req, res) => {
  const config = serverConfigOf(req);
  // Widget configuration is an owner/admin surface: operators are denied at
  // the API layer, not only in the sidebar/route guards.
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true });
  if (!auth) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('widget_prechat_settings')
    .select('*')
    .eq('workspace_id', req.params.workspaceId)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ settings: data });
});

/**
 * Explicit allowlist for `widget_prechat_settings` — same fail-closed
 * `.strict()` principle as the generic widget_settings PATCH above, derived
 * from the real caller (src/hooks/useWidgetIdentity.ts's
 * `WidgetPrechatSettings` type, as actually sent by
 * src/components/app/widget/PrechatSection.tsx). `workspace_id` is
 * deliberately NOT accepted from the client at all — the server injects it
 * from the URL param below, so a request body can never target a
 * different workspace's row. `created_at`/`updated_at` are excluded the
 * same way as on widget_settings.
 */
const widgetPrechatPatchSchema = z.object({
  ask_name: z.boolean().optional(),
  ask_email: z.boolean().optional(),
  ask_phone: z.boolean().optional(),
  require_name: z.boolean().optional(),
  require_email: z.boolean().optional(),
  require_phone: z.boolean().optional(),
  verify_email: z.boolean().optional(),
  verify_phone: z.boolean().optional(),
  prechat_timing: z.enum(['always', 'after_handoff', 'never']).optional(),
  // Retired since PR #359 (migration 284's comment): still accepted, so an
  // older panel's save is not refused, and never written (the inactivity
  // close, widget_settings.inactivity_close_hours, ends an idle conversation).
  history_continue_window_hours: z.number().int().min(0).max(8760).optional(),
  // The privacy line of the visitor's forms (P-01, migration 281). Not plan
  // gated: a form that collects details may always say how they are used.
  privacy_notice_enabled: z.boolean().optional(),
  privacy_notice_text: z.string().max(PRIVACY_NOTICE_MAX).nullable().optional(),
  privacy_policy_url: z.string().trim().max(PRIVACY_URL_MAX).nullable().optional()
    .refine((v) => v == null || v === '' || privacyPolicyUrl(v) !== null, { message: 'https_url_required' }),
  privacy_consent_required: z.boolean().optional(),
}).strict();

const PRECHAT_PRIVACY_KEYS = ['privacy_notice_enabled', 'privacy_notice_text', 'privacy_policy_url', 'privacy_consent_required'] as const;

widgetSettingsRouter.put('/:workspaceId/prechat', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const parsed = widgetPrechatPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid input',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const auth = await requireManageWithPhoneVerified(req, res, workspaceId);
  if (!auth) return;

  // Plan enforcement — the pre-chat form is a plan-gated tab (its privacy
  // line is not: a change of that alone is always taken).
  const formKeys = Object.keys(parsed.data).filter((k) => !(PRECHAT_PRIVACY_KEYS as readonly string[]).includes(k));
  const prechatEnt = await resolveWidgetEntitlements(config, workspaceId);
  if (formKeys.length && prechatEnt.features.widget_prechat_form === false) {
    return res.status(403).json({ error: 'plan_upgrade_required', denied: ['widget_prechat_form'] });
  }

  const sb = getServiceClient(config);
  // The row as it will be stored, whole (shared/prechatPolicy.ts): the
  // stored one (or what a workspace without one is asked) under this patch,
  // every field required only while it is asked. Writing every field keeps
  // a first save from taking the table's defaults (name and email required)
  // for the ones the patch leaves out. A field the Super Admin locked keeps
  // the workspace's own choice: the lock applies when the form is served,
  // and the choice comes back once the lock is lifted.
  const [{ data: current, error: readError }, inputs] = await Promise.all([
    sb.from('widget_prechat_settings').select('*').eq('workspace_id', workspaceId).maybeSingle(),
    prechatPolicyInputs(config, workspaceId),
  ]);
  if (readError) return res.status(500).json({ error: readError.message });
  const policy = normalizePreChatPolicy(inputs.policy);
  const patch: Record<string, unknown> = { ...parsed.data };
  for (const field of PRECHAT_FIELDS) {
    if (!isPrechatFieldLocked(policy[field])) continue;
    delete patch[`ask_${field}`];
    delete patch[`require_${field}`];
  }
  const base = (current as PrechatSettingsRow | null) ?? defaultPrechatRow(policy);
  const merged = requireOnlyAsked({ ...base, ...patch } as PrechatSettingsRow);
  const row: Record<string, unknown> = { workspace_id: workspaceId };
  for (const field of PRECHAT_FIELDS) {
    row[`ask_${field}`] = !!merged[`ask_${field}`];
    row[`require_${field}`] = !!merged[`require_${field}`];
  }
  row.verify_email = !!merged.verify_email;
  row.verify_phone = !!merged.verify_phone;
  row.prechat_timing = normalizePrechatTiming(merged.prechat_timing);
  // history_continue_window_hours is accepted above and dropped here: it is
  // retired (nothing reads it), so the stored value stays as it was.
  // The privacy line, only as sent (a database before migration 281 has no
  // such columns, and a save that does not touch them still works there).
  if (parsed.data.privacy_notice_enabled !== undefined) row.privacy_notice_enabled = parsed.data.privacy_notice_enabled;
  if (parsed.data.privacy_consent_required !== undefined) row.privacy_consent_required = parsed.data.privacy_consent_required;
  if (parsed.data.privacy_notice_text !== undefined) {
    row.privacy_notice_text = (parsed.data.privacy_notice_text ?? '').replace(/\s+/g, ' ').trim() || null;
  }
  if (parsed.data.privacy_policy_url !== undefined) row.privacy_policy_url = privacyPolicyUrl(parsed.data.privacy_policy_url);
  // workspace_id comes from the URL param (the authorized workspace), never
  // from the request body — parsed.data cannot carry it (the schema above
  // has no such field, and .strict() would reject it if the client tried).
  const { data, error } = await sb
    .from('widget_prechat_settings')
    .upsert(row, { onConflict: 'workspace_id' })
    .select()
    .single();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ settings: data });
});

// ── Public (non-admin) projection of the platform singleton ───────
// Workspace owners need the platform-owned embed URLs, embed comments and
// "Powered by" wording to render their Install snippet, and the pre-chat
// field policy to show which of their fields the Super Admin locked
// (PrechatSection). Only a safe subset is exposed — never admin notes or
// limits.
widgetSettingsRouter.get('/platform/public', async (req, res) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('widget_platform_settings')
    .select(
      'id, widget_loader_base_url, widget_asset_base_url, widget_public_base_url, widget_api_base_url, embed_header_comment, embed_footer_comment, powered_by_enabled, powered_by_text, powered_by_brand_text, powered_by_url, prechat_name_policy, prechat_email_policy, prechat_phone_policy',
    )
    .limit(1)
    .maybeSingle();
  if (error) {
    // Read without an account: the reason is for the log.
    console.error('[widget-settings/platform/public]', error.message);
    return res.status(500).json({ error: 'platform_settings_unavailable' });
  }
  return res.json({ settings: data ?? null });
});

// ── widget_platform_settings (global singleton, platform admin only) ──


widgetSettingsRouter.get('/platform/config', async (req, res) => {
  const config = serverConfigOf(req);
  if (!(await requirePlatformAdmin(req, res))) return;
  const sb = getServiceClient(config);

  /** The PostgREST error shape this handler reports back to a platform admin. */
  type PostgrestFailure = { message?: string; details?: string; code?: string; hint?: string } | null;
  const fail = (stage: string, error: PostgrestFailure) =>
    res.status(500).json({
      error: `widget_platform_settings ${stage} failed: ${error?.message || 'unknown error'}`,
      detail: error?.details || undefined,
      hint:
        error?.code === '42P01'
          ? 'Table public.widget_platform_settings is missing — run database/migrations/044_widget_platform_settings.sql (and 046) against your database.'
          : error?.code === '42501'
            ? 'Permission denied — the backend must use the Supabase service_role key (SUPABASE_SERVICE_ROLE_KEY).'
            : error?.hint || undefined,
      code: error?.code || undefined,
    });

  const { data, error } = await sb
    .from('widget_platform_settings')
    .select('*')
    .limit(1)
    .maybeSingle();
  if (error) return fail('read', error);
  if (data) return res.json({ settings: data });

  // Self-host installs may have the table without the seeded singleton row
  // (or the row was deleted). Create it on demand — the table enforces a
  // singleton unique index, so concurrent seeds are safe.
  const seed = await sb.from('widget_platform_settings').insert({}).select().single();
  if (!seed.error) {
    invalidatePlatformPublicConfig();
    publishCacheInvalidation(['platform']);
  }
  if (seed.error) {
    const retry = await sb.from('widget_platform_settings').select('*').limit(1).maybeSingle();
    if (retry.data) return res.json({ settings: retry.data });
    return fail('seed', seed.error);
  }
  return res.json({ settings: seed.data });
});



/**
 * Dedicated schema for the platform singleton — separate from
 * widgetSettingsPatchSchema on purpose (different table, different threat
 * model: this route is already requirePlatformAdmin-only, a much smaller
 * and more trusted caller set than a workspace's own owner/admin). Still
 * `.strict()`, not `z.object({}).passthrough()`: even a trusted-admin
 * surface should not silently accept a column a future migration adds
 * before anyone has decided whether platform admins should be able to set
 * it, and immutable identifiers must never be writable through a generic
 * update regardless of who is calling.
 *
 * `id` is accepted here only to select WHICH row (this table is a
 * singleton, so there is exactly one, but the existing call convention
 * requires the id) — it is stripped from the write payload below exactly
 * as before. `created_at`/`updated_at` are never accepted; `updated_by` is
 * set by the server from the authenticated admin, never trusted from the
 * client. `alert_webhook_secret` is deliberately excluded: no current UI
 * writes it and it is a credential, not a setting — if a legitimate need
 * to rotate it via this API ever exists, it deserves the same treatment
 * debug_mode got (its own isolated, explicitly-audited endpoint), not a
 * slot in the general-purpose PATCH.
 *
 * `default_debug_mode` is likewise excluded — the repository audit in
 * 693a9c2/5e89a3b established it is not consumed anywhere in the
 * request-serving path or by workspace creation (server/routes/widget.ts's
 * visitor bootstrap response reads only the per-workspace
 * widget_settings.debug_mode, never this platform default). The column
 * stays for DB compatibility, but nothing — UI or API — may write it
 * until an explicit product decision wires it into real behavior; a
 * writable field that changes a value with no runtime effect is worse
 * than an unwritable one, since it implies a capability that does not
 * exist.
 *
 * For the same reason none of these is writable any more, though their
 * columns stay: `force_chat_enabled`, `force_kb_enabled`,
 * `force_visitor_tracking` (the plans' chat / knowledge_base /
 * visitor_tracking capabilities and each workspace's own switches decide
 * those), `default_allow_subdomains`, `enforce_domain_validation`,
 * `max_allowed_domains_per_workspace` (the widget's origin rules are the
 * workspace's Widget → Domains list under the plan's widget_domain_allowlist
 * and max_widget_domains), `max_message_length` and
 * `rate_limit_messages_per_minute` (a visitor message is at most 5000
 * characters and 15 a minute, fixed in the widget routes), and
 * `realtime_stale_resubscribe_guard_enabled` / `realtime_idle_disposal_ms`
 * (the guard is always on in the realtime client; no socket reads an idle
 * timeout). Nothing read any of them; a save answered 200 and changed
 * nothing.
 *
 * The tuning values are bounded here to the ranges their readers use
 * (services/widget/platformSettings.ts, the realtime client), the ranges the
 * page offers, so a value outside them is refused instead of stored and then
 * quietly clamped.
 */
const widgetPlatformConfigPatchSchema = z.object({
  id: z.string().uuid(),
  prechat_name_policy: z.enum(['force_on', 'force_off', 'default_on', 'default_off']).optional(),
  prechat_email_policy: z.enum(['force_on', 'force_off', 'default_on', 'default_off']).optional(),
  prechat_phone_policy: z.enum(['force_on', 'force_off', 'default_on', 'default_off']).optional(),
  admin_notes: z.string().max(10000).nullable().optional(),
  default_welcome_message: z.string().max(2000).optional(),
  widget_loader_base_url: z.string().max(2000).nullable().optional(),
  widget_asset_base_url: z.string().max(2000).nullable().optional(),
  widget_public_base_url: z.string().max(2000).nullable().optional(),
  widget_api_base_url: z.string().max(2000).nullable().optional(),
  embed_header_comment: z.string().max(5000).nullable().optional(),
  embed_footer_comment: z.string().max(5000).nullable().optional(),
  typing_rate_limit_enabled: z.boolean().optional(),
  typing_rate_limit_window_ms: z.number().int().min(PLATFORM_TUNING_RANGES.typing_rate_limit_window_ms.min).max(PLATFORM_TUNING_RANGES.typing_rate_limit_window_ms.max).optional(),
  typing_rate_limit_max_events: z.number().int().min(PLATFORM_TUNING_RANGES.typing_rate_limit_max_events.min).max(PLATFORM_TUNING_RANGES.typing_rate_limit_max_events.max).optional(),
  realtime_reconnect_jitter_pct: z.number().int().min(PLATFORM_TUNING_RANGES.realtime_reconnect_jitter_pct.min).max(PLATFORM_TUNING_RANGES.realtime_reconnect_jitter_pct.max).optional(),
  realtime_token_ttl_seconds: z.number().int().min(PLATFORM_TUNING_RANGES.realtime_token_ttl_seconds.min).max(PLATFORM_TUNING_RANGES.realtime_token_ttl_seconds.max).optional(),
  realtime_pending_max: z.number().int().min(PLATFORM_TUNING_RANGES.realtime_pending_max.min).max(PLATFORM_TUNING_RANGES.realtime_pending_max.max).optional(),
  realtime_message_dedupe_enabled: z.boolean().optional(),
  realtime_message_dedupe_window: z.number().int().min(PLATFORM_TUNING_RANGES.realtime_message_dedupe_window.min).max(PLATFORM_TUNING_RANGES.realtime_message_dedupe_window.max).optional(),
  // The inactivity close (migration 284): the switch for every workspace,
  // and the window of every workspace without its own.
  inactivity_close_enabled: z.boolean().optional(),
  inactivity_close_default_hours: z.number().int().min(INACTIVITY_CLOSE_MIN_HOURS).max(INACTIVITY_CLOSE_MAX_HOURS).optional(),
  observability_metrics_enabled: z.boolean().optional(),
  observability_structured_logs_enabled: z.boolean().optional(),
  observability_log_level: z.string().max(20).optional(),
  alerting_enabled: z.boolean().optional(),
  alert_webhook_url: z.string().max(2000).nullable().optional(),
  perf_memory_budget_mb: z.number().int().min(1).optional(),
  powered_by_enabled: z.boolean().optional(),
  powered_by_text: z.string().max(500).optional(),
  powered_by_brand_text: z.string().max(200).nullable().optional(),
  powered_by_url: z.string().max(2000).nullable().optional(),
}).strict();

widgetSettingsRouter.patch('/platform/config', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = widgetPlatformConfigPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid input',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const userId = await requirePlatformAdmin(req, res);
  if (!userId) return;
  const { id, ...updates } = parsed.data;
  const sb = getServiceClient(config);
  if (changedFieldProblems(updates, null).length) {
    // An address stored before the rule stays as it is until it is edited.
    const { data: stored, error: readError } = await sb.from('widget_platform_settings').select('*').eq('id', id).maybeSingle();
    if (readError) return res.status(500).json({ error: readError.message });
    const fields = changedFieldProblems(updates, stored as Record<string, unknown> | null);
    if (fields.length) return res.status(400).json({ error: 'Invalid input', fields });
  }
  const { data, error } = await sb
    .from('widget_platform_settings')
    .update({ ...updates, updated_by: userId })
    .eq('id', id)
    .select()
    .single();
  if (error) {
    // Before migration 284 there are no inactivity_close_* columns.
    if (('inactivity_close_enabled' in updates || 'inactivity_close_default_hours' in updates) && isInactivityColumnMissing(error)) {
      return res.status(409).json(INACTIVITY_CLOSE_MIGRATION_REQUIRED);
    }
    return res.status(500).json({ error: error.message });
  }
  // The realtime_* tuning values are part of the public config; the URL
  // bases, welcome text and powered-by wording feed the widget config; the
  // inactivity close's switch and default, the ticker and the panels.
  invalidatePlatformPublicConfig();
  invalidateInactivityCloseSettings();
  publishCacheInvalidation(['platform']);
  return res.json({ settings: data });
});
