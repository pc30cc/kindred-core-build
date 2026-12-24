/**
 * Two animations of src/index.css whose end state matters.
 *
 *   - The Super Admin's page entrance leaves nothing on the page: a kept
 *     transform would hold a `fixed` notice to the page instead of the window.
 *   - The sign-in pages' feature strip loops without a gap: the track holds
 *     its items twice, starts at the strip's left edge and moves left by half
 *     of its width, and both halves are equally wide.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { AuthHeroPanel } from '@/components/auth/AuthHeroPanel';

// The panel's own clip, which waits to be in view.
vi.mock('@/components/site/LoopVideo', () => ({ LoopVideo: () => null }));

const css = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));
function animationOf(selector: string): string {
  let value = '';
  css.walkRules((rule) => {
    if (rule.selector !== selector || rule.parent?.type !== 'root') return;
    rule.walkDecls('animation', (d) => { value = d.value; });
  });
  return value;
}
function endOf(name: string): string {
  let value = '';
  css.walkAtRules('keyframes', (at) => {
    if (at.params === name) at.walkRules('to', (to) => { to.walkDecls('transform', (d) => { value = d.value; }); });
  });
  return value;
}

describe('animations of index.css', () => {
  it('the admin page entrance keeps no transform on the page', () => {
    const animation = animationOf('.admin-main > div > div');
    expect(animation).toContain('admin-page-enter');
    expect(animation).not.toMatch(/\b(both|forwards)\b/);
  });

  it('the feature strip moves left by one copy of its items', () => {
    expect(animationOf('.animate-marquee')).toContain('wy-marquee');
    expect(endOf('wy-marquee')).toBe('translateX(-50%)');
    const { container } = render(
      <I18nProvider initialLocale="en" initialTranslations={en}><AuthHeroPanel title="" subtitle="" /></I18nProvider>,
    );
    const track = container.querySelector<HTMLElement>('.animate-marquee')!;
    expect(track.parentElement!.dir).toBe('ltr');
    expect(track.style.animationDirection).toBe('');
    const items = Array.from(track.children).map((c) => c.textContent);
    expect(items.slice(0, items.length / 2)).toEqual(items.slice(items.length / 2));
    // The gap after the last item, as between the others.
    expect(track.className).toMatch(/\bgap-2\b/);
    expect(track.className).toMatch(/\bpe-2\b/);
  });
});
