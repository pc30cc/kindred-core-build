/**
 * CSV export helpers for the operator activity report (owner/admin only). The
 * headings, roles and states are the panel's language (`t`); dates and
 * numbers stay as a spreadsheet reads them.
 */
import type { TranslationKey } from '@/i18n';
import { downloadCsv } from '@/lib/csvDownload';
import { onlineTimeTracked, type OperatorActivityRow, type OperatorActivityStats } from '@/lib/operator-activity-api';

type Translate = (key: TranslationKey) => string;
type Cell = string | number | null;

const name = (o: OperatorActivityRow) => o.profile?.full_name || o.profile?.email || o.user_id;

/** The word for a stored value (a role, a state); one without a word stays as it is stored. */
function word(t: Translate, group: string, value: string | null | undefined): string {
  if (!value) return '';
  const key = `${group}.${value}`;
  const text = t(key as TranslationKey);
  return text && text !== key ? text : value;
}

/**
 * The summary columns. The online-time ones only when the server records
 * online time (R-25): otherwise they would be zeros that look measured.
 */
function summaryHead(tracked: boolean, t: Translate): string[] {
  return [
    t('operatorActivity.csv.operator'), t('operatorActivity.csv.email'), t('operatorActivity.csv.role'),
    t('operatorActivity.csv.availability'), t('operatorActivity.csv.presence'),
    ...(tracked
      ? [
        t('operatorActivity.csv.onlineMinutes'), t('operatorActivity.csv.onlineHours'), t('operatorActivity.csv.presentMinutes'),
        t('operatorActivity.csv.activeDays'), t('operatorActivity.csv.avgMinutes'),
      ]
      : []),
    t('operatorActivity.csv.replies'), t('operatorActivity.csv.assigned'), t('operatorActivity.csv.resolved'),
    t('operatorActivity.csv.autoClosed'), t('operatorActivity.csv.visitorClosed'),
    ...(tracked ? [t('operatorActivity.csv.lastSeen')] : []),
  ];
}

function summaryRow(o: OperatorActivityRow, tracked: boolean, t: Translate): Cell[] {
  return [
    name(o), o.profile?.email || '', word(t, 'invitations.roles', o.role),
    word(t, 'operatorActivity.state', o.current_state), word(t, 'presenceState', o.presence_state),
    ...(tracked
      ? [o.online_minutes, (o.online_minutes / 60).toFixed(2), o.present_minutes, o.active_days, o.avg_minutes_per_active_day]
      : []),
    // An older server does not split the automatic closes and the visitors' ends out: 0.
    o.replies_sent, o.conversations_assigned, o.conversations_resolved, o.conversations_auto_closed ?? 0, o.conversations_closed_by_visitor ?? 0,
    ...(tracked ? [o.last_seen || ''] : []),
  ];
}

/** The summary report's rows (exported for tests). */
export function summaryRows(data: OperatorActivityStats, t: Translate): Cell[][] {
  const tracked = onlineTimeTracked(data);
  return [summaryHead(tracked, t), ...data.operators.map((o) => summaryRow(o, tracked, t))];
}

/** What the file is, above its rows. */
function preamble(title: string, data: OperatorActivityStats, t: Translate): Cell[][] {
  return [
    [t('operatorActivity.csv.report'), title],
    [t('operatorActivity.csv.since'), data.since],
    [t('operatorActivity.csv.days'), data.days],
    [t('operatorActivity.csv.generatedAt'), new Date().toISOString()],
    [],
  ];
}

export function exportSummaryCsv(data: OperatorActivityStats, t: Translate) {
  const rows = [...preamble(t('operatorActivity.csv.title'), data, t), ...summaryRows(data, t)];
  downloadCsv(`operator-activity-${data.days}d-${new Date().toISOString().slice(0, 10)}.csv`, rows);
}

/**
 * Summary + one row per operator per day. The per-day breakdown is online
 * time only: the page offers this file only when the server records it.
 */
export function exportDetailedCsv(data: OperatorActivityStats, t: Translate) {
  const rows: Cell[][] = [
    ...preamble(t('operatorActivity.csv.titleDetailed'), data, t),
    ...summaryRows(data, t),
    [],
    [
      t('operatorActivity.csv.operator'), t('operatorActivity.csv.email'), t('operatorActivity.csv.date'),
      t('operatorActivity.csv.onlineMinutes'), t('operatorActivity.csv.onlineHours'),
    ],
  ];
  for (const o of data.operators) {
    for (const date of Object.keys(o.daily).sort()) {
      const m = o.daily[date];
      rows.push([name(o), o.profile?.email || '', date, m, (m / 60).toFixed(2)]);
    }
  }
  downloadCsv(`operator-activity-detailed-${data.days}d-${new Date().toISOString().slice(0, 10)}.csv`, rows);
}

/** Per-operator export with the daily breakdown. */
export function exportOperatorCsv(o: OperatorActivityRow, data: OperatorActivityStats, t: Translate) {
  const tracked = onlineTimeTracked(data);
  const rows: Cell[][] = [
    ...preamble(name(o), data, t),
    summaryHead(tracked, t),
    summaryRow(o, tracked, t),
    ...(tracked
      ? [
        [],
        [t('operatorActivity.csv.date'), t('operatorActivity.csv.onlineMinutes'), t('operatorActivity.csv.onlineHours')],
        ...Object.keys(o.daily).sort().map((d) => [d, o.daily[d], (o.daily[d] / 60).toFixed(2)]),
      ]
      : []),
  ];
  const slug = name(o).replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40);
  downloadCsv(`operator-${slug}-${data.days}d.csv`, rows);
}
