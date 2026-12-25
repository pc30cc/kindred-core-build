/**
 * The building blocks Super Admin's pages share, so they read as one
 * product: a page header, figure tiles, panels, tabs, summary cards that are
 * also filters, sections, label/value fields, status pills, key figures and
 * a confirm dialog.
 *
 * Tables: give a `<Table>` the class `admin-table-cards` and each cell a
 * `data-label` (its column's name) and on a phone every row becomes a card
 * of label/value lines (index.css). A cell with `data-primary` is the row's
 * title line (shown first), one with `data-card-hidden` is left out of the
 * card (a desktop-only chevron) and a cell without a label shows its
 * content alone.
 */
import type * as React from 'react';
import { useEffect, useRef, type ElementType, type ReactNode } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { WorkspaceMark } from '@/components/ui/workspace-mark';
import { Copy, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';

const SUMMARY_TONE: Record<Tone, { icon: string; bar: string; ring: string }> = {
  info: { icon: 'bg-primary/10 text-primary', bar: 'bg-primary', ring: 'ring-primary' },
  success: { icon: 'bg-success/10 text-success', bar: 'bg-success', ring: 'ring-success' },
  warning: { icon: 'bg-warning/15 text-warning', bar: 'bg-warning', ring: 'ring-warning' },
  danger: { icon: 'bg-destructive/10 text-destructive', bar: 'bg-destructive', ring: 'ring-destructive' },
  neutral: { icon: 'bg-muted text-muted-foreground', bar: 'bg-muted-foreground/60', ring: 'ring-foreground/40' },
};

/** A count that is also a filter: click to show only those users. */
export function SummaryCard({
  label, icon: Icon, tone, value, share, selected, onSelect,
}: {
  label: string;
  icon: ElementType;
  tone: Tone;
  /** `null`: it could not be read, which is no zero. */
  value: number | null | undefined;
  share: number | null;
  selected: boolean;
  onSelect: () => void;
}) {
  const c = SUMMARY_TONE[tone];
  const pct = share == null ? null : Math.round(share * 100);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'group/card relative flex flex-col gap-3 overflow-hidden rounded-xl border bg-card p-4 text-start shadow-sm transition-all',
        'hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected && cn('ring-2', c.ring, 'border-transparent'),
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">{label}</span>
        <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', c.icon)}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <div className="flex items-end justify-between gap-2">
        {value === undefined
          ? <Skeleton className="h-7 w-16" />
          : <span className="text-2xl font-bold tabular-nums tracking-tight">{value === null ? '—' : value.toLocaleString()}</span>}
        {pct != null && <span className="text-xs font-medium tabular-nums text-muted-foreground">{pct}%</span>}
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full transition-all duration-500', c.bar)} style={{ width: `${pct ?? 100}%` }} />
      </div>
    </button>
  );
}

/** A workspace's logo on the corner of a user's photo (only when it has one). */
export function WorkspaceBadge({ logoUrl, className }: { logoUrl: string; className?: string }) {
  return (
    <WorkspaceMark
      logoUrl={logoUrl}
      className={cn('absolute -bottom-0.5 -end-0.5 overflow-hidden rounded-md bg-background ring-2 ring-background', className)}
      imageClassName="h-full w-full object-cover"
    />
  );
}

export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';
const TONE_CLASS: Record<Tone, string> = {
  success: 'border-success/30 bg-success/10 text-success',
  warning: 'border-warning/40 bg-warning/10 text-warning',
  danger: 'border-destructive/30 bg-destructive/10 text-destructive',
  info: 'border-primary/30 bg-primary/10 text-primary',
  neutral: 'border-border bg-muted text-muted-foreground',
};

export function StatusPill({ tone, icon: Icon, children }: { tone: Tone; icon?: ElementType; children: ReactNode }) {
  return (
    <span className={cn('inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-xs font-medium', TONE_CLASS[tone])}>
      {Icon && <Icon className="h-3 w-3" />}
      {children}
    </span>
  );
}

export function Section({
  icon: Icon, title, description, action, className, children,
}: {
  icon: ElementType;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={className}>
      <div className="flex items-start justify-between gap-3 px-5 pt-5">
        <div className="flex min-w-0 items-start gap-2.5">
          <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold">{title}</h3>
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
        </div>
        {action}
      </div>
      {/* A list of fields ends without a divider under its last row. */}
      <CardContent className="px-5 pb-5 pt-4"><div className="has-[>dl]:overflow-hidden [&>dl]:-mb-px">{children}</div></CardContent>
    </Card>
  );
}

export function Field({
  icon: Icon, label, value, onCopy, ltr, mono,
}: {
  icon?: ElementType;
  label: string;
  value: string | null | undefined;
  onCopy?: () => void;
  ltr?: boolean;
  mono?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0 border-b py-2.5">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {Icon && <Icon className="h-3 w-3" />}
        {label}
      </dt>
      <dd className="mt-0.5 flex min-w-0 items-center gap-1.5 text-sm font-medium">
        <span className={cn('truncate', mono && 'font-mono text-xs', !value && 'font-normal text-muted-foreground')} dir={ltr && value ? 'ltr' : undefined} data-latin-digits={ltr && value ? '' : undefined}>
          {value || '—'}
        </span>
        {onCopy && value && (
          <button
            type="button"
            onClick={onCopy}
            aria-label={t('admin.users.copy')}
            title={t('admin.users.copy')}
            className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Copy className="h-3 w-3" />
          </button>
        )}
      </dd>
    </div>
  );
}

export function SettingRow({ label, hint, value, action }: { label: string; hint?: string; value: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="flex items-center gap-2">
        {value}
        {action}
      </div>
    </div>
  );
}

