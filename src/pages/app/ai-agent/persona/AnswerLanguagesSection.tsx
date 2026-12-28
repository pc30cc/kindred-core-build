import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info, Languages, Loader2, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { languageLabel, textAttributes } from '@/components/inbox/translation/words';
import { TranslateLink } from '@/features/contentTranslation/TranslateLink';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { useContentTranslationsOverview } from '@/hooks/useContentTranslations';
import { useKeysOnSale } from '@/hooks/useKeysOnSale';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { useTranslation, type TranslationKey } from '@/i18n';
import { AiAnswerLanguagesError, aiAnswerLanguagesApi, type AnswerLanguagesSave } from '@/lib/aiAnswerLanguagesApi';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { AI_MULTILINGUAL_ANSWERS_KEY, answerLanguagesAccess, type AnswerLanguagesView } from '../../../../../shared/aiAnswerLanguages';
import { VISITOR_LANGUAGE_IDS, visitorLanguage } from '../../../../../shared/visitorLanguages';
import { isolate } from '../testRunLabels';
import { ChoiceList, SectionCard, SwitchRow } from './ui';

const ERRORS: Record<string, TranslationKey> = {
  feature_not_available: 'aiAgent.answerLanguages.errors.feature_not_available',
  owner_or_admin_required: 'aiAgent.answerLanguages.errors.owner_or_admin_required',
  answer_language_not_published: 'aiAgent.answerLanguages.errors.answer_language_not_published',
  ai_languages_migration_required: 'aiAgent.answerLanguages.errors.ai_languages_migration_required',
  answer_languages_unavailable: 'aiAgent.answerLanguages.errors.answer_languages_unavailable',
};

/** What the person has changed; the rest is the server's. */
interface Draft { enabled: boolean; all: boolean; picked: string[] }

const draftOf = (view: AnswerLanguagesView): Draft => ({ enabled: view.enabled, all: view.chosen === null, picked: view.chosen ?? [] });

/** What a save would change: the list counts only while the switch is on. */
const sameDraft = (a: Draft, b: Draft): boolean =>
  a.enabled === b.enabled && (!a.enabled || (a.all === b.all && (a.all || [...a.picked].sort().join() === [...b.picked].sort().join())));

/**
 * The languages the assistant answers visitors in beyond the platform's own
 * (plan key `ai_multilingual_answers`; the rule is shared/aiAnswerLanguages.ts,
 * the contract docs/visitor-widget/P2E.md §9). Nothing where the platform
 * publishes no other language; locked, naming no language, without the plan
 * key (with the key on no plan on sale: a choice that is stored, only shown);
 * read-only for members. It has a Save of its own: turning it on has the
 * assistant write to visitors in languages the owner may not read.
 */
