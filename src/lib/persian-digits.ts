/**
 * Persian digit presentation layer.
 *
 * The app must render every number with Persian (Eastern Arabic) digits when
 * the active locale is `fa`. Rather than touching hundreds of call sites, we
 * transliterate rendered text nodes in place and keep them in sync with a
 * MutationObserver. Input values, code blocks and anything explicitly opted
 * out with `data-latin-digits` are left untouched.
 */

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
const ASCII_DIGIT_RE = /[0-9]/g;
/**
 * Bidi-isolated runs (FSI…PDI) are foreign-direction literals — visitor
 * codes, IPs, city names — and must keep their Latin digits.
 */
const ISOLATE_RE = /\u2068[^\u2069]*\u2069/g;

export function toPersianDigits(value: string): string {
  let out = '';
  let last = 0;
  ISOLATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ISOLATE_RE.exec(value))) {
    out += value.slice(last, m.index).replace(ASCII_DIGIT_RE, (d) => FA_DIGITS[Number(d)]);
    out += m[0];
    last = m.index + m[0].length;
  }
  out += value.slice(last).replace(ASCII_DIGIT_RE, (d) => FA_DIGITS[Number(d)]);
  return out;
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

/** What each converted text said before, for the way back. */
const latinOf = new WeakMap<Text, { shown: string; latin: string }>();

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

function convertTextNode(node: Text): void {
  const text = node.nodeValue;
  if (!text || !/[0-9]/.test(text)) return;
  if (shouldSkip(node)) return;
  const next = toPersianDigits(text);
  if (next === text) return;
  latinOf.set(node, { shown: next, latin: text });
  node.nodeValue = next;
}

/** React does not rewrite a text that says the same in the next language, so what was converted is put back. */
function restoreTree(root: Node): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode() as Text | null;
  while (current) {
    const was = latinOf.get(current);
    if (was && current.nodeValue === was.shown) current.nodeValue = was.latin;
    current = walker.nextNode() as Text | null;
  }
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
