/**
 * Every Super Admin page, once: the sidebar, the header's page title and the
 * quick search (⌘K) read this list.
 */
import {
  LayoutDashboard, Users, Building2, Plug, Server,
  Flag, Palette, Globe, FileText, Shield,
  Database, Crown, MessageSquare, MapPin, PhoneCall, Activity, Video, Sparkles,
  KeyRound, ShieldCheck, Radar, SlidersHorizontal, DatabaseBackup,
  Smartphone, Bell, Monitor, Apple, Brush, Inbox,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { TranslationKey } from '@/i18n';

export type AdminNavGroup = 'overview' | 'platform' | 'experience' | 'operations' | 'governance';

export interface AdminNavItem {
  group: AdminNavGroup;
  key: string;
  path: string;
  icon: LucideIcon;
}

export const ADMIN_NAV_GROUPS: readonly AdminNavGroup[] = ['overview', 'platform', 'experience', 'operations', 'governance'];

export const ADMIN_NAV: readonly AdminNavItem[] = [
  { group: 'overview', key: 'dashboard', path: '/admin', icon: LayoutDashboard },
  { group: 'overview', key: 'users', path: '/admin/users', icon: Users },
  { group: 'overview', key: 'workspaces', path: '/admin/workspaces', icon: Building2 },
  { group: 'overview', key: 'widgetBridge', path: '/admin/widget-bridge', icon: Inbox },
  { group: 'platform', key: 'providers', path: '/admin/providers', icon: Plug },
  { group: 'platform', key: 'mapGeo', path: '/admin/map-geo', icon: MapPin },
  { group: 'experience', key: 'widgetSettings', path: '/admin/widget-settings', icon: MessageSquare },
  { group: 'experience', key: 'voiceVideo', path: '/admin/voice-video', icon: Video },
  { group: 'experience', key: 'callCenter', path: '/admin/call-center', icon: PhoneCall },
  { group: 'experience', key: 'aiAgent', path: '/admin/ai-agent', icon: Sparkles },
  { group: 'experience', key: 'seoIntegrations', path: '/admin/seo-integrations', icon: Radar },
  { group: 'experience', key: 'mobileApp', path: '/admin/mobile-app', icon: Smartphone },
  { group: 'experience', key: 'desktopApp', path: '/admin/desktop-app', icon: Monitor },
  { group: 'experience', key: 'macosApp', path: '/admin/macos-app', icon: Apple },
  { group: 'experience', key: 'notifications', path: '/admin/notifications', icon: Bell },
  { group: 'operations', key: 'system', path: '/admin/system', icon: Server },
  { group: 'operations', key: 'observability', path: '/admin/observability', icon: Activity },
  { group: 'operations', key: 'retention', path: '/admin/retention', icon: ShieldCheck },
  { group: 'operations', key: 'backup', path: '/admin/backup', icon: DatabaseBackup },
  { group: 'operations', key: 'featureFlags', path: '/admin/feature-flags', icon: Flag },
  { group: 'operations', key: 'plugins', path: '/admin/plugins', icon: Plug },
  { group: 'governance', key: 'branding', path: '/admin/branding', icon: Palette },
  { group: 'governance', key: 'panelTheme', path: '/admin/panel-theme', icon: Brush },
  { group: 'governance', key: 'domains', path: '/admin/domains', icon: Globe },
  { group: 'governance', key: 'finance', path: '/admin/finance', icon: FileText },
  { group: 'governance', key: 'plans', path: '/admin/plans', icon: Crown },
  { group: 'governance', key: 'database', path: '/admin/database', icon: Database },
  { group: 'governance', key: 'security', path: '/admin/security', icon: Shield },
  { group: 'governance', key: 'verification', path: '/admin/verification', icon: KeyRound },
  { group: 'governance', key: 'coreSettings', path: '/admin/core-settings', icon: SlidersHorizontal },
];

/** The translation key of a page's name. */
export function adminNavLabelKey(item: Pick<AdminNavItem, 'key'>): TranslationKey {
  return (item.key === 'widgetBridge' ? 'widgetBridge.title' : `admin.nav.${item.key}`) as TranslationKey;
}

/** Whether a page is the one shown (the dashboard only on its own path). */
export function isAdminNavActive(item: Pick<AdminNavItem, 'path'>, pathname: string): boolean {
  if (item.path === '/admin') return pathname === '/admin' || pathname === '/admin/';
  return pathname === item.path || pathname.startsWith(`${item.path}/`);
}

/** The page the address belongs to (the longest matching path). */
export function currentAdminNavItem(pathname: string): AdminNavItem | null {
  let best: AdminNavItem | null = null;
  for (const item of ADMIN_NAV) {
    if (isAdminNavActive(item, pathname) && (!best || item.path.length > best.path.length)) best = item;
  }
  return best;
}
