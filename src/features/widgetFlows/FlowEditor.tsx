/**
 * The editor of one guided flow (docs/visitor-widget/P3B.md §7): its steps as
 * a list of cards, each saying where it leads, beside the flow as a visitor
 * goes through it. Save keeps a draft; visitors get what is published. A flow
 * somebody else changed meanwhile is never overwritten without a word.
 */
import { useId, useMemo, useRef, useState } from 'react';
import { History, Loader2, Plus } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import { useWidgetFlowChanges } from '@/hooks/useWidgetFlows';
import { askFirst, sameInput, useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { conflictingFlow, flowErrorCode, refusedIssues, type FlowDetail, type FlowDraftIssue, type FlowProblem } from '@/lib/widget-flows-api';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { moved } from '@/features/widgetForms/formDraft';
import { FLOW_LIMITS, FLOW_STEP_TYPES, flowStep, type FlowDocument, type FlowStep, type FlowStepType } from '../../../shared/widgetFlows';
import {
  draftProblems, newStep, publishIssues, roomForStep, stepIsFilled, stepName, stepOf, withStep, withStepChanged, withoutStep,
} from './flowDraft';
import { FlowChecks } from './FlowChecks';
import { FlowPreview } from './FlowPreview';
import { FlowVersions } from './FlowVersions';
import { FlowStartsNote } from './FlowStartsNote';
import type { FlowStart } from './flowStarts';
import { STEP_ICONS } from './stepIcons';
import { StepCard } from './StepCard';
import { placesOf, type StepContext } from './stepPlaces';
import { useFlowReferences } from './useFlowReferences';
import { flowErrorWords, flowWord, problemWords } from './words';

export interface FlowEditorProps {
  workspaceId: string;
  /** As the server had it when the editor opened. */
  flow: FlowDetail;
  /** What starts it; undefined while that is read. */
  starts: readonly FlowStart[] | undefined;
  /** Those the visitors may have, and the one the widget speaks. */
  languages: readonly string[];
  language: string;
  readOnly: boolean;
  onClose: () => void;
}

/** Said in its place before anything is pressed: what was chosen does not work as it is. The rest is only counted, a draft is unfinished by nature. */
const SAID_AT_ONCE: ReadonlySet<FlowProblem> = new Set<FlowProblem>([
  'too_long', 'image_invalid', 'image_deleted', 'form_off', 'forms_not_in_plan', 'ai_not_in_plan', 'tickets_not_in_plan', 'department_missing', 'auto_cycle', 'too_deep',
]);

type Draft = { name: string; document: FlowDocument };
const draftOf = (flow: FlowDetail): Draft => ({ name: flow.name, document: flow.draft });
type Asking = { do: 'remove'; step: FlowStep } | { do: 'type'; step: FlowStep; type: FlowStepType };

export function FlowEditor({ workspaceId, flow, starts, languages, language, readOnly, onClose }: FlowEditorProps) {
  const { t, dir, locale } = useTranslation();
  const w = (key: string, params?: Record<string, string | number>) => flowWord(t, locale, key, params);
  const id = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const { change } = useWidgetFlowChanges(workspaceId);
  const references = useFlowReferences(workspaceId, language);

  /** What the server holds, as far as this editor knows; null once it was deleted. */
  const [base, setBase] = useState<FlowDetail | null>(flow);
  const [draft, setDraft] = useState(() => draftOf(flow));
  const [images, setImages] = useState(flow.images);
  const [open, setOpen] = useState<string | null>(null);
  /** What was asked for and could not be done: its problems are said in their places. */
  const [pressed, setPressed] = useState<'save' | 'publish' | null>(null);
  const [checks, setChecks] = useState(false);
  const [refused, setRefused] = useState<{ document: FlowDocument; issues: FlowDraftIssue[]; saving: boolean } | null>(null);
  const [theirs, setTheirs] = useState<FlowDetail | null>(null);
  const [versions, setVersions] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [say, setSay] = useState('');

  const { document } = draft;
  const dirty = !readOnly && (!base || !sameInput(draft, draftOf(base)));
  const left = useUnsavedChanges(dirty);
  const busy = change.isPending;
  const doing = busy ? change.variables?.do : null;
  const nameMissing = !draft.name.trim();

  const { saving, problems, warnings } = useMemo(() => {
    const own = draftProblems(document, workspaceId);
    const all = publishIssues(document, references.known);
    const same = (a: FlowDraftIssue) => (b: FlowDraftIssue) => a.problem === b.problem && a.step === b.step && a.at === b.at;
    // The server's word on exactly this text, where the page saw nothing of it.
    const told = refused?.document === document ? refused.issues : [];
    const saving = [...own, ...(refused?.saving ? told.filter((one) => !own.some(same(one))) : [])];
    return {
      saving, warnings: all.warnings,
      problems: [...saving, ...[...all.problems, ...told].filter((one, i, list) => !saving.some(same(one)) && list.findIndex(same(one)) === i)],
    };
  }, [document, workspaceId, references.known, refused]);
  const shown = problems.filter((p) => pressed === 'publish' || SAID_AT_ONCE.has(p.problem) || (pressed === 'save' && saving.includes(p)));

  const setDocument = (next: FlowDocument | ((now: FlowDocument) => FlowDocument)) =>
    setDraft((now) => ({ ...now, document: typeof next === 'function' ? next(now.document) : next }));
  /** The first of them that is there once what was just changed is drawn. */
  const focusLater = (...selectors: string[]) => requestAnimationFrame(() => {
    for (const selector of selectors) {
      const el = bodyRef.current?.querySelector<HTMLElement>(selector);
      if (el) { el.focus(); el.scrollIntoView?.({ block: 'nearest' }); return; }
    }
  });
  const inStep = (step: string, inner: string) => `[data-flow-step-card="${step}"] ${inner}`;

  const jump = (issue: FlowDraftIssue) => {
    if (!issue.step || !flowStep(document, issue.step)) {
      focusLater(issue.problem === 'start_missing' ? '[data-flow-start]' : '[data-add-step]', '[data-add-step]');
      return;
    }
    setOpen(issue.step);
    focusLater(
      ...placesOf(issue).flatMap((at) => ['input:not([hidden])', 'textarea', 'button'].map((el) => inStep(issue.step!, `[data-flow-at="${at}"] ${el}`))),
      inStep(issue.step, '[data-step-toggle]'),
    );
  };

  const numberOf = (doc: FlowDocument, step: string) => doc.steps.findIndex((s) => s.id === step) + 1;
  /** A step at the end: what the last one says first and has no way on yet leads there. */
  const add = (type: FlowStepType) => {
    const step = newStep(type, document);
    const last = document.steps[document.steps.length - 1];
    const before = last && 'next' in last && !last.next ? withStepChanged(document, { ...last, next: step.id }) : document;
    const next = withStep(before, step);
    setDocument(next);
    setOpen(step.id);
    setAdded(step.id);
    setSay(w('editor.added', { n: next.steps.length }));
  };
  /** A step made from "goes to": right after the one it is reached from, and the focus with it. */
  const addAfter = (from: FlowStep) => (type: FlowStepType, build: (to: string) => FlowStep) => {
    const step = newStep(type, document);
    const next = withStep(withStepChanged(document, build(step.id)), step, from.id);
    setDocument(next);
    setOpen(step.id);
    setSay(w('editor.added', { n: numberOf(next, step.id) }));
    // The select gives the focus back to its own trigger first.
    setTimeout(() => focusLater(inStep(step.id, '[data-step-text]')), 0);
  };
  const move = (index: number, to: number) => {
    const step = document.steps[index];
    setDocument({ ...document, steps: moved(document.steps, index, to) });
    setSay(w('editor.moved', { n: to + 1 }));
    requestAnimationFrame(() => {
      // The pressed button is disabled at an end: the other one keeps the focus.
      const row = bodyRef.current?.querySelector(`[data-flow-step-card="${step.id}"]`);
      if (!row?.querySelector('[data-step-move]:focus:not(:disabled)')) row?.querySelector<HTMLButtonElement>('[data-step-move]:not(:disabled)')?.focus();
    });
  };
  const remove = (step: FlowStep) => {
    setSay(w('editor.removed', { n: numberOf(document, step.id) }));
    setDocument(withoutStep(document, step.id));
    setTimeout(() => focusLater('[data-add-step]'), 0);
  };
  const setType = (step: FlowStep, type: FlowStepType) => setDocument(withStepChanged(document, stepOf(type, step)));

  /** The server's flow is this editor's from now on; what was typed meanwhile stays. */
  const took = (saved: FlowDetail, sent: Draft | null) => {
    setBase(saved);
    setImages((now) => ({ ...now, ...saved.images }));
    setTheirs(null);
    setDraft((now) => (sent === null || now === sent ? draftOf(saved) : now));
  };
  const refusal = (err: unknown, saving: boolean) => {
    const now = conflictingFlow(err, workspaceId);
    const issues = refusedIssues(err);
    if (now) {
      setTheirs(now);
      focusLater('[data-flow-conflict] button');
    } else if (issues?.length) {
      setRefused({ document, issues, saving });
      setPressed(saving ? 'save' : 'publish');
      setChecks(true);
      jump(issues[0]);
    } else if (base && flowErrorCode(err) === 'flow_not_found') {
      setBase(null);
      setTheirs(null);
      setVersions(false);
    } else toast({ title: w('errors.title'), description: flowErrorWords(t, w, err), variant: 'destructive' });
  };
  const stopped = (what: 'save' | 'publish', issues: readonly FlowDraftIssue[]): boolean => {
    if (!nameMissing && !issues.length) return false;
    setPressed(what);
    if (nameMissing) focusLater('[data-flow-name]');
    else { setChecks(true); jump(issues[0]); }
    return true;
  };

  const store = async (over: FlowDetail | null): Promise<FlowDetail | null> => {
    const name = draft.name.replace(/\s+/g, ' ').trim();
    try {
      const saved = await change.mutateAsync(over
        ? { do: 'save', id: over.id, version: over.draft_version, ...(name !== over.name ? { name } : {}), draft: document }
        : { do: 'create', name, draft: document });
      took(saved, draft);
      return saved;
    } catch (err) {
      refusal(err, true);
      return null;
    }
  };
  const save = async (over: FlowDetail | null) => {
    if (busy || stopped('save', saving)) return;
    if (await store(over)) {
      setPressed(null);
      toast({ title: w('done.saved') });
    }
  };
  const publish = async () => {
    if (busy || stopped('publish', problems)) return;
    const saved = dirty || !base ? await store(base) : base;
    if (!saved) return;
    try {
      const live = await change.mutateAsync({ do: 'publish', id: saved.id, version: saved.draft_version });
      setBase(live);
      setPressed(null);
      toast({ title: w('done.published') });
    } catch (err) {
      refusal(err, false);
    }
  };
  const restore = async (revision: number) => {
    if (!base || busy) return;
    try {
      took(await change.mutateAsync({ do: 'restore', id: base.id, version: base.draft_version, revision }), null);
      setPressed(null);
      setOpen(null);
      toast({ title: w('done.restored') });
    } catch (err) {
      refusal(err, false);
    }
    setVersions(false);
  };
  const close = () => { if (!busy) askFirst(() => { left(); onClose(); }); };

  const { known } = references;
  const inPlan = (type: FlowStepType) => (type === 'form' ? known.formsPlanned !== false : type === 'ai' ? known.ai !== 'out' : type === 'ticket' ? known.tickets === 'on' : true);
  const contextOf = (step: FlowStep): StepContext => ({
    workspaceId, flowId: base?.id ?? null, doc: document, w, readOnly, images,
    issues: shown.filter((p) => p.step === step.id), articles: references.articles, departments: references.departments,
    onNewStep: addAfter(step),
    onPicture: (cardId, { key, url }) => {
      setImages((now) => ({ ...now, [key]: url }));
      setDocument((now) => {
        const at = flowStep(now, step.id);
        return at?.type === 'cards' ? withStepChanged(now, { ...at, cards: at.cards.map((c) => (c.id === cardId ? { ...c, image_key: key } : c)) }) : now;
      });
    },
  });
  const world = useMemo(() => ({ ...references.world, images }), [references.world, images]);
  const flowProblems = shown.filter((p) => !p.step && p.problem !== 'start_missing');
  const nothingNew = base?.status === 'live' && !base.changed && !dirty;

  return (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent
        dir={dir}
        data-flow-editor={flow.id}
        className="flex h-[calc(100dvh-1rem)] max-h-[calc(100dvh-1rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0 lg:h-[calc(100dvh-3rem)]"
        // A press beside it is no answer to "are you done".
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className="shrink-0 space-y-1 border-b border-border p-4 pe-12 text-start sm:text-start">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-base">
            {w(readOnly ? 'editor.viewTitle' : 'editor.title')}
            {base && <Badge variant={base.status === 'live' ? 'default' : 'secondary'} className="text-[10px]" data-flow-status={base.status}>{w(`status.${base.status}`)}</Badge>}
            {base && base.live_revision !== null && (base.changed || dirty) && <Badge variant="outline" className="text-[10px] font-normal">{w('list.changed')}</Badge>}
          </DialogTitle>
          <DialogDescription className="text-xs">{w(readOnly ? 'lockedNote' : 'editor.description')}</DialogDescription>
        </DialogHeader>

        <div ref={bodyRef} className="grid min-h-0 flex-1 content-start gap-6 overflow-y-auto p-4 lg:grid-cols-[minmax(0,1fr)_400px]">
          <div className="min-w-0 space-y-4">
            {theirs && (
              <div role="alert" data-flow-conflict className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed">
                <p>{w('conflict.title')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" className="h-11 sm:h-8" onClick={() => { took(theirs, null); setPressed(null); setOpen(null); }}>{w('conflict.theirs')}</Button>
                  <Button type="button" size="sm" variant="outline" className="h-11 sm:h-8" disabled={busy} onClick={() => { setBase(theirs); setTheirs(null); void save(theirs); }}>{w('conflict.mine')}</Button>
                </div>
              </div>
            )}
            {!base && <p role="alert" data-flow-gone className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">{w('gone')}</p>}

            <div className="space-y-1">
              <Label htmlFor={`${id}-name`} className="text-xs font-medium">{w('editor.name')}</Label>
              <Input
                id={`${id}-name`} data-flow-name dir="auto" maxLength={FLOW_LIMITS.name} disabled={readOnly} value={draft.name} className="h-11 sm:h-10"
                aria-invalid={(!!pressed && nameMissing) || undefined} aria-describedby={`${id}-name-says`}
                onChange={(e) => { const name = e.target.value; setDraft((now) => ({ ...now, name })); }}
              />
              <p id={`${id}-name-says`} className={cn('text-[11px]', pressed && nameMissing ? 'text-destructive' : 'text-muted-foreground')}>
                {w(pressed && nameMissing ? 'editor.nameRequired' : 'editor.nameHint')}
              </p>
            </div>

            {starts && <FlowStartsNote w={w} starts={starts} />}
            {!readOnly && <FlowChecks w={w} doc={document} problems={problems} warnings={warnings} open={checks} onOpen={setChecks} onJump={jump} />}

            {document.steps.length > 0 && (
              <div className="space-y-1">
                <Label htmlFor={`${id}-start`} className="text-xs font-medium">{w('editor.start')}</Label>
                <Select value={flowStep(document, document.start) ? document.start : ''} disabled={readOnly} onValueChange={(start) => { if (start) setDocument({ ...document, start }); }}>
                  <SelectTrigger id={`${id}-start`} data-flow-start className="h-11 text-xs sm:h-9" aria-invalid={(!!pressed && !flowStep(document, document.start)) || undefined}><SelectValue placeholder={w('editor.startNone')} /></SelectTrigger>
                  <SelectContent>
                    {document.steps.map((step, i) => <SelectItem key={step.id} value={step.id}><span dir="auto">{w('target.step', { n: i + 1, name: stepName(step, w(`types.${step.type}`)) })}</span></SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            <section aria-labelledby={`${id}-steps`} className="space-y-2">
              <h3 id={`${id}-steps`} className="text-xs font-medium">{w('editor.steps')}</h3>
              {!document.steps.length && <p className="text-xs text-muted-foreground">{w('editor.stepsEmpty')}</p>}
              <ol className="space-y-2">
                {document.steps.map((step, index) => (
                  <StepCard
                    key={step.id} context={contextOf(step)} step={step} index={index} first={document.start === step.id} open={open === step.id}
                    warned={warnings.some((one) => one.step === step.id)} forms={references.forms}
                    types={FLOW_STEP_TYPES.filter((type) => type === step.type || inPlan(type))}
                    onToggle={() => setOpen(open === step.id ? null : step.id)}
                    onChange={(next) => setDocument((now) => withStepChanged(now, next))}
                    onType={(type) => {
                      if (type === step.type) return;
                      if (stepIsFilled({ ...step, text: '' })) setAsking({ do: 'type', step, type });
                      else setType(step, type);
                    }}
                    onMove={(to) => move(index, to)}
                    onRemove={() => { if (stepIsFilled(step)) setAsking({ do: 'remove', step }); else remove(step); }}
                  />
                ))}
              </ol>
              <p role="status" className="sr-only">{say}</p>
              {flowProblems.map((p) => <p key={p.problem} role="alert" className="text-xs text-destructive">{problemWords(w, p.problem)}</p>)}
              {!readOnly && (roomForStep(document) ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="outline" size="sm" data-add-step className="h-11 sm:h-9"><Plus className="me-1 h-3.5 w-3.5" aria-hidden />{w('editor.addStep')}</Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="max-h-[min(26rem,var(--radix-dropdown-menu-content-available-height))] w-72 overflow-y-auto"
                    onCloseAutoFocus={(e) => {
                      if (!added) return;
                      e.preventDefault();
                      focusLater(inStep(added, '[data-step-text]'));
                      setAdded(null);
                    }}
                  >
                    {FLOW_STEP_TYPES.filter(inPlan).map((type) => {
                      const Icon = STEP_ICONS[type];
                      return (
                        <DropdownMenuItem key={type} data-add-step-type={type} className="items-start gap-2" onSelect={() => add(type)}>
                          <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                          <span className="min-w-0">{w(`types.${type}`)}<span className="block text-[11px] text-muted-foreground">{w(`typeHints.${type}`, { actions: FLOW_LIMITS.cardActions })}</span></span>
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : <p className="text-[11px] text-muted-foreground">{w('editor.stepsFull', { max: FLOW_LIMITS.steps })}</p>)}
            </section>
          </div>

          <FlowPreview workspaceId={workspaceId} doc={document} world={world} languages={languages} language={language} />
        </div>

        <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t border-border p-4 sm:space-x-0">
          {base && (
            <Button type="button" variant="ghost" className="me-auto h-11 w-11 px-0 sm:h-10 sm:w-auto sm:px-4" data-flow-versions-open disabled={busy} onClick={() => setVersions(true)}>
              <History className="h-4 w-4 sm:me-1.5" aria-hidden /><span className="sr-only sm:not-sr-only">{w('editor.versions')}</span>
            </Button>
          )}
          <Button type="button" variant="outline" className="h-11 sm:h-10" data-flow-close disabled={busy} onClick={close}>{w('editor.close')}</Button>
          {!readOnly && (
            <>
              <Button type="button" variant="outline" data-flow-save className="h-11 sm:h-10" disabled={busy || !!theirs || !dirty} onClick={() => void save(base)}>
                {(doing === 'save' || doing === 'create') && <Loader2 className="me-1.5 h-4 w-4 animate-spin" aria-hidden />}{w(doing === 'save' || doing === 'create' ? 'editor.saving' : 'editor.save')}
              </Button>
              <Button type="button" data-flow-publish className="h-11 sm:h-10" disabled={busy || !!theirs || nothingNew} onClick={() => void publish()}>
                {doing === 'publish' && <Loader2 className="me-1.5 h-4 w-4 animate-spin" aria-hidden />}{w(doing === 'publish' ? 'editor.publishing' : 'editor.publish')}
              </Button>
            </>
          )}
        </DialogFooter>

        {versions && base && (
          <FlowVersions
            workspaceId={workspaceId} flow={base} unsaved={dirty} readOnly={readOnly}
            busy={change.isPending && change.variables?.do === 'restore' ? change.variables.revision : null}
            onRestore={(revision) => void restore(revision)} onClose={() => setVersions(false)}
          />
        )}
        <AlertDialog open={!!asking} onOpenChange={(next) => { if (!next) setAsking(null); }}>
          {asking && (
            <AlertDialogContent dir={dir}>
              <AlertDialogHeader>
                <AlertDialogTitle>{w(asking.do === 'remove' ? 'editor.ask.removeTitle' : 'editor.ask.changeTitle', { n: numberOf(document, asking.step.id) })}</AlertDialogTitle>
                <AlertDialogDescription>{w(asking.do === 'remove' ? 'editor.ask.removeBody' : 'editor.ask.changeBody')}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{w('editor.ask.cancel')}</AlertDialogCancel>
                <AlertDialogAction onClick={() => { if (asking.do === 'remove') remove(asking.step); else setType(asking.step, asking.type); }}>{w('editor.ask.confirm')}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          )}
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
