/**
 * AI Agent — Phase 2.7: bounded conflicting-source detection.
 *
 * NOT a general fact-checking engine. It only compares deterministic,
 * high-impact numeric business facts that appear in retrieved sources:
 *   - money amounts attached to the same plan/topic (pricing)
 *   - policy windows expressed in days (refund / trial / cancellation)
 *
 * When two DIFFERENT sources state different values for the same field, a
 * conflict is reported so the strategy layer can lower confidence instead of
 * confidently repeating one arbitrary value.
 */

export type ConflictField = 'price' | 'policy_days';

export interface ConflictSourceLike {
  id: string;
  title?: string | null;
  content?: string | null;
  excerpt?: string | null;
}

export interface DetectedConflict {
  field: ConflictField;
  /** Recognised entity/field scope the values were compared within. */
  entity: string;
  values: string[];
  sourceIds: string[];
}

export interface ConflictResult {
  conflictDetected: boolean;
  conflicts: DetectedConflict[];
}

/**
 * Persian text is read as English and Turkish are: its digits first become
 * ASCII ones (see textOf), and a word ends where a letter of any script ends,
 * which `\b` (ASCII only) does not know. U+200C is the half-space of «حرفه‌ای».
 */
const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';
const word = (words: string): RegExp => new RegExp(`${START}(?:${words})${END}`, 'iu');

/** "1,500", "۱٬۵۰۰٬۰۰۰", "1.500,50" (groups of three digits), else "1500" or "49.99". */
const GROUPED = '[1-9]\\d{0,2}(?:[.,٬،/]\\d{3})+';
const NUMBER = `(?:${GROUPED}(?:[.,٫]\\d{1,2})?|\\d+(?:[.,٫]\\d+)?)(?!\\d)`;
const GROUPED_RE = new RegExp(`^(${GROUPED})(?:[.,٫](\\d{1,2}))?$`);

/** What an amount is in. Toman and Rial are one currency: ten Rial to the Toman. */
const CURRENCIES: Array<{ key: string; re: RegExp }> = [
  { key: 'usd', re: /^(?:\$|usd|dollars?|dolar|دلار)$/iu },
  { key: 'eur', re: /^(?:€|eur|euros?|avro|یورو)$/iu },
  { key: 'gbp', re: /^(?:£|gbp)$/iu },
  { key: 'try', re: /^(?:₺|tl|lira|لیر|لیره)$/iu },
  { key: 'toman', re: /^(?:toman|تومان|تومن)$/iu },
  { key: 'rial', re: /^(?:rial|ریال)$/iu },
];
const MONEY_RE = new RegExp(
  `([$€£₺])\\s?(${NUMBER})`
  + `|(?<![\\p{L}\\p{N}]|\\d[.,٬،٫/])(${NUMBER})[\\s\\u200c]{0,2}`
  + `(usd|dollars?|dolar|eur|euros?|avro|gbp|tl|lira|toman|rial|دلار|یورو|لیره?|تومان|تومن|ریال)${END}`,
  'giu',
);
/** Calendar days: «روز کاری» (working days) is another measure. */
const DAYS_RE = new RegExp(
  `(?<![\\p{L}\\p{N}]|\\d[.,٫/])\\d{1,3}[\\s\\u200c-]{0,3}(?:days?|gün(?:lük)?|روزه?)${END}(?![\\s\\u200c]*کاری)`,
  'giu',
);
/** Where a sentence ends (the dot of "1.500" is none). */
const SENTENCE_END = /[.!?؟؛;](?=\s)|\n/;

/**
 * A plan's Persian name is an everyday word too («دوربین حرفه‌ای»), so it is a
 * plan's only after a word for one: «پلن حرفه‌ای».
 */
const FA_PLAN = '(?:پلن|طرح|بسته|اشتراک|پکیج|نسخه)(?:\\u0654|[\\s\\u200c]?ی)?[\\s\\u200c«"]+';
const FA_GAP = '[\\s\\u200c]?';

interface Label {
  /** Null: the number is of something that is not compared. */
  key: string | null;
  re: RegExp;
  /** Counts only in front of the number. */
  before?: boolean;
  /** Said anywhere of the number itself (saidOf), it decides, whatever label stands nearer. */
  decides?: boolean;
}

/** Recognised plan/product identities used to scope price comparisons. */
const PLAN_NAMES: Label[] = [
  { key: 'free', re: word(`free|ücretsiz|${FA_PLAN}رایگان`) },
  { key: 'starter', re: word(`starter|basic|başlangıç\\s+(?:paket|plan)\\p{L}*|${FA_PLAN}(?:شروع|استارتر|پایه)`) },
  { key: 'startup', re: word(`${FA_PLAN}استارت${FA_GAP}[آا]پ`) },
  { key: 'pro', re: word(`pro|professional|profesyonel\\s+(?:paket|plan)\\p{L}*|${FA_PLAN}حرفه${FA_GAP}ای`) },
  { key: 'business', re: word(`business|team|${FA_PLAN}(?:کسب${FA_GAP}و${FA_GAP}کار|تجاری)`) },
  { key: 'growth', re: word('growth|plus|premium') },
  { key: 'enterprise', re: word(`enterprise|kurumsal|${FA_PLAN}سازمانی`) },
  // Any other plan: its amounts are its own, not the next recognised plan's.
  { key: null, re: word(`${FA_PLAN}\\p{L}+(?:\\u200c\\p{L}+)*`) },
];

