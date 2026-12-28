/**
 * Widget capability resolution — the single authority that decides which
 * widget behaviours a workspace's plan actually allows.
 *
 * Consumers:
 *  - PATCH /api/widget-settings/:workspaceId  → rejects enabling a behaviour
 *    the plan does not grant, and caps the embed-domain allowlist.
 *  - POST  /api/widget/bootstrap (config)     → intersects every behaviour
 *    flag with the plan, so a downgrade disables the feature in widgets that
 *    are already installed on customer sites.
 *
 * Fallback contract: `check_workspace_entitlement` is fail-closed and returns
 * `feature_not_in_plan` for any key a plan JSON has never heard of. New
 * registry keys therefore fall back to their registry default — and only for
 * that one reason. Every other failure (missing plan, RPC error) stays denied.
 */
import type { ServerConfig } from '../../config.js';
import { checkEntitlementFromDB } from '../../middleware/featureGating.js';
import { getServiceClient } from '../../supabase.js';
import { normalizeDomain } from '../../utils/domain.js';
import { isPackLanguage } from '../../../shared/visitorLanguages.js';
import { CAPABILITY_REGISTRY } from '../billing/capabilityRegistry.js';
import { SHOP_SWITCHES } from '../../../shared/widgetShop.js';
import { CONTROL_SWITCHES, RATING_STYLE_SWITCH } from '../../../shared/widgetControls.js';
import { CALL_SWITCHES } from '../../../shared/callScreenShare.js';
import {
  CALL_SCREEN_SHARE_KEY,
  VISITOR_FLOWS_KEY,
  VISITOR_MAIL_LANGUAGES_KEY,
  VISITOR_WIDGET_PLAN_KEYS,
  WIDGET_BOOKING_KEY,
  WIDGET_CALL_ACTIONS_KEY,
  WIDGET_CART_KEY,
  WIDGET_COUPONS_KEY,
  WIDGET_HELP_SEARCH_KEY,
  WIDGET_PRODUCT_CARDS_KEY,
  WIDGET_QUEUE_PLACE_KEY,
  WIDGET_QUICK_TOPICS_KEY,
  WIDGET_REPLY_ESTIMATE_KEY,
  WIDGET_TICKETS_KEY,
  WIDGET_VISITOR_LANGUAGES_KEY,
  type TemplateOptionsPlan,
} from '../../../shared/visitorWidgetPlanKeys.js';

/** Widget setting column → capability key. Modules are reused, not cloned. */
export const WIDGET_SETTING_CAPABILITY: Record<string, string> = {
  chat_enabled: 'chat',
  live_chat_enabled: 'chat',
  kb_enabled: 'knowledge_base',
  knowledge_base_enabled: 'knowledge_base',
  visitor_tracking_enabled: 'visitor_tracking',
  attachments_enabled: 'widget_attachments',
  voice_notes_enabled: 'widget_voice_notes',
  emoji_enabled: 'widget_emoji',
  smart_engagement_enabled: 'widget_smart_engagement',
  store_raw_ip: 'widget_raw_ip_storage',
  show_team_avatars: 'widget_team_avatars',
  show_logo: 'widget_workspace_logo',
  reply_time_estimate_enabled: WIDGET_REPLY_ESTIMATE_KEY,
  // Shopping in the chat (migration 463): one switch per part.
  ...Object.fromEntries(Object.values(SHOP_SWITCHES).map(({ column, planKey }) => [column, planKey])),
  // What a visitor can do with their chat (migration 465): one switch per part.
  ...Object.fromEntries(Object.values(CONTROL_SWITCHES).map(({ column, planKey }) => [column, planKey])),
  // Calls from the chat, and a screen shown in a call (migration 466).
  ...Object.fromEntries(Object.values(CALL_SWITCHES).map(({ column, planKey }) => [column, planKey])),
};

/**
 * Widget → Behaviour's settings (WidgetPage's Behaviour tab). Without
 * `widget_behavior` they stay in force as stored and take no change; each
 * switch also has its own capability above. `inactivity_close_hours` is not
 * one of them: every plan has it.
 */
const WIDGET_BEHAVIOR_COLUMNS = [
  'chat_enabled',
  'kb_enabled',
  'visitor_tracking_enabled',
  'attachments_enabled',
  'voice_notes_enabled',
  'emoji_enabled',
  'store_raw_ip',
  'assignment_mode',
  'last_agent_routing_enabled',
  'last_agent_window_days',
  'default_max_concurrent_chats',
  'first_response_timeout_minutes',
] as const;

