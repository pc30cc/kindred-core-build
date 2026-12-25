/**
 * The parts of a message no translation may touch: links, e-mail addresses,
 * code, placeholders, file names, order ids, coupons, prices and numbers
 * (docs/visitor-widget/P2B.md, "Protected text").
 *
 * They are taken out before the text goes to a model and put back after it.
 * Each is a mark, `⟦1⟧`, or `⟦2|19,99 €⟧` when the model needs to see the
 * number to write the words around it; only the mark's number counts on the
 * way back, so what the model writes inside it changes nothing. A translation
 * in which a mark is missing, written twice or made up is refused.
 *
 * Pure. No lookbehind (Safari before 16.4 does not load a file that has one)
 * and every pattern is bounded.
 */

export interface ProtectedText {
  /** What the model is given. */
  text: string;
  /** What each mark stands for; mark n is `parts[n - 1]`. */
  parts: string[];
}

const FILE_TYPES = 'pdf|docx?|xlsx?|pptx?|csv|txt|rtf|odt|zip|rar|7z|gz|tar|png|jpe?g|gif|webp|svg|heic|bmp|psd|mp[34]|mov|avi|mkv|wav|ogg|json|xml|ya?ml|html?|css|jsx?|tsx?|php|py|sql|log|apk|ipa|exe|dmg|msi|iso';
const CURRENCY = '(?:[€$£¥₺₽₹₴₩₪﷼₿]|(?:USD|USDT|EUR|GBP|TRY|TL|IRR|IRT|AED|SAR|RUB|UAH|PLN|INR|PKR|IDR|JPY|CNY|KRW|ILS|BRL|CHF|CAD|AUD)(?![\\p{L}\\p{N}]))';
const DIGIT = '\\p{Nd}';
const NUMBER = `[+-]?${DIGIT}(?:[\\p{Nd}.,٬٫'’:/-]{0,40}${DIGIT})?`;
const CODE_WORD = '(?:code|coupon|promo|voucher|gutschein|gutscheincode|rabattcode|kod|kodu|kupon|cupón|cupom|codice|código|کد|کوپن|كود|كوبون|код|промокод|kode)';
/** Units everybody writes the same: the number and they are one ("20k", "5kg", "1,5GB"). */
const UNIT = '(?:kwh|kbit|mbit|gbit|mbps|gbps|mah|khz|mhz|ghz|fps|dpi|min|sec|kg|mg|ml|cl|mm|cm|km|kb|mb|gb|tb|kw|hz|px|pt|ms|k|m|x|g|t|l|w|v|h|s)';
/** Whether a message speaks of a coupon, a discount or a code, in any form of the word. */
const ABOUT_CODES = /code|coupon|promo|voucher|gutschein|rabatt|(?:^|[^\p{L}])kod|kupon|indirim|cup[oó]n|cupom|c[oó]dig|codice|descuento|desconto|sconto|remise|r[ée]duction|korting|zni[żz]k|diskon|discount|checkout|کد|کوپن|تخفیف|كود|كوبون|خصم|код|купон|скидк|знижк|コード|クーポン|割引|코드|쿠폰|할인|优惠|優惠|折扣|קוד|קופון|הנחה|कोड|कूपन|छूट|کوڈ|ڈسکاؤنٹ/iu;
/** Words people put in capitals to be heard, and short names every reader knows: they are translated. */
const LOUD: ReadonlySet<string> = new Set((
  'NOT AND THE FOR YOU ALL ANY NEW NOW YES ONLY MUST NEVER ALWAYS PLEASE FREE SALE STOP DON DOES CAN CANNOT WILL ONE TODAY WITH WITHOUT CODE COUPON DISCOUNT OFF '
  + 'VAT FAQ PIN SMS PDF USA '
  + 'NICHT NUR UND KEIN KEINE BITTE JETZT NEU ALLE HEUTE NIE IMMER MIT OHNE GRATIS GUTSCHEIN RABATT '
  + 'SADECE YENI HER DEGIL LUTFEN SON KOD KODU KUPON INDIRIM BUGUN HEMEN KDV '
  + 'PAS TOUT TOUS NON OUI TVA SOLO TODO NUEVO HOY IVA NUNCA SIEMPRE NIET ALLEEN'
).split(' '));

