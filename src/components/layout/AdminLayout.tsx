import { Link, Outlet, useLocation } from 'react-router-dom';
import { AdminSidebar } from './AdminSidebar';
import { AdminCommandPalette } from './AdminCommandPalette';
import { ADMIN_NAV, currentAdminNavItem, adminNavLabelKey, isAdminNavActive } from './adminNav';
import { useI18n, useTranslation } from '@/i18n';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Locale } from '@/i18n/config';
import { LOCALE_CONFIG } from '@/i18n/config';
import { usePanelLanguages } from '@/hooks/usePlatformRegion';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, Globe, MoreHorizontal, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ToastsBelow } from '@/components/ui/toast-place';

/**
 * Super Admin's frame: the sidebar, a header with where you are (Super
 * Admin › page), quick search (⌘K) and the panel's language when the
 * Super Admin shows the switcher, and the page.
 */
export function AdminLayout() {
  const { locale, dir, setLocale } = useI18n();
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { locales: allowedLocales, switcher: canSwitchLanguage } = usePanelLanguages();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const page = currentAdminNavItem(pathname);

  // A page opened from the drawer closes it, and so does Escape.
  useEffect(() => { setMobileNavOpen(false); }, [pathname]);
  // Another page opens at its top: pages scroll inside <main>, which the router
  // does not reset (an account opened from far down the list showed its middle).
  // A tab or filter in the query string (?tab=, ?type=) keeps the place.
  const mainRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [pathname]);
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileNavOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileNavOpen]);

  return (
    <div dir={dir} className="app-scope relative flex h-dvh overflow-hidden bg-muted/30 text-foreground">
      <AdminSidebar
        mobileOpen={mobileNavOpen}
        onMobileClose={() => setMobileNavOpen(false)}
        onOpenSearch={() => setSearchOpen(true)}
      />
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="z-20 flex min-h-16 shrink-0 items-center justify-between gap-3 border-b bg-background/85 px-3 pt-[env(safe-area-inset-top)] backdrop-blur-xl sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <nav className="flex min-w-0 items-center gap-1.5 text-sm" aria-label={t('admin.nav.title')}>
              <Link to="/admin" className="hidden shrink-0 text-muted-foreground hover:text-foreground sm:inline">{t('admin.nav.title')}</Link>
              {page && page.path !== '/admin' && (
                <>
                  <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-muted-foreground/60 rtl:rotate-180 sm:block" />
                  <span className="flex min-w-0 items-center gap-1.5 font-medium">
                    <page.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{t(adminNavLabelKey(page))}</span>
                  </span>
                </>
              )}
              {page?.path === '/admin' && (
                <>
                  <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-muted-foreground/60 rtl:rotate-180 sm:block" />
                  <span className="truncate font-medium">{t('admin.nav.dashboard')}</span>
                </>
              )}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" size="sm" className="hidden h-9 gap-2 bg-background text-muted-foreground lg:inline-flex" onClick={() => setSearchOpen(true)} aria-label={t('admin.nav.search')}>
              <Search className="h-4 w-4" />
              <span>{t('admin.nav.search')}</span>
              <kbd className="rounded border bg-muted px-1.5 font-mono text-[10px]" dir="ltr" data-latin-digits="">⌘K</kbd>
            </Button>
            {canSwitchLanguage && (
              <Select value={locale} onValueChange={(v) => setLocale(v as Locale)}>
                <SelectTrigger className="h-9 w-auto gap-2 bg-background" aria-label={t('admin.nav.language')}>
                  <Globe className="h-4 w-4 text-muted-foreground" />
                  <span className="hidden sm:inline"><SelectValue /></span>
                </SelectTrigger>
                <SelectContent>
                  {allowedLocales.map(l => (
                    <SelectItem key={l} value={l}>{LOCALE_CONFIG[l].nativeLabel}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        </header>
        <ToastsBelow />
        <main ref={mainRef} className="admin-main flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1600px] p-3 pb-6 sm:p-6 lg:p-8">
            <Outlet />
          </div>
        </main>
        <AdminTabBar
          pathname={pathname}
          menuOpen={mobileNavOpen}
          onSearch={() => setSearchOpen(true)}
          onMenu={() => setMobileNavOpen(true)}
        />
      </div>
      <AdminCommandPalette open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}

const TAB_KEYS = ['dashboard', 'users', 'workspaces'] as const;

/**
 * Phones only: the pages used most, search and the full menu, within thumb's
 * reach and above the home indicator.
 */
function AdminTabBar({ pathname, menuOpen, onSearch, onMenu }: {
  pathname: string; menuOpen: boolean; onSearch: () => void; onMenu: () => void;
}) {
  const { t } = useTranslation();
  const tabs = TAB_KEYS.map(key => ADMIN_NAV.find(item => item.key === key)!).filter(Boolean);
  const onTab = tabs.some(item => isAdminNavActive(item, pathname));
  const cell = 'flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[10.5px] font-medium transition-colors';
  return (
    <nav
      className="z-20 shrink-0 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden"
      aria-label={t('admin.nav.title')}
    >
      <div className="mx-auto flex h-14 max-w-lg items-stretch px-1">
        {tabs.map(item => {
          const active = isAdminNavActive(item, pathname);
          const Icon = item.icon;
          return (
            <Link
              key={item.key}
              to={item.path}
              aria-current={active ? 'page' : undefined}
              className={cn(cell, active ? 'text-primary' : 'text-muted-foreground hover:text-foreground')}
            >
              <span className={cn('flex h-7 w-12 items-center justify-center rounded-full transition-colors', active && 'bg-primary/10')}>
                <Icon className="h-[18px] w-[18px]" />
              </span>
              <span className="max-w-full truncate">{t(adminNavLabelKey(item))}</span>
            </Link>
          );
        })}
        <button type="button" onClick={onSearch} className={cn(cell, 'text-muted-foreground hover:text-foreground')}>
          <span className="flex h-7 w-12 items-center justify-center rounded-full"><Search className="h-[18px] w-[18px]" /></span>
          <span className="max-w-full truncate">{t('admin.nav.search')}</span>
        </button>
        <button
          type="button"
          onClick={onMenu}
          aria-expanded={menuOpen}
          className={cn(cell, !onTab || menuOpen ? 'text-primary' : 'text-muted-foreground hover:text-foreground')}
        >
          <span className={cn('flex h-7 w-12 items-center justify-center rounded-full', (!onTab || menuOpen) && 'bg-primary/10')}>
            <MoreHorizontal className="h-[18px] w-[18px]" />
          </span>
          <span className="max-w-full truncate">{t('admin.nav.more')}</span>
        </button>
      </div>
    </nav>
  );
}
