/**
 * The visitor languages on the server (docs/visitor-widget/P2A.md): the Super
 * Admin's list in the database (migration 461), which languages this build
 * can serve, and the words of a pack language the server itself writes.
 *
 * Every read tolerates a database from before 461: no column reads as "not
 * set up", which is the widgets exactly as they were.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerConfig } from '../../config.js';
import { getServiceClient, type ServiceClient } from '../../supabase.js';
import type { Edition } from '../../../shared/edition.js';
import {
  isPackLanguage,
  publicVisitorLanguagePolicy,
  readVisitorLanguagePolicy,
  visitorLanguage,
  visitorLanguagesOn,
  type VisitorLanguage,
  type VisitorLanguagePolicy,
} from '../../../shared/visitorLanguages.js';
import type { PackSection, PackWords } from '../../../shared/visitorLanguagePack.js';
import { readLanguageReview, type VisitorLanguageReview } from '../../../shared/visitorLanguageReview.js';
import { isRelationMissing } from '../billing/entitlementParse.js';
import { getPlatformEdition } from '../platformRegion.js';
import { visitorLanguageAssets } from './manifest.js';

type DbError = { code?: string; message?: string; details?: string } | null | undefined;

const isMissing = (error: DbError, column: RegExp): boolean =>
  ['42703', 'PGRST204'].includes(String(error?.code || '')) && column.test(`${error?.message || ''} ${error?.details || ''}`);

/** widget_edition_settings has no visitor_languages column (or is not there): 461 is not applied. */
export function isVisitorLanguagesColumnMissing(error: DbError): boolean {
  return isRelationMissing(error, 'widget_edition_settings') || isMissing(error, /visitor_languages/);
}

/** widget_settings has no widget_languages column yet (before 461). */
export function isWidgetLanguagesColumnMissing(error: DbError): boolean {
  return isMissing(error, /widget_languages/);
}

/** The answer a save gives while 461 is not applied (409). */
export const VISITOR_LANGUAGES_MIGRATION_REQUIRED = { error: 'visitor_languages_migration_required' } as const;

export interface VisitorLanguageRows {
  byEdition: Partial<Record<Edition, VisitorLanguagePolicy>>;
  /** False before 461. */
  ready: boolean;
  /** The read failed for another reason: the snapshot is degraded and keeps its previous list. */
  error: boolean;
}

/** Every edition's published list (at most two rows), for the platform snapshot. What is in preview is never in it. Never throws. */
export async function readVisitorLanguageRows(sb: ServiceClient): Promise<VisitorLanguageRows> {
  try {
    const { data, error } = await sb.from('widget_edition_settings').select('edition, visitor_languages');
    if (error) {
      if (isVisitorLanguagesColumnMissing(error)) return { byEdition: {}, ready: false, error: false };
      console.warn('[widget] visitor languages read failed:', error.message);
      return { byEdition: {}, ready: true, error: true };
    }
    const byEdition: Partial<Record<Edition, VisitorLanguagePolicy>> = {};
    for (const row of (data || []) as Array<{ edition?: string | null; visitor_languages?: unknown }>) {
      if (row.edition === 'iran' || row.edition === 'international') byEdition[row.edition] = publicVisitorLanguagePolicy(readVisitorLanguagePolicy(row.visitor_languages));
    }
    return { byEdition, ready: true, error: false };
  } catch (err) {
    console.warn('[widget] visitor languages read failed:', err instanceof Error ? err.message : String(err));
    return { byEdition: {}, ready: true, error: true };
  }
}

export interface EditionVisitorLanguagesRow {
  ready: boolean;
  policy: VisitorLanguagePolicy;
  updatedAt: string | null;
}

/** The edition's list, read fresh (Super Admin). A failed read other than "before 461" throws. */
export async function readEditionVisitorLanguages(config: ServerConfig, edition: Edition): Promise<EditionVisitorLanguagesRow> {
  const { data, error } = await getServiceClient(config)
    .from('widget_edition_settings')
    .select('visitor_languages, updated_at')
    .eq('edition', edition)
    .maybeSingle();
  if (error) {
    if (isVisitorLanguagesColumnMissing(error)) return { ready: false, policy: readVisitorLanguagePolicy(null), updatedAt: null };
    throw new Error(error.message);
  }
  const row = data as { visitor_languages?: unknown; updated_at?: string | null } | null;
  return { ready: true, policy: readVisitorLanguagePolicy(row?.visitor_languages), updatedAt: row?.updated_at ?? null };
}

/** Writes the edition's list, its preview included (creates its row on the first save; the template catalog is untouched). */
export function saveEditionVisitorLanguages(config: ServerConfig, edition: Edition, policy: VisitorLanguagePolicy, actorId: string) {
  return getServiceClient(config)
    .from('widget_edition_settings')
    .upsert(
      { edition, visitor_languages: { enabled: policy.enabled, ...(policy.preview?.length ? { preview: policy.preview } : {}), fallback: policy.fallback }, updated_at: new Date().toISOString(), updated_by: actorId },
      { onConflict: 'edition' },
    )
    .select('visitor_languages, updated_at')
    .single();
}

/** The answer a save gives while 461e is not applied (409). */
export const VISITOR_MAIL_MIGRATION_REQUIRED = { error: 'ai_languages_migration_required' } as const;

export interface VisitorMailSwitch {
  /** False before migration 461e. */
  ready: boolean;
  /** The reply e-mail follows the visitor's language beyond the region's (services/visitorMailLanguage.ts). */
  enabled: boolean;
}

