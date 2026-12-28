/**
 * The stored translations (`workspace_content_translations`,
 * `content_translation_units`, migration 461d; docs/visitor-widget/P2D.md §3).
 * Server-only rows: an editor sees them through routes/contentTranslations.ts,
 * a visitor only the published text of the language they read (resolve.ts).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { IN_LIST_CHUNK } from '../../lib/chunkedIn.js';
import { CONTENT_TRANSLATION_LIMITS, type ContentTranslationHalves } from '../../../shared/contentTranslation.js';
import { isRelationMissing } from '../billing/entitlementParse.js';

export const CONTENT_TRANSLATIONS_TABLE = 'workspace_content_translations';
export const CONTENT_UNITS_TABLE = 'content_translation_units';

/** PostgREST answers at most this many rows at a time. */
const PAGE = 1_000;

type DbError = { code?: string; message?: string; details?: string } | null | undefined;

/** 461d is not applied: a table of it, or a function, is missing. */
export function isContentSchemaMissing(error: unknown): boolean {
  const e = error as DbError;
  if (isRelationMissing(e, CONTENT_TRANSLATIONS_TABLE) || isRelationMissing(e, CONTENT_UNITS_TABLE)) return true;
  return ['42883', 'PGRST202'].includes(String(e?.code ?? '')) && /content_translation_/.test(`${e?.message ?? ''} ${e?.details ?? ''}`);
}

/** Before 461d nothing can be saved (409 `content_translation_migration_required`). */
export class ContentSchemaMissingError extends Error {
  constructor() {
    super('Content translation needs database migration 461d.');
    this.name = 'ContentSchemaMissingError';
  }
}

export function contentDbError(what: string, error: unknown): Error {
  if (isContentSchemaMissing(error)) return new ContentSchemaMissingError();
  return new Error(`${what}: ${(error as DbError)?.message ?? 'unknown database error'}`);
}

