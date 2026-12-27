/** One step in the list of FlowEditor: its line, always there, and what it says and where it leads once opened. */
import { useId } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, CircleAlert, Trash2, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { FLOW_CHOICE_STYLES, FLOW_LIMITS, type FlowReferences, type FlowStep, type FlowStepType } from '../../../shared/widgetFlows';
import { stepName } from './flowDraft';
import { STEP_ICONS } from './stepIcons';
import { CardsEditor, ChoicesEditor, Said, TargetSelect } from './stepParts';
import { CHOICE_WORDS, problemAt, type StepContext } from './stepPlaces';

/** These say nothing by themselves: the text around them may be left out. */
const TEXT_OPTIONAL: readonly FlowStepType[] = ['cards', 'form', 'ticket', 'handoff'];

export function StepCard({ context, step, index, first, open, warned, types, forms, onToggle, onChange, onType, onMove, onRemove }: {
  context: StepContext;
  step: FlowStep;
  index: number;
  /** The visitor starts here. */
  first: boolean;
  open: boolean;
  /** Something about it is worth a look. */
  warned: boolean;
  /** The kinds the plan has, and this one's own. */
  types: readonly FlowStepType[];
  forms: (FlowReferences['forms'][number] & { name: string })[] | undefined;
  onToggle: () => void;
  onChange: (step: FlowStep) => void;
  onType: (type: FlowStepType) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const { doc, w, readOnly, issues, departments } = context;
  const id = useId();
  const n = index + 1;
  const Icon = STEP_ICONS[step.type];
  const kind = w(`types.${step.type}`);
  const optional = TEXT_OPTIONAL.includes(step.type);
  const textWrong = problemAt(context, 'text');
  const typeWrong = problemAt(context, 'type');
  const formWrong = problemAt(context, 'form');
  const teamsWrong = problemAt(context, 'departments');
  const teamWrong = problemAt(context, 'department');

  const teamRows = step.type === 'department'
    // One that is gone, or that visitors cannot choose now, stays there to be unticked.
    ? [...(departments ?? []), ...step.departments.filter((d) => departments && !departments.some((one) => one.id === d)).map((d) => ({ id: d, label: w('step.departmentGone') }))]
    : [];

  return (
    <li
      data-flow-step-card={step.id} data-step-type={step.type}
      className={cn('rounded-lg border bg-card', issues.length ? 'border-destructive/60' : open ? 'border-primary/50' : 'border-border/70')}
    >
      <div className="flex items-center gap-1 p-1.5">
        <button
          type="button" data-step-toggle aria-expanded={open} aria-controls={`${id}-body`} onClick={onToggle}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-start hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9"
        >
          <span className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-[11px] font-semibold tabular-nums">{n}</span>
          <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 flex-1">
            <span dir="auto" className="block truncate text-start text-sm font-medium">{stepName(step, kind)}</span>
            {step.text.trim() && <span className="block text-[11px] text-muted-foreground">{kind}</span>}
          </span>
          {first && <Badge variant="secondary" className="shrink-0 text-[10px]">{w('editor.first')}</Badge>}
          {issues.length > 0
            ? <CircleAlert className="h-4 w-4 shrink-0 text-destructive" role="img" aria-label={w('checks.problems', { count: issues.length })} />
            : warned && <TriangleAlert className="h-4 w-4 shrink-0 text-warning" role="img" aria-label={w('checks.warnings', { count: 1 })} />}
          <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')} aria-hidden />
        </button>
        {!readOnly && (
          <>
            <Button type="button" variant="ghost" size="icon" data-step-move className="h-11 w-9 shrink-0 sm:h-8 sm:w-8" disabled={index === 0} aria-label={w('editor.moveUp', { n })} onClick={() => onMove(index - 1)}><ArrowUp className="h-4 w-4" /></Button>
            <Button type="button" variant="ghost" size="icon" data-step-move className="h-11 w-9 shrink-0 sm:h-8 sm:w-8" disabled={index === doc.steps.length - 1} aria-label={w('editor.moveDown', { n })} onClick={() => onMove(index + 1)}><ArrowDown className="h-4 w-4" /></Button>
            <Button type="button" variant="ghost" size="icon" className="h-11 w-9 shrink-0 sm:h-8 sm:w-8" aria-label={w('editor.removeStep', { n })} onClick={onRemove}><Trash2 className="h-4 w-4" /></Button>
          </>
        )}
      </div>

      {open && (
        <div id={`${id}-body`} role="group" aria-label={w('editor.open', { n })} className="space-y-4 border-t border-border/70 p-3">
          <div className="space-y-1" data-flow-at="type">
            <Label htmlFor={`${id}-type`} className="text-xs font-medium">{w('step.type')}</Label>
            <Select value={step.type} disabled={readOnly} onValueChange={(type) => onType(type as FlowStepType)}>
              <SelectTrigger id={`${id}-type`} className="h-11 text-xs sm:h-9" aria-invalid={!!typeWrong || undefined} aria-describedby={`${id}-type-says`}><SelectValue /></SelectTrigger>
              <SelectContent>{types.map((type) => <SelectItem key={type} value={type}>{w(`types.${type}`)}</SelectItem>)}</SelectContent>
            </Select>
            {typeWrong ? <Said id={`${id}-type-says`}>{typeWrong}</Said> : <p id={`${id}-type-says`} className="text-[11px] text-muted-foreground">{w(`typeHints.${step.type}`, { actions: FLOW_LIMITS.cardActions })}</p>}
          </div>

          <div className="space-y-1" data-flow-at="text">
            <Label htmlFor={`${id}-text`} className="text-xs font-medium">{w(optional ? 'step.textOptional' : 'step.text')}</Label>
            <Textarea
              id={`${id}-text`} data-step-text dir="auto" rows={step.type === 'message' ? 3 : 2} maxLength={FLOW_LIMITS.text} disabled={readOnly} value={step.text}
              aria-invalid={!!textWrong || undefined} aria-describedby={textWrong ? `${id}-text-says` : undefined} onChange={(e) => onChange({ ...step, text: e.target.value })}
            />
            <Said id={`${id}-text-says`}>{textWrong}</Said>
          </div>

          {step.type === 'choices' && (
            <>
              <fieldset className="space-y-1.5" disabled={readOnly}>
                <legend className="text-xs font-medium">{w('step.style')}</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {FLOW_CHOICE_STYLES.map((style) => (
                    <label key={style} className="flex min-h-11 items-center gap-2 text-xs sm:min-h-7">
                      <input type="radio" name={`${id}-style`} value={style} checked={step.style === style} onChange={() => onChange({ ...step, style })} className="h-4 w-4 accent-primary" />
                      {w(`step.styles.${style}`)}
                    </label>
                  ))}
                </div>
              </fieldset>
              <ChoicesEditor
                context={context} step={step} at="choices" choices={step.choices} max={FLOW_LIMITS.choices} words={CHOICE_WORDS} title={w('choice.list')}
                onChange={(choices) => { const next = { ...step, choices }; onChange(next); return next; }}
              />
            </>
          )}

          {step.type === 'cards' && <CardsEditor context={context} step={step} onChange={onChange} />}

          {step.type === 'form' && (
            <div className="space-y-1" data-flow-at="form">
              <Label htmlFor={`${id}-form`} className="text-xs font-medium">{w('step.form')}</Label>
              <Select value={step.form_id} disabled={readOnly || !forms} onValueChange={(form_id) => { if (form_id) onChange({ ...step, form_id }); }}>
                <SelectTrigger id={`${id}-form`} className="h-11 text-xs sm:h-9" aria-invalid={!!formWrong || undefined} aria-describedby={`${id}-form-says`}><SelectValue placeholder={w('step.formNone')} /></SelectTrigger>
                <SelectContent>
                  {(forms ?? []).map((form) => <SelectItem key={form.id} value={form.id}><span dir="auto">{form.enabled ? form.name : w('step.formOff', { name: form.name })}</span></SelectItem>)}
                  {step.form_id && !forms?.some((form) => form.id === step.form_id) && <SelectItem value={step.form_id}>{forms ? w('step.formGone') : '…'}</SelectItem>}
                </SelectContent>
              </Select>
              {formWrong && <p className="text-[11px] text-destructive">{formWrong}</p>}
              <p id={`${id}-form-says`} className="text-[11px] leading-relaxed text-muted-foreground">{w('step.formHint')}</p>
            </div>
          )}

          {step.type === 'department' && (
            <fieldset className="space-y-1.5" data-flow-at="departments" disabled={readOnly}>
              <legend className="text-xs font-medium">{w('step.departments')}</legend>
              {teamRows.map((team) => (
                <label key={team.id} className="flex min-h-11 items-center gap-2 text-xs sm:min-h-7">
                  <Checkbox
                    checked={step.departments.includes(team.id)} disabled={readOnly}
                    onCheckedChange={(on) => onChange({ ...step, departments: on === true ? [...step.departments, team.id] : step.departments.filter((d) => d !== team.id) })}
                  />
                  <span dir="auto">{team.label}</span>
                </label>
              ))}
              <Said id={`${id}-teams-says`}>{teamsWrong}</Said>
              <p className="text-[11px] leading-relaxed text-muted-foreground">{w(departments && !departments.length ? 'step.departmentsNone' : 'step.departmentsHint')}</p>
            </fieldset>
          )}

          {(step.type === 'handoff' || step.type === 'ticket') && (
            <div className="space-y-1" data-flow-at="department">
              <Label htmlFor={`${id}-team`} className="text-xs font-medium">{w('step.department')}</Label>
              <Select value={step.department_id || 'chosen'} disabled={readOnly} onValueChange={(team) => { if (team) onChange({ ...step, department_id: team === 'chosen' ? '' : team }); }}>
                <SelectTrigger id={`${id}-team`} className="h-11 text-xs sm:h-9" aria-invalid={!!teamWrong || undefined} aria-describedby={`${id}-team-says`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="chosen">{w('step.departmentChosen')}</SelectItem>
                  {(departments ?? []).map((team) => <SelectItem key={team.id} value={team.id}><span dir="auto">{team.label}</span></SelectItem>)}
                  {step.department_id && !departments?.some((team) => team.id === step.department_id) && <SelectItem value={step.department_id}>{departments ? w('step.departmentGone') : '…'}</SelectItem>}
                </SelectContent>
              </Select>
              {teamWrong && <p className="text-[11px] text-destructive">{teamWrong}</p>}
              <p id={`${id}-team-says`} className="text-[11px] leading-relaxed text-muted-foreground">{w(step.type === 'ticket' ? 'step.ticketHint' : 'step.departmentHint')}</p>
            </div>
          )}

          {step.type === 'ai' && <p className="text-[11px] leading-relaxed text-muted-foreground">{w('step.aiHint')}</p>}

          {'next' in step && (
            <TargetSelect
              context={context} step={step} at="next" label={w('step.next')} action={{ type: 'goto', step: step.next }} button={false}
              onChange={(action) => { if (action.type === 'goto') onChange({ ...step, next: action.step }); }}
              onNewStep={(type) => context.onNewStep(type, (next) => ({ ...step, next }))}
            />
          )}
        </div>
      )}
    </li>
  );
}
