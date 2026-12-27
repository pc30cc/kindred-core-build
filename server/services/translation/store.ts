/**
 * The stored translations (`message_translations`, migration 461b;
 * docs/visitor-widget/P2B.md §2.1 and §3): what makes two requests the same
 * work, the claim that lets one worker ask the model for it, and the shape a
 * member sees.
 *
 * Server-only rows: a view of one goes to the operators' API alone, never into
 * a message's metadata, a realtime event or an answer to a widget.
 */
import { createHash } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { isRelationMissing } from '../billing/entitlementParse.js';
import {
  TRANSLATION_FAILURES,
  TRANSLATION_LIMITS,
  translationFinalText,
  translationOperationText,
  translationSubject,
  type TranslationDirection,
  type TranslationFailure,
  type TranslationSkipReason,
  type TranslationStatus,
  type TranslationView,
} from '../../../shared/messageTranslation.js';

export const TRANSLATIONS_TABLE = 'message_translations';
export const TRANSLATION_SETTINGS_TABLE = 'conversation_translation_settings';

export interface TranslationRow {
  id: string;
  workspace_id: string;
  conversation_id: string;
  direction: TranslationDirection;
  message_id: string | null;
  draft_id: string | null;
  operation_key: string;
  source_hash: string;
  source_text: string | null;
  requested_source_language: string | null;
  source_language: string | null;
  target_language: string;
  status: TranslationStatus;
  attempt: number;
  lease_token: string | null;
  lease_expires_at: string | null;
  translated_text: string | null;
  corrected_text: string | null;
  skip_reason: TranslationSkipReason | null;
  error_code: string | null;
  send_key: string | null;
  send_key_at: string | null;
  created_by: string | null;
  updated_at: string;
}

type DbError = { code?: string; message?: string; details?: string } | null | undefined;

/** 461b is not applied: a table of it, or a function, is missing. */
export function isTranslationSchemaMissing(error: unknown): boolean {
  const e = error as DbError;
  if (isRelationMissing(e, TRANSLATIONS_TABLE) || isRelationMissing(e, TRANSLATION_SETTINGS_TABLE)) return true;
  return ['42883', 'PGRST202'].includes(String(e?.code ?? '')) && /message_translation_/.test(`${e?.message ?? ''} ${e?.details ?? ''}`);
}

/** Before 461b nothing can be translated (409 `translation_migration_required`). */
export class TranslationSchemaMissingError extends Error {
  constructor() {
    super('Message translation needs database migration 461b.');
    this.name = 'TranslationSchemaMissingError';
  }
}