/** Every row a query has, page by page. `query` must order by something unique. */
export async function allRows<T>(what: string, query: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw contentDbError(what, error);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

export interface PublishedText {
  kind: string;
  item_id: string;
  field: string;
  published_text: string;
  published_source_hash: string;
}

/** Items one request names. */
const ITEMS_A_READ = 100;

const PUBLISHED_COLUMNS = 'kind, item_id, field, published_text, published_source_hash';

/** The published texts of one language, of these kinds (and items). Throws ContentSchemaMissingError before 461d. */
export function readPublishedTexts(
  config: ServerConfig,
  where: { workspaceId: string; language: string; kinds: readonly string[]; itemIds?: readonly string[]; fields?: readonly string[] },
): Promise<PublishedText[]> {
  // A long `in` list does not fit a request line. All or nothing: a failed part fails the read.
  if (where.itemIds && where.itemIds.length > ITEMS_A_READ) {
    const parts = Array.from({ length: Math.ceil(where.itemIds.length / ITEMS_A_READ) }, (_, i) => where.itemIds!.slice(i * ITEMS_A_READ, (i + 1) * ITEMS_A_READ));
    return Promise.all(parts.map((itemIds) => readPublishedTexts(config, { ...where, itemIds }))).then((rows) => rows.flat());
  }
  return allRows<PublishedText>('reading published translations', (from, to) => {
    let query = getServiceClient(config).from(CONTENT_TRANSLATIONS_TABLE).select(PUBLISHED_COLUMNS)
      .eq('workspace_id', where.workspaceId).eq('language', where.language).in('kind', [...where.kinds])
      .not('published_text', 'is', null);
    if (where.itemIds) query = query.in('item_id', [...where.itemIds]);
    if (where.fields) query = query.in('field', [...where.fields]);
    return query.order('id').range(from, to);
  });
}

// ─── An editor's rows ─────────────────────────────────────────────────────

/** A row as an editor's work needs it. `*_text` is undefined where an article's text was left in the database. */
export interface ContentRow {
  id: string;
  kind: string;
  item_id: string;
  field: string;
  language: string;
  revision: number;
  draft_text?: string | null;
  draft_state: 'generated' | 'reviewed' | null;
  draft_origin: 'manual' | 'ai' | null;
  draft_source_hash: string | null;
  published_text?: string | null;
  published_origin: 'manual' | 'ai' | null;
  published_source_hash: string | null;
  published_at: string | null;
}

/** The field of an `html` text, in every kind that has one: read only for an item asked for by itself. */
export const HTML_FIELD = 'content';

const STATE_COLUMNS = 'id, kind, item_id, field, language, revision, draft_state, draft_origin, draft_source_hash, published_origin, published_source_hash, published_at';
const ROW_COLUMNS = `${STATE_COLUMNS}, draft_text, published_text`;

/** What contentTranslationStatus() reads, from the hashes: they are there exactly when the texts are (461d's CHECKs). */
export function rowHalves(
  row: Pick<ContentRow, 'draft_state' | 'draft_source_hash' | 'published_source_hash'> | null | undefined,
): ContentTranslationHalves | null {
  return row ? {
    draft_text: row.draft_source_hash === null ? null : '', draft_state: row.draft_state, draft_source_hash: row.draft_source_hash,
    published_text: row.published_source_hash === null ? null : '', published_source_hash: row.published_source_hash,
  } : null;
}

/** The rows of a kind in a language; with `itemId` an article's text too. Throws ContentSchemaMissingError before 461d. */
export async function readRows(
  config: ServerConfig, where: { workspaceId: string; kind: string; language: string; itemId?: string },
): Promise<ContentRow[]> {
  const rows = (columns: string, html?: boolean) => allRows<ContentRow>('reading translations', (from, to) => {
    let query = getServiceClient(config).from(CONTENT_TRANSLATIONS_TABLE).select(columns)
      .eq('workspace_id', where.workspaceId).eq('kind', where.kind).eq('language', where.language);
    if (where.itemId !== undefined) query = query.eq('item_id', where.itemId);
    if (html !== undefined) query = html ? query.eq('field', HTML_FIELD) : query.neq('field', HTML_FIELD);
    return query.order('id').range(from, to);
  });
  if (where.itemId !== undefined) return rows(ROW_COLUMNS);
  return (await Promise.all([rows(ROW_COLUMNS, false), rows(STATE_COLUMNS, true)])).flat();
}

/** Rows by their ids, without an article's text. */
export async function readRowsById(config: ServerConfig, workspaceId: string, ids: readonly string[]): Promise<ContentRow[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += IN_LIST_CHUNK) chunks.push(ids.slice(i, i + IN_LIST_CHUNK));
  const read = async (chunk: string[], html: boolean) => {
    const query = getServiceClient(config).from(CONTENT_TRANSLATIONS_TABLE).select(html ? STATE_COLUMNS : ROW_COLUMNS)
      .eq('workspace_id', workspaceId).in('id', chunk);
    const { data, error } = await (html ? query.eq('field', HTML_FIELD) : query.neq('field', HTML_FIELD));
    if (error) throw contentDbError('reading translations', error);
    return (data ?? []) as unknown as ContentRow[];
  };
  return (await Promise.all(chunks.flatMap((chunk) => [read(chunk, false), read(chunk, true)]))).flat();
}

export interface DraftToSave {
  workspace_id: string;
  kind: string;
  item_id: string;
  field: string;
  language: string;
  text: string;
  state: 'generated' | 'reviewed';
  origin: 'manual' | 'ai';
  source_hash: string;
}

/** The saved row, or null: it is no longer the one that was `seen` (null = there was none). */
export async function saveDraft(config: ServerConfig, draft: DraftToSave, seen: Pick<ContentRow, 'id' | 'revision'> | null, actorId: string): Promise<ContentRow | null> {
  const { data, error } = await getServiceClient(config).rpc('content_translation_save', {
    _row: { ...draft, id: seen?.id ?? null }, _expected_revision: seen?.revision ?? 0, _actor: actorId,
  });
  if (error) throw contentDbError('saving a translation', error);
  return (data as unknown as ContentRow | null) ?? null;
}

/** All of them or none: null when one was changed meanwhile. */
export async function changeRows(
  config: ServerConfig, change: 'review' | 'publish' | 'unpublish', workspaceId: string,
  rows: ReadonlyArray<{ id: string; revision: number }>, actorId: string,
): Promise<number | null> {
  const { data, error } = await getServiceClient(config).rpc(`content_translation_${change}`, {
    _workspace_id: workspaceId, _items: rows.map(({ id, revision }) => ({ id, revision })), _actor: actorId,
  });
  if (error && /content_translation_changed/.test(error.message ?? '')) return null;
  if (error) throw contentDbError(`translations: ${change}`, error);
  return Number(data);
}

