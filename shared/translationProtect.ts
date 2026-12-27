/**
 * The parts of a message no translation may touch: links, e-mail addresses,
 * code, placeholders, file names and paths, order ids, coupons, names written
 * with a capital inside, prices and numbers (docs/visitor-widget/P2B.md,
 * "Protected text").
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

const FILE_TYPES = 'pdf|docx?|xlsx?|pptx?|csv|txt|rtf|odt|zip|rar|7z|gz|tar|png|jpe?g|gif|webp|svg|heic|bmp|psd|mp[34]|mov|avi|mkv|wav|ogg|json|xml|ya?ml|html?|css|jsx?|tsx?|php|py|sql|log|apk|ipa|exe|dmg|msi|iso'
  + '|conf|cnf|cfg|env|scss|sh|cmd|ps1|mjs|cjs|jsp|aspx|kt|toml|md|pem|crt|cer|csr|p12|pfx|ics|vcf|eml|epub|mobi|ttf|otf|woff2?|eot|ico|tiff?|avif|webm|flac|aac|m4[av]|srt|vtt|eps|indd|deb|rpm|pkg|aab|sqlite|plist|tmp';
/** Types that are a word somewhere ("Hallo.Bin ich hier richtig?"): only at the end of a path. */
const PATH_TYPES = `${FILE_TYPES}|bin|go|key|lock|ini|less|sass|bak|bat|vue|java|swift|[ch]|cpp|cs|rb|pl|lua|db|mo|po|tpl|twig|map|jar|dat`;
/** Letters of the scripts that have capitals: a code or a number goes on with one. In Japanese the next word begins right after it. */
const CASED = '\\p{Script=Latin}\\p{Script=Cyrillic}\\p{Script=Greek}';
const END = `(?![${CASED}\\p{N}])`;
/** The letters of a file's name: a script without spaces does not show where one begins. */
const NAME = `${CASED}\\p{Script=Arabic}\\p{Script=Hebrew}\\p{Script=Devanagari}\\p{Script=Hangul}\\p{M}\\p{N}`;
/** A link ends at a space, a quotation mark, or the punctuation of a script without spaces. */
const IN_LINK = '[^\\s<>"«»⟦⟧、。，！？；：（）「」『』《》【】]';
const STEP = '[A-Za-z0-9_@+.-]{1,80}';
const CURRENCY = `(?:[€$£¥₺₽₹₴₩₪﷼₿]|(?:USD|USDT|EUR|GBP|TRY|TL|IRR|IRT|AED|SAR|RUB|UAH|PLN|INR|PKR|IDR|JPY|CNY|KRW|ILS|BRL|CHF|CAD|AUD)${END})`;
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
  /** May only start where no word goes on: see mayBegin(). */
  border?: boolean;
  kind?: 'quote' | 'link' | 'domain' | 'path' | 'coupon' | 'id' | 'count' | 'caps' | 'word';
}

