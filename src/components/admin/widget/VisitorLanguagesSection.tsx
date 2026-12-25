/**
 * Super Admin → Widget settings → Widget templates, under the catalog: the
 * languages visitors may read the chat and the call widget in
 * (GET / PUT /api/admin/visitor-languages, shared/visitorLanguages.ts).
 *
 * The chosen ones in the order a widget lists them, then the rest, each with
 * its own name, its English name and who read its translation; the language
 * for when nothing else decides. One save for the whole list. With nothing
 * chosen the widgets speak the platform's own languages, as they did before
 * this list existed. Before migration 449 the page is read only.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, Info, Languages, Loader2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { toast } from '@/hooks/use-toast';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import {
  useAdminVisitorLanguages,
  useSaveAdminVisitorLanguages,
  visitorLanguageErrorText,
  visitorLanguageName,
  VisitorLanguagesError,
  type AdminVisitorLanguage,
  type AdminVisitorLanguages,
} from '@/hooks/useVisitorLanguages';

interface Draft { enabled: string[]; fallback: string | null }

const draftOf = (data: AdminVisitorLanguages): Draft => ({ enabled: data.enabled, fallback: data.fallback });
const sameDraft = (a: Draft, b: Draft) => a.fallback === b.fallback && a.enabled.join() === b.enabled.join();
/** The fallback select's value for "the first one in the list" (null on the server). */
const FIRST = 'first';

export function VisitorLanguagesSection() {
  const { t } = useTranslation();
  const { data, isLoading, error, refetch, isFetching } = useAdminVisitorLanguages();
  const save = useSaveAdminVisitorLanguages();
  const [draft, setDraft] = useState<Draft | null>(null);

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
  const others = data.languages.filter((language) => !draft.enabled.includes(language.id));
  const names = (ids: readonly string[]) => ids.map(visitorLanguageName).join(' · ');
  const regionMissing = draft.enabled.length ? data.regionLanguages.filter((id) => !draft.enabled.includes(id)) : [];

  const toggle = (id: string, on: boolean) => setDraft(on
    ? { ...draft, enabled: [...draft.enabled, id] }
    : { enabled: draft.enabled.filter((x) => x !== id), fallback: draft.fallback === id ? null : draft.fallback });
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

  const row = (language: AdminVisitorLanguage, index: number | null) => (
    <li key={language.id} data-visitor-language={language.id} className="flex items-center gap-x-2 px-3 py-2.5 sm:gap-x-3 sm:px-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
          <bdi lang={language.id}>{language.name}</bdi>
          <bdi lang="en" className="text-xs font-normal text-muted-foreground">{language.english}</bdi>
        </div>
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
          {language.builtIn ? t('visitorLanguages.admin.builtIn')
            : !language.shipped ? t('visitorLanguages.admin.notShipped')
              : t(language.review === 'native' ? 'visitorLanguages.admin.native' : 'visitorLanguages.admin.machine')}
        </p>
      </div>
      {index !== null && (
        <div className="flex shrink-0 items-center">
          <Button type="button" variant="ghost" size="icon" className="h-9 w-9" disabled={readOnly || index === 0}
            aria-label={t('visitorLanguages.admin.moveUp', { language: language.name })} onClick={() => move(index, -1)}>
            <ArrowUp className="h-4 w-4" />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="h-9 w-9" disabled={readOnly || index === chosen.length - 1}
            aria-label={t('visitorLanguages.admin.moveDown', { language: language.name })} onClick={() => move(index, 1)}>
            <ArrowDown className="h-4 w-4" />
          </Button>
        </div>
      )}
      <Switch
        className="shrink-0"
        checked={index !== null}
        disabled={readOnly || (index === null && !language.shipped)}
        aria-label={t('visitorLanguages.admin.offer', { language: language.name })}
        onCheckedChange={(on) => toggle(language.id, on)}
      />
    </li>
  );

  return (
    <div data-visitor-languages>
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
            <p className="text-xs leading-relaxed text-muted-foreground">{t('visitorLanguages.admin.offNote', { languages: names(data.regionLanguages) })}</p>
          )}
          {regionMissing.length > 0 && (
            <p role="status" className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              <span>{t('visitorLanguages.admin.regionMissing', { languages: names(regionMissing) })}</span>
            </p>
          )}
          <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <Info className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>{t('visitorLanguages.admin.keepsNote', { languages: names(data.regionLanguages) })}</span>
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
          {others.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-medium">{t('visitorLanguages.admin.others')}</h4>
              <ul className="divide-y rounded-xl border">{others.map((language) => row(language, null))}</ul>
            </section>
          )}
        </div>
      </AdminPanel>
    </div>
  );
}
