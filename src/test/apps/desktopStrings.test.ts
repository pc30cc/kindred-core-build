/**
 * The copy both desktop apps show (windows-native/src/Webyar.Core/Localization/strings.json).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

type Table = Record<string, Record<string, string>>;

const root = path.resolve(__dirname, '../../..');
const json = (p: string) => JSON.parse(readFileSync(path.join(root, p), 'utf8')) as Table;
const LANGS = ['en', 'fa', 'tr'];
const SHARED = 'windows-native/src/Webyar.Core/Localization/strings.json';
const SCRIPT = path.join(root, 'windows-native/scripts/export-strings.mjs');

describe('windows-native/scripts/export-strings.mjs', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  /** Runs the script on a copy of the table. */
  function run(edit?: (table: Table) => void) {
    const dir = mkdtempSync(path.join(tmpdir(), 'desktop-strings-'));
    dirs.push(dir);
    const target = path.join(dir, 'strings.json');
    copyFileSync(path.join(root, SHARED), target);
    if (edit) {
      const table = JSON.parse(readFileSync(target, 'utf8')) as Table;
      edit(table);
      writeFileSync(target, JSON.stringify(table, null, 1) + '\n');
    }
    const before = readFileSync(target, 'utf8');
    let error = '';
    try {
      execFileSync(process.execPath, [SCRIPT, target], { stdio: 'pipe' });
    } catch (e) {
      error = String((e as { stderr: Buffer }).stderr) || 'failed';
    }
    return { before, after: readFileSync(target, 'utf8'), error };
  }

  it('keeps every line of the table word for word', () => {
    const { before, after, error } = run();
    expect(error).toBe('');
    // A line that differs was changed in strings.json only: word it in native-strings.json too.
    expect(JSON.parse(after)).toMatchObject(JSON.parse(before) as Table);
  });

  it('writes nothing when a line of the table is in none of its sources', () => {
    const { before, after, error } = run((table) => {
      for (const lang of LANGS) table[lang].onlyInTheTable = 'x';
    });
    expect(error).toContain('onlyInTheTable');
    expect(after).toBe(before);
  });
});

describe('the appearance hint', () => {
  it.each([SHARED, 'macos/Webyar/Resources/mac-strings.json'])('names the option as the picker does (%s)', (file) => {
    for (const lang of LANGS) expect(json(file)[lang].appearanceHint).toContain(json(SHARED)[lang].appearanceSystem);
  });
});

describe('the Persian headings of a call', () => {
  it('name the person, the events and the page', () => {
    const fa = json(SHARED).fa;
    expect(fa.ccContact).toBe(fa.contactInfo);
    expect(fa.ccTimeline).toBe('روند تماس');
    expect(fa.ccPageContext).toBe('اطلاعات صفحه');
  });

  it('are the same in the web panel', async () => {
    const { default: web } = await import('@/i18n/locales/fa');
    const fa = json(SHARED).fa;
    const queue = web.callCenter.queue;
    expect([queue.contact, queue.timeline, queue.pageContext]).toEqual([fa.ccContact, fa.ccTimeline, fa.ccPageContext]);
  });
});
