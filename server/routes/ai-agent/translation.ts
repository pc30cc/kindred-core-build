/**
 * AI Agent router — two-way translation of a website conversation (plan key
 * `ai_message_translation`, migration 449b; docs/visitor-widget/P2B.md §4-§6).
 *
 *   GET   /translation/settings?workspace_id&conversation_id
 *   PUT   /translation/settings           on or off, the visitor's language
 *   PUT   /translation/reading-language   the member's own
 *   POST  /translation/messages           visitors' messages, for the open thread
 *   POST  /translation/preview            a reply, before it is sent
 *   PATCH /translation/:id                an operator's correction (no AI)
 *
 * For whoever answers in the Inbox, in website conversations. Everything that
 * can refuse does so before anything billable; a request that repeats one
 * finds the stored row and pays nothing. The send itself is
 * routes/conversations.ts, which only takes a stored result.
 *
 * Errors: `{ error, code }`, the code from TRANSLATION_REFUSALS. Nothing here
 * is ever sent to visitors.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { serverConfigOf } from '../../lib/workspaceAuth.js';
import { mayUseInbox } from '../../lib/inboxAccess.js';
import { boundedArray } from '../../lib/boundedZod.js';
import { conversationLockedBody, conversationLockedNow } from '../../services/contactChatLocks.js';
import {
  memberReadingLanguage,
  readTranslationSettings,
  refreshDetectedLanguage,
  saveReadingLanguage,
  saveTranslationSettings,
  threadTranslationSettings,
  translationFeature,
  visitorLanguageOf,
  type TranslationSettingsRow,
} from '../../services/translation/settings.js';
import {
  TranslationSchemaMissingError,
  answersRequest,
  findTranslations,
  operationKeyOf,
  translationView,
  type TranslationRow,
  type TranslationWork,
} from '../../services/translation/store.js';
import { translateOne } from '../../services/translation/translate.js';
import { correctTranslation } from '../../services/translation/send.js';
import {
  AI_MESSAGE_TRANSLATION_KEY,
  TRANSLATION_LIMITS,
  type InboundTranslationResult,
  type TranslationFailure,
  type TranslationRefusal,
} from '../../../shared/messageTranslation.js';
import { translationLanguage } from '../../../shared/translationLanguage.js';
import { isWidgetChannel } from '../../../shared/messageReactions.js';
import { ERASED_MESSAGE_BODY } from '../../../shared/systemMessages.js';
import { authorizeMember } from './shared.js';

export const translationRouter: Router = express.Router();

function refuse(res: Response, status: number, code: TranslationRefusal, extra: Record<string, unknown> = {}): null {
  res.status(status).json({ error: code, code, ...extra });
  return null;
}

/** Failures nobody caused: the missing migration, else an outage. */
function unavailable(res: Response, err: unknown): void {
  if (res.headersSent) return;
  if (err instanceof TranslationSchemaMissingError) {
    refuse(res, 409, 'translation_migration_required');
    return;
  }
  console.error('[translation] route failed:', err instanceof Error ? err.message : err);
  refuse(res, 503, 'translation_unavailable', { retryable: true });
}

const invalid = (res: Response, error: z.ZodError) => res.status(400).json({ error: 'invalid_params', details: error.flatten().fieldErrors });

/** A language the platform translates into, null as it is; undefined when it is neither. */
function languageOf(value: string | null | undefined): string | null | undefined {
  return value === null || value === undefined ? null : translationLanguage(value) ?? undefined;
}

type Member = { userId: string; isAdmin: boolean; role: string | null };

/** The member, when they answer in this workspace's Inbox. */
async function inboxMember(req: Request, res: Response, config: ServerConfig, workspaceId: string): Promise<Member | null> {
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return null;
  return mayUseInbox(auth) ? auth : refuse(res, 403, 'operator_permission_required');
}

async function featureOn(res: Response, config: ServerConfig, workspaceId: string): Promise<true | null> {
  const feature = await translationFeature(config, workspaceId);
  if (feature === 'on') return true;
  // Not known is refused too, but an upgrade would not help.
  if (feature === 'unreadable') return refuse(res, 503, 'translation_unavailable', { retryable: true });
  return refuse(res, 403, 'feature_not_available', { feature: AI_MESSAGE_TRANSLATION_KEY, upgrade_required: true });
}

