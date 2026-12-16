/**
 * An HTML tag inside Persian text keeps its left-to-right order (2026-11-30).
 *
 * In a right-to-left paragraph a bare `</body>` shows as `<body/>`, and
 * `<title>` or `https://github.com/<owner>/<repo>` come out scrambled the same
 * way: the brackets and the slash take the paragraph's direction. Checked in
 * Chromium on every such string (the characters' on-screen order). A
 * left-to-right mark on both sides of the tag's run (U+200E, the convention
 * this locale already uses for paths and phone numbers) or an isolate (U+2066
 * … U+2069) keeps it in order. Every Persian string that carries a tag wraps
 * the tag's run in one of them.
 */
import { describe, expect, it } from 'vitest';
import fa from '@/i18n/locales/fa';

// The left-to-right run around a tag: a Liquid prefix, a path or URL, the tag.
const RUN = /(\{%[^<]*%\})*[A-Za-z0-9:/._-]*<\/?[a-zA-Z][^>]*>[A-Za-z0-9:/._<>-]*/g;
const OPENS = new Set(['‎', '⁦']);
const CLOSES = new Set(['‎', '⁩']);
const PERSIAN = /[؀-ۿ]/;

function strings(node: unknown, path: string, out: Array<[string, string]>): void {
  if (typeof node === 'string') { out.push([path, node]); return; }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) strings(v, path ? `${path}.${k}` : k, out);
  }
}

describe('Persian text with an HTML tag in it', () => {
  const all: Array<[string, string]> = [];
  strings(fa, '', all);
  const withTags = all.filter(([, v]) => PERSIAN.test(v) && /<\/?[a-zA-Z]/.test(v));

  it('finds the strings it guards (the chat widget install steps among them)', () => {
    const keys = withTags.map(([k]) => k);
    expect(keys).toContain('integrationsPage.html.step2');
    expect(keys).toContain('widget.installInstructions');
    expect(withTags.length).toBeGreaterThanOrEqual(12);
  });

  it('wraps every tag run in a left-to-right mark or an isolate', () => {
    const bare: string[] = [];
    for (const [key, value] of withTags) {
      for (const m of value.matchAll(RUN)) {
        const before = value[m.index! - 1];
        const after = value[m.index! + m[0].length];
        if (!OPENS.has(before) || !CLOSES.has(after)) bare.push(`${key}: ${m[0]}`);
      }
    }
    expect(bare).toEqual([]);
  });
});
