/**
 * A contact's photo that cannot be loaded gives way to what a contact without
 * one shows, and the next contact shown in the same place has their own photo.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { ImageWithSkeleton } from '@/components/common/ImageWithSkeleton';

afterEach(cleanup);
const photo = (c: HTMLElement) => c.querySelector('img');
const disc = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-slot="contact-avatar"]')!;

describe('a photo that fails', () => {
  it('leaves the initials, and the next contact keeps their photo', () => {
    const { container, rerender } = render(<ContactAvatar name="Mina" avatarUrl="https://cdn.test/a.jpg" />);
    fireEvent.error(photo(container)!);
    expect(photo(container)).toBeNull();
    expect(disc(container).dataset.variant).toBe('initials');
    expect(disc(container).textContent).toContain('M');

    rerender(<ContactAvatar name="Sara" avatarUrl="https://cdn.test/b.jpg" />);
    expect(photo(container)?.getAttribute('src')).toBe('https://cdn.test/b.jpg');
    expect(disc(container).dataset.variant).toBe('image');
  });

  it('is forgotten by the image slot itself when another image comes', () => {
    const { container, rerender } = render(<ImageWithSkeleton src="a.png" />);
    fireEvent.error(photo(container)!);
    expect(photo(container)).toBeNull();
    rerender(<ImageWithSkeleton src="b.png" />);
    expect(photo(container)?.className).toContain('opacity-0');
    fireEvent.load(photo(container)!);
    expect(photo(container)?.className).toContain('opacity-100');
  });
});