/**
 * The website conversation, when this workspace has it and its plan has not
 * locked it: the refusals the send route gives this member for it
 * (routes/conversations.ts; a website conversation has no channel to be
 * stopped).
 */
async function openConversation(res: Response, config: ServerConfig, workspaceId: string, conversationId: string): Promise<true | null> {
  const { data: conv, error } = await getServiceClient(config).from('conversations')
    .select('id, workspace_id, created_at, updated_at, channel:metadata->>channel').eq('id', conversationId).maybeSingle();
  if (error) throw new Error(`conversation read failed (${error.code || 'no code'})`);
  if (!conv || conv.workspace_id !== workspaceId) return refuse(res, 404, 'conversation_not_found');
  const lock = await conversationLockedNow(config, workspaceId, conv);
  if (lock.locked) {
    res.status(403).json(conversationLockedBody(lock.state));
    return null;
  }
  return isWidgetChannel((conv as { channel?: string | null }).channel) ? true : refuse(res, 409, 'translation_channel_unsupported');
}

/** Everything a translation needs before it: the member, the conversation, the plan, and the conversation's switch. */
async function translatingThread(
  req: Request, res: Response, config: ServerConfig, workspaceId: string, conversationId: string,
): Promise<{ auth: Member; settings: TranslationSettingsRow } | null> {
  const auth = await inboxMember(req, res, config, workspaceId);
  if (!auth) return null;
  if (!(await openConversation(res, config, workspaceId, conversationId))) return null;
  if (!(await featureOn(res, config, workspaceId))) return null;
  const settings = await readTranslationSettings(config, conversationId);
  if (!settings?.enabled) return refuse(res, 409, 'translation_off');
  return { auth, settings };
}

const uuid = z.string().uuid();
const languageField = z.string().max(35).nullable().optional();

// ─── Settings ─────────────────────────────────────────────────────────────

const threadQuery = z.object({ workspace_id: uuid, conversation_id: uuid });

translationRouter.get('/translation/settings', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = threadQuery.safeParse(req.query);
  if (!parsed.success) return invalid(res, parsed.error);
  const { workspace_id: workspaceId, conversation_id: conversationId } = parsed.data;
  try {
    const auth = await inboxMember(req, res, config, workspaceId);
    if (!auth) return;
    if (!(await openConversation(res, config, workspaceId, conversationId))) return;
    if (!(await featureOn(res, config, workspaceId))) return;
    let row: TranslationSettingsRow | null = null;
    let ready = true;
    try {
      row = await readTranslationSettings(config, conversationId);
    } catch (err) {
      if (!(err instanceof TranslationSchemaMissingError)) throw err;
      ready = false;
    }
    return res.json(await threadTranslationSettings(config, { conversationId, userId: auth.userId, row, ready }));
  } catch (err) {
    return unavailable(res, err);
  }
});

const settingsSchema = z.object({
  workspace_id: uuid,
  conversation_id: uuid,
  enabled: z.boolean().optional(),
  visitor_language: languageField,
  accept_consumption: z.literal(true).optional(),
});

translationRouter.put('/translation/settings', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  const { workspace_id: workspaceId, conversation_id: conversationId, enabled } = parsed.data;
  const names = parsed.data.visitor_language !== undefined;
  const language = languageOf(parsed.data.visitor_language);
  try {
    const auth = await inboxMember(req, res, config, workspaceId);
    if (!auth) return;
    if (!(await openConversation(res, config, workspaceId, conversationId))) return;
    // Turning it off is always possible, whatever the plan has become.
    const onlyOff = enabled === false && !names;
    if (!onlyOff && !(await featureOn(res, config, workspaceId))) return;
    if (language === undefined) return refuse(res, 400, 'invalid_language');
    const current = await readTranslationSettings(config, conversationId);
    if (enabled && !current?.enabled && !parsed.data.accept_consumption) return refuse(res, 400, 'consumption_not_accepted');
    const patch = { ...(enabled !== undefined ? { enabled } : {}), ...(names ? { visitor_language: language } : {}) };
    // No row is off already.
    const row = Object.keys(patch).length === 0 || (onlyOff && !current)
      ? current
      : await saveTranslationSettings(config, { workspaceId, conversationId, actorId: auth.userId, current, patch });
    return res.json(await threadTranslationSettings(config, { conversationId, userId: auth.userId, row }));
  } catch (err) {
    return unavailable(res, err);
  }
});

