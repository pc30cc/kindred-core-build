/**
 * The settings pages, once: the settings' own menu (SettingsLayout.tsx) and
 * the panel's quick search (CommandPalette.tsx) both offer this list.
 */
import type { ElementType } from 'react';
import { User, CreditCard, Settings, MessageSquare, Inbox, Plug, Users } from 'lucide-react';
import type { AiAccent } from '@/components/ai-agent/AiPageHeader';

const ADMIN_ONLY_GROUPS = new Set(['workspace', 'people', 'chatbox', 'integrations', 'email', 'billing']);

interface SettingsGroup {
  key: string;
  icon: ElementType;
  accent: AiAccent;
  items: { key: string; labelKey: string; subPath: string }[];
}

const settingsGroupsDef: SettingsGroup[] = [
  {
    key: 'account', icon: User, accent: 'indigo',
    items: [
      { key: 'profile', labelKey: 'profile', subPath: '/settings/profile' },
      { key: 'notifications', labelKey: 'notifications', subPath: '/settings/notifications' },
      { key: 'availability', labelKey: 'availability', subPath: '/settings/availability' },
      { key: 'security', labelKey: 'security', subPath: '/settings/security' },
      { key: 'privacy', labelKey: 'privacy', subPath: '/settings/privacy' },
      { key: 'interface', labelKey: 'interface', subPath: '/settings/interface' },
    ],
  },
  {
    key: 'billing', icon: CreditCard, accent: 'emerald',
    items: [{ key: 'billing', labelKey: 'billing', subPath: '/billing' }],
  },
  {
    key: 'workspace', icon: Settings, accent: 'violet',
    items: [
      { key: 'general', labelKey: 'general', subPath: '/settings/general' },
      { key: 'integrations', labelKey: 'integrations', subPath: '/settings/integrations' },
      { key: 'domains', labelKey: 'domains', subPath: '/settings/domains' },
      { key: 'privacyRequests', labelKey: 'privacyRequests', subPath: '/settings/privacy-requests' },
    ],
  },
  {
    key: 'people', icon: Users, accent: 'sky',
    items: [
      { key: 'teamDepartments', labelKey: 'teamDepartments', subPath: '/settings/team-departments' },
      { key: 'staffAccess', labelKey: 'staffAccess', subPath: '/settings/staff-access' },
      { key: 'operatorActivity', labelKey: 'operatorActivity', subPath: '/settings/operator-activity' },
    ],
  },
  {
    key: 'chatbox', icon: MessageSquare, accent: 'cyan',
    items: [{ key: 'widget', labelKey: 'widget', subPath: '/widget' }],
  },
  {
    key: 'inbox', icon: Inbox, accent: 'amber',
    items: [
      { key: 'canned-responses', labelKey: 'cannedResponses', subPath: '/settings/canned-responses' },
      { key: 'blocked-visitors', labelKey: 'blockedVisitors', subPath: '/settings/blocked-visitors' },
    ],
  },
  {
    key: 'integrations', icon: Plug, accent: 'rose',
    items: [{ key: 'providers', labelKey: 'providers', subPath: '/settings/providers' }],
  },
];

/** The groups and pages this member may open, in the menu's order. */
export function settingsMenu({ admin, widgetVisible }: { admin: boolean; widgetVisible: boolean }): SettingsGroup[] {
  return settingsGroupsDef
    .filter((g) => admin || !ADMIN_ONLY_GROUPS.has(g.key))
    .map((g) => ({ ...g, items: g.items.filter((i) => i.key !== 'widget' || widgetVisible) }))
    .filter((g) => g.items.length > 0);
}
