/**
 * AI Agent — the language the AI writes to the visitor in.
 *
 * `ai_agent_settings.instructions.reply_language` (the "Personality &
 * behavior" page) is one rule for every path that writes to a visitor in the
 * agent's voice: the engine's turn (engine/contextStage.ts, which every
 * reply, handoff line, trigger and workflow message of the turn follows), the
 * greeting (intro.ts), the operator's draft (routes/ai-agent/operatorAssist.ts)
 * and "Say now" (sayNow.ts):
 *
 *   'visitor'            (also when unset) each path keeps its own visitor
 *                        rule, unchanged: the visitor's language among the
 *                        allowed ones for a turn, the widget's language for
 *                        the greeting, and so on.
 *   'workspace_default'  the workspace's default language
 *                        (workspaces.default_locale) when it is an allowed
 *                        one; otherwise the same rule as 'visitor'.
 *
 * "Allowed" never widens: settings.allowed_locales (the allow-list, and only
 * that) ∩ the platform's visitor languages (getPlatformAllowedLocales, the
 * region lock; Iran: Persian only). When the two have nothing in common the
 * platform's list applies, as the engine always did.
 *
 * One rule stands before all of it, in the Iranian edition only: a workspace
 * whose own language is not Persian answers in it (workspaceLanguage.ts).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { getPlatformAllowedLocales } from '../platformRegion.js';
import type { ReplyLanguage } from './settings.js';
import { decideResponseLanguage, detectInputLanguageDetailed, saysLanguage } from './language.js';
import { suggestedLanguage } from '../../../shared/answerLanguage.js';
import { certainLanguage } from '../../../shared/translationLanguage.js';
import { isPackLanguage } from '../../../shared/visitorLanguages.js';
import { workspaceLocaleBeyondRegion } from './workspaceLanguage.js';

/** 'fa-IR' → 'fa'; '' for nothing. */
export function baseLocale(v: unknown): string {
  return String(v ?? '').trim().toLowerCase().split(/[-_]/)[0];
}

/** The workspace's reply-language rule; anything but 'workspace_default' is 'visitor'. */
export function resolveReplyLanguage(
  settings: { instructions?: unknown } | null | undefined,
): ReplyLanguage {
  const raw = (settings?.instructions as { reply_language?: unknown } | null | undefined)?.reply_language;
  return raw === 'workspace_default' ? 'workspace_default' : 'visitor';
}

/**
 * The languages the AI may write to this workspace's visitors in:
 * settings.allowed_locales ∩ the platform's, else the platform's.
 */
export function visitorAllowList(
  settingsAllowed: readonly string[] | null | undefined,
  platformAllowed: readonly string[],
): string[] {
  const platform = platformAllowed.map(baseLocale).filter(Boolean);
  const settings = (settingsAllowed || []).map(baseLocale).filter(Boolean);
  const effective = settings.length ? settings.filter((l) => platform.includes(l)) : platform;
  return effective.length ? effective : platform;
}

/**
 * The language a 'workspace_default' workspace writes in, or null when the
 * caller's own visitor rule applies: 'visitor' mode, no default language, or
 * a default the allow-list does not contain (never past the region lock or
 * allowed_locales).
 */
export function pinnedReplyLocale(
  mode: ReplyLanguage,
  workspaceLocale: unknown,
  allowList: readonly string[],
): string | null {
  if (mode !== 'workspace_default') return null;
  const ws = baseLocale(workspaceLocale);
  return ws && allowList.includes(ws) ? ws : null;
}

/** workspaces.default_locale, base tag; '' when unknown. Never throws. */
export async function loadWorkspaceDefaultLocale(
  config: ServerConfig,
  workspaceId: string,
): Promise<string> {
  try {
    const { data } = await getServiceClient(config)
      .from('workspaces')
      .select('default_locale')
      .eq('id', workspaceId)
      .maybeSingle();
    return baseLocale((data as { default_locale?: unknown } | null)?.default_locale);
  } catch {
    return '';
  }
}

/**
 * For the paths outside the engine (greeting, draft, "Say now"): the pinned
 * language when the workspace answers in its default one, else null. Reads
 * the workspace row only in that mode.
 */
