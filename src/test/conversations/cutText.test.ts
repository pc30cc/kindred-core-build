// @vitest-environment node
/**
 * Text is cut between characters, never inside one (shared/cutText.ts), and
 * the places that cut a customer's text for storage or for a push use it: a
 * subject, a chunk of the knowledge base, a mail's snippet, a push line.
 */
import { simpleParser } from 'mailparser';
import { describe, expect, it } from 'vitest';
import { toYahooParsedMessage } from '../../../channels/mail/yahoo/client';
import { chunkBusinessProfile, chunkText } from '../../../server/services/ai-agent/knowledgeIndex/chunker';
import { subjectFromBody } from '../../../server/services/platformSupport/text';
import { cutPoint, cutText } from '../../../shared/cutText';

const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe('cutText', () => {
  it('leaves out the character the limit falls inside of', () => {
    const text = `${'س'.repeat(79)}😀 خرید`;
    expect(cutText(text, 80)).toBe('س'.repeat(79));
    expect(cutText(text, 81)).toBe(`${'س'.repeat(79)}😀`);
    expect(cutText(text, 79)).toBe('س'.repeat(79));
  });

  it('gives short text and text without such characters back as slice does', () => {
    expect(cutText('سلام', 80)).toBe('سلام');
    expect(cutText('😀', 2)).toBe('😀');
    expect(cutText('abc', 2)).toBe('ab');
    expect(cutText('', 5)).toBe('');
    expect(cutText('abc', 0)).toBe('');
    expect(cutPoint('😀', 1)).toBe(0);
  });
});

describe('the knowledge base chunker', () => {
  it('splits a long paragraph between characters and loses none', () => {
    for (const pad of [0, 1]) {
      const text = 'x'.repeat(pad) + '😀'.repeat(6_000);
      const chunks = chunkText(text);
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.filter((c) => HALF.test(c.content))).toEqual([]);
      expect(chunks.map((c) => c.content).join('')).toBe(text);
    }
  });

  it('overlaps and cuts a profile between characters', () => {
    const paragraph = (pad: number) => 'y'.repeat(pad) + '😀'.repeat(1_500);
    for (const pad of [0, 1]) {
      const chunks = chunkText([paragraph(pad), paragraph(pad), paragraph(pad)].join('\n\n'));
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.filter((c) => HALF.test(c.content))).toEqual([]);
      expect(HALF.test(chunkBusinessProfile('z'.repeat(pad) + '😀'.repeat(3_000))[0].content)).toBe(false);
    }
  });
});

describe('a Yahoo mail', () => {
  const mail = (body: string, subject = 'سلام') => simpleParser([
    'From: a@example.com', 'To: b@example.com', 'Message-ID: <m1@example.com>',
    `Subject: =?utf-8?B?${Buffer.from(subject).toString('base64')}?=`,
    'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(body).toString('base64'), '',
  ].join('\r\n'));

  it('has a snippet of whole characters', async () => {
    const parsed = toYahooParsedMessage(1, await mail(`${'a'.repeat(199)}😀 the rest`));
    expect(parsed.snippet).toBe('a'.repeat(199));
    expect(parsed.textBody).toContain('😀');
  });

  it('is read without the NULs in its subject and text', async () => {
    const parsed = toYahooParsedMessage(1, await mail('H\u0000i\u0000', 'O\u0000K'));
    expect(parsed.textBody?.trim()).toBe('Hi');
    expect(parsed.snippet?.trim()).toBe('Hi');
    expect(parsed.subject).toBe('OK');
  });
});

describe('a support thread subject', () => {
  it('is cut between characters', () => {
    expect(subjectFromBody(`${'s'.repeat(78)}😀 more`)).toBe(`${'s'.repeat(78)}…`);
  });
});
