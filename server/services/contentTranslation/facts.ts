/**
 * Whether a published translation still says what its original says in numbers,
 * prices, dates, links and codes (docs/visitor-widget/P2D.md §5.1).
 *
 * Of the original a translation was made from only the hash is kept. So once
 * that differs, the translation itself is held against the original of now: in
 * other words it stays what visitors read, with the owner's mark; with another
 * price, date or address in it they get the original, until the translation is
 * published again. "49,90 €" is "€49.90", «۲ روز» is "2 days" and "6 pm" is
 * "18:00". What cannot be read as the same counts as changed: the original is
 * never wrong.
 *
 * Pure but for what it remembers: each pair of texts is compared once.
 */
import {
  addressOf, codeForms, latin, meets, monthNames, readFacts, sameDay, samePhone, standsIn, type ReadFact,
} from '../../../shared/answerFacts.js';
import { readableHtml } from '../../../shared/contentUnits.js';
import { VISITOR_LANGUAGES } from '../../../shared/visitorLanguages.js';
import { sanitizeKbArticleHtml } from '../knowledge-base/articleHtml.js';
import { sourceHash } from './hash.js';

// ─── One text ─────────────────────────────────────────────────────────────

interface Said {
  facts: ReadFact[];
  /** Numbers in words that are no fact of their own ("three sizes"). */
  spoken: Array<{ word: string; value: number }>;
  bare: Map<ReadFact, number[]>;
  kept: string[];
  /** The months and the days of the week it names. */
  days: Set<number>;
  /** What stands beside a word for a code or coupon ("code SALE", «کد SALE»), in small letters. */
  coupons: Set<string>;
  /** Where a fact stands: its line and, in that line, its sentence. */
  at: Map<ReadFact, readonly [line: number, sentence: number]>;
  /** How many sentences each line has. */
  lines: number[];
  text: string;
}

const PIECE = 2_000;
/** A text with more facts than this is a table of data: it is not read to its end, and counts as changed. */
const MOST_FACTS = 5_000;
/** So does a longer text: it is compared while a visitor waits for the page, in the process everybody shares. */
const MOST_CHARS = 200_000;
/** The text in pieces of whole lines, or of whole sentences where a line is long: what reads one looks at all it has found for each new find. */
function piecesOf(text: string): string[] {
  const pieces: string[] = [];
  let from = 0;
  while (text.length - from > PIECE) {
    const window = text.slice(from, from + PIECE);
    const cut = Math.max(window.lastIndexOf('\n'), 0) || Math.max(window.lastIndexOf('. '), window.lastIndexOf('。'), 0) || Math.max(window.lastIndexOf(' '), 0) || PIECE - 1;
    pieces.push(window.slice(0, cut + 1));
    from += cut + 1;
  }
  pieces.push(text.slice(from));
  return pieces;
}

const isPlain = (f: ReadFact): boolean => f.kind === 'number' && !f.unit && !f.days && !f.clock;
const hasDigit = (f: ReadFact): boolean => /\p{Nd}/u.test(f.text);

let dayNames: { of: ReadonlyMap<string, number>; pattern: RegExp } | undefined;
/** Months (the Persian calendar's from 101) and, from 201, the days of the week, as the visitors' languages name them. */
function namesOfDays(): NonNullable<typeof dayNames> {
  if (dayNames) return dayNames;
  const of = new Map(monthNames().of);
  for (const { id } of VISITOR_LANGUAGES) {
    const format = new Intl.DateTimeFormat(id, { weekday: 'long', timeZone: 'UTC' });
    for (let i = 0; i < 7; i += 1) {
      const name = oneWord(format.format(new Date(Date.UTC(2026, 1, 1 + i))));
      if (!of.has(name)) of.set(name, 201 + i);
    }
  }
  const names = (written: (name: string) => boolean) => [...of.keys()].filter(written).sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  // "mondays", "sonntags"; Chinese, Japanese and Korean have no space around a word.
  const joined = (name: string) => /^[\p{Script=Han}\p{Script=Hangul}]/u.test(name);
  return (dayNames = { of, pattern: new RegExp(`(?:^|[^\\p{L}\\p{M}])(${names((n) => !joined(n))})s?(?![\\p{L}\\p{M}])|(${names(joined)})`, 'gu') });
}
/** «سه‌شنبه» and «سه شنبه» are a Tuesday, not a Saturday. */
const oneWord = (text: string): string => text.toLowerCase().replace(/(یک|دو|سه|چهار|پنج)[ \u200c]?شنبه/g, '$1شنبه');