/** What a price is paid for: a month's is not compared with a year's, one for several months with none. */
const PERIODS: Label[] = [
  { key: 'months', re: word('(?:[2-9]|1\\d|دو|سه|شش|نه)[\\s\\u200c-]?(?:months?|aylık|ماهه?)') },
  { key: 'year', re: word('years?|yearly|annual(?:ly)?|yr|yıl|yıllık|سال|سالی|سالانه|سالیانه|ساله|یکساله') },
  { key: 'month', re: word('months?|monthly|mo|ay|aylık|ماه|ماهی|ماهانه|ماهیانه|ماهه') },
];

/** Recognised policy-duration categories. */
const POLICY_CATEGORIES: Label[] = [
  { key: 'refund', re: /\b(refund|refunds|return|returns|money[- ]back)\b|بازگشت|مرجوع|[iİ]ade/i },
  { key: 'trial', re: /\b(trial|free trial|evaluation)\b|آزمایشی|deneme/i },
  { key: 'cancellation', re: /\b(cancel|cancellation|terminate|termination)\b|لغو|[iİ]ptal/i },
  // «ارسال ۳ روزه» beside a refund's days is not a refund's; "14 days after
  // delivery" is.
  { key: null, before: true, re: /\b(ship|ships|shipped|shipping|deliver|delivers|delivered|delivery|warranty)\b|ارسال|تحویل|گارانتی|kargo|teslim|garanti/i },
  // How long the money takes to arrive is not how long a return is possible:
  // «مبلغ ظرف ۳ روز بازگشت داده می‌شود», «ظرف ۳ روز به حساب شما واریز می‌شود».
  { key: null, decides: true, before: true, re: /مبلغ|tutar[ıi]/i },
  {
    key: null,
    decides: true,
    re: new RegExp([
      '\\b(?:is|are|be|been|gets?) (?:\\w+ )?(?:paid|credited|deposited|processed|transferred)\\b',
      '\\b(?:in|to|into|on) your (?:\\w+ ){0,2}(?:account|card)\\b',
      'واریز|به (?:حساب|کارت)',
      '(?:وجه|پول|هزینه).*(?:انجام|صورت|پرداخت|پس داده|بازگشت داده|بازگردانده|برگردانده|برگشت داده) ?(?:می|خواهد)',
      'yatır|hesab(?:ın|a)|kart(?:ın|a)',
      '(?:ücret|para|bedel).*(?:iade edil(?:ir|ecek)|öden(?:ir|ecek))',
    ].join('|'), 'is'),
  },
];

/** Characters of context scanned on each side of a number for its label. */
const WINDOW = 80;
/** The same, for the period of a price. */
const PERIOD_WINDOW = 30;

interface LabelledValue {
  entity: string;
  /** Values are compared within an entity and a unit (a price's currency and period). */
  unit: string;
  value: string;
}

/** What is said of the number itself: its sentence, up to the other day counts in it. */
function saidOf(text: string, index: number, end: number): { before: string; whole: string } {
  const ends = new RegExp(`${SENTENCE_END.source}|${DAYS_RE.source}`, 'iu');
  const before = text.slice(Math.max(0, index - WINDOW), index).split(ends).pop() ?? '';
  const after = text.slice(end, end + WINDOW).split(ends)[0];
  return { before, whole: before + text.slice(index, end) + after };
}

/**
 * The label nearest to the number that starts at `index` and ends at `end`.
 * One as near on each side («پلن الف ۱۰۰ پلن ب»): the one in the number's own
 * line and sentence, and when that does not tell either, undefined.
 */
function labelFor(
  text: string,
  index: number,
  end: number,
  labels: Label[],
  reach: number = WINDOW,
): string | null | undefined {
  if (labels.some((l) => l.decides)) {
    const said = saidOf(text, index, end);
    const decisive = labels.find((l) => l.decides && l.re.test(l.before ? said.before : said.whole));
    if (decisive) return decisive.key;
  }
  const start = Math.max(0, index - reach);
  const window = text.slice(start, end + reach);
  type Near = { key: string | null; distance: number; between: string };
  let left: Near | null = null;
  let right: Near | null = null;
  for (const l of labels) {
    if (l.decides) continue;
    for (const m of window.matchAll(new RegExp(l.re.source, `${l.re.flags}g`))) {
      const from = start + m.index;
      if (l.before && from > index) break;
      if (from >= end) {
        const distance = from - end;
        if (!right || distance < right.distance) right = { key: l.key, distance, between: text.slice(end, from) };
      } else {
        const to = from + m[0].length;
        const distance = Math.max(0, index - to);
        if (!left || distance < left.distance) left = { key: l.key, distance, between: text.slice(to, index) };
      }
    }
  }
  if (!left || !right) return (left ?? right)?.key ?? null;
  if (left.distance !== right.distance) return (left.distance < right.distance ? left : right).key;
  if (left.key === right.key) return left.key;
  const [leftApart, rightApart] = [left, right].map((n) => SENTENCE_END.test(n.between));
  if (leftApart === rightApart) return undefined;
  return (leftApart ? right : left).key;
}

