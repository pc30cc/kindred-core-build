/**
 * Short relative times for the notes and the timeline, in the panel's
 * language ("5m ago", "۵ دقیقه پیش", "Mon", "Mar 14"), plus a human-friendly
 * tooltip ("Apr 19, 2026, 14:32").
 */
import { resolveDateLocale } from '@/lib/date';

export function formatRelativeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 86400 * 2) {
    const rtf = new Intl.RelativeTimeFormat(resolveDateLocale() as string, { numeric: 'auto', style: 'narrow' });
    if (diff < 45) return rtf.format(0, 'second');
    if (diff < 3600) return rtf.format(-Math.max(1, Math.floor(diff / 60)), 'minute');
    if (diff < 86400) return rtf.format(-Math.floor(diff / 3600), 'hour');
    return rtf.format(-1, 'day');
  }
  if (diff < 86400 * 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
  if (diff < 86400 * 365) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatAbsoluteTooltip(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}
