/**
 * The editor of one form (docs/visitor-widget/P3A.md §7): its fields, in the
 * order visitors get them, beside what they will see. Nothing is saved until
 * Save is pressed; leaving with changes asks first. A form somebody else
 * changed meanwhile is never overwritten without a word.
 */
import { useId, useMemo, useRef, useState, type DragEvent } from 'react';
import { AlertCircle, GripVertical, Loader2, Lock, Plus } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { toPersianDigits } from '@/lib/persian-digits';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import { useWidgetFormChanges } from '@/hooks/useWidgetForms';
import { askFirst, sameInput, useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { conflictingForm, formErrorCode, refusedPart, type WidgetForm } from '@/lib/widget-forms-api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  EMPTY_FORM_DOCUMENT, FORM_FIELD_TYPES, FORM_LIMITS, fieldAllowedIn, fieldSaveTarget,
  type FormDocument, type FormFieldType, type FormOption, type FormPlacement,
} from '../../../shared/widgetForms';
import { FORM_WORDS } from '../../../shared/widgetFormWords';
import { FIELD_ICONS } from './fieldIcons';
import { FieldSettings, SensitiveNote } from './FieldSettings';
import { SAID_AT_ONCE, draftProblems, draftPublicForm, fieldsLeft, moved, newField, type DraftProblem } from './formDraft';
import { ModulePreview } from './ModulePreview';
import { usePreviewLook, usePreviewWords } from './usePreviewLook';
import { formErrorWords, formWord, problemWords } from './words';

/** A field the platform asks itself; null in a form for the chat, which has none. */
export interface BuiltInField { key: 'name' | 'email' | 'phone' | 'message'; required: boolean }

export interface FormEditorProps {
  workspaceId: string;
  placement: FormPlacement;
  /** Null: a new one. */
  form: WidgetForm | null;
  builtIn: BuiltInField[] | null;
  departments: readonly FormOption[];
  /** The widget takes files now. */
  attachments: boolean;
  /** The language of the preview: the one the widget speaks. */
  language: string;
  readOnly: boolean;
  onClose: () => void;
}

/** Of these a form has one at most (shared/widgetForms.ts). */
const ONE_ONLY: readonly FormFieldType[] = ['department', 'contact_preference', 'attachment'];

type Draft = { name: string; document: FormDocument };
const draftOf = (form: WidgetForm | null): Draft => ({ name: form?.name ?? '', document: form?.document ?? { ...EMPTY_FORM_DOCUMENT, fields: [] } });

