/**
 * Super Admin → Desktop app / macOS app → Ads & announcements.
 *
 * Each row is one creative a desktop app shows: an ad card in the
 * placements ticked here, or an announcement in the banner strip at the top
 * of the app. Targeting is by app, by billing plan (none ticked = every
 * plan) and by schedule; texts are per locale; a reader without their own
 * gets the edition's first (Persian in Iran, English abroad).
 * The app fetches GET /api/desktop-app/campaigns every few minutes, so a
 * change here reaches running copies without a restart.
 *
 * The pool is shared by the Windows and the Mac app. With a `platform`, the
 * tab lists only what that app shows (its own rows and the shared ones) and
 * new items start targeted at it; each row can still be pointed at either
 * app, or both, from the editor's "Show on" control.
 */
import { useMemo, useState } from 'react';
import { Megaphone, Plus, Pencil, Trash2, Loader2, CalendarClock, Target, Image as ImageIcon, Bell } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/hooks/use-toast';
import { useEdition } from '@/hooks/useEdition';
import { useTranslation, type TranslationKey } from '@/i18n';
import { SettingsSection, FieldGrid, TextField, TextAreaField, SwitchField } from '@/components/admin/settings/SettingsFields';
import { isValidUrl, normalizeUrl } from '@/components/admin/settings/links';
import {
  useAdminPlanOptions,
  useDeleteDesktopCampaign,
  useDesktopCampaigns,
  useSaveDesktopCampaign,
  type CampaignLocale,
  type CampaignSeverity,
  type DesktopCampaign,
  type DesktopCampaignInput,
  type DesktopPlacement,
  type DesktopPlatform,
} from '@/hooks/useDesktopApp';
import { PlatformBadge, PlatformTargetPicker } from '@/components/admin/desktop/DesktopPlatformTargets';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { fromLocalInput, toLocalInput } from '@/lib/localDateTime';
import { cn } from '@/lib/utils';

const AD_PLACEMENTS: DesktopPlacement[] = ['inbox_list', 'colleagues_list', 'contacts_list', 'chat_empty', 'settings'];
const ALL_PLACEMENTS: DesktopPlacement[] = ['banner', ...AD_PLACEMENTS];
const SEVERITIES: CampaignSeverity[] = ['info', 'success', 'warning', 'critical'];
const LOCALES: CampaignLocale[] = ['fa', 'en', 'tr'];

const SEVERITY_TONE: Record<CampaignSeverity, string> = {
  info: 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30',
  success: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  warning: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  critical: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30',
};

const blank = (kind: 'ad' | 'announcement', platform?: DesktopPlatform): DesktopCampaignInput => ({
  kind,
  name: '',
  placements: kind === 'ad' ? ['inbox_list'] : ['banner'],
  // Created from one app's panel → shown on that app only, until widened in "Show on".
  platforms: platform ? [platform] : [],
  target_plans: [],
  text: { fa: {}, en: {}, tr: {} },
  image_url: null,
  cta_url: null,
  severity: 'info',
  dismissible: true,
  priority: 0,
  active: true,
  starts_at: null,
  ends_at: null,
});

/** Same limits as the server's campaignSchema (server/routes/adminDesktopApp.ts). */
const LIMITS = { name: 200, title: 200, body: 2000, cta_label: 60 } as const;

/**
 * -100 to 100. The text stays as it is typed (a lone "-" is no number yet and
 * changes nothing); leaving the field shows the priority in use.
 */
function PriorityField({ value, onChange }: { value: number; onChange: (priority: number) => void }) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <TextField
      type="number"
      label={t('admin.desktopApp.campaigns.priority')}
      hint={t('admin.desktopApp.campaigns.priorityHint')}
      value={typed ?? String(value)}
      dir="ltr"
      onChange={(v) => {
        setTyped(v);
        if (v !== '' && Number.isInteger(Number(v))) onChange(Math.max(-100, Math.min(100, Number(v))));
      }}
      onBlur={() => setTyped(null)}
    />
  );
}

/** First reason the form can't be saved yet, as a translation key. */
function problemOf(input: DesktopCampaignInput): TranslationKey | null {
  if (input.placements.length === 0) return 'admin.desktopApp.campaigns.placementRequired';
  if (!isValidUrl(input.cta_url) || !isValidUrl(input.image_url)) return 'admin.desktopApp.campaigns.invalidUrl';
  if (input.starts_at && input.ends_at && Date.parse(input.ends_at) <= Date.parse(input.starts_at)) {
    return 'admin.desktopApp.campaigns.scheduleOrder';
  }
  return null;
}

