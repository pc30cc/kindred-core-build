/**
 * The tab's title: the platform's, except on a page that manages its own (the
 * help center and the legal pages), whichever of the two comes first.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { applySeoHead, clearSeoHead, setBaseTitle } from '@/lib/seoHead';

beforeEach(() => { clearSeoHead(); document.title = ''; });

describe('the title of a page', () => {
  it('stays its own when the platform settings are read later, and gives way when it is left', () => {
    applySeoHead({ title: 'Privacy Policy' });
    setBaseTitle('Platform');
    expect(document.title).toBe('Privacy Policy');
    clearSeoHead();
    expect(document.title).toBe('Platform');
    expect(document.head.querySelector('[data-managed="seo"]')).toBeNull();
  });

  it('is the platform\'s elsewhere, and leaving a page that set none changes nothing', () => {
    setBaseTitle('Platform');
    expect(document.title).toBe('Platform');
    document.title = '(2) Platform';
    clearSeoHead();
    expect(document.title).toBe('(2) Platform');
  });

  // HelpNotFound stands inside the article's or the category's page, which lets go for it.
  it('every page that manages its head lets go of it, and the platform\'s goes through setBaseTitle', () => {
    const pages = ['kb', 'legal'].flatMap((dir) => readdirSync(`src/pages/public/${dir}`).map((file) => `src/pages/public/${dir}/${file}`))
      .filter((file) => !file.endsWith('/HelpNotFound.tsx'))
      .map((file) => readFileSync(file, 'utf8')).filter((source) => source.includes('applySeoHead('));
    expect(pages.length).toBeGreaterThan(5);
    for (const source of pages) expect(source).toContain('useEffect(() => clearSeoHead, [])');
    expect(readFileSync('src/features/branding/PlatformBrandingGate.tsx', 'utf8')).not.toMatch(/document\.title\s*=/);
  });
});
