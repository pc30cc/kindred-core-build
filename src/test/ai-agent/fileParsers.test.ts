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
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { parseAiFile } from '../../../server/services/ai-agent/files/parsers';
import { extractPdfText, PDF_TEXT_LIMITS } from '../../../server/services/ai-agent/files/pdfText';
import { OPS, rtlPageText } from '../../../server/services/ai-agent/files/pdfRtlText.mjs';

function pdf(pageStreams: string[], fontObjects: string[] = []): Buffer {
  const fonts = fontObjects.length ? `/F2 ${4 + pageStreams.length * 2} 0 R` : '';
  const objects: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from(`<< /Type /Pages /Count ${pageStreams.length} /Kids [${pageStreams.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ];
  pageStreams.forEach((stream, i) => {
    const data = deflateSync(Buffer.from(stream), { level: 9 });
    objects.push(
      Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R ${fonts} >> >> /Contents ${5 + i * 2} 0 R >>`),
      Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, Buffer.from('\nendstream')]),
    );
  });
  objects.push(...fontObjects.map((o) => Buffer.from(o.replace(/@(\d+)/g, (_, n) => `${4 + pageStreams.length * 2 + Number(n)} 0 R`))));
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

/** A word as it stands on paper: its glyphs from left to right. */
const rtl = (word: string) => [...word].reverse();

/**
 * One PDF whose /F2 has a glyph of its own for every text it is asked to draw
 * (a letter, a letter's shape, a ligature), 12 points high and 6 wide; a space
 * is 3 wide, a mark and the joiner nothing. `draw` gets the maker of a
 * glyph string (`<0001...>`) and returns the page's stream.
 */
