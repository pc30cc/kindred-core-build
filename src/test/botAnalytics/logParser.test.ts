/**
 * The access-log parser (server/services/botAnalytics/logParser.ts): what a
 * line of an uploaded log becomes, and what reading it may cost.
 */
import { describe, expect, it } from 'vitest';
import { parseLogContent } from '../../../server/services/botAnalytics/logParser';

const GPTBOT = 'Mozilla/5.0 (compatible; GPTBot/1.1; +https://openai.com/gptbot)';

/** One line's parse, or null when the line counts as unparsed. */
function parseOne(line: string) {
  const out = parseLogContent(line, 10);
  expect(out.totalLines).toBe(1);
  expect(out.lines.length + out.unparsedLines).toBe(1);
  return out.lines[0] ?? null;
}

describe('combined log lines', () => {
  it('a line gives its address, method, path without the query, status, agent and time', () => {
    expect(parseOne(`203.0.113.5 - - [10/Sep/2026:14:32:01 +0330] "GET /pricing?utm=1 HTTP/1.1" 200 5321 "-" "${GPTBOT}"`)).toEqual({
      ip: '203.0.113.5',
      method: 'GET',
      path: '/pricing',
      statusCode: 200,
      userAgent: GPTBOT,
      timestamp: '2026-09-10T11:02:01.000Z',
    });
  });

  it('reads a path holding an escaped quote, and any spacing before the protocol', () => {
    expect(parseOne(`203.0.113.5 - - [10/Sep/2026:14:32:01 +0000] "GET /a\\"b   HTTP/1.1" 404 0 "-" "${GPTBOT}"`))
      .toMatchObject({ path: '/a\\"b', statusCode: 404 });
  });

  it('a long run of spaces costs one pass over the line', () => {
    // One pass takes milliseconds; one pass per space takes many seconds.
    const started = performance.now();
    expect(parseOne(`203.0.113.5 - - [10/Sep/2026:14:32:01 +0000] "GET /${' '.repeat(120_000)}`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