export async function workspaceDefaultReplyLocale(
  config: ServerConfig,
  workspaceId: string,
  settings: { instructions?: unknown } | null | undefined,
  allowList: readonly string[],
): Promise<string | null> {
  const mode = resolveReplyLanguage(settings);
  if (mode !== 'workspace_default') return null;
  return pinnedReplyLocale(mode, await loadWorkspaceDefaultLocale(config, workspaceId), allowList);
}

/**
 * The same pin while the AI answers in more than the region's languages
 * (`answers`, aiAnswerLanguages): one of those, or the workspace's own where
 * it is not the region's (workspaceLanguage.ts). Every path that answers a
 * visitor asks this one.
 */
export async function pinnedAnswerLocale(
  config: ServerConfig,
  workspaceId: string,
  settings: { instructions?: unknown } | null | undefined,
  answers: readonly string[],
): Promise<string | null> {
  if (resolveReplyLanguage(settings) !== 'workspace_default') return null;
  const locale = await loadWorkspaceDefaultLocale(config, workspaceId);
  return pinnedReplyLocale('workspace_default', locale, answers) ?? workspaceLocaleBeyondRegion(config, workspaceId, locale);
}

/**
 * The language the visitor answers to, from what they wrote (newest first):
 * their latest message that says it, by the rule a message's own answer
 * follows (German and French count as English where English is offered). Null
 * when none does.
 */
function writtenLocale(textsNewestFirst: Iterable<string>, allowList: readonly string[]): string | null {
  const allowedLocales = [...allowList];
  for (const visitorText of textsNewestFirst) {
    const decision = decideResponseLanguage({ visitorText, allowedLocales });
    if (saysLanguage(decision)) return decision.responseLanguage;
  }
  return null;
}

/** How far back the visitor's own messages are read for their language. */
const EARLIER_MESSAGES_READ = 10;

/**
 * For a message that does not say its language ("ok", an order number): the
 * language of the visitor's latest earlier message that does, so a
 * conversation does not change language in the middle. Null when none says
 * it. Never throws.
 */
