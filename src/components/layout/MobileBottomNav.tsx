import { Link, useLocation } from 'react-router-dom';
import { LayoutDashboard, Inbox, Radar, Users, Menu as MenuIcon } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useActiveWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { useInboxUnread } from '@/hooks/useConversations';
import { useColleagues, useTeamNews } from '@/hooks/useTeamChat';
import { useWorkspaceSections } from '@/hooks/useWorkspaceSections';
import { teamChatPageVisible, teamNewsVisible } from '@/lib/planAccess';
import { cn } from '@/lib/utils';
import { navItemActive } from '@/components/layout/navActive';
import { artSubPath } from '@/themes/art/shell/layout';

/**
 * Fixed bottom tab bar — the primary navigation surface on mobile web/PWA
 * (desktop keeps the permanent AppSidebar rail; see AppLayout.tsx). Only
 * a few destinations — Visitors only when the plan includes it, by the
 * sidebar's own rule: everything else (AI
 * Agent, Contacts, SEO, Settings, workspace switcher, Super Admin, ...) is
 * one tap away behind "Menu", which opens the full AppSidebar as a Sheet
 * drawer (`variant="drawer"`) — the same entitlement-gated nav content as
 * desktop, so nothing needs to be duplicated or kept in sync here.
 */
export function MobileBottomNav({ onMenuClick }: { onMenuClick: () => void }) {
  const { t } = useTranslation();
  const location = useLocation();
  const wsPath = useWorkspacePath();
  const { workspace } = useActiveWorkspace();
  // Visitors is a plan section and the Inbox a role one: the tabs follow the sidebar's rules.
  const sections = useWorkspaceSections();
  // The sidebar's Inbox badge: conversations with a visitor message nobody
  // has read. Asked for once the role is known (staff without an Inbox get 403).
  const { data: inboxUnread } = useInboxUnread(sections.roleKnown && sections.visible('inbox') ? workspace?.id : undefined);

  const sub = artSubPath(location.pathname, wsPath(''));
  const isActive = (subPath: string) => navItemActive(sub, subPath);

  const unreadChats = inboxUnread?.conversations ?? 0;
  // Staff have no Inbox; the team chat takes its tab.
  const teamChat = teamChatPageVisible(sections);
  const { data: teamChatDir } = useColleagues(teamChat ? workspace?.id : undefined);

  const teamNews = useTeamNews(teamNewsVisible(sections) ? workspace?.id : undefined);

  const tabs: { key: string; icon: React.ElementType; onClick?: () => void; to?: string; active: boolean; badge?: number; teamNews?: boolean }[] = [
    { key: 'dashboard', icon: LayoutDashboard, to: wsPath(''), active: isActive('') },
    ...(sections.visible('inbox')
      ? [{ key: 'inbox', icon: Inbox, to: wsPath('/inbox'), active: isActive('/inbox'), badge: unreadChats, teamNews }]
      : []),
    ...(teamChat
      ? [{ key: 'teamChat', icon: Users, to: wsPath('/team-chat'), active: isActive('/team-chat'), badge: teamChatDir?.total_unread ?? 0 }]
      : []),
    ...(sections.visible('visitors')
      ? [{ key: 'visitors', icon: Radar, to: wsPath('/visitors'), active: isActive('/visitors') }]
      : []),
    { key: 'menu', icon: MenuIcon, active: false, onClick: onMenuClick },
  ];

  return (
    <nav
      data-shell="bottom-nav"
      // `fixed` and pinned to the true visual viewport bottom — NOT a normal
      // flex-column child. Relying on flex sizing meant this bar's visibility
      // depended on every single page correctly respecting the shell's
      // height (h-dvh/flex-1) with no internal overflow of its own; any page
      // that didn't could push it below the fold. Being fixed makes it
      // immune to that entirely. AppLayout reserves the equivalent height
      // with a plain spacer div so page content still ends above it instead
      // of being covered by it.
      className="fixed inset-x-0 bottom-0 z-40 flex items-stretch border-t border-border/60 bg-background/95 backdrop-blur-xl supports-[backdrop-filter]:bg-background/80"
      // 60px of tabs above the phone's home indicator: the padding is inside
      // the height (border-box).
      style={{ height: 'calc(60px + env(safe-area-inset-bottom))', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      {tabs.map((tab) => {
        const content = (
          <>
            <span className="relative flex h-6 w-6 items-center justify-center">
              <tab.icon className={cn('h-5 w-5', tab.active ? 'text-primary' : 'text-muted-foreground')} />
              {!!tab.badge && tab.badge > 0 && (
                <span data-nav-count className="absolute -end-1.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-destructive px-1 text-[9px] font-bold text-destructive-foreground">
                  {tab.badge > 99 ? '99+' : tab.badge}
                </span>
              )}
              {tab.teamNews && (
                <span
                  data-team-news
                  role="img"
                  aria-label={t('notifications.teamMessage')}
                  className="absolute -bottom-0.5 start-1/2 ms-1 h-2.5 w-2.5 rounded-full bg-success ring-2 ring-background"
                />
              )}
            </span>
            <span className={cn('text-[10px] font-medium', tab.active ? 'text-primary' : 'text-muted-foreground')}>
              {t(`nav.${tab.key}` as TranslationKey)}
            </span>
          </>
        );
        const className = 'flex flex-1 flex-col items-center justify-center gap-0.5';
        return tab.to ? (
          <Link key={tab.key} to={tab.to} data-active={tab.active} data-tour={`nav-${tab.key}`} className={className}>{content}</Link>
        ) : (
          <button key={tab.key} type="button" onClick={tab.onClick} data-tour={`nav-${tab.key}`} className={className}>{content}</button>
        );
      })}
    </nav>
  );
}