function drawn(draw: (glyphs: (...texts: string[]) => string) => string, more: string[] = []): Buffer {
  const codes = new Map<string, number>();
  const hex = (n: number) => n.toString(16).padStart(4, '0');
  const stream = draw((...texts) => `<${texts.map((text) => {
    if (!codes.has(text)) codes.set(text, codes.size + 1);
    return hex(codes.get(text)!);
  }).join('')}>`);
  const width = (text: string) => (/^[\p{M}\u200c\ufc60]$/u.test(text) ? 0 : text === ' ' ? 250 : 500);
  const all = [...codes];
  const map = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapType 2 def\n'
    + '1 begincodespacerange <0000> <ffff> endcodespacerange\n'
    + `${all.length} beginbfchar\n${all.map(([text, code]) => `<${hex(code)}> <${Buffer.from(text, 'utf16le').swap16().toString('hex')}>`).join('\n')}\nendbfchar\n`
    + 'endcmap end end';
  return pdf([stream, ...more], [
    '<< /Type /Font /Subtype /Type0 /BaseFont /Persian /Encoding /Identity-H /DescendantFonts [@1] /ToUnicode @3 >>',
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Persian /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor @2 /W [${all.map(([text, code]) => `${code} [${width(text)}]`).join(' ')}] >>`,
    '<< /Type /FontDescriptor /FontName /Persian /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>',
    `<< /Length ${map.length} >>\nstream\n${map}\nendstream`,
  ]);
}

const readText = async (file: Buffer) => (await parseAiFile('application/pdf', file)).text;

describe('AI Agent PDF text', () => {
  it('is the text of its pages, in order', async () => {
    const parsed = await parseAiFile('application/pdf', pdf([textPage('Opening hours'), textPage('Return policy')]));
    expect(parsed).toMatchObject({ text: 'Opening hours\n\nReturn policy', pageCount: 2, parser: 'pdf', warnings: [] });
  }, 30_000);

  describe('of a page written from right to left', () => {
    /** The page's text when each of these lines is drawn from the left, a glyph or (as an array) several at a time. */
    const linesDrawn = (lines: string[][], more?: string[]) => readText(drawn((glyphs) => `BT /F2 12 Tf 72 720 Td 14 TL ${
      lines.map((line) => `${glyphs(...line)} Tj T*`).join(' ')} ET`, more));

    it('a line drawn glyph by glyph from the left is read from the right, in the letters themselves', async () => {
      // As a browser prints it: every shape placed on its own, the joiner a space that takes no room.
      const shapes = ['\ufe8e', '\ufedf', '\ufe8e', '\ufb90', ' ', '\ufea9', '\ufeee', '\ufeb7', 'joiner', '\ufbfd', '\ufee3'];
      const file = drawn((glyphs) => {
        let x = 72;
        const shown = shapes.map((shape) => {
          const at = `1 0 0 1 ${x} 720 Tm ${glyphs(shape === 'joiner' ? ' ' : shape)} Tj`;
          x += shape === 'joiner' ? 0 : shape === ' ' ? 3 : 6;
          return at;
        });
        return `BT /F2 12 Tf ${shown.join(' ')} ET`;
      });
      expect(await readText(file)).toBe('می\u200cشود کالا');
    }, 30_000);

    it('a joiner without a glyph of its own shows in the shape before it', async () => {
      expect(await linesDrawn([['\ufea9', '\ufeee', '\ufeb7', '\ufbfd', '\ufee3', ' ', '\ufbfd', '\ufee7', '\ufe8e', '\ufee4', '\ufbfe']]))
        .toBe('یمانی می\u200cشود');
    }, 30_000);

    it('a lam-alef drawn as one glyph keeps its order, and a kerned word stays one', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 72 720 Td [${glyphs('ا', 'لا', 'ب')} 60 ${glyphs(' ')} -40 ${glyphs('لا', 'ا', 'ک')}] TJ ET`);
      expect(await readText(file)).toBe('کالا بلاا');
    }, 30_000);

    it('pieces of a line drawn out of order stand where they are drawn', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 1 0 0 1 72 720 Tm ${glyphs(...rtl('مشتری'))} Tj 1 0 0 1 123 720 Tm ${glyphs(...rtl('سلام'))} Tj `
        + `1 0 0 1 106 720 Tm ${glyphs(...rtl('به'))} Tj 1 0 0 1 72 700 Tm ${glyphs(...rtl('خوش'))} Tj ET`);
      expect(await readText(file)).toBe('سلام به مشتری\nخوش');
    }, 30_000);

    it('Latin words and numbers inside the line keep their own order', async () => {
      expect(await linesDrawn([
        ['.', ...rtl('است'), ' ', ...'256GB', ' ', ...rtl('با'), ' ', ...'Galaxy S24', ' ', ...rtl('گوشی')],
        ['.', ...rtl('دارد'), ' ', ...'%', ...'۲۰', ' ', ...rtl('تا'), ' ', ...'۱۴۰۳/۱۰/۰۴', ' ', ...rtl('از')],
        [...rtl('تعطیل'), ' ', '؛', ...'17:30', ' ', ...rtl('تا'), ' ', ...'9:00', ' ', ...rtl('از')],
      ])).toBe('گوشی Galaxy S24 با 256GB است.\nاز ۱۴۰۳/۱۰/۰۴ تا ۲۰% دارد.\nاز 9:00 تا 17:30؛ تعطیل');
    }, 30_000);

    it('a phone number is read from its area code, on whichever side of the line that stands', async () => {
      expect(await linesDrawn([
        [...'12345678-021', ' ', ':', ...rtl('تلفن')],
        [...'021-12345678', ' ', ':', ...rtl('تلفن')],
        [...'+98 21 1234', ' ', ':', ...rtl('تلفن')],
        [...'۶۷۸۹ ۳۴۵ ۰۹۱۲', ' ', ':', ...rtl('همراه')],
      ])).toBe('تلفن: 021-12345678\nتلفن: 021-12345678\nتلفن: +98 21 1234\nهمراه: ۰۹۱۲ ۳۴۵ ۶۷۸۹');
    }, 30_000);

    it('brackets open before they close, whether the file names the glyph or the text', async () => {
      const asDrawn = await linesDrawn([['.', ...rtl('است'), ' ', '(', ...'S24', ' ', ...rtl('مدل'), ')', ' ', ...rtl('گوشی')], ['«', ...rtl('ذخیره'), '»']]);
      const asWritten = await linesDrawn([['.', ...rtl('است'), ' ', ')', ...'S24', ' ', ...rtl('مدل'), '(', ' ', ...rtl('گوشی')], ['»', ...rtl('ذخیره'), '«']]);
      expect(asDrawn).toBe('گوشی (مدل S24) است.\n«ذخیره»');
      expect(asWritten).toBe(asDrawn);
    }, 30_000);

    it('the cells of a row stand in reading order, the first one from the right', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 1 0 0 1 300 720 Tm ${glyphs(...rtl('محصول'))} Tj 1 0 0 1 72 720 Tm ${glyphs(...rtl('قیمت'))} Tj `
        + `1 0 0 1 300 700 Tm ${glyphs(...'Galaxy S24')} Tj 1 0 0 1 72 700 Tm ${glyphs(...'45,000,000')} Tj ET`);
      expect(await readText(file)).toBe('محصول\tقیمت\nGalaxy S24\t45,000,000');
    }, 30_000);

    it('a line of Latin words stays one from left to right, also stretched to the width of the page', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 72 740 Td ${glyphs(...rtl('راهنمای فروشگاه و پرداخت'))} Tj 0 -20 Td ${glyphs(...'The word ', ...rtl('سلام'), ...' means hello.')} Tj `
        + `0 -20 Td [${'We are here now'.split(' ').map((word) => glyphs(...word)).join(' -1400 ')}] TJ ET`);
      expect(await readText(file)).toBe('راهنمای فروشگاه و پرداخت\nThe word سلام means hello.\nWe are here now');
    }, 30_000);

    it('a mark goes to the letter it is drawn with', async () => {
      // «نسخهٔ» and «سَلام»: the mark before its letter, as the glyphs run from the left.
      const file = drawn((glyphs) => `BT /F2 12 Tf 72 720 Td ${glyphs('\u0654', 'ه', 'خ', 'س', 'ن')} Tj 0 -20 Td ${glyphs('م', 'ا', 'ل')} Tj 4 Ts ${glyphs('\u064e')} Tj 0 Ts ${glyphs('س')} Tj ET`);
      expect(await readText(file)).toBe('نسخهٔ\nسَلام');
    }, 30_000);

    it('a scanned page, its words laid from the right in a mirror, reads the same', async () => {
      const file = drawn((glyphs) => `BT 3 Tr /F2 12 Tf -1 0 0 1 200 720 Tm ${glyphs(...'کالا', ' ', ...'موجود', ' ', ...'است')} Tj ET`);
      expect(await readText(file)).toBe('کالا موجود است');
    }, 30_000);

    it('a letter drawn over itself is one, also as a shadow beside it', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 74 718 Td ${glyphs(...rtl('سلام'))} Tj -2 2 Td ${glyphs(...rtl('سلام'))} Tj ET`);
      expect(await readText(file)).toBe('سلام');
    }, 30_000);

    it('a small raised or lowered figure stays in its line', async () => {
      // The figure half a letter's height off the line, first one, then the other way, and at the line's left end.
      const file = drawn((glyphs) => `BT /F2 12 Tf 72 720 Td /F2 10 Tf 6 Ts ${glyphs('۲')} Tj 0 Ts /F2 12 Tf ${glyphs(...rtl('متر'), ' ', ...rtl('و'), ' ', 'O')} Tj `
        + `/F2 10 Tf -6 Ts ${glyphs('2')} Tj 0 Ts /F2 12 Tf ${glyphs('H')} Tj 0 -14 Td ${glyphs(...rtl('بعد'))} Tj ET`);
      expect(await readText(file)).toBe('O2H و متر۲\nبعد');
    }, 30_000);

    it('the narrow cells of a tight table are apart', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 72 740 Td ${glyphs(...rtl('راهنمای قیمت'))} Tj 0 -20 Td [${glyphs('۲')} -800 ${glyphs(...'$1,199.00')} -800 ${glyphs(...'Galaxy S24', ' ', ...rtl('گوشی'))} -800 ${glyphs('۱')}] TJ ET`);
      expect(await readText(file)).toBe('راهنمای قیمت\n۱\tگوشی Galaxy S24\t$1,199.00\t۲');
      // A typewriter's space beside narrower ones is none.
      const code = drawn((glyphs) => `BT /F2 12 Tf 72 720 Td [${glyphs(...rtl('اجرا'))} 0 ${glyphs(' ', ...'npm')} -600 ${glyphs(...'install', ' ', ...rtl('دستور'))}] TJ ET`);
      expect(await readText(code)).toBe('دستور npm install اجرا');
    }, 30_000);

    it('a currency sign stays on its side of the number', async () => {
      expect(await linesDrawn([
        [...'25$', ' ', ':', ...rtl('قیمت')],
        [...'₪1,250.00', ' ', ':', ...rtl('מחיר')],
        [...'€199'],
      ])).toBe('قیمت: $25\nמחיר: ₪1,250.00\n€199');
    }, 30_000);

    it('what belongs to a Latin word goes with it, what belongs to the line does not', async () => {
      expect(await linesDrawn([
        [...'macOS (Sonoma)', ' ', ...rtl('و'), ' ', '+', ...'iOS 17.2, Android 14', ' ', '،', ...'۱۱', ' ', ...rtl('ویندوز')],
        [...'https://', ' ', ...rtl('نشانی')],
        [...rtl('نوروز'), ' ', ...'OFF-20%', ' ', ':', ...rtl('کد')],
        [...'WordPress .... ۱۲', ' ', ...rtl('نصب')],
        [...'WordPress', ' ', ...rtl('و'), ' ', ...'WooCommerce'],
        [...rtl('راهنمای خرید و نصب و پشتیبانی برای همهٔ مشتریان فروشگاه')],
      ])).toBe('ویندوز ۱۱، iOS 17.2, Android 14+ و macOS (Sonoma)\nنشانی https://\nکد: OFF-20% نوروز\nنصب WordPress .... ۱۲\nWooCommerce و WordPress\nراهنمای خرید و نصب و پشتیبانی برای همهٔ مشتریان فروشگاه');
    }, 30_000);

    it('Persian words after a Latin one on an English page follow it, their number behind them', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 72 720 Td ${glyphs(...'You can return any product within the first month')} Tj 0 -20 Td ${glyphs(...'Contact:', ' ', ...'۱۲۳-۰۲۱', ' ', ...rtl('تلفن'), ' ', '،', ...rtl('نمونه'))} Tj ET`);
      expect(await readText(file)).toBe('You can return any product within the first month\nContact: نمونه، تلفن ۰۲۱-۱۲۳');
    }, 30_000);

    it('a bracket without its pair opens or closes its word', async () => {
      expect(await linesDrawn([[...rtl('نخست'), ' ', ')', '1']])).toBe('1) نخست');
      expect(await linesDrawn([[...rtl('نخست'), ' ', '(', '1']])).toBe('1) نخست');
      // Also beside a Latin word.
      for (const bracket of '()') expect(await linesDrawn([[...'iOS', bracket, ' ', ...rtl('نسخه')]])).toBe('نسخه (iOS');
    }, 30_000);

    it('two vowels in one shape are marks, not a letter', async () => {
      expect(await linesDrawn([['ب', '\ufc60', 'ر']])).toBe('رَّب');
    }, 30_000);

    it('a restored state has its place in the text again', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 1 0 0 1 90 720 Tm q 1 0 0 1 72 600 Tm ${glyphs(...rtl('پایین'))} Tj Q ${glyphs(...rtl('سلام'))} Tj 1 0 0 1 72 720 Tm ${glyphs(...rtl('به'), ' ')} Tj ET`);
      expect(await readText(file)).toBe('پایین\nسلام به');
    }, 30_000);

    it('drawings too large to be held leave the text as pdf.js gives it', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 72 720 Td ${glyphs(...rtl('کالا'), ' ', ...rtl('سلام'))} Tj ET ${'0 0 m 9 9 l S '.repeat(300_000)}`);
      const whole = await extractPdfText(file, { ...PDF_TEXT_LIMITS, maxChars: 1000 });
      expect(whole.text).toBe('سلام کالا');
      const small = await extractPdfText(file, { ...PDF_TEXT_LIMITS, maxChars: 1000, maxHeapMb: 100 });
      expect(small).toMatchObject({ pageCount: 1, truncated: false });
      expect(small.text).toContain('سلام');
    }, 60_000);

    describe('from its operators', () => {
      type Glyph = { unicode: string; width: number; fontChar: string };
      const word = (text: string): Glyph[] => rtl(text).map((c) => ({ unicode: c, width: c === ' ' ? 250 : 500, fontChar: c }));
      const objects: Record<string, unknown> = { f: { loadedName: 'f', fontMatrix: [0.001, 0, 0, 0.001, 0, 0] }, 'f_path_-': 'M0 0L9 9' };
      const read = (...operators: [keyof typeof OPS, ...unknown[]][]) => rtlPageText({
        fnArray: operators.map(([name]) => OPS[name]), argsArray: operators.map(([, ...args]) => args),
      }, (name: string) => objects[name], [0, 0, 612, 792]);
      const at = (x: number, y: number) => ['setTextMatrix', [1, 0, 0, 1, x, y]] as ['setTextMatrix', number[]];

      it('a shape without a character joins the letters it stands between, an empty one does not', () => {
        const unnamed = (fontChar: string): Glyph => ({ unicode: '\u0004', width: 400, fontChar });
        expect(read(['beginText'], ['setFont', 'f', 12], at(72, 720), ['showText', [...word('لام'), unnamed('-'), unnamed('-'), ...word('س'), unnamed(' '), ...word('به')]]))
          .toBe('به سلام');
      });

      it('what lies outside the page or in a mask is not its text', () => {
        const mask = { smask: { subtype: 'Alpha' } };
        expect(read(['beginText'], ['setFont', 'f', 12], at(700, 720), ['showText', word('بیرون')],
          ['beginGroup', mask], at(72, 700), ['showText', word('ماسک')], ['endGroup', mask],
          ['beginGroup', {}], at(72, 680), ['showText', word('متن')], ['endGroup', {}])).toBe('متن');
      });

      it('a font set by a graphics state is the font', () => {
        expect(read(['beginText'], ['setGState', [['LW', 1], ['Font', ['f', 12]]]], at(72, 720), ['showText', word('سلام')])).toBe('سلام');
      });
    });

    it('leaves a page without such letters as it is', async () => {
      const file = drawn((glyphs) => `BT /F2 12 Tf 72 720 Td ${glyphs(...rtl('سلام'))} Tj ET`, [textPage('Return policy \\(2026\\)'), textPage('one'), textPage('two')]);
      expect(await readText(file)).toBe('سلام\n\nReturn policy (2026)\n\none\n\ntwo');
    }, 30_000);

    it('knows the operators of the pdf.js that reads the file', async () => {
      const pdfjs = createRequire(createRequire(import.meta.url).resolve('pdf-parse')).resolve('pdfjs-dist/legacy/build/pdf.mjs');
      const { OPS: theirs } = await import(/* @vite-ignore */ pathToFileURL(pdfjs).href);
      expect(theirs).toMatchObject(OPS);
    }, 30_000);
  });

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
