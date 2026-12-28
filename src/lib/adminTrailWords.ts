/**
 * A row of the change trail in the reader's language: what was changed, and
 * on which Super Admin page. The rows' names come from shared/adminTrail.ts
 * and from the handlers that write their own; one without words here keeps
 * its name, made readable.
 */
import type { TranslationKey } from '@/i18n';
import { ADMIN_NAV, adminNavLabelKey } from '@/components/layout/adminNav';
import { adminAuditSupportEn } from '@/i18n/adminPages/auditSupport';
import { ADMIN_PAGE_PREFIX } from '../../shared/adminTrail';

type T = (key: TranslationKey, params?: Record<string, string | number>) => string;

const WORDS = adminAuditSupportEn.audit.trail;
const BASE = 'adminPages.auditSupport.audit.trail';

export function humanize(value: string | null | undefined): string {
  if (!value) return '—';
  return value.replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const thingOf = (t: T, thing: string): string | null =>
  Object.prototype.hasOwnProperty.call(WORDS.things, thing) ? t(`${BASE}.things.${thing}` as TranslationKey) : null;

/** Rows whose handler names them in its own way: the thing and what happened, as the others say it. */
const OWN_ACTIONS: Readonly<Record<string, string>> = {
  'platform_call_center.update': 'admin.call_center.changed',
  'map_geo.settings.update': 'admin.map_settings.changed',
  'map_geo.maxmind.update_requested': 'admin.map_data.started',
  'billing.admin_adjust': 'admin.balance.changed',
  'billing.card_transfer_approved': 'admin.card_transfer.approved',
  'billing.card_transfer_rejected': 'admin.card_transfer.rejected',
  'push.dispatch_log.purge': 'admin.notification_log.purged',
  'widget_settings.debug_mode_changed': 'admin.widget_debug.changed',
  'ai.model_choice.update': 'admin.workspace_ai_model.changed',
  ai_answer_languages_updated: 'admin.ai_agent.changed',
  'admin.ai_legacy_key.removed': 'admin.ai_key.removed',
  'call_recording.legal_hold.enable': 'admin.recording_hold.turned_on',
  'call_recording.legal_hold.disable': 'admin.recording_hold.turned_off',
  'call_recording.retention.adopt': 'admin.recording_retention.changed',
  'call_recording.retention.override': 'admin.recording_retention.changed',
  'call_recording.retention.restore': 'admin.recording_retention.changed',
};

/** The tables such a row names as what was changed. */
const OWN_ENTITIES: Readonly<Record<string, string>> = {
  ai_agent_settings: 'ai_agent',
  app_runtime_config: 'runtime_config',
  ai_platform_providers: 'ai_provider',
  billing_account: 'balance',
  billing_card_transfer: 'card_transfer',
  billing_gateway: 'gateway',
  billing_plan: 'plan',
  email_suppressions: 'email_suppression',
  platform_ai_agent_settings: 'ai_agent',
  platform_branding: 'branding',
  platform_call_center_settings: 'call_center',
  push_dispatch_log: 'notification_log',
  user_phone_verification: 'user_phone',
  widget_edition_settings: 'widget_catalog',
  workspace_ai_model_choice: 'workspace_ai_model',
  workspace_subscription: 'workspace_plan',
};

/** 'admin.storage_provider.changed' -> "Storage provider: changed". */
export function trailActionWords(t: T, action: string): string {
  const [, name, what] = /^admin\.([a-z_]+)\.([a-z_]+)$/.exec(OWN_ACTIONS[action] ?? action) ?? [];
  const thing = name ? thingOf(t, name) : null;
  if (!thing) return humanize(action);
  const verb = Object.prototype.hasOwnProperty.call(WORDS.verbs, what) ? t(`${BASE}.verbs.${what}` as TranslationKey) : what.replace(/_/g, ' ');
  return t(`${BASE}.line` as TranslationKey, { thing, verb });
}

/** The page of a general row ('admin.providers' -> "Providers"), or the thing an older row names. */
export function trailEntityWords(t: T, entityType: string | null | undefined): string {
  if (!entityType) return '—';
  if (entityType.startsWith(ADMIN_PAGE_PREFIX)) {
    const page = ADMIN_NAV.find((item) => item.key === entityType.slice(ADMIN_PAGE_PREFIX.length));
    return page ? t(adminNavLabelKey(page)) : thingOf(t, 'other')!;
  }
  return thingOf(t, OWN_ENTITIES[entityType] ?? entityType) ?? humanize(entityType);
}

/** Names in the words shown for them, each of those once: `codes` holds every name it stands for. */
export function trailOptions(names: readonly string[], wordsOf: (name: string) => string): { words: string; codes: string[] }[] {
  const byWords = new Map<string, string[]>();
  for (const name of names) byWords.set(wordsOf(name), [...(byWords.get(wordsOf(name)) ?? []), name]);
  return [...byWords].map(([words, codes]) => ({ words, codes }));
}

/** The names whose words hold `typed`, whatever its letter case and joiners. */
export function trailCodesFor(typed: string, options: readonly { words: string; codes: string[] }[]): string[] {
  const plain = (text: string) => text.replace(/\u200c/g, ' ').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  const wanted = plain(typed);
  return wanted ? options.filter(({ words }) => plain(words).includes(wanted)).flatMap(({ codes }) => codes) : [];
}

/** What a general row carries: the request and the names of the fields, never a value. */
export function trailRequest(newValue: unknown): { request: string; ids: [string, string][]; fields: string[] } | null {
  const v = newValue as { method?: unknown; route?: unknown; ids?: unknown; fields?: unknown } | null;
  if (!v || typeof v.route !== 'string' || typeof v.method !== 'string' || !Array.isArray(v.fields)) return null;
  return {
    request: `${v.method} ${v.route}`,
    ids: Object.entries((v.ids ?? {}) as Record<string, unknown>).map(([k, id]) => [k, String(id)]),
    fields: v.fields.map(String),
  };
}
