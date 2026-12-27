/**
 * A day and a time in the panel's calendar, in one time zone. The Jalali
 * calendar gets its own year, month and day: a browser's date field knows the
 * Gregorian one only.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { getAppCalendar } from '@/lib/date';
import { toPersianDigits } from '@/lib/persian-digits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { inputOf, momentOf, momentOfInput, partsOf } from './moment';
import { shopWords } from './words';

/** What stands in the field is not a whole moment yet: no date the server would take. */
export const UNFINISHED = 'unfinished';

interface Props {
  id: string;
  label: string;
  /** ISO, null for none, or UNFINISHED. */
  value: string | null;
  timeZone: string;
  /** The time a day begins with when only the day was chosen: 00:00 for a start, 23:59 for an end. */
  dayTime: string;
  invalid: boolean;
  describedBy: string;
  onChange: (next: string | null) => void;
}

const iso = (at: number | null) => (at === null ? UNFINISHED : new Date(at).toISOString());

export function MomentField(props: Props) {
  const { t, locale } = useTranslation();
  const w = shopWords(t, locale);
  const jalali = locale === 'fa' && getAppCalendar() === 'jalali';
  const box = useRef<HTMLDivElement>(null);
  const [cleared, setCleared] = useState(0);
  return (
    <div ref={box} className="flex items-start gap-1.5">
      {jalali ? <JalaliMoment key={cleared} {...props} /> : <NativeMoment key={cleared} {...props} />}
      {props.value !== null && (
        <Button
          type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0 sm:h-10 sm:w-10" aria-label={w('editor.clear', { field: props.label })} title={w('editor.clear', { field: props.label })}
          onClick={() => {
            props.onChange(null);
            setCleared((n) => n + 1);
            // The button goes with the date: the field keeps the keyboard.
            requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('input, select')?.focus());
          }}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      )}
    </div>
  );
}

function NativeMoment({ id, value, timeZone, invalid, describedBy, onChange }: Props) {
  // A half-typed date reads as empty; `badInput` tells it from one that was emptied.
  return (
    <Input
      id={id} type="datetime-local" dir="ltr" defaultValue={value === UNFINISHED ? '' : inputOf(value, timeZone)} className="h-11 min-w-0 flex-1 sm:h-10"
      aria-invalid={invalid || undefined} aria-describedby={describedBy}
      onChange={(e) => onChange(e.target.value ? iso(momentOfInput(e.target.value, timeZone)) : e.target.validity?.badInput ? UNFINISHED : null)}
      onBlur={(e) => { if (!e.target.value && e.target.validity?.badInput) onChange(UNFINISHED); }}
    />
  );
}

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const monthName = (month: number) => new Intl.DateTimeFormat('fa-IR-u-ca-persian', { month: 'long', timeZone: 'UTC' })
  .format(momentOf({ year: 1405, month, day: 15, hour: 12, minute: 0 }, 'jalali', 'UTC')!);

function JalaliMoment({ id, label, value, timeZone, dayTime, invalid, describedBy, onChange }: Props) {
  const { t, locale } = useTranslation();
  const w = shopWords(t, locale);
  const uid = useId();
  const pad = (n: number) => String(n).padStart(2, '0');
  const [now] = useState(() => partsOf(Date.now(), 'jalali', timeZone).year);
  const [draft, setDraft] = useState(() => {
    const at = value ? Date.parse(value) : NaN;
    if (Number.isNaN(at)) return { year: '', month: '', day: '', time: '' };
    const p = partsOf(at, 'jalali', timeZone);
    return { year: String(p.year), month: String(p.month), day: String(p.day), time: `${pad(p.hour)}:${pad(p.minute)}` };
  });
  const first = Math.min(now - 1, Number(draft.year) || now);
  const last = Math.max(now + 5, Number(draft.year) || now);
  const set = (change: Partial<typeof draft>) => {
    const next = { ...draft, ...change };
    // The first choice makes it this year's, and a day of its own time.
    if (next.day && next.month && !next.year && !('year' in change)) next.year = String(now);
    if (next.day && next.month && !next.time && !('time' in change)) next.time = dayTime;
    setDraft(next);
    if (!next.year && !next.month && !next.day) { onChange(null); return; }
    const [hour, minute] = next.time.split(':').map(Number);
    const whole = next.year && next.month && next.day && next.time;
    onChange(whole ? iso(momentOf({ year: Number(next.year), month: Number(next.month), day: Number(next.day), hour, minute }, 'jalali', timeZone)) : UNFINISHED);
  };
  const select = (part: 'day' | 'month' | 'year', options: Array<[number, string]>, partId?: string) => (
    <select
      id={partId} value={draft[part]} aria-label={`${label}: ${w(`editor.${part}`)}`} aria-invalid={invalid || undefined} aria-describedby={describedBy}
      className="h-11 min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-10"
      onChange={(e) => set({ [part]: e.target.value })}
    >
      <option value="">{w(`editor.${part}`)}</option>
      {options.map(([n, text]) => <option key={n} value={n}>{text}</option>)}
    </select>
  );
  const digits = (n: number): [number, string] => [n, toPersianDigits(String(n))];
  return (
    <div role="group" aria-labelledby={`${uid}-name`} className="grid min-w-0 flex-1 grid-cols-3 gap-1.5 sm:grid-cols-[4rem_1fr_5rem_6.5rem]" data-jalali-moment>
      <span id={`${uid}-name`} className="sr-only">{label}</span>
      {select('day', Array.from({ length: Number(draft.month) > 6 ? 30 : 31 }, (_, i) => digits(i + 1)), id)}
      {select('month', MONTHS.map((m) => [m, monthName(m)]))}
      {select('year', Array.from({ length: last - first + 1 }, (_, i) => digits(first + i)))}
      <Input
        type="time" dir="ltr" value={draft.time} aria-label={`${label}: ${w('editor.time')}`} aria-invalid={invalid || undefined} aria-describedby={describedBy}
        className="col-span-3 h-11 min-w-0 sm:col-span-1 sm:h-10" onChange={(e) => set({ time: e.target.value })}
      />
    </div>
  );
}
