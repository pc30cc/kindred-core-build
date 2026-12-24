import React, { createContext, useContext, useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { DirectionProvider } from '@radix-ui/react-direction';
import { isNativePlatform } from '@/lib/native';

import type { Locale, Direction } from './config';
import { DEFAULT_LOCALE, LOCALE_CONFIG, DEFAULT_FALLBACK_CHAINS, LOCALE_CHOICE_KEY, LOCALE_STORAGE_KEY, getChosenLocale } from './config';
import en, { type TranslationKeys } from './locales/en';
import { setMessagesNow } from './messagesNow';
import { loadFontsForLocale } from '@/lib/fonts';
import { installPersianDigits, uninstallPersianDigits } from '@/lib/persian-digits';
import { installLocalizedDateDefaults, setAppDateLocale } from '@/lib/date';
import { brandTokens, fillBrandTokens, useBrandVersion } from '@/lib/brand';
import { cachedEdition, cachedPlatformDefaultLocale } from '@/lib/edition';

const localeModules: Record<Locale, () => Promise<{ default: TranslationKeys }>> = {
  en: () => Promise.resolve({ default: en }),
  fa: () => import('./locales/fa'),
  tr: () => import('./locales/tr'),
};

type NestedKeyOf<T> = T extends object
  ? { [K in keyof T & string]: T[K] extends object ? `${K}.${NestedKeyOf<T[K]>}` : K }[keyof T & string]
  : never;

export type TranslationKey = NestedKeyOf<TranslationKeys>;

function getNestedValue(obj: Record<string, unknown>, path: string): string {
  const keys = path.split('.');
  let current: unknown = obj;
  for (let i = 0; i < keys.length; i++) {
    if (current == null || typeof current !== 'object') return path;
    const obj = current as Record<string, unknown>;
    // Greedy match: try the longest remaining key as a literal property first.
    // This supports locale entries that store flat dotted keys (e.g.
    // `inbox: { 'callInvite.statusCancelled': '...' }`) alongside nested ones.
    let matched = false;
    for (let j = keys.length; j > i; j--) {
      const candidate = keys.slice(i, j).join('.');
      if (Object.prototype.hasOwnProperty.call(obj, candidate)) {
        current = obj[candidate];
        i = j - 1; // for-loop will increment to j
        matched = true;
        break;
      }
    }
    if (!matched) return path;
  }
  return typeof current === 'string' ? current : path;
}

export interface SetLocaleOptions {
  /**
   * false: switch without keeping it as this browser's choice, and forget a
   * choice kept before (in the browser and in this session), so the page
   * goes on following the platform's default language
   * (src/hooks/usePlatformRegion.ts usePanelLanguages). Default true: a
   * language someone picked is kept.
   */
  remember?: boolean;
}

interface I18nContextValue {
  locale: Locale;
  dir: Direction;
  setLocale: (locale: Locale, options?: SetLocaleOptions) => void;
  /**
   * The language picked in this session (setLocale without
   * `remember: false`), kept here even when the browser could not store it;
   * null when none was, or it was forgotten. A choice from an earlier
   * session is the browser's (getChosenLocale).
   */
  chosenLocale: Locale | null;
  /**
   * The language someone wrote to this person in (their invitation's): while
   * they have picked none themselves, the page opens in it instead of the
   * platform's default, if the panel offers it (usePanelLanguages). For this
   * page's lifetime; it is not a pick and is never stored.
   */
  suggestedLocale: Locale | null;
  suggestLocale: (locale: Locale | null) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  isLoading: boolean;
}

const i18nFallbackContext: I18nContextValue = {
  locale: DEFAULT_LOCALE,
  dir: LOCALE_CONFIG[DEFAULT_LOCALE].dir,
  setLocale: () => {},
  chosenLocale: null,
  suggestedLocale: null,
  suggestLocale: () => {},
  t: (key) => key,
  isLoading: false,
};

const I18nContext = createContext<I18nContextValue>(i18nFallbackContext);

/**
 * Configured SITE default language (deployment-level, no rebuild required):
 * `window.__APP_RUNTIME_CONFIG__.defaultLocale` in /runtime-config.js.
 * Browser language is deliberately NEVER consulted — the configured default
 * is the source of truth until the user picks a language in the selector.
 */
export function getSiteDefaultLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE;
  // Native (iOS) app ships with English as its base language; once the
  // platform's settings are in, a language outside the panel's gives way to
  // its default, which is kept (src/hooks/usePlatformRegion.ts), and the
  // login screen and Settings offer the panel's other languages, if any.
  if (isNativePlatform()) return 'en';
  // Both editions start in the panel's default language (Super Admin →
  // Branding → Languages, shared/panelLanguages.ts, cached by index.html's
  // boot script and the public config). It never changes the brand: a WebYar
  // panel in English is still WebYar. The International edition never falls
  // back to the deployment file's Persian default; the Iranian edition —
  // and an edition not known yet — uses that file until the platform's
  // default is known, exactly as before.
  const edition = cachedEdition();
  const platformDefault = cachedPlatformDefaultLocale();
  if (edition === 'international') {
    return platformDefault === 'fa' || platformDefault === 'tr' ? platformDefault : 'en';
  }
  if (edition === 'iran' && (platformDefault === 'en' || platformDefault === 'fa' || platformDefault === 'tr')) {
    return platformDefault;
  }
  const configured = (window as Window & { __APP_RUNTIME_CONFIG__?: { defaultLocale?: unknown } }).__APP_RUNTIME_CONFIG__?.defaultLocale;
  if (configured === 'en' || configured === 'fa' || configured === 'tr') return configured as Locale;
  return DEFAULT_LOCALE;
}

