/**
 * Who may translate, a conversation's translation settings and a member's
 * reading language (docs/visitor-widget/P2B.md §2.2 and §4; migration 449b).
 *
 * Three languages, each with one source: the widget's is only a hint, the
 * visitor's is the operator's choice, else what their messages were found to
 * be in (visitorMessageLanguage), and the reading language is each member's
 * own (`profiles.chat_reading_language`, else their panel's language).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { checkEntitlementFromDB, checkModuleAccess } from '../../middleware/featureGating.js';
import { isUnreadableEntitlementReason } from '../billing/entitlementParse.js';
import { operatorLocale } from '../operatorLocale.js';
import { publishOperatorEvent } from '../realtime/publish.js';
import {
  AI_MESSAGE_TRANSLATION_KEY,
  TRANSLATION_SETTINGS_EVENT,
  messageTranslationPlanAllows,
  type ThreadTranslationSettings,
} from '../../../shared/messageTranslation.js';
import { decidesVisitorLanguage, readingLanguage, visitorMessageLanguage } from '../../../shared/translationLanguage.js';
import {
  TRANSLATIONS_TABLE,
  TRANSLATION_SETTINGS_TABLE,
  TranslationSchemaMissingError,
  translationDbError,
} from './store.js';

// ─── The plan ─────────────────────────────────────────────────────────────

/**
 * Whether the workspace's plan has translation: `ai_message_translation`,
 * inside the AI Assistant module. `unreadable` is refused as well, but is an
 * outage and not a plan's answer.
 */
export async function translationFeature(config: ServerConfig, workspaceId: string): Promise<'on' | 'off' | 'unreadable'> {
  const opts = { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true };
  const [module, plan] = await Promise.all([
    checkModuleAccess(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, 'ai_assistant', opts),
    checkEntitlementFromDB(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, AI_MESSAGE_TRANSLATION_KEY, opts),
  ]);
  if (module.allowed && messageTranslationPlanAllows(plan.allowed)) return 'on';
  return [module, plan].some((r) => r.plan === 'error' || isUnreadableEntitlementReason(r.reason)) ? 'unreadable' : 'off';
}

// ─── A member's reading language ──────────────────────────────────────────

const isColumnMissing = (error: unknown): boolean =>
  ['42703', 'PGRST204'].includes(String((error as { code?: string } | null)?.code ?? ''));

export async function memberReadingLanguage(config: ServerConfig, userId: string): Promise<{ language: string; chosen: boolean }> {
  const [{ data, error }, panel] = await Promise.all([
    getServiceClient(config).from('profiles').select('chat_reading_language').eq('id', userId).maybeSingle(),
    operatorLocale(config, userId),
  ]);
  // Before 449b nobody has chosen one.
  if (error && !isColumnMissing(error)) throw translationDbError('reading a reading language', error);
  return readingLanguage((data as { chat_reading_language?: unknown } | null)?.chat_reading_language, panel);
}

/** The person's own choice, in every workspace; null = the language of their panel. */
export async function saveReadingLanguage(config: ServerConfig, userId: string, language: string | null): Promise<void> {
  const { error } = await getServiceClient(config).from('profiles').update({ chat_reading_language: language }).eq('id', userId);
  if (!error) return;
  if (isColumnMissing(error)) throw new TranslationSchemaMissingError();
  throw translationDbError('saving a reading language', error);
}

// ─── A conversation's settings ────────────────────────────────────────────

export interface TranslationSettingsRow {
  conversation_id: string;
  enabled: boolean;
  visitor_language: string | null;
  detected_visitor_language: string | null;
}

const SETTINGS_COLUMNS = 'conversation_id, enabled, visitor_language, detected_visitor_language';

/** The conversation's row, or null (off). Throws TranslationSchemaMissingError before 449b. */
export async function readTranslationSettings(config: ServerConfig, conversationId: string): Promise<TranslationSettingsRow | null> {
  const { data, error } = await getServiceClient(config)
    .from(TRANSLATION_SETTINGS_TABLE).select(SETTINGS_COLUMNS).eq('conversation_id', conversationId).maybeSingle();
  if (error) throw translationDbError('reading translation settings', error);
  return (data as TranslationSettingsRow | null) ?? null;
}

/** The language the widget spoke when the visitor last wrote (`ui_language` on their message); null when it was not kept. */
async function widgetLanguage(config: ServerConfig, conversationId: string): Promise<string | null> {
  const { data } = await getServiceClient(config)
    .from('conversation_messages').select('metadata').eq('conversation_id', conversationId).eq('sender_type', 'contact')
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  const spoken = (data as { metadata?: { ui_language?: unknown } | null } | null)?.metadata?.ui_language;
  return typeof spoken === 'string' ? spoken : null;
}

