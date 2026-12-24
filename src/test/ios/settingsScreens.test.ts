/**
 * What can be read of the iPhone and Mac screens without Xcode. The models
 * behind them are tested in ios/Webyar/Tests/App (NotificationSettingsTests,
 * AvailabilityTests, ProfileViewModelTests).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();

function swiftFiles(dir: string): { path: string; text: string }[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.swift'))
    .map((name) => {
      const path = join(ROOT, dir, name);
      return { path: relative(ROOT, path), text: readFileSync(path, 'utf8') };
    });
}

const ios = swiftFiles('ios/Webyar/Sources');
const mac = swiftFiles('macos/Webyar');

describe('a list written inside a sentence', () => {
  it('is joined with the comma of the language on screen', () => {
    const fixed = [...ios, ...mac]
      .filter(({ text }) => /separator: "،\s*"/.test(text))
      .map(({ path }) => path);
    expect(fixed).toEqual([]);
    expect(ios.find(({ path }) => path.endsWith('DeleteAccountView.swift'))?.text)
      .toContain('workspaces: blockedBy.joined(separator: language.listSeparator)');
  });
});

describe('a photo picked from the library', () => {
  it('leaves the picker empty whatever came of it, so the same photo can be picked again', () => {
    const handlers = ios.flatMap(({ path, text }) =>
      [...text.matchAll(/func \w+\(_ item: PhotosPickerItem[^)]*\) async \{\n([\s\S]*?)\n {4}\}/g)]
        .map((match) => ({ path, body: match[1] })),
    );
    expect(handlers.length).toBeGreaterThanOrEqual(3);
    for (const { path, body } of handlers) {
      const statements = body.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('//'));
      expect(statements[0], path).toBe('defer { photoItem = nil }');
    }
  });
});

describe('the availability section', () => {
  it('offers a retry once its read failed, instead of a spinner', () => {
    const section = ios.find(({ path }) => path.endsWith('AvailabilitySection.swift'))?.text ?? '';
    const failed = section.slice(section.indexOf('} else if model.loadFailed {'), section.indexOf('ProgressView()'));
    expect(failed).toContain('Str.availabilityLoadFailed(language)');
    expect(failed).toContain('Button(Str.retry(language))');
    expect(failed).toContain('await model.load()');
  });
});