const readingSchema = z.object({ workspace_id: uuid, language: z.string().max(35).nullable() });

translationRouter.put('/translation/reading-language', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = readingSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  const language = languageOf(parsed.data.language);
  try {
    const auth = await inboxMember(req, res, config, parsed.data.workspace_id);
    if (!auth) return;
    if (!(await featureOn(res, config, parsed.data.workspace_id))) return;
    if (language === undefined) return refuse(res, 400, 'invalid_language');
    await saveReadingLanguage(config, auth.userId, language);
    const reading = await memberReadingLanguage(config, auth.userId);
    return res.json({ reading_language: reading.language, reading_language_chosen: reading.chosen });
  } catch (err) {
    return unavailable(res, err);
  }
});

// ─── Visitors' messages ───────────────────────────────────────────────────

const messagesSchema = z.object({
  workspace_id: uuid,
  conversation_id: uuid,
  message_ids: boundedArray(uuid, TRANSLATION_LIMITS.batch, 1),
  source_language: languageField,
  retry: z.boolean().optional(),
});

/** After one of these no other message would fare better: nothing more is asked for. */
const STOPS: ReadonlySet<TranslationFailure> = new Set<TranslationFailure>(['ai_allowance_exhausted', 'billing_rate_not_configured']);

translationRouter.post('/translation/messages', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = messagesSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  const { workspace_id: workspaceId, conversation_id: conversationId, retry = false } = parsed.data;
  const sourceLanguage = languageOf(parsed.data.source_language);
  const ids = [...new Set(parsed.data.message_ids)];
  try {
    const thread = await translatingThread(req, res, config, workspaceId, conversationId);
    if (!thread) return;
    if (sourceLanguage === undefined) return refuse(res, 400, 'invalid_language');
    const [{ language: targetLanguage }, read] = await Promise.all([
      memberReadingLanguage(config, thread.auth.userId),
      // Only what the visitor wrote is ever a source.
      getServiceClient(config).from('conversation_messages').select('id, body')
        .eq('conversation_id', conversationId).eq('sender_type', 'contact').in('id', ids),
    ]);
    if (read.error) throw new Error(`messages read failed (${read.error.code || 'no code'})`);
    const bodies = new Map(((read.data ?? []) as Array<{ id: string; body: string | null }>).map((m) => [m.id, m.body ?? '']));
    const wanted = ids
      .map((id) => ({ id, text: bodies.get(id) ?? '' }))
      .filter(({ text }) => text.trim() && text !== ERASED_MESSAGE_BODY && text.length <= TRANSLATION_LIMITS.textChars)
      .map(({ id, text }) => {
        const work: TranslationWork = {
          workspaceId, conversationId, actorId: thread.auth.userId, of: { messageId: id }, text, sourceLanguage, targetLanguage,
        };
        return { id, work, key: operationKeyOf(work) };
      });

    const stored = await findTranslations(config, wanted.map((w) => w.key));
    const rows = new Map<string, TranslationRow>();
    const open: typeof wanted = [];
    for (const item of wanted) {
      const prior = stored.get(item.key);
      if (answersRequest(prior, retry)) rows.set(item.id, prior);
      else open.push(item);
    }

    let limited = false;
    let stopped: TranslationFailure | null = null;
    let worked = false;
    let failure: unknown = null;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(TRANSLATION_LIMITS.concurrency, open.length) }, async () => {
      while (next < open.length && !limited && !stopped && !failure) {
        const item = open[next++];
        try {
          const outcome = await translateOne(config, item.work, { prior: stored.get(item.key), retry });
          if (outcome.kind === 'limited') limited = true;
          if (outcome.kind !== 'row' && outcome.kind !== 'attempts_used') continue;
          rows.set(item.id, outcome.row);
          if (outcome.kind !== 'row' || !outcome.worked) continue;
          worked = true;
          const error = outcome.row.error_code as TranslationFailure | null;
          if (error && STOPS.has(error)) stopped = error;
        } catch (err) {
          failure = err;
        }
      }
    }));
    // What was translated and stored is answered, whatever happened to the rest.
    if (failure && rows.size === 0) throw failure;
    if (failure) console.error('[translation] batch cut short:', failure instanceof Error ? failure.message : failure);

    if (worked) {
      await refreshDetectedLanguage(config, { workspaceId, conversationId, actorId: thread.auth.userId, current: thread.settings })
        .catch((err: unknown) => console.warn('[translation] detected language not kept:', err instanceof Error ? err.message : err));
    }
    const results: InboundTranslationResult[] = ids.flatMap((id) => {
      const row = rows.get(id);
      return row ? [{ message_id: id, translation: translationView(row) }] : [];
    });
    return res.json({ results, limited, stopped });
  } catch (err) {
    return unavailable(res, err);
  }
});

