/** Super Admin → Map & Geo, the tile preview: the credit line is the one in the field, and only that. */
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { MapTilesPreview } from '@/components/admin/MapTilesPreview';

it('shows the credit as it is typed, without the ones before it', () => {
  const map = (attribution: string, maxZoom = 19) => (
    <MapTilesPreview tileUrl="https://tiles.example.com/{z}/{x}/{y}.png" attribution={attribution} minZoom={0} maxZoom={maxZoom} centerLat={0} centerLng={0} zoom={2} heightPx={200} />
  );
  const { container, rerender } = render(map('First'));
  const credit = () => container.querySelector('.leaflet-control-attribution')!.textContent!.replace(/^.*\|\s*/, '');
  expect(credit()).toBe('First');
  for (const typed of ['Firs', 'New', 'New one']) {
    rerender(map(typed));
    expect(credit()).toBe(typed);
  }
  rerender(map('New one', 12));
  expect(credit()).toBe('New one');
  rerender(map(''));
  expect(container.querySelector('.leaflet-control-attribution')!.textContent).not.toContain('New');
});
