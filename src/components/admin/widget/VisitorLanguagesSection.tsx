/**
 * Super Admin → Widget settings → Widget templates, under the catalog: the
 * languages visitors may read the chat and the call widget in
 * (GET / PUT /api/admin/visitor-languages, shared/visitorLanguages.ts).
 *
 * Each language is off, in preview (seen here only) or published
 * (docs/visitor-widget/P2C.md §6). The published ones in the order a widget
 * lists them, then those in preview, then the rest, each with its own name,
 * its name in the dashboard's language, who read its translation and what the
 * automatic checks say; the language for when nothing else decides. A
 * language whose words did not pass cannot be published, and a machine
 * translation asks first. One save for the whole list. With nothing published
 * the widgets speak the platform's own languages, as they did before this
 * list existed. Before migration 461 the page is read only.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { AlertTriangle, ArrowDown, ArrowUp, Eye, Info, Languages, Loader2 } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import { AdminPanel } from '@/components/admin/AdminUi';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import {
  useAdminVisitorLanguages,
  useSaveAdminVisitorLanguages,
  visitorLanguageErrorText,
  visitorLanguageLabel,
  visitorLanguageNames,
  VisitorLanguagesError,
  type AdminVisitorLanguage,
  type AdminVisitorLanguages,
} from '@/hooks/useVisitorLanguages';
import {
  VISITOR_LANGUAGE_STATES, visitorLanguageState, withVisitorLanguageState, type VisitorLanguagePolicy, type VisitorLanguageState,
} from '../../../../shared/visitorLanguages';
import { mayPublish } from '../../../../shared/visitorLanguageReview';
import { VisitorLanguageChecks } from './VisitorLanguageChecks';
import { VisitorLanguagePreview } from './VisitorLanguagePreview';
import { VisitorMailSwitch } from './VisitorMailSwitch';

type Draft = VisitorLanguagePolicy;

/** `preview` only from a backend that keeps one: an older one refuses the key. */
const draftOf = (data: AdminVisitorLanguages): Draft => ({
  enabled: data.enabled,
  ...(data.preview ? { preview: data.preview } : {}),
  fallback: data.fallback,
});
const inPreview = (draft: Draft) => draft.preview ?? [];
/** The published list is in the widget's order; the preview's has none. */
const sameDraft = (a: Draft, b: Draft) =>
  a.fallback === b.fallback && a.enabled.join() === b.enabled.join() && [...inPreview(a)].sort().join() === [...inPreview(b)].sort().join();
/** The fallback select's value for "the first one in the list" (null on the server). */
const FIRST = 'first';