/** 9時30分, 9点半 and 9시 as 9:30 and 9:00. */
const asClock = (text: string): string => text
  .replace(/(^|[^\p{Nd}.,:])(\p{Nd}{1,2}) ?[時时点點시](?![間间간])(?: ?(?:(\p{Nd}{1,2}) ?[分분]|(半)))?/gu, (_, before: string, hour: string, minute?: string, half?: string) =>
    `${before}${hour}:${half ? '30' : (minute ?? '').padStart(2, '0')} `);

const CODE_WORD = '(?:(?:promo|gutschein|rabatt|kortings?|coupon|discount)?(?:code|kode|kod)|coupon|voucher|promo|gutschein|kupon|cup[oó]n|cupom|codice|c[oó]digo|промокод|код|купон|کد|کوپن|کوڈ|كود|كوبون|رمز|קוד|קופון|कोड|कूपन|コード|クーポン|代码|优惠码|折扣码|코드|쿠폰)';
const COUPON = '[A-Z][A-Z0-9_-]{2,30}';
/** A word of its own beside it: "código promocional SAVE", "SAVE indirim kodu". */
const CODE_SORT = '(?:promo\\p{Ll}*|discount|coupon|sconto|r[ée]duction|descuento|desconto|rabat\\p{Ll}*|korting|diskon|indirim|hediye|kupon|скидки|скидку|تخفیف|هدیه|الخصم|خصم|is|ist|est|es|è|é)';
/** The word first, or behind the code ("SAVE kodunu", "SAVEコード"). */
const COUPON_BESIDE = [
  new RegExp(`${CODE_WORD}[\\p{Ll}\\p{Lo}\\p{M}]{0,10}(?:\\s${CODE_SORT})?[\\s:=]{0,3}["'«“„「『]?(${COUPON})(?![\\p{Script=Latin}\\p{N}])`, 'gu'),
  new RegExp(`(?:^|[^\\p{Script=Latin}\\p{N}_-])(${COUPON})["'»”“」』]?[\\s-]?(?:${CODE_SORT}\\s)?${CODE_WORD}`, 'gu'),
];
/** A code of these is no coupon: "ZIP code" is a "Postleitzahl". */
const KIND_OF_CODE = /^(?:zip|pin|tan|sms|otp|qr|bar|html|css|php|vat|iban|bic|swift|ean|upc|sku|isbn|gtin|hs|code|coupon|promo|voucher|kod|kode)$/;
function couponsOf(text: string): Set<string> {
  const found = new Set<string>();
  // The word for a code in any case, the code itself in capitals only.
  const plain = latin(text).replace(new RegExp(CODE_WORD, 'giu'), (word) => word.toLowerCase());
  for (const pattern of COUPON_BESIDE) {
    for (const [, code] of plain.matchAll(pattern)) if (!KIND_OF_CODE.test(code.toLowerCase())) found.add(code.toLowerCase());
  }
  return found;
}

/** Where a sentence ends inside a line. A small letter goes on with it ("Mio. mal", "z. b."). */
const SENTENCE_END = /[.!?؟۔।](?=\s+[^\p{Ll}\s])|[。！？](?=.)/gu;

