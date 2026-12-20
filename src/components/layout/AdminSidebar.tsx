/**
 * Super Admin's sidebar: the platform mark, quick search (⌘K), the pages by
 * group (adminNav.ts), and the signed-in admin with "Back to app" and
 * "Sign out". On a wide screen it folds to icons (remembered on this
 * device); on a phone it slides in over the page.
 */
import { Link, useLocation } from 'react-router-dom';
import { ChevronsLeft, ChevronsRight, LogOut, ArrowLeft, ArrowRight, X, ShieldCheck, Search, MoreVertical } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/features/auth/AuthContext';
import { useProfile } from '@/hooks/useProfile';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useEffect, useState, type ReactElement } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { OperatorAvatar } from '@/components/ui/operator-avatar';
import { ADMIN_NAV, ADMIN_NAV_GROUPS, adminNavLabelKey, isAdminNavActive } from './adminNav';

const COLLAPSED_KEY = 'admin-sidebar-collapsed';

export function AdminSidebar({
  mobileOpen = false, onMobileClose, onOpenSearch,
}: { mobileOpen?: boolean; onMobileClose?: () => void; onOpenSearch?: () => void }) {
  const location = useLocation();
  const { user, signOut } = useAuth();
  const { data: profile } = useProfile();
  const { t, dir } = useTranslation();
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSED_KEY) === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0'); } catch { /* private mode */ }
  }, [collapsed]);

  const isRtl = dir === 'rtl';
  const CollapseIcon = (collapsed !== isRtl) ? ChevronsRight : ChevronsLeft;
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const name = profile?.full_name || user?.email || '';
  const email = profile?.email || user?.email || '';

  // On a phone the drawer is always full width.
  const render = (folded: boolean, mobile: boolean) => (
    <aside
      className={cn(
        'flex h-dvh flex-col border-e border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200',
        folded ? 'w-[4.25rem]' : mobile ? 'w-[min(18rem,86vw)]' : 'w-64',
        mobile && 'pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] shadow-2xl',
      )}
    >
      {/* Brand */}
      <div className={cn('flex h-16 shrink-0 items-center gap-2 border-b border-sidebar-border', folded ? 'justify-center px-2' : 'px-4')}>
        <Link to="/admin" onClick={onMobileClose} className="flex min-w-0 items-center gap-2.5" aria-label={t('admin.nav.title')}>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <ShieldCheck className="h-[18px] w-[18px]" />
          </span>
          {!folded && (
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-sm font-semibold">{t('admin.nav.title')}</span>
              <span className="block truncate text-[11px] text-sidebar-muted-foreground">{t('admin.nav.platformManagement')}</span>
            </span>
          )}
        </Link>
        {mobile && (
          <button onClick={onMobileClose} className="ms-auto rounded-lg p-2 text-sidebar-muted-foreground hover:bg-sidebar-accent" aria-label={t('admin.nav.closeMenu')}>
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Quick search */}
      <div className={cn('shrink-0 pt-3', folded ? 'px-2' : 'px-3')}>
        <NavTip show={folded} label={t('admin.nav.search')}>
          <button
            type="button"
            onClick={() => { onMobileClose?.(); onOpenSearch?.(); }}
            aria-label={t('admin.nav.search')}
            className={cn(
              'flex h-9 w-full items-center gap-2 rounded-lg border border-sidebar-border bg-background/60 text-sm text-sidebar-muted-foreground transition-colors hover:border-primary/30 hover:text-sidebar-foreground',
              folded ? 'justify-center' : 'px-2.5',
            )}
          >
            <Search className="h-4 w-4 shrink-0" />
            {!folded && (
              <>
                <span className="truncate">{t('admin.nav.searchPlaceholder')}</span>
                <kbd className="ms-auto hidden sm:inline-block rounded border border-sidebar-border bg-sidebar px-1.5 font-mono text-[10px]" dir="ltr" data-latin-digits="">⌘K</kbd>
              </>
            )}
          </button>
        </NavTip>
      </div>

      {/* Pages */}
      <nav className="admin-scrollbar flex-1 overflow-y-auto px-2 pb-3" aria-label={t('admin.nav.title')}>
        {ADMIN_NAV_GROUPS.map((group, gi) => (
          <div key={group} className={cn(gi === 0 ? 'mt-3' : 'mt-4')}>
            {folded
              ? gi > 0 && <div className="mx-3 mb-2 border-t border-sidebar-border" />
              : <p className="mb-1 px-3 text-[11px] font-medium text-sidebar-muted-foreground">{t(`admin.nav.groups.${group}` as TranslationKey)}</p>}
            <ul className="space-y-0.5">
              {ADMIN_NAV.filter(item => item.group === group).map(item => {
                const active = isAdminNavActive(item, location.pathname);
                const label = t(adminNavLabelKey(item));
                return (
                  <li key={item.key}>
                    <NavTip show={folded} label={label}>
                      <Link
                        to={item.path}
                        onClick={onMobileClose}
                        aria-current={active ? 'page' : undefined}
                        aria-label={folded ? label : undefined}
                        className={cn(
                          'group relative flex items-center gap-3 rounded-lg text-sm transition-colors',
                          mobile ? 'h-11' : 'h-9',
                          folded ? 'justify-center' : 'px-3',
                          active
                            ? 'bg-primary/10 font-medium text-primary'
                            : 'text-sidebar-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
                        )}
                      >
                        {active && <span className="absolute inset-y-1.5 start-0 w-[3px] rounded-full bg-primary" aria-hidden />}
                        <item.icon className="h-[18px] w-[18px] shrink-0" />
                        {!folded && <span className="truncate">{label}</span>}
                      </Link>
                    </NavTip>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* The signed-in admin */}
      <div className="shrink-0 space-y-1 border-t border-sidebar-border p-2">
        {!mobile && (
          <NavTip show={folded} label={t('admin.nav.collapseMenu')}>
            <button
              type="button"
              onClick={() => setCollapsed(c => !c)}
              aria-label={t('admin.nav.collapseMenu')}
              aria-pressed={folded}
              className={cn('flex h-9 w-full items-center gap-3 rounded-lg text-sm text-sidebar-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground', folded ? 'justify-center' : 'px-3')}
            >
              <CollapseIcon className="h-4 w-4 shrink-0" />
              {!folded && <span className="truncate">{t('admin.nav.collapseMenu')}</span>}
            </button>
          </NavTip>
        )}
        <DropdownMenu modal={false} dir={dir}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t('admin.nav.account')}
              className={cn('flex w-full items-center gap-2.5 rounded-lg p-1.5 text-start hover:bg-sidebar-accent', folded && 'justify-center')}
            >
              <OperatorAvatar src={profile?.avatar_url} alt={name} className="h-8 w-8" tone="tint" />
              {!folded && (
                <>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate text-sm font-medium">{name}</span>
                    <span className="block truncate text-[11px] text-sidebar-muted-foreground" dir="ltr" data-latin-digits="" style={{ textAlign: isRtl ? 'right' : 'left' }}>{email}</span>
                  </span>
                  <MoreVertical className="h-4 w-4 shrink-0 text-sidebar-muted-foreground" />
                </>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align={folded ? 'start' : 'end'} className="w-60">
            <DropdownMenuLabel className="font-normal">
              <p className="truncate text-sm font-medium">{name}</p>
              <p className="truncate text-xs text-muted-foreground" dir="ltr" data-latin-digits="" style={{ textAlign: isRtl ? 'right' : 'left' }}>{email}</p>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="gap-2" asChild>
              <Link to="/app"><BackIcon className="h-4 w-4" />{t('admin.nav.backToApp')}</Link>
            </DropdownMenuItem>
            <DropdownMenuItem className="gap-2 text-destructive focus:text-destructive" onSelect={() => { void signOut(); }}>
              <LogOut className="h-4 w-4" />{t('auth.logout')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </aside>
  );

  return <>
    <div className="hidden lg:block">{render(collapsed, false)}</div>
    {mobileOpen && <button className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm lg:hidden" onClick={onMobileClose} aria-label={t('admin.nav.closeMenu')} />}
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('admin.nav.title')}
      aria-hidden={!mobileOpen}
      // Off screen it is out of the tab order and of the screen reader.
      {...(mobileOpen ? {} : { inert: '' })}
      className={cn('fixed inset-y-0 start-0 z-50 transition-transform duration-300 lg:hidden', mobileOpen ? 'translate-x-0' : isRtl ? 'translate-x-full' : '-translate-x-full')}
    >
      {render(false, true)}
    </div>
  </>;
}

/** A tooltip with the name, only while the sidebar shows icons. */
function NavTip({ show, label, children }: { show: boolean; label: string; children: ReactElement }) {
  const { dir } = useTranslation();
  if (!show) return children;
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={dir === 'rtl' ? 'left' : 'right'}>{label}</TooltipContent>
    </Tooltip>
  );
}