export function HeaderFigure({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0 px-5 py-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="mt-1 truncate text-sm font-medium">{value}</div>
    </div>
  );
}

export function PlanFigure({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0 bg-card px-4 py-3">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <div className="mt-1 truncate text-sm">{value}</div>
    </div>
  );
}

export function ConfirmDialog({
  open, onOpenChange, title, description, warnings = [], checking = false, destructive, onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** What is missing or would go wrong, each on its own line under the description. */
  warnings?: string[];
  /** Whether there is something to warn of is still being read: the answer waits for it. */
  checking?: boolean;
  destructive?: boolean;
  onConfirm: () => void;
}) {
  const { t, dir } = useTranslation();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent dir={dir} className={dir === 'rtl' ? 'text-right' : undefined}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {warnings.length > 0 && (
          <ul className="space-y-1 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        )}
        <AlertDialogFooter className={dir === 'rtl' ? 'sm:flex-row-reverse sm:justify-start' : undefined}>
          <AlertDialogCancel>{t('admin.users.cancelAction')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={onConfirm}
            disabled={checking}
            className={destructive ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : undefined}
          >
            {checking && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {t('admin.users.confirmAction')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}


// ─── Page frame ────────────────────────────────────────────────────────────

/** The title of a Super Admin page: its icon, name, one line on what it is for, and its actions. */
export function AdminPageHeader({
  icon: Icon, title, description, meta, actions,
}: {
  icon: ElementType;
  title: ReactNode;
  description?: ReactNode;
  /** Beside the title: a status pill, a count. */
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-primary to-primary/70 text-primary-foreground shadow-sm shadow-primary/30">
          <Icon className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{title}</h1>
            {meta}
          </div>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export type TileTone = Tone | 'violet' | 'sky';
const TILE_TONE: Record<TileTone, string> = {
  info: 'bg-primary/10 text-primary',
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/15 text-warning',
  danger: 'bg-destructive/10 text-destructive',
  neutral: 'bg-muted text-muted-foreground',
  violet: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  sky: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
};

/** One figure: what it is, its value, an icon in its colour and an optional line under it. */
export function StatTile({
  icon: Icon, label, value, hint, tone = 'info', loading, className, testId,
}: {
  icon: ElementType;
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: TileTone;
  loading?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5 rounded-xl border bg-card p-3.5 shadow-sm sm:p-4', className)} data-testid={testId}>
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 text-xs font-medium text-muted-foreground">{label}</span>
        <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', TILE_TONE[tone])}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      {loading
        ? <Skeleton className="h-7 w-24" />
        : <div className="min-w-0 text-lg font-bold leading-tight tabular-nums tracking-tight [overflow-wrap:anywhere] sm:text-xl">{value}</div>}
      {hint && <div className="min-w-0 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** A card with a titled head (icon in its colour, title, description, action) and its content. */
export function AdminPanel({
  icon: Icon, tone = 'info', title, description, action, footer, flush, className, children, testId,
}: {
  icon: ElementType;
  tone?: TileTone;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  footer?: ReactNode;
  /** Content runs edge to edge (a table, a list). */
  flush?: boolean;
  className?: string;
  children?: ReactNode;
  testId?: string;
}) {
  return (
    <Card className={cn('flex min-w-0 flex-col overflow-hidden shadow-sm', className)} data-testid={testId}>
      <div className="flex flex-wrap items-start justify-between gap-3 p-4 pb-3 sm:p-5 sm:pb-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', TILE_TONE[tone])}><Icon className="h-4 w-4" /></span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold leading-tight">{title}</h2>
            {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
          </div>
        </div>
        {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
      </div>
      <div className={cn('flex-1', flush ? 'border-t' : 'px-4 pb-4 sm:px-5 sm:pb-5')}>{children}</div>
      {footer && <div className="border-t bg-muted/30 px-4 py-3 sm:px-5">{footer}</div>}
    </Card>
  );
}

/**
 * Tabs that look like the rest of Super Admin: a bar of pills that scrolls
 * sideways on a phone, with the open tab scrolled into sight (a link to a
 * later tab opens with that tab visible).
 */
export function AdminTabsList({ className, ...props }: React.ComponentPropsWithoutRef<typeof TabsList>) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<Element | null>(null);
  useEffect(() => {
    const list = ref.current;
    const active = list?.querySelector('[role="tab"][data-state="active"]');
    if (!list || !active || active === shown.current) return;
    shown.current = active;
    if (list.scrollWidth <= list.clientWidth) return;
    const a = active.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (a.left >= l.left && a.right <= l.right) return;
    // Sideways only: the page itself never moves.
    list.scrollBy({ left: a.left + a.width / 2 - (l.left + l.width / 2) });
  });
  return (
    <TabsList
      ref={ref}
      className={cn('h-auto w-full justify-start gap-1 overflow-x-auto rounded-xl border bg-card p-1 shadow-sm sm:w-auto sm:max-w-full', className)}
      {...props}
    />
  );
}

export function AdminTabsTrigger({ className, ...props }: React.ComponentPropsWithoutRef<typeof TabsTrigger>) {
  return (
    <TabsTrigger
      className={cn(
        'shrink-0 gap-2 rounded-lg px-3 py-2 text-muted-foreground hover:text-foreground',
        'data-[state=active]:bg-primary/10 data-[state=active]:text-primary data-[state=active]:shadow-none',
        className,
      )}
      {...props}
    />
  );
}

/** The search box of a list's toolbar. */
export function ToolbarSearch({ icon: Icon, className, ...props }: { icon: ElementType } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className={cn('relative min-w-0 flex-1 sm:min-w-[220px]', className)}>
      <Icon className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input className="ps-9" {...props} />
    </div>
  );
}
