// @vitest-environment node
/**
 * A grid that names its columns only from a wider screen up has one column as
 * wide as its longest line below it: a long question or link then pushes the
 * cards out of a phone's screen. The AI section's pages name their columns
 * for the phone too (grid-cols-1 is minmax(0, 1fr)).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = 'src/pages/app/ai-agent';
const files = readdirSync(DIR, { recursive: true }).map(String).filter((f) => f.endsWith('.tsx'));

describe('the grids of the AI pages', () => {
  it.each(files)('%s', (file) => {
    const classes = [...readFileSync(join(DIR, file), 'utf8').matchAll(/className="([^"]*)"/g)].map((m) => m[1].split(/\s+/));
    const open = classes.filter((c) => c.includes('grid') && c.some((k) => /^(sm|md|lg|xl):grid-cols-/.test(k)) && !c.some((k) => k.startsWith('grid-cols-')));
    expect(open.map((c) => c.join(' '))).toEqual([]);
  });
});
