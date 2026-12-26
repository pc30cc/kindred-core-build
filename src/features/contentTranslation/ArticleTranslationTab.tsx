/**
 * An article of the help center in another language, beside the article itself
 * (docs/visitor-widget/P2D.md §9.2): its title, summary and text are written,
 * reviewed, published and taken back together, because a visitor reads them as
 * one page. The original is only shown. AI Translate writes drafts, after its
 * own dialog said what it uses.
 *
 * Every change names the text as it was seen; a refused one keeps what was
 * typed and shows what is stored now.
 */
import { useId, useState, type ReactNode } from 'react';
import { Loader2, Lock, Send, Sparkles } from 'lucide-react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import RichTextEditor from '@/components/app/knowledge/RichTextEditor';
import { SkeletonForm } from '@/components/common/Skeletons';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { textAttributes } from '@/components/inbox/translation/words';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { askFirst, useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { contentErrorCode, movedSince, seenOf, useContentTranslationActions } from '@/hooks/useContentTranslations';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { contentTranslationsApi, contentTranslationsKey } from '@/lib/content-translations-api';
import { toPersianDigits } from '@/lib/persian-digits';
import { sanitizeKbHtml } from '@/lib/sanitizeKbHtml';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { contentTakenByAi, contentTextLength, type ContentTextKey, type ContentTextView, type ContentTranslationStatus } from '../../../shared/contentTranslation';
import { AiTranslateDialog } from './AiTranslateDialog';
import { StatusBadge, type TextEdit } from './TextRow';
import { contentErrorWords, fieldName, languageName, ROW_BUTTON, storedWords, WARNING_NOTE } from './words';

const KIND = 'kb_article';
/** What the editor says for a text that was emptied. */
const EMPTY_EDITOR = '<p></p>';
/** What it drops from a text it opens (RichTextEditor.tsx). */
const NOT_IN_EDITOR = /<(?:img|table)[\s>]/i;
const PROSE = 'prose prose-sm dark:prose-invert max-w-none [overflow-wrap:anywhere]';

/** The state the whole article is in: the one that asks for the most. */
const BY_NEED: ContentTranslationStatus[] = ['missing', 'outdated', 'draft_generated', 'draft_reviewed', 'published', 'original', 'own'];
const stateOf = (texts: ContentTextView[]) => BY_NEED.find((status) => texts.some((text) => text.status === status));
const current = (text: ContentTextView) => text.status === 'draft_reviewed' || text.status === 'published';
const without = (typed: Record<string, TextEdit>, field: string) => Object.fromEntries(Object.entries(typed).filter(([one]) => one !== field));
const versions = (texts: ContentTextView[]) => texts.map((text) => ({ id: text.id!, revision: text.revision }));

export interface ArticleTranslationTabProps {
  workspaceId: string;
  articleId: string;
  /** Visitors read translations only of a published article. */
  published: boolean;
  /** The languages to translate into: the widget's, without the article's own. */
  languages: string[];
  language: string;
  onLanguage: (language: string) => void;
  /** The plan has translations; without it they can be read, taken back, and their drafts deleted. */
  allowed: boolean;
  /** AI Translate: the plan and the AI Assistant module. */
  ai: boolean;
  canPublish: boolean;
}

export default function ArticleTranslationTab(props: ArticleTranslationTabProps) {
  const { workspaceId, articleId, published, languages, language, onLanguage, allowed } = props;
  const { t, locale } = useTranslation();
  const wsPath = useWorkspacePath();
  const queryOf = (one: string) => ({
    queryKey: [...contentTranslationsKey(workspaceId), 'article', articleId, one],
    queryFn: ({ signal }: { signal: AbortSignal }) => contentTranslationsApi.texts(workspaceId, { kind: KIND, language: one, item: articleId }, signal).then((page) => page.texts),
  });
  // The language on screen first; the others only say their state in the list.
  const [shown] = useQueries({ queries: [queryOf(language)] });
  const states = useQueries({ queries: languages.map((one) => ({ ...queryOf(one), enabled: one !== language && shown.isSuccess, staleTime: 60_000 })) });
  const stateIn = (one: string) => stateOf((one === language ? shown.data : states[languages.indexOf(one)]?.data) ?? []);

  return (
    <div className="space-y-4" data-article-translations={language}>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('contentTranslationHelp.intro')}</p>
      {!allowed && (
        <div className="flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary/5 p-4 sm:flex-row sm:items-center" data-translations-locked>
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium">{t('contentTranslation.page.lockedTitle')}</p>
              <p className="text-xs leading-relaxed text-muted-foreground">{t('contentTranslation.page.lockedBody')}</p>
            </div>
          </div>
          <Button asChild size="sm" className={cn(ROW_BUTTON, 'shrink-0')}><Link to={wsPath('/billing')}>{t('contentTranslation.page.lockedAction')}</Link></Button>
        </div>
      )}
      {allowed && !published && <p className={cn('text-xs', WARNING_NOTE)}>{t('contentTranslationHelp.notPublished')}</p>}

      <div className="max-w-sm space-y-1.5">
        <Label htmlFor="article-language" className="text-xs">{t('contentTranslation.page.language')}</Label>
        <Select value={language} onValueChange={(one) => askFirst(() => onLanguage(one))}>
          <SelectTrigger id="article-language" className="h-11"><SelectValue>{languageName(language, locale)}</SelectValue></SelectTrigger>
          <SelectContent>
            {languages.map((one) => {
              const state = stateIn(one);
              return (
                <SelectItem key={one} value={one} className="min-h-11" data-language={one}>
                  {languageName(one, locale)}{state && <span className="text-xs text-muted-foreground"> · {t(`contentTranslation.status.${state}`)}</span>}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      </div>

      {!shown.data ? (shown.isError
        ? <LoadFailed compact title={`${t('contentTranslation.page.loadFailed')} ${contentErrorWords(t, contentErrorCode(shown.error))}`} onRetry={() => void shown.refetch()} />
        : <SkeletonForm fields={3} />)
        : !shown.data.length ? <p className="text-sm text-muted-foreground">{t('contentTranslationHelp.gone')}</p>
          : <Parts key={language} {...props} texts={shown.data} queryKey={queryOf(language).queryKey} />}
    </div>
  );
}

function Parts({ workspaceId, language, allowed, ai, canPublish, texts, queryKey }: ArticleTranslationTabProps & { texts: ContentTextView[]; queryKey: readonly unknown[] }) {
  const { t, dir, locale } = useTranslation();
  const id = useId();
  const client = useQueryClient();
  const actions = useContentTranslationActions(workspaceId);
  /** What was typed and not saved, by field, as its editor says it, with the versions it was written against. */
  const [typed, setTyped] = useState<Record<string, TextEdit>>({});
  const [busy, setBusy] = useState<string | null>(null);
  /** A refusal, of one part or (field '') of all. */
  const [problem, setProblem] = useState<{ code: string; field: string } | null>(null);
  const [asked, setAsked] = useState<'discard' | 'unpublish' | null>(null);
  const [aiKeys, setAiKeys] = useState<{ texts: ContentTextKey[]; again: boolean } | null>(null);
  const [aiOpen, setAiOpen] = useState(false);

  const wordsOf = (text: ContentTextView) => {
    const words = typed[text.field]?.words ?? storedWords(text);
    return words === EMPTY_EDITOR ? '' : words;
  };
  const isDirty = (text: ContentTextView) => typed[text.field] !== undefined && wordsOf(text) !== storedWords(text);
  const type = (text: ContentTextView, words: string) => setTyped((was) => (words === storedWords(text)
    ? without(was, text.field) : { ...was, [text.field]: { ...seenOf(was[text.field] ?? text), words } }));
  const lengthOf = (text: ContentTextView) => contentTextLength(wordsOf(text), text.format);
  const tooLong = (text: ContentTextView) => lengthOf(text) > text.max;
  const dirty = texts.filter(isDirty);
  useUnsavedChanges(dirty.length > 0);

  const outdated = texts.filter((text) => text.status === 'outdated' && storedWords(text));
  const generated = texts.filter((text) => text.status === 'draft_generated');
  const drafts = texts.filter((text) => text.draft);
  const live = texts.filter((text) => text.published);
  const ready = texts.filter((text) => text.status === 'draft_reviewed');
  const wrong = texts.some((text) => (isDirty(text) && !wordsOf(text).trim()) || tooLong(text));
  /** With what is typed, every part would have a current text. */
  const complete = texts.every((text) => isDirty(text) || current(text));
  const attributes = textAttributes(language);
  const languageWords = languageName(language, locale);

  /** One press, one change at a time; what was typed stays until its part is saved. */
  async function change(what: string, said: string, run: (at: (field: string) => void) => Promise<void>) {
    if (busy) return;
    setBusy(what);
    setProblem(null);
    let field = '';
    try {
      await run((one) => { field = one; });
      toast.success(said);
    } catch (err) {
      const code = contentErrorCode(err);
      setProblem({ code, field });
      const now = err instanceof AiAgentApiError ? (err.body as { text?: ContentTextView } | null)?.text : undefined;
      if (now) {
        put(now);
        // It is said and shown now: the next save goes over it knowingly.
        setTyped((was) => (was[now.field] ? { ...was, [now.field]: { ...seenOf(now), words: was[now.field].words } } : was));
      }
    }
    await actions.refresh();
    setBusy(null);
  }
  function put(now: ContentTextView) {
    client.setQueryData<ContentTextView[]>(queryKey, (old) => old?.map((one) => (one.field === now.field ? now : one)));
  }
  /** Saves these parts as they stand on the screen; answers them as they are stored now. */
  async function save(parts: ContentTextView[], at: (field: string) => void): Promise<ContentTextView[]> {
    const saved: ContentTextView[] = [];
    for (const text of parts) {
      at(text.field);
      const { text: now } = await actions.save(text, language, wordsOf(text), false, isDirty(text) ? typed[text.field] : text);
      put(now);
      // Unless something was typed while it was being saved.
      setTyped((was) => (was[text.field] === typed[text.field] ? without(was, text.field) : was));
      saved.push(now);
    }
    at('');
    return saved;
  }
  const saveTyped = () => change('save', t('contentTranslation.page.saved'), async (at) => { await save(dirty, at); });
  const publish = () => change('publish', t('contentTranslation.page.publishedDone'), async (at) => {
    const saved = await save(dirty, at);
    await actions.publish(versions([...ready.filter((text) => !isDirty(text)), ...saved]));
  });
  const stillRight = () => change('still-right', t('contentTranslation.page.saved'), async (at) => { await save(outdated, at); });
  const review = () => change('review', t('contentTranslation.page.reviewedDone'), async () => { await actions.review(versions(generated)); });
  const unpublish = () => change('unpublish', t('contentTranslation.page.unpublishedDone'), async () => { await actions.unpublish(versions(live)); });
  const discard = () => change('discard', t('contentTranslation.page.discarded'), async () => {
    for (const row of versions(drafts)) await actions.discard(row);
    setTyped({});
  });
  const askAi = () => {
    const needed = texts.filter((text) => contentTakenByAi(text.status, text.draft?.origin));
    setAiKeys({ again: !needed.length, texts: (needed.length ? needed : texts).map(({ kind, item_id, field }) => ({ kind, item_id, field })) });
    setAiOpen(true);
  };

  const button = (what: string, label: string, onClick: () => void, variant: 'default' | 'outline' | 'ghost' = 'outline', disabled = false, icon?: ReactNode) => (
    <Button type="button" size="sm" variant={variant} className={cn(ROW_BUTTON, 'gap-1.5')} data-action={what} disabled={!!busy || disabled} onClick={onClick}>
      {busy === what ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : icon}{label}
    </Button>
  );
  const note = (text: string, tone = 'text-muted-foreground') => <p className={cn('text-[11.5px] leading-relaxed', tone)}>{text}</p>;
  const block = 'rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-sm leading-relaxed';
  /** A text as it is read: an article's with its headings and links. */
  const shownText = (text: ContentTextView, words: string, own: { dir: 'ltr' | 'rtl' | 'auto'; lang?: string }, mark: Record<string, string>) => (text.format === 'html'
    ? <div className={cn(block, PROSE, 'max-h-[560px] overflow-y-auto')} tabIndex={0} {...own} {...mark} data-latin-digits="" dangerouslySetInnerHTML={{ __html: sanitizeKbHtml(words) }} />
    : <p className={cn(block, 'whitespace-pre-wrap [overflow-wrap:anywhere]')} {...own} {...mark} data-latin-digits="">{words}</p>);
  const counter = (text: ContentTextView) => {
    const said = t('contentTranslation.page.counter', { count: lengthOf(text), max: text.max });
    return locale === 'fa' ? toPersianDigits(said) : said;
  };

  return (
    <div className="space-y-5">
      {texts.map((text) => {
        const name = fieldName(t, text);
        const html = text.format === 'html';
        const label = t('contentTranslation.page.translation', { field: name, language: languageWords });
        // Somebody else's change, whether a refused save or a new read of the article brought it.
        const refused = (isDirty(text) ? movedSince(typed[text.field], text) : null) ?? (problem?.field === text.field ? problem.code : null);
        return (
          <section key={text.field} aria-labelledby={`${id}-${text.field}`} data-article-part={text.field} className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id={`${id}-${text.field}`} className="text-sm font-medium">{name}</h3>
              <StatusBadge status={text.status} />
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="min-w-0 space-y-1">
                <p className="text-[11px] text-muted-foreground">{t('contentTranslation.page.original')}</p>
                {shownText(text, text.source ?? '', { dir: textAttributes(text.source_language).dir, lang: text.source_language ?? undefined }, { 'data-original': '' })}
              </div>
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-baseline justify-between gap-2 text-[11px] text-muted-foreground">
                  <label htmlFor={html || !allowed ? undefined : `${id}-${text.field}-words`} className="min-w-0">{label}</label>
                  {!html && allowed && <span className={cn('shrink-0 tabular-nums', tooLong(text) && 'text-destructive')}>{counter(text)}</span>}
                </div>
                {!allowed ? (storedWords(text) ? shownText(text, storedWords(text), attributes, { 'data-translation': '' }) : note(t('contentTranslation.status.missing')))
                  : html ? (
                    <div role="group" aria-label={label} lang={attributes.lang} data-translation className={busy ? 'pointer-events-none opacity-70' : undefined}>
                      <RichTextEditor
                        value={typed[text.field]?.words ?? storedWords(text)} dir={attributes.dir} minHeightClassName="min-h-[240px]"
                        onChange={(words) => type(text, words)}
                      />
                    </div>
                  ) : (
                    <Textarea
                      id={`${id}-${text.field}-words`} value={wordsOf(text)} rows={text.field === 'title' ? 2 : 4} disabled={!!busy}
                      aria-invalid={tooLong(text) || undefined} className="min-h-[44px] text-sm leading-relaxed" data-translation data-latin-digits="" {...attributes}
                      onChange={(e) => type(text, e.target.value)}
                    />
                  )}
                {allowed && html && NOT_IN_EDITOR.test(storedWords(text)) && note(t('contentTranslationHelp.losesParts'), WARNING_NOTE)}
                {allowed && tooLong(text) && note(html ? t('contentTranslationHelp.tooLong') : t('contentTranslation.page.tooLong', { max: text.max }), 'text-destructive')}
                {allowed && text.status === 'draft_generated' && !isDirty(text) && note(t('contentTranslation.page.aiDraft'))}
                {text.status === 'outdated' && note(
                  [allowed && t('contentTranslation.page.stillRightHint'), text.published && !text.draft && t('contentTranslation.page.outdatedServed')].filter(Boolean).join(' '), WARNING_NOTE)}
                {text.draft && text.published?.text && (
                  <details className="text-[11.5px]" data-live>
                    <summary className="cursor-pointer py-1 text-muted-foreground">{t('contentTranslation.page.liveNow')}</summary>
                    {shownText(text, text.published.text, attributes, {})}
                  </details>
                )}
                {refused && (
                  <div role="alert" className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[11.5px]">
                    <p className="text-destructive">{contentErrorWords(t, refused)}</p>
                    {refused === 'translation_changed' && isDirty(text) && storedWords(text) && (
                      <>
                        <p className="text-muted-foreground">{t('contentTranslation.page.savedNow')}</p>
                        {shownText(text, storedWords(text), attributes, { 'data-saved-now': '' })}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>
        );
      })}

      {/* A part's own refusal stands beside it too, which may be far above the buttons. */}
      {problem && (
        <p role={problem.field ? undefined : 'alert'} className="text-xs text-destructive" data-problem>
          {texts.filter((text) => text.field === problem.field).map((text) => `${fieldName(t, text)}: `)}{contentErrorWords(t, problem.code)}
        </p>
      )}
      {allowed && canPublish && !complete && (dirty.length > 0 || ready.length > 0) && note(t('contentTranslation.page.itemHint'))}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4" data-article-actions>
        {allowed && (dirty.length > 0 ? (
          <>
            {canPublish && button('publish', t('contentTranslation.page.saveAndPublish'), () => void publish(), 'default', wrong || !complete)}
            {button('save', t('contentTranslation.page.save'), () => void saveTyped(), canPublish ? 'outline' : 'default', wrong)}
            {button('undo', t('contentTranslation.page.undoEdit'), () => { setTyped({}); setProblem(null); }, 'ghost')}
          </>
        ) : (
          <>
            {outdated.length > 0 && button('still-right', t('contentTranslation.page.stillRight'), () => void stillRight(), 'default', wrong)}
            {generated.length > 0 && button('review', t('contentTranslationHelp.reviewParts'), () => void review(), 'default', wrong)}
            {canPublish && ready.length > 0 && button('publish', t('contentTranslation.page.publishItem'), () => void publish(), 'default', !complete, <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden />)}
            {ai && button('ai', texts.some((text) => contentTakenByAi(text.status, text.draft?.origin)) ? t('contentTranslation.ai.button') : t('contentTranslation.ai.again'), askAi, 'outline', false, <Sparkles className="h-3.5 w-3.5" aria-hidden />)}
          </>
        ))}
        {drafts.length > 0 && button('discard', t('contentTranslationHelp.discardParts'), () => setAsked('discard'), 'ghost')}
        {canPublish && live.length > 0 && button('unpublish', t('contentTranslationHelp.unpublishParts'), () => setAsked('unpublish'), 'ghost')}
      </div>
      {allowed && !ai && note(t('contentTranslation.errors.ai_not_available'))}

      {aiKeys && (
        <AiTranslateDialog workspaceId={workspaceId} languages={[language]} texts={aiKeys.texts} again={aiKeys.again} open={aiOpen} onOpenChange={setAiOpen} onDone={() => void actions.refresh()} />
      )}
      <AlertDialog open={asked !== null} onOpenChange={(open) => { if (!open) setAsked(null); }}>
        <AlertDialogContent dir={dir}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(asked === 'unpublish' ? 'contentTranslation.page.unpublishTitle' : 'contentTranslation.page.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t(asked === 'unpublish' ? 'contentTranslation.page.unpublishBody' : 'contentTranslation.page.discardBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('contentTranslation.page.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void (asked === 'unpublish' ? unpublish() : discard())}>
              {t(asked === 'unpublish' ? 'contentTranslationHelp.unpublishParts' : 'contentTranslationHelp.discardParts')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
