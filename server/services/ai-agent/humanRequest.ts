/**
 * AI Agent — canonical explicit human-request resolver (P0 handoff hardening).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Transferring a visitor to a human is a state-changing, high-impact action.
 * Before this module three independent, weak signals could each authorize it
 * on their own:
 *
 *   1. `runtimePolicy.isHumanRequest()` — raw `text.includes(keyword)` over
 *      owner-configured `handoff_keywords`. Generic nouns such as "پشتیبان",
 *      "agent" or "insan" are commonly stored there, so ANY sentence that
 *      merely mentioned support ("پشتیبانی شما چطور کار می‌کنه؟") was handed
 *      to a human.
 *   2. `humanRequestFromTopics` — the deterministic topic classifier picking
 *      the `human-request` topic as top topic, including via loose example
 *      containment.
 *   3. Message triggers / workflows / routing rules bound to `human_request`.
 *
 * The invariant this module enforces:
 *
 *      topic evidence alone  ≠  authority to transfer to a human
 *
 * Topic and configured-keyword evidence are SUPPORTING signals. An actual
 * transfer requires explicit transfer INTENT — a human noun combined with a
 * connect/talk-to verb, an explicit bot rejection, or an owner-configured
 * full phrase that itself expresses that intent.
 *
 * Deterministic, no LLM, no IO.
 */
import { lowerCaseText } from '../../lib/lowerCase.js';
import { asciiDigits } from '../../../shared/asciiDigits.js';
import { cutText } from '../../../shared/cutText.js';
import { personRequest } from '../../../shared/aiHumanRequestPhrases.js';
import type { TurnUnderstanding } from '../../../shared/answerLanguage.js';

export type HumanRequestReason =
  | 'explicit_phrase'
  | 'configured_phrase'
  | 'ai_rejection'
  | 'topic_support'
  | 'none';

export interface HumanRequestSignal {
  /** True ⇒ the runtime is authorized to hand this conversation to a human. */
  explicit: boolean;
  /** 0..1 — strength of the evidence. Supporting-only signals stay < 0.5. */
  confidence: number;
  reason: HumanRequestReason;
  matchedPhrase?: string | null;
  /** Non-authoritative evidence, kept for observability. */
  supporting: {
    topicHumanRequest: boolean;
    genericKeywordMention: string | null;
  };
}

export const NO_HUMAN_REQUEST: HumanRequestSignal = {
  explicit: false,
  confidence: 0,
  reason: 'none',
  matchedPhrase: null,
  supporting: { topicHumanRequest: false, genericKeywordMention: null },
};

/**
 * Shared normalization: Persian ی/ك variants, ZWNJ, diacritics, whitespace.
 * Keeps letters intact so word boundaries stay meaningful. "Want" is written
 * «می‌خوام», «می خوام» and «میخوام»: the prefix is joined here, once, and the
 * patterns below know the joined form only.
 */
export function normalizeForIntent(text: string): string {
  return asciiDigits(lowerCaseText(text))
    .replace(/\u200c/g, ' ')
    .replace(/[\u064B-\u0652]/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(^| )(ن?می) (?=خوا)/g, '$1$2');
}

/**
 * Human nouns / roles. Matched with word-phrase boundaries (see `nounHit`) so
 * an inflected or compound form ("پشتیبانی‌مان", "اپراتورها") never counts as
 * a bare role mention. Mentioning one is NEVER sufficient on its own.
 */
const HUMAN_NOUN_PHRASES = [
  'اپراتور', 'اپراتورها', 'پشتیبان', 'پشتیبانی', 'کارشناس', 'کارشناس فروش',
  'انسان', 'ادم', 'آدم', 'همکار', 'نماینده', 'ادم واقعی', 'آدم واقعی',
  'انسان واقعی', 'نیروی انسانی',
  // Turkish is agglutinative: the common case-inflected forms are listed so
  // boundary-aware matching still recognises the role.
  'temsilci', 'temsilciye', 'temsilciyle', 'temsilcisi', 'temsilcisiyle',
  'yetkili', 'yetkiliye', 'yetkiliyle', 'insan', 'insana', 'insanla',
  'operator', 'operatore', 'operatöre', 'operatörle', 'operatör', 'canli destek', 'canlı destek',
  'musteri temsilcisi', 'müşteri temsilcisi', 'gercek bir insan', 'gerçek bir insan',
  'human', 'humans', 'agent', 'agents', 'operator', 'operators', 'representative',
  'real person', 'real human', 'actual human', 'someone real', 'someone', 'somebody',
  'live support', 'live agent', 'support person', 'support agent', 'person',
];

