/**
 * The flow something starts: a topic, a home card, a smart action, a question
 * of the AI's Q&A. One that is not live stays chosen and says what visitors
 * get meanwhile.
 */
import { useId } from 'react';
import { useTranslation } from '@/i18n';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { FlowOffer } from './flowOffer';
import { flowWord } from './words';

export function FlowSelect({ offer, value, disabled, optional, error, notLive, className, onPick }: {
  offer: FlowOffer;
  /** '' = none chosen. */
  value: string;
  disabled?: boolean;
  /** "No flow" is a choice: a conversation starts, or what this says. */
  optional?: boolean | string;
  error?: string | null;
  /** What visitors get while the chosen one is not live, where it is more than an ordinary conversation. */
  notLive?: string;
  className?: string;
  onPick: (id: string) => void;
}) {
  const { t, locale } = useTranslation();
  const w = (key: string, params?: Record<string, string>) => flowWord(t, locale, `select.${key}`, params);
  const id = useId();
  const { flows, planned } = offer;
  const chosen = flows?.find((f) => f.id === value);
  const note = !flows ? null
    : !value ? (flows.length ? null : w('empty'))
      : !planned ? w('locked') : chosen?.status === 'live' ? null : notLive ?? w('notLive');
  return (
    <div className={cn('min-w-0 space-y-1', className)} data-flow-select>
      <Label htmlFor={id} className="text-xs font-medium">{w('label')}</Label>
      <Select value={value || (optional ? 'none' : '')} disabled={disabled || !flows} onValueChange={(next) => { if (next) onPick(next === 'none' ? '' : next); }}>
        <SelectTrigger id={id} className="h-11 text-xs sm:h-9" aria-invalid={!!error || undefined} aria-describedby={error || note ? `${id}-says` : undefined}><SelectValue placeholder={w('pick')} /></SelectTrigger>
        <SelectContent>
          {optional && <SelectItem value="none">{optional === true ? w('none') : optional}</SelectItem>}
          {(planned ? flows ?? [] : chosen ? [chosen] : []).map((flow) => (
            <SelectItem key={flow.id} value={flow.id}><span dir="auto">{flow.status === 'live' ? flow.name : w(flow.status, { name: flow.name })}</span></SelectItem>
          ))}
          {value && !chosen && <SelectItem value={value}>{flows ? w('gone') : '…'}</SelectItem>}
        </SelectContent>
      </Select>
      {(error || note) && <p id={`${id}-says`} className={cn('text-[11px] leading-relaxed', error ? 'text-destructive' : 'text-muted-foreground')}>{error || note}</p>}
    </div>
  );
}
