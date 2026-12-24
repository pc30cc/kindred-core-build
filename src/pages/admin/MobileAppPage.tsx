/**
 * Super Admin → Mobile App, for both native apps.
 *
 * The single place an operator configures the iOS and Android apps. A switch
 * at the top picks the platform; each has its own tabs over the same row.
 *
 *   • iOS: the App Store record, the in-app switches and the App Store
 *     readiness verdicts, recomputed server-side on every read and save. The
 *     native app's own build settings live in ios/Webyar/project.yml.
 *   • Android: the Play identity and release, and the in-app switches the
 *     installed app reads live from `GET /api/mobile-app/config` — hiding
 *     Storage, locking the name on the profile — without a new build.
 *
 * Promotions are one set of copy shown by both apps, so the tab is the same
 * component under either platform.
 *
 * Editing model: one draft held here, sections mutate it through `set`, and a
 * single sticky bar saves what was changed (useSettingsDraft). Neither a tab
 * switch nor a newer row read behind the page loses an unsaved edit, and after
 * a save the server's normalized values are what is shown.
 */
import { useState, type SVGProps } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Smartphone, Fingerprint, Hammer, ToggleRight, ShieldCheck, ClipboardCheck,
  UserCheck, Rocket, Terminal, Loader2, AlertTriangle, Megaphone, Apple, Settings2, CheckCircle2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { AdminPageHeader, AdminTabsList, AdminTabsTrigger, StatusPill } from '@/components/admin/AdminUi';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { toast } from '@/hooks/use-toast';
import { useSettingsDraft } from '@/hooks/useSettingsDraft';
import { useTranslation, type TranslationKey } from '@/i18n';
import {
  useMobileAppSettings,
  useSaveMobileAppSettings,
  type MobileAppSettings,
} from '@/hooks/useMobileApp';
import { MobileOverviewTab } from '@/components/admin/mobile/MobileOverviewTab';
import { MobileIdentityTab } from '@/components/admin/mobile/MobileIdentityTab';
import { MobileBuildTab } from '@/components/admin/mobile/MobileBuildTab';
import { MobileCapabilitiesTab } from '@/components/admin/mobile/MobileCapabilitiesTab';
import { MobilePrivacyTab } from '@/components/admin/mobile/MobilePrivacyTab';
import { MobileAppStoreTab } from '@/components/admin/mobile/MobileAppStoreTab';
import { MobileReviewTab } from '@/components/admin/mobile/MobileReviewTab';
import { MobileReleaseTab } from '@/components/admin/mobile/MobileReleaseTab';
import { MobileBuildGuideTab } from '@/components/admin/mobile/MobileBuildGuideTab';
import { MobilePromotionsTab } from '@/components/admin/mobile/MobilePromotionsTab';
import { AndroidOverviewTab } from '@/components/admin/mobile/android/AndroidOverviewTab';
import { androidChecks } from '@/components/admin/mobile/android/androidChecks';
import { AndroidIdentityTab } from '@/components/admin/mobile/android/AndroidIdentityTab';
import { AndroidReleaseTab } from '@/components/admin/mobile/android/AndroidReleaseTab';
import { AndroidInAppTab } from '@/components/admin/mobile/android/AndroidInAppTab';
import { IosInAppTab } from '@/components/admin/mobile/IosInAppTab';
import { cn } from '@/lib/utils';
import { blockingProblems, mobileProblems, type AppProblem } from '@/components/admin/settings/appProblems';
import { SaveProblem } from '@/components/admin/settings/SaveProblem';
import { refusalText } from '@/lib/refusedFields';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';

type Platform = 'ios' | 'android';

const IOS_TABS = [
  { value: 'overview', icon: Smartphone },
  { value: 'identity', icon: Fingerprint },
  { value: 'build', icon: Hammer },
  { value: 'capabilities', icon: ToggleRight },
  { value: 'privacy', icon: ShieldCheck },
  { value: 'inApp', icon: Settings2 },
  { value: 'promotions', icon: Megaphone },
  { value: 'appStore', icon: ClipboardCheck },
  { value: 'review', icon: UserCheck },
  { value: 'release', icon: Rocket },
  { value: 'buildGuide', icon: Terminal },
] as const;

const ANDROID_TABS = [
  { value: 'overview', icon: Smartphone },
  { value: 'identity', icon: Fingerprint },
  { value: 'release', icon: Rocket },
  { value: 'inApp', icon: Settings2 },
  { value: 'promotions', icon: Megaphone },
] as const;