export function VisitorLanguagesSection() {
  const { t, locale } = useTranslation();
  const { data, isLoading, error, refetch, isFetching } = useAdminVisitorLanguages();
  const save = useSaveAdminVisitorLanguages();
  const [draft, setDraft] = useState<Draft | null>(null);
  /** A machine translation about to be published: asked once. */
  const [asking, setAsking] = useState<AdminVisitorLanguage | null>(null);
  const [looking, setLooking] = useState<AdminVisitorLanguage | null>(null);

  // A new answer refills the form only while it holds no unsaved edit.
  const seeded = useRef<Draft | null>(null);
  useEffect(() => {
    if (!data) return;
    const next = draftOf(data);
    const before = seeded.current;
    seeded.current = next;
    setDraft((current) => (!current || !before || sameDraft(current, before) ? next : current));
  }, [data]);

  const dirty = !!data && !!draft && !sameDraft(draft, draftOf(data));
  useUnsavedChanges(dirty);
  const byId = useMemo(() => new Map((data?.languages ?? []).map((language) => [language.id, language])), [data]);

  // A language moves to another list with its state: the focus goes with it.
  const moved = useRef<string | null>(null);
  useEffect(() => {
    if (!moved.current) return;
    const at = document.querySelector<HTMLElement>(`[data-visitor-language="${moved.current}"] [role="radio"][aria-checked="true"]`);
    moved.current = null;
    at?.focus();
  }, [draft]);

  if (isLoading || (!draft && !error)) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <p className="text-sm text-muted-foreground">{t('visitorLanguages.admin.loading')}</p>
          <Skeleton className="h-32 w-full rounded-xl" />
        </CardContent>
      </Card>
    );
  }
  if (!data || !draft) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <p className="text-sm font-medium text-destructive">{t('visitorLanguages.admin.loadFailed')}</p>
          <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching}>{t('visitorLanguages.admin.retry')}</Button>
        </CardContent>
      </Card>
    );
  }

  const readOnly = !data.ready || save.isPending;
  const chosen = draft.enabled.map((id) => byId.get(id)).filter((l): l is AdminVisitorLanguage => !!l);
  const previewing = data.languages.filter((language) => inPreview(draft).includes(language.id));
  const others = data.languages.filter((language) => visitorLanguageState(draft, language.id) === 'disabled');
  const regionMissing = draft.enabled.length ? data.regionLanguages.filter((id) => !draft.enabled.includes(id)) : [];

  const setState = (id: string, state: VisitorLanguageState) => {
    moved.current = id;
    const next = withVisitorLanguageState(draft, id, state);
    // An emptied preview is sent as such: without the key the server keeps the one it has.
    setDraft(data.preview ? { ...next, preview: inPreview(next) } : next);
  };
  const choose = (language: AdminVisitorLanguage, state: VisitorLanguageState) => {
    if (state === 'published' && language.review === 'machine' && !data.enabled.includes(language.id)) setAsking(language);
    else setState(language.id, state);
  };
  /** Why a language cannot be in a state it is not in now. */
  const stateBlocked = (language: AdminVisitorLanguage, state: VisitorLanguageState): boolean => {
    if (state === 'disabled' || visitorLanguageState(draft, language.id) === state) return false;
    if (!language.shipped || (state === 'preview' && !data.preview)) return true;
    // One published already is never refused; an older backend says nothing of the checks.
    return state === 'published' && !data.enabled.includes(language.id) && language.checks !== undefined && !mayPublish(language.checks);
  };
  const move = (index: number, by: -1 | 1) => {
    const enabled = [...draft.enabled];
    const [id] = enabled.splice(index, 1);
    enabled.splice(index + by, 0, id);
    setDraft({ ...draft, enabled });
  };
  const onSave = () => save.mutate(draft, {
    onSuccess: (stored) => {
      setDraft(draftOf(stored));
      toast({ title: t('visitorLanguages.admin.saved'), description: t('visitorLanguages.admin.savedHint') });
    },
    onError: (err) => toast({
      title: t('visitorLanguages.admin.saveFailed'),
      description: (err instanceof VisitorLanguagesError ? visitorLanguageErrorText(t, err.code, err.language) : null) ?? t('visitorLanguages.errors.generic'),
      variant: 'destructive',
    }),
  });

  const row = (language: AdminVisitorLanguage, index: number | null) => {
    const state = visitorLanguageState(draft, language.id);
    const label = visitorLanguageLabel(language.id, locale);
    return (
      <li key={language.id} data-visitor-language={language.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-3 py-3 sm:px-4">
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
            <bdi lang={language.id}>{language.name}</bdi>
            {label !== language.name && <bdi className="text-xs font-normal text-muted-foreground">{label}</bdi>}
          </div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {language.builtIn ? t('visitorLanguages.admin.builtIn')
              : !language.shipped ? t('visitorLanguages.admin.notShipped')
                : t(language.review === 'native' ? 'visitorLanguages.admin.native' : 'visitorLanguages.admin.machine')}
          </p>
          <VisitorLanguageChecks language={language} published={data.enabled.includes(language.id)} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {index !== null && (
            <>
              <Button type="button" variant="ghost" size="icon" className="h-9 w-9" disabled={readOnly || index === 0}
                aria-label={t('visitorLanguages.admin.moveUp', { language: language.name })} onClick={() => move(index, -1)}>
                <ArrowUp className="h-4 w-4" />
              </Button>
              <Button type="button" variant="ghost" size="icon" className="h-9 w-9" disabled={readOnly || index === chosen.length - 1}
                aria-label={t('visitorLanguages.admin.moveDown', { language: language.name })} onClick={() => move(index, 1)}>
                <ArrowDown className="h-4 w-4" />
              </Button>
            </>
          )}
          {language.shipped && (
            <Button type="button" variant="outline" size="sm" className="h-9" aria-label={t('visitorLanguages.admin.checkOf', { language: language.name })} onClick={() => setLooking(language)}>
              <Eye className="me-1 h-3.5 w-3.5" aria-hidden />{t('visitorLanguages.admin.check')}
            </Button>
          )}
          <RadioGroupPrimitive.Root
            aria-label={t('visitorLanguages.admin.stateOf', { language: language.name })}
            value={state}
            disabled={readOnly}
            onValueChange={(next) => choose(language, next as VisitorLanguageState)}
            className="flex rounded-lg border border-border bg-secondary/40 p-0.5"
          >
            {VISITOR_LANGUAGE_STATES.map((one) => (
              <RadioGroupPrimitive.Item
                key={one}
                value={one}
                data-state-option={one}
                disabled={readOnly || stateBlocked(language, one)}
                className={cn(
                  'h-8 rounded-md px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  'disabled:cursor-not-allowed disabled:opacity-50',
                  state === one
                    ? one === 'published' ? 'bg-primary font-medium text-primary-foreground' : 'bg-background font-medium shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t(`visitorLanguages.admin.states.${one}` as TranslationKey)}
              </RadioGroupPrimitive.Item>
            ))}
          </RadioGroupPrimitive.Root>
        </div>
      </li>
    );
  };

  return (
    <div data-visitor-languages className="space-y-6">
      <AdminPanel
        icon={Languages}
        title={t('visitorLanguages.admin.title')}
        description={t('visitorLanguages.admin.description')}
        footer={(
          <Button onClick={onSave} disabled={readOnly || !dirty}>
            {save.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {save.isPending ? t('visitorLanguages.admin.saving') : t('visitorLanguages.admin.save')}
          </Button>
        )}
      >
        <div className="space-y-4">
          {!data.ready && (
            <p className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              <span>{t('visitorLanguages.admin.migrationNote')}</span>
            </p>
          )}
          {!draft.enabled.length && (
            <p className="text-xs leading-relaxed text-muted-foreground">{t('visitorLanguages.admin.offNote', { languages: visitorLanguageNames(data.regionLanguages) })}</p>
          )}
          {regionMissing.length > 0 && (
            <p role="status" className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              <span>{t('visitorLanguages.admin.regionMissing', { languages: visitorLanguageNames(regionMissing) })}</span>
            </p>
          )}
          <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <Info className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>{t('visitorLanguages.admin.keepsNote', { languages: visitorLanguageNames(data.regionLanguages) })}</span>
          </p>

          {chosen.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-medium">{t('visitorLanguages.admin.chosen')}</h4>
              <ol className="divide-y rounded-xl border">{chosen.map(row)}</ol>
              <div className="space-y-1.5 pt-2">
                <Label htmlFor="visitor-language-fallback" className="text-xs font-medium">{t('visitorLanguages.admin.fallback')}</Label>
                <Select
                  value={draft.fallback ?? FIRST}
                  disabled={readOnly}
                  onValueChange={(v) => setDraft({ ...draft, fallback: v === FIRST ? null : v })}
                >
                  <SelectTrigger id="visitor-language-fallback" className="w-full sm:w-80"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={FIRST}>{t('visitorLanguages.admin.fallbackFirst', { language: chosen[0].name })}</SelectItem>
                    {chosen.map((language) => <SelectItem key={language.id} value={language.id}>{language.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-[11px] leading-relaxed text-muted-foreground">{t('visitorLanguages.admin.fallbackHint')}</p>
              </div>
            </section>
          )}
          {previewing.length > 0 && (
            <section className="space-y-2" data-visitor-languages-preview>
              <h4 className="text-xs font-medium">{t('visitorLanguages.admin.previewing')}</h4>
              <ul className="divide-y rounded-xl border">{previewing.map((language) => row(language, null))}</ul>
            </section>
          )}
          {others.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-medium">{t('visitorLanguages.admin.others')}</h4>
              <ul className="divide-y rounded-xl border">{others.map((language) => row(language, null))}</ul>
            </section>
          )}
        </div>
      </AdminPanel>
      <VisitorMailSwitch data={data} />

      <AlertDialog open={!!asking} onOpenChange={(open) => { if (!open) setAsking(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking ? t('visitorLanguages.admin.confirmTitle', { language: asking.name }) : ''}</AlertDialogTitle>
            <AlertDialogDescription>{t('visitorLanguages.admin.confirmMachine')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('visitorLanguages.admin.confirmCancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (asking) setState(asking.id, 'published'); }}>{t('visitorLanguages.admin.confirmPublish')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {looking && <VisitorLanguagePreview language={looking} edition={data.edition} onClose={() => setLooking(null)} />}
    </div>
  );
}
