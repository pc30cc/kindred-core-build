/**
 * What the native apps' texts promise is what the product does. The apps
 * cannot be run on this machine, so this reads their string sources (Android's
 * Strings.kt is generated from the iOS file: src/test/android/stringsSync.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import enLocale from '@/i18n/locales/en';
import faLocale from '@/i18n/locales/fa';
import trLocale from '@/i18n/locales/tr';

type NavCopy = { settingsNav: { items: Record<string, string> } };
const MENU = Object.fromEntries(
  Object.entries({ en: enLocale, fa: faLocale, tr: trLocale })
    .map(([lang, locale]) => [lang, (locale as unknown as NavCopy).settingsNav.items.cannedResponses]),
);

const IOS = readFileSync('ios/Webyar/Sources/Localization/Strings.swift', 'utf8');
const ANDROID = readFileSync('android/app/src/main/kotlin/com/platform/app/i18n/StringsAndroid.kt', 'utf8');
const AVAILABILITY_KT = readFileSync('android/app/src/main/kotlin/com/platform/app/feature/settings/AvailabilitySection.kt', 'utf8');

function body(source: string, signature: string, end: string): string {
  const at = source.indexOf(signature);
  expect(at, signature).toBeGreaterThan(-1);
  return source.slice(at, source.indexOf(end, at));
}
const swift = (name: string) => body(IOS, `static func ${name}(`, '\n    }\n');
const line = (text: string, lang: string) =>
  new RegExp(`case \\.${lang}: (?:text = )?"(.*)"`).exec(text)?.[1] ?? '';

describe('the empty saved replies screen', () => {
  it.each(['en', 'fa', 'tr'])('names the panel menu item as the panel does (%s)', (lang) => {
    expect(line(swift('shortcutsEmptyBody'), lang)).toContain(MENU[lang]);
    for (const file of ['windows/src/renderer/src/i18n/strings.json', 'windows-native/src/Webyar.Core/Localization/strings.json']) {
      const table = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, string>>;
      expect(table[lang].shortcutsEmptyBody, file).toContain(MENU[lang]);
    }
  });
});

describe('the availability hint', () => {
  it('on the iPhone names no other phone platform', () => {
    expect(swift('availabilityWhenUsingAppHint')).not.toMatch(/android|اندروید|أندرويد/i);
  });

  it('on Android says that the Android app counts, in every language', () => {
    expect(AVAILABILITY_KT).toContain('StrAndroid.availabilityWhenUsingAppHint(language)');
    const text = body(ANDROID, 'fun availabilityWhenUsingAppHint(', '\n    }\n');
    for (const lang of ['EN', 'FA', 'TR']) expect(text).toMatch(new RegExp(`Language\\.${lang} -> ".*(Android|اندروید)`));
  });
});

describe('the quiet hours footer', () => {
  // What the server lets through (server/services/push/recipients.ts): a
  // mention, and what is addressed to the operator just as personally.
  it.each([
    ['en', ['mention', 'colleagues', 'calls', 'support']],
    ['fa', ['نام شما', 'همکار', 'تماس', 'پشتیبانی']],
    ['tr', ['adınız', 'arkadaş', 'arama', 'destek']],
    ['ar', ['الإشارة', 'الزملاء', 'المكالمات', 'الدعم']],
  ])('names everything that still arrives (%s)', (lang, words) => {
    for (const word of words) expect(line(swift('pushQuietFooter'), lang)).toContain(word);
  });
});

describe('a support rating', () => {
  it('prints both numbers in the same digits', () => {
    expect(swift('sysSupportRating')).toContain('with: Format.number(score, language: l)');
    expect(line(swift('sysSupportRating'), 'fa')).toContain('{score} از ۵');
    expect(line(swift('sysSupportRating'), 'ar')).toContain('{score}/٥');
    const manual = readFileSync('android/app/src/main/kotlin/com/platform/app/i18n/StringsManual.kt', 'utf8');
    expect(body(manual, 'fun sysSupportRating(', '\n\n')).toContain('.replace("{score}", Format.number(score, l))');
    // The desktop apps' tables localise a number, never a string.
    expect(readFileSync('windows/src/renderer/src/lib/format.ts', 'utf8')).toContain("t('sysSupportRating', { score: formatNumber(score, language) })");
    expect(readFileSync('macos/Webyar/Core/Inbox/NotificationRules.swift', 'utf8')).toContain('s.get("sysSupportRating", "score", score)');
  });
});
