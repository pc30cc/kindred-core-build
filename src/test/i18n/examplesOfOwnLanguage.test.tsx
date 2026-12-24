/**
 * The examples and labels of a page are of its own language, and an example
 * phone number is of the edition's country.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import tr from '@/i18n/locales/tr';
import fa from '@/i18n/locales/fa';
import { AuthHeroPanel } from '@/components/auth/AuthHeroPanel';

vi.mock('@/lib/internationalMode', async (original) => ({ ...(await original<object>()), useInternationalMode: () => true }));
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
afterEach(cleanup);

type Tree = { [key: string]: string | Tree };
const examples = (tree: Tree, path = ''): Array<[string, string]> => Object.entries(tree).flatMap(([key, value]) =>
  typeof value === 'string'
    ? (/placeholder/i.test(`${path}.${key}`) ? [[`${path}.${key}`, value] as [string, string]] : [])
    : examples(value, `${path}.${key}`));

describe('examples and labels in the page\'s language', () => {
  it.each([['English', en], ['Turkish', tr]])('%s: no example in Persian script', (_name, locale) => {
    expect(examples(locale as unknown as Tree).filter(([key, text]) => !key.endsWith('.fa') && /[\u0600-\u06ff]/.test(text))).toEqual([]);
  });

  it('the profile\'s example number is given by the edition, in every language', () => {
    for (const locale of [en, tr, fa]) {
      expect(locale.account.phonePlaceholder).toContain('{{number}}');
      expect(locale.account.phonePlaceholder).not.toMatch(/\d/);
    }
    expect(readFileSync('src/pages/app/settings/ProfilePage.tsx', 'utf8')).toMatch(/edition !== 'international' \? '\+98/);
  });

  it('the picture side of the sign-in pages speaks Turkish in Turkish', () => {
    const { container } = render(<I18nProvider initialLocale="tr" initialTranslations={tr}><AuthHeroPanel title="t" subtitle="s" /></I18nProvider>);
    expect(container.textContent).toContain('Canlı Sohbet');
    expect(container.textContent).toContain('Akıllı Gelen Kutusu');
    expect(container.textContent).not.toMatch(/Live Chat|Call Center|Smart Inbox|Automation/);
  });

  it('the call widget preview names its frame in the panel\'s language', () => {
    expect(readFileSync('src/pages/app/call-center/SettingsPage.tsx', 'utf8')).toMatch(/title=\{t\('callCenter\.settingsPage\.livePreview'\)\}/);
  });
});
