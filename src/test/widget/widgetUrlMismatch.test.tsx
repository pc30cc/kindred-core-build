/**
 * Super Admin → Widget settings: addresses that disagree are told in the
 * panel's language, with the two addresses.
 */
import { expect, it } from 'vitest';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { resolveWidgetUrls } from '@/lib/widgetEmbed';

it('names the kind and the two origins, and every language has the words', () => {
  const { mismatches } = resolveWidgetUrls({
    widget_loader_base_url: 'https://a.example.com', widget_asset_base_url: 'https://b.example.com',
    widget_public_base_url: 'https://c.example.com', widget_api_base_url: 'https://api.example.org',
  });
  expect(mismatches).toEqual([
    { kind: 'loader_vs_asset', first: 'https://a.example.com', second: 'https://b.example.com' },
    { kind: 'asset_vs_public', first: 'https://b.example.com', second: 'https://c.example.com' },
  ]);
  for (const words of [en, fa, tr]) {
    for (const { kind } of mismatches) {
      const said = words.admin.widgetSettingsPage.urls.mismatch[kind];
      expect(said.title).toBeTruthy();
      expect(said.detail).toContain('{{first}}');
      expect(said.detail).toContain('{{second}}');
    }
  }
});
