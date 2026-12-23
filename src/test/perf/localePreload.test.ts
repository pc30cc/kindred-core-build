/**
 * The locale file index.html preloads (scripts/build/localePreload.mjs) is the
 * one the app then draws its first screen with (getStoredLocale), for either
 * build and whatever this browser remembers. A wrong guess is a language file
 * of about 1 MB nobody reads, ahead of the scripts the first screen needs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localePreloadScript } from '../../../scripts/build/localePreload.mjs';

const FILES = { fa: '/assets/fa-x.js', tr: '/assets/tr-x.js' };
const flags = globalThis as { __SHIPS_IRAN_KIT__?: boolean };
const page = window as unknown as { __APP_RUNTIME_CONFIG__?: { defaultLocale: string }; Capacitor?: unknown };

/** What the script preloads: 'en' is in the entry file, so nothing is. */
function preloaded(brand: string): string {
  document.head.querySelectorAll('link[rel="modulepreload"]').forEach((el) => el.remove());
  new Function(localePreloadScript(FILES, brand))();
  const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')];
  expect(links.length).toBeLessThanOrEqual(1);
  return links.length ? Object.entries(FILES).find(([, href]) => links[0].getAttribute('href') === href)![0] : 'en';
}

/** The app's own answer (it reads the browser's storage at each call), as each build carries it. */
async function appOf(shipsIranKit: boolean) {
  flags.__SHIPS_IRAN_KIT__ = shipsIranKit;
  vi.resetModules();
  const { getStoredLocale } = await import('@/i18n');
  delete flags.__SHIPS_IRAN_KIT__;
  return getStoredLocale;
}
const respokApp = await appOf(false);
const iranApp = await appOf(true);

beforeEach(() => {
  localStorage.clear();
  // public/runtime-config.js, the same file in both builds.
  page.__APP_RUNTIME_CONFIG__ = { defaultLocale: 'fa' };
});
afterEach(() => {
  localStorage.clear();
  document.head.querySelectorAll('link[rel="modulepreload"]').forEach((el) => el.remove());
  delete page.__APP_RUNTIME_CONFIG__;
  delete page.Capacitor;
});

describe('the preloaded locale file', () => {
  it.each<[string, string, Record<string, string>, string]>([
    ['respok', 'a first visit', {}, 'en'],
    ['respok', 'a platform in Turkish', { 'wy-edition': 'international', 'wy-default-locale': 'tr' }, 'tr'],
    ['respok', 'a picked language', { 'app-locale-choice': 'fa', 'wy-default-locale': 'en' }, 'fa'],
    ['both', 'a first visit', {}, 'fa'],
    ['iran', 'a first visit', {}, 'fa'],
    ['both', 'the Iranian edition', { 'wy-edition': 'iran' }, 'fa'],
    ['both', 'the Iranian edition in English', { 'wy-edition': 'iran', 'wy-default-locale': 'en' }, 'en'],
    ['both', 'the Iranian edition in Turkish, by its older cache', { 'platform-region-mode': 'iran', 'wy-default-locale': 'tr' }, 'tr'],
    ['both', 'the International edition', { 'wy-edition': 'international' }, 'en'],
    ['both', 'the International edition, by its older cache', { 'wy-site-mode': 'multi_language' }, 'en'],
    ['both', 'a default the panel does not have', { 'wy-edition': 'iran', 'wy-default-locale': 'de' }, 'fa'],
  ])('%s build, %s', (brand, _when, remembered, locale) => {
    for (const [key, value] of Object.entries(remembered)) localStorage.setItem(key, value);
    expect(preloaded(brand)).toBe(locale);
    expect((brand === 'respok' ? respokApp : iranApp)()).toBe(locale);
  });

  it('is none in the native apps, which start in English', () => {
    page.Capacitor = { isNativePlatform: () => true };
    localStorage.setItem('wy-edition', 'iran');
    expect(preloaded('both')).toBe('en');
  });

  it('still falls back when the browser keeps nothing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(preloaded('both')).toBe('fa');
    expect(preloaded('respok')).toBe('en');
    vi.restoreAllMocks();
  });
});
