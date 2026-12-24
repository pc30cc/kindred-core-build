/**
 * The language a conversation is answered in, for ranking canned responses
 * (finding I-14). It used to be the operator's panel language, so on RESPOK an
 * operator with an English panel answering a Turkish widget saw the English
 * replies first.
 *
 * In order, as the AI agent decides its reply language (visitor first,
 * server/services/ai-agent/language.ts):
 *   1. the language the visitor writes in (their latest message that says it);
 *   2. the widget's language (`workspaces.widget_locale`), unless automatic;
 *   3. the workspace's language (`default_locale`);
 *   4. the operator's own language.
 * Only the languages a canned response can have (en, fa, tr) count.
 */
import type { CannedLocale } from '@/lib/canned-responses-api';
import { readLatinLanguage } from '../../shared/latinLanguage';

const LOCALES: readonly CannedLocale[] = ['en', 'fa', 'tr'];

/** Words in the Perso-Arabic script (Persian and Arabic share it; fa is the only such reply language). */
const ARABIC_SCRIPT_WORD = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF\u200c]{2,}/g;

/** A reply language tag ('fa-IR' → 'fa'), or null when none of the three. */
export function replyLocaleOf(tag: string | null | undefined): CannedLocale | null {
  const base = String(tag ?? '').trim().toLowerCase().split(/[-_]/)[0] as CannedLocale;
  return LOCALES.includes(base) ? base : null;
}

/**
 * The language of a visitor's text, or null when it does not say it ("ok",
 * digits, a name): the AI agent's rule (shared/latinLanguage.ts).
 */
export function detectReplyLocale(text: string | null | undefined): CannedLocale | null {
  const s = String(text ?? '');
  const arabic = s.match(ARABIC_SCRIPT_WORD)?.length ?? 0;
  const latin = readLatinLanguage(s);
  if (arabic > 0 && arabic >= latin.turkish + latin.english + latin.other) return 'fa';
  // Another Latin language (German, French) is answered in English.
  return latin.language === 'unknown' ? null : latin.language === 'other' ? 'en' : latin.language;
}

export interface ReplyLocaleSources {
  /** The visitor's messages, newest first (only the latest few are read). */
  visitorTexts?: ReadonlyArray<string | null | undefined>;
  widgetLocale?: string | null;
  workspaceLocale?: string | null;
  operatorLocale: CannedLocale;
}

/** How many of the visitor's latest messages are read. */
const VISITOR_TEXTS_READ = 5;

export function conversationReplyLocale(src: ReplyLocaleSources): CannedLocale {
  const texts = (src.visitorTexts ?? []).filter((x): x is string => typeof x === 'string' && !!x.trim());
  const fromVisitor = texts.slice(0, VISITOR_TEXTS_READ).map(detectReplyLocale).find(Boolean);
  return fromVisitor
    ?? replyLocaleOf(src.widgetLocale)
    ?? replyLocaleOf(src.workspaceLocale)
    ?? src.operatorLocale;
}