export async function earlierVisitorLocale(
  config: ServerConfig,
  conversationId: string | null | undefined,
  allowList: readonly string[],
): Promise<string | null> {
  if (!conversationId) return null;
  try {
    const { data } = await getServiceClient(config)
      .from('conversation_messages')
      .select('body, created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'contact')
      .order('created_at', { ascending: false })
      .limit(EARLIER_MESSAGES_READ);
    return writtenLocale(((data || []) as Array<{ body?: unknown }>).map((row) => String(row.body || '')), allowList);
  } catch {
    return null; // the widget's language
  }
}

/** What the visitor wrote before a turn, and the language they read the widget in. */
export interface VisitorTrail {
  /** Their earlier messages, newest first. */
  earlier: string[];
  /** `ui_language` of the message the turn answers. */
  uiLanguage: string | null;
}

/** For a turn that may answer in more than the region's languages (engine/contextStage.ts). Never throws. */
export async function readVisitorTrail(
  config: ServerConfig,
  conversationId: string | null | undefined,
  visitorMessageId: string | null | undefined,
): Promise<VisitorTrail> {
  const trail: VisitorTrail = { earlier: [], uiLanguage: null };
  if (!conversationId) return trail;
  try {
    const { data } = await getServiceClient(config)
      .from('conversation_messages')
      .select('id, body, metadata, created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'contact')
      .order('created_at', { ascending: false })
      .limit(EARLIER_MESSAGES_READ);
    for (const row of (data || []) as Array<{ id?: string; body?: unknown; metadata?: { ui_language?: unknown } | null }>) {
      if (row.id !== visitorMessageId) {
        if (String(row.body || '').trim()) trail.earlier.push(String(row.body));
      } else if (typeof row.metadata?.ui_language === 'string') trail.uiLanguage = row.metadata.ui_language;
    }
  } catch { /* the message itself decides */ }
  return trail;
}

/** The language of the latest of these messages (newest first) that says one by itself, among all the AI may know. */
export function earlierWrittenLanguage(textsNewestFirst: readonly string[], today: readonly string[], reads: string | null): string | null {
  for (const text of textsNewestFirst) {
    const language = certainLanguage(text) || suggestedLanguage(text, detectInputLanguageDetailed(text, { allowedLocales: today }), reads);
    if (language) return language;
  }
  return null;
}

/**
 * The language a conversation's widget shows its visitor, for a run without
 * the visitor's own request (the operator's "Reply now", a draft): what the
 * widget spoke when they last wrote (`ui_language`, kept on their message
 * while the Super Admin has set visitor languages up), else the widget's one
 * language when it has one, else the visitor's browser's. A widget language
 * the AI does not write in (a visitor language pack) is passed over, as in
 * the visitor's own request (configSnapshot.ts visitorTextLocale). Null when
 * none is known or offered. Never throws.
 */
export async function conversationShownLocale(
  config: ServerConfig,
  workspaceId: string,
  conversationId: string | null | undefined,
  allowList: readonly string[],
): Promise<string | null> {
  const offered = (v: unknown): string | null => {
    const base = baseLocale(v);
    return allowList.includes(base) ? base : null;
  };
  try {
    const sb = getServiceClient(config);
    if (conversationId) {
      const { data: last } = await sb.from('conversation_messages')
        .select('metadata').eq('conversation_id', conversationId).eq('sender_type', 'contact')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      const spoken = offered((last as { metadata?: { ui_language?: unknown } | null } | null)?.metadata?.ui_language);
      if (spoken) return spoken;
    }
    const { data: widget } = await sb.from('widget_settings')
      .select('widget_language').eq('workspace_id', workspaceId).maybeSingle();
    const fixed = baseLocale((widget as { widget_language?: unknown } | null)?.widget_language);
    if (fixed && fixed !== 'auto' && (offered(fixed) || !isPackLanguage((widget as { widget_language?: unknown }).widget_language))) return offered(fixed);
    if (!conversationId) return null;
    const { data: conversation } = await sb.from('conversations')
      .select('visitor_session_id').eq('workspace_id', workspaceId).eq('id', conversationId).maybeSingle();
    const sessionId = (conversation as { visitor_session_id?: string | null } | null)?.visitor_session_id;
    if (!sessionId) return null;
    const { data: session } = await sb.from('visitor_sessions')
      .select('language').eq('workspace_id', workspaceId).eq('id', sessionId).maybeSingle();
    return offered((session as { language?: unknown } | null)?.language);
  } catch {
    return null;
  }
}

/**
 * The language a visitor is answered in, for the same paths outside the
 * engine, by the engine's own rule (decideResponseLanguage): what the visitor
 * writes in, else what their widget shows, else the workspace's.
 *
 * `visitorTexts` are the visitor's messages, oldest first. The last one that
 * says its language decides, as in the engine (writtenLocale). `sure` is false
 * when the language is a fallback.
 */
export async function visitorReplyLocale(
  config: ServerConfig,
  workspaceId: string,
  visitorTexts: readonly string[],
  allowList: readonly string[],
  conversationId?: string | null,
): Promise<{ locale: string; sure: boolean }> {
  const written = writtenLocale([...visitorTexts].reverse(), allowList);
  if (written) return { locale: written, sure: true };
  if (allowList.length === 1) return { locale: allowList[0], sure: false };
  const [{ data }, shown] = await Promise.all([
    getServiceClient(config)
      .from('workspaces')
      .select('widget_locale, default_locale')
      .eq('id', workspaceId)
      .maybeSingle(),
    conversationShownLocale(config, workspaceId, conversationId, allowList),
  ]);
  const ws = (data || {}) as { widget_locale?: string | null; default_locale?: string | null };
  const { responseLanguage } = decideResponseLanguage({
    visitorText: '', shownLocale: shown, widgetLocale: ws.widget_locale, workspaceLocale: ws.default_locale, allowedLocales: [...allowList],
  });
  return { locale: responseLanguage, sure: false };
}

/**
 * The language a visitor who opens a conversation with this message is
 * answered in, for the test tools: the workspace's default when it pins it,
 * else visitorReplyLocale's.
 */
export async function firstMessageReplyLocale(
  config: ServerConfig,
  workspaceId: string,
  settings: { instructions?: unknown; allowed_locales?: readonly string[] | null },
  message: string,
): Promise<string> {
  const allowList = visitorAllowList(settings.allowed_locales, await getPlatformAllowedLocales(config));
  return await workspaceLocaleBeyondRegion(config, workspaceId)
    || await workspaceDefaultReplyLocale(config, workspaceId, settings, allowList)
    || (await visitorReplyLocale(config, workspaceId, [message], allowList)).locale;
}
