/**
 * An editor's work on the translations (docs/visitor-widget/P2D.md §8): the
 * list, a text written by hand, a draft dropped, read, published and taken
 * back. No original is written here, and nothing somebody else changed
 * meanwhile is written over: every change names the row's revision and the
 * original's hash as the person saw them.
 */
import type { ServerConfig } from '../../config.js';
import { publishCacheInvalidation } from '../../lib/cacheBus.js';
import { getServiceClient } from '../../supabase.js';
import { cleanTemplateText, type ChatTemplateOptions } from '../../../shared/chatTemplateCatalog.js';
import {
  CONTENT_TRANSLATION_LIMITS, contentFallsBackWhenOutdated, contentTextLength, contentTranslationMax, contentTranslationStatus, renamedLabels,
  type ContentFormat, type ContentTextKey, type ContentTextView, type ContentTranslationRefusal, type ContentTranslationStatus,
} from '../../../shared/contentTranslation.js';
import { recordAudit } from '../auditLog.js';
import { sanitizeKbArticleHtml } from '../knowledge-base/articleHtml.js';
import { resolveWidgetCapability, type WIDGET_CAPABILITY_KEYS } from '../widget/entitlements.js';
import { contentTranslationPlan, mayEditKind, mayPublishKind, type ContentRights } from './access.js';
import { factsChanged } from './facts.js';
import { labelItemId, sourceHash } from './hash.js';
import { contentLanguages } from './languages.js';
import { chatTemplateOptions } from './kinds/chatWidget.js';
import { contentKind, type ContentText } from './registry.js';
import { contentCacheScopes } from './resolve.js';
import {
  ContentSchemaMissingError, changeRows, dropDraft, moveItems, readRows, readRowsById, rowHalves, saveDraft, type ContentRow,
} from './store.js';
import './kinds/index.js';

/** A refusal the route answers as it is: `{ error, code, … }`. */
export class ContentRefused extends Error {
  constructor(readonly status: number, readonly code: ContentTranslationRefusal, readonly extra: { text?: ContentTextView } = {}) {
    super(code);
    this.name = 'ContentRefused';
  }
}

/** Who asks, in which workspace, and what they may touch. */
export interface ContentEditor {
  config: ServerConfig;
  workspaceId: string;
  actorId: string;
  rights: ContentRights;
}

export type EditorKind = NonNullable<ReturnType<typeof contentKind>>;

/** A kind this person may edit and the plan has; without `publish` rights where they are needed, a refusal. */
export async function editorKind(editor: ContentEditor, id: string, need: 'edit' | 'publish' = 'edit'): Promise<EditorKind> {
  const kind = contentKind(id);
  if (!kind) throw new ContentRefused(404, 'content_not_found');
  if (!(need === 'publish' ? mayPublishKind : mayEditKind)(editor.rights, kind.info)) throw new ContentRefused(403, 'content_permission_required');
  return kind;
}

/** Whether the plan has what the texts of this kind belong to. */
export async function kindInPlan(editor: Pick<ContentEditor, 'config' | 'workspaceId'>, kind: EditorKind): Promise<boolean> {
  const key = kind.info.planKey as (typeof WIDGET_CAPABILITY_KEYS)[number] | undefined;
  return !key || resolveWidgetCapability(editor.config, editor.workspaceId, key);
}

/** Refuses without the plan now; `ai` also without the AI Assistant module. */
export async function requireContentPlan(editor: ContentEditor, need: 'plan' | 'ai' = 'plan'): Promise<void> {
  const { plan, ai } = await contentTranslationPlan(editor.config, editor.workspaceId);
  if (plan === 'unreadable' || (need === 'ai' && ai === 'unreadable')) throw new ContentRefused(503, 'entitlements_unavailable');
  if (plan !== 'on') throw new ContentRefused(403, 'feature_not_available');
  if (need === 'ai' && ai !== 'on') throw new ContentRefused(403, 'ai_not_available');
}

