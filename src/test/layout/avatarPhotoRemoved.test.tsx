/**
 * An avatar whose photo is taken out shows the silhouette at once (owner's
 * rule: a silhouette where there is no photo), and a new photo takes its place
 * again.
 */
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';

/** An image the browser has already. */
class LoadedImage extends EventTarget {
  src = '';
  complete = true;
  naturalWidth = 10;
}
beforeEach(() => vi.stubGlobal('Image', LoadedImage));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const avatar = (url: string | null) => (
  <StrictMode>
    <Avatar>
      {url ? <AvatarImage src={url} alt="photo" /> : null}
      <AvatarFallback className="mine"><i data-silhouette /></AvatarFallback>
    </Avatar>
  </StrictMode>
);
const shown = () => [document.querySelector('img')?.getAttribute('src') ?? null, Boolean(document.querySelector('[data-slot="avatar-fallback"].mine [data-silhouette]'))];

describe('an avatar', () => {
  it('goes back to the silhouette when its photo is removed', () => {
    const view = render(avatar(null));
    expect(shown()).toEqual([null, true]);
    view.rerender(avatar('/a.png'));
    expect(shown()).toEqual(['/a.png', false]);
    view.rerender(avatar(null));
    expect(shown()).toEqual([null, true]);
    view.rerender(avatar('/b.png'));
    expect(shown()).toEqual(['/b.png', false]);
  });
});
