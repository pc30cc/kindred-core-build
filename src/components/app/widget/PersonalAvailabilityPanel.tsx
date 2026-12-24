/**
 * Account › Availability — Crisp-inspired, modern Lovable polish.
 *
 * Architecture
 *   - GET /api/availability  → { prefs, status }
 *   - PATCH /api/availability → autosaves on every toggle/edit
 *     (useAvailabilityDraft: in order, put back when refused)
 *   - The server computes `status` (online/offline + reason) with the
 *     resolver the widget and chat routing read, so the "You are currently
 *     seen as: …" banner says what visitors see.
 *
 * UX rules (mirrored from screenshot, but more refined):
 *   - Force offline takes precedence over everything.
 *   - When schedule is OFF, the day chips, timezone, and intervals are
 *     visually disabled but kept editable (so users can pre-fill before
 *     enabling). Crisp does the same.
 *   - Tokens only — no hardcoded colors.
 */

import { useTranslation, useI18n } from '@/i18n';
import { useQuery } from '@tanstack/react-query';
import { dayProblem, useAvailabilityDraft } from '@/hooks/useAvailabilityDraft';
import {
  fetchAvailability,
  type AvailabilityDay,
  type DayKey,
  type AvailabilityInterval,
} from '@/lib/availability-api';
import { Card } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { weekOrder } from '@/lib/weekOrder';
import { intervalsProblem } from './businessHoursProblems';
import {
  CheckCircle2,
  Loader2,
  Plus,
  Trash2,
  Clock,
  Globe2,
  AlertCircle,
} from 'lucide-react';


const DAY_LABELS_DEFAULT: Record<DayKey, string> = {
  mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu',
  fri: 'Fri', sat: 'Sat', sun: 'Sun',
};

const TIMEZONES = [
  'UTC',
  'Europe/Istanbul',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Amsterdam',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Asia/Tehran',
  'Asia/Dubai',
  'Asia/Riyadh',
  'Asia/Karachi',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Sydney',
  'Pacific/Auckland',
];

function tzLabel(tz: string, locale: string): string {
  try {
    const parts = new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: 'long' })
      .formatToParts(new Date());
    const name = parts.find((p) => p.type === 'timeZoneName')?.value;
    if (name && name !== tz) return name;
  } catch {
    /* ignore */
  }
  return tz;
}

function formatTzOffset(tz: string): string {
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'shortOffset',
    });
    const part = fmt.formatToParts(new Date()).find((p) => p.type === 'timeZoneName');
    return part?.value?.replace('GMT', 'UTC') || 'UTC';
  } catch {
    return 'UTC';
  }
}

interface DayChipProps {
  day: DayKey;
  label: string;
  active: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

function DayChip({ label, active, disabled, onToggle }: DayChipProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        'h-9 min-w-[52px] rounded-md border px-3 text-sm font-medium transition-all',
        'disabled:cursor-not-allowed disabled:opacity-50',
        active
          ? 'border-primary bg-primary/10 text-primary shadow-sm hover:bg-primary/15'
          : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-accent/40',
      )}
    >
      {label}
    </button>
  );
}

interface IntervalRowProps {
  interval: AvailabilityInterval;
  disabled?: boolean;
  onChange: (next: AvailabilityInterval) => void;
  onRemove: () => void;
  fromLabel: string;
  toLabel: string;
  removeLabel: string;
  rtl: boolean;
}

function IntervalRow({ interval, disabled, onChange, onRemove, fromLabel, toLabel, removeLabel, rtl }: IntervalRowProps) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-[11.5px] text-muted-foreground">{fromLabel}</span>
      <Input
        type="time"
        value={interval.from}
        disabled={disabled}
        onChange={(e) => onChange({ ...interval, from: e.target.value })}
        className="w-32"
      />
      <span className="text-xs text-muted-foreground">{rtl ? '←' : '→'}</span>
      <span className="text-[11.5px] text-muted-foreground">{toLabel}</span>
      <Input
        type="time"
        value={interval.to}
        disabled={disabled}
        onChange={(e) => onChange({ ...interval, to: e.target.value })}
        className="w-32"
      />
      <Button
        variant="ghost"
        size="icon"
        disabled={disabled}
        onClick={onRemove}
        aria-label={removeLabel}
        title={removeLabel}
        className="h-8 w-8 text-muted-foreground hover:text-destructive"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

interface SectionHeaderProps {
  icon: React.ElementType;
  title: string;
  hint?: string;
}

function SectionHeader({ icon: Icon, title, hint }: SectionHeaderProps) {
  return (
    <div className="mb-1.5 flex items-center gap-2.5">
      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0">
        <div className="text-[13.5px] font-semibold text-foreground">{title}</div>
        {hint && <div className="text-[12px] text-muted-foreground">{hint}</div>}
      </div>
    </div>
  );
}