/** A database error of the translation tables. Its message names no text of a conversation. */
export function translationDbError(what: string, error: unknown): Error {
  if (isTranslationSchemaMissing(error)) return new TranslationSchemaMissingError();
  const e = error as DbError;
  return new Error(`[translation] ${what} failed (${e?.code || 'no code'})`);
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** One piece of work: a visitor's message, or an author's draft, into one language. */
export interface TranslationWork {
  workspaceId: string;
  conversationId: string;
  /** Who asks. */
  actorId: string;
  of: { messageId: string } | { draftId: string };
  /** The exact text. */
  text: string;
  /** The operator's word for what it is written in; null = the model says. */
  sourceLanguage: string | null;
  targetLanguage: string;
}

export const directionOf = (work: TranslationWork): TranslationDirection => ('messageId' in work.of ? 'inbound' : 'outbound');

/** `message_translations.operation_key` of this work. */
export function operationKeyOf(work: TranslationWork): string {
  return sha256(translationOperationText({
    workspaceId: work.workspaceId,
    conversationId: work.conversationId,
    direction: directionOf(work),
    subject: 'messageId' in work.of
      ? translationSubject({ messageId: work.of.messageId })
      : translationSubject({ authorId: work.actorId, draftId: work.of.draftId }),
    revision: sha256(work.text),
    sourceLanguage: work.sourceLanguage,
    targetLanguage: work.targetLanguage,
  }));
}

/** The stored rows of these operations, by key. */
export async function findTranslations(config: ServerConfig, keys: string[]): Promise<Map<string, TranslationRow>> {
  if (keys.length === 0) return new Map();
  const { data, error } = await getServiceClient(config).from(TRANSLATIONS_TABLE).select('*').in('operation_key', keys);
  if (error) throw translationDbError('reading translations', error);
  return new Map(((data ?? []) as TranslationRow[]).map((row) => [row.operation_key, row]));
}

/**
 * Whether the stored row answers the request as it is: ready, with a worker
 * that still holds it, or finished without a translation and nobody asked for
 * another try. Anything else goes through the claim.
 */
export function answersRequest(row: TranslationRow | null | undefined, retry: boolean, now = Date.now()): row is TranslationRow {
  if (!row) return false;
  if (row.status === 'ready') return true;
  if (row.status === 'pending') return new Date(row.lease_expires_at ?? 0).getTime() > now;
  return !retry;
}

export type ClaimResult =
  | { outcome: 'claimed' | 'existing' | 'attempts_used'; row: TranslationRow }
  /** The message was edited or erased since it was read, or its conversation is gone. */
  | { outcome: 'gone' };

/** message_translation_claim(): at most one worker asks the model for one operation. */
export async function claimTranslation(
  config: ServerConfig,
  work: TranslationWork,
  opts: { retry: boolean; leaseSeconds: number },
): Promise<ClaimResult> {
  const direction = directionOf(work);
  const { data, error } = await getServiceClient(config).rpc('message_translation_claim', {
    _op: {
      workspace_id: work.workspaceId,
      conversation_id: work.conversationId,
      direction,
      message_id: 'messageId' in work.of ? work.of.messageId : null,
      draft_id: 'draftId' in work.of ? work.of.draftId : null,
      operation_key: operationKeyOf(work),
      source_hash: sha256(work.text),
      source_text: direction === 'outbound' ? work.text : null,
      requested_source_language: work.sourceLanguage,
      target_language: work.targetLanguage,
      actor_id: work.actorId,
    },
    _retry: opts.retry,
    _lease_seconds: opts.leaseSeconds,
    _max_attempts: TRANSLATION_LIMITS.attempts,
  });
  if (error) {
    if ((error as DbError)?.code === 'P0002') return { outcome: 'gone' };
    throw translationDbError('claiming a translation', error);
  }
  const answer = data as unknown as { outcome: 'claimed' | 'existing' | 'attempts_used'; translation: TranslationRow };
  return { outcome: answer.outcome, row: answer.translation };
}

export type FinishedTranslation =
  | { status: 'ready'; translated_text: string; source_language: string | null }
  | { status: 'skipped'; skip_reason: TranslationSkipReason; source_language: string | null }
  | { status: 'failed'; error_code: TranslationFailure };

/** message_translation_finish(): null, and nothing stored, when the claim is no longer this worker's. */
export async function finishTranslation(
  config: ServerConfig,
  claimed: Pick<TranslationRow, 'id' | 'lease_token'>,
  result: FinishedTranslation,
): Promise<TranslationRow | null> {
  const { data, error } = await getServiceClient(config).rpc('message_translation_finish', {
    _id: claimed.id,
    _lease_token: claimed.lease_token,
    _result: result,
  });
  if (error) throw translationDbError('storing a translation', error);
  return (data as unknown as TranslationRow | null) ?? null;
}

const FAILURES: ReadonlySet<string> = new Set(TRANSLATION_FAILURES);

/** A stored row as a member sees it. */
export function translationView(row: TranslationRow): TranslationView {
  return {
    id: row.id,
    direction: row.direction,
    status: row.status,
    source_language: row.source_language,
    target_language: row.target_language,
    text: row.status === 'ready' ? translationFinalText(row) : null,
    original: row.direction === 'outbound' ? row.source_text : null,
    corrected: row.status === 'ready' && row.corrected_text !== null,
    skip_reason: row.status === 'skipped' ? row.skip_reason : null,
    error: row.status !== 'failed' ? null : FAILURES.has(row.error_code ?? '') ? row.error_code as TranslationFailure : 'ai_unavailable',
    attempt: row.attempt,
  };
}
