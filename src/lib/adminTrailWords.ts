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

/** 'admin.storage_provider.changed' -> "Storage provider: changed". */
export function trailActionWords(t: T, action: string): string {
  const [, name, what] = /^admin\.([a-z_]+)\.([a-z_]+)$/.exec(action) ?? [];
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
  return thingOf(t, entityType) ?? humanize(entityType);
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
