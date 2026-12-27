/**
 * Words nobody translated (docs/visitor-widget/P2C.md §8.2): while a widget
 * speaks a language of another script, whatever it says in Latin letters is
 * either a name (the workspace's, a person's, a language's own) or was left in
 * English. A template that falls back to its English copy is found here; the
 * packs themselves are checked by src/test/widget/visitorPacks.test.ts.
 */
import type { Page } from '@playwright/test';
import { PACK_SECTIONS } from '../../shared/visitorLanguagePack';
import { visitorLanguage } from '../../shared/visitorLanguages';
import { DEMO, SITE_HOST, type Brand } from './callScreensFixture';
import { wordsOf } from './languageWidget';

const LATIN = /[A-Za-z]{2,}/g;
/** A clock of twelve hours, as the browser writes it in Hindi and Urdu. */
const CLOCK = /\b[ap]m\b/gi;
const latinOf = new Map<string, Set<string>>();
/** The Latin words a language of another script uses itself ("AI"), as its own words have them. */
function latinWordsOf(id: string): Set<string> {
  if (!latinOf.has(id)) latinOf.set(id, new Set(PACK_SECTIONS.flatMap((section) => Object.values(wordsOf(id, section))).join('\n').replace(/\{\w+\}/g, '').match(LATIN) ?? []));
  return latinOf.get(id)!;
}

/** The names on the call widget's screens: the brand's, the workspace's, its people's and caller's, and the languages' for themselves. */
export const callNames = (brand: Brand, offered: readonly string[]): string[] => [
  ...Object.values(DEMO[brand]).flat(), SITE_HOST, ...(brand === 'webyar' ? ['WebYar', 'Web Yar'] : ['RESPOK']), ...offered.flatMap((id) => { const { name, short } = visitorLanguage(id)!; return [name, short]; }),
];

/**
 * What the widget under `host` says in Latin letters while it speaks `id`:
 * its texts (shown or not) and the names of its controls that are neither in
 * the language's words nor among `own`. Nothing for a language in Latin letters.
 */
export async function leftoverWords(page: Page, id: string, own: Iterable<string>, host = 'gs-widget'): Promise<string[]> {
  if (visitorLanguage(id)!.script === 'Latn') return [];
  const said = await page.evaluate((host) => {
    const out: Array<{ what: string; text: string }> = [];
    for (const el of document.querySelector(host)!.shadowRoot!.querySelectorAll('*')) {
      if (el.matches('style, script')) continue;
      const what = `${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''}`;
      for (const node of el.childNodes) if (node.nodeType === 3) out.push({ what, text: node.nodeValue! });
      for (const name of ['aria-label', 'title', 'placeholder', 'alt', 'aria-description', 'aria-roledescription', 'aria-valuetext']) out.push({ what: `${what} ${name}`, text: el.getAttribute(name) ?? '' });
    }
    return out;
  }, host);
  const mine = new Set(own);
  // (Inside a longer text only what looks like a name, a title or a sentence.)
  const parts = [...mine].filter((text) => /[A-Za-z]{2}/.test(text) && /[A-Z\d ]/.test(text)).sort((a, b) => b.length - a.length);
  const known = latinWordsOf(id);
  return [...new Set(said.filter(({ text }) => {
    if (mine.has(text.trim())) return false;
    const rest = parts.reduce((left, part) => left.split(part).join(' '), text).replace(CLOCK, ' ');
    return (rest.match(LATIN) ?? []).some((word) => !known.has(word));
  }).map(({ what, text }) => `${id} ${what}: "${text.trim().slice(0, 80)}"`))];
}