function said(text: string, language?: string): Said | null {
  const all: Said = {
    facts: [], spoken: [], bare: new Map(), kept: [], days: new Set(), coupons: couponsOf(text), at: new Map(), lines: [], text: latin(text).toLowerCase(),
  };
  const { of, pattern } = namesOfDays();
  for (const [, name, joined] of oneWord(all.text).matchAll(pattern)) all.days.add(of.get(name ?? joined)!);
  const written = asClock(text);
  const ends: Array<{ end: number; at: readonly [number, number] }> = [];
  let from = 0;
  for (const line of written.split('\n')) {
    if (line.trim()) {
      const cuts = [...line.trimEnd().matchAll(SENTENCE_END)].map((hit) => hit.index + 1);
      [...cuts, line.length + 1].forEach((cut, i) => ends.push({ end: from + cut, at: [all.lines.length, i] }));
      all.lines.push(cuts.length + 1);
    }
    from += line.length + 1;
  }
  from = 0;
  let next = 0;
  for (const piece of piecesOf(written)) {
    const { facts, spoken, bare, kept } = readFacts(piece, { source: true, language });
    all.spoken.push(...spoken);
    all.kept.push(...kept);
    for (const fact of facts) {
      // 12月 is a month's name.
      const month = isPlain(fact) && /^ ?[月월]/.test(piece.slice(fact.end)) ? fact.values!.find((v) => Number.isInteger(v) && v >= 1 && v <= 12) : undefined;
      if (month) all.days.add(month);
      else all.facts.push(fact);
      const value = bare.get(fact.start);
      if (value) all.bare.set(fact, value);
      while (next < ends.length - 1 && ends[next].end <= from + fact.start) next += 1;
      if (ends.length) all.at.set(fact, ends[next].at);
    }
    from += piece.length;
    if (all.facts.length > MOST_FACTS) return null;
  }
  return all;
}

// ─── Two facts ────────────────────────────────────────────────────────────

const LANGUAGE_FOLDER = new RegExp(`^/(?:${VISITOR_LANGUAGES.map((l) => l.id).join('|')})(?:-[a-z]{2,4})?(?=[/?#]|$)`, 'i');
/** Where a link leads; "/en/pricing" and "/de/pricing" are one page in two languages. A longer one is no page's: it is compared as it is written. */
function address(link: string): string {
  if (link.length > 2_000) return link;
  const { host, path } = addressOf(link);
  return host + path.replace(LANGUAGE_FOLDER, '').replace(/([?&])(?:lang|language|locale|hl)=[\w-]{0,12}/gi, '$1').replace(/[?&/]+$/, '');
}

/** The same fact, in whatever shape. */
function agrees(a: ReadFact, b: ReadFact): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'link') return address(a.text) === address(b.text);
  if (a.kind === 'email') return a.text.toLowerCase() === b.text.toLowerCase();
  if (a.kind === 'phone') return samePhone(latin(a.text), latin(b.text));
  if (a.kind === 'code') {
    const forms = codeForms(latin(b.text).toLowerCase());
    return codeForms(latin(a.text).toLowerCase()).some((form) => forms.includes(form));
  }
  if (a.money && b.money) return a.money.some((x) => b.money!.some((y) => x.codes.some((c) => y.codes.includes(c)) && meets(x.values, y.values)));
  if (a.minutes && b.minutes) return meets(a.minutes, b.minutes);
  if (a.days || b.days) return !!a.days && !!b.days && a.days.some((x) => b.days!.some((y) => sameDay(x, y)));
  if (a.clock || b.clock) return !!a.clock && !!b.clock && a.clock.some((x) => b.clock!.includes(x));
  return a.unit === b.unit && meets(a.values!, b.values!);
}

/** The time a number can be on a clock face: 9, "9.30", "18 h". */
function onDial(fact: ReadFact): number[] {
  if (fact.clock) return fact.clock.map((at) => at % 720);
  const hours = isPlain(fact) || (fact.minutes && fact.minutes[0] === fact.values![0] * 60);
  return hours ? fact.values!.filter((v) => v <= 24).map((v) => (Math.floor(v) * 60 + Math.round((v % 1) * 100)) % 720) : [];
}

/** The same number, where one of the two texts does not say what it is ("49" beside "49 €"), or says it in a word not known here. */
function sameNumber(a: ReadFact, b: ReadFact, left: Said, right: Said): boolean {
  if (!a.clock !== !b.clock) return onDial(a).some((x) => onDial(b).includes(x));
  if (!isPlain(a) && !isPlain(b)) return false;
  if (a.kind === 'code' || b.kind === 'code') return codeForms(latin((a.kind === 'code' ? a : b).text)).includes(latin((a.kind === 'code' ? b : a).text));
  if (!a.values || !b.values) return false;
  const [x, y] = [left.bare.get(a), right.bare.get(b)];
  return meets(a.values, b.values) || (!x !== !y && meets(x ?? a.values, y ?? b.values));
}