interface Rule {
  pattern: RegExp;
  /** The value goes inside the mark. */
  show?: boolean;
  /** May only start where no letter, digit or underscore is right before it. */
  border?: boolean;
  kind?: 'quote' | 'link' | 'domain' | 'coupon' | 'id' | 'caps' | 'word';
}

const RULES: readonly Rule[] = [
  // What somebody else wrote, quoted above an answer to it.
  { pattern: /[ \t]{0,20}>[^\n]*(?:\n[ \t]{0,20}>[^\n]*)*/uy, kind: 'quote' },
  // The marks' own brackets, written by a person.
  { pattern: /[⟦⟧]/uy },
  { pattern: /```[\s\S]{1,4000}?```/uy },
  { pattern: /`[^`\n]{1,400}`/uy },
  { pattern: /\{\{[^{}\n]{1,80}\}\}|\$\{[^{}\n]{1,80}\}|\{[\p{L}_][\p{L}\p{N}_.-]{0,60}\}/uy },
  { pattern: /(?:https?|ftp|mailto|tel):[^\s<>"«»⟦⟧]{1,2000}/iuy, border: true, kind: 'link' },
  { pattern: /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,5}/uy, border: true },
  { pattern: new RegExp(`[\\p{L}\\p{N}_()-][\\p{L}\\p{N}_().-]{0,120}\\.(?:${FILE_TYPES})(?![\\p{L}\\p{N}])`, 'iuy'), border: true },
  { pattern: /(?:[a-z0-9-]{1,63}\.){1,5}[a-z]{2,24}(?:\/[^\s<>"«»⟦⟧]{0,2000})?/iuy, border: true, kind: 'domain' },
  { pattern: /@[A-Za-z0-9_.]{2,40}/uy, border: true },
  // "Code: SUMMER", "kodunuz: 25off": the word before says what it is.
  { pattern: new RegExp(`(${CODE_WORD}\\p{L}{0,10}(?:\\s{0,3}[:=]\\s{0,3}|\\s{1,3})["'«“„]?)([A-Z0-9][A-Z0-9_-]{2,30})(?![\\p{L}\\p{N}])`, 'iuy'), border: true, kind: 'coupon' },
  // Order ids: #1024, #A-1024, № 12.
  { pattern: /[#№]\s?[\p{L}\p{N}][\p{L}\p{N}_/-]{0,60}/uy, border: true },
  // Codes and ids with a digit in them: 7F3K9A, 1Z999AA10123456784, 25OFF, 2026-ABC, 10GB, 7f3k9a.
  { pattern: /[\p{Lu}0-9]{2,60}(?:[_-][\p{Lu}0-9]{1,40}){0,8}(?![\p{L}\p{N}])/uy, border: true, show: true, kind: 'id' },
  { pattern: /[0-9][A-Za-z0-9]{0,60}(?:[_/-][A-Za-z0-9]{1,40}){0,8}(?![\p{L}\p{N}])/uy, border: true, show: true, kind: 'id' },
  // Phone numbers, then prices and numbers.
  { pattern: /\+?\p{Nd}{1,4}(?:[\s().-]{1,2}\p{Nd}{2,8}){2,5}(?![\p{L}\p{N}])/uy, border: true, show: true },
  { pattern: new RegExp(`${CURRENCY}\\s?${NUMBER}`, 'uy'), border: true, show: true },
  { pattern: new RegExp(`${NUMBER}\\s?(?:(?:k|K|M|mn|bn|Mio\\.?|Mrd\\.?)\\s?)?(?:${CURRENCY}|%|٪)`, 'uy'), border: true, show: true },
  { pattern: new RegExp(`${NUMBER}${UNIT}(?![\\p{L}\\p{N}])`, 'iuy'), border: true, show: true },
  // "1200Euro", "3rd", "20gün": the number stays, the word after it is translated.
  { pattern: new RegExp(`${NUMBER}(?=\\p{L})`, 'uy'), border: true, show: true },
  { pattern: new RegExp(`${NUMBER}(?![\\p{L}\\p{N}])`, 'uy'), border: true, show: true },
  // SPRING-SALE anywhere, SUMMER where the message is about codes. After the prices: "USD 20" begins with a word.
  { pattern: /\p{Lu}{2,30}(?:[_-]\p{Lu}{2,30}){0,6}(?![\p{L}\p{N}])/uy, border: true, show: true, kind: 'caps' },
  // Identifiers that begin with a letter: iPhone15, Order-2291, snake_case.
  { pattern: /[A-Za-z][A-Za-z0-9]{0,30}(?:[_/-][A-Za-z0-9]{1,30}){0,8}/uy, border: true, kind: 'word' },
];

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const COUPON = /^(?:[A-Z][A-Z0-9_-]*|(?=[^A-Za-z]*[A-Za-z])(?=[^0-9]*[0-9])[A-Za-z0-9_-]+)$/;

/** Whether a Latin word is an identifier: it has a digit or an underscore. "e-mail" and "and/or" are words. */
function isIdentifier(word: string): boolean {
  return /[0-9_]/.test(word);
}

/**
 * Whether a run that has digits is one code and not a number with a word
 * after it: capitals among the digits, or a digit after a letter. "3rd",
 * "1200Euro" and "10-DAY" are numbers, and "2026-12-25" has no letter.
 */
function isCode(run: string): boolean {
  if (!/\p{L}/u.test(run) || !/[0-9]/.test(run) || /^[0-9]{1,2}-\p{Lu}{3,}$/u.test(run)) return false;
  return !/\p{Ll}/u.test(run) || run.split(/[_/-]/).some((part) => /\p{L}[0-9]/u.test(part));
}

const isLoud = (word: string): boolean => LOUD.has(word.normalize('NFD').replace(/\p{M}/gu, ''));

/** Words in capitals: two joined ones are a code, a single one where the message is about codes. */
function isCapsCode(word: string, aboutCodes: boolean): boolean {
  if (/[_-]/.test(word)) return true;
  return aboutCodes && word.length >= 3 && !isLoud(word);
}

/** A sentence's last sign, or a bracket the link did not open, is not part of a link. */
function linkEnd(link: string): string {
  let end = link;
  for (;;) {
    const cut = end.replace(/[.,;:!?؟،؛'’”…]$/u, '');
    const closed = cut.endsWith(')') && cut.split(')').length > cut.split('(').length ? cut.slice(0, -1) : cut;
    if (closed === end) return end;
    end = closed;
  }
}

/** `quotes`: lines that begin with ">" are somebody else's words, and stay as they are. */
export function protectText(source: string, { quotes = false }: { quotes?: boolean } = {}): ProtectedText {
  const parts: string[] = [];
  // Where everything is in capitals they say nothing.
  const loud = !/[\p{Ll}\p{Lo}]/u.test(source);
  const aboutCodes = ABOUT_CODES.test(source);
  let out = '';
  let i = 0;
  const mark = (value: string, show?: boolean) => {
    parts.push(value);
    out += show ? `⟦${parts.length}|${value}⟧` : `⟦${parts.length}⟧`;
  };
  next: while (i < source.length) {
    const before = i > 0 && WORD_CHAR.test(charBefore(source, i));
    for (const rule of RULES) {
      if (rule.border && before) continue;
      if (rule.kind === 'quote' && !(quotes && (i === 0 || source[i - 1] === '\n'))) continue;
      rule.pattern.lastIndex = i;
      const hit = rule.pattern.exec(source);
      if (!hit) continue;
      let value = hit[0];
      if (rule.kind === 'coupon') {
        if (!COUPON.test(hit[2]) || (!/[:=]/.test(hit[1]) && isLoud(hit[2]))) continue;
        out += hit[1];
        mark(hit[2]);
        i += value.length;
        continue next;
      }
      if (rule.kind === 'id' && !isCode(value)) continue;
      if (rule.kind === 'caps' && (loud || !isCapsCode(value, aboutCodes))) continue;
      if (rule.kind === 'word') {
        if (!isIdentifier(value)) {
          // An ordinary word: written whole, so that its middle is not read again.
          out += value;
          i += value.length;
          continue next;
        }
      } else if (rule.kind === 'link' || rule.kind === 'domain') {
        value = linkEnd(value);
        if (rule.kind === 'domain' && !isDomain(value)) continue;
      }
      mark(value, rule.show);
      i += value.length;
      continue next;
    }
    const char = String.fromCodePoint(source.codePointAt(i)!);
    out += char;
    i += char.length;
  }
  return { text: out, parts };
}

function charBefore(text: string, i: number): string {
  const low = text.charCodeAt(i - 1);
  return low >= 0xdc00 && low <= 0xdfff && i > 1 ? text.slice(i - 2, i) : text[i - 1];
}

/**
 * A reply that begins with a quote of what it answers ("> Anna: …"), in its two
 * parts: the quote, which is not the operator's to translate, and their own
 * words. `own` is empty when there is nothing but a quote.
 */
export function splitQuote(text: string): { quote: string; own: string } {
  const lines = text.split('\n');
  let own = 0;
  while (own < lines.length && /^\s*(?:>|$)/u.test(lines[own])) own += 1;
  if (!lines.slice(0, own).some(isQuoteLine)) return { quote: '', own: text };
  const rest = lines.slice(own).join('\n');
  return { quote: text.slice(0, text.length - rest.length), own: rest };
}

const isQuoteLine = (line: string): boolean => /^\s*>/u.test(line);

/** The text without its quoted lines. */
export function withoutQuotes(text: string): string {
  return text.split('\n').filter((line) => !isQuoteLine(line)).join('\n');
}

/** "example.com" and "shop.example/a" are addresses; "Danke.Bitte" (a missing space) is not. */
function isDomain(value: string): boolean {
  const [host, path] = [value.split('/')[0], value.includes('/')];
  if (path || /^www\./i.test(host)) return true;
  return host === host.toLowerCase()
    && /\.(?:com|net|org|info|biz|io|ai|app|dev|co|me|shop|store|online|site|xyz|ir|tr|de|at|ch|fr|es|it|pt|br|nl|be|ru|ua|pl|in|cn|jp|kr|il|id|pk|uk|us|ca|au|eu|ae|sa|gov|edu)$/.test(host);
}

/** Whether anything is left to translate: a letter outside every mark. */
export function hasWordsToTranslate(source: ProtectedText): boolean {
  return /\p{L}/u.test(source.text.replace(/⟦[^⟦⟧]*⟧/gu, ''));
}

const MARK = /⟦\s*(\p{Nd}{1,5})\s*(?:\|[^⟦⟧]*)?⟧/gu;

/** The value of a number written in any script's digits (a model may write ⟦۱⟧ in Persian). */
function digitsValue(digits: string): number {
  let n = 0;
  for (const char of digits) {
    const code = char.codePointAt(0)!;
    let zero = code;
    while (code - zero < 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
    n = n * 10 + (code - zero);
  }
  return n;
}

/**
 * The translation with every protected part back in its place, or null when a
 * mark is missing, comes twice, was made up or was broken.
 */
export function restoreText(translated: string, parts: readonly string[]): string | null {
  const seen = new Set<number>();
  let valid = true;
  const text = translated.replace(MARK, (_, digits: string) => {
    const n = digitsValue(digits);
    if (n < 1 || n > parts.length || seen.has(n)) {
      valid = false;
      return '';
    }
    seen.add(n);
    return `\u0000${n}\u0000`;
  });
  if (!valid || seen.size !== parts.length || /[⟦⟧]/u.test(text) || text.split('\u0000').length !== seen.size * 2 + 1) return null;
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u0000(\d+)\u0000/g, (_, n: string) => parts[Number(n) - 1]);
}

/** Digits and number signs of any script as Latin ones; every value and its grouping as it was. */
function latinNumbers(text: string): string {
  return text.replace(/\p{Nd}/gu, (digit) => String(digitsValue(digit))).replace(/٫/g, '.').replace(/٬/g, ',').replace(/٪/g, '%');
}

/** The languages whose readers know «۱۲» and "١٢". */
const OWN_DIGITS: ReadonlySet<string> = new Set(['fa', 'ar', 'ur']);

/**
 * The parts as a reader of `target` can read them: an amount written «۴۹٫۹۰»
 * is 49.90 for a German, the same number in other digits. Only what was a
 * number to the model (`⟦2|…⟧`); a link, an id or a code stays letter by letter.
 */
export function readableParts(source: ProtectedText, target: string): string[] {
  if (OWN_DIGITS.has(target)) return source.parts;
  return source.parts.map((part, i) => (source.text.includes(`⟦${i + 1}|`) ? latinNumbers(part) : part));
}

/** The protected parts of `source` that a person's correction no longer has, in whichever digits, each once: a warning, never a refusal. */
export function missingParts(source: string, corrected: string): string[] {
  let rest = latinNumbers(corrected);
  const missing: string[] = [];
  for (const part of protectText(source, { quotes: true }).parts) {
    const said = latinNumbers(part);
    const at = rest.indexOf(said);
    if (at < 0) missing.push(part);
    else rest = rest.slice(0, at) + '\u0000' + rest.slice(at + said.length);
  }
  return [...new Set(missing)];
}