/**
 * Boundary-aware human-noun detection. Returns the longest matched phrase so
 * callers can subtract it from the message when testing "bare request" shape.
 */
export function matchHumanNoun(norm: string): string | null {
  let best: string | null = null;
  for (const raw of HUMAN_NOUN_PHRASES) {
    const p = normalizeForIntent(raw);
    if (!p || !phraseHit(norm, p)) continue;
    if (!best || p.length > best.length) best = p;
  }
  return best;
}

/** "A real person" style nouns: on their own a strong owner-configured phrase. */
const STRONG_HUMAN_NOUN =
  /(ادم واقعی|آدم واقعی|انسان واقعی|یک انسان|نیروی انسانی|gercek bir insan|gerçek bir insan|real person|real human|actual human|live agent|canli destek|canlı destek)/u;

/**
 * Requests to be put through to a person, on normalized text. The verb and
 * the person belong together («به اپراتور وصل کن», "talk to a human",
 * "temsilciye bağla"); a verb and a role somewhere in one message are no
 * request ("I need a refund, someone charged me", «از انتقال فایل پشتیبانی
 * می‌کند؟»).
 */
const REQUEST_PATTERNS: RegExp[] = (() => {
  const upTo = (n: number) => `(?:\\S+ ){0,${n}}`;

  // Persian. The visitor is the one who is connected or talks: «وصل کنم»
  // (I connect something) and «صحبت کنند» (they talk) are no requests.
  const person = '(?:(?:یک|یه|یکی از|(?:یک|یه) نفر از) )?(?:(?:اپراتور|پشتیبان|پشتیبانی|کارشناس|انسان|ادم|آدم|همکار|نماینده)(?:ها|ا|ان)?(?:تون|تان)?|نیروی انسانی|(?:یک|یه) نفر)';
  const connect = '(?:(?:وصل|متصل|منتقل)م? (?:می ?|ب)?(?:کن|کنی|کنید|کنین|شم|شوم)|(?:انتقال|پاس|ارجاع) (?:بده|بدید|بدین|بدهید)|(?:رد|برقرار) کن(?:ید|ین)?)';
  const talk = '(?:(?:صحبت|گفتگو|گفت و گو|چت) ب?کن(?:م|یم)|حرف بزن(?:م|یم)|تماس بگیر(?:م|یم)|ارتباط (?:(?:بگیر|برقرار کن|داشته باش|باش)(?:م|یم)))';
  const callMe = '(?:تماس بگیر|زنگ بزن)';

  // Turkish, with or without its dotted letters.
  const kisi = '(?:temsilci|yetkili|insan|operat[oö]r|canl[iı] destek?|m[uü][sş]teri hizmet)';
  const kisiyle = `(?:${kisi}\\S*|biri(?:si)?yle)`;
  const gorus = '(?:g[oö]r[uü][sş]|konu[sş])';

  // English.
  const role = '(?:(?:real|live|actual|human|support|customer|service|sales) ){0,4}(?:human|human being|agent|operator|representative|rep|person)';
  const anyone = `(?:(?:an?|the|your|some|another|one of (?:your|the)) )?(?:${role}|agents|operators|representatives|humans|someone|somebody|(?:live |customer )?support)`;
  const others = '(?:visitors?|customers?|users?|clients?|people|they|he|she)';

  return [
    `${person} ${upTo(4)}${connect}`,
    `(?:${connect} (?:به |با )?|(?:بده|بدید|بدین) به )${person}`,
    `(?:با ${person} ${upTo(8)}|${person} (?:${upTo(4)}باهاش(?:ون)? |میخوا\\S* )?)${talk}`,
    `${talk} با ${person}`,
    `امکان (?:ارتباط|صحبت|گفتگو|چت) با ${person} (?:هست|وجود دار[دم]|دار[دم]|داره)`,
    `${person} (?:${upTo(3)}(?:با من|با ما|باهام|بهم|به من) ${upTo(2)}(?:${callMe}|صحبت کن|حرف بزن|پیام بد)|${callMe})(?:ه|د|ید|ین|ن|ند|هد|هید)`,

    `(?:(?:${kisi}\\S*|biri(?:si)?n)[ea] ${upTo(2)}|${kisi} )(?:ba[gğ]la|aktar)(?!nt|mak? |mak?$)\\S*`,
    `${kisiyle} ${upTo(4)}${gorus}(?:mek|mak) ist(?:iyor|er)\\S*`,
    `${kisiyle} ${upTo(4)}${gorus}(?:ebilir|abilir) miyi[mz]`,
    `${gorus}(?:mek|mak) ist(?:iyor|er)\\S* ${upTo(3)}${kisiyle}`,
    '(?:canl[iı] destek|ger[cç]ek bir insan) (?:almak )?(?:istiyor(?:um|uz)|isterim)',

    `(?:connect|transfer|put|pass|switch|hand) (?:me|us) ${upTo(2)}(?:to|with) ${anyone}`,
    // Not "can my customers talk to an agent?", a question about the product.
    `(?<!(?:^| )(?:${others} ${upTo(3)}|(?:a|the|this|every) ))(?:talk|speak|chat) ${upTo(5)}(?:to|with) ${anyone}`,
    `${anyone} (?:here |there )?(?:that |who )?(?:i|we) (?:can|could) (?:talk|speak|chat) (?:to|with)`,
    `(?:i|we) (?:want|need|d like|would like) (?:\\S+ )?(?:help|assistance|support|answers?|a reply) from (?:(?:an?|the|your) )?${role}`,
    '(?:i|we) (?:want|need) (?:someone|somebody) to (?:talk|speak|chat) (?:to|with)',
    // "I need an agent", not "I need an agent account".
    `(?:get me ${anyone}|(?:give me|(?:i|we) (?:want|need|d like|would like)) (?:an?|the|your|another) ${role})(?=$| (?:please|now|right|asap|immediately|urgently|instead|here|not|because|thanks)(?: |$)| to (?:talk|speak|chat|help|call)(?: |$))`,
  ].map((source) => new RegExp(`(?:^| )${source}(?= |$)`, 'u'));
})();

