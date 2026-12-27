/** The panel's quick search offers Widget → Chat tools where the plan has any of its parts, and not for the mail parts alone while the platform mails no visitor. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import en from '@/i18n/locales/en';
import { CONTROLS_PLAN_KEYS } from '@/lib/widgetTabs';
import { WIDGET_RATING_REMINDER_KEY, WIDGET_TRANSCRIPT_EMAIL_KEY } from '../../../shared/visitorWidgetPlanKeys';

const plan = vi.hoisted(() => ({ keys: [] as readonly string[] }));
vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown>)?.[part], en) ?? key, dir: 'ltr', locale: 'en' }),
}));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => `/acme${path}` }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ isAdmin: true, roleKnown: true, inboxAllowed: true, visible: () => true, plan: { module: () => true, feature: (key: string) => plan.keys.includes(key) } }),
}));

const { CommandPalette } = await import('@/components/layout/CommandPalette');
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};
afterEach(cleanup);

const Where = () => { const { pathname, search } = useLocation(); return <output>{pathname + search}</output>; };
function find(text: string) {
  render(<MemoryRouter><CommandPalette /><Where /></MemoryRouter>);
  fireEvent.keyDown(document.body, { key: 'k', code: 'KeyK', ctrlKey: true });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: text } });
  return within(screen.getByRole('dialog')).queryAllByRole('option').find((option) => option.textContent === en.widgetPage.tabs.tools) ?? null;
}

describe('the quick search', () => {
  it('finds the chat tools by name with any of their keys, and opens the tab', () => {
    for (const key of CONTROLS_PLAN_KEYS) {
      plan.keys = [key];
      expect(find(en.widgetPage.tabs.tools), key).not.toBeNull();
      cleanup();
    }
    fireEvent.click(find(en.widgetPage.tabs.tools)!);
    expect(screen.getByRole('status').textContent).toBe('/acme/widget?tab=tools');
  });

  it('does not offer them to a plan without any', () => {
    for (const keys of [[], ['visitor_flows'], [WIDGET_TRANSCRIPT_EMAIL_KEY, WIDGET_RATING_REMINDER_KEY]]) {
      plan.keys = keys;
      expect(find(en.widgetPage.tabs.tools), keys.join()).toBeNull();
      cleanup();
    }
  });
});
