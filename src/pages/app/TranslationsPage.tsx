/**
 * The workspace's own texts in the languages its widget offers
 * (docs/visitor-widget/P2D.md §9.1): one language and one kind of text at a
 * time, each original beside its translation. Owners and admins see every
 * kind, whoever edits the help center only that: the server says which. A
 * widget with one language, a workspace without texts, a plan without the
 * feature and a server before migration 449d each say so in a sentence.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCheck, Languages, Lock, Send, Sparkles } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { ReadPending } from '@/components/common/ReadPending';
import { SkeletonForm } from '@/components/common/Skeletons';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { askFirst, useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { contentErrorCode, contentKeyOf, useContentTexts, useContentTranslationActions, useContentTranslationsOverview } from '@/hooks/useContentTranslations';
import { useCurrentWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  CONTENT_STATUSES, contentKindInfo, type ContentTextKey, type ContentTextView, type ContentTranslationStatus, type ContentTranslationsOverview,
} from '../../../shared/contentTranslation';
import { AiTranslateDialog } from '@/features/contentTranslation/AiTranslateDialog';
import { LanguageProgress } from '@/features/contentTranslation/LanguageProgress';
import { ReviewAllDialog, type BulkAction } from '@/features/contentTranslation/ReviewAllDialog';
import { TextRow, type TextEdit } from '@/features/contentTranslation/TextRow';
import { contentErrorWords, kindName, languageName, languageTotals, ROW_BUTTON, storedWords } from '@/features/contentTranslation/words';

/** Select takes no empty value. */
const ANY = 'any';

export default function TranslationsPage() {
  const { t, dir } = useTranslation();
  const workspace = useCurrentWorkspace();
  const wsPath = useWorkspacePath();
  const overview = useContentTranslationsOverview(workspace?.id);
  const { data } = overview;

  const sentence = (state: string, text: string, link?: { to: string; label: string }) => (
    <Card className="flex flex-col items-start gap-3 p-6 text-sm leading-relaxed" data-translations-state={state}>
      <p>{text}</p>
      {link && <Button asChild size="sm" variant="outline" className={ROW_BUTTON}><Link to={wsPath(link.to)}>{link.label}</Link></Button>}
    </Card>
  );
  const manages = data?.kinds.some((kind) => contentKindInfo(kind.id)?.permission === 'manage');
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5" dir={dir} data-page="translations">
      <header className="space-y-1">
        <h1 className="flex items-center gap-2 text-lg font-bold sm:text-xl"><Languages className="h-5 w-5 shrink-0 text-primary" aria-hidden />{t('contentTranslation.page.title')}</h1>
        <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground sm:text-sm">{t('contentTranslation.page.subtitle')}</p>
      </header>
      {!data || !workspace ? (
        <ReadPending
          query={overview} skeleton={<SkeletonForm fields={5} />}
          title={overview.isError ? `${t('contentTranslation.page.loadFailed')} ${contentErrorWords(t, contentErrorCode(overview.error))}` : undefined}
        />
      ) : data.languages.length < 2
        ? sentence('one-language', t('contentTranslation.page.oneLanguage'), manages ? { to: '/widget?tab=appearance', label: t('contentTranslation.page.languageSettings') } : undefined)
        : !data.ready ? sentence('not-ready', t('contentTranslation.page.notReady'))
          : !data.kinds.length ? sentence('no-texts', t('contentTranslation.page.noTexts'))
            : <Editor key={workspace.id} workspaceId={workspace.id} overview={data} />}
    </div>
  );
}