/**
 * Appearance fields the workspace may only author when the plan allows it.
 * When denied the column is reset to `reset` (null → locale/platform default)
 * both on save and in the outgoing bootstrap payload.
 */
export const WIDGET_CUSTOMIZATION_CAPABILITY: Record<string, { capability: string; reset: unknown }> = {
  reply_time_text: { capability: 'widget_reply_time_text', reset: null },
  welcome_message: { capability: 'widget_welcome_message', reset: null },
  fab_label: { capability: 'widget_launcher_label', reset: null },
  fab_scale: { capability: 'widget_launcher_size', reset: 100 },
  fab_icon: { capability: 'widget_launcher_icon', reset: 'chat' },
  // The launcher's outline (circle / square / pill) is part of its style,
  // under the same capability (shared/launcherStyles.ts).
  fab_shape: { capability: 'widget_launcher_icon', reset: 'circle' },
  // The launcher image too: without the capability the button is the chat
  // circle (the upload is refused as well).
  fab_image_storage_key: { capability: 'widget_launcher_icon', reset: null },
  fab_image_url: { capability: 'widget_launcher_icon', reset: null },
  placeholder_text: { capability: 'widget_composer_placeholder', reset: null },
  // The chat widget template choice and its options (migration 275): a plan
  // without the Appearance editor wears the catalog's default template with
  // the Super Admin's option defaults.
  widget_template_id: { capability: 'widget_appearance', reset: null },
  widget_template_options: { capability: 'widget_appearance', reset: {} },
  // The page the "book a time" topic opens (migration 461c).
  booking_url: { capability: WIDGET_BOOKING_KEY, reset: null },
  // The rest of the Appearance editor without a capability of its own: what a
  // workspace that chose nothing has (the brand's colour, the workspace's
  // name, the visitor's language, else `locale`).
  primary_color: { capability: 'widget_appearance', reset: null },
  position: { capability: 'widget_appearance', reset: 'bottom-right' },
  brand_name: { capability: 'widget_appearance', reset: null },
  widget_language: { capability: 'widget_appearance', reset: 'auto' },
  // The visitor languages the workspace offers (migration 461): all of the platform's.
  widget_languages: { capability: WIDGET_VISITOR_LANGUAGES_KEY, reset: null },
  // The home cards (migration 460): kept as stored, shown to nobody.
  home_cards: { capability: 'widget_home_cards', reset: [] },
  // Tickets (migration 464): kept as stored, offered to nobody.
  ticket_mode: { capability: WIDGET_TICKETS_KEY, reset: 'off' },
  ticket_form: { capability: WIDGET_TICKETS_KEY, reset: {} },
  // The look of a rating (migration 465): the template's own.
  [RATING_STYLE_SWITCH.column]: { capability: RATING_STYLE_SWITCH.planKey, reset: 'auto' },
};

const MODULE_KEYS = new Set(['chat', 'knowledge_base', 'visitor_tracking']);


export interface WidgetEntitlements {
  /** capability key → allowed */
  features: Record<string, boolean>;
  /** Maximum allowed embed domains; -1 = unlimited. */
  maxDomains: number;
  /**
   * True when at least one answer was unreadable (RPC error, exception,
   * unparseable payload) and therefore read as a denial. The booleans keep
   * their fail-closed meaning; a cache of them must only be short-lived.
   */
  degraded?: boolean;
}

function registryDefault(key: string): boolean | number {
  const def = CAPABILITY_REGISTRY.find((c) => c.key === key);
  if (!def) return false;
  return (def.defaultValue as boolean | number) ?? false;
}

/** A key the plan JSON never mentions falls back to the registry default. */
function isUnknownToPlan(reason?: string): boolean {
  return reason === 'feature_not_in_plan';
}

