/**
 * Minimal HTML → (title, text, links) extractor for the Data Hub crawler.
 * No JS execution. We strip script/style/nav/footer/header before extracting
 * text so we keep mostly meaningful body content.
 */

import { createHash } from 'node:crypto';
import { elements, lastMatch, removeElements, replaceTags, startTags } from '../../../../shared/markupScan.js';

const NOT_CONTENT = ['script', 'style', 'noscript', 'template', 'nav', 'footer', 'header', 'aside', 'form', 'svg'];

const LANG = /\blang\s*=\s*("([^"]+)"|'([^']+)')/gi;
const HREF = /\bhref\s*=\s*("([^"]+)"|'([^']+)')/gi;

/** The value of a quoted attribute; '' when it is missing or empty. */
function attrOf(attrs: string, attr: RegExp): string {
  const m = lastMatch(attrs, attr);
  return m?.[2] || m?.[3] || '';
}

export interface ExtractResult {
  title: string;
  text: string;
  textLength: number;
  locale: string | null;
  links: string[];
}

export function extractFromHtml(html: string, baseUrl: string): ExtractResult {
  // Title.
  const [titleElement] = elements(html, 'title');
  const title = (titleElement?.inner || '').replace(/\s+/g, ' ').trim().slice(0, 240);

  // Lang.
  let locale: string | null = null;
  for (const attrs of startTags(html, 'html')) {
    locale = attrOf(attrs, LANG).toLowerCase().slice(0, 8) || null;
    if (locale) break;
  }

  // Links — collect before stripping nav so we still discover navigation.
  const links = new Set<string>();
  for (const attrs of startTags(html, 'a')) {
    const href = attrOf(attrs, HREF).trim();
    if (!href) continue;
    if (href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) continue;
    try { links.add(new URL(href, baseUrl).toString()); } catch { /* ignore */ }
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