/** Drops the draft of a row that is still at this revision, and the row when nothing of it is published. False: it is not. */
export async function dropDraft(config: ServerConfig, workspaceId: string, row: ContentRow, actorId: string): Promise<boolean> {
  const table = getServiceClient(config).from(CONTENT_TRANSLATIONS_TABLE);
  const change = row.published_source_hash === null ? table.delete() : table.update({
    draft_text: null, draft_state: null, draft_origin: null, draft_source_hash: null, reviewed_by: null, reviewed_at: null,
    revision: row.revision + 1, updated_by: actorId, updated_at: new Date().toISOString(),
  });
  const { data, error } = await change.eq('workspace_id', workspaceId).eq('id', row.id).eq('revision', row.revision).select('id');
  if (error) throw contentDbError('dropping a draft', error);
  return (data ?? []).length === 1;
}

export async function moveItems(config: ServerConfig, workspaceId: string, kind: string, moves: Array<{ from: string; to: string }>): Promise<void> {
  const { error } = await getServiceClient(config).rpc('content_translation_move', { _workspace_id: workspaceId, _kind: kind, _moves: moves });
  if (error) throw contentDbError('moving translations', error);
}

// ─── The AI's units ───────────────────────────────────────────────────────

export interface UnitRow {
  id: string;
  status: 'pending' | 'ready' | 'failed';
  attempt: number;
  lease_token: string | null;
  translated_text: string | null;
  error_code: string | null;
}

export async function claimUnit(config: ServerConfig, unit: {
  workspaceId: string; hash: string; target: string; requestId: string; actorId: string; again: boolean; leaseSeconds: number;
}): Promise<{ outcome: 'claimed' | 'existing' | 'attempts_used'; unit: UnitRow }> {
  const { data, error } = await getServiceClient(config).rpc('content_translation_claim', {
    _workspace_id: unit.workspaceId, _unit_hash: unit.hash, _target: unit.target, _request_id: unit.requestId, _actor: unit.actorId,
    _again: unit.again, _lease_seconds: unit.leaseSeconds, _max_attempts: CONTENT_TRANSLATION_LIMITS.attempts,
  });
  if (error) throw contentDbError('claiming a translation', error);
  return data as unknown as { outcome: 'claimed' | 'existing' | 'attempts_used'; unit: UnitRow };
}

/** Null when the lease is no longer this worker's. */
export async function finishUnit(config: ServerConfig, claimed: UnitRow, outcome: { text: string } | { error: string }): Promise<UnitRow | null> {
  const { data, error } = await getServiceClient(config).rpc('content_translation_finish', {
    _id: claimed.id, _lease_token: claimed.lease_token!,
    _text: 'text' in outcome ? outcome.text : null, _error_code: 'error' in outcome ? outcome.error : null,
  });
  if (error) throw contentDbError('storing a translation', error);
  return (data as unknown as UnitRow | null) ?? null;
}

/** Which of these units have an answer, as `<hash>|<language>`. */
export async function readyUnits(config: ServerConfig, workspaceId: string, hashes: readonly string[], languages: readonly string[]): Promise<Set<string>> {
  const ready = new Set<string>();
  for (let i = 0; i < hashes.length; i += IN_LIST_CHUNK) {
    const chunk = hashes.slice(i, i + IN_LIST_CHUNK);
    const rows = await allRows<{ unit_hash: string; target_language: string }>('reading units', (from, to) => getServiceClient(config)
      .from(CONTENT_UNITS_TABLE).select('unit_hash, target_language').eq('workspace_id', workspaceId).eq('status', 'ready')
      .in('target_language', [...languages]).in('unit_hash', chunk).order('id').range(from, to));
    for (const row of rows) ready.add(`${row.unit_hash}|${row.target_language}`);
  }
  return ready;
}

/** The languages with a published text of these kinds. Throws ContentSchemaMissingError before 461d. */
export async function readPublishedLanguages(config: ServerConfig, where: { workspaceId: string; kinds: readonly string[] }): Promise<string[]> {
  const rows = await allRows<{ language: string }>('reading the languages of published translations', (from, to) =>
    getServiceClient(config).from(CONTENT_TRANSLATIONS_TABLE).select('language')
      .eq('workspace_id', where.workspaceId).in('kind', [...where.kinds]).not('published_text', 'is', null)
      .order('id').range(from, to));
  return [...new Set(rows.map((r) => r.language))];
}