interface ToggleRowProps {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

function ToggleRow({ label, description, checked, disabled, onChange }: ToggleRowProps) {
  return (
    <div
      className={cn(
        'flex items-start justify-between gap-6 py-3.5',
        disabled && 'opacity-60',
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-foreground">{label}</div>
        {description && (
          <div className="mt-0.5 text-[12.5px] leading-relaxed text-muted-foreground">
            {description}
          </div>
        )}
      </div>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

export function PersonalAvailabilityPanel() {
  const { t } = useTranslation();
  const { locale, dir } = useI18n();
  const rtl = dir === 'rtl';
  const num = (n: number) => new Intl.NumberFormat(locale).format(n);

  const { data, isError, refetch } = useQuery({
    queryKey: ['availability', locale],
    queryFn: () => fetchAvailability(locale),
  });
  const { prefs, setSetting, setDay, saving, failed, savedOnce } = useAvailabilityDraft(data?.prefs, locale);

  if (!prefs) {
    if (isError) {
      return (
        <Card className="flex flex-col items-center gap-3 border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive" role="alert">
          {t('availabilityPage.loadError')}
          <Button type="button" variant="outline" size="sm" className="text-foreground" onClick={() => void refetch()}>
            {t('widgetPage.loadFailed.retry')}
          </Button>
        </Card>
      );
    }
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const updateDay = (day: DayKey, patch: Partial<AvailabilityDay>, delay?: number) =>
    setDay(day, { ...prefs.weekly_schedule[day], ...patch }, delay);

  const days = weekOrder(locale);
  const saveState = saving ? 'saving' : failed || days.some((d) => dayProblem(prefs.weekly_schedule[d])) ? 'error' : savedOnce ? 'saved' : 'idle';

  const status = data?.status;
  const scheduleLocked = prefs.force_offline;
  const intervalsLocked = scheduleLocked || !prefs.schedule_enabled;
  // The operator's own zone may be none of the list's: the saved one (the
  // server starts from the browser's) and this browser's are offered too.
  const zones = [...new Set([...TIMEZONES, prefs.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone])].filter(Boolean);

  return (
    <div className="space-y-5" dir={dir}>
      {/* Section header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            {t('availabilityPage.title')}
          </h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {t('availabilityPage.subtitle')}
          </p>
        </div>
        <span
          role="status"
          data-save-status={saveState}
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium',
            (saveState === 'saving' || saveState === 'idle') && 'border-border bg-muted/40 text-muted-foreground',
            saveState === 'error' && 'border-destructive/30 bg-destructive/10 text-destructive',
            saveState === 'saved' && 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
          )}
        >
          {saveState === 'saving' && (<><Loader2 className="h-3 w-3 animate-spin" />{t('account.saving')}</>)}
          {saveState === 'error' && (<><AlertCircle className="h-3 w-3" />{t('widgetPage.save.failed')}</>)}
          {saveState === 'idle' && t('account.savesItself')}
          {saveState === 'saved' && (<><CheckCircle2 className="h-3 w-3" />{t('account.autoSaved')}</>)}
        </span>
      </div>

      {/* Live status banner */}
      {status && (
        <Card
          className={cn(
            'p-5',
            status.state === 'online'
              ? 'border-emerald-500/30 bg-emerald-500/5'
              : 'border-amber-500/30 bg-amber-500/5',
          )}
        >
          <div className="flex items-start gap-3">
            <div
              className={cn(
                'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                status.state === 'online'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
              )}
            >
              {status.state === 'online' ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <AlertCircle className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm">
                {t('availabilityPage.seenAs')}{' '}
                <span
                  className={cn(
                    'font-semibold',
                    status.state === 'online'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400',
                  )}
                >
                  {status.state === 'online'
                    ? (t('availabilityPage.online'))
                    : (t('availabilityPage.offline'))}
                </span>
              </div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
                {t('availabilityPage.statusHelp')}{' '}
                <span className="font-medium text-foreground">
                  {t('availabilityPage.statusHelpTeam')}
                </span>
              </p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground" data-availability-routing-note>
                {t('availabilityPage.routingNote')}
              </p>
              {prefs.manual_away === true && !prefs.force_offline && (
                <p className="mt-1 text-[12.5px] font-medium leading-relaxed text-foreground" data-availability-manual-away>
                  {t('availabilityPage.manualAwayNote')}
                </p>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* Toggles */}
      <Card className="overflow-hidden">
        <div className="px-6 divide-y divide-border/60">
          <ToggleRow
            label={t('availabilityPage.forceOffline')}
            description={t('availabilityPage.forceOfflineDesc')}
            checked={prefs.force_offline}
            onChange={(v) => setSetting('force_offline', v)}
          />
          {/* available_when_using_app: off = invisible (customerAvailability.ts),
              whatever the schedule; the label says that. */}
          <ToggleRow
            label={t('availabilityPage.availableWhenUsingApp')}
            description={t('availabilityPage.availableWhenUsingAppDesc')}
            checked={prefs.available_when_using_app}
            disabled={prefs.force_offline}
            onChange={(v) => setSetting('available_when_using_app', v)}
          />
          <ToggleRow
            label={t('availabilityPage.scheduleEnabled')}
            description={t('availabilityPage.scheduleEnabledDesc')}
            checked={prefs.schedule_enabled}
            disabled={prefs.force_offline}
            onChange={(v) => setSetting('schedule_enabled', v)}
          />
        </div>
      </Card>

      {/* Days */}
      <Card className="p-6">
        <SectionHeader
          icon={Clock}
          title={t('availabilityPage.days')}
          hint={`${num(days.filter((d) => prefs.weekly_schedule[d]?.enabled).length)}/${num(7)}`}
        />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {days.map((day) => (
            <DayChip
              key={day}
              day={day}
              label={(t(`availabilityPage.dayShort.${day}` as Parameters<typeof t>[0])) || DAY_LABELS_DEFAULT[day]}
              active={!!prefs.weekly_schedule[day]?.enabled}
              disabled={scheduleLocked}
              onToggle={() => {
                const cfg = prefs.weekly_schedule[day];
                // Turned off, a day keeps no half-typed time: its hours cannot be edited then.
                updateDay(day, cfg?.enabled
                  ? { enabled: false, intervals: cfg.intervals.filter((it) => intervalsProblem([it]) !== 'invalidTime') }
                  : { enabled: true });
              }}
            />
          ))}
        </div>
      </Card>

      {/* Timezone */}
      <Card className="p-6">
        <SectionHeader
          icon={Globe2}
          title={t('availabilityPage.timezone')}
          hint={String(t('availabilityPage.timezoneHint')).replace('{offset}', formatTzOffset(prefs.timezone))}
        />
        <div className="mt-4 max-w-sm">
          <Select
            value={prefs.timezone}
            disabled={scheduleLocked}
            onValueChange={(v) => setSetting('timezone', v)}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {zones.map((tz) => (
                <SelectItem key={tz} value={tz}>
                  {tzLabel(tz, locale)} <span dir="ltr">({formatTzOffset(tz)})</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </Card>

      {/* Hours per day */}
      <Card className="p-6">
        <SectionHeader
          icon={Clock}
          title={t('availabilityPage.hours')}
          hint={t('availabilityPage.hoursHint')}
        />
        <div className="mt-4 space-y-3">
          {days.map((day) => {
            const cfg = prefs.weekly_schedule[day];
            const active = !!cfg?.enabled;
            const dayLocked = intervalsLocked || !active;
            const problem = dayProblem(cfg);
            return (
              <div
                key={day}
                className={cn(
                  'rounded-lg border border-border/70 bg-muted/20 p-3.5',
                  dayLocked && 'opacity-60',
                )}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="min-w-[68px] text-sm font-medium">
                      {(t(`availabilityPage.dayShort.${day}` as Parameters<typeof t>[0])) || DAY_LABELS_DEFAULT[day]}
                    </span>
                    {!active && (
                      <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10.5px] uppercase tracking-wide text-muted-foreground">
                        {t('availabilityPage.off')}
                      </span>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={intervalsLocked || !active}
                    onClick={() => {
                      const next = [
                        ...(cfg?.intervals || []),
                        { from: '09:00', to: '18:00' },
                      ];
                      updateDay(day, { intervals: next });
                    }}
                    className="h-7 text-[12px]"
                  >
                    <Plus className="me-1 h-3 w-3" /> {t('availabilityPage.addInterval')}
                  </Button>
                </div>
                {(cfg?.intervals?.length ?? 0) > 0 && (
                  <div className="mt-3 space-y-2">
                    {cfg.intervals.map((it, idx) => (
                      <IntervalRow
                        key={idx}
                        interval={it}
                        disabled={intervalsLocked || !active}
                        fromLabel={t('availabilityPage.from')}
                        toLabel={t('availabilityPage.to')}
                        removeLabel={t('availabilityPage.removeInterval')}
                        rtl={rtl}
                        onChange={(next) => {
                          const list = cfg.intervals.slice();
                          list[idx] = next;
                          // A time is typed in parts: saved once it settles.
                          updateDay(day, { intervals: list }, 500);
                        }}
                        onRemove={() => {
                          const list = cfg.intervals.slice();
                          list.splice(idx, 1);
                          updateDay(day, { intervals: list });
                        }}
                      />
                    ))}
                  </div>
                )}
                {problem && (
                  <p className="mt-2 text-xs text-destructive" role="alert">{t(`widgetPage.availability.${problem}`)}</p>
                )}
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}