/**
 * Minimal HTML → (title, text, links) extractor for the Data Hub crawler.
 * No JS execution. We strip script/style/nav/footer/header before extracting
 * text so we keep mostly meaningful body content.
 */

import { createHash } from 'node:crypto';
import { attributesOf, elements, removeElements, replaceTags, splitPage, startTags } from '../../../../shared/markupScan.js';

const NOT_CONTENT = ['script', 'style', 'noscript', 'template', 'nav', 'footer', 'header', 'aside', 'form', 'svg'];

/** The language an `<html …>` tag declares, in lower case; null when it names none. */
export function declaredLang(htmlTag: string): string | null {
  const attrs = attributesOf(htmlTag);
  return (attrs.get('lang') || attrs.get('xml:lang') || '').trim().toLowerCase() || null;
}

/**
 * What a page's relative links start from, as in a browser: its first
 * `<base href>`, else the address that answered, after its redirects. The
 * page's own address is no base: it is kept without its closing slash, and
 * `install.html` on `/docs/` is not `/install.html`. `markup`: see splitPage.
 */
export function linkBase(markup: string, answeredAt: string): string {
  for (const tag of startTags(markup, 'base')) {
    const href = attributesOf(tag).get('href');
    if (href === undefined) continue;
    try {
      const base = new URL(href.trim(), answeredAt);
      if (/^https?:$/.test(base.protocol)) return base.toString();
    } catch { /* no address */ }
    break;
  }
  return answeredAt;
}

export interface ExtractResult {
  title: string;
  text: string;
  textLength: number;
  locale: string | null;
  links: string[];
}

/** `answeredAt`: the address the page was read from, after its redirects. */
export function extractFromHtml(html: string, answeredAt: string): ExtractResult {
  const { markup } = splitPage(html);

  // Title.
  const [titleElement] = elements(markup, 'title');
  const title = (titleElement?.inner || '').replace(/\s+/g, ' ').trim().slice(0, 240);

  // Lang.
  let locale: string | null = null;
  for (const tag of startTags(markup, 'html')) {
    locale = declaredLang(tag)?.slice(0, 8) ?? null;
    if (locale) break;
  }

  // Links — collect before stripping nav so we still discover navigation.
  const base = linkBase(markup, answeredAt);
  const links = new Set<string>();
  for (const tag of startTags(markup, 'a')) {
    const href = attributesOf(tag).get('href')?.trim();
    if (!href) continue;
    if (href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) continue;
    try { links.add(new URL(href, base).toString()); } catch { /* ignore */ }
  }

  // Strip non-content blocks then tags.
  const text = replaceTags(removeElements(html, NOT_CONTENT, ' '), () => ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

  return { title, text, textLength: text.length, locale, links: Array.from(links) };
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}