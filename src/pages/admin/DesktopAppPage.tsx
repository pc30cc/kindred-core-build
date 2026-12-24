/**
 * Super Admin → Desktop app (Windows).
 *
 * Where the desktop app looks for updates, which versions are still
 * supported, and how it tunes realtime, polling and features. The desktop
 * app reads the public projection of these values from
 * GET /api/platform/desktop-app on every launch, so a save here reaches
 * installed copies without shipping a new build.
 *
 * Editing model: one draft held here, tabs mutate it through `set`, and a
 * single sticky bar saves what was changed (useSettingsDraft). Neither a tab
 * switch nor a newer row read behind the page loses an unsaved edit, and after
 * a save the server's normalized values are what is shown.
 */
import { useState } from 'react';
import {
  Monitor, Download, SlidersHorizontal, Loader2, Megaphone, Activity, GitBranch, Tag, ShieldCheck, RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { AdminPageHeader, AdminTabsList, AdminTabsTrigger, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { toast } from '@/hooks/use-toast';
import { useSettingsDraft } from '@/hooks/useSettingsDraft';
import { useTranslation, type TranslationKey } from '@/i18n';
import {
  useDesktopAppSettings,
  useSaveDesktopAppSettings,
  type DesktopAppSettings,
} from '@/hooks/useDesktopApp';
import { DesktopUpdatesTab } from '@/components/admin/desktop/DesktopUpdatesTab';
import { DesktopBehaviourTab } from '@/components/admin/desktop/DesktopBehaviourTab';
import { DesktopCampaignsTab } from '@/components/admin/desktop/DesktopCampaignsTab';
import { DesktopLiveTab } from '@/components/admin/desktop/DesktopLiveTab';
import { blockingProblems, desktopProblems } from '@/components/admin/settings/appProblems';
import { SaveProblem } from '@/components/admin/settings/SaveProblem';
import { refusalText } from '@/lib/refusedFields';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';

const TABS = [
  { value: 'updates', icon: Download },
  { value: 'behaviour', icon: SlidersHorizontal },
  { value: 'campaigns', icon: Megaphone },
  { value: 'live', icon: Activity },
] as const;

export default function DesktopAppPage() {
  const { t, locale } = useTranslation();
  const { data, isLoading, error } = useDesktopAppSettings();
  const save = useSaveDesktopAppSettings();

  const [tab, setTab] = useState<string>('updates');

  // `updated_at` is owned by the database.
  const { draft, set, changes, dirty, adoptSaved, discard } = useSettingsDraft<DesktopAppSettings>(data?.settings, ['updated_at']);
  useUnsavedChanges(dirty);

  // Only what a save would send holds it back.
  const problems = draft ? desktopProblems(draft) : [];
  const blocking = blockingProblems(problems, changes);

  const onSave = async () => {
    if (!draft || blocking.length > 0) return;
    try {
      const answer = await save.mutateAsync(changes);
      adoptSaved(draft, answer.settings);
      toast({ title: t('admin.desktopApp.common.saved') });
    } catch (e) {
      toast({
        title: t('admin.desktopApp.common.saveFailed'),
        description: refusalText(e, t, '', Object.fromEntries(problems.map((one) => [one.field, t(one.label)]))),
        variant: 'destructive',
      });
    }
  };

  if (error && !data) {
    return (
      <p className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
        {t('admin.desktopApp.common.loadFailed')}
      </p>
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

  const saved = data.settings;
  const notSet = t('adminPages.desktopApps.notSet');

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Monitor}
        title={t('admin.desktopApp.title')}
        description={t('admin.desktopApp.subtitle')}
        meta={
          <StatusPill tone={saved.update_channel === 'beta' ? 'warning' : 'success'}>
            {saved.update_channel === 'beta'
              ? t('admin.desktopApp.updates.channelBeta')
              : t('admin.desktopApp.updates.channelStable')}
          </StatusPill>
        }
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile
          icon={Tag}
          label={t('admin.desktopApp.updates.latestVersion')}
          value={<bdi dir="ltr">{saved.latest_version ?? notSet}</bdi>}
          hint={t('adminPages.desktopApps.latestHint')}
        />
        <StatTile
          icon={ShieldCheck}
          tone="violet"
          label={t('admin.desktopApp.updates.minimumVersion')}
          value={<bdi dir="ltr">{saved.minimum_supported_version ?? notSet}</bdi>}
          hint={t('adminPages.desktopApps.minimumHint')}
        />
        <StatTile
          icon={GitBranch}
          tone={saved.update_channel === 'beta' ? 'warning' : 'success'}
          label={t('admin.desktopApp.updates.channel')}
          value={saved.update_channel === 'beta'
            ? t('admin.desktopApp.updates.channelBeta')
            : t('admin.desktopApp.updates.channelStable')}
          hint={t('adminPages.desktopApps.channelHint')}
        />
        <StatTile
          icon={RefreshCw}
          tone={saved.auto_update_enabled ? 'sky' : 'neutral'}
          label={t('admin.desktopApp.updates.autoUpdate')}
          value={saved.auto_update_enabled ? t('adminPages.desktopApps.on') : t('adminPages.desktopApps.off')}
          hint={saved.auto_update_enabled
            ? t('adminPages.desktopApps.everyMinutes', { count: saved.update_check_interval_minutes.toLocaleString(locale) })
            : t('adminPages.desktopApps.manualOnly')}
        />
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <AdminTabsList>
          {TABS.map((entry) => (
            <AdminTabsTrigger key={entry.value} value={entry.value}>
              <entry.icon className="h-4 w-4" />
              {t(`admin.desktopApp.tabs.${entry.value}` as TranslationKey)}
            </AdminTabsTrigger>
          ))}
        </AdminTabsList>

        <TabsContent value="updates" className="mt-0 space-y-4">
          <DesktopUpdatesTab draft={draft} set={set} />
        </TabsContent>
        <TabsContent value="behaviour" className="mt-0 space-y-4">
          <DesktopBehaviourTab draft={draft} set={set} />
        </TabsContent>
        {/* These two save on their own (each row / each broadcast), not through the draft bar.
            Both pools are shared with the Mac app; `platform` scopes them to Windows. */}
        <TabsContent value="campaigns" className="mt-0 space-y-4">
          <DesktopCampaignsTab platform="windows" />
        </TabsContent>
        <TabsContent value="live" className="mt-0 space-y-4">
          <DesktopLiveTab platform="windows" />
        </TabsContent>
      </Tabs>

      {/* Sticky save bar: an edit is never lost behind a tab switch, and the
          operator always sees whether the draft differs from what is stored. */}
      {dirty && (
        <div className="sticky bottom-0 z-30 -mx-3 -mb-6 border-t border-border/70 bg-card/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_-8px_rgb(0_0_0/0.15)] backdrop-blur-xl sm:-mx-6 sm:px-6 lg:-mx-8 lg:-mb-8 lg:px-8">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {blocking.length > 0 ? (
              <SaveProblem
                problems={blocking}
                onShow={tab === blocking[0].tab ? undefined : () => setTab(blocking[0].tab)}
              />
            ) : (
              <p className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
                <span className="h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden="true" />
                {t('admin.desktopApp.common.unsaved')}
              </p>
            )}
            <div className="ms-auto flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={discard}>
                {t('admin.desktopApp.common.discard')}
              </Button>
              <Button size="sm" onClick={onSave} disabled={save.isPending || blocking.length > 0}>
                {save.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
                {t('admin.desktopApp.common.save')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
