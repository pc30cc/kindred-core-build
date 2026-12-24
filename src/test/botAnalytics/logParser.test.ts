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

describe('the time of a visit', () => {
  const jsonLine = (fields: Record<string, unknown>) =>
    parseOne(JSON.stringify({ ip: '203.0.113.5', path: '/pricing', status: 200, userAgent: GPTBOT, ...fields }))?.timestamp ?? null;

  it('reads a number of seconds, milliseconds, microseconds or nanoseconds', () => {
    const at = '2025-09-10T14:32:01.000Z';
    expect(jsonLine({ timestamp: 1757514721 })).toBe(at);
    expect(jsonLine({ timestamp: 1757514721000 })).toBe(at);
    expect(jsonLine({ timestamp: 1757514721000000 })).toBe(at);
    expect(jsonLine({ EdgeStartTimestamp: 1757514721000000000 })).toBe(at);
  });

  it('reads the same numbers written as text, with a fraction or not', () => {
    expect(jsonLine({ timestamp: '1757514721' })).toBe('2025-09-10T14:32:01.000Z');
    expect(jsonLine({ msec: '1757514721.250' })).toBe('2025-09-10T14:32:01.250Z');
  });

  it("reads an ISO time and the combined format's own, in every field an exporter may use", () => {
    expect(jsonLine({ '@timestamp': '2026-09-10T14:32:01+03:30' })).toBe('2026-09-10T11:02:01.000Z');
    expect(jsonLine({ time: '10/Sep/2026:14:32:01 +0000' })).toBe('2026-09-10T14:32:01.000Z');
    expect(jsonLine({ time_local: '10/Sep/2026:14:32:01 +0330' })).toBe('2026-09-10T11:02:01.000Z');
    expect(parseOne(`203.0.113.5 - - [2026-09-10T14:32:01+00:00] "GET / HTTP/1.1" 200 1 "-" "${GPTBOT}"`)?.timestamp)
      .toBe('2026-09-10T14:32:01.000Z');
  });

  it('passes over a field that holds no time (a duration) to the one that does', () => {
    expect(jsonLine({ time: 0.034, datetime: '2026-09-10T14:32:01Z' })).toBe('2026-09-10T14:32:01.000Z');
  });

  it('a line without a readable time counts as unparsed, never as a visit of now', () => {
    expect(jsonLine({})).toBeNull();
    expect(jsonLine({ time: 0.034 })).toBeNull();
    expect(jsonLine({ timestamp: 'yesterday' })).toBeNull();
    expect(jsonLine({ timestamp: 1e30 })).toBeNull();
    expect(parseOne(`203.0.113.5 - - [-] "GET / HTTP/1.1" 200 1 "-" "${GPTBOT}"`)).toBeNull();
  });
});