// ─── A reply ──────────────────────────────────────────────────────────────

/** Postgres holds no NUL in a text. */
// eslint-disable-next-line no-control-regex
const replyText = z.string().max(50_000).refine((text) => !/\u0000/.test(text), 'invalid text');

const previewSchema = z.object({
  workspace_id: uuid,
  conversation_id: uuid,
  draft_id: uuid,
  text: replyText,
  source_language: languageField,
  retry: z.boolean().optional(),
});

translationRouter.post('/translation/preview', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = previewSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  const { workspace_id: workspaceId, conversation_id: conversationId, draft_id: draftId, text, retry = false } = parsed.data;
  const sourceLanguage = languageOf(parsed.data.source_language);
  try {
    const thread = await translatingThread(req, res, config, workspaceId, conversationId);
    if (!thread) return;
    if (sourceLanguage === undefined) return refuse(res, 400, 'invalid_language');
    if (!text.trim()) return refuse(res, 400, 'translation_empty');
    if (text.length > TRANSLATION_LIMITS.textChars) return refuse(res, 413, 'translation_text_too_long', { limit: TRANSLATION_LIMITS.textChars });
    const { language: targetLanguage } = await visitorLanguageOf(config, conversationId, thread.settings);
    if (!targetLanguage) return refuse(res, 409, 'visitor_language_unknown');
    const work: TranslationWork = {
      workspaceId, conversationId, actorId: thread.auth.userId, of: { draftId }, text, sourceLanguage, targetLanguage,
    };
    const key = operationKeyOf(work);
    const prior = (await findTranslations(config, [key])).get(key);
    const outcome = await translateOne(config, work, { prior, retry });
    switch (outcome.kind) {
      case 'limited': return refuse(res, 429, 'rate_limited');
      case 'attempts_used': return refuse(res, 409, 'translation_attempts_used');
      case 'gone': return refuse(res, 409, 'translation_changed');
      default: return res.json({ translation: translationView(outcome.row) });
    }
  } catch (err) {
    return unavailable(res, err);
  }
});

const correctionSchema = z.object({ workspace_id: uuid, text: replyText });

translationRouter.patch('/translation/:id', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = correctionSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  const { workspace_id: workspaceId, text } = parsed.data;
  try {
    const auth = await inboxMember(req, res, config, workspaceId);
    if (!auth) return;
    if (!(await featureOn(res, config, workspaceId))) return;
    if (!uuid.safeParse(req.params.id).success) return refuse(res, 404, 'translation_not_found');
    if (!text.trim()) return refuse(res, 400, 'translation_empty');
    if (text.length > TRANSLATION_LIMITS.resultChars) return refuse(res, 413, 'translation_text_too_long', { limit: TRANSLATION_LIMITS.resultChars });
    const saved = await correctTranslation(config, { id: req.params.id, workspaceId, userId: auth.userId, text });
    if (saved.ok === false) return refuse(res, saved.status, saved.code);
    return res.json({ translation: translationView(saved.row), missing: saved.missing });
  } catch (err) {
    return unavailable(res, err);
  }
});
