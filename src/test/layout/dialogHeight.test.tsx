/**
 * A dialog is never taller than the window: a longer one scrolls inside
 * itself, so its Save button can be reached. One that sets its own height or
 * scroll keeps it.
 *
 * @vitest-environment jsdom
 */
import { expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { globSync, readFileSync } from 'node:fs';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '@/components/ui/alert-dialog';

const classes = (role: string) => screen.getByRole(role).className.split(/\s+/);

it('bounds a dialog to the window and scrolls inside', () => {
  render(<Dialog open><DialogContent aria-describedby={undefined}><DialogTitle>x</DialogTitle></DialogContent></Dialog>);
  expect(classes('dialog')).toEqual(expect.arrayContaining(['max-h-[calc(100dvh-1rem)]', 'overflow-y-auto']));
});

it('bounds an alert the same way', () => {
  render(<AlertDialog open><AlertDialogContent aria-describedby={undefined}><AlertDialogTitle>x</AlertDialogTitle></AlertDialogContent></AlertDialog>);
  expect(classes('alertdialog')).toEqual(expect.arrayContaining(['max-h-[calc(100dvh-1rem)]', 'overflow-y-auto']));
});

it('keeps a dialog\'s own height and scroll', () => {
  render(<Dialog open><DialogContent className="flex max-h-[90vh] flex-col overflow-hidden" aria-describedby={undefined}><DialogTitle>x</DialogTitle></DialogContent></Dialog>);
  expect(classes('dialog')).toEqual(expect.arrayContaining(['max-h-[90vh]', 'overflow-hidden']));
  expect(classes('dialog')).not.toContain('overflow-y-auto');
  expect(classes('dialog')).not.toContain('max-h-[calc(100dvh-1rem)]');
});

it('no dialog cuts off what is longer than the window: hidden overflow comes with a scroll of its own', () => {
  const cut: string[] = [];
  for (const file of globSync('src/**/*.tsx').filter((f) => !f.includes('src/test/') && !f.endsWith('ui/command.tsx'))) {
    for (const m of readFileSync(file, 'utf8').matchAll(/<(?:Alert)?DialogContent[^>]*className="([^"]*)"/g)) {
      if (/\boverflow-hidden\b/.test(m[1]) && !/\bmax-h-/.test(m[1])) cut.push(file);
    }
  }
  expect(cut).toEqual([]);
});
