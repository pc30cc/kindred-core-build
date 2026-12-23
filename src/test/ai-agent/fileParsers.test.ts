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
  it.runIf(process.platform === 'linux')('a reader over its memory is ended', async () => {
    // Less than pdf.js itself takes: over it as soon as the (long) work begins.
    await expect(extractPdfText(pdf([heavyPage(60)]), { ...PDF_TEXT_LIMITS, maxChars: 1000, maxRssMb: 80 }))
      .rejects.toMatchObject({ reason: 'memory_limit' });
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

describe('the encoding of a text file', () => {
  /** `text` in a Windows code page, as Excel saves a CSV. */
  const inCodePage = (codePage: string, text: string) => {
    const letters = new TextDecoder(codePage).decode(Uint8Array.from({ length: 256 }, (_, byte) => byte));
    return Buffer.from(Array.from(text, (letter) => {
      const byte = letters.indexOf(letter);
      if (byte < 0) throw new Error(`${letter} is not in ${codePage}`);
      return byte;
    }));
  };
  const swapped = (utf16: Buffer) => Buffer.from(utf16).swap16();
  const PERSIAN = 'نام کالا,قيمت\nگوشي Samsung A15,12000000\nکابل USB-C چرمي,250000';
  const TURKISH = 'Ürün,Açıklama\nIŞIKLI ÇAKMAK,"Şarj edilebilir, ağır gövde"';
  const FRENCH = 'Café crème, 3,50 \u20ac \u2019\u00e0 emporter\u2019';

  it.each([
    ['UTF-16 (Notepad\'s "Unicode")', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(PERSIAN, 'utf16le')]), PERSIAN],
    ['UTF-16, big-endian', Buffer.concat([Buffer.from([0xfe, 0xff]), swapped(Buffer.from(PERSIAN, 'utf16le'))]), PERSIAN],
    ['UTF-8 with its mark', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(PERSIAN)]), PERSIAN],
    ['UTF-8', Buffer.from(PERSIAN), PERSIAN],
  ])('%s is read as it says', async (_name, file, text) => {
    expect(await parseAiFile('text/csv', file)).toMatchObject({ text, warnings: [] });
  });

  it.each([
    ['Persian', 'windows-1256', PERSIAN],
    ['Turkish', 'windows-1254', TURKISH],
    ['French', 'windows-1252', FRENCH],
    ['an English text with one typographic quote', 'windows-1252', 'Today\u2019s price list'],
  ])('a Windows code page is told from the text: %s', async (_name, codePage, text) => {
    for (const mime of ['text/plain', 'text/csv', 'text/markdown']) {
      expect(await parseAiFile(mime, inCodePage(codePage, text))).toMatchObject({ text, warnings: ['encoding_guessed'] });
    }
  });

  it('a few broken bytes leave the rest of a UTF-8 file as it is', async () => {
    const lines = Array.from({ length: 8 }, () => Buffer.concat([Buffer.from('قيمت'), Buffer.from([0xd9, 0x20])]));
    const parsed = await parseAiFile('text/plain', Buffer.concat(lines));
    expect(parsed.text.match(/قيمت/g)).toHaveLength(8);
    expect(parsed.warnings).toEqual([]);
  });
});
