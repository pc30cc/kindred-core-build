/**
 * The Windows installer (windows-native/src/Webyar.Setup) is a .NET Framework
 * app of its own and shares no code with the app it installs, so the rules
 * that need both to agree are kept here, on their sources.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const windows = path.resolve(__dirname, '../../../windows-native/src');
const read = (p: string) => readFileSync(path.join(windows, p), 'utf8');

/** A file's `#if BRAND_RESPOK … #else … #endif` constants, by brand. */
function brandConst(source: string, name: string): string[] {
  const [respok, webyar] = source.split('#if BRAND_RESPOK')[1].split('#endif')[0].split('#else');
  return [respok, webyar].map((block) => block.match(new RegExp(`const string ${name} = "([^"]+)"`))?.[1] ?? '');
}

describe('the Windows installer', () => {
  const installer = read('Webyar.Setup/Installer.cs');

  it('removes the attachments the app opened along with the rest of the user\'s data', () => {
    // Where the app puts them, and the same folder as the installer names it, per brand.
    expect(read('Webyar.App/Services/AppPaths.cs')).toContain('OpenedFiles => Path.Combine(Path.GetTempPath(), Brand.ExeName);');
    expect(installer).toContain('OpenedFilesDir => Path.Combine(Path.GetTempPath(), ExeBase);');
    const names = brandConst(read('Webyar.Core/Config/Brand.cs'), 'ExeName');
    expect(names).toEqual(['Respok', 'Webyar']);
    expect(brandConst(installer, 'ExeBase')).toEqual(names);
    const removed = installer.match(/if \(removeUserData\)\s*\{([^}]*)\}/)?.[1];
    expect(removed).toContain('TryDelete(DataDir);');
    expect(removed).toContain('TryDelete(OpenedFilesDir);');
  });

  it('opens in the language the app has on this PC, so an update keeps it', () => {
    const window = read('Webyar.Setup/MainWindow.xaml.cs');
    // What the window shows is what an install writes to the app's settings…
    expect(window).toContain('Language = _s.Code,');
    // …so it starts from the saved one; a PC without the app's settings gets the first-launch language.
    expect(window).toContain('private Strings _s = Strings.For(Installer.CurrentOptions().Language);');
    expect(installer).toContain('public string Language = Strings.SystemDefault();');
  });
});
