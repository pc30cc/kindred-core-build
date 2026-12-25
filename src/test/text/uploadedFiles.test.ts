// @vitest-environment node
/**
 * The files customers upload: a text for the AI's knowledge and a server log
 * for the bot analytics. A long run of blanks is read once.
 */
import { describe, expect, it } from 'vitest';
import { parseAiFile } from '../../../server/services/ai-agent/files/parsers.js';
import { parseLogContent } from '../../../server/services/botAnalytics/logParser.js';
import { cpuTime, expectQuickUpTo, full } from './fixtures.js';

describe('uploaded files', () => {
  it('an ordinary text and an ordinary log', async () => {
    expect((await parseAiFile('text/plain', Buffer.from('یک  \t\n\n\n\nدو \t سه  \r\nچهار ')))?.text).toBe('یک\n\nدو \t سه\nچهار');
    const line = '203.0.113.5 - - [10/Sep/2026:14:32:01 +0000] "GET /pricing?a=1   HTTP/1.1" 200 5321 "-" "GPTBot/1.1"';
    expect(parseLogContent(line, 10).lines).toEqual([
      { ip: '203.0.113.5', method: 'GET', path: '/pricing', statusCode: 200, userAgent: 'GPTBot/1.1', timestamp: '2026-09-10T14:32:01.000Z' },
    ]);
  });

  it('a file of blanks', async () => {
    for (const size of [150_000, 5_000_000]) {
      const started = cpuTime();
      await parseAiFile('text/plain', Buffer.from(full(' ', size, 'a', 'b')));
      expect(cpuTime() - started, `${size}`).toBeLessThan(2_000);
    }
  }, 60_000);

  it('a log of one long line', async () => {
    for (const piece of [' ', '\t', ' x', '" ', 'x']) {
      await expectQuickUpTo(5_000_000, (part) => full(piece, part, '1.1.1.1 - - [x] "GET /a'), (log) => parseLogContent(log, 10), piece);
    }
  }, 60_000);
});