/** «آدم واقعی میخوام»: a real person and "want", with only small words in between. */
const WANTS_REAL_PERSON = (() => {
  const real = '(?:(?:ادم|آدم|انسان) واقعی|یک انسان|نیروی انسانی)';
  const want = '(?:میخوا(?:م|یم|هم|هیم|ستم)|میخام|بخواهم|لطفا)';
  const small = '(?:(?:با|به|یک|یه|را|رو|من|لطفا) ){0,2}';
  return new RegExp(`(?:^| )(?:${real} ${small}${want}|${want} ${small}${real})(?= |$)`, 'u');
})();

/** Does the message ask to be put through to a person? */
function asksForPerson(norm: string): boolean {
  return REQUEST_PATTERNS.some((p) => p.test(norm)) || WANTS_REAL_PERSON.test(norm);
}

/**
 * Explicit rejection of the bot / AI. What is refused is the bot itself: «پلن
 * هوش مصنوعی نمی‌خوام», "I don't want to lose my AI credits" and "I don't want
 * the bot to answer billing questions" are about the product.
 */
const AI_REJECTION = (() => {
  const refuse = '(?:نمیخوا(?:م|یم|هم|هیم)|نمیخام)';
  const bot = '(?:ربات\\S*|بات(?:ه|و|تون)?|هوش مصنوعی|ai|bot)';
  const product = '(?:پلن|طرح|اعتبار|بسته|اشتراک|هزینه|پول|قابلیت|امکان|افزونه|تنظیم|مدل|توکن|مشتری|کاربر|تلگرام|بله|اینستا|واتس|خاموش|حذف|غیر ?فعال|قطع)\\S*';

  // "don't" reads "don t" here.
  const refuseEn = '(?:i|we) (?:do not|don t|dont) want';
  const withBot = '(?:(?:to )?(?:talk|speak|chat|deal)(?:ing)? (?:to|with)|to use|(?:\\S+ )?(?:answers?|repl(?:y|ies)|help|support) (?:from|by))';
  const botEn = '(?:(?:an?|the|this|that|your|any|some|stupid|dumb|useless|automated|ai) ){0,4}(?:bots?|chatbots?|robots?|ai)';
  const productEn = '(?:to (?!(?:answer|help|(?:reply|respond|talk) to) (?:me|us)(?: |$))|credit|plan|model|feature|token|setting|subscription|package|add ?on|agent|assistant|integration|function|option|widget)';

  return new RegExp(`(?:^| )(?:${[
    `${refuse} (?:(?!${product} )\\S+ ){0,5}${bot}(?! (?:را |رو )?${product})`,
    `(?<!${product} )${bot} (?:(?!${product} )\\S+ ){0,5}(?:${refuse}|بس است|بسه|کافیه)`,
    '(?:bot|robot|yapay zeka)\\S* (?:(?:ile|la|le|yla) )?(?:konu[sş]mak )?istemiyorum',
    `${refuseEn} (?:${withBot} )?${botEn}(?! ${productEn})`,
    'stop the bot|no more bots?',
  ].join('|')})(?= |$)`, 'u');
})();