// ─── Two texts ────────────────────────────────────────────────────────────

/** Number words that are another word too: Spanish "once", Italian "sei" and "due", Persian «نه». */
const ALSO_A_WORD = /^(?:once|due|ten|sei|neuf|onze|sept|dos|acht|sto|cent|cem|lima|نه|ده|سی|altı|yedi)(?!\p{L})/iu;
/** A code this short is as often a word ("3D", "FAQ"), which another language may say another way. "Code SAVE" is one. */
const weakIn = ({ coupons }: Said) => (f: ReadFact): boolean => f.kind === 'code' && !/^[#№]/.test(f.text) && f.text.length < 5 && !coupons.has(latin(f.text).toLowerCase());
/** More than this many without a partner: they are not two of one text. */
const TOO_MANY = 200;

const onlyIn = <T>(list: Iterable<T>, other: { has(value: T): boolean }): T[] => [...list].filter((value) => !other.has(value));

/** A number, or anything else exact. "one", "a": a one is as often no number. */
const isStated = (fact: ReadFact): boolean => (fact.values ? hasDigit(fact) && !(isPlain(fact) && meets(fact.values, [1])) : true);

/**
 * Whether what both state stands in the same line, and in the same sentence of
 * it: "Basic 10 €, Pro 20 €" the other way round. Only where both texts have
 * as many lines, and the line as many sentences; inside one sentence another
 * language has an order of its own.
 */
function samePlaces(pairs: ReadonlyArray<[ReadFact, ReadFact]>, original: Said, translation: Said): boolean {
  if (original.lines.length !== translation.lines.length) return true;
  const apart = (a: ReadFact, b: ReadFact): boolean => {
    const [[line, sentence], [otherLine, otherSentence]] = [original.at.get(a)!, translation.at.get(b)!];
    return line !== otherLine || (original.lines[line] === translation.lines[line] && sentence !== otherSentence);
  };
  let facts: Map<number, ReadFact[]> | undefined;
  return pairs.every(([a, b]) => {
    if (!isStated(a) || !isStated(b) || !apart(a, b)) return true;
    // The same number twice: the other one of them stands where this one does.
    if (!facts) {
      facts = new Map();
      for (const fact of translation.facts) {
        const line = translation.at.get(fact)![0];
        if (facts.has(line)) facts.get(line)!.push(fact);
        else facts.set(line, [fact]);
      }
    }
    return (facts.get(original.at.get(a)![0]) ?? []).some((fact) => !apart(a, fact) && (agrees(a, fact) || sameNumber(a, fact, original, translation)));
  });
}

/** Whether both state the same: each number, price, date, link and code of one has its like in the other. */
function sameFacts(original: Said | null, translation: Said | null): boolean {
  if (!original || !translation) return false;
  let left = original.facts;
  let right = translation.facts;
  const pairs: Array<[ReadFact, ReadFact]> = [];
  /** Leaves in `left` and `right` what has no partner; false: too much of it. A partner stands at about the same place, so not all are looked at. */
  const pair = (like: (a: ReadFact, b: ReadFact) => boolean): boolean => {
    const rest: ReadFact[] = [];
    const waiting: ReadFact[] = [];
    let next = 0;
    for (const fact of left) {
      let at = waiting.findIndex((other) => like(fact, other));
      while (at < 0 && next < right.length && waiting.length <= TOO_MANY) {
        if (like(fact, right[next])) at = waiting.length;
        waiting.push(right[next]);
        next += 1;
      }
      if (at >= 0) pairs.push([fact, waiting.splice(at, 1)[0]]);
      else if (rest.push(fact) > TOO_MANY) return false;
    }
    left = rest;
    right = [...waiting, ...right.slice(next)];
    return right.length <= TOO_MANY;
  };
  const byNumber = () => pair((a, b) => sameNumber(a, b, original, translation));
  if (!pair(agrees) || !byNumber()) return false;
  if (!samePlaces(pairs, original, translation)) return false;

  if (left.some((f) => f.days) && right.some((f) => f.days)) return false;
  // A month's name that is not known here: its day and its year stand there as numbers.
  const asNumbers = (fact: ReadFact): ReadFact[] => (fact.days ? [fact.days.map((d) => d.d), fact.days.flatMap((d) => d.y ?? [])]
    .filter((values) => values.length).map((values) => ({ kind: 'number', text: fact.text, start: fact.start, end: fact.end, values })) : [fact]);
  left = left.flatMap(asNumbers);
  right = right.flatMap(asNumbers);
  byNumber();

  // "2 days" and "two days": one of them in words.
  const inWords = (facts: ReadFact[], words: Said['spoken']) => facts.filter((fact) => {
    const at = fact.values && hasDigit(fact) ? words.findIndex(({ value }) => meets(fact.values!, [value])) : -1;
    if (at >= 0) words.splice(at, 1);
    return at < 0;
  });
  const [spoken, heard] = [[...original.spoken], [...translation.spoken]];
  left = inWords(left, heard);
  right = inWords(right, spoken);

  // A code the other text has, where nothing there says that it is one.
  const strange = (facts: ReadFact[], other: Said) => facts.filter((f) => f.kind !== 'code' || !codeForms(latin(f.text).toLowerCase()).some((form) => standsIn(other.text, form)));
  left = strange(left, translation);
  right = strange(right, original);

  const counts = (isWeak: (f: ReadFact) => boolean) => (fact: ReadFact) => !isWeak(fact) && isStated(fact);
  const [weakLeft, weakRight] = [weakIn(original), weakIn(translation)];
  if (left.some(counts(weakLeft)) || right.some(counts(weakRight))) return false;
  // "Code SALE", "code NEW": words the readers pass over. Alone it may be one ("the code NOW"), against another it is a code.
  const otherCoupon = (one: Said, other: Said) => [...one.coupons].some((code) => !standsIn(other.text, code));
  if (otherCoupon(original, translation) && otherCoupon(translation, original)) return false;
  // Said in words only, or short: not the same where both texts have one the other does not.
  const both = (which: (isWeak: (f: ReadFact) => boolean) => (fact: ReadFact) => boolean) => left.some(which(weakLeft)) && right.some(which(weakRight));
  if (both((isWeak) => isWeak) || both((isWeak) => (f) => !hasDigit(f) && !isWeak(f) && !ALSO_A_WORD.test(f.text))) return false;
  const others = (words: Said['spoken'], other: Said) => {
    const values = new Set(other.spoken.map((one) => one.value));
    return words.filter(({ word, value }) => value > 1 && !ALSO_A_WORD.test(word) && !values.has(value));
  };
  const [more, less] = [others(spoken, translation), others(heard, original)];
  if (more.length && more.length === less.length) return false;
  if (onlyIn(original.days, translation.days).length && onlyIn(translation.days, original.days).length) return false;
  const stand = (parts: string[], other: Said) => {
    const missing = onlyIn(new Set(parts), new Set(other.kept));
    return missing.length <= TOO_MANY && missing.every((part) => other.text.includes(latin(part).toLowerCase()));
  };
  return stand(original.kept, translation) && stand(translation.kept, original);
}

function compare(original: string, translation: string, language: string, html: boolean): boolean {
  if (original.length > MOST_CHARS || translation.length > MOST_CHARS) return true;
  if (!html) return !sameFacts(said(original), said(translation, language));
  // The original as visitors get it; its translation was stored that way.
  const [a, b] = [readableHtml(sanitizeKbArticleHtml(original)), readableHtml(translation)];
  // "#returns" is a place on the page itself.
  const listed = ({ links, code }: typeof a) => JSON.stringify([links.filter((link) => !link.startsWith('#')).map(address).sort(), [...code].sort()]);
  return listed(a) !== listed(b) || !sameFacts(said(a.text), said(b.text, language));
}

const compared = new Map<string, boolean>();
const REMEMBERED = 2_000;

/** Whether the original states something else by now than its translation does. */
export function factsChanged(original: string, translation: string, language: string, { html = false } = {}): boolean {
  const key = `${sourceHash(original)}${sourceHash(translation)}${language}${html ? '<' : ''}`;
  const known = compared.get(key);
  if (known !== undefined) return known;
  const changed = compare(original, translation, language, html);
  if (compared.size >= REMEMBERED) compared.delete(compared.keys().next().value!);
  compared.set(key, changed);
  return changed;
}
