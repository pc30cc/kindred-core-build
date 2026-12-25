/**
 * A progress bar fills from the side reading starts on: the right in Persian,
 * the left in English and Turkish. The filled part is a block with a width,
 * which the page's direction puts at its start; a sideways shift would fill
 * from the left everywhere.
 */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Progress } from '@/components/ui/progress';

function fill(value: number | null | undefined): HTMLElement {
  const { container } = render(<div dir="rtl"><Progress value={value} /></div>);
  return container.querySelector<HTMLElement>('[data-slot="progress-indicator"]')!;
}

describe('Progress', () => {
  it('is as wide as its value, and is never shifted', () => {
    const el = fill(30);
    expect(el.style.width).toBe('30%');
    expect(el.style.transform).toBe('');
    expect(el.classList.contains('w-full')).toBe(false);
  });

  it.each([[null, '0%'], [undefined, '0%'], [Number.NaN, '0%'], [-5, '0%'], [100, '100%'], [120, '100%']])(
    'reads %s as %s',
    (value, width) => {
      expect(fill(value).style.width).toBe(width);
    },
  );
});
