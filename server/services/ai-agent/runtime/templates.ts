/**
 * AI Agent — C2 localized templates for runtime actions.
 * The texts are shared/aiFixedLines.ts and the visitor packs. None of them says how soon the team
 * answers (guard: src/test/widget/noUnmeasuredPromise.test.ts).
 */
import type { AiFixedLineKey } from '../../../../shared/aiFixedLines.js';
import type { ServerConfig } from '../../../config.js';
import { aiFixedLine, everyAiFixedLine } from '../fixedLines.js';
import { beyondRules, ownWords, publishedAiText, type OwnerAiSettings } from '../ownerText.js';

export type TemplateKey =
  | 'greeting'
  | 'handoff'
  | 'no_answer_handoff'
  | 'pricing_safe_guidance'
  | 'trigger_fallback'
  | 'off_topic_decline';

const LINE: Record<TemplateKey, AiFixedLineKey> = {
  greeting: 'greeting',
  handoff: 'handoff',
  no_answer_handoff: 'handoffForAnswer',
  pricing_safe_guidance: 'pricing',
  trigger_fallback: 'triggerGreeting',
  off_topic_decline: 'offTopic',
};

export function pickTemplate(key: TemplateKey, locale: string | undefined): string {
  return aiFixedLine(LINE[key], locale);
}

/**
 * Handoff acknowledgement — the "connecting you to a human now" message.
 * Prefers the workspace owner's own per-locale text (AI Agent settings,
 * mirrors intro_message_localized) and only falls back to the built-in
 * template when nothing has been configured for this locale. Never another
 * language's text (the owner's English for a Persian visitor): the
 * built-in line is in theirs. Only a language the built-in lines lack
 * takes the owner's English first. A visitor language beyond English,
 * Persian and Turkish has a built-in line of its own (fixedLines.ts).
 */
export function pickHandoffAckMessage(
  settings: { handoff_message_localized?: Record<string, string> | null } | null | undefined,
  locale: string | undefined,
): string {
  const own = settings?.handoff_message_localized || {};
  if (beyondRules(locale)) return ownWords(own, locale as string) ?? pickTemplate('handoff', locale);
  const l = (locale || 'en').toLowerCase();
  const base = l.split('-')[0];
  const candidates = base === 'fa' || base === 'tr' || base === 'en' ? [l, base] : [l, base, 'en'];
  for (const c of candidates) {
    const configured = own[c];
    if (typeof configured === 'string' && configured.trim()) return configured.trim();
  }
  return pickTemplate('handoff', locale);
}

/** The same, the built-in line only after the translation the owner published. */
export async function handoffAckMessage(
  config: ServerConfig,
  settings: OwnerAiSettings,
  locale: string | undefined,
): Promise<string> {
  const line = pickHandoffAckMessage(settings, locale);
  if (line !== pickTemplate('handoff', locale)) return line;
  return await publishedAiText(config, settings, 'handoff', locale || 'en') ?? line;
}

/**
 * Handoff acknowledgement when the human team is offline. Never promises a
 * callback/follow-up contact the workspace has no way to make — the copy
 * only says "we'll reach out" when the workspace actually collects email
 * or phone in pre-chat; otherwise it points the visitor back to this chat.
 */
export function pickHandoffOfflineMessage(
  locale: string | undefined,
  hasContactCapability: boolean,
): string {
  return aiFixedLine(hasContactCapability ? 'offlineContact' : 'offlineNoContact', locale);
}

/** Read on the first message, not with the module: it opens every language's pack. */
let offlineTexts: ReadonlySet<string> | undefined;

/** Whether a message is one of those: it tells the visitor that nobody of the team is online. */
export function isHandoffOfflineMessage(body: string): boolean {
  offlineTexts ??= new Set([...everyAiFixedLine('offlineContact'), ...everyAiFixedLine('offlineNoContact')]);
  return offlineTexts.has(body.trim());
}

/**
 * Never promise a callback the workspace has no way to make (spec: don't
 * say "we'll call you" if pre-chat collects no email/phone). Contact
 * capability exists only when the workspace's pre-chat policy actually
 * asks for email, or requires phone. `ask_email` defaults to true when
 * unset (matches getPrechatSettings' own default in widgetIdentity.ts),
 * so `null`/`undefined` reads as "still asking".
 */
export function hasOfflineContactCapability(
  prechat: { ask_email?: boolean | null; ask_phone?: boolean | null } | null | undefined,
): boolean {
  if (!prechat) return true;
  return prechat.ask_email !== false || prechat.ask_phone === true;
}

/**
 * Pick a localized message from a translations map, with visitor language
 * preference and fallback to en, then any first available value.
 */
export function pickLocalizedMessage(
  source: { message?: string; template?: string; translations?: Record<string, string> } | null | undefined,
  locale: string | undefined,
): string | null {
  if (!source) return null;
  const t = source.translations || {};
  const l = (locale || 'en').toLowerCase();
  const candidates = [l, l.split('-')[0], 'en'];
  for (const c of candidates) {
    if (t[c]) return t[c];
  }
  if (typeof source.message === 'string' && source.message.trim()) return source.message;
  if (typeof source.template === 'string' && source.template.trim()) return source.template;
  const first = Object.values(t).find((v) => typeof v === 'string' && v.trim());
  return first || null;
}