function status(c: DesktopCampaign): 'live' | 'scheduled' | 'ended' | 'off' {
  if (!c.active) return 'off';
  const now = Date.now();
  if (c.starts_at && Date.parse(c.starts_at) > now) return 'scheduled';
  if (c.ends_at && Date.parse(c.ends_at) <= now) return 'ended';
  return 'live';
}

/** The same order as the server's toClient (server/services/desktopApp/campaigns.ts). */
function useFallbackLocales(): readonly CampaignLocale[] {
  const { isInternational } = useEdition();
  return isInternational ? ['en', 'tr', 'fa'] : ['fa', 'en'];
}

export function DesktopCampaignsTab({ platform }: { platform?: DesktopPlatform } = {}) {
  const { t, locale } = useTranslation();
  const fallback = useFallbackLocales();
  const { data, isError, refetch } = useDesktopCampaigns(platform);
  const plans = useAdminPlanOptions();
  const save = useSaveDesktopCampaign();
  const remove = useDeleteDesktopCampaign();
  const [editing, setEditing] = useState<{ id?: string; input: DesktopCampaignInput } | null>(null);
  const [deleting, setDeleting] = useState<DesktopCampaign | null>(null);

  const planName = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of plans.data?.plans ?? []) map.set(p.slug, p.name);
    return (slug: string) => map.get(slug) ?? slug;
  }, [plans.data]);

  const titleOf = (c: DesktopCampaign) => {
    const own = c.text?.[locale as CampaignLocale]?.title;
    const other = fallback.map((l) => c.text?.[l]?.title).find(Boolean);
    return c.name || own || other || t('admin.desktopApp.campaigns.untitled');
  };

  const onSave = async () => {
    if (!editing) return;
    const input = {
      ...editing.input,
      cta_url: normalizeUrl(editing.input.cta_url),
      image_url: normalizeUrl(editing.input.image_url),
    };
    const problem = problemOf(input);
    if (problem) {
      toast({ title: t('admin.desktopApp.common.saveFailed'), description: t(problem), variant: 'destructive' });
      return;
    }
    try {
      await save.mutateAsync({ id: editing.id, input });
      toast({ title: t('admin.desktopApp.common.saved') });
      setEditing(null);
    } catch (e) {
      toast({
        title: t('admin.desktopApp.common.saveFailed'),
        description: e instanceof Error ? e.message : undefined,
        variant: 'destructive',
      });
    }
  };

  const toggleActive = async (c: DesktopCampaign, active: boolean) => {
    try {
      await save.mutateAsync({ id: c.id, input: { active } });
    } catch (e) {
      toast({ title: t('admin.desktopApp.common.saveFailed'), variant: 'destructive' });
    }
  };

  if (isError && !data) {
    return <LoadFailed message={t('admin.desktopApp.common.loadFailed')} onRetry={() => { void refetch(); }} />;
  }

  const campaigns = data?.campaigns ?? [];
  const ads = campaigns.filter((c) => c.kind === 'ad');
  const announcements = campaigns.filter((c) => c.kind === 'announcement');

  const list = (items: DesktopCampaign[], kind: 'ad' | 'announcement') => (
    <SettingsSection
      icon={kind === 'ad' ? Megaphone : Bell}
      heading={t(kind === 'ad' ? 'admin.desktopApp.campaigns.adsTitle' : 'admin.desktopApp.campaigns.announcementsTitle')}
      caption={t(
        kind === 'announcement'
          ? 'admin.desktopApp.campaigns.announcementsCaption'
          : platform === 'macos'
            ? 'admin.desktopApp.campaigns.adsCaptionMacos'
            : 'admin.desktopApp.campaigns.adsCaption',
      )}
      action={
        <Button size="sm" onClick={() => setEditing({ input: blank(kind, platform) })}>
          <Plus className="me-1.5 h-4 w-4" />
          {t(kind === 'ad' ? 'admin.desktopApp.campaigns.newAd' : 'admin.desktopApp.campaigns.newAnnouncement')}
        </Button>
      }
    >
      {!data ? (
        <Skeleton className="h-24 w-full" />
      ) : items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {t('admin.desktopApp.campaigns.empty')}
        </p>
      ) : (
        <div className="grid min-w-0 gap-3">
          {items.map((c) => {
            const st = status(c);
            return (
              <div key={c.id} className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border/70 bg-card p-3.5 sm:flex-row sm:items-start sm:gap-4 sm:p-4">
                <div className="flex min-w-0 flex-1 items-start gap-3 sm:gap-4">
                <div
                  className={cn(
                    'flex h-11 w-11 sm:h-14 sm:w-14 shrink-0 items-center justify-center overflow-hidden rounded-full border',
                    kind === 'announcement' ? SEVERITY_TONE[c.severity] : 'bg-primary/10 text-primary border-primary/20',
                  )}
                >
                  {c.image_url ? (
                    <img src={c.image_url} alt="" className="h-full w-full object-cover" />
                  ) : kind === 'ad' ? (
                    <Megaphone className="h-5 w-5 sm:h-6 sm:w-6" />
                  ) : (
                    <Bell className="h-5 w-5 sm:h-6 sm:w-6" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p dir="auto" className="min-w-0 max-w-full truncate font-semibold">{titleOf(c)}</p>
                    <Badge
                      variant="outline"
                      className={cn(
                        st === 'live' && 'border-emerald-500/40 text-emerald-600',
                        st === 'scheduled' && 'border-sky-500/40 text-sky-600',
                        (st === 'ended' || st === 'off') && 'text-muted-foreground',
                      )}
                    >
                      {t(`admin.desktopApp.campaigns.status.${st}` as TranslationKey)}
                    </Badge>
                    {kind === 'announcement' && (
                      <Badge variant="outline" className={SEVERITY_TONE[c.severity]}>
                        {t(`admin.desktopApp.campaigns.severity.${c.severity}` as TranslationKey)}
                      </Badge>
                    )}
                  </div>
                  <p className="line-clamp-2 text-sm text-muted-foreground">
                    {c.text?.[locale as CampaignLocale]?.body || c.text?.fa?.body || c.text?.en?.body}
                  </p>
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    <PlatformBadge platforms={c.platforms} />
                    {c.placements.map((p) => (
                      <Badge key={p} variant="secondary" className="font-normal">
                        {t(`admin.desktopApp.campaigns.placement.${p}` as TranslationKey)}
                      </Badge>
                    ))}
                    <Badge variant="outline" className="gap-1 font-normal">
                      <Target className="h-3 w-3" />
                      {c.target_plans.length === 0
                        ? t('admin.desktopApp.campaigns.allPlans')
                        : c.target_plans.map(planName).join('، ')}
                    </Badge>
                    {(c.starts_at || c.ends_at) && (
                      <Badge variant="outline" className="gap-1 font-normal" dir="ltr">
                        <CalendarClock className="h-3 w-3" />
                        {c.starts_at ? new Date(c.starts_at).toLocaleDateString(locale) : '…'} →{' '}
                        {c.ends_at ? new Date(c.ends_at).toLocaleDateString(locale) : '…'}
                      </Badge>
                    )}
                  </div>
                </div>
                </div>
                <div className="flex items-center justify-end gap-2 max-sm:border-t max-sm:border-border/60 max-sm:pt-2.5">
                  <Switch aria-label={t('admin.desktopApp.campaigns.active')} checked={c.active} onCheckedChange={(v) => toggleActive(c, v)} />
                  <Button
                    size="icon"
                    variant="ghost"
                    className="rounded-full"
                    aria-label={t('common.edit')}
                    onClick={() => {
                      const { id, created_at, updated_at, platforms, ...input } = c;
                      setEditing({
                        id,
                        input: { ...input, platforms: platforms ?? [], text: { fa: {}, en: {}, tr: {}, ...input.text } },
                      });
                    }}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button size="icon" variant="ghost" className="rounded-full text-destructive" aria-label={t('common.delete')} onClick={() => setDeleting(c)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </SettingsSection>
  );

  return (
    <div className="space-y-4">
      {list(announcements, 'announcement')}
      {list(ads, 'ad')}

      <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {editing && (
            <CampaignEditor
              value={editing.input}
              onChange={(input) => setEditing({ ...editing, input })}
              planOptions={plans.data?.plans ?? []}
              isNew={!editing.id}
            />
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              {t('admin.desktopApp.common.discard')}
            </Button>
            <Button onClick={onSave} disabled={save.isPending}>
              {save.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
              {t('admin.desktopApp.common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('admin.desktopApp.campaigns.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{deleting ? titleOf(deleting) : ''}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('admin.desktopApp.common.discard')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async () => {
                // The click has closed the dialog already.
                if (!deleting) return;
                try {
                  await remove.mutateAsync(deleting.id);
                } catch (e) {
                  toast({
                    title: t('admin.desktopApp.common.deleteFailed'),
                    description: e instanceof Error ? e.message : undefined,
                    variant: 'destructive',
                  });
                }
              }}
            >
              {t('admin.desktopApp.campaigns.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function CampaignEditor({
  value,
  onChange,
  planOptions,
  isNew,
}: {
  value: DesktopCampaignInput;
  onChange: (value: DesktopCampaignInput) => void;
  planOptions: Array<{ slug: string; name: string; is_active?: boolean }>;
  isNew: boolean;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<DesktopCampaignInput>) => onChange({ ...value, ...patch });
  const setText = (l: CampaignLocale, key: 'title' | 'body' | 'cta_label', v: string) =>
    set({ text: { ...value.text, [l]: { ...(value.text[l] ?? {}), [key]: v } } });
  const togglePlacement = (p: DesktopPlacement, on: boolean) =>
    set({ placements: on ? [...new Set([...value.placements, p])] : value.placements.filter((x) => x !== p) });
  const togglePlan = (slug: string, on: boolean) =>
    set({ target_plans: on ? [...new Set([...value.target_plans, slug])] : value.target_plans.filter((x) => x !== slug) });
  const placements = value.kind === 'ad' ? AD_PLACEMENTS : ALL_PLACEMENTS;
  const shown = useFallbackLocales().find((l) => value.text[l]?.title);
  const preview = shown ? value.text[shown] : null;

  return (
    <div className="space-y-5">
      <DialogHeader>
        <DialogTitle>
          {t(
            value.kind === 'ad'
              ? isNew ? 'admin.desktopApp.campaigns.newAd' : 'admin.desktopApp.campaigns.editAd'
              : isNew ? 'admin.desktopApp.campaigns.newAnnouncement' : 'admin.desktopApp.campaigns.editAnnouncement',
          )}
        </DialogTitle>
      </DialogHeader>

      <FieldGrid>
        <TextField
          label={t('admin.desktopApp.campaigns.name')}
          hint={t('admin.desktopApp.campaigns.nameHint')}
          value={value.name ?? ''}
          maxLength={LIMITS.name}
          onChange={(name) => set({ name })}
        />
        {value.kind === 'announcement' ? (
          <div className="grid gap-1.5">
            <Label htmlFor="campaign-severity">{t('admin.desktopApp.campaigns.severityLabel')}</Label>
            <Select value={value.severity} onValueChange={(severity) => set({ severity: severity as CampaignSeverity })}>
              <SelectTrigger id="campaign-severity">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SEVERITIES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {t(`admin.desktopApp.campaigns.severity.${s}` as TranslationKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <PriorityField value={value.priority} onChange={(priority) => set({ priority })} />
        )}
      </FieldGrid>

      <Tabs defaultValue="fa">
        <TabsList>
          {LOCALES.map((l) => (
            <TabsTrigger key={l} value={l}>
              {t(`admin.desktopApp.campaigns.locale.${l}` as TranslationKey)}
            </TabsTrigger>
          ))}
        </TabsList>
        {LOCALES.map((l) => (
          <TabsContent key={l} value={l} className="space-y-3" dir={l === 'fa' ? 'rtl' : 'ltr'}>
            <TextField
              label={t('admin.desktopApp.campaigns.titleField')}
              value={value.text[l]?.title ?? ''}
              maxLength={LIMITS.title}
              onChange={(v) => setText(l, 'title', v)}
            />
            <TextAreaField
              label={t('admin.desktopApp.campaigns.bodyField')}
              value={value.text[l]?.body ?? ''}
              counter={LIMITS.body}
              maxLength={LIMITS.body}
              onChange={(v) => setText(l, 'body', v)}
            />
            <TextField
              label={t('admin.desktopApp.campaigns.ctaLabel')}
              hint={t('admin.desktopApp.campaigns.ctaLabelHint')}
              value={value.text[l]?.cta_label ?? ''}
              maxLength={LIMITS.cta_label}
              onChange={(v) => setText(l, 'cta_label', v)}
            />
          </TabsContent>
        ))}
      </Tabs>

      <FieldGrid>
        <TextField
          label={t('admin.desktopApp.campaigns.ctaUrl')}
          hint={t('admin.desktopApp.campaigns.httpsOnly')}
          value={value.cta_url ?? ''}
          dir="ltr"
          placeholder="https://"
          invalid={!isValidUrl(value.cta_url)}
          onBlur={() => set({ cta_url: normalizeUrl(value.cta_url) })}
          onChange={(v) => set({ cta_url: v || null })}
        />
        <TextField
          label={t('admin.desktopApp.campaigns.imageUrl')}
          hint={t('admin.desktopApp.campaigns.imageUrlHint')}
          value={value.image_url ?? ''}
          dir="ltr"
          placeholder="https://"
          invalid={!isValidUrl(value.image_url)}
          onBlur={() => set({ image_url: normalizeUrl(value.image_url) })}
          onChange={(v) => set({ image_url: v || null })}
        />
      </FieldGrid>

      <div className="grid gap-2">
        <Label className="flex items-center gap-1.5">
          <ImageIcon className="h-4 w-4" />
          {t('admin.desktopApp.campaigns.placements')}
        </Label>
        <div className="grid gap-2 sm:grid-cols-2">
          {placements.map((p) => (
            <label key={p} className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/70 p-3">
              <Checkbox checked={value.placements.includes(p)} onCheckedChange={(v) => togglePlacement(p, v === true)} />
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">{t(`admin.desktopApp.campaigns.placement.${p}` as TranslationKey)}</span>
                <span className="text-xs text-muted-foreground">
                  {t(`admin.desktopApp.campaigns.placementHint.${p}` as TranslationKey)}
                </span>
              </span>
            </label>
          ))}
        </div>
        {value.placements.length === 0 && (
          <p className="text-xs text-destructive">{t('admin.desktopApp.campaigns.placementRequired')}</p>
        )}
      </div>

      <PlatformTargetPicker value={value.platforms} onChange={(platforms) => set({ platforms })} />

      <div className="grid gap-2">
        <Label className="flex items-center gap-1.5">
          <Target className="h-4 w-4" />
          {t('admin.desktopApp.campaigns.targetPlans')}
        </Label>
        <p className="text-xs text-muted-foreground">{t('admin.desktopApp.campaigns.targetPlansHint')}</p>
        <div className="flex flex-wrap gap-2">
          {planOptions.map((p) => (
            <label
              key={p.slug}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm',
                value.target_plans.includes(p.slug) ? 'border-primary bg-primary/10 text-primary' : 'border-border/70',
                p.is_active === false && 'opacity-60',
              )}
            >
              <Checkbox checked={value.target_plans.includes(p.slug)} onCheckedChange={(v) => togglePlan(p.slug, v === true)} />
              {p.name}
            </label>
          ))}
        </div>
      </div>

      <FieldGrid>
        <TextField
          type="datetime-local"
          label={t('admin.desktopApp.campaigns.startsAt')}
          value={toLocalInput(value.starts_at)}
          dir="ltr"
          onChange={(v) => set({ starts_at: fromLocalInput(v) })}
        />
        <TextField
          type="datetime-local"
          label={t('admin.desktopApp.campaigns.endsAt')}
          hint={t('admin.desktopApp.campaigns.scheduleHint')}
          value={toLocalInput(value.ends_at)}
          dir="ltr"
          onChange={(v) => set({ ends_at: fromLocalInput(v) })}
        />
      </FieldGrid>

      <FieldGrid>
        <SwitchField
          label={t('admin.desktopApp.campaigns.active')}
          checked={value.active}
          onChange={(active) => set({ active })}
        />
        <SwitchField
          label={t('admin.desktopApp.campaigns.dismissible')}
          hint={t('admin.desktopApp.campaigns.dismissibleHint')}
          checked={value.dismissible}
          onChange={(dismissible) => set({ dismissible })}
        />
      </FieldGrid>

      {preview && (
        <div className="grid gap-2">
          <Label>{t('admin.desktopApp.campaigns.preview')}</Label>
          <div
            dir="rtl"
            className={cn(
              'flex items-center gap-3 rounded-2xl border p-3',
              value.kind === 'announcement' ? SEVERITY_TONE[value.severity] : 'border-primary/20 bg-primary/5',
            )}
          >
            <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-background/70">
              {value.image_url ? (
                <img src={value.image_url} alt="" className="h-full w-full object-cover" />
              ) : (
                <Megaphone className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{preview?.title}</p>
              <p className="line-clamp-2 text-xs opacity-80">{preview?.body}</p>
            </div>
            {preview?.cta_label && value.cta_url && (
              <span className="rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground">
                {preview.cta_label}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