/** The languages now; a refusal when `asked` is none of them. */
export async function requireLanguages(editor: ContentEditor, asked: readonly string[]): Promise<{ sourceLanguage: string | null }> {
  const { languages, sourceLanguage } = await contentLanguages(editor.config, editor.workspaceId);
  if (!asked.every((language) => languages.includes(language))) throw new ContentRefused(400, 'invalid_language');
  return { sourceLanguage };
}

// ─── A text and its row, as an editor sees them ───────────────────────────

/** The hash of the original as it is now. */
export const hashOf = (text: ContentText): string => text.sourceHash ?? sourceHash(text.source ?? '');

const tooLong = (text: string, of: Pick<ContentText, 'format' | 'max'>): boolean => contentTextLength(text, of.format) > contentTranslationMax(of.format, of.max);

export function statusOf(text: ContentText, row: ContentRow | null | undefined, language: string, sourceLanguage: string | null): ContentTranslationStatus {
  return contentTranslationStatus({
    row: rowHalves(row), sourceHash: hashOf(text), language, sourceLanguage: text.sourceLanguage ?? sourceLanguage, own: !!text.own?.[language],
  });
}

export function textView(
  kind: EditorKind, text: ContentText, row: ContentRow | null | undefined, language: string, sourceLanguage: string | null,
): ContentTextView {
  const hash = hashOf(text);
  const outdated = row?.published_source_hash !== hash;
  // As visitors get it (resolve.ts). A list has no article's text: there this is not known, and not said.
  const facts = () => typeof text.source === 'string' && typeof row?.published_text === 'string'
    && factsChanged(text.source, row.published_text, language, { html: text.format === 'html' });
  return {
    kind: kind.id, item_id: text.itemId, field: text.field, format: text.format, max: contentTranslationMax(text.format, text.max),
    label: text.label, screen: kind.screen(text.itemId, text.field), source: text.source, source_hash: hash,
    source_language: text.sourceLanguage ?? sourceLanguage, own: text.own?.[language] ?? null,
    status: statusOf(text, row, language, sourceLanguage), id: row?.id ?? null, revision: row?.revision ?? 0,
    draft: row && row.draft_state ? {
      text: row.draft_text ?? null, state: row.draft_state, origin: row.draft_origin!, outdated: row.draft_source_hash !== hash,
      too_long: typeof row.draft_text === 'string' && tooLong(row.draft_text, text),
    } : null,
    published: row && row.published_source_hash ? {
      text: row.published_text ?? null, origin: row.published_origin!, at: row.published_at!, outdated,
      served: !(outdated && (contentFallsBackWhenOutdated(kind.id, text.field) || facts())),
    } : null,
  };
}

const keyOf = (item: string, field: string): string => `${item}\u0000${field}`;

/** The text of a key as it is now, an article's body in it; null when it is gone. */
export async function findText(editor: Pick<ContentEditor, 'config' | 'workspaceId'>, kind: EditorKind, key: Omit<ContentTextKey, 'kind'>): Promise<ContentText | null> {
  const { texts } = await kind.list({ config: editor.config, workspaceId: editor.workspaceId, itemId: key.item_id || undefined, limit: 200 });
  return texts.find((t) => t.itemId === key.item_id && t.field === key.field) ?? null;
}

/** Every text of a kind, page by page. */
export async function allTexts(config: ServerConfig, workspaceId: string, kind: Pick<EditorKind, 'list'>): Promise<ContentText[]> {
  const texts: ContentText[] = [];
  let after: string | undefined;
  do {
    const page = await kind.list({ config, workspaceId, after, limit: 200 });
    texts.push(...page.texts);
    after = page.next;
  } while (after);
  return texts;
}

/** The row of a key, its texts included; null = none. */
export async function findRow(
  editor: Pick<ContentEditor, 'config' | 'workspaceId'>, key: ContentTextKey, language: string,
): Promise<ContentRow | null> {
  const rows = await readRows(editor.config, { workspaceId: editor.workspaceId, kind: key.kind, language, itemId: key.item_id });
  return rows.find((r) => r.field === key.field) ?? null;
}

