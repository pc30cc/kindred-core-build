/**
 * What a visitor reads of the workspace's own texts in their language
 * (docs/visitor-widget/P2D.md §5): the published translation, else the
 * original, exactly as it was before.
 *
 * Whoever answers a visitor asks once for the language it answers in and lays
 * the texts over the originals; a map a screen has of its own is asked first:
 * `own[language] ?? texts.text(kind, item, field, original)`.
 *
 * NO_CONTENT_TEXTS (compare with ===) means there is nothing to lay over: the
 * plan does not have it, nothing is published in the language, it cannot be
 * read, or migration 449d is missing. A caller then takes the path it took
 * before this feature, so that its answer has the same bytes. Never throws:
 * a translation is no reason to refuse a visitor anything.
 *
 * Per process, one entry per (workspace, language), 60 s, dropped by
 * `widget:<workspace>` (a publish), by a plan change and by anything
 * platform-wide. The help center's texts are not in it: they are read for the
 * articles of one answer (publishedItemTexts).
 */
import type { ServerConfig } from '../../config.js';
import { onInvalidate } from '../../lib/cacheBus.js';
import { MemoCache } from '../../lib/memoCache.js';
import { canonicalWorkspaceId } from '../../lib/workspaceId.js';
import { getServiceClient } from '../../supabase.js';
import { CONTENT_KINDS, CONTENT_TRANSLATION_KEY, contentFallsBackWhenOutdated } from '../../../shared/contentTranslation.js';
import { visitorLanguage } from '../../../shared/visitorLanguages.js';
import { resolveWidgetCapability } from '../widget/entitlements.js';
import { factsChanged } from './facts.js';
import { sourceHash } from './hash.js';
import { ContentSchemaMissingError, HTML_FIELD, readPublishedLanguages, readPublishedTexts, type PublishedText } from './store.js';

export interface ContentTexts {
  /** A registry id (shared/visitorLanguages.ts); '' in NO_CONTENT_TEXTS. */
  readonly language: string;
  /** The workspace's own language, or null: of a text it wrote in several, the one the translations are made from (originals.ts). */
  readonly own: string | null;
  /** The published translation, or null: the original is what is read. An empty original has none, nor has one its translation is outOfDate() for. */
  find(kind: string, itemId: string, field: string, original: string | null | undefined): string | null;
  /** There is a published translation, but the original states another number, price, date, link or code since (facts.ts), or is of a kind that no old words may stand for. */
  outOfDate(kind: string, itemId: string, field: string, original: string | null | undefined): boolean;
  /** The original with its translation in place; what is empty stays as it is. */
  text<T extends string | null | undefined>(kind: string, itemId: string, field: string, original: T): T | string;
}

export const NO_CONTENT_TEXTS: ContentTexts = Object.freeze({
  language: '',
  own: null,
  find: () => null,
  outOfDate: () => false,
  text: <T extends string | null | undefined>(_kind: string, _itemId: string, _field: string, original: T) => original,
});

const keyOf = (kind: string, itemId: string, field: string): string => `${kind}\u0000${itemId}\u0000${field}`;

export function contentTextsOf(language: string, rows: readonly PublishedText[], own: string | null = null): ContentTexts {
  if (!rows.length) return NO_CONTENT_TEXTS;
  const byKey = new Map(rows.map((r) => [keyOf(r.kind, r.item_id, r.field), r]));
  const outOfDate: ContentTexts['outOfDate'] = (kind, itemId, field, original) => {
    const row = byKey.get(keyOf(kind, itemId, field));
    return !!row && !!original && row.published_source_hash !== sourceHash(original)
      && (contentFallsBackWhenOutdated(kind, field) || factsChanged(original, row.published_text, language, { html: field === HTML_FIELD }));
  };
  const find: ContentTexts['find'] = (kind, itemId, field, original) =>
    (original && !outOfDate(kind, itemId, field, original) ? byKey.get(keyOf(kind, itemId, field))?.published_text ?? null : null);
  return { language, own, find, outOfDate, text: (kind, itemId, field, original) => find(kind, itemId, field, original) ?? original };
}

const SNAPSHOT_KINDS = CONTENT_KINDS.filter((k) => k.served === 'snapshot').map((k) => k.id);

const FRESH_MS = 60_000;
/** After a failed read, or while 449d is missing. */
const RETRY_MS = 10_000;

interface Loaded { workspaceId: string; texts: ContentTexts; failed: boolean }

const cache = new MemoCache<Loaded>({
  name: 'content-texts',
  ttlMs: (v) => (v.failed ? RETRY_MS : FRESH_MS),
  max: () => 4_000,
  // A workspace without a translation: most of them. In a map of their own.
  isNegative: (v) => v.texts === NO_CONTENT_TEXTS,
  negativeMax: () => 8_000,
  keepPrevious: (previous, next) => next.failed && !previous.failed,
  serveStale: (v) => !v.failed,
});