/** The Android robot's head — Lucide ships no brand marks. */
function AndroidGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <path d="M17.6 9.48l1.84-3.18a.38.38 0 0 0-.66-.38l-1.87 3.23A11.4 11.4 0 0 0 12 8.1c-1.76 0-3.4.37-4.91 1.05L5.22 5.92a.38.38 0 0 0-.66.38L6.4 9.48A10.8 10.8 0 0 0 1 18h22a10.8 10.8 0 0 0-5.4-8.52zM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z" />
    </svg>
  );
}

function AppleGlyph({ className }: { className?: string }) {
  return <Apple className={className} fill="currentColor" />;
}

const PLATFORMS = [
  { value: 'ios', icon: AppleGlyph },
  { value: 'android', icon: AndroidGlyph },
] as const;

export default function MobileAppPage() {
  const { t } = useTranslation();
  const { data, isLoading, error, refetch } = useMobileAppSettings();
  const save = useSaveMobileAppSettings();

  // The platform rides in the URL, so a link can open the Android side.
  const [params, setParams] = useSearchParams();
  const platform: Platform = params.get('platform') === 'android' ? 'android' : 'ios';
  const [tab, setTab] = useState<string>('overview');
  const choosePlatform = (next: Platform) => {
    setTab('overview');
    setParams(
      (previous) => {
        const updated = new URLSearchParams(previous);
        if (next === 'ios') updated.delete('platform');
        else updated.set('platform', next);
        return updated;
      },
      { replace: true },
    );
  };

  // `checklist` is owned by the acknowledge endpoint and `updated_at` by the database.
  const { draft, set, changes, dirty, adoptSaved, discard } = useSettingsDraft<MobileAppSettings>(data?.settings, ['checklist', 'updated_at']);
  useUnsavedChanges(dirty);

  const showProblem = (problem: AppProblem) => {
    if (problem.platform && problem.platform !== platform) choosePlatform(problem.platform);
    setTab(problem.tab);
  };

  // Only what a save would send holds it back.
  const problems = draft ? mobileProblems(draft, Boolean(data?.environment.androidRelease)) : [];
  const blocking = blockingProblems(problems, changes);

  const onSave = async () => {
    if (!draft || blocking.length > 0) return;
    try {
      const answer = await save.mutateAsync(changes);
      adoptSaved(draft, answer.settings);
      toast({ title: t('admin.mobileApp.common.saved') });
    } catch (e) {
      toast({
        title: t('admin.mobileApp.common.saveFailed'),
        description: refusalText(e, t, '', Object.fromEntries(problems.map((one) => [one.field, t(one.label)]))),
        variant: 'destructive',
      });
    }
  };

  if (error && !data) return <LoadFailed message={t('admin.mobileApp.common.loadFailed')} onRetry={() => { void refetch(); }} />;

  if (isLoading || !draft || !data) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-full max-w-72" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  // Against the draft, so the badge moves as a fix is typed rather than after it is saved.
  const android = androidChecks(draft, data.environment.pushConfigured);
  const androidPassed = android.filter((check) => check.ok).length;
  const androidTotal = android.length;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Smartphone}
        title={t('admin.mobileApp.title')}
        description={t('admin.mobileApp.subtitle')}
        meta={platform === 'ios' ? (
          <>
            <StatusPill tone={data.summary.submittable ? 'success' : 'neutral'} icon={data.summary.submittable ? CheckCircle2 : undefined}>
              {t('admin.mobileApp.overview.scoreBadge', { score: data.summary.score })}
            </StatusPill>
            {data.summary.blockers > 0 && (
              <StatusPill tone="danger" icon={AlertTriangle}>
                {t('admin.mobileApp.overview.blockersBadge', { count: data.summary.blockers })}
              </StatusPill>
            )}
          </>
        ) : (
          <span className="tabular-nums">
            <StatusPill tone={androidPassed === androidTotal ? 'success' : 'neutral'} icon={androidPassed === androidTotal ? CheckCircle2 : undefined}>
              {t('admin.mobileApp.android.overview.passed', { passed: androidPassed, total: androidTotal })}
            </StatusPill>
          </span>
        )}
        actions={(
          <div
            role="radiogroup"
            aria-label={t('admin.mobileApp.platform.label')}
            className="grid w-full grid-cols-2 rounded-xl border bg-card p-1 shadow-sm sm:inline-flex sm:w-auto"
          >
            {PLATFORMS.map((entry) => (
              <button
                key={entry.value}
                type="button"
                role="radio"
                aria-checked={platform === entry.value}
                onClick={() => choosePlatform(entry.value)}
                className={cn(
                  'inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors',
                  platform === entry.value
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <entry.icon className="h-4 w-4" />
                {t(`admin.mobileApp.platform.${entry.value}` as TranslationKey)}
              </button>
            ))}
          </div>
        )}
      />

      {error && (
        <p className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {t('admin.mobileApp.common.loadFailed')}
        </p>
      )}

      {platform === 'ios' ? (
        <Tabs value={tab} onValueChange={setTab} className="space-y-5">
          <AdminTabsList>
            {IOS_TABS.map((entry) => (
              <AdminTabsTrigger key={entry.value} value={entry.value}>
                <entry.icon className="h-4 w-4" />
                {t(`admin.mobileApp.tabs.${entry.value}` as TranslationKey)}
              </AdminTabsTrigger>
            ))}
          </AdminTabsList>

          <TabsContent value="overview" className="mt-0 space-y-4">
            <MobileOverviewTab data={data} onGoToTab={setTab} />
          </TabsContent>
          <TabsContent value="identity" className="mt-0 space-y-4">
            <MobileIdentityTab draft={draft} set={set} />
          </TabsContent>
          <TabsContent value="build" className="mt-0 space-y-4">
            <MobileBuildTab draft={draft} set={set} />
          </TabsContent>
          <TabsContent value="capabilities" className="mt-0 space-y-4">
            <MobileCapabilitiesTab draft={draft} set={set} environment={data.environment} />
          </TabsContent>
          <TabsContent value="privacy" className="mt-0 space-y-4">
            <MobilePrivacyTab draft={draft} set={set} nativeProject={data.environment.nativeProject} />
          </TabsContent>
          <TabsContent value="inApp" className="mt-0 space-y-4">
            <IosInAppTab draft={draft} set={set} />
          </TabsContent>
          <TabsContent value="promotions" className="mt-0 space-y-4">
            <MobilePromotionsTab draft={draft} set={set} />
          </TabsContent>
          <TabsContent value="appStore" className="mt-0 space-y-4">
            <MobileAppStoreTab checks={data.checks} summary={data.summary} settings={data.settings} />
          </TabsContent>
          <TabsContent value="review" className="mt-0 space-y-4">
            <MobileReviewTab draft={draft} set={set} />
          </TabsContent>
          <TabsContent value="release" className="mt-0 space-y-4">
            <MobileReleaseTab draft={draft} set={set} />
          </TabsContent>
          <TabsContent value="buildGuide" className="mt-0 space-y-4">
            <MobileBuildGuideTab settings={data.settings} />
          </TabsContent>
        </Tabs>
      ) : (
        <Tabs value={tab} onValueChange={setTab} className="space-y-5">
          <AdminTabsList>
            {ANDROID_TABS.map((entry) => (
              <AdminTabsTrigger key={entry.value} value={entry.value}>
                <entry.icon className="h-4 w-4" />
                {t(`admin.mobileApp.androidTabs.${entry.value}` as TranslationKey)}
              </AdminTabsTrigger>
            ))}
          </AdminTabsList>

          <TabsContent value="overview" className="mt-0 space-y-4">
            <AndroidOverviewTab data={{ ...data, settings: draft }} onGoToTab={setTab} />
          </TabsContent>
          <TabsContent value="identity" className="mt-0 space-y-4">
            <AndroidIdentityTab draft={draft} set={set} pushConfigured={data.environment.pushConfigured} />
          </TabsContent>
          <TabsContent value="release" className="mt-0 space-y-4">
            <AndroidReleaseTab draft={draft} set={set} shipped={data.environment.androidRelease ?? null} />
          </TabsContent>
          <TabsContent value="inApp" className="mt-0 space-y-4">
            <AndroidInAppTab draft={draft} set={set} />
          </TabsContent>
          <TabsContent value="promotions" className="mt-0 space-y-4">
            <MobilePromotionsTab draft={draft} set={set} />
          </TabsContent>
        </Tabs>
      )}

      {/* Save bar, stuck to the bottom of the scrolling panel: an edit is never lost behind a tab switch, and the
          operator always sees whether the draft differs from what is stored. */}
      {dirty && (
        <div className="sticky bottom-0 z-30 -mx-3 -mb-6 border-t border-border/70 bg-card/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_-8px_rgb(0_0_0/0.15)] backdrop-blur-xl sm:-mx-6 sm:px-6 lg:-mx-8 lg:-mb-8 lg:px-8">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {blocking.length > 0 ? (
              <SaveProblem
                problems={blocking}
                onShow={tab === blocking[0].tab && (!blocking[0].platform || blocking[0].platform === platform) ? undefined : () => showProblem(blocking[0])}
              />
            ) : (
              <p className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
                <span className="h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden />
                {t('admin.mobileApp.common.unsaved')}
              </p>
            )}
            <div className="ms-auto flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={discard}>
                {t('admin.mobileApp.common.discard')}
              </Button>
              <Button size="sm" onClick={onSave} disabled={save.isPending || blocking.length > 0}>
                {save.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
                {t('admin.mobileApp.common.save')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
