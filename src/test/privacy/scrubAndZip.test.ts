// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { crc32 } from 'node:zlib';
import { scrubPii } from '../../../server/services/privacy/scrub';
import { ZipBuilder } from '../../../server/services/privacy/zip';
import { filterValueList } from '../../../server/lib/filterValues';

describe('scrubPii', () => {
  it('redacts a phone number in ASCII, Persian or Arabic-Indic digits', () => {
    for (const number of ['09121234567', '۰۹۱۲۱۲۳۴۵۶۷', '٠٩١٢١٢٣٤٥٦٧', '+۹۸ ۹۱۲ ۱۲۳ ۴۵۶۷']) {
      expect(scrubPii(`شماره ${number} است`)).toMatchObject({ text: 'شماره [phone-redacted] است', phoneMatches: 1 });
    }
  });
  it('leaves short numbers alone, whatever the digits', () => {
    for (const text of ['کد ۱۲۳۴۵۶ است', 'order 12-34', '۱۴۰۵/۰۹/۱۵']) expect(scrubPii(text).changed).toBe(false);
  });
});

describe('ZipBuilder', () => {
  it('writes a large file as `add` does, and lets other work run meanwhile', async () => {
    const data = Buffer.alloc(20 * 1024 * 1024, 'abc');
    const zip = new ZipBuilder();
    let turns = 0;
    const timer = setInterval(() => { turns++; }, 0);
    await zip.addLarge('a.bin', data);
    clearInterval(timer);
    const out = zip.build();
    expect(out.readUInt32LE(14)).toBe(crc32(data));
    expect(out.readUInt32LE(18)).toBe(data.length);
    expect(turns).toBeGreaterThan(0);
  });
});

describe('filterValueList', () => {
  it('quotes every value, with quotes and backslashes escaped', () => {
    expect(filterValueList(['a', 'x"),id.not.is.null', 'b\\'])).toBe('("a","x\\"),id.not.is.null","b\\\\")');
  });
});
