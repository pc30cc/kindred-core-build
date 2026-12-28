/** What a step of a guided flow is written with: where it leads, its choices, its cards and their pictures. */
import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Image as ImageIcon, Loader2, Plus, Trash2, Upload } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { toast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ArticleField } from '@/components/app/widget/HomeCardsEditor';
import { moved } from '@/features/widgetForms/formDraft';
import { FLOW_IMAGE_TYPES, widgetFlowsApi } from '@/lib/widget-flows-api';
import {
  FLOW_LIMITS, flowChoices, flowStep,
  type FlowAction, type FlowCard, type FlowChoice, type FlowDocument, type FlowStep, type FlowStepType,
} from '../../../shared/widgetFlows';
import { newCard, newChoice, roomForStep, stepName } from './flowDraft';
import { CARD_WORDS, OF_LIST, wordsOf, type StepContext } from './stepPlaces';
import { flowErrorWords, problemWords } from './words';

export function Said({ id, children }: { id: string; children: ReactNode }) {
  return children ? <p id={id} className="text-[11px] text-destructive">{children}</p> : null;
}
const TO_STEP = 'step:';
/** What the select shows for an action; '' = nothing chosen yet. */
const valueOf = (doc: FlowDocument, action: FlowAction): string =>
  (action.type === 'goto' ? (flowStep(doc, action.step) ? `${TO_STEP}${action.step}` : '') : action.type);

/**
 * "Goes to": the steps by number and first words, a new one, the team; for a
 * button also the start, a page or an article.
 */
export function TargetSelect({ context, step, at, label, action, button, onChange, onNewStep }: {
  context: StepContext;
  step: FlowStep;
  at: string;
  label: string;
  action: FlowAction;
  /** A choice or a card's button; else what follows by itself. */
  button: boolean;
  onChange: (action: FlowAction) => void;
  onNewStep: (type: FlowStepType) => void;
}) {
  const { doc, w, readOnly } = context;
  const id = useId();
  const wrong = wordsOf(context, at, true);
  const team = button ? null : doc.steps.find((s) => s.type === 'handoff' && !s.department_id);
  const pick = (value: string) => {
    if (value.startsWith(TO_STEP)) onChange({ type: 'goto', step: value.slice(TO_STEP.length) });
    else if (value === 'new') onNewStep('choices');
    else if (value === 'handoff' && !button) { if (team) onChange({ type: 'goto', step: team.id }); else onNewStep('handoff'); }
    else if (value === 'open_url') onChange({ type: 'open_url', url: '' });
    else if (value === 'open_article') onChange({ type: 'open_article', slug: '' });
    else onChange({ type: value as 'handoff' | 'restart' });
  };
  const steps = doc.steps.map((s, i) => ({ s, n: i + 1 })).filter(({ s }) => button || s.id !== step.id);
  const room = roomForStep(doc);
  return (
    <div className="min-w-0 space-y-1" data-flow-at={`${at}:to`}>
      <Label htmlFor={id} className="text-xs font-medium">{label}</Label>
      <Select value={valueOf(doc, action)} disabled={readOnly} onValueChange={pick}>
        <SelectTrigger id={id} className="h-11 text-xs sm:h-9" aria-invalid={!!wrong || undefined} aria-describedby={wrong ? `${id}-says` : undefined}>
          <SelectValue placeholder={w('target.none')} />
        </SelectTrigger>
        <SelectContent className="max-w-[min(26rem,92vw)]">
          {steps.length > 0 && (
            <SelectGroup>
              <SelectLabel>{w('target.steps')}</SelectLabel>
              {steps.map(({ s, n }) => <SelectItem key={s.id} value={`${TO_STEP}${s.id}`}><span dir="auto">{w('target.step', { n, name: stepName(s, w(`types.${s.type}`)) })}</span></SelectItem>)}
            </SelectGroup>
          )}
          {steps.length > 0 && <SelectSeparator />}
          <SelectGroup>
            <SelectLabel>{w('target.others')}</SelectLabel>
            {room && <SelectItem value="new">{w('target.newStep')}</SelectItem>}
            {(button || team || room) && <SelectItem value="handoff">{w('target.team')}</SelectItem>}
            {button && <SelectItem value="restart">{w('target.restart')}</SelectItem>}
            {button && <SelectItem value="open_url">{w('target.url')}</SelectItem>}
            {button && <SelectItem value="open_article">{w('target.article')}</SelectItem>}
          </SelectGroup>
        </SelectContent>
      </Select>
      {action.type !== 'open_url' && action.type !== 'open_article' && <Said id={`${id}-says`}>{wrong}</Said>}
    </div>
  );
}