/** One character for one: Persian and Arabic digits, and the Arabic ي and ك. */
function textOf(s: ConflictSourceLike): string {
  return `${s.title || ''}\n${s.content || s.excerpt || ''}`
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک');
}

function parseNumber(raw: string): number {
  const grouped = GROUPED_RE.exec(raw);
  return Number(grouped
    ? `${grouped[1].replace(/\D/g, '')}.${grouped[2] || '0'}`
    : raw.replace(/[,٫]/, '.'));
}

function priceOf(m: RegExpMatchArray): { unit: string; value: number } | null {
  const currency = CURRENCIES.find((c) => c.re.test(m[1] ?? m[4]))?.key;
  const value = parseNumber(m[2] ?? m[3]);
  if (!currency) return null;
  return currency === 'rial' ? { unit: 'toman', value: value / 10 } : { unit: currency, value };
}

function extractLabelled(
  re: RegExp,
  text: string,
  labels: Label[],
  read: (m: RegExpMatchArray) => { unit: string; value: number } | null,
): LabelledValue[] {
  const out: LabelledValue[] = [];
  for (const m of text.matchAll(re)) {
    const found = read(m);
    const index = m.index ?? 0;
    const end = index + m[0].length;
    const entity = labelFor(text, index, end, labels);
    // Unlabelled numbers can't be proven to describe the same entity/field:
    // skip them rather than risk a false conflict.
    if (!entity || !found) continue;
    const period = labels === PLAN_NAMES ? labelFor(text, index, end, PERIODS, PERIOD_WINDOW) : null;
    if (period === 'months' || period === undefined) continue;
    // A price that names no period is read as a month's.
    out.push({ entity, unit: `${found.unit}/${period ?? 'month'}`, value: String(found.value) });
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * Compares the top N sources (default 4) — deeper sources rarely reach the
 * answer and would only add noise.
 */
export function detectSourceConflicts(
  sources: ConflictSourceLike[],
  question: string,
  opts: { maxSources?: number } = {},
): ConflictResult {
  const list = (sources || []).slice(0, opts.maxSources ?? 4);
  if (list.length < 2) return { conflictDetected: false, conflicts: [] };

  const conflicts: DetectedConflict[] = [];
  const q = question || '';

  const check = (
    field: ConflictField,
    re: RegExp,
    labels: Label[],
    contextRe: RegExp,
    read: (m: RegExpMatchArray) => { unit: string; value: number } | null,
  ) => {
    // entity and unit -> value -> sourceIds
    const byEntity = new Map<string, { entity: string; byValue: Map<string, Set<string>> }>();
    for (const s of list) {
      const text = textOf(s);
      if (!contextRe.test(text) && !contextRe.test(q)) continue;
      for (const { entity, unit, value } of extractLabelled(re, text, labels, read)) {
        const key = `${entity} ${unit}`;
        if (!byEntity.has(key)) byEntity.set(key, { entity, byValue: new Map() });
        const { byValue } = byEntity.get(key)!;
        if (!byValue.has(value)) byValue.set(value, new Set());
        byValue.get(value)!.add(s.id);
      }
    }

    for (const { entity, byValue } of byEntity.values()) {
      if (byValue.size < 2) continue;
      const values = Array.from(byValue.keys());
      const sourceIds = new Set<string>();
      for (const ids of byValue.values()) for (const id of ids) sourceIds.add(id);
      if (sourceIds.size < 2) continue;
      // Differing values must come from DIFFERENT sources (one source listing
      // several values for the same entity is a range, not a conflict).
      const distinctSingleOwners = values.filter((v) => byValue.get(v)!.size === 1);
      if (distinctSingleOwners.length < 2) continue;
      const owners = new Set<string>();
      for (const v of distinctSingleOwners) for (const id of byValue.get(v)!) owners.add(id);
      if (owners.size < 2) continue;
      conflicts.push({
        field,
        entity,
        values: values.sort(),
        sourceIds: Array.from(sourceIds).sort(),
      });
    }
  };

  const PRICE_CONTEXT = /(price|pricing|plan|cost|subscription|fee|fiyat|paket|قیمت|تعرفه|هزینه|پلن|طرح|بسته|اشتراک|پکیج|نسخه)/i;
  const POLICY_CONTEXT = /(refund|return|trial|cancel|guarantee|[iİ]ade|deneme|بازگشت|مرجوع|آزمایشی|لغو)/i;

  check('price', MONEY_RE, PLAN_NAMES, PRICE_CONTEXT, priceOf);
  check('policy_days', DAYS_RE, POLICY_CATEGORIES, POLICY_CONTEXT, (m) => ({ unit: 'day', value: parseInt(m[0], 10) }));

  return { conflictDetected: conflicts.length > 0, conflicts };
}