function reportOnce(err: unknown): void {
  if (err instanceof ContentSchemaMissingError) return;
  console.warn('[content-translation] originals are served, translations unreadable:', err instanceof Error ? err.message : String(err));
}

/** As the editor reads it (kinds/chatWidget.ts workspaceLanguage). */
async function ownLanguage(config: ServerConfig, workspaceId: string): Promise<string | null> {
  const { data, error } = await getServiceClient(config).from('widget_settings').select('locale').eq('workspace_id', workspaceId).maybeSingle();
  if (error) throw new Error(`reading the widget's language: ${error.message}`);
  return visitorLanguage((data as { locale?: string | null } | null)?.locale)?.id ?? null;
}

async function load(config: ServerConfig, workspaceId: string, language: string): Promise<Loaded> {
  let failed = false;
  try {
    const allowed = await resolveWidgetCapability(config, workspaceId, CONTENT_TRANSLATION_KEY, () => { failed = true; });
    if (!allowed) return { workspaceId, texts: NO_CONTENT_TEXTS, failed };
    const rows = await readPublishedTexts(config, { workspaceId, language, kinds: SNAPSHOT_KINDS });
    return { workspaceId, texts: contentTextsOf(language, rows, rows.length ? await ownLanguage(config, workspaceId) : null), failed: false };
  } catch (err) {
    reportOnce(err);
    return { workspaceId, texts: NO_CONTENT_TEXTS, failed: true };
  }
}

/**
 * The workspace's texts in `language`, but the help center's.
 *
 * `language` is the one the answer is IN: what the server resolved
 * (`effectiveLocale`), or what visitorContentLanguage() made of a request's
 * `locale`. Never a request's own word for it, which could name a language in
 * preview. `allowed: false` is a plan the caller has read already.
 */
export async function contentTextsFor(
  config: ServerConfig, workspaceId: string, language: unknown, opts: { allowed?: boolean } = {},
): Promise<ContentTexts> {
  const id = canonicalWorkspaceId(workspaceId);
  const known = visitorLanguage(language)?.id;
  if (!id || !known || opts.allowed === false) return NO_CONTENT_TEXTS;
  return (await cache.get(`${id}|${known}`, () => load(config, id, known))).texts;
}

/**
 * The published texts of these items (the help center's), read now. Without
 * `itemIds` the whole kind's: one whose only item is '' has no id to name (an
 * empty one in a list is an empty list to PostgREST). Never throws.
 */
export async function publishedItemTexts(
  config: ServerConfig,
  where: { workspaceId: string; language: unknown; kind: string; itemIds?: readonly string[]; fields?: readonly string[] },
): Promise<ContentTexts> {
  const id = canonicalWorkspaceId(where.workspaceId);
  const language = visitorLanguage(where.language)?.id;
  if (!id || !language || where.itemIds?.length === 0) return NO_CONTENT_TEXTS;
  try {
    if (!(await resolveWidgetCapability(config, id, CONTENT_TRANSLATION_KEY))) return NO_CONTENT_TEXTS;
    return contentTextsOf(language, await readPublishedTexts(config, {
      workspaceId: id, language, kinds: [where.kind], itemIds: where.itemIds, fields: where.fields,
    }));
  } catch (err) {
    reportOnce(err);
    return NO_CONTENT_TEXTS;
  }
}

/**
 * The languages these kinds have a published text in, for an answer kept
 * without a language (the call widget's bootstrap). Read now; which of them a
 * visitor may be given is visitorContentLanguage()'s. Never throws.
 */
export async function publishedContentLanguages(config: ServerConfig, workspaceId: string, kinds: readonly string[]): Promise<string[]> {
  const id = canonicalWorkspaceId(workspaceId);
  if (!id) return [];
  try {
    if (!(await resolveWidgetCapability(config, id, CONTENT_TRANSLATION_KEY))) return [];
    return await readPublishedLanguages(config, { workspaceId: id, kinds });
  } catch (err) {
    reportOnce(err);
    return [];
  }
}

/** The scopes a publish or unpublish announces. */
export const contentCacheScopes = (workspaceId: string): string[] => [`widget:${workspaceId}`];

for (const kind of ['widget', 'entitlements']) {
  onInvalidate(kind, (workspaceId, { resync }) => {
    if (!workspaceId) {
      if (resync) cache.expireAll();
      else cache.clear();
      return;
    }
    const id = canonicalWorkspaceId(workspaceId);
    cache.invalidateWhere((v) => v.workspaceId === id);
  });
}
onInvalidate('platform', (_key, { resync }) => {
  if (resync) cache.expireAll();
  else cache.clear();
});

/** Test-only. */
export function __resetContentTextsForTests(): void {
  cache.clear();
}
