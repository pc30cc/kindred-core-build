/**
 * The operators' thread carries a `translation` field on some messages since
 * migration 449b (docs/visitor-widget/P2B.md §8), and the native apps, the
 * installed versions included, read the same answer and have no words for it.
 * What makes that safe is that each decoder leaves a field it does not know
 * alone. This holds the four of them to it: a decoder made strict fails here
 * before a translated chat stops opening on somebody's phone. (What the apps
 * do with a message they decode is tested in their own suites.)
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
/** `struct <name> …{ … }` of a Swift file, to its closing brace. */
const structOf = (source: string, name: string) => source.match(new RegExp(`^struct ${name}: [\\s\\S]*?^}`, 'm'))?.[0] ?? '';
const files = (dir: string, extension: string): string[] => readdirSync(join(process.cwd(), dir), { recursive: true })
  .map(String).filter((f) => f.endsWith(extension)).map((f) => join(dir, f));

describe('a message with a field the app does not know', () => {
  it('Android: the client\'s Json ignores unknown keys', () => {
    const client = read('android/app/src/main/kotlin/com/platform/app/core/net/ApiClient.kt');
    const json = client.match(/private val json = Json \{([\s\S]*?)\n {4}\}/)?.[1] ?? '';
    expect(json).toMatch(/^\s*ignoreUnknownKeys = true$/m);
  });

  it('iOS and macOS: the message reads the keys it names, and no others', () => {
    for (const path of ['ios/Webyar/Sources/Core/Models/Models.swift', 'macos/Webyar/Core/Api/Models.swift']) {
      const message = structOf(read(path), 'Message');
      expect(message, path).toMatch(/^struct Message: Codable/);
      // Codable skips what is not asked for; only code that lists all keys could refuse one.
      expect(message, path).not.toMatch(/allKeys|dataCorrupted|typeMismatch/);
      expect(message, path).not.toMatch(/translation/i);
    }
  });

  it('Windows: System.Text.Json\'s default, skipping unknown members, is not turned off', () => {
    const options = read('windows-native/src/Webyar.Core/Api/Json.cs').match(/Options = new\(\)\s*\{([\s\S]*?)\};/)?.[1] ?? '';
    expect(options).toContain('PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower');
    for (const file of files('windows-native/src/Webyar.Core', '.cs')) {
      expect(read(file), file).not.toMatch(/UnmappedMemberHandling/);
    }
  });
});
