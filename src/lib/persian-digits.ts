/**
 * Persian digit presentation layer.
 *
 * The app must render every number with Persian (Eastern Arabic) digits when
 * the active locale is `fa`. Rather than touching hundreds of call sites, we
 * transliterate rendered text nodes in place and keep them in sync with a
 * MutationObserver. Input values, code blocks and anything explicitly opted
 * out with `data-latin-digits` are left untouched, and so is what people copy
 * out of a text: e-mail and web addresses, IPs, ids and names such as a model's.
 */

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
const ASCII_DIGIT_RE = /[0-9]/g;
/**
 * What keeps its Latin digits inside a text, because people copy it. In order:
 *   - a bidi-isolated run (FSI…PDI): a foreign-direction literal, such as a
 *     visitor code, an IP or a city name,
 *   - an address with its scheme, an e-mail address, a uuid,
 *   - a run with colons or dots, when isAddress() says it is an address,
 *   - and, in what is left, a word that has a Latin letter with its digits
 *     (isName): an id, a model, a version, an algorithm.
 */
const LITERAL_RE = new RegExp(`(${[
  '\\u2068[^\\u2069]*\\u2069',
  '\\b[a-z][a-z\\d]{0,14}://\\S+',
  '[\\w.%+-]{1,64}@[\\w-]+(?:\\.[\\w-]+)+',
  '[\\da-f]{8}(?:-[\\da-f]{4}){3}-[\\da-f]{12}',
].join('|')})|${[
  '[\\da-f]{0,4}(?::[\\da-f]{0,4}){2,7}',
  '[a-z\\d][a-z\\d-]{0,62}(?:\\.[a-z\\d][a-z\\d-]{0,62})+(?:[:/?#]\\S*)?',
].join('|')}`, 'gi');
/** No literal is without one of these: a plain number needs no closer look. */
const MAYBE_LITERAL_RE = /[a-z@:._\-\u2068]/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}(?![\w.-])/;
const HOST_RE = /^[^:/?#a-z]*[a-z][^:/?#]*\.(?:[a-z]{2,}|xn--[a-z\d-]+)(?:[:/?#]|$)/i;
const WORD_RE = /\w+(?:[-.:]\w+)*/g;
/** A number with its unit (3.5GB, 12ms, 7d, 1.2M, 2h30m, 12:30PM, 3D) is a number. */
const MEASURE_RE = /^(?:(?:\d+[dhms])+|\d[\d.:-]*(?:[kmgt]i?b|[kmg]bps|[bdhkmpswxy]|ms|sec|min|mo|hr|px|rem|em|k?hz|fps|am|pm|st|nd|rd|th))$/i;

/** An IP or a site's address, and not a time (12:30:45), a version (1.9.2) or a number (12.5). */
function isAddress(run: string): boolean {
  if (/^[\da-f:]+$/i.test(run)) return run.includes('::') || run.split(':').length === 8;
  return IPV4_RE.test(run) || HOST_RE.test(run);
}

/** A name with digits in it: gpt-6-luna, AES-256-GCM, S3, ws_f8ff74d4, v1.9.2. */
const isName = (word: string) => /[a-z]/i.test(word) && !MEASURE_RE.test(word);

const digitsOf = (text: string) => text.replace(ASCII_DIGIT_RE, (d) => FA_DIGITS[Number(d)]);
const wordsOf = (text: string) => text.replace(WORD_RE, (word) => (isName(word) ? word : digitsOf(word)));

export function toPersianDigits(value: string): string {
  if (!MAYBE_LITERAL_RE.test(value)) return digitsOf(value);
  let out = '';
  let last = 0;
  LITERAL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LITERAL_RE.exec(value))) {
    if (!m[1] && !isAddress(m[0])) continue;
    out += wordsOf(value.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + wordsOf(value.slice(last));
}

/** Persian (۰–۹) and Arabic-Indic (٠–٩) digits as Latin ones; everything else as it is. */
export function toLatinDigits(value: string): string {
  return value.replace(/[\u06F0-\u06F9\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) & 0xf));
}

const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'CODE', 'PRE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'NOSCRIPT',
]);

function shouldSkip(node: Node | null): boolean {
  let el: HTMLElement | null =
    node?.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node?.parentElement ?? null;
  while (el) {
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.isContentEditable) return true;
    if (el.hasAttribute?.('data-latin-digits')) return true;
    el = el.parentElement;
  }
  return false;
}

function convertTree(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    convertTextNode(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  if (shouldSkip(root)) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    convertTextNode(current as Text);
    current = walker.nextNode();
  }
}

/**
 * What a converted node held before, and what it shows since: React does not
 * write a text again that is the same to it, so a page that leaves Persian
 * would keep the digits converted here.
 */
let converted = new WeakMap<Text, { from: string; to: string }>();

function convertTextNode(node: Text): void {
  const text = node.nodeValue;
  if (!text || !/[0-9]/.test(text)) return;
  if (shouldSkip(node)) return;
  const next = toPersianDigits(text);
  if (next === text) return;
  converted.set(node, { from: text, to: next });
  node.nodeValue = next;
}

/** Gives every node still showing what was written here its own text back. */
function restoreTree(root: Node): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode() as Text | null;
  while (current) {
    const was = converted.get(current);
    if (was && current.nodeValue === was.to) current.nodeValue = was.from;
    current = walker.nextNode() as Text | null;
  }
  converted = new WeakMap();
}

let observer: MutationObserver | null = null;

export function installPersianDigits(): void {
  if (observer || typeof document === 'undefined') return;
  convertTree(document.body);
  observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') {
        convertTextNode(record.target as Text);
      } else {
        record.addedNodes.forEach(convertTree);
      }
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
}

export function uninstallPersianDigits(): void {
  if (!observer) return;
  observer.disconnect();
  observer = null;
  restoreTree(document.body);
}
