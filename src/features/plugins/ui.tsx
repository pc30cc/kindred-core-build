/**
 * The pieces every plugin's page is built from, so ten plugins look and
 * behave as one: the state in one chip, a notice with its remedy, a value to
 * copy, a secret to paste, the facts of a connection and the question before
 * something is switched off or deleted.
 *
 * Panels, headings and chips are the call center's (features/calls/
 * callCenterUi.tsx): semantic colours only, so light, dark and every panel
 * theme are served without variants here.
 */
import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import {
  AlertTriangle, Ban, Check, Clock, Copy, Download, Eye, EyeOff, Info, ListChecks, Loader2, Lock, PauseCircle, Wrench,
  type LucideIcon,
} from 'lucide-react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusChip, type Tone } from '@/features/calls/callCenterUi';
import { useTranslation } from '@/i18n';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import type { PluginState } from '../../../shared/plugins/state';
import { useFocusReturn } from './useFocusReturn';

const STATE_LOOK: Record<PluginState, { tone: Tone; icon?: LucideIcon }> = {
  coming_soon: { tone: 'neutral', icon: Clock },
  unavailable: { tone: 'neutral', icon: Ban },
  maintenance: { tone: 'warning', icon: Wrench },
  locked: { tone: 'neutral', icon: Lock },
  available: { tone: 'info', icon: Download },
  setup: { tone: 'info', icon: ListChecks },
  active: { tone: 'success' },
  attention: { tone: 'warning', icon: AlertTriangle },
  paused: { tone: 'neutral', icon: PauseCircle },
  stopped: { tone: 'danger', icon: Lock },
};

/**
 * What the plugin is in this workspace, in one word. The colour is on the
 * mark; the word stays in the panel's ink, which reads in every theme.
 */
export function StateChip({ state, className }: { state: PluginState; className?: string }) {
  const { t } = useTranslation();
  const look = STATE_LOOK[state];
  // A state added after this panel was opened has no word here; that is no reason to lose the page.
  if (!look) return null;
  return (
    <StatusChip tone={look.tone} icon={look.icon} dot={!look.icon} className={className}>
      <span className="text-foreground">{t(`plugins.state.${state}`)}</span>
    </StatusChip>
  );
}

const NOTICE_LOOK: Record<'info' | 'warning' | 'danger' | 'success' | 'neutral', { box: string; icon: LucideIcon; tint: string }> = {
  info: { box: 'border-info/30 bg-info/5', icon: Info, tint: 'text-info' },
  success: { box: 'border-success/30 bg-success/5', icon: Check, tint: 'text-success' },
  warning: { box: 'border-warning/40 bg-warning/5', icon: AlertTriangle, tint: 'text-warning' },
  danger: { box: 'border-destructive/40 bg-destructive/5', icon: AlertTriangle, tint: 'text-destructive' },
  neutral: { box: 'border-border bg-muted/40', icon: Info, tint: 'text-muted-foreground' },
};

/** What is going on, and the button that answers it. */
export function Notice({ tone = 'info', icon, busy = false, title, children, action, className }: {
  tone?: keyof typeof NOTICE_LOOK;
  icon?: LucideIcon;
  /** Something is being worked on: the icon turns. */
  busy?: boolean;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const look = NOTICE_LOOK[tone];
  const Icon = busy ? Loader2 : icon ?? look.icon;
  return (
    <div
      role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'}
      data-plugin-notice={tone}
      className={cn('flex flex-wrap items-start gap-x-3 gap-y-3 rounded-xl border p-4', look.box, className)}
    >
      <Icon className={cn('h-5 w-5 shrink-0', children ? 'mt-0.5' : 'self-center', look.tint, busy && 'animate-spin')} aria-hidden />
      <div className={cn('min-w-0 flex-1 basis-56 space-y-1', !children && 'self-center')}>
        <p className="text-sm font-semibold leading-snug text-foreground">{title}</p>
        {children && <div className="space-y-1.5 text-sm leading-relaxed text-muted-foreground">{children}</div>}
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2 self-center">{action}</div>}
    </div>
  );
}

/** Puts a text on the clipboard; false when the browser refuses. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** A value someone has to enter somewhere else: shown whole, selected on focus, copied with one press. */
export function CopyField({ label, value, hint, className }: { label: string; value: string; hint?: ReactNode; className?: string }) {
  const { t } = useTranslation();
  const id = useId();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(value)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      toast.error(t('plugins.field.copyFailed'));
    }
  };
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          readOnly
          dir="ltr"
          data-latin-digits
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className="min-w-0 flex-1 bg-muted/40 font-mono text-xs"
        />
        <Button type="button" variant="outline" size="sm" className="h-10 shrink-0 gap-1.5" onClick={() => void copy()} aria-label={`${t('plugins.field.copy')}: ${label}`}>
          {copied ? <Check className="h-4 w-4 text-success" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
          {t(copied ? 'plugins.field.copied' : 'plugins.field.copy')}
        </Button>
        {/* Beside the button: what changes inside one that has a name of its own is not always read out. */}
        <span role="status" className="sr-only">{copied ? `${t('plugins.field.copied')}: ${label}` : ''}</span>
      </div>
      {hint && <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>}
    </div>
  );
}