function Editor({ workspaceId, overview }: { workspaceId: string; overview: ContentTranslationsOverview }) {
  const { t, locale } = useTranslation();
  const wsPath = useWorkspacePath();
  const actions = useContentTranslationActions(workspaceId);
  const [params, setParams] = useSearchParams();
  const { languages, kinds, allowed } = overview;

  const totals = useMemo(() => new Map(languages.map((one) => [one, languageTotals(kinds, one)])), [languages, kinds]);
  const asked = params.get('language');
  const language = asked && languages.includes(asked) ? asked : languages.find((one) => totals.get(one)!.total > 0) ?? languages[0];
  const kind = kinds.find((one) => one.id === params.get('kind')) ?? kinds[0];
  const item = params.get('item') ?? undefined;
  const field = params.get('field') ?? undefined;
  const askedStatus = params.get('status') as ContentTranslationStatus | null;
  const status = askedStatus && CONTENT_STATUSES.includes(askedStatus) ? askedStatus : undefined;
  const q = params.get('q') ?? '';
  const [search, setSearch] = useState(q);

  /** What was typed and not saved, by text. */
  const [typed, setTyped] = useState<Record<string, TextEdit>>({});
  const list = useContentTexts(workspaceId, { kind: kind.id, language, item, status, q: q || undefined });
  const stored = new Map(list.texts.map((text) => [contentKeyOf(text), storedWords(text)]));
  useUnsavedChanges(Object.entries(typed).some(([key, { words }]) => words !== stored.get(key)));

  const show = (next: Record<string, string | undefined>) => setParams((was) => {
    const now = new URLSearchParams(was);
    for (const [key, value] of Object.entries(next)) {
      if (value) now.set(key, value);
      else now.delete(key);
    }
    return now;
  }, { replace: true });
  /** Another language or kind: other texts, so what is typed here is asked for first. */
  const leaveTo = (next: Record<string, string | undefined>) => askFirst(() => {
    setTyped({});
    show({ item: undefined, field: undefined, ...next });
  });
  useEffect(() => {
    if (search.trim() === q) return;
    const wait = setTimeout(() => show({ q: search.trim() || undefined }), 350);
    return () => clearTimeout(wait);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  // A link led to one text: it is brought into view, once.
  const shownField = useRef('');
  const target = field ? list.texts.find((text) => text.field === field && (!item || text.item_id === item)) : undefined;
  const targetKey = target ? `${language}\n${contentKeyOf(target)}` : '';
  useEffect(() => {
    if (!targetKey || shownField.current) return;
    shownField.current = targetKey;
    document.getElementById('content-text')?.scrollIntoView?.({ block: 'center' });
  }, [targetKey]);

  const [ai, setAi] = useState<{ texts?: ContentTextKey[]; again: boolean } | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const askAi = (what: { texts?: ContentTextKey[]; again: boolean }) => { setAi(what); setAiOpen(true); };
  const [bulk, setBulk] = useState<BulkAction | null>(null);
  const [publishing, setPublishing] = useState<string | null>(null);

  const now = totals.get(language)!;
  const publishable = kinds.filter((one) => one.can_publish);
  const readyToPublish = languageTotals(publishable, language).reviewed;
  const wholeItem = contentKindInfo(kind.id)?.wholeItem === true;
  const kindOutdated = (counts: ContentTranslationsOverview['kinds'][number]) => counts.counts[language]?.outdated ?? 0;

  /** The texts in the order they came, an item's texts together. */
  const items = useMemo(() => {
    const all: Array<{ id: string; texts: ContentTextView[] }> = [];
    for (const text of list.texts) {
      const last = all[all.length - 1];
      if (last && last.id === text.item_id && text.item_id) last.texts.push(text);
      else all.push({ id: text.item_id, texts: [text] });
    }
    return all;
  }, [list.texts]);

  async function publishItem(texts: ContentTextView[], id: string) {
    setPublishing(id);
    try {
      await actions.publish(texts.filter((text) => text.status === 'draft_reviewed' && text.id).map((text) => ({ id: text.id!, revision: text.revision })));
      toast.success(t('contentTranslation.page.publishedDone'));
    } catch (err) {
      toast.error(contentErrorWords(t, contentErrorCode(err)));
    } finally {
      await actions.refresh();
      setPublishing(null);
    }
  }

  const languageButton = (one: string) => (
    <button
      key={one}
      type="button"
      data-language={one}
      aria-current={one === language ? 'true' : undefined}
      onClick={() => { if (one !== language) leaveTo({ language: one }); }}
      className={cn(
        'w-full space-y-1.5 rounded-lg border px-3 py-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        one === language ? 'border-primary bg-primary/5' : 'border-transparent hover:bg-muted/60',
      )}
    >
      <span className="block text-sm font-medium">{languageName(one, locale)}</span>
      <LanguageProgress totals={totals.get(one)!} />
    </button>
  );

  return (
    <div className="space-y-4" data-translations-state={allowed ? 'ready' : 'locked'}>
      {!allowed && (
        <Card className="flex flex-col gap-3 border-primary/30 bg-primary/5 p-4 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium">{t('contentTranslation.page.lockedTitle')}</p>
              <p className="text-xs leading-relaxed text-muted-foreground">{t('contentTranslation.page.lockedBody')}</p>
            </div>
          </div>
          <Button asChild size="sm" className={cn(ROW_BUTTON, 'shrink-0')}><Link to={wsPath('/billing')}>{t('contentTranslation.page.lockedAction')}</Link></Button>
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-[230px_minmax(0,1fr)]">
        <nav aria-label={t('contentTranslation.page.language')} className="hidden content-start gap-1 lg:grid">{languages.map(languageButton)}</nav>
        <div className="space-y-2 lg:hidden">
          <Label htmlFor="translations-language" className="text-xs">{t('contentTranslation.page.language')}</Label>
          <Select value={language} onValueChange={(one) => leaveTo({ language: one })}>
            <SelectTrigger id="translations-language" className="h-11"><SelectValue /></SelectTrigger>
            <SelectContent>{languages.map((one) => <SelectItem key={one} value={one} className="min-h-11">{languageName(one, locale)}</SelectItem>)}</SelectContent>
          </Select>
          <LanguageProgress totals={now} />
        </div>

        <div className="min-w-0 space-y-4">
          {allowed && (
            <div className="flex flex-wrap items-center gap-2" data-translations-bulk>
              {overview.ai && now.total > 0 && (
                <Button type="button" size="sm" className={cn(ROW_BUTTON, 'gap-1.5')} data-action="ai-all" onClick={() => askAi({ again: false })}>
                  <Sparkles className="h-3.5 w-3.5" aria-hidden />{t('contentTranslation.ai.button')}
                </Button>
              )}
              {now.generated > 0 && (
                <Button type="button" size="sm" variant="outline" className={cn(ROW_BUTTON, 'gap-1.5')} data-action="review-all" onClick={() => setBulk('review')}>
                  <CheckCheck className="h-3.5 w-3.5" aria-hidden />{t('contentTranslation.page.reviewAll')}
                </Button>
              )}
              {readyToPublish > 0 && (
                <Button type="button" size="sm" variant="outline" className={cn(ROW_BUTTON, 'gap-1.5')} data-action="publish-all" onClick={() => setBulk('publish')}>
                  <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden />{t('contentTranslation.page.publishAll')}
                </Button>
              )}
              {!overview.ai && <p className="text-xs leading-relaxed text-muted-foreground">{t('contentTranslation.errors.ai_not_available')}</p>}
            </div>
          )}

          <div className="grid gap-2 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.4fr)]">
            <Select value={kind.id} onValueChange={(one) => leaveTo({ kind: one })}>
              <SelectTrigger className="h-11 sm:h-10" aria-label={t('contentTranslation.page.kind')} data-kind={kind.id}><SelectValue /></SelectTrigger>
              <SelectContent>
                {kinds.map((one) => (
                  <SelectItem key={one.id} value={one.id} className="min-h-10">
                    {kindName(t, one.id)}{kindOutdated(one) > 0 && <span className="text-warning"> · {t('contentTranslation.page.outdated', { count: kindOutdated(one) })}</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={status ?? ANY} onValueChange={(one) => show({ status: one === ANY ? undefined : one })}>
              <SelectTrigger className="h-11 sm:h-10" aria-label={t('contentTranslation.page.status')} data-status-filter={status ?? ANY}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY} className="min-h-10">{t('contentTranslation.page.anyStatus')}</SelectItem>
                {CONTENT_STATUSES.map((one) => <SelectItem key={one} value={one} className="min-h-10">{t(`contentTranslation.status.${one}`)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Input type="search" dir="auto" value={search} className="h-11 sm:h-10" aria-label={t('contentTranslation.page.search')} placeholder={t('contentTranslation.page.search')} onChange={(e) => setSearch(e.target.value)} />
          </div>

          {item && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{t('contentTranslation.page.oneItem')}</span>
              <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => show({ item: undefined, field: undefined })}>{t('contentTranslation.page.showAll')}</Button>
            </div>
          )}
          {wholeItem && allowed && <p className="text-xs leading-relaxed text-muted-foreground">{t('contentTranslation.page.itemHint')}</p>}

          {!list.data ? (list.isError
            ? <LoadFailed title={`${t('contentTranslation.page.loadFailed')} ${contentErrorWords(t, contentErrorCode(list.error))}`} onRetry={list.refetch} />
            : <SkeletonForm fields={4} />)
            : !items.length ? <Card className="p-6 text-sm text-muted-foreground" data-translations-empty>{t('contentTranslation.page.noneMatch')}</Card>
              : (
                <div className="space-y-3">
                  {items.map(({ id, texts }) => (
                    <Card key={contentKeyOf(texts[0])} className="divide-y divide-border/60 overflow-hidden" data-content-item={id}>
                      {texts.map((text) => {
                        const key = contentKeyOf(text);
                        return (
                          <TextRow
                            key={`${language}\n${key}`}
                            text={text}
                            language={language}
                            typed={typed[key] ?? null}
                            onType={(edit) => setTyped((was) => {
                              const { [key]: _before, ...others } = was;
                              return edit ? { ...others, [key]: edit } : others;
                            })}
                            actions={actions}
                            allowed={allowed}
                            canPublish={kind.can_publish}
                            wholeItem={wholeItem}
                            onAi={overview.ai && text.source !== null
                              ? (one, again) => askAi({ texts: [{ kind: one.kind, item_id: one.item_id, field: one.field }], again }) : null}
                            highlighted={text === target}
                          />
                        );
                      })}
                      {wholeItem && allowed && kind.can_publish && !status && !q && texts.some((text) => text.status === 'draft_reviewed') && (
                        <div className="p-4">
                          <Button
                            type="button" size="sm" className={ROW_BUTTON} data-action="publish-item"
                            disabled={publishing !== null || texts.some((text) => ['missing', 'outdated', 'draft_generated'].includes(text.status) || typed[contentKeyOf(text)] !== undefined)}
                            onClick={() => void publishItem(texts, id)}
                          >
                            {t('contentTranslation.page.publishItem')}
                          </Button>
                        </div>
                      )}
                    </Card>
                  ))}
                  {list.hasNextPage && (
                    <Button type="button" variant="outline" className="h-11 w-full sm:h-10" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('contentTranslation.page.more')}</Button>
                  )}
                </div>
              )}
        </div>
      </div>

      {ai && (
        <AiTranslateDialog workspaceId={workspaceId} languages={[language]} texts={ai.texts} again={ai.again} open={aiOpen} onOpenChange={setAiOpen} />
      )}
      <ReviewAllDialog
        action={bulk}
        language={language}
        count={bulk === 'publish' ? readyToPublish : now.generated}
        kinds={(bulk === 'publish' ? publishable : kinds).map((one) => one.id)}
        actions={actions}
        onClose={() => setBulk(null)}
      />
    </div>
  );
}
