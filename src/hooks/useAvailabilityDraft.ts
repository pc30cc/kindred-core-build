/**
 * Settings → Availability saves: the edits the server does not hold yet,
 * drawn over its last answer.
 *
 * Edits are kept per setting and per day. One request travels at a time and
 * carries everything waiting, so no older answer replaces a newer edit and
 * two changes of the week never cross on the server. A refused save puts
 * back what the server holds, unless a newer edit replaced it, and reads
 * "Not saved" until a save goes through. A day whose hours cannot be saved
 * (dayProblem) stays an edit and is not sent. Leaving the page sends what
 * still waits.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import { toast } from '@/hooks/use-toast';
import { intervalsProblem } from '@/components/app/widget/businessHoursProblems';
import { updateAvailability, type AvailabilityDay, type AvailabilityPrefs, type DayKey } from '@/lib/availability-api';

type Setting = Exclude<keyof AvailabilityPrefs, 'weekly_schedule'>;
type EditKey = Setting | `day:${DayKey}`;
type Edits = Partial<Record<EditKey, unknown>>;

/**
 * Why a day's hours cannot be saved, or null: a time that is missing, or, on
 * a day that is on, an interval that does not end after it starts (it would
 * never match; on a day that is off it applies to nothing).
 */
export function dayProblem(day: AvailabilityDay | undefined) {
  const problems = (day?.intervals ?? []).map((it) => intervalsProblem([it]));
  if (problems.includes('invalidTime')) return 'invalidTime';
  return day?.enabled && problems.includes('endAfterStart') ? 'endAfterStart' : null;
}

/** The edits as a PATCH body: only the settings and days that changed. */
function patchOf(edits: Edits): Partial<AvailabilityPrefs> {
  const patch: Record<string, unknown> = {};
  const week: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(edits)) {
    if (key.startsWith('day:')) week[key.slice(4)] = value;
    else patch[key] = value;
  }
  if (Object.keys(week).length) patch.weekly_schedule = week;
  return patch as Partial<AvailabilityPrefs>;
}

export function useAvailabilityDraft(saved: AvailabilityPrefs | undefined, locale: string) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [edits, setEdits] = useState<Edits>({});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  /** Something was saved since the page opened. */
  const [savedOnce, setSavedOnce] = useState(false);
  const waiting = useRef<Edits>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(0);
  const latest = useRef({ t, qc, locale });
  latest.current = { t, qc, locale };

  const send = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const sent = waiting.current;
    if (Object.keys(sent).length) {
      waiting.current = {};
      const key = ['availability', latest.current.locale];
      inFlight.current += 1;
      let ok = true;
      try {
        const answer = await updateAvailability(patchOf(sent), latest.current.locale);
        const { qc: client } = latest.current;
        // A read that began before this save would bring the old value back.
        await client.cancelQueries({ queryKey: key });
        client.setQueryData(key, answer);
        // The dots of the Team page and the inbox follow.
        void client.invalidateQueries({ queryKey: ['team-presence'] });
      } catch {
        ok = false;
        const { t: tr, qc: client } = latest.current;
        void client.invalidateQueries({ queryKey: key });
        toast({ title: tr('availabilityPage.saveError'), description: tr('widgetPage.save.errorGeneric'), variant: 'destructive' });
      }
      inFlight.current -= 1;
      setFailed(!ok);
      if (ok) setSavedOnce(true);
      setEdits((prev) => Object.fromEntries(
        Object.entries(prev).filter(([name, value]) => {
          const k = name as EditKey;
          return !(k in sent) || k in waiting.current || value !== sent[k];
        }),
      ) as Edits);
      if (inFlight.current === 0 && !timer.current && Object.keys(waiting.current).length) {
        void send();
        return;
      }
    }
    setSaving(inFlight.current > 0 || timer.current !== null);
  }, []);

  const edit = useCallback((key: EditKey, value: unknown, delay: number) => {
    setEdits((prev) => ({ ...prev, [key]: value }));
    if (key.startsWith('day:') && dayProblem(value as AvailabilityDay)) delete waiting.current[key];
    else waiting.current = { ...waiting.current, [key]: value };
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (Object.keys(waiting.current).length) {
      timer.current = setTimeout(() => {
        timer.current = null;
        if (inFlight.current === 0) void send();
      }, delay);
    }
    setSaving(inFlight.current > 0 || timer.current !== null);
  }, [send]);

  const setSetting = useCallback(
    <K extends Setting>(key: K, value: AvailabilityPrefs[K]) => edit(key, value, 0),
    [edit],
  );
  const setDay = useCallback(
    (day: DayKey, value: AvailabilityDay, delay = 0) => edit(`day:${day}`, value, delay),
    [edit],
  );

  // Leaving the site: what waits goes out now. Leaving the page: now too, or
  // right after the request still on its way.
  useEffect(() => {
    const onLeave = () => { void send(); };
    window.addEventListener('pagehide', onLeave);
    return () => {
      window.removeEventListener('pagehide', onLeave);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (inFlight.current === 0) void send();
    };
  }, [send]);

  const prefs = useMemo<AvailabilityPrefs | null>(() => {
    if (!saved) return null;
    const { weekly_schedule, ...settings } = patchOf(edits);
    return { ...saved, ...settings, weekly_schedule: { ...saved.weekly_schedule, ...weekly_schedule } };
  }, [saved, edits]);

  return { prefs, setSetting, setDay, saving, failed, savedOnce };
}