/**
 * A field of a connect form. `secret` hides what was pasted behind a button
 * that shows it; codes and keys are left to right with Latin digits in every
 * language, and no password manager is asked to keep them.
 */
export function ConnectField({ label, value, onChange, hint, error, secret = false, optional = false, recommended = false, placeholder, inputMode, maxLength, disabled }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  error?: string | null;
  secret?: boolean;
  optional?: boolean;
  /** Not required, but the connection is worse off without it: said instead of "optional". */
  recommended?: boolean;
  placeholder?: string;
  inputMode?: 'text' | 'numeric';
  maxLength?: number;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [shown, setShown] = useState(false);
  const note = error || hint;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {label}
        {(optional || recommended) && (
          <span className="ms-1 font-normal text-muted-foreground">({t(recommended ? 'plugins.field.recommended' : 'plugins.field.optional')})</span>
        )}
      </Label>
      <div className="relative">
        <Input
          id={id}
          dir="ltr"
          data-latin-digits
          type={secret && !shown ? 'password' : 'text'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          inputMode={inputMode}
          maxLength={maxLength}
          disabled={disabled}
          // Chrome fills a saved password in where this only says "off".
          autoComplete={secret ? 'one-time-code' : 'off'}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? `${id}-note` : undefined}
          className={cn('font-mono text-sm', secret && 'pr-11')}
        />
        {secret && (
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            aria-label={`${t(shown ? 'plugins.field.hide' : 'plugins.field.show')}: ${label}`}
            // The field is always left to right, so its button is on the right.
            className="absolute right-0 top-0 flex h-full w-10 items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {shown ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
          </button>
        )}
      </div>
      {note && (
        <p id={`${id}-note`} role={error ? 'alert' : undefined} className={cn('text-xs leading-relaxed', error ? 'font-medium text-destructive' : 'text-muted-foreground')}>
          {note}
        </p>
      )}
    </div>
  );
}

export interface Fact {
  label: string;
  value: ReactNode;
  /** A handle, an address, a version or an id: left to right, Latin digits. */
  code?: boolean;
}

/** What is known about a connection, label by label. */
export function FactList({ facts, className }: { facts: readonly (Fact | null | false)[]; className?: string }) {
  const shown = facts.filter((fact): fact is Fact => !!fact);
  if (!shown.length) return null;
  return (
    <dl className={cn('grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2', className)}>
      {shown.map((fact) => (
        <div key={fact.label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{fact.label}</dt>
          <dd className="mt-0.5 min-w-0 break-words font-medium text-foreground">
            {fact.code ? <span dir="ltr" data-latin-digits>{fact.value}</span> : fact.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The button that ends a connection or removes a plugin: one look on every page. */
export function EndingButton({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button type="button" variant="outline" className={cn('border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive', className)} {...props} />;
}

/**
 * The question before something stops or is deleted. Stays open, with its
 * button busy, until the work is done; `onConfirm` decides what is next.
 */
export function ConfirmDialog({ open, onOpenChange, title, description, children, confirmLabel, cancelLabel, destructive = false, busy = false, onConfirm }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** What exactly happens, point by point. */
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
}) {
  const { dir } = useTranslation();
  const focusReturn = useFocusReturn();
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent dir={dir} className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-xl" {...focusReturn}>
        <AlertDialogHeader className="text-start">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="leading-relaxed">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter className="gap-2 sm:space-x-0">
          <AlertDialogCancel disabled={busy} className="mt-0">{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className={cn(destructive && 'bg-destructive text-destructive-foreground hover:bg-destructive/90')}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {busy && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden />}
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
