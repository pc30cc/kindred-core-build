/** Labels and tables of the panel leave a longer language its room: a label takes a second line before it is cut. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8');
const classOf = (source: string, marker: RegExp) => source.match(marker)?.[1] ?? '';

describe('a longer language', () => {
  it.each([
    ['call center tiles', 'src/features/calls/callCenterUi.tsx', /data-metric-label className="([^"]+)"/],
    ['service levels', 'src/pages/app/call-center/OverviewPage.tsx', /data-level-stat[^>]*>\s*<div className="([^"]+)"/],
    ['AI menu', 'src/components/layout/AiAgentLayout.tsx', /data-section-nav-desc className="([^"]+)"/],
  ])('%s: two lines, no widened capitals', (_name, file, marker) => {
    const classes = classOf(read(file), marker);
    expect(classes).toMatch(/line-clamp-2/);
    expect(classes).not.toMatch(/truncate|uppercase|tracking-wide/);
  });

  it('the period of Web Analytics keeps its width on a phone', () => {
    expect(read('src/pages/app/seo/WebAnalyticsSection.tsx')).toMatch(/w-\[160px\] shrink-0/);
  });

  it('the contacts table drops its secondary columns on narrow screens, header and rows alike', () => {
    const page = read('src/pages/app/ContactsPage.tsx');
    for (const [col, hidden] of Object.entries({ email: 'md', location: 'md', segments: 'md', preview: 'md', source: 'lg', company: 'lg', score: 'xl' })) {
      const cells = [...page.matchAll(new RegExp(`(?:data-)?col="${col}"[^>]*?className="([^"]+)"`, 'g'))].map((m) => m[1]);
      expect(cells, col).toHaveLength(3);
      for (const c of cells) expect(c, col).toContain(`max-${hidden}:hidden`);
    }
  });
});