// ─── The list ─────────────────────────────────────────────────────────────

/** Arabic keyboards write «ي» and «ك» for «ی» and «ک». */
const folded = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/ي/g, 'ی').replace(/ك/g, 'ک');

/** Where a page ended: the kind's own page, and how far into it. */
const cursorOf = (after: string | undefined, skip: number): string => `${skip}.${after ?? ''}`;
function readCursor(cursor: string | undefined): { after?: string; skip: number } {
  const [, skip, after] = /^(\d{1,6})\.([\s\S]*)$/.exec(cursor ?? '') ?? [];
  return { skip: Number(skip ?? 0), after: after || undefined };
}

export async function listTexts(
  editor: ContentEditor, query: { kind: string; language: string; item?: string; status?: ContentTranslationStatus; q?: string; after?: string },
): Promise<{ texts: ContentTextView[]; next: string | null }> {
  const { config, workspaceId } = editor;
  const kind = await editorKind(editor, query.kind);
  if (!(await kindInPlan(editor, kind))) throw new ContentRefused(404, 'content_not_found');
  const [{ sourceLanguage }, rows] = await Promise.all([
    requireLanguages(editor, [query.language]),
    readRows(config, { workspaceId, kind: kind.id, language: query.language, itemId: query.item }).catch((err: unknown) => {
      if (err instanceof ContentSchemaMissingError) return [] as ContentRow[];
      throw err;
    }),
  ]);
  const byKey = new Map(rows.map((r) => [keyOf(r.item_id, r.field), r]));
  const words = query.q ? folded(query.q.trim()) : '';
  const matches = (view: ContentTextView): boolean => (!query.status || view.status === query.status)
    && (!words || [view.source, view.own, view.draft?.text, view.published?.text].some((t) => !!t && folded(t).includes(words)));

  const texts: ContentTextView[] = [];
  let { after, skip } = readCursor(query.after);
  for (;;) {
    const page = await kind.list({ config, workspaceId, itemId: query.item || undefined, after, limit: 200 });
    for (let i = skip; i < page.texts.length; i += 1) {
      const text = page.texts[i];
      const view = textView(kind, text, byKey.get(keyOf(text.itemId, text.field)), query.language, sourceLanguage);
      if (!matches(view)) continue;
      if (texts.length === CONTENT_TRANSLATION_LIMITS.page) return { texts, next: cursorOf(after, i) };
      texts.push(view);
    }
    if (!page.next) return { texts, next: null };
    after = page.next;
    skip = 0;
  }
}

// ─── One text ─────────────────────────────────────────────────────────────

const HAS_MEDIA = /<(?:img|video|audio|iframe|hr)[\s>/]/i;

/** A translation as it is stored: an article's HTML as an original's, a line without line breaks, nothing invisible. */
export function cleanTranslation(text: string, format: ContentFormat): string {
  if (format === 'html') {
    const html = sanitizeKbArticleHtml(text).trim();
    return HAS_MEDIA.test(html) || html.replace(/<[^>]*>|&nbsp;|\u00a0/g, '').trim() ? html : '';
  }
  if (format === 'label' || format === 'name') return cleanTemplateText(text);
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim();
}

/** `publishing`: what goes live now. Every text of each item has to be live and current after it. */
async function requireWholeItems(
  editor: ContentEditor, kind: EditorKind, language: string, sourceLanguage: string | null, publishing: readonly ContentTextKey[],
): Promise<void> {
  if (!kind.info.wholeItem) return;
  const now = new Set(publishing.map((k) => keyOf(k.item_id, k.field)));
  for (const itemId of new Set(publishing.map((k) => k.item_id))) {
    const [{ texts }, rows] = await Promise.all([
      kind.list({ config: editor.config, workspaceId: editor.workspaceId, itemId, limit: 200 }),
      readRows(editor.config, { workspaceId: editor.workspaceId, kind: kind.id, language, itemId }),
    ]);
    for (const text of texts) {
      const row = rows.find((r) => r.field === text.field);
      if (now.has(keyOf(itemId, text.field)) || text.own?.[language] || row?.published_source_hash === hashOf(text)) continue;
      throw new ContentRefused(409, 'item_incomplete', { text: textView(kind, text, row, language, sourceLanguage) });
    }
  }
}

