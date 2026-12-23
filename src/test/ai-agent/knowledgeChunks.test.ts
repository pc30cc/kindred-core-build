// @vitest-environment node
/**
 * The chunks of a text (server/services/ai-agent/knowledgeIndex/chunker.ts)
 * are texts the database takes: no NUL and no half of an emoji, which refuse
 * the write of the whole page or file.
 */
import { describe, expect, it } from 'vitest';
import {
  chunkBusinessProfile, chunkQna, chunkText, storableText,
} from '../../../server/services/ai-agent/knowledgeIndex/chunker';

const HALF = /\p{Surrogate}/u;
const contents = (raw: string) => chunkText(raw).map((c) => c.content);

describe('knowledge chunks', () => {
  it('a long paragraph is cut beside an emoji, never through it, and loses nothing', () => {
    // An emoji is two units: at some offset every cut falls inside one.
    for (const offset of [0, 1]) {
      const raw = 'a'.repeat(offset) + '\u{1F600}'.repeat(7000);
      const chunks = contents(raw);
      expect(chunks.length).toBeGreaterThan(2);
      expect(chunks.filter((c) => HALF.test(c))).toEqual([]);
      expect(chunks.join('')).toBe(raw);
    }
  });

  it('the overlap with the chunk before it starts with a whole character', () => {
    for (const offset of [0, 1]) {
      const chunks = contents([`${'\u{1F600}'.repeat(1500)}${'a'.repeat(offset)}`, 'b'.repeat(3000)].join('\n\n'));
      expect(chunks).toHaveLength(2);
      expect(chunks.filter((c) => HALF.test(c))).toEqual([]);
    }
  });

  it('what the database cannot store is left out of the text', () => {
    expect(storableText('a\u{1F600}b\ud83dc\0d\ude00e')).toBe('a\u{1F600}bcde');
    expect(contents('price\0 list \ud83d')).toEqual(['price list']);
    expect(chunkQna('Open\0?', 'Yes \ude00')[0].content).not.toMatch(/\0|\ude00/);
    expect(chunkBusinessProfile(`a${'\u{1F600}'.repeat(3000)}`)[0].content).not.toMatch(HALF);
  });
});
