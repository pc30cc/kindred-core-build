/** One field of a form being edited: its row (name, order, removal) and, while open, everything it can be set to. */
import { useId, useRef, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { toPersianDigits } from '@/lib/persian-digits';
import { isolateBidi } from '@/lib/bidi';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  FORM_AGREEMENT_PURPOSES, FORM_DATE_RANGES, FORM_FIELD_STATES, FORM_LIMITS, fieldHasOptions, fieldHasPlaceholder, fieldSaveTarget, sensitiveKind,
  type FormField, type FormPlacement,
} from '../../../shared/widgetForms';
import { moved, newOption, type DraftProblem } from './formDraft';
import { FIELD_ICONS } from './fieldIcons';
import { formWord, problemWords } from './words';

/** 44 px where fingers press it. */
const ICON_BUTTON = 'h-11 w-11 shrink-0 sm:h-8 sm:w-8';

export interface FieldSettingsProps {
  field: FormField;
  index: number;
  count: number;
  placement: FormPlacement;
  open: boolean;
  readOnly: boolean;
  /** The ones to show now (all of them once Save was pressed). */
  problems: readonly DraftProblem[];
  /** Another field is already saved where this one could be. */
  saveTaken: boolean;
  /** Why it is not asked now, or how it is. */
  note: string | null;
  /** The drag handle, where the list can be ordered. */
  handle: ReactNode;
  onToggle: () => void;
  onChange: (next: FormField) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}