/** 461e is not applied. Of a statement that names no other column 461 may lack, so the code is enough. */
export function isVisitorMailColumnMissing(error: DbError): boolean {
  return isRelationMissing(error, 'widget_edition_settings') || ['42703', 'PGRST204'].includes(String(error?.code || ''));
}

/** The edition's switch, read fresh. A failed read other than "before 461e" throws. */
export async function readVisitorMailSwitch(config: ServerConfig, edition: Edition): Promise<VisitorMailSwitch> {
  const { data, error } = await getServiceClient(config)
    .from('widget_edition_settings')
    .select('visitor_mail_languages')
    .eq('edition', edition)
    .maybeSingle();
  if (error) {
    if (isVisitorMailColumnMissing(error)) return { ready: false, enabled: false };
    throw new Error(error.message);
  }
  return { ready: true, enabled: (data as { visitor_mail_languages?: unknown } | null)?.visitor_mail_languages === true };
}

/** Writes the edition's switch and nothing else of its row. */
export function saveVisitorMailSwitch(config: ServerConfig, edition: Edition, enabled: boolean, actorId: string) {
  return getServiceClient(config)
    .from('widget_edition_settings')
    .upsert(
      { edition, visitor_mail_languages: enabled, updated_at: new Date().toISOString(), updated_by: actorId },
      { onConflict: 'edition' },
    )
    .select('visitor_mail_languages')
    .single();
}

/**
 * Whether this build can draw the chat widget in a language: the built-in
 * ones always, a pack language only with both of its content-hashed files in
 * the manifest and its pack beside the server. One that is not is never
 * offered: the visitor gets the fallback, whole.
 */
export function isVisitorLanguageShipped(id: string): boolean {
  if (!isPackLanguage(id)) return !!visitorLanguage(id);
  const assets = visitorLanguageAssets(id);
  return !!assets?.runtime && !!assets.pack && !!packOf(id);
}

/** Who read a pack: 'machine' (nobody yet), 'native', or null for a built-in language or one without a pack. */
export function visitorPackReview(id: string): 'machine' | 'native' | null {
  const pack = packOf(id) as { review?: unknown } | null;
  return pack ? (pack.review === 'native' ? 'native' : 'machine') : null;
}

const REVIEW_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../shared/visitorLanguageReview.json');
let reviews: unknown;
/** What the automatic checks said about a language of this build (shared/visitorLanguageReview.ts, read once per process); null: it was not checked. */
export function visitorLanguageChecks(id: string): VisitorLanguageReview | null {
  if (reviews === undefined) {
    try {
      reviews = JSON.parse(readFileSync(REVIEW_FILE, 'utf8'));
    } catch (err) {
      reviews = null;
      console.warn('[widget] visitor language review unreadable:', err instanceof Error ? err.message : String(err));
    }
  }
  return readLanguageReview(reviews, id);
}

export interface PlatformVisitorLanguages {
  /** False before migration 461. */
  ready: boolean;
  /** The Super Admin set visitor languages up; without it widgets speak the region's languages. */
  on: boolean;
  /** The languages widgets may speak now: the Super Admin's list, of which this build has the files. */
  offered: string[];
  fallback: string | null;
}

/** The running edition's visitor languages, read fresh: what a panel page shows and a save is held to. Throws when unreadable. */
export async function platformVisitorLanguages(config: ServerConfig): Promise<PlatformVisitorLanguages> {
  const { ready, policy } = await readEditionVisitorLanguages(config, await getPlatformEdition(config));
  return {
    ready, on: visitorLanguagesOn(policy), offered: policy.enabled.filter(isVisitorLanguageShipped), fallback: policy.fallback,
  };
}

/**
 * The first language of `asked` a save may not store: one the platform does
 * not offer. While no list is set up the three built-in languages are taken
 * as before, and so is what the row holds already (`stored`): an old value
 * never blocks another save.
 */
export function unofferedVisitorLanguage(
  languages: Pick<PlatformVisitorLanguages, 'on' | 'offered'>, asked: readonly string[], stored: readonly unknown[] = [],
): string | null {
  return asked.find((id) => !languages.offered.includes(id)
    && (languages.on || isPackLanguage(id))
    && !stored.includes(id)) ?? null;
}

/** Languages as the panel lists them. */
export function visitorLanguageRows(ids: readonly string[]): Array<Pick<VisitorLanguage, 'id' | 'name' | 'english' | 'dir'>> {
  return ids.flatMap((id) => {
    const language = visitorLanguage(id);
    return language ? [{ id: language.id, name: language.name, english: language.english, dir: language.dir }] : [];
  });
}

const PACKS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../shared/visitorPacks');
const packs = new Map<string, Record<PackSection, PackWords> | null>();
/** A pack as its file holds it (read once per process), null for a built-in language or without a file. */
function packOf(id: string): Record<PackSection, PackWords> | null {
  const language = visitorLanguage(id);
  if (!language || !isPackLanguage(language.id)) return null;
  const known = packs.get(language.id);
  if (known !== undefined) return known;
  let pack: Record<PackSection, PackWords> | null = null;
  try {
    const file = resolve(PACKS_DIR, `${language.file}.json`);
    if (existsSync(file)) pack = JSON.parse(readFileSync(file, 'utf8')) as Record<PackSection, PackWords>;
  } catch (err) {
    console.warn(`[widget] visitor pack ${language.file} unreadable:`, err instanceof Error ? err.message : String(err));
  }
  packs.set(language.id, pack);
  return pack;
}

/** A section of a pack language's words; null for a language the server's own tables have (en, fa, tr) and an unknown one. */
export function visitorPackWords(id: unknown, section: PackSection): PackWords | null {
  const language = visitorLanguage(id);
  return language ? packOf(language.id)?.[section] ?? null : null;
}
