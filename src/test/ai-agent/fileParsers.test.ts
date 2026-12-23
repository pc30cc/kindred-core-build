// @vitest-environment node
/**
 * AI Agent files: the text a parser hands to the index, and what one file may
 * cost the process that serves every workspace's files.
 *
 * A PDF is read in a child process (pdfText.ts): its size does not tell the
 * work in it, so the parent keeps running while it is read and ends it at a
 * time or a memory limit. The PDFs here are written by hand, one content
 * stream per page.
 */
import { describe, it, expect } from 'vitest';
import { deflateSync } from 'node:zlib';
import { parseAiFile } from '../../../server/services/ai-agent/files/parsers';
import { extractPdfText, PDF_TEXT_LIMITS } from '../../../server/services/ai-agent/files/pdfText';

function pdf(pageStreams: string[]): Buffer {
  const objects: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from(`<< /Type /Pages /Count ${pageStreams.length} /Kids [${pageStreams.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ];
  pageStreams.forEach((stream, i) => {
    const data = deflateSync(Buffer.from(stream), { level: 9 });
    objects.push(
      Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`),
      Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, Buffer.from('\nendstream')]),
    );
  });
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  let at = parts[0].length;
  objects.forEach((object, i) => {
    offsets.push(at);
    const part = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')]);
    parts.push(part);
    at += part.length;
  });
  parts.push(Buffer.from(
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF`,
  ));
  return Buffer.concat(parts);
}

const textPage = (text: string) => `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
/** A page of `mb` MB of drawing operators, a few dozen KB in the file. */
const heavyPage = (mb: number) => `BT /F1 12 Tf 72 720 Td ${'(aaaaaaaaaa) Tj '.repeat((mb * 1e6) / 16)} ET`;

describe('AI Agent PDF text', () => {
  it('is the text of its pages, in order', async () => {
    const parsed = await parseAiFile('application/pdf', pdf([textPage('Opening hours'), textPage('Return policy')]));
    expect(parsed).toMatchObject({ text: 'Opening hours\n\nReturn policy', pageCount: 2, parser: 'pdf', warnings: [] });
  }, 30_000);

  it('a PDF of pictures only has no text, not a list of page numbers', async () => {
    await expect(parseAiFile('application/pdf', pdf(['0 0 m 10 10 l S', '0 0 m 10 10 l S'])))
      .rejects.toMatchObject({ code: 'no_text_extracted' });
  }, 30_000);

  it('a file that is not a PDF is a failed parse', async () => {
    await expect(parseAiFile('application/pdf', Buffer.from('%PDF-1.4 not really')))
      .rejects.toMatchObject({ code: 'pdf_parse_failed' });
  }, 30_000);

  it('stops at the character cap without reading the pages after it', async () => {
    const read = await extractPdfText(
      pdf([textPage('one'), textPage('two two two'), textPage('three')]),
      { ...PDF_TEXT_LIMITS, maxChars: 10 },
    );
    expect(read).toEqual({ text: 'one\n\ntwo t', pageCount: 3, truncated: true });
  }, 30_000);

  it('a page with too much work in it is ended, and this process keeps running meanwhile', async () => {
    let beats = 0;
    const heartbeat = setInterval(() => { beats += 1; }, 50);
    try {
      await expect(extractPdfText(pdf([heavyPage(60)]), { ...PDF_TEXT_LIMITS, maxChars: 1000, timeoutMs: 2000 }))
        .rejects.toMatchObject({ reason: 'time_limit' });
    } finally {
      clearInterval(heartbeat);
    }
    expect(beats).toBeGreaterThan(10);
  }, 30_000);

  // Resident memory is read from /proc; elsewhere only the heap cap holds.
  it.runIf(process.platform === 'linux')('a page that needs too much memory is ended', async () => {
    const limits = { ...PDF_TEXT_LIMITS, maxChars: 1000, maxRssMb: 160 };
    expect((await extractPdfText(pdf([textPage('light')]), limits)).text).toBe('light');
    await expect(extractPdfText(pdf([heavyPage(60)]), limits)).rejects.toMatchObject({ reason: 'memory_limit' });
  }, 60_000);

  it('a reader that is gone without an answer is a failure, not a wait', async () => {
    await expect(extractPdfText(pdf([textPage('x')]), { ...PDF_TEXT_LIMITS, maxChars: 1000, maxHeapMb: 4 }))
      .rejects.toMatchObject({ reason: 'ended' });
  }, 30_000);
});

describe('AI Agent text files', () => {
  it('a long run of spaces is read in the time of its length', async () => {
    const started = Date.now();
    const parsed = await parseAiFile('text/plain', Buffer.from(`a  \t\nb${' '.repeat(300_000)}c \n\n\n\nd  `));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(parsed.text.startsWith('a\nb ')).toBe(true);
    expect(parsed.text.endsWith(' c\n\nd')).toBe(true);
  }, 20_000);
});