export const WIDGET_CAPABILITY_KEYS = [
  'chat',
  'knowledge_base',
  'visitor_tracking',
  'widget_attachments',
  'widget_voice_notes',
  'widget_emoji',
  'widget_smart_engagement',
  'ai_proactive_nudge',
  'widget_business_hours',
  'widget_domain_allowlist',
  'widget_assignment_routing',
  'widget_raw_ip_storage',
  'widget_reply_time_text',
  'widget_welcome_message',
  'widget_launcher_label',
  'widget_launcher_size',
  'widget_launcher_icon',
  'widget_composer_placeholder',
  'widget_team_avatars',
  'widget_workspace_logo',
  // Tab-level surfaces (Appearance / Behaviour / Pre-chat form).
  'widget_appearance',
  'widget_behavior',
  'widget_prechat_form',
  'widget_home_cards',
  // The rest of the visitor-widget work (shared/visitorWidgetPlanKeys.ts).
  // The first three have a column above; what the others stop is decided
  // where it is built (templateOptionsPlan, configSnapshot.ts).
  WIDGET_REPLY_ESTIMATE_KEY,
  WIDGET_BOOKING_KEY,
  WIDGET_VISITOR_LANGUAGES_KEY,
  WIDGET_QUICK_TOPICS_KEY,
  WIDGET_QUEUE_PLACE_KEY,
  WIDGET_HELP_SEARCH_KEY,
  VISITOR_MAIL_LANGUAGES_KEY,
  // The workspace's own texts in other languages (services/contentTranslation).
  // It clears no column: without it visitors read the originals.
  'content_translation',
  // The forms the workspace writes (services/widget/forms). No column either:
  // without it a visitor gets the forms' own fields only.
  'advanced_forms',
  // The guided flows (services/widget/flows). No column either: without it no
  // flow is offered and no step answered.
  VISITOR_FLOWS_KEY,
  // Shopping in the chat (services/widget/shop), each with a column above.
  WIDGET_PRODUCT_CARDS_KEY,
  WIDGET_CART_KEY,
  WIDGET_COUPONS_KEY,
  // Tickets (services/widget/tickets), beside `ticket_mode`.
  WIDGET_TICKETS_KEY,
  // What a visitor can do with their chat (shared/widgetControls.ts), each with a column above.
  CONTROL_SWITCHES.menu.planKey,
  CONTROL_SWITCHES.window.planKey,
  CONTROL_SWITCHES.end.planKey,
  CONTROL_SWITCHES.export.planKey,
  RATING_STYLE_SWITCH.planKey,
  CONTROL_SWITCHES.transcript.planKey,
  CONTROL_SWITCHES.reminder.planKey,
  // Calls from the chat (services/widget/calls) and a screen shown in a call
  // (services/calls/screenShareGate.ts), each with a column above.
  WIDGET_CALL_ACTIONS_KEY,
  CALL_SCREEN_SHARE_KEY,
  // Grants the workspace switch that may hide the powered-by footer. Never
  // mapped in WIDGET_SETTING_CAPABILITY: denial forces `show_powered_by` ON.
  'widget_powered_by_toggle',
] as const;


/**
 * The workspace's module overrides for the widget's module keys, in ONE read
 * (it used to be one read per key on every /config). An empty map when the
 * read fails: every key then falls through to the plan check, as before.
 */
async function loadModuleOverrides(config: ServerConfig, workspaceId: string): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  const keys = WIDGET_CAPABILITY_KEYS.filter((k) => MODULE_KEYS.has(k));
  if (keys.length === 0) return out;
  try {
    const sb = getServiceClient(config);
    const { data } = await sb
      .from('workspace_module_overrides')
      .select('module_key, enabled')
      .eq('workspace_id', workspaceId)
      .in('module_key', keys);
    for (const row of (data ?? []) as Array<{ module_key: string; enabled: boolean | null }>) {
      out.set(row.module_key, row.enabled === true);
    }
  } catch {
    /* fall through to the plan check */
  }
  return out;
}

async function resolveBoolean(
  config: ServerConfig,
  workspaceId: string,
  key: string,
  moduleOverrides: Map<string, boolean>,
  onUnreadable: () => void,
): Promise<boolean> {
  // A workspace-level module override is authoritative on its own.
  if (MODULE_KEYS.has(key) && moduleOverrides.has(key)) return moduleOverrides.get(key) === true;
  const res = await checkEntitlementFromDB(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
    workspaceId,
    key,
    { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true },
  );
  if (res.plan === 'error') onUnreadable();
  if (res.allowed) return true;
  if (isUnknownToPlan(res.reason)) return registryDefault(key) === true;
  return false;
}

/**
 * One widget capability, resolved exactly as resolveWidgetEntitlements
 * resolves it (module override, then the plan, then the registry default for
 * a key the plan never heard of), for a caller that needs only that one —
 * chat routing reads `widget_assignment_routing` on every routing run.
 */
export async function resolveWidgetCapability(
  config: ServerConfig,
  workspaceId: string,
  key: (typeof WIDGET_CAPABILITY_KEYS)[number],
  /** Called when the plan could not be read (the answer is then false, not the plan's). */
  onUnreadable: () => void = () => {},
): Promise<boolean> {
  const overrides = MODULE_KEYS.has(key) ? await loadModuleOverrides(config, workspaceId) : new Map<string, boolean>();
  return resolveBoolean(config, workspaceId, key, overrides, onUnreadable);
}

