/**
 * Widget → Tickets (docs/visitor-widget/P5.md §8): how visitors open a ticket,
 * what its form asks, the workspace's own texts, and the form as visitors get
 * it. Every change goes through the page's save layer. Without the plan it is
 * all there to read, and the only change left is turning tickets off.
 */
import { useId, useMemo, type ReactNode } from 'react';
import { AlignLeft, Bot, Building2, Clock, Inbox, Info, Mail, Paperclip, Phone, Repeat, Type, User, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { PlanReadOnlySection } from '@/components/app/widget/PlanReadOnlySection';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { TranslateLink } from '@/features/contentTranslation/TranslateLink';
import { SensitiveNote } from '@/features/widgetForms/FieldSettings';
import { usePreviewTicketWords } from '@/features/widgetForms/usePreviewLook';
import { formWord } from '@/features/widgetForms/words';
import { useChatRoutingPolicy } from '@/hooks/useChatRouting';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { useVisitorDepartments } from '@/hooks/useVisitorDepartments';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils';
import type { WidgetSettings } from '@/types/models';
import { effectiveInactivityCloseHours } from '../../../shared/inactivityClose';
import { readTicketForm, TICKET_LIMITS, TICKET_MODES, type TicketField, type TicketMode } from '../../../shared/visitorTickets';
import { WIDGET_TICKETS_KEY } from '../../../shared/visitorWidgetPlanKeys';
import { FORM_FIELD_STATES, type FormFieldState } from '../../../shared/widgetForms';
import { TicketFormPreview } from './TicketFormPreview';
import { ticketWords } from './words';

/** In the order of the form (ticketForm). */
const ROWS: ReadonlyArray<{ field: TicketField | 'description'; Icon: LucideIcon }> = [
  { field: 'subject', Icon: Type }, { field: 'department', Icon: Building2 }, { field: 'description', Icon: AlignLeft },
  { field: 'name', Icon: User }, { field: 'email', Icon: Mail }, { field: 'phone', Icon: Phone }, { field: 'attachment', Icon: Paperclip },
];
type OwnText = 'title' | 'intro' | 'done';
const TYPING_MS = 600;

interface Props {
  /** What the page shows: the server's, with what is being edited over it. */
  settings: Partial<WidgetSettings>;
  planned: boolean;
  /** The one the widget speaks. */
  language: string;
  /** Drafts and saves `delay` ms after the last change (0: now); a refusal is told, and takes the change back. */
  onChange: (patch: Partial<WidgetSettings>, delay: number) => void;
}

export function WidgetTicketsSection({ workspaceId, ...props }: Props & { workspaceId: string | undefined }) {
  const { t, dir, locale } = useTranslation();
  if (!workspaceId) return null;
  if (typeof props.settings.ticket_mode === 'string') return <TicketSettings workspaceId={workspaceId} {...props} />;
  // Before migration 452 the page works as before; this part says it is on its way.
  return (
    <Card className="card-elevated" dir={dir} data-tickets-updating>
      <CardContent className="flex items-start gap-2 p-4 text-sm text-muted-foreground"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{ticketWords(t, locale)('updating')}</CardContent>
    </Card>
  );
}

function TicketSettings({ workspaceId, settings, planned, language, onChange }: Props & { workspaceId: string }) {
  const { t, dir, locale } = useTranslation();
  const w = ticketWords(t, locale);
  const id = useId();
  const wsPath = useWorkspacePath();
  const plan = usePlanAccess(workspaceId);
  const departments = useVisitorDepartments(workspaceId);
  const { data: routing } = useChatRoutingPolicy(workspaceId);
  const words = usePreviewTicketWords(language);
  const form = useMemo(() => readTicketForm(settings.ticket_form), [settings.ticket_form]);
  const mode = TICKET_MODES.find((one) => one === settings.ticket_mode) ?? 'off';
  const attachments = settings.attachments_enabled === true && plan.feature('widget_attachments');

  // As they are being typed: readTicketForm tidies the spaces of a stored one.
  const typed = (key: OwnText): string => {
    const own = settings.ticket_form?.[key];
    return typeof own === 'string' ? own : '';
  };
  const save = (patch: Partial<Record<OwnText, string>> & { fields?: Record<TicketField, FormFieldState> }, delay: number) =>
    onChange({ ticket_form: { title: typed('title'), intro: typed('intro'), done: typed('done'), fields: form.fields, ...patch } }, delay);

  const tab = (name: 'behavior' | 'availability') => t(`widgetPage.tabs.${name}`);
  const note = mode === 'off' ? null
    : settings.chat_enabled === false ? w('notes.chatOff', { tab: tab('behavior') })
    : settings.offline_mode === 'hide_widget' ? w('notes.awayHidden', { tab: tab('availability') })
    : settings.offline_mode === 'show_offline_message' ? w('notes.awayMessage', { tab: tab('availability') })
    : null;

  const hintOf = (field: TicketField, state: FormFieldState): string | null => {
    const hidden = state === 'hidden';
    if (field === 'subject') return hidden ? w('fields.hints.subjectHidden') : null;
    if (field === 'department') return !hidden && departments && departments.length < 2 ? w('fields.hints.departmentFew') : null;
    if (field === 'email') return hidden ? w('fields.hints.emailHidden') : null;
    if (field === 'attachment' && !hidden) return w(attachments ? 'fields.hints.attachment' : 'fields.hints.attachmentOff');
    return null;
  };

  /** One of the workspace's own texts, with its length and what is read without it. */
  const text = (key: OwnText, label: string, hint: string | null) => {
    const own = `${id}-${key}`;
    const value = typed(key);
    const props = {
      id: own, dir: 'auto' as const, value, maxLength: TICKET_LIMITS[key], disabled: !planned, 'aria-describedby': `${own}-says`,
      onChange: (e: { target: { value: string } }) => save({ [key]: e.target.value }, TYPING_MS),
    };
    return (
      <div className="min-w-0 space-y-1" data-ticket-text={key}>
        <Label htmlFor={own} className="text-xs font-medium">{label}</Label>
        {key === 'title' ? <Input {...props} /> : <Textarea {...props} rows={2} />}
        <p id={`${own}-says`} className="flex justify-between gap-3 text-[11px] leading-relaxed text-muted-foreground">
          <span>{hint}</span>
          <span className="shrink-0 tabular-nums" aria-hidden><bdi dir="ltr">{[...value].length}/{TICKET_LIMITS[key]}</bdi></span>
        </p>
        <SensitiveNote text={value} />
      </div>
    );
  };
  const instead = (word: 'create' | 'done') => (words ? w('texts.fallback', { word: words[word].replace(/\.$/, '') }) : null);

  const hours = effectiveInactivityCloseHours(settings.inactivity_close_hours, routing?.inactivity_close_default_hours);
  const facts: [LucideIcon, ReactNode][] = [
    [Inbox, w('facts.inbox')],
    ...(plan.module('ai_assistant') ? [[Bot, w('facts.ai')] as [LucideIcon, ReactNode]] : []),
    [Repeat, w('facts.one')],
    [Clock, routing?.inactivity_close_enabled === false ? w('facts.closeOff') : w('facts.close', { count: hours })],
    [Mail, w('facts.mail', { name: t('widgetPage.behavior.visitorReplyEmail') })],
  ];

  return (
    <div className="space-y-6" dir={dir} data-tickets-section={mode}>
      {!planned && (
        <div className="space-y-2">
          <PlanReadOnlySection featureKey={WIDGET_TICKETS_KEY} allowed={planned}>{null}</PlanReadOnlySection>
          <p className="text-xs leading-relaxed text-muted-foreground" data-tickets-locked>{w('notes.locked')}{mode !== 'off' && ` ${w('notes.lockedOff')}`}</p>
        </div>
      )}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="min-w-0 space-y-6">
          <Card className="card-elevated">
            <CardHeader className="pb-3">
              <CardTitle id={`${id}-mode`} className="text-base">{w('mode.title')}</CardTitle>
              <CardDescription id={`${id}-mode-says`}>{w('mode.description')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <RadioGroup
                dir={dir} value={mode} className="gap-3" aria-labelledby={`${id}-mode`} aria-describedby={`${id}-mode-says`}
                onValueChange={(next) => onChange({ ticket_mode: next as TicketMode }, 0)}
              >
                {TICKET_MODES.map((one) => {
                  // Turning them off never needs the plan.
                  const closed = !planned && one !== 'off';
                  return (
                    <label
                      key={one} htmlFor={`${id}-${one}`} data-ticket-mode={one}
                      className={cn('flex items-start gap-3 rounded-lg border p-3 transition-colors', mode === one ? 'border-primary bg-primary/5' : 'border-border', closed ? 'opacity-70' : 'cursor-pointer')}
                    >
                      <RadioGroupItem id={`${id}-${one}`} value={one} disabled={closed} className="mt-0.5 shrink-0" aria-labelledby={`${id}-${one}-name`} aria-describedby={`${id}-${one}-says`} />
                      <span className="min-w-0">
                        <span id={`${id}-${one}-name`} className="block text-sm font-medium">{w(`mode.${one}`)}</span>
                        <span id={`${id}-${one}-says`} className="mt-0.5 block text-xs text-muted-foreground">{w(`mode.${one}Hint`)}</span>
                      </span>
                    </label>
                  );
                })}
              </RadioGroup>
              {note && (
                <p role="status" data-tickets-note className="flex items-start gap-2 rounded-lg bg-muted/60 p-3 text-xs leading-relaxed">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{note}
                </p>
              )}
            </CardContent>
          </Card>

          <Card className="card-elevated">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">{w('fields.title')}</CardTitle>
              <CardDescription>{w('fields.description')}</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y divide-border/60">
                {ROWS.map(({ field, Icon }) => {
                  const own = `${id}-field-${field}`;
                  const hint = field === 'description' ? null : hintOf(field, form.fields[field]);
                  return (
                    <li key={field} data-ticket-field={field} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 py-2.5 first:pt-0 last:pb-0">
                      <Icon className={cn('h-4 w-4 text-primary', hint && 'sm:row-span-2')} aria-hidden />
                      {field === 'description'
                        ? <p className="text-sm font-medium">{w(`fields.names.${field}`)}</p>
                        : <Label htmlFor={own} className="text-sm">{w(`fields.names.${field}`)}</Label>}
                      {field === 'description' ? <span className="text-xs text-muted-foreground">{w('fields.always')}</span> : (
                        <Select value={form.fields[field]} disabled={!planned} onValueChange={(state) => save({ fields: { ...form.fields, [field]: state as FormFieldState } }, 0)}>
                          <SelectTrigger id={own} className={cn('h-11 w-32 text-xs sm:h-9', hint && 'sm:row-span-2')} aria-describedby={hint ? `${own}-says` : undefined}><SelectValue /></SelectTrigger>
                          <SelectContent>{FORM_FIELD_STATES.map((state) => <SelectItem key={state} value={state}>{formWord(t, `states.${state}`)}</SelectItem>)}</SelectContent>
                        </Select>
                      )}
                      {hint && <p id={`${own}-says`} className="col-span-2 col-start-2 mt-1 text-[11px] leading-relaxed text-muted-foreground sm:col-span-1 sm:mt-0.5">{hint}</p>}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>

          <Card className="card-elevated">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">{w('texts.title')}</CardTitle>
              <CardDescription>{w('texts.description')}</CardDescription>
              {(form.title || form.intro || form.done) && <TranslateLink kind="widget_ticket_form" />}
            </CardHeader>
            <CardContent className="space-y-4">
              {text('title', w('texts.heading'), instead('create'))}
              {text('intro', w('texts.intro'), w('texts.introHint'))}
              {text('done', w('texts.done'), instead('done'))}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <TicketFormPreview workspaceId={workspaceId} form={form} words={words} departments={departments ?? []} attachments={attachments} language={language} />
          <Card className="card-elevated" data-tickets-facts>
            <CardHeader className="pb-3"><CardTitle className="text-base">{w('facts.title')}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <ul className="space-y-3">
                {facts.map(([Icon, fact], i) => (
                  <li key={i} className="flex items-start gap-2.5 text-xs leading-relaxed text-muted-foreground"><Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden /><span className="min-w-0">{fact}</span></li>
                ))}
              </ul>
              <Link to={wsPath('/widget?tab=behavior')} className="inline-flex min-h-6 items-center text-xs font-medium text-primary underline-offset-4 hover:underline">{w('facts.behavior', { tab: tab('behavior') })}</Link>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
