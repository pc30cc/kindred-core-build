import { Link, useLocation } from 'react-router-dom';
import { useTheme } from 'next-themes';
import { Moon, Sun, LifeBuoy, Settings2, Search } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useIsMobile } from '@/hooks/use-mobile';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import type { Locale } from '@/i18n/config';
import { LOCALE_CONFIG } from '@/i18n/config';
import { usePanelLanguages } from '@/hooks/usePlatformRegion';
import { updateAccount } from '@/lib/account-api';
import { UserMenu } from '@/components/layout/UserMenu';
import { AlertsMenu } from '@/components/layout/AlertsMenu';

/**
 * Slim, sticky toolbar pinned to the top of the workspace shell.
 * Utilities are grouped into clearly separated clusters:
 * search | preferences | workspace shortcuts | account.
 *
 * A page can inject its own toolbar (e.g. Inbox's Open/AI/Colleagues tabs)
 * via a React portal into #topbar-page-slot (see InboxPage.tsx's
 * ToolbarPortal). On desktop that slot sits INLINE in the single icon row
 * (it always did). On mobile there is no room for a page's tabs next to
 * the icon cluster without both getting crushed -- confirmed broken in
 * production (Inbox's tabs visually colliding with the app icons) -- so on
 * mobile the slot becomes its OWN full-width row underneath, horizontally
 * scrollable. `#topbar-page-slot:empty` collapses to zero height (see
 * index.css), so pages that never portal anything (Dashboard, Knowledge
 * Base, ...) show no empty second row.
 */
export function AppTopBar() {
  const { t: tRaw, locale, setLocale } = useI18n();
  const { locales: allowedLocales, switcher: canSwitchLanguage } = usePanelLanguages();
  const t = tRaw as unknown as (key: string) => string;
  const { theme, resolvedTheme, setTheme } = useTheme();
  const wsPath = useWorkspacePath();
  const location = useLocation();
  const isInbox = /\/inbox(\/|$|\?)/.test(location.pathname);
  const isMobile = useIsMobile();

  // What is on screen: while the theme is "system" that is the device's.
  const isDark = (resolvedTheme ?? theme) === 'dark';

  // The operator's language, as Settings → Interface saves it: what the
  // server writes for them (push, mail, the native apps' system lines)
  // follows it. A failed save still switches this dashboard.
  const switchLocale = (next: Locale) => {
    setLocale(next);
    void updateAccount({ preferred_locale: next }).catch(() => undefined);
  };

  const pageSlot = (
    <div
      id="topbar-page-slot"
      className={
        isMobile
          ? 'relative z-10 flex w-full items-stretch overflow-x-auto border-t border-border/40 px-2'
          : 'relative z-10 flex h-full min-w-0 flex-1 items-stretch'
      }
    />
  );

  return (
    <TooltipProvider delayDuration={200}>
      <header data-shell="topbar" className="sticky top-0 z-30 flex flex-col border-b border-border/60 bg-background/70 backdrop-blur-xl supports-[backdrop-filter]:bg-background/55">
        {/* Accent hairline */}
        <span data-shell-decor className="pointer-events-none absolute inset-x-0 top-[59px] z-20 h-px bg-gradient-to-r from-transparent via-primary/40 to-transparent" />

        {/* On a phone everything is a little closer: the account button is the last one, and has to fit too. */}
        <div
          className={`flex h-[60px] shrink-0 items-center gap-2 pe-3 sm:gap-4 sm:pe-5 ${
            isInbox ? 'ps-0' : 'ps-3 sm:ps-5'
          }`}
        >
        {/* Group 1 — Search (hidden on Inbox, where the toolbar hosts filter tabs) */}
        {!isInbox && (
        <button
          type="button"
          data-shell="search"
          data-tour="search"
          onClick={() =>
            document.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }),
            )
          }
          className="hidden w-[280px] items-center gap-2.5 rounded-2xl border border-border/60 bg-muted/40 px-4 py-2 text-sm text-muted-foreground shadow-sm transition-all hover:border-primary/40 hover:bg-muted hover:text-foreground md:flex lg:w-[380px]"
        >
          <Search className="h-7 w-7" />
          <span>{t('common.quickSearch') || 'Quick search'}</span>
          <kbd className="ms-auto rounded-md border border-border/70 bg-background px-2 py-0.5 font-sans text-[11px]">
            ⌘K
          </kbd>
        </button>
        )}

        {/* Page-owned toolbar slot — inline on desktop; on mobile it moves
            to its own row below (rendered after this row, see below) so it
            never has to share horizontal space with the icon cluster. */}
        {isMobile ? <div className="min-w-0 flex-1" /> : pageSlot}

        {/* Group 2 — Preferences: language + theme */}
        <div className="ms-auto flex items-center gap-2">
          {canSwitchLanguage && (
            <Select value={locale} onValueChange={(v) => switchLocale(v as Locale)}>
              <SelectTrigger className="h-10 w-[100px] sm:w-[126px] rounded-2xl border-border/60 bg-muted/40 text-sm shadow-sm focus:ring-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {allowedLocales.map((l) => (
                  <SelectItem key={l} value={l} className="text-xs">
                    {LOCALE_CONFIG[l].nativeLabel}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-10 w-10 rounded-2xl [&_svg]:size-7 text-muted-foreground hover:bg-transparent hover:text-foreground"
                onClick={() => setTheme(isDark ? 'light' : 'dark')}
                aria-label={isDark ? t('nav.lightMode') : t('nav.darkMode')}
              >
                 {isDark ? <Sun /> : <Moon />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {isDark ? t('nav.lightMode') : t('nav.darkMode')}
            </TooltipContent>
          </Tooltip>
        </div>

        {/* Group 3 — Workspace shortcuts */}
        <div className="flex items-center gap-2">
          <AlertsMenu />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                asChild
                variant="ghost"
                size="icon"
                className="hidden h-10 w-10 rounded-2xl [&_svg]:size-7 text-muted-foreground hover:bg-transparent hover:text-foreground md:inline-flex"
              >
                <Link to={wsPath('/settings')} aria-label={t('nav.workspaceSettings')}>
                   <Settings2 />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {t('nav.workspaceSettings') || 'Settings'}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                asChild
                variant="ghost"
                size="icon"
                className="hidden h-10 w-10 rounded-2xl [&_svg]:size-7 text-muted-foreground hover:bg-transparent hover:text-foreground md:inline-flex"
              >
                <Link to={wsPath('/knowledge-base')} aria-label={t('nav.getHelp')}>
                   <LifeBuoy />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('nav.getHelp') || 'Help'}</TooltipContent>
          </Tooltip>
        </div>

        {/* Group 4 — Account */}
        <UserMenu />
        </div>

        {/* Row B — mobile-only full-width page toolbar (e.g. Inbox's
            Open/AI/Colleagues tabs), scrollable, never sharing space with
            the icon cluster above. Collapses to zero height when empty. */}
        {isMobile && pageSlot}
      </header>
    </TooltipProvider>
  );
}
