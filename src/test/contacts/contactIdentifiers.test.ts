// @vitest-environment node
/**
 * The spelling a contact's e-mail and phone are stored in when the team
 * types or imports them (server/services/contactIdentifiers.ts): the one the
 * widget and the store sign-ins store, so one customer is one contact.
 */
import { describe, expect, it } from 'vitest';
import { storedEmail, storedPhone, withoutKnownContacts } from '../../../server/services/contactIdentifiers.js';

describe('the stored e-mail', () => {
  it.each([
    ['Sara@Shop.com', 'sara@shop.com'],
    ['  sara@shop.com ', 'sara@shop.com'],
    ['', null],
    ['   ', null],
  ])('%j is %j', (typed, stored) => expect(storedEmail(typed)).toBe(stored));
});

describe('the stored phone', () => {
  it.each([
    ['+98 912 123 4567', '+989121234567'],
    ['0912-123-4567', '09121234567'],
    ['(0912) 123.4567', '09121234567'],
    ['۰۹۱۲ ۱۲۳ ۴۵۶۷', '09121234567'],
    ['٠٩١٢١٢٣٤٥٦٧', '09121234567'],
    ['\u200e+98 912 123 4567\u200f', '+989121234567'],
    ['', null],
    ['  ', null],
    // Not one plain number: kept as typed, its digits together dial nobody.
    ['021 8888 7777 ext 12', '021 8888 7777 ext 12'],
    ['0912 123 4567 / 0935 123 4567', '0912 123 4567 / 0935 123 4567'],
    ['09121234567 09351234567', '09121234567 09351234567'],
    ['call the office', 'call the office'],
  ])('%j is %j', (typed, stored) => expect(storedPhone(typed)).toBe(stored));

  it('leaves what it stored as it is', () => {
    for (const typed of ['+98 912 123 4567', '۰۹۱۲ ۱۲۳ ۴۵۶۷', '021 8888 7777 ext 12']) {
      expect(storedPhone(storedPhone(typed)!)).toBe(storedPhone(typed));
    }
  });
});

/** One table of contacts, answered a page at a time. */
function contactsTable(rows: Array<{ id: string; email: string | null; phone: string | null }>, fail = false) {
  let reads = 0;
  const sb = {
    from: () => {
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'or', 'order']) b[m] = () => b;
      b.range = async (from: number, to: number) => {
        reads++;
        return fail ? { data: null, error: { message: 'down' } } : { data: rows.slice(from, to + 1), error: null };
      };
      return b;
    },
  };
  return { sb: sb as never, reads: () => reads };
}

describe('an import leaves out the people who are already contacts', () => {
  const row = (email: string | null, phone: string | null = null) => ({ email, phone });

  it('by e-mail or phone, as the unique indexes compare them, and repeats within the file', async () => {
    const { sb } = contactsTable([
      { id: '1', email: 'Sara@Shop.com ', phone: null },
      { id: '2', email: null, phone: '0912 345 6789' },
    ]);
    const { fresh, error } = await withoutKnownContacts(sb, 'ws', [
      row('sara@shop.com'),
      row('omid@shop.com', '09123456789'),
      row('ali@shop.com'),
      row('ali@shop.com', '09350000000'),
      row(null),
      row(null),
    ]);
    expect(error).toBeNull();
    // Rows without an e-mail or phone are nobody's duplicate.
    expect(fresh).toEqual([row('ali@shop.com'), row(null), row(null)]);
  });

  it('reads every page of a large workspace', async () => {
    const many = Array.from({ length: 2500 }, (_, i) => ({ id: String(i), email: `c${i}@shop.com`, phone: null }));
    const { sb, reads } = contactsTable(many);
    const { fresh } = await withoutKnownContacts(sb, 'ws', [row('c2499@shop.com'), row('new@shop.com')]);
    expect(fresh).toEqual([row('new@shop.com')]);
    expect(reads()).toBeGreaterThan(1);
  });

  it('answers the error of a read that failed instead of calling everybody new', async () => {
    const { sb } = contactsTable([], true);
    expect(await withoutKnownContacts(sb, 'ws', [row('ali@shop.com')])).toEqual({ fresh: [], error: { message: 'down' } });
  });
});
