/**
 * A visitor without a photo whose operating system is known stands on that
 * system's gradient, the same one in the web inbox and in the phone apps.
 *
 * The web states it as CSS `hsl()` (`OS_GRADIENT`, ContactAvatar.tsx). The
 * apps carry the same numbers and must read them as HSL: their toolkits also
 * offer HSB/HSV, where the same triple is a much darker colour. What the
 * iPhone's conversion yields is tested in the app (OSGlyphTests.swift).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(path, 'utf8');
const KINDS = ['apple', 'windows', 'linux', 'android'] as const;

/** The six numbers after `start`, two `[hue, saturation %, lightness %]` stops. */
function stops(source: string, start: RegExp, colour: RegExp, scale = 1): number[][] {
  const at = source.search(start);
  expect(at, String(start)).toBeGreaterThan(-1);
  return [...source.slice(at).matchAll(colour)]
    .slice(0, 2)
    .map((m) => [Number(m[1]), Math.round(Number(m[2]) * scale), Math.round(Number(m[3]) * scale)]);
}

describe('operating-system avatar colours', () => {
  const web = read('src/components/inbox/ContactAvatar.tsx').split('OS_GRADIENT: ')[1];
  const ios = read('ios/Webyar/Sources/DesignSystem/Components/OSGlyph.swift').split('var gradient')[1];
  const android = read('android/app/src/main/kotlin/com/platform/app/ui/components/OsGlyph.kt').split('fun OsKind.brush')[1];

  it.each(KINDS)('%s: the web’s HSL gradient on both phones', (kind) => {
    const expected = stops(web, new RegExp(`${kind}:`), /hsl\((\d+) (\d+)% (\d+)%\)/g);
    expect(expected).toHaveLength(2);
    expect(
      stops(ios, new RegExp(`case \\.${kind}:`), /Color\(hsl: (\d+) \/ 360, saturation: ([\d.]+), lightness: ([\d.]+)\)/g, 100),
    ).toEqual(expected);
    expect(
      stops(android, new RegExp(`OsKind\\.${kind.toUpperCase()} ->`), /Color\.hsl\((\d+)f, ([\d.]+)f, ([\d.]+)f\)/g, 100),
    ).toEqual(expected);
  });
});
