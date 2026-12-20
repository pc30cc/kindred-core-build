/**
 * The building blocks Super Admin's Users and Workspaces pages share, so the
 * two read as one product: summary cards that are also filters, sections,
 * label/value fields, status pills, key figures and a confirm dialog.
 */
import type { ElementType, ReactNode } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { WorkspaceMark } from '@/components/ui/workspace-mark';
import { Copy } from 'lucide-react';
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
  value: number | undefined;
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
          : <span className="text-2xl font-bold tabular-nums tracking-tight">{value.toLocaleString()}</span>}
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
  open, onOpenChange, title, description, destructive, onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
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
        <AlertDialogFooter className={dir === 'rtl' ? 'sm:flex-row-reverse sm:justify-start' : undefined}>
          <AlertDialogCancel>{t('admin.users.cancelAction')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={onConfirm}
            className={destructive ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : undefined}
          >
            {t('admin.users.confirmAction')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