/** Bare "operator please" style messages. */
const BARE_REQUEST_MAX_TOKENS = 4;

/**
 * Polite / request filler allowed to surround a bare human-role request.
 * Anything outside this closed set (a verb, an adjective, a question word,
 * a time expression …) means the message is a sentence ABOUT the role, not a
 * request FOR it — e.g. "اپراتور آنلاین دارید؟", "operator working today?".
 * This is a whitelist of request shape, not a blacklist of question words.
 */
const REQUEST_FILLER = new Set([
  // fa
  'لطفا', 'لطفن', 'خواهشا', 'میخوام', 'میخوایم', 'میخام', 'میخواهم', 'میخواستم', 'بده', 'بدید',
  'واقعی', 'انسانی',
  'یک', 'یه', 'با', 'به', 'من', 'منو', 'مرا', 'سلام', 'ممنون', 'مرسی',
  // tr
  'lutfen', 'lütfen', 'istiyorum', 'rica', 'ederim', 'bir', 'ben', 'merhaba',
  'tesekkurler', 'teşekkürler',
  // en
  'please', 'plz', 'kindly', 'thanks', 'thank', 'you', 'hi', 'hello',
  'i', 'want', 'need', 'a', 'an', 'the', 'to', 'me', 'my', 'now',
]);

/** Words that make a bare role a request for contact: «ارتباط با اپراتور», «اتصال به پشتیبان». */
const CONTACT_WORDS = new Set(['ارتباط', 'اتصال', 'وصل', 'شدن', 'انتقال', 'صحبت', 'گفتگو', 'چت']);

/** Raw-text question punctuation (normalization strips it, so test raw). */
const QUESTION_PUNCT = /[?？؟]/u;

function tokenCount(norm: string): number {
  return norm ? norm.split(' ').filter(Boolean).length : 0;
}

