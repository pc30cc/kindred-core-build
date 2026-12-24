/**
 * The provider panels speak the panel's language: a vendor's own name is
 * Latin in every language, everything else in its schema is written in English
 * and has its Persian and Turkish words (schemaWords.ts).
 */
import { describe, expect, it } from 'vitest';
import { PROVIDER_SCHEMAS, getVendorSchema } from '@/features/providers/schemas';
import { schemaWord, vendorInLanguage } from '@/features/providers/schemaWords';
import { adminLookSettingsEn, adminLookSettingsFa, adminLookSettingsTr } from '@/i18n/adminPages/lookSettings';

const PERSIAN = /[\u0600-\u06FF]/;
const TURKISH = /[ğışĞİŞ]/;
// A product's or a protocol's own name: the same in every language.
const OWN_NAMES = new Set(['Realm', 'Socket.IO', 'WebSocket + JSON-RPC', 'FTP', 'SFTP', 'HTTPS (Storage API)', 'USD ($)', 'EUR (€)', 'GBP (£)']);

// `ai` and `email` have panels with words of their own.
const vendors = Object.entries(PROVIDER_SCHEMAS)
  .filter(([type]) => type !== 'ai')
  .flatMap(([type, schema]) => schema.vendors.map((vendor) => ({ type, vendor })));

describe('the words of the provider schemas', () => {
  it('a vendor is named in Latin letters', () => {
    expect(vendors.map(({ vendor }) => vendor.label).filter((label) => PERSIAN.test(label))).toEqual([]);
  });

  it('every shown text is written in English and has Persian and Turkish words', () => {
    const missing: string[] = [];
    for (const { type, vendor } of vendors) {
      const texts = [vendor.description];
      // A vendor that is not ready, and an email one, shows no fields from here.
      if (!vendor.comingSoon && type !== 'email') {
        for (const f of vendor.fields) texts.push(f.label, f.hint ?? '', f.group ?? '', ...(f.options ?? []).map((o) => o.label));
      }
      for (const text of texts) {
        if (!text || OWN_NAMES.has(text)) continue;
        if (PERSIAN.test(text) || TURKISH.test(text)) missing.push(`not English: ${text}`);
        if (!PERSIAN.test(schemaWord(text, 'fa'))) missing.push(`fa: ${text}`);
        if (PERSIAN.test(schemaWord(text, 'tr')) || schemaWord(text, 'tr') === text) missing.push(`tr: ${text}`);
      }
    }
    // The amount units read the same in Turkish.
    expect([...new Set(missing)].filter((m) => !/^tr: IR[RT] \(/.test(m))).toEqual([]);
  });

  it('a vendor in Persian or Turkish keeps its name, its keys and its values', () => {
    const vendor = getVendorSchema('billing', 'zarinpal')!;
    expect(vendor.label).toBe('ZarinPal');
    expect(vendorInLanguage(vendor, 'en')).toBe(vendor);
    const fa = vendorInLanguage(vendor, 'fa');
    expect(fa).toMatchObject({ name: 'zarinpal', label: 'ZarinPal' });
    expect(fa.description).toMatch(PERSIAN);
    expect(fa.fields.map((f) => [f.key, f.type, f.options?.map((o) => o.value)]))
      .toEqual(vendor.fields.map((f) => [f.key, f.type, f.options?.map((o) => o.value)]));
    expect(vendorInLanguage(vendor, 'tr').description).toBe(schemaWord(vendor.description, 'tr'));
  });
});

describe('the platform flags', () => {
  it('each seeded flag has a name and a description in the three languages', () => {
    const keys = ['widget', 'knowledge_base', 'visitor_tracking', 'ai_assistant', 'email_campaigns', 'billing', 'onboarding_guide'];
    for (const words of [adminLookSettingsEn, adminLookSettingsFa, adminLookSettingsTr]) {
      expect(Object.keys(words.flags.names).sort()).toEqual([...keys].sort());
      expect(Object.keys(words.flags.descriptions).sort()).toEqual([...keys].sort());
    }
  });
});