export function getStoredLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE;
  return getChosenLocale() ?? getSiteDefaultLocale();
}


export async function loadLocaleMessages(locale: Locale): Promise<TranslationKeys> {
  if (locale === 'en') return en;

  try {
    const mod = await localeModules[locale]();
    return mod.default;
  } catch {
    return en;
  }
}

interface I18nProviderProps {
  children: React.ReactNode;
  initialLocale?: Locale;
  initialTranslations?: TranslationKeys;
}

export function I18nProvider({ children, initialLocale: initialLocaleProp, initialTranslations }: I18nProviderProps) {
  const [initialLocale] = useState<Locale>(() => initialLocaleProp ?? getStoredLocale());
  // The language on screen and its words, changed together: a switch keeps
  // the page (a call, a half-written reply, an unsaved form) in the language
  // it has until the new one's words are here.
  const [{ locale, translations }, setShown] = useState<{ locale: Locale; translations: TranslationKeys }>(
    () => ({ locale: initialLocale, translations: initialTranslations ?? en }),
  );
  const [chosenLocale, setChosenLocale] = useState<Locale | null>(null);
  const [suggestedLocale, suggestLocale] = useState<Locale | null>(null);
  const [fallbackTranslations] = useState<TranslationKeys>(en);
  // Before the page's own effects run: one of them may already show a toast.
  useLayoutEffect(() => setMessagesNow(translations), [translations]);
  // Only until the first words are here, never for a switch.
  const [isLoading, setIsLoading] = useState(!initialTranslations && initialLocale !== 'en');

  const dir = LOCALE_CONFIG[locale].dir;

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = dir;
    // The language this page is shown in, for index.html's title, the
    // build's locale preload and the Inbox on the next load (not a pick).
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      /* storage unavailable */
    }
    loadFontsForLocale(locale);
    installLocalizedDateDefaults();
    setAppDateLocale(locale);
    if (locale === 'fa') installPersianDigits();
    else uninstallPersianDigits();
    return () => { if (locale === 'fa') uninstallPersianDigits(); };
  }, [locale, dir]);


  // The language asked for last: a load that finishes after a newer switch
  // (two switches in a row, the slower chunk last) is dropped, never shown
  // with the newer language's direction.
  const requestedLocale = useRef(initialLocale);
  const onItsWay = useRef(false);

  const loadLocale = useCallback(async (newLocale: Locale) => {
    // Every reader of the panel's languages asks for the same switch.
    if (onItsWay.current && requestedLocale.current === newLocale) return;
    requestedLocale.current = newLocale;
    onItsWay.current = true;
    const messages = await loadLocaleMessages(newLocale);
    if (requestedLocale.current !== newLocale) return;
    onItsWay.current = false;
    // Before the render that shows it: dates are written while it runs.
    setAppDateLocale(newLocale);
    setShown({ locale: newLocale, translations: messages });
    setIsLoading(false);
  }, []);

  const setLocale = useCallback((newLocale: Locale, options?: SetLocaleOptions) => {
    const remember = options?.remember !== false;
    void loadLocale(newLocale);
    // In memory too: a pick the browser cannot store (storage full or
    // blocked) still holds for this session.
    setChosenLocale(remember ? newLocale : null);
    // The choice key says someone picked it, so it outranks the platform's
    // default (src/i18n/config.ts LOCALE_CHOICE_KEY); a switch that is not a
    // pick forgets it, and the next load opens in the default.
    try {
      if (remember) localStorage.setItem(LOCALE_CHOICE_KEY, newLocale);
      else localStorage.removeItem(LOCALE_CHOICE_KEY);
    } catch {
      /* storage unavailable: the switch still applies to this page */
    }
  }, [loadLocale]);

  // The first language, when the page did not come with its words.
  useEffect(() => {
    if (isLoading) void loadLocale(requestedLocale.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);

  // The platform's brand in text (src/lib/brand.ts): the Iranian edition's
  // fixed WebYar strings, or the International platform's own name. A change
  // (the public config arriving) re-renders every translation.
  const brandVersion = useBrandVersion();

  const t = useCallback((key: TranslationKey, params?: Record<string, string | number>): string => {
    let value: string = key;
    // One of something has its own words where the language gives it some (`<key>_one`).
    if (params && Number(params.count) === 1) {
      const one = `${key}_one`;
      const own = getNestedValue(translations as unknown as Record<string, unknown>, one);
      if (own !== one) value = own;
    }
    if (value === key) value = getNestedValue(translations as unknown as Record<string, unknown>, key);
    if (value === key) {
      value = getNestedValue(fallbackTranslations as unknown as Record<string, unknown>, key);
    }
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        // Every occurrence: a text may use the same value twice.
        value = value.split(`{{${k}}}`).join(String(v));
      });
    }
    // Brand tokens ({{brand}}, {{supportEmail}}, …) the caller did not fill.
    return fillBrandTokens(value, brandTokens(locale));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- brandVersion invalidates the brand tokens
  }, [translations, fallbackTranslations, locale, brandVersion]);

  // Nothing is drawn before the first words are here, to prevent a flash
  if (isLoading) {
    return null;
  }

  return (
    <I18nContext.Provider value={{ locale, dir, setLocale, chosenLocale, suggestedLocale, suggestLocale, t, isLoading }}>
      <DirectionProvider dir={dir}>{children}</DirectionProvider>
    </I18nContext.Provider>
  );

}

export function useI18n() {
  return useContext(I18nContext);
}

export function useTranslation() {
  const { t, locale, dir } = useI18n();
  return { t, locale, dir };
}