/** The visitor's language now, and how it is known. */
export async function visitorLanguageOf(
  config: ServerConfig,
  conversationId: string,
  row: TranslationSettingsRow | null,
): Promise<ReturnType<typeof visitorMessageLanguage>> {
  const known = visitorMessageLanguage({ override: row?.visitor_language, detected: row?.detected_visitor_language, widget: null });
  if (known.language || row?.detected_visitor_language) return known;
  return visitorMessageLanguage({ override: null, detected: null, widget: await widgetLanguage(config, conversationId) });
}

export async function threadTranslationSettings(
  config: ServerConfig,
  input: { conversationId: string; userId: string; row: TranslationSettingsRow | null; ready?: boolean },
): Promise<ThreadTranslationSettings> {
  const [visitor, reading] = await Promise.all([
    visitorLanguageOf(config, input.conversationId, input.row),
    memberReadingLanguage(config, input.userId),
  ]);
  return {
    ready: input.ready !== false,
    enabled: input.row?.enabled === true,
    visitor_language: visitor.language,
    visitor_language_source: visitor.source,
    reading_language: reading.language,
    reading_language_chosen: reading.chosen,
  };
}

async function writeSettings(
  config: ServerConfig,
  input: { workspaceId: string; conversationId: string; actorId: string; exists: boolean; patch: Record<string, unknown> },
): Promise<void> {
  const sb = getServiceClient(config);
  const stamp = { ...input.patch, updated_by: input.actorId, updated_at: new Date().toISOString() };
  if (!input.exists) {
    const { error } = await sb.from(TRANSLATION_SETTINGS_TABLE).insert({
      conversation_id: input.conversationId, workspace_id: input.workspaceId, created_by: input.actorId, ...stamp,
    });
    if (!error) return;
    // A colleague wrote the row meanwhile: this change goes on top of theirs.
    if ((error as { code?: string }).code !== '23505') throw translationDbError('saving translation settings', error);
  }
  const { error } = await sb.from(TRANSLATION_SETTINGS_TABLE).update(stamp)
    .eq('conversation_id', input.conversationId).eq('workspace_id', input.workspaceId);
  if (error) throw translationDbError('saving translation settings', error);
}

/** Tells the workspace's inboxes to read this conversation's settings again. Ids only; no visitor hears of it. */
function announceSettings(config: ServerConfig, input: { workspaceId: string; conversationId: string; actorId: string }): void {
  void publishOperatorEvent(config, {
    kind: TRANSLATION_SETTINGS_EVENT,
    conversation_id: input.conversationId,
    workspace_id: input.workspaceId,
    actor_id: input.actorId,
  });
}

/** An operator's change of `enabled` or of the visitor's language (null: back to automatic). */
export async function saveTranslationSettings(
  config: ServerConfig,
  input: {
    workspaceId: string; conversationId: string; actorId: string;
    current: TranslationSettingsRow | null;
    patch: { enabled?: boolean; visitor_language?: string | null };
  },
): Promise<TranslationSettingsRow | null> {
  await writeSettings(config, { ...input, exists: !!input.current });
  announceSettings(config, input);
  return readTranslationSettings(config, input.conversationId);
}

/** How many of the visitor's newest messages say what they write in now. */
const DETECTION_WINDOW = 30;

/**
 * What the visitor writes in: the language of their newest message that is
 * long enough to say so and was translated (or found to be in the reader's
 * own language). Read from the stored rows, so that asking for an older
 * message never takes the language back to an earlier one. A language an
 * operator named for a message is their word, not a finding.
 */
export async function refreshDetectedLanguage(
  config: ServerConfig,
  input: { workspaceId: string; conversationId: string; actorId: string; current: TranslationSettingsRow },
): Promise<void> {
  const sb = getServiceClient(config);
  const { data: messages, error } = await sb.from('conversation_messages').select('id, body')
    .eq('conversation_id', input.conversationId).eq('sender_type', 'contact')
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(DETECTION_WINDOW);
  if (error) throw translationDbError('reading the visitor\'s messages', error);
  const telling = ((messages ?? []) as Array<{ id: string; body: string | null }>).filter((m) => decidesVisitorLanguage(m.body ?? ''));
  if (telling.length === 0) return;
  const { data: rows, error: rowsError } = await sb.from(TRANSLATIONS_TABLE)
    .select('message_id, source_language').eq('conversation_id', input.conversationId)
    .in('message_id', telling.map((m) => m.id))
    .is('requested_source_language', null).not('source_language', 'is', null);
  if (rowsError) throw translationDbError('reading detected languages', rowsError);
  const found = new Map(((rows ?? []) as Array<{ message_id: string; source_language: string }>).map((r) => [r.message_id, r.source_language]));
  const newest = telling.find((m) => found.has(m.id));
  const language = newest && found.get(newest.id);
  if (!language || language === input.current.detected_visitor_language) return;
  const { error: writeError } = await sb.from(TRANSLATION_SETTINGS_TABLE)
    .update({ detected_visitor_language: language, updated_at: new Date().toISOString() })
    .eq('conversation_id', input.conversationId).eq('workspace_id', input.workspaceId);
  if (writeError) throw translationDbError('saving the detected language', writeError);
  announceSettings(config, input);
}