export async function resolveWidgetEntitlements(
  config: ServerConfig,
  workspaceId: string,
): Promise<WidgetEntitlements> {
  const features: Record<string, boolean> = {};
  let degraded = false;
  const markUnreadable = () => { degraded = true; };
  const moduleOverrides = await loadModuleOverrides(config, workspaceId);
  await Promise.all(
    WIDGET_CAPABILITY_KEYS.map(async (key) => {
      features[key] = await resolveBoolean(config, workspaceId, key, moduleOverrides, markUnreadable);
    }),
  );

  const limitRes = await checkEntitlementFromDB(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
    workspaceId,
    'max_widget_domains',
    { numeric: true, selfHostBillingUnlimited: config.selfHostBillingUnlimited === true },
  );
  if (limitRes.plan === 'error') markUnreadable();
  let maxDomains: number;
  if (limitRes.allowed && limitRes.limitValid && typeof limitRes.limit === 'number') {
    maxDomains = limitRes.limit;
  } else if (isUnknownToPlan(limitRes.reason) || limitRes.allowed) {
    maxDomains = Number(registryDefault('max_widget_domains')) || 0;
  } else {
    maxDomains = 0;
  }

  return degraded ? { features, maxDomains, degraded } : { features, maxDomains };
}

/**
 * The plan's answer for `widget_business_hours` alone (the Availability tab:
 * business hours and the offline behaviour), for the availability resolver's
 * callers that hold no snapshot. Null when the answer cannot be read, so a
 * blip never resets a live widget's hours (resolveWidgetEntitlements reads
 * the same answer as a denial).
 */
export async function widgetBusinessHoursAllowed(config: ServerConfig, workspaceId: string): Promise<boolean | null> {
  const res = await checkEntitlementFromDB(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
    workspaceId,
    'widget_business_hours',
    { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true },
  );
  if (res.plan === 'error') return null;
  if (res.allowed) return true;
  if (isUnknownToPlan(res.reason)) return registryDefault('widget_business_hours') === true;
  return false;
}

/** Whether the plan gives a switch of the visitor-widget work. Closed while the plan cannot be read: the widget is then as before the work. */
export function planGives(ent: Pick<WidgetEntitlements, 'features'> | null | undefined, key: (typeof WIDGET_CAPABILITY_KEYS)[number]): boolean {
  return ent?.features[key] === true;
}

/** What the plan gives of a template's options (shared/visitorWidgetPlanKeys.ts templateOptionsForPlan). */
export function templateOptionsPlan(ent: WidgetEntitlements | null | undefined): TemplateOptionsPlan {
  return {
    quickTopics: planGives(ent, WIDGET_QUICK_TOPICS_KEY),
    booking: planGives(ent, WIDGET_BOOKING_KEY),
    queuePlace: planGives(ent, WIDGET_QUEUE_PLACE_KEY),
    flows: planGives(ent, VISITOR_FLOWS_KEY),
  };
}

const isVisitorWidgetKey = (key: string): boolean => (VISITOR_WIDGET_PLAN_KEYS as readonly string[]).includes(key);

/** Force every plan-denied behaviour flag off in an outgoing settings row. */
export function applyWidgetEntitlementsToSettings<T extends Record<string, unknown>>(
  settings: T,
  ent: WidgetEntitlements,
): T {
  const out: Record<string, unknown> = { ...settings };
  for (const [column, capability] of Object.entries(WIDGET_SETTING_CAPABILITY)) {
    if (!(column in out)) continue;
    if (ent.features[capability] === false) out[column] = false;
  }
  // Appearance fields the plan does not allow authoring fall back to default.
  // Only a plan that was read says so: a failed read leaves the stored look,
  // but never what a switch of the visitor-widget work gives (planGives). The
  // last good look is the snapshot's to keep (configSnapshot.ts).
  for (const [column, def] of Object.entries(WIDGET_CUSTOMIZATION_CAPABILITY)) {
    if (!(column in out) || (ent.degraded && !isVisitorWidgetKey(def.capability))) continue;
    if (ent.features[def.capability] === false) out[column] = def.reset;
  }
  // A widget fixed to a language only a pack has reads as automatic: the
  // visitor's own among the platform's, as before there were any.
  if (!planGives(ent, WIDGET_VISITOR_LANGUAGES_KEY) && isPackLanguage(out.widget_language)) out.widget_language = 'auto';
  if (ent.features.widget_business_hours === false && out.business_hours) {
    out.business_hours = { ...(out.business_hours as Record<string, unknown>), enabled: false };
  }
  // Plans without the domain allowlist do not get embed restrictions at all —
  // the stored list is ignored everywhere (operator UI, bootstrap, origin
  // rules), never silently enforced.
  if (ent.features.widget_domain_allowlist === false) {
    if ('allowed_domains' in out) out.allowed_domains = [];
    if ('allow_subdomains' in out) out.allow_subdomains = false;
  }
  // Plans without automatic routing fall back to manual assignment.
  if (ent.features.widget_assignment_routing === false && 'assignment_mode' in out) {
    out.assignment_mode = 'manual';
  }
  return out as T;
}