export function AnswerLanguagesSection({
  workspaceId, settingsVersion,
}: {
  workspaceId: string;
  /** Changes with the page's saved settings this card depends on (the allowed languages, the reply language). */
  settingsVersion: string;
}) {
  const { t, locale } = useTranslation();
  const wsPath = useWorkspacePath();
  const qc = useQueryClient();
  const { data: role, isLoading: roleLoading } = useWorkspaceRole(workspaceId);
  const queryKey = ['ai-answer-languages', workspaceId, settingsVersion];
  const query = useQuery({
    queryKey,
    queryFn: () => aiAnswerLanguagesApi.get(workspaceId),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  const { data: contents } = useContentTranslationsOverview(workspaceId, { staleTime: 60_000 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (change: AnswerLanguagesSave) => aiAnswerLanguagesApi.save(workspaceId, change),
    onSuccess: (view) => {
      qc.setQueryData(queryKey, view);
      setDraft(null);
      toast.success(t('aiAgent.answerLanguages.saved'));
    },
    onError: (e) => {
      const code = e instanceof AiAnswerLanguagesError ? e.code : '';
      setError(t(ERRORS[code] ?? 'aiAgent.answerLanguages.errors.generic'));
      // What can be chosen changed meanwhile: the list is read again, the choice stays.
      if (code === 'answer_language_not_published' || code === 'feature_not_available') void qc.invalidateQueries({ queryKey });
    },
  });

  const view = query.data;
  const access = view ? answerLanguagesAccess({ view, role }) : 'hidden';
  const onSale = useKeysOnSale(access === 'locked' ? [AI_MULTILINGUAL_ANSWERS_KEY] : []).length > 0;
  const saved = view ? draftOf(view) : null;
  const now = access === 'edit' && draft ? draft : saved;
  const dirty = !!now && !!saved && !sameDraft(now, saved);
  useUnsavedChanges(dirty);

  // An extra: while it cannot be read (no AI module, an outage), the page goes on without it.
  if (!view || !now || roleLoading || access === 'hidden') return null;

  const section = (children: React.ReactNode) => (
    <SectionCard
      id="answer-languages"
      icon={Languages}
      tone="bg-sky-500/10 text-sky-600 ring-sky-500/20 dark:text-sky-300"
      title={t('aiAgent.answerLanguages.title')}
      desc={t('aiAgent.answerLanguages.desc')}
    >
      <div data-answer-languages={access} className="space-y-4">{children}</div>
    </SectionCard>
  );

  // Where the page links to the translations of the assistant's own messages: when they are used.
  const translatable = !!contents?.ready && contents.allowed && contents.languages.length > 1 && contents.kinds.some((kind) => kind.id === 'ai_text' && kind.total > 0);
  const textsUse = translatable && <p data-ai-texts-use="" className="text-xs text-muted-foreground">{t('aiAgent.answerLanguages.textsUse')}</p>;

  if (access === 'locked' && !onSale) {
    // No plan on sale has it: nothing to offer. The texts' note stays, for who may translate them.
    return view.enabled || translatable ? section(
      <>
        <p data-answer-languages-not-sold="" className="text-xs text-muted-foreground">{t('aiAgent.answerLanguages.locked')}</p>
        {view.enabled && <SwitchRow id="answer-languages-on" label={t('aiAgent.answerLanguages.switch')} checked disabled onChange={() => undefined} />}
        {textsUse}
      </>,
    ) : null;
  }
  if (access === 'locked') {
    return section(
      <>
      <div className="flex flex-col gap-3 rounded-lg border border-dashed border-border/70 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="space-y-1">
            <p className="text-sm font-medium">{t('billing.plans.feat.ai_multilingual_answers')}</p>
            <p className="text-xs text-muted-foreground">{t('aiAgent.answerLanguages.locked')}</p>
          </div>
        </div>
        <Button asChild size="sm" variant="outline">
          <Link to={wsPath('/billing')}>{t('aiAgent.answerLanguages.upgrade')}</Link>
        </Button>
      </div>
      {textsUse}
      </>,
    );
  }

  const named = (id: string) => isolate(languageLabel(id, locale));
  const today = new Intl.ListFormat(locale, { type: 'conjunction' }).format(view.always.map(named));
  const offered = view.published.map((l) => l.id).filter((id) => !view.always.includes(id));
  // One that was chosen and is no longer published stays in the list, so that it can be taken off.
  const gone = now.picked.filter((id) => !offered.includes(id) && !view.always.includes(id));
  const rows = VISITOR_LANGUAGE_IDS.filter((id) => view.always.includes(id) || offered.includes(id) || (!now.all && gone.includes(id)));
  const canEdit = access === 'edit' && view.ready;
  const locked = !canEdit || save.isPending;
  const nothingChosen = now.enabled && offered.length > 0 && !now.all && !now.picked.some((id) => offered.includes(id));
  const change = (patch: Partial<Draft>) => { setError(null); setDraft({ ...now, ...patch }); };
  const send = () => {
    setError(null);
    save.mutate(now.enabled ? { enabled: true, languages: now.all ? null : now.picked } : { enabled: false });
  };

  return section(
    <>
      {!view.ready && <p role="status" className="text-xs text-muted-foreground">{t('aiAgent.answerLanguages.notReady')}</p>}
      <SwitchRow
        id="answer-languages-on"
        label={t('aiAgent.answerLanguages.switch')}
        hint={t('aiAgent.answerLanguages.switchHint', { languages: today })}
        checked={now.enabled}
        disabled={locked}
        onChange={(enabled) => change({ enabled })}
      />
      {now.enabled && view.pinned && (
        <p role="status" data-answer-languages-pinned={view.pinned} className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{t('aiAgent.answerLanguages.pinned', { language: named(view.pinned) })}</span>
        </p>
      )}
      {now.enabled && offered.length === 0 && (
        <p role="status" className="text-xs text-muted-foreground">{t('aiAgent.answerLanguages.nothing', { languages: today })}</p>
      )}
      {now.enabled && offered.length > 0 && (
        <>
          <ChoiceList<'all' | 'some'>
            id="answer-languages-which"
            label={t('aiAgent.answerLanguages.which')}
            columns={2}
            value={now.all ? 'all' : 'some'}
            disabled={locked}
            // The first choice of one's own starts from what was on.
            onChange={(which) => change(which === 'all' ? { all: true } : { all: false, picked: now.picked.length ? now.picked : offered })}
            options={[
              { value: 'all', title: t('aiAgent.answerLanguages.all'), hint: t('aiAgent.answerLanguages.allHint') },
              { value: 'some', title: t('aiAgent.answerLanguages.some') },
            ]}
          />
          <ul aria-label={t('aiAgent.answerLanguages.which')} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {rows.map((id) => {
              const always = view.always.includes(id);
              const own = visitorLanguage(id)?.name ?? id;
              const label = languageLabel(id, locale);
              const note = always ? t('aiAgent.answerLanguages.always') : offered.includes(id) ? null : t('aiAgent.answerLanguages.notOffered');
              const itemId = `answer-language-${id}`;
              const fixed = locked || always || now.all;
              return (
                <li key={id}>
                  <label
                    htmlFor={itemId}
                    data-answer-language={id}
                    className={cn(
                      'flex min-h-11 items-center gap-3 rounded-lg border border-border/50 px-3 py-2 transition-colors',
                      fixed ? 'cursor-default' : 'cursor-pointer hover:border-primary/40 hover:bg-accent/30',
                    )}
                  >
                    <Checkbox
                      id={itemId}
                      checked={always || now.all || now.picked.includes(id)}
                      disabled={fixed}
                      onCheckedChange={(on) => change({ picked: on === true ? [...now.picked, id] : now.picked.filter((one) => one !== id) })}
                    />
                    <span className="min-w-0 flex-1 text-sm leading-snug">
                      <bdi {...textAttributes(id)} className="font-medium">{own}</bdi>
                      {label !== own && <span className="text-xs text-muted-foreground"> · {label}</span>}
                    </span>
                    {note && <span className={cn('shrink-0 text-xs', always ? 'text-muted-foreground' : 'text-warning')}>{note}</span>}
                  </label>
                </li>
              );
            })}
          </ul>
          {nothingChosen && <p role="alert" className="text-xs font-medium text-destructive">{t('aiAgent.answerLanguages.choose')}</p>}
        </>
      )}
      <p className="text-xs text-muted-foreground">{t('aiAgent.answerLanguages.credit')}</p>
      {translatable && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>{t('aiAgent.answerLanguages.texts')}</span>
          <TranslateLink kind="ai_text" className="text-xs" />
        </p>
      )}
      {textsUse}
      {access === 'view' && <p className="text-xs text-muted-foreground">{t('aiAgent.answerLanguages.viewOnly')}</p>}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-3">
          {error
            ? <p role="alert" className="min-w-0 flex-1 basis-56 text-sm text-destructive">{error}</p>
            : <p role="status" className="min-w-0 flex-1 basis-40 text-sm text-amber-700 dark:text-amber-300">{dirty ? t('aiAgent.answerLanguages.unsaved') : ''}</p>}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={!dirty || save.isPending} onClick={() => { setDraft(null); setError(null); }}>
              {t('aiAgent.answerLanguages.discard')}
            </Button>
            <Button type="button" size="sm" disabled={!dirty || nothingChosen || save.isPending} onClick={send} data-answer-languages-save="">
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {t('aiAgent.answerLanguages.save')}
            </Button>
          </div>
        </div>
      )}
    </>,
  );
}
