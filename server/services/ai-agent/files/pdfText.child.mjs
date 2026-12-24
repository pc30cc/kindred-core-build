/**
 * Child process of pdfText.ts: takes one PDF from its parent and answers its
 * text. The parent ends it once it has the answer; it also ends when the parent
 * is gone. It has no environment, and it asks no network or database.
 *
 * Plain JavaScript, so it starts the same under tsx, vitest and node, and
 * nothing but pdf-parse (with what that imports) and pdfRtlText.mjs is loaded
 * into it.
 */
import { hasRtlLetters, rtlPageText } from './pdfRtlText.mjs';

/** A page with right-to-left letters, read from its glyphs; null when that cannot be done. */
async function rtlText(parser, n) {
  try {
    const page = await (await parser.load()).getPage(n);
    const operators = await page.getOperatorList({ annotationMode: 0 });
    const text = rtlPageText(operators, (name) => page.commonObjs.has(name) && page.commonObjs.get(name), page.view);
    page.cleanup();
    return text;
  } catch {
    return null;
  }
}

process.once('disconnect', () => process.exit(0));
process.once('message', async ({ data, maxChars, softTimeoutMs, glyphs }) => {
  const started = Date.now();
  let parser = null;
  let answer;
  try {
    const mod = await import('pdf-parse').catch((err) => ({ importError: err }));
    const PDFParse = mod.PDFParse || mod.default?.PDFParse;
    if (!PDFParse) {
      answer = { ok: false, unavailable: true, message: mod.importError?.message || 'PDFParse export missing' };
    } else {
      // Of a page only its text is wanted: no picture is decoded, no font drawn.
      parser = new PDFParse({ data: new Uint8Array(data), maxImageSize: 1, disableFontFace: true });
      const pages = [];
      let length = 0;
      let total = 1;
      let truncated = false;
      let told = false;
      for (let n = 1; n <= total; n++) {
        if (length > maxChars || Date.now() - started > softTimeoutMs) { truncated = true; break; }
        const read = await parser.getText({ partial: [n] });
        total = read.total;
        let text = read.pages[0]?.text || '';
        if (glyphs && hasRtlLetters(text)) {
          if (!told) process.send({ fromGlyphs: told = true });
          text = (await rtlText(parser, n)) ?? text;
        }
        pages.push(text);
        length += text.length;
      }
      const text = pages.join('\n\n');
      answer = {
        ok: true,
        text: text.slice(0, maxChars),
        pageCount: total,
        truncated: truncated || text.length > maxChars,
      };
    }
  } catch (err) {
    answer = { ok: false, message: err?.message || 'pdf_parse_failed' };
  } finally {
    await parser?.destroy().catch(() => {});
  }
  process.send(answer);
});
