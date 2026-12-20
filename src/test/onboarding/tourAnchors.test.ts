// @vitest-environment node
/**
 * The tour finds the menu's elements by their `data-tour` names
 * (docs/operations/ONBOARDING_GUIDE.md): `nav-<key>` on the menus, `nav-more`
 * (the Art top menu's "More"), `nav-menu` (the phone's bottom bar "Menu"),
 * `search` and `account`. A menu item whose key is renamed would leave its
 * step lighting nothing but the fallback, so every name a step can ask for
 * must stay carried by both shells: the classic sidebar (AppSidebar) and the
 * Art shell's menus (useArtNav's keys, drawn by ArtPrimaryNav and ArtSidebar).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AI_TIP_ANCHORS, tourSteps, type GuideFacts } from '@/features/onboarding/steps';

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

function facts(overrides: Partial<GuideFacts>): GuideFacts {
  return {
    isAdmin: true,
    isOwner: true,
    hasChatStatus: true,
    visible: () => true,
    teamChatPage: true,
    messengers: true,
    goals: ['chat', 'ai', 'calls', 'channels'],
    ...overrides,
  };
}

/** Every anchor any step can ask for: an owner with everything, a member with the Inbox, one without. */
const anchors = new Set(
  [
    ...tourSteps(facts({})),
    ...tourSteps(facts({ isAdmin: false, isOwner: false })),
    ...tourSteps(facts({ isAdmin: false, isOwner: false, hasChatStatus: false, visible: (s) => s !== 'inbox' })),
  ].flatMap((s) => [...s.anchors]).concat(AI_TIP_ANCHORS),
);
const FALLBACKS = new Set(['nav-more', 'nav-menu', 'nav-search']);
const menuKeys = [...anchors].filter((a) => a.startsWith('nav-') && !FALLBACKS.has(a)).map((a) => a.slice('nav-'.length));

const carries = (text: string, key: string) => text.includes(`key: '${key}'`) || text.includes(`data-tour="nav-${key}"`);

describe("the tour's anchors are on the menus", () => {
  it('names every section a step can light', () => {
    expect(menuKeys.sort()).toEqual(['aiAgent', 'callCenter', 'inbox', 'knowledgeBase', 'plugins', 'team', 'teamChat', 'widget']);
  });

  it.each(menuKeys)('the classic sidebar carries nav-%s', (key) => {
    const sidebar = source('src/components/layout/AppSidebar.tsx');
    expect(sidebar).toContain('data-tour={`nav-${item.key}`}');
    expect(carries(sidebar, key)).toBe(true);
  });

  it.each(menuKeys)("the Art shell's menus carry nav-%s", (key) => {
    expect(source('src/themes/art/shell/ArtPrimaryNav.tsx')).toContain('data-tour={`nav-${item.key}`}');
    expect(source('src/themes/art/shell/ArtSidebar.tsx')).toContain('data-tour={`nav-${item.key}`}');
    expect(carries(source('src/themes/art/shell/useArtNav.ts'), key)).toBe(true);
  });

  it('the fallbacks, the search and the account menu are carried too', () => {
    expect(source('src/themes/art/shell/ArtPrimaryNav.tsx')).toContain('data-tour="nav-more"');
    const phone = source('src/components/layout/MobileBottomNav.tsx');
    expect(phone).toContain('data-tour={`nav-${tab.key}`}');
    expect(phone).toContain("key: 'menu'");
    expect(source('src/components/layout/AppTopBar.tsx')).toContain('data-tour="search"');
    expect(source('src/themes/art/shell/ArtHeader.tsx')).toContain('data-tour="search"');
    expect(source('src/components/layout/UserMenu.tsx')).toContain('data-tour="account"');
    expect(anchors).toContain('search');
    expect(anchors).toContain('account');
  });
});
