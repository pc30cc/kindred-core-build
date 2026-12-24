import { csvFile } from '../../shared/csv';

/** Saves rows as a CSV file in the browser (`shared/csv.ts`: UTF-8 with BOM, texts never as formulas). */
export function downloadCsv(filename: string, rows: ReadonlyArray<ReadonlyArray<unknown>>): void {
  downloadCsvText(filename, csvFile(rows));
}

/** Saves the text of a whole CSV file (`csvFile`). */
export function downloadCsvText(filename: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Some browsers start reading the file only after this turn.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
