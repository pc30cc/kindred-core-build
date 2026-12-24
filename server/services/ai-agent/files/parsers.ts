/**
 * AI Agent — file parsers (TXT, MD, CSV, PDF).
 *
 * Strict, self-contained, no OCR, no remote fetch, no macros, no embedded
 * file extraction, no execution. Cap output at MAX_TEXT_CHARS.
 */

import { errorMessage } from '../../../lib/errorMessage.js';
import { extractPdfText, PdfTextError, PDF_TEXT_LIMITS, type PdfText } from './pdfText.js';

const MAX_TEXT_CHARS = 2_000_000;

export type ParserName = 'txt' | 'markdown' | 'csv' | 'pdf';

export interface ParseResult {
  text: string;
  pageCount?: number;
  parser: ParserName;
  warnings: string[];
  textLength: number;
}

export class ParseError extends Error {
  code: string;
  constructor(code: string, message?: string) {
    super(message || code);
    this.code = code;
  }
}

const TEXT_MIMES = new Set(['text/plain']);
const MD_MIMES = new Set(['text/markdown', 'text/x-markdown', 'application/x-markdown']);
const CSV_MIMES = new Set(['text/csv', 'application/csv', 'application/vnd.ms-excel']);
const PDF_MIMES = new Set(['application/pdf']);

export const SUPPORTED_MIMES: string[] = [
  ...TEXT_MIMES, ...MD_MIMES, ...CSV_MIMES, ...PDF_MIMES,
];

export function isSupportedMime(mime: string): boolean {
  return SUPPORTED_MIMES.includes((mime || '').toLowerCase());
}

export function parserFor(mime: string): ParserName | null {
  const m = (mime || '').toLowerCase();
  if (TEXT_MIMES.has(m)) return 'txt';
  if (MD_MIMES.has(m)) return 'markdown';
  if (CSV_MIMES.has(m)) return 'csv';
  if (PDF_MIMES.has(m)) return 'pdf';
  return null;
}

/** A line without its trailing spaces and tabs; a regex would rescan a long run of them from each of its characters. */
function trimLineEnd(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end -= 1;
  return end === line.length ? line : line.slice(0, end);
}

function normalizeText(s: string): string {
  if (!s) return '';
  // Strip control chars except \n \t
  const cleaned = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return cleaned
    .replace(/\r\n?/g, '\n')
    .split('\n').map(trimLineEnd).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function capText(text: string, warnings: string[]): string {
  if (text.length > MAX_TEXT_CHARS) {
    warnings.push('text_truncated');
    return text.slice(0, MAX_TEXT_CHARS);
  }
  return text;
}

/** The byte order marks Notepad ("Unicode") and Excel ("Unicode text", CSV UTF-8) start a file with. */
const BYTE_ORDER_MARKS: Array<[encoding: string, mark: number[]]> = [
  ['utf-8', [0xef, 0xbb, 0xbf]], ['utf-16le', [0xff, 0xfe]], ['utf-16be', [0xfe, 0xff]],
];
const NOT_ASCII = /[\u0080-\uffff]/g;
const ARABIC_WORD = /[\u0621-\u064a\u067e\u0686\u0698\u06a9\u06af]{2,}/g;
const ARABIC_IN_LATIN_WORD = /[a-z][\u0621-\u064a\u067e\u0686\u0698\u06a9\u06af]|[\u0621-\u064a\u067e\u0686\u0698\u06a9\u06af][a-z]/gi;

const countOf = (text: string, what: RegExp): number => (text.match(what) || []).length;

/**
 * The text of a file whose encoding nobody states. Its byte order mark says
 * it, else it is UTF-8 when it reads as that (a few broken characters among
 * whole ones included). The rest is a Windows code page, as Excel saves a
 * CSV: 1256 for Persian and Arabic, else 1254, which is Western European
 * with the Turkish letters. Read as 1256, a Latin text has single Arabic
 * letters inside its words; a Persian one has words of them. That last step
 * is a guess and says so.
 */
function decodeText(buf: Buffer, warnings: string[]): string {
  const marked = BYTE_ORDER_MARKS.find(([, mark]) => mark.every((byte, i) => buf[i] === byte));
  if (marked) return new TextDecoder(marked[0]).decode(buf);
  const utf8 = buf.toString('utf8');
  const broken = countOf(utf8, /\ufffd/g);
  if (broken * 2 <= countOf(utf8, NOT_ASCII)) return utf8;
  warnings.push('encoding_guessed');
  const arabic = new TextDecoder('windows-1256').decode(buf);
  if (countOf(arabic, ARABIC_WORD) > countOf(arabic, ARABIC_IN_LATIN_WORD)) return arabic;
  return new TextDecoder('windows-1254').decode(buf);
}

async function parseTxt(buffer: Buffer): Promise<ParseResult> {
  const warnings: string[] = [];
  const text = capText(normalizeText(decodeText(buffer, warnings)), warnings);
  if (!text) throw new ParseError('empty_text');
  return { text, parser: 'txt', warnings, textLength: text.length };
}

async function parseMarkdown(buffer: Buffer): Promise<ParseResult> {
  const warnings: string[] = [];
  const text = capText(normalizeText(decodeText(buffer, warnings)), warnings);
  if (!text) throw new ParseError('empty_text');
  return { text, parser: 'markdown', warnings, textLength: text.length };
}

async function parseCsv(buffer: Buffer): Promise<ParseResult> {
  const warnings: string[] = [];
  // Treat CSV as plain text (no remote fetch, no formulas executed).
  const text = capText(normalizeText(decodeText(buffer, warnings)), warnings);
  if (!text) throw new ParseError('empty_text');
  return { text, parser: 'csv', warnings, textLength: text.length };
}

async function parsePdf(buffer: Buffer): Promise<ParseResult> {
  const warnings: string[] = [];
  let read: PdfText;
  try {
    read = await extractPdfText(buffer, { ...PDF_TEXT_LIMITS, maxChars: MAX_TEXT_CHARS });
  } catch (e) {
    const message = errorMessage(e) ?? '';
    if (e instanceof PdfTextError && e.reason === 'unavailable') {
      throw new ParseError('pdf_parser_unavailable', message);
    }
    if (/password|encrypt/i.test(message)) throw new ParseError('pdf_encrypted_or_unreadable', message);
    throw new ParseError('pdf_parse_failed', message);
  }

  if (read.truncated) warnings.push('text_truncated');
  const text = normalizeText(read.text);
  if (!text) {
    // Image-only / scanned PDF: no OCR in this pass.
    throw new ParseError('no_text_extracted',
      'PDF appears to contain no extractable text. OCR is not enabled.');
  }
  return { text, pageCount: read.pageCount, parser: 'pdf', warnings, textLength: text.length };
}

export async function parseAiFile(
  mime: string,
  buffer: Buffer,
): Promise<ParseResult> {
  const p = parserFor(mime);
  if (!p) throw new ParseError('unsupported_file_type');
  switch (p) {
    case 'txt': return parseTxt(buffer);
    case 'markdown': return parseMarkdown(buffer);
    case 'csv': return parseCsv(buffer);
    case 'pdf': return parsePdf(buffer);
  }
}

export const PARSER_LIMITS = { MAX_TEXT_CHARS };