/** After a publish or an unpublish: visitors get it now, and one line per kind and language says who did it. */
async function announce(editor: ContentEditor, action: 'published' | 'unpublished', rows: ReadonlyArray<Pick<ContentRow, 'kind' | 'language'>>): Promise<void> {
  const { config, workspaceId, actorId } = editor;
  publishCacheInvalidation(contentCacheScopes(workspaceId));
  const counts = new Map<string, { kind: string; language: string; texts: number }>();
  for (const { kind, language } of rows) {
    const entry = counts.get(`${kind} ${language}`) ?? { kind, language, texts: 0 };
    entry.texts += 1;
    counts.set(`${kind} ${language}`, entry);
  }
  await recordAudit(config, getServiceClient(config), [...counts.values()].map((entry) => ({
    workspace_id: workspaceId, user_id: actorId, entity_type: 'content_translation', entity_id: workspaceId,
    action: `content_translation.${action}`, new_value: entry,
  })));
}

/** A person's text: a reviewed draft, or with `publish` what visitors read at once. */
export async function saveText(
  editor: ContentEditor, save: ContentTextKey & { language: string; text: string; source_hash: string; id?: string | null; revision: number; publish?: boolean },
): Promise<ContentTextView> {
  const { config, workspaceId, actorId } = editor;
  const kind = await editorKind(editor, save.kind, save.publish ? 'publish' : 'edit');
  await requireContentPlan(editor);
  const { sourceLanguage } = await requireLanguages(editor, [save.language]);
  const [source, row] = await Promise.all([findText(editor, kind, save), findRow(editor, save, save.language)]);
  if (!source || !(await kindInPlan(editor, kind))) throw new ContentRefused(404, 'content_not_found');
  const view = (now: ContentRow | null) => textView(kind, source, now, save.language, sourceLanguage);
  if (source.own?.[save.language]) throw new ContentRefused(409, 'content_has_own_words', { text: view(row) });
  const text = cleanTranslation(save.text, source.format);
  if (!text) throw new ContentRefused(400, 'translation_empty');
  if (tooLong(text, source)) throw new ContentRefused(400, 'translation_too_long');
  if (save.source_hash !== hashOf(source)) throw new ContentRefused(409, 'source_changed', { text: view(row) });
  // The id too: a dropped draft and the one written after it have the same revision.
  if (save.revision !== (row?.revision ?? 0) || (row && save.id !== row.id)) throw new ContentRefused(409, 'translation_changed', { text: view(row) });
  // Before anything is written: a text that cannot go live alone is not saved as if it had.
  if (save.publish) await requireWholeItems(editor, kind, save.language, sourceLanguage, [save]);

  // The words the AI wrote stay the AI's, whoever read them.
  const origin = (row?.draft_text === text ? row.draft_origin : row?.published_text === text ? row.published_origin : null) ?? 'manual';
  const saved = await saveDraft(config, {
    workspace_id: workspaceId, kind: kind.id, item_id: save.item_id, field: save.field, language: save.language,
    text, state: 'reviewed', origin, source_hash: save.source_hash,
  }, row, actorId);
  if (!saved) throw new ContentRefused(409, 'translation_changed', { text: view(await findRow(editor, save, save.language)) });
  if (!save.publish) return view(saved);
  const published = await changeRows(config, 'publish', workspaceId, [saved], actorId);
  const now = await findRow(editor, save, save.language);
  if (published === null) throw new ContentRefused(409, 'translation_changed', { text: view(now) });
  await announce(editor, 'published', [saved]);
  return view(now);
}

type RowVersion = { id: string; revision: number };

