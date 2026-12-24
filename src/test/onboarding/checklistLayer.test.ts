// @vitest-environment node
/**
 * The setup checklist stands over the page and under the shell's header and
 * side menu, whose menus (the account's, the workspaces') open over it: a
 * menu opens inside its header, so the header's own layer is what counts.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
/** The z-index of the class list that holds `around`. */
function layer(path: string, around: RegExp): number {
  const found = source(path).match(around);
  expect(found, `${around} in ${path}`).not.toBeNull();
  return Number(found![0].match(/\bz-(\d+)\b/)![1]);
}

describe('the setup checklist', () => {
  const checklist = layer('src/features/onboarding/SetupChecklist.tsx', /const position = 'fixed[^']*'/);
  it.each([
    ['the classic header', 'src/components/layout/AppTopBar.tsx', /data-shell="topbar" className="[^"]*"/],
    ['the Art header on a phone', 'src/themes/art/shell/ArtHeader.tsx', /<header data-shell="header" className="[^"]*"/],
    ['the Art header', 'src/themes/art/shell/ArtHeader.tsx', /<header data-shell="header" data-row[^>]*className="[^"]*"/],
    ['the Art side menu', 'src/themes/art/shell/ArtSidebar.tsx', /'relative z-\d+ flex h-full shrink-0 flex-col[^']*'/],
  ])('is under %s', (_name, path, around) => {
    expect(checklist).toBeLessThan(layer(path, around));
  });
  it('is over the page and its own sticky parts', () => {
    expect(checklist).toBeGreaterThanOrEqual(20);
  });
});
