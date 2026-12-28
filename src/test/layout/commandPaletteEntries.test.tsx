/**
 * The quick search offers the settings pages and the widget page's tabs of
 * the member's own menus, each under its heading, and nothing they may not open.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import fa from '@/i18n/locales/fa';
import { settingsMenu } from '@/components/layout/settingsMenu';
import { WIDGET_TAB_KEYS } from '@/lib/widgetTabs';

const who = vi.hoisted(() => ({ admin: true, lacks: new Set<string>() }));
vi.mock('@/i18n', () => ({
  useTranslation: () => ({
    t: (k: string) => k.split('.').reduce<unknown>((o, p) => (o as Record<string, unknown>)?.[p], fa) ?? k,
    dir: 'rtl', locale: 'fa',
  }),
}));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => `/acme${p}` }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({
    isAdmin: who.admin, roleKnown: true, inboxAllowed: true,
    visible: (s: string) => who.admin || (s !== 'widget' && s !== 'billing' && s !== 'plugins'),
    plan: { module: () => true, feature: (key: string) => !who.lacks.has(key) },
  }),
}));

const { CommandPalette } = await import('@/components/layout/CommandPalette');
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};
afterEach(cleanup);

const Where = () => { const l = useLocation(); return <output>{l.pathname + l.search}</output>; };
function open() {
  render(<MemoryRouter><CommandPalette /><Where /></MemoryRouter>);
  fireEvent.keyDown(document.body, { key: 'k', code: 'KeyK', ctrlKey: true });
  return screen.getByRole('dialog');
}
const type = (text: string) => fireEvent.change(screen.getByRole('combobox'), { target: { value: text } });
const names = (box: HTMLElement) => within(box).queryAllByRole('option').map((o) => o.textContent);

describe('the quick search', () => {
  it('has each kind under its own heading', () => {
    const box = open();
    expect([...box.querySelectorAll('[cmdk-group-heading]')].map((h) => h.textContent)).toEqual(['صفحه‌ها', 'تنظیمات', 'ویجت']);
  });

  it('finds a settings page by its name, half space or not, and opens it', () => {
    const box = open();
    type('پاسخ های اماده');
    expect(names(box)[0]).toBe('پاسخ‌های آماده');
    fireEvent.click(within(box).getAllByRole('option')[0]);
    expect(screen.getByRole('status').textContent).toBe('/acme/settings/canned-responses');
  });

  it('finds a tab of the widget page and opens it', () => {
    const box = open();
    type('نصب');
    const install = within(box).getAllByRole('option').find((o) => o.textContent === fa.widgetPage.tabs.install)!;
    fireEvent.click(install);
    expect(screen.getByRole('status').textContent).toBe('/acme/widget?tab=install');
  });

  it('offers a tab of its own plan keys with any of them, and not without', () => {
    const tabs = ['flows', 'tickets', 'shop', 'tools'] as const;
    const shown = () => { const box = open(); const all = names(box); cleanup(); return tabs.filter((tab) => all.includes(fa.widgetPage.tabs[tab])); };
    expect(Object.keys(WIDGET_TAB_KEYS)).toEqual([...tabs]);
    expect(shown()).toEqual([...tabs]);
    for (const tab of tabs) {
      const keys = WIDGET_TAB_KEYS[tab]!;
      who.lacks = new Set(keys);
      expect(shown(), tab).toEqual(tabs.filter((other) => other !== tab));
      who.lacks = new Set(keys.slice(1));
      expect(shown(), tab).toContain(tab);
    }
    who.lacks = new Set();
  });

  it('offers a member only their own settings pages, and no widget', () => {
    who.admin = false;
    const box = open();
    const items = fa.settingsNav.items as Record<string, string>;
    const own = settingsMenu({ admin: false, widgetVisible: false }).flatMap((g) => g.items.map((i) => items[i.labelKey]));
    const shown = names(box);
    for (const name of own) expect(shown).toContain(name);
    expect(shown).not.toContain(items.staffAccess);
    expect(shown).not.toContain(fa.widgetPage.tabs.install);
    who.admin = true;
  });
});
