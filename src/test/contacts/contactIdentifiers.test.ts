// @vitest-environment node
/**
 * The spelling a contact's e-mail and phone are stored in when the team
 * types or imports them (server/services/contactIdentifiers.ts): the one the
 * widget and the store sign-ins store, so one customer is one contact.
 */
import { describe, expect, it } from 'vitest';
import { editedPhone, storedEmail, storedPhone, withoutKnownContacts } from '../../../server/services/contactIdentifiers.js';
import { contactPhoneSpellings } from '../../../server/services/phoneVerification/phone.js';
import { isContactPhone } from '../../../shared/contactRow';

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
    // In the Iranian edition a number without its country code is Iranian: mobile, then fixed lines.
    ['09123456789', '+989123456789'], ['0912 345 6789', '+989123456789'], ['۰۹۱۲۳۴۵۶۷۸۹', '+989123456789'],
    ['989123456789', '+989123456789'], ['00989123456789', '+989123456789'], ['+98 0912 345 6789', '+989123456789'],
    ['9123456789', '+989123456789'], ['+989123456789', '+989123456789'],
    ['021-88887777', '+982188887777'], ['982188887777', '+982188887777'], ['0098 21 8888 7777', '+982188887777'],
    // Another country's, a short one and what is not one number stay.
    ['+49 170 1234567', '+491701234567'], ['0049 170 1234567', '+491701234567'],
    ['+961 3 123456', '+9613123456'], ['00961 3 123456', '+9613123456'],
    ['88887777', '88887777'], ['1545', '1545'], ['021 8888 7777 ext 12', '021 8888 7777 ext 12'],
  ])('in the Iranian edition %j is %j', (typed, stored) => {
    expect(storedPhone(typed, 'iran')).toBe(stored);
    expect(storedPhone(stored, 'iran')).toBe(stored);
  });

  it('every spelling a contact stored before may have is known', () => {
    expect(contactPhoneSpellings('+989123456789', 'iran')).toEqual(['+989123456789', '00989123456789', '989123456789', '09123456789', '9123456789']);
    // Eight digits without the area code are nobody's in particular.
    expect(contactPhoneSpellings('+982188887777', 'iran')).toEqual(['+982188887777', '00982188887777', '982188887777', '02188887777']);
    expect(contactPhoneSpellings('+989123456789', 'international')).toEqual(['+989123456789', '00989123456789']);
    expect(contactPhoneSpellings('0170 1234567', 'international')).toEqual(['0170 1234567']);
  });

  it('a number nobody touched keeps its spelling', () => {
    expect(editedPhone('0912 345 6789', '0912 345 6789', 'iran')).toBeUndefined();
    expect(editedPhone(null, null, 'iran')).toBeUndefined();
    expect(editedPhone('09123456789', '0912 345 6789', 'iran')).toBe('+989123456789');
    expect(editedPhone(null, '09123456789', 'iran')).toBeNull();
  });

  it('has the length the widget’s form asks for', () => {
    for (const ok of ['123456', '+98 912 345 6789', '۰۲۱۸۸۸۸۷۷۷۷', '021 8888 7777 ext 12', '0912 123 4567 / 0935 123 4567', '1'.repeat(20)]) expect([ok, isContactPhone(ok)]).toEqual([ok, true]);
    for (const no of ['12', '۱۲', '12345', 'call me', '+', '1'.repeat(21)]) expect([no, isContactPhone(no)]).toEqual([no, false]);
  });

  it.each([
    ['0049 170 1234567', '+491701234567'],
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
  ])('%j is %j', (typed, stored) => expect(storedPhone(typed, 'international')).toBe(stored));

  it('leaves what it stored as it is', () => {
    for (const typed of ['+98 912 123 4567', '۰۹۱۲ ۱۲۳ ۴۵۶۷', '021 8888 7777 ext 12']) {
      expect(storedPhone(storedPhone(typed, 'international')!, 'international')).toBe(storedPhone(typed, 'international'));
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
    ], 'international');
    expect(error).toBeNull();
    // Rows without an e-mail or phone are nobody's duplicate.
    expect(fresh).toEqual([row('ali@shop.com'), row(null), row(null)]);
  });

  it('reads every page of a large workspace', async () => {
    const many = Array.from({ length: 2500 }, (_, i) => ({ id: String(i), email: `c${i}@shop.com`, phone: null }));
    const { sb, reads } = contactsTable(many);
    const { fresh } = await withoutKnownContacts(sb, 'ws', [row('c2499@shop.com'), row('new@shop.com')], 'international');
    expect(fresh).toEqual([row('new@shop.com')]);
    expect(reads()).toBeGreaterThan(1);
  });

  it('answers the error of a read that failed instead of calling everybody new', async () => {
    const { sb } = contactsTable([], true);
    expect(await withoutKnownContacts(sb, 'ws', [row('ali@shop.com')], 'international')).toEqual({ fresh: [], error: { message: 'down' } });
  });
});
