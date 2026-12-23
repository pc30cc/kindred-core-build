/**
 * SEO metadata extractor — a light reader over shared/markupScan.ts, in the
 * same style as server/services/ai-agent/crawler/extractText.ts (no
 * cheerio/linkedom in production). This is the ONLY place that reads raw
 * HTML; every other part of the SEO feature (rules engine, scoring, UI) only
 * ever sees the normalized `ParsedPage` shape this module produces.
 *
 * The page is somebody else's and one worker reads every workspace's pages:
 * nothing here may look through the page again for each tag it holds.
 */
import { elements, lastMatch, removeElements, replaceTags, startTags, stripTags } from '../../../../shared/markupScan.js';

const NOT_TEXT = ['script', 'style', 'noscript', 'template'];

export interface ParsedLink {
  href: string;
  anchorText: string;
  rel: string | null;
}

export interface ParsedImage {
  src: string;
  hasAlt: boolean;
}

export interface StructuredDataResult {
  has: boolean;
  types: string[];
  errors: string[];
}

export interface ParsedPage {
  title: string | null;
  metaDescription: string | null;
  canonicalUrl: string | null;
  metaRobots: string | null;
  h1: string | null;
  h1Count: number;
  h2Count: number;
  lang: string | null;
  charset: string | null;
  wordCount: number;
  links: ParsedLink[];
  images: ParsedImage[];
  hasOpenGraph: boolean;
  hasTwitterCard: boolean;
  structuredData: StructuredDataResult;
  htmlSizeBytes: number;
}

type ReadAttr = 'name' | 'property' | 'content' | 'href' | 'rel' | 'src' | 'data-src' | 'alt';

const quotedAttr = (name: ReadAttr) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i');
const ATTR: Record<ReadAttr, RegExp> = {
  name: quotedAttr('name'), property: quotedAttr('property'), content: quotedAttr('content'), href: quotedAttr('href'),
  rel: quotedAttr('rel'), src: quotedAttr('src'), 'data-src': quotedAttr('data-src'), alt: quotedAttr('alt'),
};

function firstAttr(tag: string, name: ReadAttr): string | null {
  const m = ATTR[name].exec(tag);
  if (!m) return null;
  return (m[2] ?? m[3] ?? '').trim();
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function metaContent(metas: string[], wanted: string): string | null {
  for (const tag of metas) {
    const name = (firstAttr(tag, 'name') || firstAttr(tag, 'property') || '').toLowerCase();
    if (name === wanted) {
      const content = firstAttr(tag, 'content');
      if (content !== null) return decodeEntities(content).trim();
    }
  }
  return null;
}

/** `<meta charset="utf-8">`, or the charset an older `http-equiv="content-type"` names in its content. */
function declaredCharset(metas: string[]): string | null {
  for (const tag of metas) {
    const m = lastMatch(tag, /\bcharset\s*=\s*("([^"]+)"|'([^']+)'|([a-zA-Z0-9_-]+))/gi);
    if (m) return (m[2] || m[3] || m[4]).toLowerCase();
  }
  return null;
}

function plainText(html: string): string {
  return decodeEntities(html).replace(/\s+/g, ' ').trim();
}

export function parseHtml(html: string, baseUrl: string): ParsedPage {
  const htmlSizeBytes = Buffer.byteLength(html, 'utf8');

  const [titleElement] = elements(html, 'title');
  const title = titleElement ? plainText(titleElement.inner).slice(0, 500) || null : null;

  const metas = [...startTags(html, 'meta')];
  const metaDescription = metaContent(metas, 'description');
  const metaRobots = metaContent(metas, 'robots');

  let canonicalUrl: string | null = null;
  for (const attrs of startTags(html, 'link')) {
    if (!/\brel\s*=\s*("canonical"|'canonical')/i.test(attrs)) continue;
    const href = firstAttr(attrs, 'href');
    if (href) {
      try { canonicalUrl = new URL(href, baseUrl).toString(); } catch { canonicalUrl = href; }
    }
    break;
  }

  let lang: string | null = null;
  for (const attrs of startTags(html, 'html')) {
    const m = lastMatch(attrs, /\blang\s*=\s*("([^"]+)"|'([^']+)')/gi);
    if (!m) continue;
    lang = (m[2] || m[3]).toLowerCase().slice(0, 12);
    break;
  }

  const charset = declaredCharset(metas);

  const h1Elements = [...elements(html, 'h1')];
  const h1Count = h1Elements.length;
  const h1 = h1Count > 0 ? plainText(stripTags(h1Elements[0].inner, ' ')).slice(0, 500) || null : null;
  const h2Count = [...startTags(html, 'h2')].length;

  // Links — collected before stripping any blocks.
  const links: ParsedLink[] = [];
  for (const { attrs, inner } of elements(html, 'a')) {
    const href = firstAttr(attrs, 'href');
    if (!href) continue;
    if (href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) continue;
    let resolved: string;
    try { resolved = new URL(href, baseUrl).toString(); } catch { continue; }
    const anchorText = plainText(stripTags(inner, ' ')).slice(0, 300);
    const rel = firstAttr(attrs, 'rel');
    links.push({ href: resolved, anchorText, rel: rel ? rel.toLowerCase() : null });
  }

  // Images.
  const images: ParsedImage[] = [];
  for (const attrs of startTags(html, 'img')) {
    const src = firstAttr(attrs, 'src') || firstAttr(attrs, 'data-src') || '';
    const alt = firstAttr(attrs, 'alt');
    images.push({ src, hasAlt: alt !== null && alt.trim().length > 0 });
  }

  const hasOpenGraph = metas.some((attrs) => /\bproperty\s*=\s*("|')og:/i.test(attrs));
  const hasTwitterCard = metas.some((attrs) => /\bname\s*=\s*("|')twitter:card/i.test(attrs));

  const structuredData = extractStructuredData(html);

  // Word count from visible text (script/style/template stripped, tags removed).
  const text = plainText(replaceTags(removeElements(html, NOT_TEXT, ' '), () => ' '));
  const wordCount = text ? text.split(' ').filter(Boolean).length : 0;

  return {
    title,
    metaDescription,
    canonicalUrl,
    metaRobots,
    h1,
    h1Count,
    h2Count,
    lang,
    charset,
    wordCount,
    links,
    images,
    hasOpenGraph,
    hasTwitterCard,
    structuredData,
    htmlSizeBytes,
  };
}

const MAX_STRUCTURED_DATA_BLOCKS = 20;

function extractStructuredData(html: string): StructuredDataResult {
  const types = new Set<string>();
  const errors: string[] = [];
  let count = 0;
  const isJsonLd = (attrs: string) => /\btype\s*=\s*("application\/ld\+json"|'application\/ld\+json')/i.test(attrs);
  for (const { inner } of elements(html, 'script', isJsonLd)) {
    if (count >= MAX_STRUCTURED_DATA_BLOCKS) break;
    count++;
    const raw = inner.trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      collectTypes(parsed, types);
    } catch {
      errors.push('invalid_json_ld');
    }
  }
  return { has: count > 0, types: Array.from(types).slice(0, 20), errors: errors.slice(0, 10) };
}

function collectTypes(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectTypes(item, out);
    return;
  }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    const t = obj['@type'];
    if (typeof t === 'string') out.add(t);
    else if (Array.isArray(t)) for (const v of t) if (typeof v === 'string') out.add(v);
    if (Array.isArray(obj['@graph'])) collectTypes(obj['@graph'], out);
  }
}
