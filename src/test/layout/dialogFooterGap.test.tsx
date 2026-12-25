/**
 * The buttons of a dialog's, an alert's and a sheet's footer are kept apart in
 * both reading directions: by a gap between them, never by a left margin,
 * which in Persian falls on the outer edge and leaves the buttons touching.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { DialogFooter } from '@/components/ui/dialog';
import { AlertDialogFooter } from '@/components/ui/alert-dialog';
import { SheetFooter } from '@/components/ui/sheet';

describe.each([['dialog', DialogFooter], ['alert', AlertDialogFooter], ['sheet', SheetFooter]] as const)('the %s footer', (_name, Footer) => {
  it('keeps its buttons apart by a gap', () => {
    const { container } = render(<div dir="rtl"><Footer><button /><button /></Footer></div>);
    const footer = container.querySelector<HTMLElement>('[data-slot$="-footer"]')!;
    expect(footer.classList.contains('gap-2')).toBe(true);
    expect(footer.className).not.toMatch(/space-x-/);
  });
});

it('the Art theme sets its gap on a class these footers have', () => {
  const css = readFileSync('src/themes/art/components.css', 'utf8');
  const classes = [...css.matchAll(/data-slot="(?:dialog|sheet)-footer"\]\)\.([\w\\:-]+)/g)].map((m) => m[1].replace(/\\/g, ''));
  expect(classes.length).toBeGreaterThan(0);
  const { container } = render(<DialogFooter />);
  const footer = container.firstElementChild!;
  for (const name of classes) expect(footer.classList.contains(name)).toBe(true);
});