function MoveButtons({ index, count, up, down, onMove }: { index: number; count: number; up: string; down: string; onMove: (to: number) => void }) {
  return (
    <>
      <Button type="button" variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" disabled={index === 0} aria-label={up} onClick={() => onMove(index - 1)}><ArrowUp className="h-4 w-4" /></Button>
      <Button type="button" variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" disabled={index === count - 1} aria-label={down} onClick={() => onMove(index + 1)}><ArrowDown className="h-4 w-4" /></Button>
    </>
  );
}

/** Keeps the focus with what was moved or removed: its row's button at an end is disabled, and a removed row's is gone. */
function useRowFocus() {
  const list = useRef<HTMLOListElement>(null);
  const settle = (id: string | null) => requestAnimationFrame(() => {
    const active = document.activeElement as HTMLButtonElement | null;
    if (active && active !== document.body && active.isConnected && !active.disabled && list.current?.contains(active)) return;
    const row = id ? list.current?.querySelector(`[data-row="${id}"]`) : null;
    (row?.querySelector<HTMLElement>('button:not(:disabled)[aria-label]') ?? list.current?.parentElement?.querySelector<HTMLElement>('[data-add-row]'))?.focus();
  });
  return { list, settle };
}

/** The choices of a step, or a card's buttons. */
export function ChoicesEditor({ context, step, at, choices, max, words, title, onChange }: {
  context: StepContext;
  step: FlowStep;
  /** Where its problems are: `choices`, or `cards.<id>`. */
  at: string;
  choices: FlowChoice[];
  max: number;
  /** The keys of its words: a choice's, or a card button's. */
  words: Record<'label' | 'goes' | 'url' | 'article' | 'add' | 'remove' | 'up' | 'down', string>;
  title: string;
  /** This step with these choices. */
  onChange: (choices: FlowChoice[]) => FlowStep;
}) {
  const { w, readOnly, articles } = context;
  const id = useId();
  const { list, settle } = useRowFocus();
  const change = (index: number, patch: Partial<FlowChoice>) => choices.map((c, i) => (i === index ? { ...c, ...patch } : c));
  // A card's own place says more than its buttons.
  const missing = context.issues.find((i) => i.at === at && OF_LIST.has(i.problem));
  const none = missing ? problemWords(w, missing.problem) : null;
  return (
    <div role="group" aria-label={title} data-flow-at={at.startsWith('cards') ? `${at}:actions` : at} className="space-y-2">
      <p className="text-xs font-medium">{title}</p>
      <ol ref={list} className="space-y-2">
        {choices.map((choice, index) => {
          const n = index + 1;
          const place = `${at}.${choice.id}`;
          const wrong = wordsOf(context, place, false);
          const off = wordsOf(context, place, true);
          const { action } = choice;
          return (
            <li key={choice.id} data-row={choice.id} data-flow-choice-row className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-2.5">
              <div className="flex items-end gap-1">
                <div className="min-w-0 flex-1 space-y-1" data-flow-at={place}>
                  <Label htmlFor={`${id}-${choice.id}`} className="text-xs font-medium">{w(words.label, { n })}</Label>
                  <Input
                    id={`${id}-${choice.id}`} data-choice-label dir="auto" maxLength={FLOW_LIMITS.label} disabled={readOnly} value={choice.label} className="h-11 sm:h-9"
                    aria-invalid={!!wrong || undefined} aria-describedby={wrong ? `${id}-${choice.id}-says` : undefined}
                    onChange={(e) => onChange(change(index, { label: e.target.value }))}
                  />
                </div>
                {!readOnly && (
                  <>
                    {choices.length > 1 && <MoveButtons index={index} count={choices.length} up={w(words.up, { n })} down={w(words.down, { n })} onMove={(to) => { onChange(moved(choices, index, to)); settle(choice.id); }} />}
                    <Button type="button" variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" aria-label={w(words.remove, { n })} onClick={() => { onChange(choices.filter((c) => c.id !== choice.id)); settle(null); }}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </>
                )}
              </div>
              <Said id={`${id}-${choice.id}-says`}>{wrong}</Said>
              <TargetSelect
                context={context} step={step} at={place} label={w(words.goes, { n })} action={action} button
                onChange={(next) => onChange(change(index, { action: next }))}
                onNewStep={(type) => context.onNewStep(type, (to) => stepWith(step, at, change(index, { action: { type: 'goto', step: to } })))}
              />
              {action.type === 'open_url' && (
                <div className="space-y-1" data-flow-at={`${place}:url`}>
                  <Label htmlFor={`${id}-${choice.id}-url`} className="text-xs font-medium">{w(words.url, { n })}</Label>
                  <Input
                    id={`${id}-${choice.id}-url`} type="url" inputMode="url" dir="ltr" className="h-11 text-start text-xs sm:h-9" placeholder="https://…" disabled={readOnly} value={action.url}
                    aria-invalid={!!off || undefined} aria-describedby={off ? `${id}-${choice.id}-url-says` : undefined}
                    onChange={(e) => onChange(change(index, { action: { type: 'open_url', url: e.target.value } }))}
                  />
                  <Said id={`${id}-${choice.id}-url-says`}>{off}</Said>
                </div>
              )}
              {action.type === 'open_article' && (
                <div data-flow-at={`${place}:article`}>
                  <ArticleField
                    id={`${id}-${choice.id}-article`} label={w(words.article, { n })} slug={action.slug} articles={articles} disabled={readOnly} error={off}
                    onPick={(slug) => onChange(change(index, { action: { type: 'open_article', slug } }))}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <Said id={`${id}-none`}>{none}</Said>
      {!readOnly && choices.length < max && (
        <Button type="button" variant="outline" size="sm" data-add-row className="h-11 sm:h-8" onClick={() => {
          const choice = newChoice(flowChoices(step).map((c) => c.id));
          onChange([...choices, choice]);
          requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-row="${choice.id}"] input`)?.focus());
        }}>
          <Plus className="me-1 h-3.5 w-3.5" aria-hidden />{w(words.add)}
        </Button>
      )}
    </div>
  );
}
/** The step with these choices in place: its own, or one card's. */
function stepWith(step: FlowStep, at: string, choices: FlowChoice[]): FlowStep {
  if (step.type === 'choices') return { ...step, choices };
  return step.type === 'cards' ? { ...step, cards: step.cards.map((c) => (`cards.${c.id}` === at ? { ...c, actions: choices } : c)) } : step;
}


export function CardsEditor({ context, step, onChange }: { context: StepContext; step: Extract<FlowStep, { type: 'cards' }>; onChange: (step: FlowStep) => void }) {
  const { w, readOnly } = context;
  const id = useId();
  const { list, settle } = useRowFocus();
  const put = (cards: FlowCard[]) => { const next = { ...step, cards }; onChange(next); return next; };
  const change = (index: number, patch: Partial<FlowCard>) => put(step.cards.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  return (
    <div role="group" aria-label={w('card.list')} data-flow-at="cards" className="space-y-2">
      <p className="text-xs font-medium">{w('card.list')}</p>
      <ol ref={list} className="space-y-3">
        {step.cards.map((card, index) => {
          const n = index + 1;
          const at = `cards.${card.id}`;
          const own = context.issues.find((i) => i.at === at && !OF_LIST.has(i.problem));
          const wrong = own ? problemWords(w, own.problem) : null;
          return (
            <li key={card.id} data-row={card.id} data-flow-card={card.id} className="space-y-3 rounded-lg border border-border p-3">
              <div className="flex items-center gap-1">
                <p className="min-w-0 flex-1 text-xs font-semibold">{w('card.name', { n })}</p>
                {!readOnly && (
                  <>
                    {step.cards.length > 1 && <MoveButtons index={index} count={step.cards.length} up={w('card.up', { n })} down={w('card.down', { n })} onMove={(to) => { put(moved(step.cards, index, to)); settle(card.id); }} />}
                    <Button type="button" variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" aria-label={w('card.remove', { n })} onClick={() => { put(step.cards.filter((c) => c.id !== card.id)); settle(null); }}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </>
                )}
              </div>
              <div className="space-y-1" data-flow-at={at}>
                <Label htmlFor={`${id}-${card.id}-title`} className="text-xs font-medium">{w('card.title', { n })}</Label>
                <Input
                  id={`${id}-${card.id}-title`} data-card-title dir="auto" maxLength={FLOW_LIMITS.cardTitle} disabled={readOnly} value={card.title} className="h-11 sm:h-9"
                  aria-invalid={!!wrong || undefined} aria-describedby={wrong ? `${id}-${card.id}-says` : undefined} onChange={(e) => change(index, { title: e.target.value })}
                />
                <Said id={`${id}-${card.id}-says`}>{wrong}</Said>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-${card.id}-body`} className="text-xs font-medium">{w('card.body', { n })}</Label>
                <Textarea id={`${id}-${card.id}-body`} dir="auto" rows={2} maxLength={FLOW_LIMITS.cardBody} disabled={readOnly} value={card.body ?? ''} onChange={(e) => change(index, { body: e.target.value || undefined })} />
              </div>
              <CardPicture context={context} card={card} n={n} onChange={(patch) => change(index, patch)} />
              <ChoicesEditor context={context} step={step} at={at} choices={card.actions} max={FLOW_LIMITS.cardActions} words={CARD_WORDS} title={w('card.actions', { n })} onChange={(actions) => change(index, { actions })} />
            </li>
          );
        })}
      </ol>
      <Said id={`${id}-none`}>{wordsOf(context, 'cards')}</Said>
      {!readOnly && step.cards.length < FLOW_LIMITS.cards && (
        <Button type="button" variant="outline" size="sm" data-add-row data-add-flow-card className="h-11 sm:h-8" onClick={() => {
          const card = newCard(step);
          put([...step.cards, card]);
          requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-row="${card.id}"] input`)?.focus());
        }}>
          <Plus className="me-1 h-3.5 w-3.5" aria-hidden />{w('card.add')}
        </Button>
      )}
    </div>
  );
}

/** A card's picture: only one uploaded to the workspace's own storage, never an address. */
function CardPicture({ context, card, n, onChange }: { context: StepContext; card: FlowCard; n: number; onChange: (patch: Partial<FlowCard>) => void }) {
  const { t } = useTranslation();
  const { w, readOnly, workspaceId, flowId, images, onPicture } = context;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const at = `cards.${card.id}.image`;
  const src = card.image_key ? images[card.image_key] : undefined;
  const altWrong = context.issues.some((i) => i.at === at && i.problem === 'alt_required');
  const own = context.issues.find((i) => i.at === at && i.problem !== 'alt_required');

  const upload = async (file: File) => {
    setBusy(true);
    try {
      onPicture(card.id, await widgetFlowsApi.uploadImage(workspaceId, flowId!, file));
    } catch (err) {
      toast({ title: w('errors.title'), description: flowErrorWords(t, w, err), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2" data-flow-at={at}>
      <p className="text-xs font-medium">{w('card.picture', { n })}</p>
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-16 w-28 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted">
          {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="h-5 w-5 text-muted-foreground" aria-hidden />}
        </span>
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" className="h-11 sm:h-8" disabled={busy || !flowId} onClick={() => input.current?.click()}>
              {busy ? <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Upload className="me-1 h-3.5 w-3.5" aria-hidden />}
              {w(busy ? 'card.uploading' : card.image_key ? 'card.replace' : 'card.upload')}
            </Button>
            <input
              ref={input} type="file" hidden accept={FLOW_IMAGE_TYPES.join(',')} aria-label={w('card.picture', { n })}
              onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(file); }}
            />
            {card.image_key && <Button type="button" variant="ghost" size="sm" className="h-11 sm:h-8" disabled={busy} onClick={() => onChange({ image_key: undefined, image_alt: undefined })}>{w('card.removePicture')}</Button>}
          </div>
        )}
      </div>
      <Said id={`${id}-says`}>{own && problemWords(w, own.problem)}</Said>
      {card.image_key
        ? (
          <div className="space-y-1" data-flow-at={`${at}:alt`}>
            <Label htmlFor={`${id}-alt`} className="text-xs font-medium">{w('card.alt')}</Label>
            <Input
              id={`${id}-alt`} dir="auto" maxLength={FLOW_LIMITS.imageAlt} disabled={readOnly} value={card.image_alt ?? ''} className="h-11 sm:h-9"
              aria-invalid={altWrong || undefined} aria-describedby={altWrong ? `${id}-alt-says` : undefined} onChange={(e) => onChange({ image_alt: e.target.value || undefined })}
            />
            <Said id={`${id}-alt-says`}>{altWrong && problemWords(w, 'alt_required')}</Said>
          </div>
        )
        : <p className="text-[11px] text-muted-foreground">{w('card.pictureHint')}</p>}
    </div>
  );
}