/** `{}` or `[]`: options or a list that set nothing (the default of a jsonb column). */
function isEmptyJson(value: unknown): boolean {
  return !!value && typeof value === 'object' && Object.keys(value).length === 0;
}

export interface PatchGuardResult {
  ok: boolean;
  /** Capability keys the patch tried to use without entitlement. */
  denied: string[];
}

/** Does the list name a site the stored one does not (a host and its `www.` are one, as the matcher reads them)? */
function addsDomain(list: unknown[], stored: unknown): boolean {
  const before = new Set((Array.isArray(stored) ? stored : []).map((d) => normalizeDomain(String(d))));
  return list.some((d) => !before.has(normalizeDomain(String(d))));
}

/** One spelling of a value: keys in one order, without the empty ones. */
function spelled(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))
    : v)) ?? 'null';
}

/** Is it what is stored already, or, of a list, nothing but some of what is? */
function nothingNew(value: unknown, stored: unknown): boolean {
  if (!Array.isArray(value) || !Array.isArray(stored)) return spelled(value) === spelled(stored);
  const before = new Set(stored.map(spelled));
  return value.every((item) => before.has(spelled(item)));
}

/**
 * Reject a settings patch that turns ON a behaviour the plan denies, or that
 * grows the embed allowlist past the plan's cap. `stored` is the row as it is
 * now: what it holds under a switch of the visitor-widget work may be sent
 * back, and a list of it (the allowlist too) shortened, so that a card or a
 * site can always be taken off after the plan was changed. Without it nothing
 * is taken as stored.
 */
export function guardWidgetSettingsPatch(
  patch: Record<string, unknown>,
  ent: WidgetEntitlements,
  stored: Record<string, unknown> | null = null,
): PatchGuardResult {
  const denied: string[] = [];

  for (const [column, capability] of Object.entries(WIDGET_SETTING_CAPABILITY)) {
    if (!(column in patch)) continue;
    if (patch[column] === true && ent.features[capability] === false
        && !(isVisitorWidgetKey(capability) && stored?.[column] === true)) denied.push(capability);
  }

  for (const [column, def] of Object.entries(WIDGET_CUSTOMIZATION_CAPABILITY)) {
    if (!(column in patch)) continue;
    if (ent.features[def.capability] !== false) continue;
    const value = patch[column];
    const isDefault = value === def.reset || value === null || value === '' || value === undefined || isEmptyJson(value);
    if (!isDefault && !(stored && isVisitorWidgetKey(def.capability) && nothingNew(value, stored[column])) && !denied.includes(def.capability)) denied.push(def.capability);
  }

  if (ent.features.widget_behavior === false && WIDGET_BEHAVIOR_COLUMNS.some((column) => column in patch)) {
    denied.push('widget_behavior');
  }

  if ('assignment_mode' in patch
      && patch.assignment_mode !== 'manual'
      && ent.features.widget_assignment_routing === false) {
    denied.push('widget_assignment_routing');
  }

  if (patch.business_hours && (patch.business_hours as { enabled?: unknown }).enabled === true
      && ent.features.widget_business_hours === false) {
    denied.push('widget_business_hours');
  }
  // The offline behaviour belongs to the same capability: a plan without it
  // wears the leave-a-message form (availabilityRowForPlan).
  if ('offline_mode' in patch && patch.offline_mode !== 'capture_message'
      && ent.features.widget_business_hours === false
      && !denied.includes('widget_business_hours')) {
    denied.push('widget_business_hours');
  }

  if ('allowed_domains' in patch || 'allow_subdomains' in patch) {
    const list = Array.isArray(patch.allowed_domains) ? patch.allowed_domains : null;
    if (ent.features.widget_domain_allowlist === false && (list?.length || patch.allow_subdomains === true)) {
      denied.push('widget_domain_allowlist');
    } else if (list && ent.maxDomains >= 0 && list.length > ent.maxDomains && addsDomain(list, stored?.allowed_domains)) {
      denied.push('max_widget_domains');
    }
  }

  return { ok: denied.length === 0, denied };
}