export function FieldSettings({
  field, index, count, placement, open, readOnly, problems, saveTaken, note, handle, onToggle, onChange, onMove, onRemove,
}: FieldSettingsProps) {
  const { t, locale } = useTranslation();
  const id = useId();
  const optionsRef = useRef<HTMLOListElement>(null);
  const w = (key: string, params?: Record<string, string | number>) => formWord(t, key, params);
  // Attributes are not converted by the Persian digits layer.
  const num = (n: number) => (locale === 'fa' ? toPersianDigits(String(n)) : n);
  const n = num(index + 1);
  const Icon = FIELD_ICONS[field.type];
  const type = w(`types.${field.type}`);
  const set = (patch: Partial<FormField>) => onChange({ ...field, ...patch });
  const problemAt = (at: string) => {
    const found = problems.find((p) => (p.at ?? 'label') === at);
    return found ? problemWords(t, found.problem) : null;
  };

  /** A labelled control with its error, else its hint, tied to it. */
  const row = (key: string, label: string, hint: string | null, at: string, control: (props: { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string }) => ReactNode) => {
    const error = problemAt(at);
    const own = `${id}-${key}`;
    return (
      <div className="space-y-1">
        <Label htmlFor={own} className="text-xs font-medium">{label}</Label>
        {control({ id: own, ...(error ? { 'aria-invalid': true as const } : {}), ...(error || hint ? { 'aria-describedby': `${own}-says` } : {}) })}
        {(error || hint) && <p id={`${own}-says`} className={cn('text-[11px] leading-relaxed', error ? 'text-destructive' : 'text-muted-foreground')}>{error ?? hint}</p>}
      </div>
    );
  };
  const text = (key: 'help' | 'placeholder', max: number) => row(key, w(`field.${key}`), null, key, (props) => (
    <Input {...props} dir="auto" maxLength={max} disabled={readOnly} value={field[key] ?? ''} onChange={(e) => set({ [key]: e.target.value })} />
  ));
  const toggle = (key: string, label: string, hint: string, checked: boolean, disabled: boolean, onChecked: (v: boolean) => void, error: string | null = null) => (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={`${id}-${key}`} className="text-xs font-medium">{label}</Label>
        <p id={`${id}-${key}-says`} className={cn('text-[11px] leading-relaxed', error ? 'text-destructive' : 'text-muted-foreground')}>{error ?? hint}</p>
      </div>
      <Switch id={`${id}-${key}`} aria-describedby={`${id}-${key}-says`} checked={checked} disabled={readOnly || disabled} onCheckedChange={onChecked} />
    </div>
  );

  const target = fieldSaveTarget(field.type);
  const marketing = field.purpose === 'marketing';
  const options = field.options ?? [];
  const moveOption = (from: number, to: number) => {
    const option = options[from];
    set({ options: moved(options, from, to) });
    // The pressed button is disabled at an end: the other one keeps the focus.
    requestAnimationFrame(() => {
      const row = optionsRef.current?.querySelector(`[data-option="${option.id}"]`);
      if (!row?.querySelector('[data-option-move]:focus:not(:disabled)')) row?.querySelector<HTMLButtonElement>('[data-option-move]:not(:disabled)')?.focus();
    });
  };

  return (
    <>
      <div className="flex items-center gap-1">
        {handle}
        <button
          type="button"
          data-field-toggle
          aria-expanded={open}
          aria-controls={`${id}-body`}
          aria-label={`${w('editor.fieldName', { n, name: isolateBidi(field.label.trim() || type) })}. ${w('editor.open', { n })}`}
          onClick={onToggle}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
        >
          <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 flex-1">
            <span dir="auto" className="block truncate text-sm font-medium">{field.label.trim() || type}</span>
            <span className={cn('block truncate text-[11px] text-muted-foreground', !field.label.trim() && 'sm:hidden')}>
              {/* On a phone the mark has no room of its own. */}
              <span className="sm:hidden">{w(`states.${field.state}`)}{field.label.trim() && ' · '}</span>
              {field.label.trim() && type}
            </span>
          </span>
          <Badge variant={field.state === 'required' ? 'default' : 'secondary'} className="hidden shrink-0 text-[10px] sm:inline-flex">{w(`states.${field.state}`)}</Badge>
          <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')} aria-hidden />
        </button>
        {!readOnly && (
          <>
            <Button type="button" variant="ghost" size="icon" className={ICON_BUTTON} data-field-move="up" disabled={index === 0} aria-label={w('editor.moveUp', { n })} onClick={() => onMove(index - 1)}>
              <ArrowUp className="h-4 w-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className={ICON_BUTTON} data-field-move="down" disabled={index === count - 1} aria-label={w('editor.moveDown', { n })} onClick={() => onMove(index + 1)}>
              <ArrowDown className="h-4 w-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className={ICON_BUTTON} data-field-remove aria-label={w('editor.removeField', { n })} onClick={onRemove}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </>
        )}
      </div>
      {!open && problems.length > 0 && <p className="text-[11px] text-destructive">{problemWords(t, problems[0].problem)}</p>}

      <div id={`${id}-body`} hidden={!open} className="space-y-3 border-t border-border/60 pt-3">
        {row('label', w(field.type === 'agreement' ? 'field.agreementLabel' : 'field.label'), null, 'label', (props) => (field.type === 'agreement'
          ? <Textarea {...props} data-field-label dir="auto" rows={2} maxLength={FORM_LIMITS.agreement} disabled={readOnly} value={field.label} onChange={(e) => set({ label: e.target.value })} />
          : <Input {...props} data-field-label dir="auto" maxLength={FORM_LIMITS.label} disabled={readOnly} value={field.label} onChange={(e) => set({ label: e.target.value })} />
        ))}

        {fieldHasOptions(field.type) && (
          <fieldset className="m-0 min-w-0 space-y-2 border-0 p-0">
            <legend className="text-xs font-medium">{w('field.options')}</legend>
            <ol ref={optionsRef} className="space-y-1.5">
              {options.map((option, i) => {
                const at = num(i + 1);
                const error = problemAt(`options.${i}`);
                return (
                  <li key={option.id} data-option={option.id} className="space-y-0.5">
                    <div className="flex items-center gap-1">
                      <Input
                        aria-label={w('field.option', { n: at })}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? `${id}-${option.id}` : undefined}
                        dir="auto"
                        maxLength={FORM_LIMITS.option}
                        disabled={readOnly}
                        value={option.label}
                        onChange={(e) => set({ options: options.map((o) => (o.id === option.id ? { ...o, label: e.target.value } : o)) })}
                      />
                      {!readOnly && (
                        <>
                          <Button type="button" variant="ghost" size="icon" className={ICON_BUTTON} data-option-move="up" disabled={i === 0} aria-label={w('field.optionUp', { n: at })} onClick={() => moveOption(i, i - 1)}><ArrowUp className="h-4 w-4" /></Button>
                          <Button type="button" variant="ghost" size="icon" className={ICON_BUTTON} data-option-move="down" disabled={i === options.length - 1} aria-label={w('field.optionDown', { n: at })} onClick={() => moveOption(i, i + 1)}><ArrowDown className="h-4 w-4" /></Button>
                          <Button type="button" variant="ghost" size="icon" className={ICON_BUTTON} aria-label={w('field.removeOption', { n: at })} onClick={() => set({ options: options.filter((o) => o.id !== option.id) })}><Trash2 className="h-4 w-4" /></Button>
                        </>
                      )}
                    </div>
                    {error && <p id={`${id}-${option.id}`} className="text-[11px] text-destructive">{error}</p>}
                  </li>
                );
              })}
            </ol>
            {problemAt('options') && <p className="text-[11px] text-destructive">{problemAt('options')}</p>}
            {!readOnly && options.length < FORM_LIMITS.options && (
              <Button
                type="button" variant="outline" size="sm" className="h-11 sm:h-8"
                onClick={() => {
                  const option = newOption(options);
                  set({ options: [...options, option] });
                  requestAnimationFrame(() => optionsRef.current?.querySelector<HTMLInputElement>(`[data-option="${option.id}"] input`)?.focus());
                }}
              >
                <Plus className="me-1 h-3.5 w-3.5" aria-hidden />{w('field.addOption')}
              </Button>
            )}
          </fieldset>
        )}

        {row('state', w('field.state'), field.state === 'hidden' ? w('stateHints.hidden') : marketing ? w('stateHints.marketing') : null, 'state', (props) => (
          <Select value={field.state} disabled={readOnly} onValueChange={(v) => set({ state: v as FormField['state'] })}>
            <SelectTrigger {...props}><SelectValue /></SelectTrigger>
            <SelectContent>
              {FORM_FIELD_STATES.map((state) => <SelectItem key={state} value={state} disabled={marketing && state === 'required'}>{w(`states.${state}`)}</SelectItem>)}
            </SelectContent>
          </Select>
        ))}

        {field.type === 'agreement' && (
          <>
            {row('purpose', w('field.purpose'), null, 'purpose', (props) => (
              <Select
                value={field.purpose ?? 'terms'} disabled={readOnly}
                // Agreeing to marketing is never a condition.
                onValueChange={(v) => set({ purpose: v as FormField['purpose'], ...(v === 'marketing' && field.state === 'required' ? { state: 'optional' as const } : {}) })}
              >
                <SelectTrigger {...props}><SelectValue /></SelectTrigger>
                <SelectContent>{FORM_AGREEMENT_PURPOSES.map((purpose) => <SelectItem key={purpose} value={purpose}>{w(`purposes.${purpose}`)}</SelectItem>)}</SelectContent>
              </Select>
            ))}
            {row('url', w('field.url'), w('field.urlHint'), 'url', (props) => (
              <Input {...props} type="url" inputMode="url" dir="ltr" className="text-start" placeholder="https://" disabled={readOnly} value={field.url ?? ''} onChange={(e) => set({ url: e.target.value })} />
            ))}
          </>
        )}

        {field.type === 'date' && row('range', w('field.range'), null, 'range', (props) => (
          <Select value={field.range ?? 'any'} disabled={readOnly} onValueChange={(v) => set({ range: v as FormField['range'] })}>
            <SelectTrigger {...props}><SelectValue /></SelectTrigger>
            <SelectContent>{FORM_DATE_RANGES.map((range) => <SelectItem key={range} value={range}>{w(`ranges.${range}`)}</SelectItem>)}</SelectContent>
          </Select>
        ))}

        {text('help', FORM_LIMITS.help)}
        <SensitiveNote text={field.help} />
        {fieldHasPlaceholder(field.type) && text('placeholder', FORM_LIMITS.placeholder)}

        {target && toggle(
          'save', w(`field.saveTo.${target}`),
          saveTaken && !field.saveTo ? w('field.saveToTaken') : w(target === 'department' ? 'field.saveToDepartmentHint' : 'field.saveToHint'),
          !!field.saveTo, saveTaken && !field.saveTo, (v) => set({ saveTo: v ? target : undefined, ...(v ? { editable: undefined } : {}) }), problemAt('saveTo'),
        )}
        {/* What is saved elsewhere, agreed to or a file stays as it was sent, and only a form in a chat stays in sight (shared/widgetForms.ts). */}
        {placement === 'chat' && field.type !== 'agreement' && field.type !== 'attachment' && !field.saveTo && toggle(
          'editable', w('field.editable'), w('field.editableHint', { hours: FORM_LIMITS.editHours }), field.editable === true, false, (v) => set({ editable: v || undefined }),
        )}

        {note && <p data-field-note className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">{note}</p>}
        {problemAt('type') && <p className="text-[11px] text-destructive">{problemAt('type')}</p>}
      </div>
    </>
  );
}

/** A text that is no question may name a password ("Never write yours here"): said, never refused. */
export function SensitiveNote({ text }: { text: string | undefined }) {
  const { t } = useTranslation();
  if (!text || !sensitiveKind(text)) return null;
  return <p role="status" data-sensitive-note className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">{formWord(t, 'notes.sensitive')}</p>;
}
