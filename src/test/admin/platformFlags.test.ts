/**
 * Super Admin → Feature flags offers the flags the code reads
 * (shared/platformFlags.ts), each with its words in the three languages. A
 * file that starts to read `feature_flags` is looked at here first.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PLATFORM_FLAG_KEYS } from '../../../shared/platformFlags';
import { adminLookSettingsEn, adminLookSettingsFa, adminLookSettingsTr } from '@/i18n/adminPages/lookSettings';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'dist') return [];
    const path = `${dir}/${e.name}`;
    return e.isDirectory() ? sources(path) : /\.tsx?$/.test(e.name) ? [path] : [];
  });
}

describe('the platform flags', () => {
  it('have a name and a description in every language', () => {
    for (const words of [adminLookSettingsEn, adminLookSettingsFa, adminLookSettingsTr]) {
      for (const key of PLATFORM_FLAG_KEYS) {
        expect(words.flags.names[key]).toBeTruthy();
        expect(words.flags.descriptions[key]).toBeTruthy();
      }
    }
  });

  it('are read by the guide alone; the widget reads its own rows of each workspace', () => {
    const readers = ['server', 'worker', 'channels'].flatMap(sources)
      .filter((file) => /from\('feature_flags'\)/.test(readFileSync(join(process.cwd(), file), 'utf8'))).sort();
    expect(readers).toEqual([
      'server/routes/adminManagement.ts', 'server/routes/onboarding.ts', 'server/services/widget/configSnapshot.ts',
    ]);
  });
});
