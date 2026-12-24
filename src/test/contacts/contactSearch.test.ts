/**
 * What a person types finds a row whatever keyboard wrote either of them:
 * letters, digits, half spaces and the prefix of a phone do not matter
 * (lib/searchText.ts). The contacts, the Inbox and the article list use it.
 */
import { describe, expect, it } from 'vitest';
import type { Contact } from '@/types/models';
import { matchContacts } from '@/features/contacts/utils';
import { matchesInboxSearch } from '@/lib/inboxSearch';
import { searchable, textMatcher } from '@/lib/searchText';

const contact = (fields: Partial<Contact>) => ({ id: '1', name: null, email: null, phone: null, metadata: {}, ...fields }) as Contact;
const finds = (query: string, fields: Partial<Contact>) => matchContacts(query)(contact(fields));

describe('a name', () => {
  it.each([
    ['رضا احمدي', 'رضا احمدی'],
    ['رضا احمدی', 'رضا  احمدي'],
    ['كريمي', 'کریمی'],
    ['علی پور', 'علی‌پور'],
    ['علیپور', 'علی‌پور'],
    ['علی‌پور', 'علی پور'],
    ['علی پور', 'علیپور'],
    ['ارش', 'آرش'],
    ['isik', 'IŞIK'],
    ['IŞIK', 'ışık'],
  ])('%s finds %s', (query, name) => {
    expect(finds(query, { name })).toBe(true);
    expect(matchesInboxSearch(query, name, null)).toBe(true);
  });

  it('other words are not found, nor letters that only meet across a space', () => {
    expect(finds('رضا کریمی', { name: 'رضا احمدی' })).toBe(false);
    expect(finds('ab', { name: 'Sara Brown' })).toBe(false);
  });

  it('is found by its company and address too', () => {
    expect(finds('شركت', { name: 'x', metadata: { company: 'شرکت الف' } })).toBe(true);
    expect(finds('SARA@', { email: 'sara@x.test' })).toBe(true);
  });
});

describe('a phone', () => {
  const written = ['09123456789', '+989123456789', '00989123456789', '0912 345 6789', '+98 912-345-6789'];
  it('is found however its prefix is written', () => {
    for (const phone of written) {
      for (const query of [...written, '989123456789', '۰۹۱۲۳۴۵', '912 345', '+98912', '(0912) 345']) {
        expect([phone, query, finds(query, { phone })]).toEqual([phone, query, true]);
      }
    }
  });

  it('another number, and a number of another country, is not', () => {
    expect(finds('0913', { phone: '+989123456789' })).toBe(false);
    expect(finds('+90 912 345', { phone: '+989123456789' })).toBe(false);
    expect(finds('Ali', { phone: '+989123456789' })).toBe(false);
  });
});

it('an article title written with the Arabic letters is found', () => {
  expect(textMatcher('پیگیری')(searchable('پيگيري سفارش'))).toBe(true);
  expect(textMatcher('پيگيري')(searchable('پیگیری سفارش'))).toBe(true);
});
