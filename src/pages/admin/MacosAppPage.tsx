/**
 * Super Admin → macOS app.
 *
 * Everything the platform decides about the Mac app: where Sparkle looks for
 * updates and which builds are still allowed, realtime and polling, which
 * sections of the app are on, what it may do on the Mac, how a first launch
 * starts, a maintenance notice and the help links. The Mac app reads the
 * public projection of these values from GET /api/platform/macos-app on
 * launch and every hour, so a save here reaches installed copies without
 * shipping a new build.
 *
 * Editing model (same as the Windows page, DesktopAppPage): one draft held
 * here, tabs mutate it through `set`, and a single sticky bar saves. A tab
 * switch never loses an unsaved edit, Save stays disabled while any field
 * breaks a server rule (and says which), and the server's normalized row
 * replaces the draft on success so what is shown is always what was stored.
 *
 * Ads, announcements, live usage and broadcasts are shared with the Windows
 * app and save on their own; here they are scoped to `platform="macos"`.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Apple, LayoutDashboard, Download, SlidersHorizontal, AppWindowMac, Wrench, Megaphone, Activity,
  Loader2, AlertCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { AdminPageHeader, AdminTabsList, AdminTabsTrigger, StatusPill } from '@/components/admin/AdminUi';
import { toast } from '@/hooks/use-toast';
import { changedFields } from '@/lib/changedFields';
import { useTranslation, type TranslationKey } from '@/i18n';
import {
  useMacosAppSettings,
  useSaveMacosAppSettings,
  type MacosAppSettings,
} from '@/hooks/useMacosApp';
import { MacosOverviewTab } from '@/components/admin/macos/MacosOverviewTab';
import { MacosUpdatesTab } from '@/components/admin/macos/MacosUpdatesTab';
import { MacosBehaviourTab } from '@/components/admin/macos/MacosBehaviourTab';
import { MacosIntegrationTab } from '@/components/admin/macos/MacosIntegrationTab';
import { MacosMaintenanceTab } from '@/components/admin/macos/MacosMaintenanceTab';
import { macosProblems, maintenanceShowing, type MacosTab } from '@/components/admin/macos/macosModel';
import { DesktopCampaignsTab } from '@/components/admin/desktop/DesktopCampaignsTab';
import { DesktopLiveTab } from '@/components/admin/desktop/DesktopLiveTab';

const TABS: ReadonlyArray<{ value: MacosTab; icon: typeof Download }> = [
  { value: 'overview', icon: LayoutDashboard },
  { value: 'updates', icon: Download },
  { value: 'behaviour', icon: SlidersHorizontal },
  { value: 'integration', icon: AppWindowMac },
  { value: 'maintenance', icon: Wrench },
  { value: 'campaigns', icon: Megaphone },
  { value: 'live', icon: Activity },
];

export default function MacosAppPage() {
  const { t } = useTranslation();
  const { data, isLoading, error } = useMacosAppSettings();
  const save = useSaveMacosAppSettings();

  const [tab, setTab] = useState<MacosTab>('overview');
  const [draft, setDraft] = useState<MacosAppSettings | null>(null);

  // The saved row is authoritative: adopt it on load and after every save, so
  // a value the server normalized (trimmed, defaulted) is what stays on screen.
  useEffect(() => {
    if (data?.settings) setDraft(data.settings);
  }, [data?.settings]);

  // All a save sends: what another admin saved meanwhile stays.
  const changes = useMemo(
    () => (draft && data?.settings ? changedFields(draft, data.settings) : {}),
    [draft, data?.settings],
  );
  const dirty = Object.keys(changes).length > 0;

  const problems = useMemo(() => (draft ? macosProblems(draft) : []), [draft]);
  const tabsWithProblems = useMemo(() => new Set(problems.map((p) => p.tab)), [problems]);

  const set = (patch: Partial<MacosAppSettings>) =>
    setDraft((previous) => (previous ? { ...previous, ...patch } : previous));

  const onSave = async () => {
    if (!dirty || problems.length > 0) return;
    try {
      await save.mutateAsync(changes);
      toast({ title: t('admin.macosApp.common.saved') });
    } catch (e) {
      toast({
        title: t('admin.macosApp.common.saveFailed'),
        // The server's 400 names each rejected field ("Invalid input — …").
        description: e instanceof Error ? e.message : undefined,
        variant: 'destructive',
      });
    }
  };

  if (error && !data) {
    return (
      <p className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
        {t('admin.macosApp.common.loadFailed')}
      </p>
    );
  }

  if (isLoading || !draft || !data) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-72 max-w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const saved = data.settings;
  const firstProblem = problems[0];

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Apple}
        title={t('admin.macosApp.title')}
        description={t('admin.macosApp.subtitle')}
        meta={
          <>
            {maintenanceShowing(saved) && (
              <StatusPill tone="danger">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                {t('admin.macosApp.common.maintenanceOn')}
              </StatusPill>
            )}
            <StatusPill tone={saved.update_channel === 'beta' ? 'warning' : 'success'}>
              {saved.update_channel === 'beta'
                ? t('admin.macosApp.updates.channelBeta')
                : t('admin.macosApp.updates.channelStable')}
            </StatusPill>
            {saved.latest_version && (
              <StatusPill tone="neutral">
                <bdi dir="ltr">{t('admin.macosApp.common.versionBadge', { version: saved.latest_version })}</bdi>
              </StatusPill>
            )}
          </>
        }
      />

      <Tabs value={tab} onValueChange={(value) => setTab(value as MacosTab)} className="space-y-4">
        <AdminTabsList>
          {TABS.map((entry) => (
            <AdminTabsTrigger key={entry.value} value={entry.value}>
              <entry.icon className="h-4 w-4" />
              {t(`admin.macosApp.tabs.${entry.value}` as TranslationKey)}
              {/* A tab holding an invalid field is marked, so the reason Save is off is findable. */}
              {tabsWithProblems.has(entry.value) && (
                <span className="h-1.5 w-1.5 rounded-full bg-destructive" aria-hidden="true" />
              )}
            </AdminTabsTrigger>
          ))}
        </AdminTabsList>

        <TabsContent value="overview" className="mt-0 space-y-4">
          <MacosOverviewTab settings={saved} onNavigate={setTab} />
        </TabsContent>
        <TabsContent value="updates" className="mt-0 space-y-4">
          <MacosUpdatesTab draft={draft} set={set} />
        </TabsContent>
        <TabsContent value="behaviour" className="mt-0 space-y-4">
          <MacosBehaviourTab draft={draft} set={set} />
        </TabsContent>
        <TabsContent value="integration" className="mt-0 space-y-4">
          <MacosIntegrationTab draft={draft} set={set} />
        </TabsContent>
        <TabsContent value="maintenance" className="mt-0 space-y-4">
          <MacosMaintenanceTab draft={draft} set={set} />
        </TabsContent>
        {/* These two save on their own (each row / each broadcast), not through the draft bar. */}
        <TabsContent value="campaigns" className="mt-0 space-y-4">
          <DesktopCampaignsTab platform="macos" />
        </TabsContent>
        <TabsContent value="live" className="mt-0 space-y-4">
          <DesktopLiveTab platform="macos" />
        </TabsContent>
      </Tabs>

      {/* Sticky save bar: an edit is never lost behind a tab switch, and the
          operator always sees whether the draft differs from what is stored —
          and, when Save is off, which field is holding it back. */}
      {dirty && (
        <div className="sticky bottom-0 z-30 -mx-3 -mb-6 border-t border-border/70 bg-card/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_-8px_rgb(0_0_0/0.15)] backdrop-blur-xl sm:-mx-6 sm:px-6 lg:-mx-8 lg:-mb-8 lg:px-8">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {firstProblem ? (
              <div className="flex min-w-0 items-center gap-2 text-sm text-destructive">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <p className="min-w-0">
                  {t('admin.macosApp.common.cannotSave', { reason: t(firstProblem.message) })}
                  {problems.length > 1 && (
                    <span className="ms-1 text-muted-foreground">
                      {t('admin.macosApp.common.moreIssues', { count: problems.length - 1 })}
                    </span>
                  )}
                </p>
                {tab !== firstProblem.tab && (
                  <Button variant="link" size="sm" className="h-auto shrink-0 p-0" onClick={() => setTab(firstProblem.tab)}>
                    {t('admin.macosApp.common.showIssue')}
                  </Button>
                )}
              </div>
            ) : (
              <p className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
                <span className="h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden="true" />
                {t('admin.macosApp.common.unsaved')}
              </p>
            )}
            <div className="ms-auto flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setDraft(saved)}>
                {t('admin.macosApp.common.discard')}
              </Button>
              <Button
                size="sm"
                onClick={onSave}
                disabled={save.isPending || problems.length > 0}
              >
                {save.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
                {t('admin.macosApp.common.save')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