export function FormEditor({ workspaceId, placement, form, builtIn, departments, attachments, language, readOnly, onClose }: FormEditorProps) {
  const { t, dir, locale } = useTranslation();
  const w = (key: string, params?: Record<string, string | number>) => formWord(t, key, params);
  const num = (n: number) => (locale === 'fa' ? toPersianDigits(String(n)) : n);
  const id = useId();
  const listRef = useRef<HTMLOListElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { save } = useWidgetFormChanges(workspaceId);

  /** What the server holds, as far as this editor knows. */
  const [base, setBase] = useState(form);
  const [draft, setDraft] = useState(() => draftOf(form));
  const [open, setOpen] = useState<string | null>(null);
  const [pressed, setPressed] = useState(false);
  const [refused, setRefused] = useState<{ document: FormDocument; problem: DraftProblem } | null>(null);
  const [theirs, setTheirs] = useState<WidgetForm | null>(null);
  const [gone, setGone] = useState(false);
  const [say, setSay] = useState('');
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const { document } = draft;
  const chat = placement === 'chat';
  const dirty = !readOnly && !sameInput(draft, draftOf(base));
  const left = useUnsavedChanges(dirty);
  const problems = useMemo(() => {
    const own = draftProblems(document, placement);
    // The server's word on exactly this text, where the page saw nothing wrong.
    return refused && refused.document === document && !own.length ? [refused.problem] : own;
  }, [document, placement, refused]);
  const shown = problems.filter((p) => pressed || SAID_AT_ONCE.has(p.problem));
  const nameMissing = chat && !draft.name.trim();

  const change = (next: Partial<FormDocument>) => setDraft((now) => ({ ...now, document: { ...now.document, ...next } }));
  /** The first of them that is there once what was just changed is drawn. */
  const focusLater = (...selectors: string[]) => requestAnimationFrame(() => {
    for (const selector of selectors) {
      const el = bodyRef.current?.querySelector<HTMLElement>(selector);
      if (el) { el.focus(); return; }
    }
  });

  const add = (type: FormFieldType) => {
    const field = newField(type, document.fields, type === 'contact_preference' ? w('notes.contactLabel') : '');
    change({ fields: [...document.fields, field] });
    setOpen(field.id);
    setAdded(field.id);
  };
  // The menu gives the focus back to its button as it closes; the new field takes it from there.
  const [added, setAdded] = useState<string | null>(null);

  const move = (from: number, to: number) => {
    if (to < 0 || to >= document.fields.length || from === to) return;
    const field = document.fields[from];
    change({ fields: moved(document.fields, from, to) });
    setSay(w('editor.moved', { n: num(to + 1) }));
    requestAnimationFrame(() => {
      // The pressed button is disabled at an end: the other one keeps the focus.
      const row = listRef.current?.querySelector(`[data-form-field="${field.id}"]`);
      if (!row?.querySelector('[data-field-move]:focus:not(:disabled)')) row?.querySelector<HTMLButtonElement>('[data-field-move]:not(:disabled)')?.focus();
    });
  };
  const drop = (e: DragEvent, onto: string) => {
    if (!dragged) return;
    e.preventDefault();
    const from = document.fields.findIndex((f) => f.id === dragged);
    const to = document.fields.findIndex((f) => f.id === onto);
    setDragged(null);
    setOver(null);
    if (from >= 0 && to >= 0) move(from, to);
  };

  const showProblem = (first: DraftProblem | undefined) => {
    setPressed(true);
    if (nameMissing) { focusLater('[data-form-name]'); return; }
    if (first?.field) setOpen(first.field);
    if (first?.field) focusLater(`[data-form-field="${first.field}"] [aria-invalid="true"]`, `[data-form-field="${first.field}"] [data-field-label]`);
    else focusLater(first?.at ? `[data-form-text="${first.at}"]` : '[data-add-field]');
  };

  const store = async (over: WidgetForm | null) => {
    if (save.isPending) return;
    if (nameMissing || problems.length) { showProblem(problems[0]); return; }
    const name = chat ? draft.name.replace(/\s+/g, ' ').trim() : base?.name || w(`${placement}.name`);
    try {
      await save.mutateAsync(over
        ? { update: over, ...(name !== over.name ? { name } : {}), document }
        : { create: { placement, name, document } });
      left();
      toast({ title: w('editor.saved') });
      onClose();
    } catch (err) {
      const now = conflictingForm(err);
      const part = refusedPart(err);
      if (now) setTheirs(now);
      else if (part) {
        setRefused({ document, problem: part });
        showProblem(part);
      } else if (over && formErrorCode(err) === 'form_not_found') {
        setBase(null);
        setTheirs(null);
        setGone(true);
      } else toast({ title: w('errors.title'), description: formErrorWords(t, err), variant: 'destructive' });
    }
  };

  const close = () => { if (!save.isPending) askFirst(() => { left(); onClose(); }); };

  const noteOf = (type: FormFieldType): string | null => {
    if (type === 'department') return departments.length > 1 ? null : w('notes.departments');
    if (type === 'attachment') return attachments ? null : w('notes.attachments');
    return type === 'contact_preference' ? w('notes.contact') : null;
  };

  const textProblem = (at: string) => {
    const found = shown.find((p) => !p.field && p.at === at);
    return found ? problemWords(t, found.problem) : null;
  };
  const formProblem = shown.find((p) => !p.field && !p.at);

  return (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent
        dir={dir}
        data-form-editor={placement}
        className="flex h-[calc(100dvh-1rem)] max-w-5xl flex-col gap-0 overflow-hidden p-0 lg:h-auto lg:max-h-[calc(100dvh-3rem)]"
        // A press beside it is no answer to "are you done".
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className="shrink-0 space-y-1 border-b border-border p-4 pe-12 text-start sm:text-start">
          <DialogTitle className="text-base">
            {chat ? w(readOnly ? 'editor.viewTitle' : base ? 'editor.editTitle' : 'editor.newTitle') : w(`${placement}.title`)}
          </DialogTitle>
          <DialogDescription className="text-xs">{readOnly ? w('lockedNote') : w('editor.description')}</DialogDescription>
        </DialogHeader>

        <div ref={bodyRef} className="grid min-h-0 flex-1 gap-6 overflow-y-auto p-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-4">
            {theirs && (
              <div role="alert" data-form-conflict className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed">
                <p>{w('conflict.title')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => { setBase(theirs); setDraft(draftOf(theirs)); setTheirs(null); setPressed(false); setOpen(null); }}>{w('conflict.theirs')}</Button>
                  <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => { setBase(theirs); setTheirs(null); void store(theirs); }}>{w('conflict.mine')}</Button>
                </div>
              </div>
            )}
            {gone && <p role="alert" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">{w('gone')}</p>}

            {chat && (
              <div className="space-y-1">
                <Label htmlFor={`${id}-name`} className="text-xs font-medium">{w('editor.name')}</Label>
                <Input
                  id={`${id}-name`} data-form-name dir="auto" maxLength={FORM_LIMITS.name} disabled={readOnly} value={draft.name}
                  aria-invalid={(pressed && nameMissing) || undefined} aria-describedby={`${id}-name-says`}
                  onChange={(e) => { const name = e.target.value; setDraft((now) => ({ ...now, name })); }}
                />
                <p id={`${id}-name-says`} className={cn('text-[11px]', pressed && nameMissing ? 'text-destructive' : 'text-muted-foreground')}>
                  {w(pressed && nameMissing ? 'editor.nameRequired' : 'editor.nameHint')}
                </p>
              </div>
            )}

            {builtIn && (
              <section aria-label={w('editor.builtin')} className="space-y-2 rounded-lg border border-border/70 bg-muted/30 p-3">
                <p className="flex items-center gap-1.5 text-xs font-medium"><Lock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />{w('editor.builtin')}</p>
                {builtIn.length ? (
                  <ul className="flex flex-wrap gap-1.5" data-built-in>
                    {builtIn.map((field) => (
                      <li key={field.key}>
                        <Badge variant="outline" className="gap-1 text-[11px] font-normal">
                          {field.key === 'message' ? w('editor.message') : t(`widgetPage.prechat.${field.key}` as TranslationKey)}
                          <span className="text-muted-foreground">· {w(`states.${field.required ? 'required' : 'optional'}`)}</span>
                        </Badge>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-[11px] text-muted-foreground">{w('editor.builtinNone')}</p>}
                <p className="text-[11px] text-muted-foreground">{w('editor.builtinHint')}</p>
              </section>
            )}

            <div className="space-y-1">
              <Label htmlFor={`${id}-title`} className="text-xs font-medium">{w(chat ? 'editor.headingChat' : 'editor.heading')}</Label>
              <Input id={`${id}-title`} data-form-text="title" dir="auto" maxLength={FORM_LIMITS.title} disabled={readOnly} value={document.title} aria-invalid={!!textProblem('title') || undefined} onChange={(e) => change({ title: e.target.value })} />
              {textProblem('title') && <p className="text-[11px] text-destructive">{textProblem('title')}</p>}
              <SensitiveNote text={document.title} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-intro`} className="text-xs font-medium">{w('editor.intro')}</Label>
              <Textarea id={`${id}-intro`} data-form-text="intro" dir="auto" rows={2} maxLength={FORM_LIMITS.intro} disabled={readOnly} value={document.intro} aria-invalid={!!textProblem('intro') || undefined} onChange={(e) => change({ intro: e.target.value })} />
              {textProblem('intro') && <p className="text-[11px] text-destructive">{textProblem('intro')}</p>}
              <SensitiveNote text={document.intro} />
            </div>

            <section aria-labelledby={`${id}-fields`} className="space-y-2">
              <h3 id={`${id}-fields`} className="text-xs font-medium">{w('editor.fields')}</h3>
              {!document.fields.length && <p className="text-xs text-muted-foreground">{w('editor.fieldsEmpty')}</p>}
              <ol ref={listRef} className="space-y-2">
                {document.fields.map((field, index) => {
                  const own = shown.filter((p) => p.field === field.id);
                  const target = fieldSaveTarget(field.type);
                  return (
                    <li
                      key={field.id}
                      data-form-field={field.id}
                      data-field-type={field.type}
                      className={cn('space-y-2 rounded-lg border bg-card p-2', own.length ? 'border-destructive/60' : 'border-border/70', over === field.id && dragged !== field.id && 'ring-2 ring-primary', dragged === field.id && 'opacity-50')}
                      onDragOver={(e) => { if (dragged) { e.preventDefault(); setOver(field.id); } }}
                      onDrop={(e) => drop(e, field.id)}
                    >
                      <FieldSettings
                        field={field} index={index} count={document.fields.length} placement={placement}
                        open={open === field.id} readOnly={readOnly} problems={own} note={noteOf(field.type)}
                        saveTaken={!!target && document.fields.some((f) => f.id !== field.id && f.saveTo === target)}
                        handle={!readOnly && document.fields.length > 1 && (
                          <span
                            draggable aria-hidden data-field-handle title={w('editor.drag', { n: num(index + 1) })}
                            className="hidden cursor-grab p-1 text-muted-foreground sm:block"
                            onDragStart={(e) => {
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', field.id);
                              const row = e.currentTarget.closest('li');
                              if (row) e.dataTransfer.setDragImage?.(row, 12, 12);
                              setDragged(field.id);
                            }}
                            onDragEnd={() => { setDragged(null); setOver(null); }}
                          >
                            <GripVertical className="h-4 w-4" />
                          </span>
                        )}
                        onToggle={() => setOpen(open === field.id ? null : field.id)}
                        onChange={(next) => change({ fields: document.fields.map((f) => (f.id === field.id ? next : f)) })}
                        onMove={(to) => move(index, to)}
                        onRemove={() => {
                          change({ fields: document.fields.filter((f) => f.id !== field.id) });
                          focusLater('[data-add-field]');
                        }}
                      />
                    </li>
                  );
                })}
              </ol>
              <p role="status" className="sr-only">{say}</p>
              {formProblem && <p role="alert" className="text-xs text-destructive">{problemWords(t, formProblem.problem)}</p>}
              {!readOnly && (fieldsLeft(document) ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="outline" size="sm" data-add-field className="h-11 sm:h-9"><Plus className="me-1 h-3.5 w-3.5" aria-hidden />{w('editor.addField')}</Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto"
                    onCloseAutoFocus={(e) => {
                      if (!added) return;
                      e.preventDefault();
                      focusLater(`[data-form-field="${added}"] [data-field-label]`);
                      setAdded(null);
                    }}
                  >
                    {FORM_FIELD_TYPES.filter((type) => fieldAllowedIn(type, placement)).map((type) => {
                      const Icon = FIELD_ICONS[type];
                      const used = ONE_ONLY.includes(type) && document.fields.some((f) => f.type === type);
                      return (
                        <DropdownMenuItem key={type} data-add-field-type={type} disabled={used} className="gap-2" onSelect={() => add(type)}>
                          <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                          <span className="min-w-0">{w(`types.${type}`)}{used && <span className="block text-[11px] text-muted-foreground">{w('editor.used')}</span>}</span>
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : <p className="text-[11px] text-muted-foreground">{w('editor.fieldsFull', { max: FORM_LIMITS.fields })}</p>)}
              {!readOnly && <p className="text-[11px] leading-relaxed text-muted-foreground">{w('editor.privacyNote')}</p>}
            </section>
          </div>

          <FormPreview workspaceId={workspaceId} document={document} placement={placement} departments={departments} attachments={attachments} language={language} />
        </div>

        <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t border-border p-4 sm:space-x-0">
          {pressed && (problems.length > 0 || nameMissing) && (
            <p role="status" className="me-auto flex items-center gap-1.5 text-xs text-destructive"><AlertCircle className="h-3.5 w-3.5" aria-hidden />{w('editor.fix')}</p>
          )}
          <Button type="button" variant="outline" className="h-11 sm:h-10" data-form-close disabled={save.isPending} onClick={close}>{w('editor.close')}</Button>
          {!readOnly && (
            <Button type="button" data-form-save className="h-11 sm:h-10" disabled={save.isPending || !!theirs || (!!base && !dirty)} onClick={() => void store(base)}>
              {save.isPending && <Loader2 className="me-1.5 h-4 w-4 animate-spin" aria-hidden />}{w(save.isPending ? 'editor.saving' : 'editor.save')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FormPreview({ workspaceId, document, placement, departments, attachments, language }: {
  workspaceId: string;
  document: FormDocument;
  placement: FormPlacement;
  departments: readonly FormOption[];
  attachments: boolean;
  language: string;
}) {
  const { t } = useTranslation();
  const visitors = usePreviewLook(workspaceId, language);
  const look = useMemo(() => ({ ...visitors, placement }), [visitors, placement]);
  const words = usePreviewWords(language);
  const form = useMemo(() => draftPublicForm('preview', document, placement, { attachments, departments }), [document, placement, attachments, departments]);
  const draw = useMemo(() => words && {
    form, words,
    // In the pre-chat and leave-a-message forms the button is the form's own around it.
    ...(placement === 'chat' ? { actions: { submit: words.send } } : {}),
    file: { maxMb: 10, accept: '' },
  }, [form, words, placement]);
  return (
    <section aria-label={formWord(t, 'preview.title')} className="min-w-0 space-y-2 lg:sticky lg:top-0 lg:self-start">
      <p className="text-xs font-medium">{formWord(t, 'preview.title')}</p>
      {form.fields.length
        ? <ModulePreview look={look} draw={draw || undefined} />
        : <p className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">{formWord(t, 'preview.empty')}</p>}
      <p className="text-[11px] text-muted-foreground">{formWord(t, 'preview.hint')}</p>
    </section>
  );
}
