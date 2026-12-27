import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { defaultFilter } from 'cmdk';
import {
  Inbox, Users, Eye, BookOpen, Package, Settings, Sparkles,
  PhoneCall, UserCog, CreditCard, Rocket, Shield, Radar, BarChart3, Mail, Plug,
} from 'lucide-react';
import {
  CommandDialog, CommandEmpty, CommandGroup, CommandInput,
  CommandItem, CommandList,
} from '@/components/ui/command';
import { DialogTitle } from '@/components/ui/dialog';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useIsGlobalAdmin } from '@/hooks/useAdmin';
import { useWorkspaceSections } from '@/hooks/useWorkspaceSections';
import { teamChatPageVisible, type AppSection } from '@/lib/planAccess';
import { isSearchKey } from '@/lib/shortcuts';
import { foldForSearch, searchable } from '@/lib/searchText';
import { SHOP_PLAN_KEYS, WIDGET_TABS } from '@/lib/widgetTabs';
import { VISITOR_FLOWS_KEY } from '../../../shared/visitorWidgetPlanKeys';
import { settingsMenu } from './settingsMenu';

/** cmdk's own matching, blind to a letter's spelling and to half spaces. */
const matchFolded = (value: string, search: string) =>
  defaultFilter(foldForSearch(value), searchable(search).joined);

/**
 * Global quick-navigation palette (Cmd/Ctrl + K).
 * It offers exactly the sections the sidebar offers — the same plan, role
 * and platform rules (useWorkspaceSections) — never a section the member
 * would only be refused at. The settings pages and the widget page's tabs
 * come from the lists their own menus are drawn from.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  const navigate = useNavigate();
  const wsPath = useWorkspacePath();
  const { data: isAdmin } = useIsGlobalAdmin();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && isSearchKey(e)) {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const go = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  const sections = useWorkspaceSections();
  type Item = { key: string; icon: typeof Inbox; path: string; section?: AppSection };
  const all: Item[] = [
    { key: 'overview', icon: Rocket, path: '' },
    { key: 'inbox', icon: Inbox, path: '/inbox', section: 'inbox' },
    ...(teamChatPageVisible(sections) ? [{ key: 'teamChat', icon: Users, path: '/team-chat' }] : []),
    { key: 'aiAgent', icon: Sparkles, path: '/ai-agent', section: 'aiAgent' },
    { key: 'callCenter', icon: PhoneCall, path: '/call-center', section: 'callCenter' },
    { key: 'visitors', icon: Eye, path: '/visitors', section: 'visitors' },
    { key: 'contacts', icon: Users, path: '/contacts', section: 'contacts' },
    { key: 'seo', icon: Radar, path: '/seo', section: 'seo' },
    { key: 'webAnalytics', icon: BarChart3, path: '/analytics', section: 'webAnalytics' },
    { key: 'emailInbox', icon: Mail, path: '/email', section: 'emailInbox' },
    { key: 'knowledgeBase', icon: BookOpen, path: '/knowledge-base' },
    { key: 'team', icon: UserCog, path: '/team' },
    { key: 'widget', icon: Package, path: '/widget', section: 'widget' },
    { key: 'plugins', icon: Plug, path: '/plugins', section: 'plugins' },
    { key: 'billing', icon: CreditCard, path: '/billing', section: 'billing' },
    { key: 'settings', icon: Settings, path: sections.isAdmin ? '/settings/general' : '/settings/profile' },
  ];
  const items = all.filter((item) => !item.section || sections.visible(item.section));
  const label = (key: string) => t(key as TranslationKey);
  const groups = [
    { key: 'pages', items: items.map((item) => ({ ...item, text: label(`nav.${item.key}`) })) },
    {
      key: 'settings',
      // Billing and the widget are pages above.
      items: settingsMenu({ admin: sections.isAdmin, widgetVisible: false }).flatMap((g) =>
        g.items.filter((i) => i.subPath.startsWith('/settings/')).map((i) => ({
          key: i.key, icon: g.icon, path: i.subPath, text: label(`settingsNav.items.${i.labelKey}`),
        }))),
    },
    {
      key: 'widget',
      items: sections.visible('widget')
        ? WIDGET_TABS.filter(({ v }) => (v !== 'flows' || sections.plan.feature(VISITOR_FLOWS_KEY)) && (v !== 'shop' || SHOP_PLAN_KEYS.some((key) => sections.plan.feature(key)))).map(({ v, icon }) => ({ key: v, icon, path: `/widget?tab=${v}`, text: label(`widgetPage.tabs.${v}`) }))
        : [],
    },
  ].filter((g) => g.items.length > 0);

  return (
    <CommandDialog open={open} onOpenChange={setOpen} filter={matchFolded}>
      <DialogTitle className="sr-only">{t('common.searchEverything')}</DialogTitle>
      <CommandInput placeholder={t('common.searchEverything') || 'Search…'} />
      <CommandList>
        <CommandEmpty>{t('common.noResults') || 'No results'}</CommandEmpty>
        {groups.map((group) => (
          <CommandGroup key={group.key} heading={label(`nav.${group.key}`)}>
            {group.items.map((item) => (
              <CommandItem
                key={item.key}
                // Names repeat between the groups, so the group is part of the value.
                value={`${item.text} ${label(`nav.${group.key}`)} ${group.key} ${item.key}`}
                onSelect={() => go(wsPath(item.path))}
              >
                <item.icon className="me-2 h-4 w-4 text-muted-foreground" />
                <span>{item.text}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        {isAdmin && (
          <CommandGroup>
            <CommandItem value="super admin" onSelect={() => go('/admin')}>
              <Shield className="me-2 h-4 w-4 text-muted-foreground" />
              <span>Super Admin</span>
            </CommandItem>
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  );
}
