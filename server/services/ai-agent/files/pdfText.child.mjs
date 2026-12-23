/**
 * Child process of pdfText.ts: takes one PDF from its parent and answers its
 * text. The parent ends it once it has the answer; it also ends when the parent
 * is gone. It has no environment, and it asks no network or database.
 *
 * Plain JavaScript, so it starts the same under tsx, vitest and node, and
 * nothing but pdf-parse (and what that imports) is loaded into it.
 */
process.once('disconnect', () => process.exit(0));
process.once('message', async ({ data, maxChars, softTimeoutMs }) => {
  const started = Date.now();
  let parser = null;
  let answer;
  try {
    const mod = await import('pdf-parse').catch((err) => ({ importError: err }));
    const PDFParse = mod.PDFParse || mod.default?.PDFParse;
    if (!PDFParse) {
      answer = { ok: false, unavailable: true, message: mod.importError?.message || 'PDFParse export missing' };
    } else {
      parser = new PDFParse({ data: new Uint8Array(data) });
      const pages = [];
      let length = 0;
      let total = 1;
      let truncated = false;
      for (let n = 1; n <= total; n++) {
        if (length > maxChars || Date.now() - started > softTimeoutMs) { truncated = true; break; }
        const read = await parser.getText({ partial: [n] });
        total = read.total;
        const text = read.pages[0]?.text || '';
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
