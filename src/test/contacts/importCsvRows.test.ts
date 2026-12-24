/**
 * The CSV import reads a file by its quotes, not by its lines: a line break
 * inside a quoted cell (an address, a note) belongs to that cell.
 */
import { describe, expect, it } from 'vitest';
import type { Contact } from '@/types/models';
import { exportContactsToCSV, parseCSV } from '@/features/contacts/utils';

describe('parseCSV', () => {
  it('keeps a quoted line break, and the columns after it, in the row', () => {
    expect(parseCSV('name,notes,email\r\n"Sara","Street 1\r\nTehran, ""north""",sara@x.test\r\nAli,x,ali@x.test\r\n')).toEqual({
      headers: ['name', 'notes', 'email'],
      rows: [['Sara', 'Street 1\nTehran, "north"', 'sara@x.test'], ['Ali', 'x', 'ali@x.test']],
    });
  });

  it('keeps an empty line inside a cell and leaves out the ones between rows', () => {
    expect(parseCSV('\nname,notes\n\nSara,"a\n\nb"\n  \nAli,\n').rows).toEqual([['Sara', 'a\n\nb'], ['Ali', '']]);
  });

  it('a quote inside an unquoted cell is a character of it, not the start of a long cell', () => {
    expect(parseCSV('name,notes\nAli,5" pipe\nSara, "a, b"\nBob,').rows).toEqual([['Ali', '5" pipe'], ['Sara', 'a, b'], ['Bob', '']]);
  });

  it('nothing in the file is no header', () => {
    expect(parseCSV(' \r\n\n')).toEqual({ headers: [], rows: [] });
  });

  it('reads back what the export writes', () => {
    const contact = { name: 'Sara\nof "Tehran"', email: 'sara@x.test', tags: [], metadata: { company: 'A, B' } } as unknown as Contact;
    expect(parseCSV(exportContactsToCSV([contact, contact]).slice(1)).rows.map((r) => [r[0], r[1], r[4]]))
      .toEqual([['Sara\nof "Tehran"', 'sara@x.test', 'A, B'], ['Sara\nof "Tehran"', 'sara@x.test', 'A, B']]);
  });
});
