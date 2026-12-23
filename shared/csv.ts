/**
 * How every CSV of this product is written, on the server and in the panel.
 *
 * A spreadsheet runs a cell that starts with `=`, `+`, `-` or `@` as a
 * formula, quoted or not, so such a text gets a leading apostrophe; what
 * people type (names, titles, notes) is always data. A number passed as a
 * number stays a number, and a plain international phone number
 * (`+989120000000`), which a spreadsheet reads as a number, stays as it is.
 * Pure, no I/O.
 */

/** Spreadsheets on Windows read a CSV as UTF-8 only when it starts with this. */
export const CSV_BOM = '\uFEFF';

const FORMULA_START = /^(?:\s*[=+\-@＝＋－＠]|[\t\r])/;
const PLAIN_PHONE = /^\+\d+$/;

function startsLikeFormula(text: string): boolean {
  return FORMULA_START.test(text) && !PLAIN_PHONE.test(text);
}

/** One cell. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' && startsLikeFormula(value) ? `'${value}` : String(value);
  return /[",;\r\n]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180 text of the rows (CRLF between them), without the BOM. */
export function csvText(rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

/** The whole file: the BOM and the rows. */
export function csvFile(rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return CSV_BOM + csvText(rows);
}

/** A cell read back from a file `csvCell` wrote: without the apostrophe it added. */
export function readCsvText(cell: string): string {
  return cell.startsWith("'") && startsLikeFormula(cell.slice(1)) ? cell.slice(1) : cell;
}