/** Word/phrase-boundary aware containment on already-normalized strings. */
export function phraseHit(textNorm: string, phraseNorm: string): boolean {
  if (!phraseNorm) return false;
  const escaped = phraseNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // \p{L}\p{N} boundaries work for Persian/Turkish where \b does not.
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`, 'u');
  return re.test(textNorm);
}

/**
 * "Bare human-role request" shape: the ENTIRE message is the human role plus
 * polite/request filler ("اپراتور", "اپراتور لطفا", "agent please",
 * "temsilci lütfen"). Any other token, or question punctuation in the raw
 * text, disqualifies it — a short sentence that merely contains a human noun
 * is informational, never an explicit transfer request.
 */
export function isBareHumanRoleRequest(rawText: string, norm: string, noun: string | null): boolean {
  if (!noun) return false;
  if (QUESTION_PUNCT.test(String(rawText || ''))) return false;
  if (tokenCount(norm) > BARE_REQUEST_MAX_TOKENS) return false;
  const nounTokens = noun.split(' ').filter(Boolean);
  const rest = norm.split(' ').filter(Boolean);
  // Remove one occurrence of the matched noun phrase.
  for (const t of nounTokens) {
    const i = rest.indexOf(t);
    if (i >= 0) rest.splice(i, 1);
  }
  return rest.every((t) => REQUEST_FILLER.has(t) || CONTACT_WORDS.has(t));
}

/**
 * An owner-configured handoff keyword is a STRONG signal only when the phrase
 * itself expresses human-request semantics: transfer/talk intent combined
 * with a human role, an explicit AI rejection, or a strong "real person"
 * noun. Length alone never makes a phrase strong — a descriptive sentence
 * configured by the owner stays supporting evidence.
 */
export function classifyConfiguredKeyword(keyword: string): 'strong' | 'supporting' | 'ignored' {
  const norm = normalizeForIntent(keyword);
  if (!norm || norm.length < 3) return 'ignored';
  if (AI_REJECTION.test(norm)) return 'strong';
  if (STRONG_HUMAN_NOUN.test(norm)) return 'strong';
  if (asksForPerson(norm)) return 'strong';
  const contact = norm.split(' ').some((t) => CONTACT_WORDS.has(t));
  if (contact && isBareHumanRoleRequest(keyword, norm, matchHumanNoun(norm))) return 'strong';
  return 'supporting';
}


export interface ResolveHumanRequestInput {
  text: string;
  /** `ai_agent_settings.handoff_keywords` — kept for compatibility. */
  configuredKeywords?: string[] | null;
  /** Deterministic topic classifier said `human-request`. Supporting only. */
  topicHumanRequest?: boolean;
  /** Owner switch — when false nothing here can authorize a handoff. */
  handoffOnHumanRequest?: boolean;
}

/**
 * The single source of truth for "did the visitor explicitly ask for a
 * human right now?".
 */
export function resolveHumanRequestSignal(input: ResolveHumanRequestInput): HumanRequestSignal {
  const norm = normalizeForIntent(input.text);
  const supporting = {
    topicHumanRequest: !!input.topicHumanRequest,
    genericKeywordMention: null as string | null,
  };
  if (!norm) return { ...NO_HUMAN_REQUEST, supporting };

  // 1. Explicit bot rejection ("دیگه نمیخوام با ربات حرف بزنم").
  if (AI_REJECTION.test(norm)) {
    return {
      explicit: true, confidence: 0.9, reason: 'ai_rejection',
      matchedPhrase: cutText(input.text.trim(), 160), supporting,
    };
  }

  // 2. The visitor asks to be put through ("منو به اپراتور وصل کن"), or for
  //    a real person ("آدم واقعی میخوام" / "I want a real person").
  if (asksForPerson(norm)) {
    return {
      explicit: true, confidence: 0.95, reason: 'explicit_phrase',
      matchedPhrase: cutText(input.text.trim(), 160), supporting,
    };
  }

  // 3. Bare request: the whole message is essentially the noun ("اپراتور لطفا").
  if (isBareHumanRoleRequest(input.text, norm, matchHumanNoun(norm))) {
    return {
      explicit: true, confidence: 0.75, reason: 'explicit_phrase',
      matchedPhrase: cutText(input.text.trim(), 160), supporting,
    };
  }

  // 4. Owner-configured phrases. Strong phrases authorize; generic nouns are
  //    recorded as supporting evidence only.
  for (const kw of input.configuredKeywords || []) {
    const kwNorm = normalizeForIntent(kw);
    if (!kwNorm || !phraseHit(norm, kwNorm)) continue;
    const cls = classifyConfiguredKeyword(kw);
    if (cls === 'strong') {
      return {
        explicit: true, confidence: 0.85, reason: 'configured_phrase',
        matchedPhrase: kw, supporting,
      };
    }
    if (cls === 'supporting' && !supporting.genericKeywordMention) {
      supporting.genericKeywordMention = kw;
    }
  }

  // 5. Topic support only — never authoritative by itself.
  if (supporting.topicHumanRequest) {
    return {
      explicit: false, confidence: 0.35, reason: 'topic_support',
      matchedPhrase: null, supporting,
    };
  }

  return { ...NO_HUMAN_REQUEST, supporting };
}

/**
 * Convenience wrapper used by the runtime policy. Honors the owner switch.
 */
export function isExplicitHumanRequest(input: ResolveHumanRequestInput): boolean {
  if (input.handoffOnHumanRequest === false) return false;
  return resolveHumanRequestSignal(input).explicit;
}

/**
 * How a model puts a request into English beside what a visitor writes in it
 * ("Can I speak to an employee?", "I would like to be put in touch with an
 * advisor"). Read in its rendering only, and only when it did not say itself
 * whether a person was asked for.
 */
const RENDERED_REQUEST = (() => {
  const role = '(?:employees?|staff|staff member|member of (?:the |your )?(?:staff|team)|team member|advis[eo]rs?|consultants?|attendants?|managers?|colleagues?|specialists?|experts?|sales ?person|human(?: being)?|person|people|someone|somebody|agent|operator|representative|customer (?:service|support|care)|(?:the |your )(?:team|support|staff))';
  const a = '(?:(?:an?|the|your|one of your|some|another|real|human|actual|live|support|service|sales|customer) ){0,3}';
  return new RegExp(`(?:^| )(?:${[
    `(?:talk|speak|chat|get in touch|be put in touch|put (?:me|us) in touch|be in contact|put (?:me|us) (?:through|in contact)|be (?:put through|connected|transferred|passed)|connect (?:me|us)|transfer (?:me|us)|connection|contact) (?:directly |please )?(?:to|with) ${a}${role}`,
    `(?:contact|reach|call|get) ${a}${role}`,
    `(?:i|we) (?:want|need|would like|d like|prefer) ${a}${role}(?=$| (?:please|now|not|instead|to))`,
    `(?:can|could|would) ${a}${role} (?:please )?(?:help|assist|answer|call|contact) (?:me|us)`,
    '(?:i|we) (?:want|need|would like|d like) human (?:help|support|assistance|attention|service)',
    `is there ${a}${role}(?: here| available| online| there)?$`,
  ].join('|')})(?= |$)|^(?:please )?${a}${role}(?: please)?$`, 'u');
})();
/** "Can my customers …", "… with my team in the app". */
const RENDERED_OTHERS = /(?:^| )(?:(?:my|our)(?: \S+)? (?:team|staff|colleagues?|co ?workers?|employees|agents|operators|people)|visitors?|customers|users?|clients?|they|he|she)(?= |$)/u;

/**
 * The same question while the AI answers in more than the region's languages:
 * asked of the message as it was written, then of the model that read it
 * (understand.ts), whose word counts before any list: "can I chat with my team
 * in the app?" has the words of a request and is none. Where no model read it,
 * or it did not say, the common ways to ask for a person in every visitor
 * language decide, so that a visitor reaches the team when that call failed
 * too. The evidence kept is the visitor's own words, never the English.
 */
export function resolveHumanRequestInAnyLanguage(input: ResolveHumanRequestInput & { understood?: TurnUnderstanding | null }): HumanRequestSignal {
  const { understood: reading, ...asWritten } = input;
  const written = resolveHumanRequestSignal(asWritten);
  if (written.explicit) return written;
  const matchedPhrase = cutText(input.text.trim(), 160);
  const asked = (): HumanRequestSignal => ({ explicit: true, confidence: 0.85, reason: 'explicit_phrase', matchedPhrase, supporting: written.supporting });
  if (reading?.wantsPerson) return asked();
  const english = reading?.english ?? null;
  const understood = english ? resolveHumanRequestSignal({ ...asWritten, text: english }) : null;
  if (understood?.explicit) {
    return { ...understood, matchedPhrase: understood.reason === 'configured_phrase' ? understood.matchedPhrase : matchedPhrase };
  }
  if (reading?.wantsPerson === undefined) {
    const norm = english ? normalizeForIntent(english) : '';
    if (norm && RENDERED_REQUEST.test(norm) && !RENDERED_OTHERS.test(norm) && !/(?:^| )(?:don t|do not|not|no) (?:want|need)(?= |$)/u.test(norm)) return asked();
    if (personRequest(input.text)) return asked();
  }
  return understood?.supporting.genericKeywordMention && !written.supporting.genericKeywordMention ? understood : written;
}
