/**
 * Super Admin → Notifications.
 *
 * Platform-wide notification policy for the native apps: who gets notified by
 * default, how the notification behaves on iOS (priority, interruption level,
 * grouping, sound, badge), which action buttons it carries, and what it says
 * in each language — plus the transport status, the device fleet, a real test
 * send and the delivery log.
 *
 * What is NOT here, by design: the FCM service account. It lives in the
 * server environment and is never readable from an admin session; this screen
 * only reports whether it is present and which Firebase project it targets.
 */
import { useEffect, useMemo, useState } from 'react';
import { Bell, SlidersHorizontal, Send, Layers, Languages, Mail, Activity, Loader2, Server, Power, Flame } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { AdminPageHeader, AdminTabsList, AdminTabsTrigger, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { toast } from '@/hooks/use-toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import { isValidTimeZone } from '@/lib/timeZones';
import {
  useNotificationSettings,
  useSaveNotificationSettings,
  transportReady,
  type PushPlatformSettings,
} from '@/hooks/useAdminNotifications';
import { NotificationStatusTab } from '@/components/admin/notifications/NotificationStatusTab';
import { NotificationPolicyTab } from '@/components/admin/notifications/NotificationPolicyTab';
import { NotificationDeliveryTab } from '@/components/admin/notifications/NotificationDeliveryTab';
import { NotificationCategoriesTab } from '@/components/admin/notifications/NotificationCategoriesTab';
import { NotificationTemplatesTab } from '@/components/admin/notifications/NotificationTemplatesTab';
import { NotificationDiagnosticsTab } from '@/components/admin/notifications/NotificationDiagnosticsTab';
import { NotificationEmailTab } from '@/components/admin/notifications/NotificationEmailTab';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';

const TABS = [
  { value: 'status', icon: Send },
  { value: 'policy', icon: SlidersHorizontal },
  { value: 'delivery', icon: Bell },
  { value: 'categories', icon: Layers },
  { value: 'templates', icon: Languages },
  { value: 'email', icon: Mail },
  { value: 'diagnostics', icon: Activity },
] as const;

export default function AdminNotificationsPage() {
  const { t } = useTranslation();
  const { data, isLoading, error, refetch } = useNotificationSettings();
  const save = useSaveNotificationSettings();

  const [tab, setTab] = useState<string>('status');
  const [draft, setDraft] = useState<PushPlatformSettings | null>(null);

  useEffect(() => {
    if (data?.settings) setDraft(data.settings);
  }, [data?.settings]);

  /**
   * The settings that differ from the saved ones, and all a save sends: one
   * nobody touched keeps following the shipped defaults, or what another
   * admin saved meanwhile.
   */
  const changes = useMemo<Partial<PushPlatformSettings>>(() => {
    const saved = data?.settings;
    if (!draft || !saved) return {};
    return Object.fromEntries(
      Object.entries(draft).filter(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(saved[key as keyof PushPlatformSettings]),
      ),
    );
  }, [draft, data?.settings]);
  const dirty = Object.keys(changes).length > 0;
  useUnsavedChanges(dirty);

  const set = (patch: Partial<PushPlatformSettings>) =>
    setDraft((previous) => (previous ? { ...previous, ...patch } : previous));

  const onSave = async () => {
    if (!dirty) return;
    const zone = changes.default_quiet_hours_timezone?.trim();
    if (zone && !isValidTimeZone(zone)) {
      setTab('policy');
      toast({
        title: t('admin.notifications.common.saveFailed'),
        description: t('admin.notifications.policy.quietTimezoneUnknown'),
        variant: 'destructive',
      });
      return;
    }
    try {
      await save.mutateAsync(changes);
      toast({ title: t('admin.notifications.common.saved') });
    } catch (e) {
      toast({
        title: t('admin.notifications.common.saveFailed'),
        description: e instanceof Error ? e.message : undefined,
        variant: 'destructive',
      });
    }
  };

  if (error && !data) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
        <p>{t('admin.notifications.common.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>{t('common.retry')}</Button>
      </div>
    );
  }

  if (isLoading || !draft || !data) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-72 max-w-full" />
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}
        </div>
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const ready = transportReady(data.transport);

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Bell}
        title={t('admin.notifications.title')}
        description={t('admin.notifications.subtitle')}
        meta={
          <>
            <StatusPill tone={ready ? 'success' : 'danger'}>
              {ready
                ? t('admin.notifications.status.transportReady')
                : t('admin.notifications.status.transportMissing')}
            </StatusPill>
            {!draft.push_enabled && (
              <StatusPill tone="warning">{t('admin.notifications.status.pausedBadge')}</StatusPill>
            )}
          </>
        }
      />

      {error && (
        <p className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
          {t('admin.notifications.common.loadFailed')}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile
          icon={Server}
          tone={ready ? 'success' : 'danger'}
          label={t('adminPages.notifications.tileTransport')}
          value={ready ? t('admin.notifications.status.loaded') : t('admin.notifications.status.notLoaded')}
        />
        <StatTile
          icon={Power}
          tone={draft.push_enabled ? 'info' : 'warning'}
          label={t('adminPages.notifications.tilePush')}
          value={draft.push_enabled ? t('adminPages.notifications.pushOn') : t('adminPages.notifications.pushOff')}
        />
        <StatTile
          icon={Layers}
          tone="violet"
          label={t('adminPages.notifications.tileCategories')}
          value={draft.categories.length}
          hint={t('adminPages.notifications.tileCategoriesHint')}
        />
        <StatTile
          icon={Flame}
          tone="sky"
          label={t('adminPages.notifications.tileProject')}
          value={
            data.transport.projectId
              ? <bdi dir="ltr" data-latin-digits="" className="font-mono text-sm sm:text-base">{data.transport.projectId}</bdi>
              : <span className="text-muted-foreground">{t('adminPages.notifications.notSet')}</span>
          }
        />
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <AdminTabsList>
          {TABS.map((entry) => (
            <AdminTabsTrigger key={entry.value} value={entry.value}>
              <entry.icon className="h-4 w-4" />
              {t(`admin.notifications.tabs.${entry.value}` as TranslationKey)}
            </AdminTabsTrigger>
          ))}
        </AdminTabsList>

        <TabsContent value="status" className="mt-0 space-y-4">
          <NotificationStatusTab
            transport={data.transport}
            draft={draft}
            set={set}
            active={tab === 'status'}
          />
        </TabsContent>
        <TabsContent value="policy" className="mt-0 space-y-4">
          <NotificationPolicyTab draft={draft} set={set} />
        </TabsContent>
        <TabsContent value="delivery" className="mt-0 space-y-4">
          <NotificationDeliveryTab draft={draft} set={set} />
        </TabsContent>
        <TabsContent value="categories" className="mt-0 space-y-4">
          <NotificationCategoriesTab draft={draft} set={set} />
        </TabsContent>
        <TabsContent value="templates" className="mt-0 space-y-4">
          <NotificationTemplatesTab draft={draft} set={set} />
        </TabsContent>
        <TabsContent value="email" className="mt-0 space-y-4">
          <NotificationEmailTab />
        </TabsContent>
        <TabsContent value="diagnostics" className="mt-0 space-y-4">
          <NotificationDiagnosticsTab active={tab === 'diagnostics'} draft={draft} set={set} />
        </TabsContent>
      </Tabs>

      {dirty && (
        <div className="sticky bottom-3 z-30 rounded-2xl border bg-card/95 p-3 shadow-lg backdrop-blur-xl sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 text-sm text-muted-foreground">
              {t('admin.notifications.common.unsaved')}
            </p>
            <div className="flex items-center gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
              <Button variant="ghost" size="sm" onClick={() => setDraft(data.settings)}>
                {t('admin.notifications.common.discard')}
              </Button>
              <Button size="sm" onClick={onSave} disabled={save.isPending}>
                {save.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
                {t('admin.notifications.common.save')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