const RULES: readonly Rule[] = [
  // What somebody else wrote, quoted above an answer to it.
  { pattern: /[ \t]{0,20}>[^\n]*(?:\n[ \t]{0,20}>[^\n]*)*/uy, kind: 'quote' },
  // The marks' own brackets, written by a person.
  { pattern: /[⟦⟧]/uy },
  { pattern: /```[\s\S]{1,4000}?```/uy },
  { pattern: /`[^`\n]{1,400}`/uy },
  { pattern: /\{\{[^{}\n]{1,80}\}\}|\$\{[^{}\n]{1,80}\}|\{[\p{L}_][\p{L}\p{N}_.-]{0,60}\}/uy },
  { pattern: new RegExp(`(?:https?|ftp|mailto|tel):${IN_LINK}{1,2000}`, 'iuy'), border: true, kind: 'link' },
  { pattern: new RegExp(`[${CASED}\\p{N}._%+-]{1,64}@[${CASED}\\p{N}-]{1,63}(?:\\.[${CASED}\\p{N}-]{1,63}){1,5}`, 'uy'), border: true },
  // A call: getUser(), $cart->total(), items.push().
  { pattern: /[A-Za-z_$][A-Za-z0-9_$]{0,60}(?:(?:\.|->|::)[A-Za-z_$][A-Za-z0-9_$]{0,60}){0,8}\(\)/uy, border: true },
  // Paths: C:\xampp\htdocs, ~/site, ./build.sh, /etc/nginx/nginx.conf.
  { pattern: /(?:[A-Za-z]:\\|\\\\)[^\s<>"|?*⟦⟧]{1,300}/uy, border: true, kind: 'path' },
  { pattern: new RegExp(`(?:~|\\.{1,2})/${STEP}(?:/${STEP}){0,15}/?|/${STEP}(?:/${STEP}){1,15}/?`, 'uy'), border: true, kind: 'path' },
  // Files named by what they are: .htaccess, .env.local, php.ini, "a .pdf".
  { pattern: new RegExp(`\\.(?:ht(?:access|passwd)|env(?:\\.[a-z]{2,12}){0,2}|git(?:ignore|attributes|modules)|npmrc|nvmrc|editorconfig|eslintrc|prettierrc|babelrc|dockerignore|bashrc|bash_profile|zshrc|ssh|well-known|${FILE_TYPES})${END}|(?:(?:php|my)\\.ini|(?:composer|yarn)\\.lock)${END}`, 'uy'), border: true },
  { pattern: new RegExp(`[${NAME}_()-][${NAME}_().-]{0,120}\\.(?:${FILE_TYPES})${END}(?!/)`, 'iuy'), border: true },
  { pattern: new RegExp(`(?:[a-z0-9-]{1,63}\\.){1,5}[a-z]{2,24}(?:/${IN_LINK}{0,2000})?`, 'iuy'), border: true, kind: 'domain' },
  // wp-content/plugins/shop, src/app/main.go: not "und/oder".
  { pattern: new RegExp(`(?:${STEP}/){1,12}${STEP}\\.(?:${PATH_TYPES})${END}|(?:wp-(?:content|includes|admin)|public_html|htdocs|node_modules|src)(?:/${STEP}){1,12}/?`, 'uy'), border: true, kind: 'path' },
  { pattern: /@[A-Za-z0-9_.]{2,40}/uy, border: true },
  // "Code: SUMMER", "kodunuz: 25off": the word before says what it is.
  { pattern: new RegExp(`(${CODE_WORD}\\p{L}{0,10}(?:\\s{0,3}[:=]\\s{0,3}|\\s{1,3})["'«“„]?)([A-Z0-9][A-Z0-9_-]{2,30})${END}`, 'iuy'), border: true, kind: 'coupon' },
  // «کد یلدا۱۴۰۴»: a word and a number in one, right after the word for a code.
  { pattern: /((?:کد|کوپن|كود|كوبون)(?:\s(?:تخفیف|هدیه|الخصم|خصم))?(?:\s{0,3}[:=]\s{0,3}|\s{1,3})[«“"]?)(\p{Script=Arabic}{2,20}\p{Nd}{1,8})(?![\p{L}\p{N}])/uy, border: true, kind: 'coupon' },
  // Order ids: #1024, #A-1024, № 12.
  { pattern: new RegExp(`[#№]\\s?(?:[${CASED}\\p{N}][${CASED}\\p{N}_/-]{0,60}|\\p{L}[\\p{L}\\p{M}\\p{N}_/-]{0,60})`, 'uy'), border: true },
  // Codes and ids with a digit in them: 7F3K9A, 1Z999AA10123456784, 25OFF, 2026-ABC, 10GB, 7f3k9a; kış25 and лето25.
  { pattern: new RegExp(`[\\p{Lu}0-9]{2,60}(?:[_-][\\p{Lu}0-9]{1,40}){0,8}${END}`, 'uy'), border: true, show: true, kind: 'id' },
  { pattern: new RegExp(`[0-9][A-Za-z0-9]{0,60}(?:[_/-][A-Za-z0-9]{1,40}){0,8}${END}`, 'uy'), border: true, show: true, kind: 'id' },
  { pattern: new RegExp(`(?=[A-Za-z]{0,30}[^\\x00-\\x7f])[${CASED}]{1,30}[0-9][${CASED}0-9]{0,30}${END}`, 'uy'), border: true, show: true },
  // Phone numbers, then prices and numbers.
  { pattern: new RegExp(`\\+?\\p{Nd}{1,4}(?:[\\s().-]{1,2}\\p{Nd}{2,8}){2,5}${END}`, 'uy'), border: true, show: true },
  { pattern: new RegExp(`${CURRENCY}\\s?${NUMBER}`, 'uy'), border: true, show: true },
  { pattern: new RegExp(`${NUMBER}\\s?(?:(?:k|K|M|mn|bn|Mio\\.?|Mrd\\.?)\\s?)?(?:${CURRENCY}|%|٪)`, 'uy'), border: true, show: true },
  { pattern: new RegExp(`${NUMBER}${UNIT}${END}`, 'iuy'), border: true, show: true },
  // "1200Euro", "3rd", "20gün": the number stays, the word after it is translated.
  { pattern: new RegExp(`${NUMBER}(?=\\p{L})`, 'uy'), border: true, show: true, kind: 'count' },
  { pattern: new RegExp(`${NUMBER}(?![\\p{L}\\p{N}])`, 'uy'), border: true, show: true },
  // SPRING-SALE anywhere, SUMMER where the message is about codes. After the prices: "USD 20" begins with a word.
  { pattern: new RegExp(`\\p{Lu}{2,30}(?:[_-]\\p{Lu}{2,30}){0,6}${END}`, 'uy'), border: true, show: true, kind: 'caps' },
  // Identifiers that begin with a letter: iPhone15, Order-2291, snake_case; and names such as WordPress.
  { pattern: /[A-Za-z][A-Za-z0-9]{0,30}(?:[_/-][A-Za-z0-9]{1,30}){0,8}/uy, border: true, kind: 'word' },
];

const GOES_ON = new RegExp(`[${CASED}\\p{N}_]`, 'u');
const LETTER = /\p{L}/u;

/** Whether a part may begin at `i`: not inside a word, but right after a Persian or a Japanese one ("コードsummer10を"). */
function mayBegin(text: string, i: number): boolean {
  if (i === 0) return true;
  const before = charBefore(text, i);
  if (GOES_ON.test(before)) return false;
  const char = String.fromCodePoint(text.codePointAt(i)!);
  return !LETTER.test(before) || !LETTER.test(char) || GOES_ON.test(char);
}
const COUPON = /^(?:[A-Z][A-Z0-9_-]*|(?=[^A-Za-z]*[A-Za-z])(?=[^0-9]*[0-9])[A-Za-z0-9_-]+|\p{Script=Arabic}+\p{Nd}+)$/u;

/** Whether a Latin word is an identifier: it has a digit or an underscore. "e-mail" and "and/or" are words. */
function isIdentifier(word: string): boolean {
  return /[0-9_]/.test(word);
}

/**
 * A name people write with a capital inside: WordPress, iPhone, userName. Not
 * the German "KundInnen" and "MwSt", "eMail", or "hALLO".
 */
function isName(word: string): boolean {
  return /[a-z][A-Z]/.test(word) && (word === 'LinkedIn' || !/^e[A-Z]|^MwSt|^[a-z][A-Z]{3,}$|[a-z]In(?:nen|$)/.test(word));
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

/** A Korean particle, or the copula, alone at the end; before it stands the link. */
const KOREAN_PARTICLE = /^(?:[을를은는이가의에로과와도만]|에서|에게|으로|부터|까지|처럼|보다|이나|이고|에는|에서는|에서도|로는|입니다|이에요|예요)$/u;
/** A Japanese one alone, or with the rest of a sentence that asks for something or says something. */
const JAPANESE_PARTICLE = /^(?:を|は|が|に|で|へ|の|と|も|や|から|まで|より|には|では|にて|です)(?:$|[^A-Za-z0-9]*(?:ください|下さい|ます|ません|ました|です|でした|どうぞ|ましょう)$)|^を[^A-Za-z0-9]*(?:[てくる]|ご覧|確認|参照|クリック|タップ)$/u;

/**
 * The Japanese or Korean words written on to a link: a particle at its very end
 * ("/a를"), or a particle and the rest of the sentence ("/aを見てください").
 * Anything else is the address itself: "/2026년-이벤트/신청", "/wiki/Cの歴史".
 */
function writtenOn(link: string): number {
  let from = link.length;
  while (from > 0 && !/[\x21-\x7e]/.test(link[from - 1])) from -= 1;
  const words = link.slice(from);
  return from > 0 && (KOREAN_PARTICLE.test(words) || JAPANESE_PARTICLE.test(words)) ? words.length : 0;
}

/**
 * A sentence's last sign, or a bracket the link did not open, is not part of a
 * link; nor is the Japanese or Korean particle written on to it.
 */
function linkEnd(link: string): string {
  const end = withoutLastSigns(link);
  const words = writtenOn(end);
  return words ? withoutLastSigns(end.slice(0, -words)) : end;
}

function withoutLastSigns(link: string): string {
  let end = link.length;
  let unopened = link.split(')').length - link.split('(').length;
  for (; end > 0; end -= 1) {
    if (/[.,;:!?؟،؛'’”…]/u.test(link[end - 1])) continue;
    if (link[end - 1] !== ')' || unopened <= 0) break;
    unopened -= 1;
  }
  return link.slice(0, end);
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
    const inside = !mayBegin(source, i);
    for (const rule of RULES) {
      if (rule.border && inside) continue;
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
      // 12月 is December: a mark would keep the model from writing it.
      if (rule.kind === 'count' && /[月월]/.test(source[i + value.length]) && /^\p{Nd}{1,2}$/u.test(value) && digitsValue(value) <= 12) continue;
      if (rule.kind === 'word') {
        if (!isIdentifier(value)) {
          // Ordinary words are written whole, so that their middle is not read again.
          const ends = !GOES_ON.test(source[i + value.length] ?? '');
          for (const word of value.split(/([/-])/)) {
            if (ends && isName(word)) mark(word, true);
            else out += word;
          }
          i += value.length;
          continue next;
        }
      } else if (rule.kind === 'link' || rule.kind === 'domain' || rule.kind === 'path') {
        // "49 € /Monat/Nutzer": a price, not a path.
        if (rule.kind === 'path' && value.startsWith('/') && /[\p{Sc}\p{N}%)\]}]\s?$/u.test(source.slice(Math.max(0, i - 2), i))) continue;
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
