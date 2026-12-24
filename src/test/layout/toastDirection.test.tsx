/**
 * A toast reads from the start of its language: the icon, the text beside it
 * and the button at the far end. The toaster's own `dir` turns the row; a
 * class that reverses it too would turn it back.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const lang = vi.hoisted(() => ({ dir: 'rtl' }));
vi.mock('@/i18n', () => ({ useI18n: () => ({ dir: lang.dir }) }));

const { Toaster, toast } = await import('@/components/ui/sonner');

afterEach(() => { toast.dismiss(); cleanup(); });

it.each(['rtl', 'ltr'])('the row follows the language once: %s', async (dir) => {
  lang.dir = dir;
  render(<Toaster />);
  await act(async () => {
    toast.success('Saved', { action: { label: 'Open', onClick: () => undefined } });
    await new Promise((r) => setTimeout(r, 20));
  });
  const row = screen.getByText('Saved').closest('[data-sonner-toast]') as HTMLElement;
  expect(row.closest('[data-sonner-toaster]')?.getAttribute('dir')).toBe(dir);
  expect(row.className).not.toMatch(/flex-row-reverse/);
  expect([...row.children].map((c) => ['data-icon', 'data-content', 'data-button'].find((a) => c.hasAttribute(a)))).toEqual(['data-icon', 'data-content', 'data-button']);
});
