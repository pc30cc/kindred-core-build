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
import {
  attributesOf, decodeEntities, elements, removeElements, replaceTags, splitPage, startTags, stripTags,
} from '../../../../shared/markupScan.js';
import { declaredLang, linkBase } from '../../ai-agent/crawler/extractText.js';
import { declaredCharset } from '../../ai-agent/crawler/pageText.js';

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
  /** Something the browser loads with the page is at an http: address (a link to one is not). */
  loadsOverHttp: boolean;
  htmlSizeBytes: number;
}

type Attributes = Map<string, string>;

/** What a meta tag is about, in lower case; one tag may carry both names (`name="twitter:title" property="og:title"`). */
function metaNames(meta: Attributes): string[] {
  return [meta.get('name') ?? '', meta.get('property') ?? ''].map((name) => name.trim().toLowerCase());
}

function metaContent(metas: Attributes[], wanted: string): string | null {
  return metas.find((meta) => metaNames(meta).includes(wanted) && meta.has('content'))?.get('content')?.trim() ?? null;
}

/** What every robots tag says, together: a theme and a plugin may each write one, and search engines obey them all. */
function robotsDirectives(metas: Attributes[]): string | null {
  return metas.filter((meta) => metaNames(meta).includes('robots'))
    .map((meta) => meta.get('content')?.trim()).filter(Boolean).join(', ') || null;
}

/** The attributes that name what a browser loads for an element. */
const LOADED_BY: Record<string, readonly string[]> = {
  img: ['src', 'srcset'], source: ['src', 'srcset'], video: ['src', 'poster'], audio: ['src'], track: ['src'],
  iframe: ['src'], frame: ['src'], embed: ['src'], object: ['data'], input: ['src'],
};
/** Of a `<link>`: what its rel must say for the address to be loaded, not only named. */
const LOADED_RELS = new Set(['stylesheet', 'icon', 'apple-touch-icon', 'preload', 'modulepreload', 'manifest']);

function loadsOverHttp(markup: string, scripts: { attrs: string }[], base: string): boolean {
  const isHttp = (address: string) => {
    try { return new URL(address, base).protocol === 'http:'; } catch { return false; }
  };
  const named = (attrs: Attributes, names: readonly string[]) => names.some((name) =>
    (name === 'srcset' ? (attrs.get(name) ?? '').split(/[\s,]+/) : [attrs.get(name)?.trim()])
      .some((address) => !!address && isHttp(address)));
  if (scripts.some(({ attrs }) => named(attributesOf(attrs), ['src']))) return true;
  for (const [element, names] of Object.entries(LOADED_BY)) {
    for (const tag of startTags(markup, element)) if (named(attributesOf(tag), names)) return true;
  }
  for (const tag of startTags(markup, 'link')) {
    const attrs = attributesOf(tag);
    const rels = attrs.get('rel')?.toLowerCase().split(/\s+/) ?? [];
    if (rels.some((rel) => LOADED_RELS.has(rel)) && named(attrs, ['href'])) return true;
  }
  return false;
}

function plainText(html: string): string {
  return decodeEntities(html).replace(/\s+/g, ' ').trim();
}

export function parseHtml(html: string, baseUrl: string): ParsedPage {
  const htmlSizeBytes = Buffer.byteLength(html, 'utf8');

  const { markup, scripts } = splitPage(html);
  const base = linkBase(markup, baseUrl);

  const [titleElement] = elements(markup, 'title');
  const title = titleElement ? plainText(titleElement.inner).slice(0, 500) || null : null;

  const metas = Array.from(startTags(markup, 'meta'), attributesOf);
  const metaDescription = metaContent(metas, 'description');
  const metaRobots = robotsDirectives(metas);

  let canonicalUrl: string | null = null;
  for (const tag of startTags(markup, 'link')) {
    const attrs = attributesOf(tag);
    if (!attrs.get('rel')?.toLowerCase().split(/\s+/).includes('canonical')) continue;
    const href = attrs.get('href')?.trim();
    if (href) {
      try { canonicalUrl = new URL(href, base).toString(); } catch { canonicalUrl = href; }
    }
    break;
  }

  let lang: string | null = null;
  for (const tag of startTags(markup, 'html')) {
    lang = declaredLang(tag)?.slice(0, 12) ?? null;
    if (lang) break;
  }

  const charset = declaredCharset(metas);

  const h1Elements = [...elements(markup, 'h1')];
  const h1Count = h1Elements.length;
  const h1 = h1Count > 0 ? plainText(stripTags(h1Elements[0].inner, ' ')).slice(0, 500) || null : null;
  const h2Count = [...startTags(markup, 'h2')].length;

  const links: ParsedLink[] = [];
  for (const { attrs: tag, inner } of elements(markup, 'a')) {
    const attrs = attributesOf(tag);
    const href = attrs.get('href')?.trim();
    if (!href) continue;
    if (href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) continue;
    let resolved: string;
    try { resolved = new URL(href, base).toString(); } catch { continue; }
    const anchorText = plainText(stripTags(inner, ' ')).slice(0, 300);
    links.push({ href: resolved, anchorText, rel: attrs.get('rel')?.trim().toLowerCase() || null });
  }

  // Images.
  const images: ParsedImage[] = [];
  for (const tag of startTags(markup, 'img')) {
    const attrs = attributesOf(tag);
    images.push({ src: (attrs.get('src') || attrs.get('data-src') || '').trim(), hasAlt: !!attrs.get('alt')?.trim() });
  }

  const hasOpenGraph = metas.some((meta) => metaNames(meta).some((name) => name.startsWith('og:')));
  const hasTwitterCard = metas.some((meta) => metaNames(meta).includes('twitter:card'));

  const structuredData = extractStructuredData(scripts);

  // Word count from visible text.
  const text = plainText(replaceTags(removeElements(markup, ['noscript'], ' '), () => ' '));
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
    loadsOverHttp: loadsOverHttp(markup, scripts, base),
    htmlSizeBytes,
  };
}

const MAX_STRUCTURED_DATA_BLOCKS = 20;

function extractStructuredData(scripts: { attrs: string; inner: string }[]): StructuredDataResult {
  const types = new Set<string>();
  const errors: string[] = [];
  let count = 0;
  for (const { attrs, inner } of scripts) {
    if (count >= MAX_STRUCTURED_DATA_BLOCKS) break;
    if (attributesOf(attrs).get('type')?.trim().toLowerCase() !== 'application/ld+json') continue;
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
