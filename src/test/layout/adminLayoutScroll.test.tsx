/**
 * Super Admin's pages scroll inside the shell's <main> (AdminLayout), which
 * the router does not reset. Another page opens at its top: an account opened
 * from far down Finance → Accounts showed the middle of the account page.
 * A tab or filter in the query string (?tab=, ?type=) keeps the place.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom';

vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }),
  useI18n: () => ({ locale: 'en', dir: 'ltr', setLocale: () => {} }),
}));
vi.mock('@/hooks/usePlatformRegion', () => ({
  usePanelLanguages: () => ({ locales: ['en'], defaultLocale: 'en', switcher: false, ready: true }),
}));
vi.mock('@/components/layout/AdminSidebar', () => ({ AdminSidebar: () => null }));
vi.mock('@/components/layout/AdminCommandPalette', () => ({ AdminCommandPalette: () => null }));

const { AdminLayout } = await import('@/components/layout/AdminLayout');

const nav: { go?: NavigateFunction } = {};
function Page({ name }: { name: string }) {
  nav.go = useNavigate();
  return <p>{name}</p>;
}

function renderAdmin(at: string) {
  const { container } = render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route path="finance" element={<Page name="finance" />} />
          <Route path="finance/accounts/:id" element={<Page name="account" />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  const main = container.querySelector<HTMLElement>('main.admin-main');
  if (!main) throw new Error('no admin main');
  return main;
}

describe('Super Admin: where a page opens', () => {
  it('another page opens at its top', () => {
    const main = renderAdmin('/admin/finance?tab=accounts');
    main.scrollTop = 1400;
    act(() => { nav.go?.('/admin/finance/accounts/w1'); });
    expect(main.textContent).toContain('account');
    expect(main.scrollTop).toBe(0);
  });

  it('a tab in the query string keeps the place', () => {
    const main = renderAdmin('/admin/finance?tab=accounts');
    main.scrollTop = 640;
    act(() => { nav.go?.('/admin/finance?tab=revenue'); });
    expect(main.scrollTop).toBe(640);
  });

  it('Back to the list opens it at its top too, not where the account page was', () => {
    const main = renderAdmin('/admin/finance?tab=accounts');
    act(() => { nav.go?.('/admin/finance/accounts/w1'); });
    main.scrollTop = 900;
    act(() => { nav.go?.(-1); });
    expect(main.textContent).toContain('finance');
    expect(main.scrollTop).toBe(0);
  });
});
