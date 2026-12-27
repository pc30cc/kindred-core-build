/**
 * The workspace's own texts in several languages (plan key
 * `content_translation`, migration 461d; docs/visitor-widget/P2D.md §8), for
 * the panel's translations page and an article's translation tab.
 *
 *   GET /api/content-translations/:workspaceId   the languages, and how many
 *       texts of each kind are in which state. Works without the plan key:
 *       the page is then a locked view with these counts.
 *   GET    /texts          a page of texts with their translations
 *   PUT    /texts          a person's text: reviewed, or published at once
 *   DELETE /texts          drops a draft; what is published stays
 *   POST   /review, /publish, /unpublish   up to 200 rows, all or none
 *   POST   /ai/estimate    what AI Translate would take and use; free
 *   POST   /ai/translate   one turn of a press of AI Translate: drafts only
 *
 * The plan is needed to write, review, publish and ask the AI; not to read, to
 * take a translation back or to drop a draft.
 *
 * Refusals: `{ error, code }`, a code of CONTENT_TRANSLATION_REFUSALS. Nothing here
 * is sent to visitors.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { contentRights } from '../services/contentTranslation/access.js';
import {
  ContentRefused, discardDraft, listTexts, publishRows, reviewRows, saveText, unpublishRows, type ContentEditor,
} from '../services/contentTranslation/edit.js';
import { estimateTranslation } from '../services/contentTranslation/estimate.js';
import { contentTranslationsOverview } from '../services/contentTranslation/overview.js';
import { ContentSchemaMissingError } from '../services/contentTranslation/store.js';
import { translateTexts } from '../services/contentTranslation/translate.js';
import {
  CONTENT_FIELD, CONTENT_ITEM_ID, CONTENT_KINDS, CONTENT_STATUSES, CONTENT_TRANSLATION_LIMITS, type ContentTextKey, type ContentTranslationRefusal,
} from '../../shared/contentTranslation.js';

export const contentTranslationsRouter: Router = express.Router();

function refuse(res: Response, status: number, error: ContentTranslationRefusal, extra: Record<string, unknown> = {}): void {
  res.status(status).json({ error, code: error, ...extra });
}

/** A refusal as it is; else a failure nobody caused: the missing migration, or an outage. */
function unavailable(res: Response, err: unknown): void {
  if (res.headersSent) return;
  if (err instanceof ContentRefused) return refuse(res, err.status, err.code, { ...err.extra, ...(err.status === 503 ? { retryable: true } : {}) });
  if (err instanceof ContentSchemaMissingError) return refuse(res, 409, 'content_translation_migration_required');
  console.error('[content-translation] route failed:', err instanceof Error ? err.message : err);
  refuse(res, 503, 'content_translation_unavailable', { retryable: true });
}

contentTranslationsRouter.get('/:workspaceId', async (req: Request, res: Response) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  const config = serverConfigOf(req);
  try {
    const rights = await contentRights(config, workspaceId, auth);
    if (!rights.manage && !rights.knowledgeBase.edit) return refuse(res, 403, 'content_permission_required');
    res.json(await contentTranslationsOverview(config, workspaceId, rights));
  } catch (err) {
    unavailable(res, err);
  }
});

// ─── The texts ────────────────────────────────────────────────────────────

const L = CONTENT_TRANSLATION_LIMITS;
const kind = z.string().min(1).max(40);
const language = z.string().min(2).max(35);
const itemId = z.string().regex(CONTENT_ITEM_ID);
const field = z.string().regex(CONTENT_FIELD);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const rowVersion = z.object({ id: z.string().uuid(), revision: z.number().int().min(1).max(2_147_483_646) }).strict();
const textKey = z.object({ kind, item_id: itemId, field }).strict();

const listQuery = z.object({
  kind, language, item: itemId.optional(), status: z.enum(CONTENT_STATUSES).optional(), q: z.string().max(200).optional(), after: z.string().max(300).optional(),
});
const saveBody = z.object({
  kind, item_id: itemId, field, language, text: z.string().max(L.storedChars), source_hash: hash,
  id: z.string().uuid().nullish(), revision: z.number().int().min(0).max(2_147_483_646), publish: z.boolean().optional(),
}).strict().refine((save) => save.revision === 0 || !!save.id, 'a row is named by its id and its revision');
const rowsBody = z.object({
  rows: boundedArray(rowVersion, L.batch, 1).refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, 'each row once'),
}).strict();
const estimateBody = z.object({
  languages: boundedArray(language, 60, 1), kinds: boundedArray(kind, CONTENT_KINDS.length).optional(),
  texts: boundedArray(textKey, L.batch).optional(), again: z.boolean().optional(),
}).strict();
const translateBody = z.object({
  request_id: z.string().uuid(), language, texts: boundedArray(textKey, L.aiTexts, 1),
  again: z.boolean().optional(), accept_consumption: z.unknown(),
}).strict();

type RowVersion = { id: string; revision: number };
type Rows = { rows: RowVersion[] };

/** A request of a member with its input read; every failure answered. `T` is what the schema lets through. */
function handle<T>(schema: z.ZodTypeAny, from: 'query' | 'body', write: boolean, run: (editor: ContentEditor, input: T) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<void> => {
    const { workspaceId } = req.params;
    const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { write });
    if (!auth) return;
    const parsed = schema.safeParse(req[from]);
    if (!parsed.success) return refuse(res, 400, 'invalid_request');
    try {
      const config = serverConfigOf(req);
      const rights = await contentRights(config, workspaceId, auth);
      const answer = await run({ config, workspaceId, actorId: auth.userId, rights }, parsed.data as T);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(answer);
    } catch (err) {
      unavailable(res, err);
    }
  };
}

contentTranslationsRouter.get('/:workspaceId/texts', handle<Parameters<typeof listTexts>[1]>(listQuery, 'query', false, (editor, query) => listTexts(editor, query)));

contentTranslationsRouter.put('/:workspaceId/texts', handle<Parameters<typeof saveText>[1]>(saveBody, 'body', true, async (editor, body) => ({ text: await saveText(editor, body) })));

contentTranslationsRouter.delete('/:workspaceId/texts', handle<RowVersion>(rowVersion, 'body', true, async (editor, row) => ({ text: await discardDraft(editor, row) })));

contentTranslationsRouter.post('/:workspaceId/review', handle<Rows>(rowsBody, 'body', true, async (editor, { rows }) => ({ reviewed: await reviewRows(editor, rows) })));

contentTranslationsRouter.post('/:workspaceId/publish', handle<Rows>(rowsBody, 'body', true, async (editor, { rows }) => ({ published: await publishRows(editor, rows) })));

contentTranslationsRouter.post('/:workspaceId/unpublish', handle<Rows>(rowsBody, 'body', true, async (editor, { rows }) => ({ unpublished: await unpublishRows(editor, rows) })));

// ─── AI Translate ─────────────────────────────────────────────────────────

contentTranslationsRouter.post('/:workspaceId/ai/estimate', handle<Parameters<typeof estimateTranslation>[1]>(estimateBody, 'body', false, async (editor, ask) => ({
  languages: await estimateTranslation(editor, ask),
})));

contentTranslationsRouter.post('/:workspaceId/ai/translate', handle<{
  request_id: string; language: string; texts: ContentTextKey[]; again?: boolean; accept_consumption?: unknown;
}>(translateBody, 'body', true, (editor, press) => {
  // Nothing runs before the person was told what it uses.
  if (press.accept_consumption !== true) throw new ContentRefused(409, 'consumption_not_accepted');
  return translateTexts(editor, { requestId: press.request_id, language: press.language, texts: press.texts, again: press.again === true });
}));