/** Drops a draft; what is published stays. Null when the original is gone too. */
export async function discardDraft(editor: ContentEditor, { id, revision }: RowVersion): Promise<ContentTextView | null> {
  const { config, workspaceId, actorId } = editor;
  const [row] = await readRowsById(config, workspaceId, [id]);
  if (!row) throw new ContentRefused(404, 'content_not_found');
  const kind = await editorKind(editor, row.kind);
  const now = async () => {
    const [text, { sourceLanguage }, current] = await Promise.all([
      findText(editor, kind, row), contentLanguages(config, workspaceId), findRow(editor, row, row.language),
    ]);
    return text ? textView(kind, text, current, row.language, sourceLanguage) : null;
  };
  const refuse = async (code: ContentTranslationRefusal) => new ContentRefused(409, code, { text: await now() ?? undefined });
  if (row.revision !== revision) throw await refuse('translation_changed');
  if (!row.draft_state) throw await refuse('still_published');
  if (!(await dropDraft(config, workspaceId, row, actorId))) throw await refuse('translation_changed');
  return now();
}

// ─── Several rows at once ─────────────────────────────────────────────────

/** What a person names, as it is now: all of it seen as it is, or a refusal. In groups of one kind and language. */
async function namedRows(editor: ContentEditor, named: readonly RowVersion[], need: 'edit' | 'publish') {
  const rows = new Map((await readRowsById(editor.config, editor.workspaceId, named.map((r) => r.id))).map((r) => [r.id, r]));
  const groups = new Map<string, { kind: EditorKind; language: string; rows: ContentRow[] }>();
  for (const { id, revision } of named) {
    const row = rows.get(id);
    if (!row) throw new ContentRefused(409, 'translation_changed');
    const kind = await editorKind(editor, row.kind, need);
    if (row.revision !== revision) throw new ContentRefused(409, 'translation_changed', { text: await viewOf(editor, kind, row) });
    const key = `${row.kind} ${row.language}`;
    const group = groups.get(key) ?? { kind, language: row.language, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

async function viewOf(editor: ContentEditor, kind: EditorKind, row: ContentRow): Promise<ContentTextView | undefined> {
  const [text, { sourceLanguage }, current] = await Promise.all([
    findText(editor, kind, row), contentLanguages(editor.config, editor.workspaceId), findRow(editor, row, row.language),
  ]);
  return text ? textView(kind, text, current, row.language, sourceLanguage) : undefined;
}

/** The originals of these rows; a few items one by one, many from the kind's list (an article's text then by its hash). */
async function originalsOf(editor: ContentEditor, kind: EditorKind, rows: readonly ContentRow[]): Promise<Map<string, ContentText>> {
  const items = [...new Set(rows.map((r) => r.item_id))];
  const { config, workspaceId } = editor;
  const texts = items.length > 5
    ? await allTexts(config, workspaceId, kind)
    : (await Promise.all(items.map((itemId) => kind.list({ config, workspaceId, itemId: itemId || undefined, limit: 200 })))).flatMap((page) => page.texts);
  return new Map(texts.map((t) => [keyOf(t.itemId, t.field), t]));
}

export async function reviewRows(editor: ContentEditor, named: readonly RowVersion[]): Promise<number> {
  await requireContentPlan(editor);
  for (const { kind, language, rows } of await namedRows(editor, named, 'edit')) {
    const originals = await originalsOf(editor, kind, rows);
    for (const row of rows) {
      const text = originals.get(keyOf(row.item_id, row.field));
      if (!text) throw new ContentRefused(404, 'content_not_found');
      if (typeof row.draft_text === 'string' && tooLong(row.draft_text, text)) {
        throw new ContentRefused(400, 'translation_too_long', { text: textView(kind, text, row, language, null) });
      }
    }
  }
  const reviewed = await changeRows(editor.config, 'review', editor.workspaceId, named, editor.actorId);
  if (reviewed === null) throw new ContentRefused(409, 'translation_changed');
  return reviewed;
}

export async function publishRows(editor: ContentEditor, named: readonly RowVersion[]): Promise<number> {
  await requireContentPlan(editor);
  const groups = await namedRows(editor, named, 'publish');
  const { sourceLanguage } = await requireLanguages(editor, groups.map((g) => g.language));
  for (const { kind, language, rows } of groups) {
    const originals = await originalsOf(editor, kind, rows);
    for (const row of rows) {
      const text = originals.get(keyOf(row.item_id, row.field));
      if (!text || !(await kindInPlan(editor, kind))) throw new ContentRefused(404, 'content_not_found');
      const seen = { text: textView(kind, text, row, language, sourceLanguage) };
      if (!row.draft_state) throw new ContentRefused(409, 'translation_changed', seen);
      if (text.own?.[language]) throw new ContentRefused(409, 'content_has_own_words', seen);
      if (row.draft_source_hash !== hashOf(text)) throw new ContentRefused(409, 'source_changed', seen);
      if (row.draft_state !== 'reviewed') throw new ContentRefused(409, 'not_reviewed', seen);
      if (seen.text.draft?.too_long) throw new ContentRefused(400, 'translation_too_long', seen);
    }
    await requireWholeItems(editor, kind, language, sourceLanguage, rows);
  }
  const published = await changeRows(editor.config, 'publish', editor.workspaceId, named, editor.actorId);
  if (published === null) throw new ContentRefused(409, 'translation_changed');
  await announce(editor, 'published', groups.flatMap((g) => g.rows));
  return published;
}

/** Without the plan too: giving a text up is never sold. An article is taken back whole, as it was published. */
export async function unpublishRows(editor: ContentEditor, named: readonly RowVersion[]): Promise<number> {
  const groups = await namedRows(editor, named, 'publish');
  const all = new Map(groups.flatMap((g) => g.rows).map((r) => [r.id, r]));
  for (const { kind, language, rows } of groups) {
    if (!kind.info.wholeItem) continue;
    for (const itemId of new Set(rows.map((r) => r.item_id))) {
      const parts = await readRows(editor.config, { workspaceId: editor.workspaceId, kind: kind.id, language, itemId });
      for (const part of parts) if (part.published_source_hash && !all.has(part.id)) all.set(part.id, part);
    }
  }
  const rows = [...all.values()];
  const unpublished = await changeRows(editor.config, 'unpublish', editor.workspaceId, rows, editor.actorId);
  if (unpublished === null) throw new ContentRefused(409, 'translation_changed');
  await announce(editor, 'unpublished', rows);
  return unpublished;
}

// ─── An edited topic ──────────────────────────────────────────────────────

const templateOptions = (config: ServerConfig, workspaceId: string): Promise<ChatTemplateOptions | null> =>
  chatTemplateOptions(config, workspaceId).catch(() => null);

/**
 * For a save of the template's options: call it before, and what it gives after
 * the save. A topic or an example that was edited in place takes its
 * translations along as drafts to check (outdated, not lost; visitors read
 * the new label until one is published). A failure is logged
 * and never the save's.
 */
export async function followEditedLabels(config: ServerConfig, workspaceId: string): Promise<() => Promise<void>> {
  const before = await templateOptions(config, workspaceId);
  const labels = (options: ChatTemplateOptions) => (options.topics ?? []).map((t) => t.label);
  return async () => {
    const after = before && await templateOptions(config, workspaceId);
    if (!before || !after) return;
    try {
      for (const [kind, was, is] of [['topic', labels(before), labels(after)], ['ask_example', before.askExamples ?? [], after.askExamples ?? []]] as const) {
        const moves = renamedLabels(was, is).map(([from, to]) => ({ from: labelItemId(from), to: labelItemId(to) }));
        if (moves.length) await moveItems(config, workspaceId, kind, moves);
      }
    } catch (err) {
      if (!(err instanceof ContentSchemaMissingError)) console.warn('[content-translation] an edited label left its translations:', err instanceof Error ? err.message : err);
    }
  };
}
