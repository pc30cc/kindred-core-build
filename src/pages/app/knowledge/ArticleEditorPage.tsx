import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { useCurrentWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { useOneAtATime } from '@/hooks/useOneAtATime';
import { usePlatformRegion } from '@/hooks/usePlatformRegion';
import { useWorkspaceMembers } from '@/hooks/useWorkspaceMembers';
import { useAuth } from '@/features/auth/AuthContext';
import { useKBArticle, useCreateKBArticle, useUpdateKBArticle, useKBLockedText, useKBPermissions, isKBArticleLocked } from '@/hooks/useKnowledgeBase';
import { KnowledgeBaseApiError } from '@/lib/knowledge-base-api';
import { planRefusalText } from '@/lib/planRefusal';
import { KB_TITLE_MAX, kbArticleSlug, kbSlugHasName } from '../../../../shared/kbArticleSlug';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import RichTextEditor from '@/components/app/knowledge/RichTextEditor';
import {
  ArrowLeft, ArrowRight, FileText,
  BarChart3, CheckCircle2, AlertCircle, Loader2, Lock,
} from 'lucide-react';
import { askFirst, useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { useContentTranslationsOverview } from '@/hooks/useContentTranslations';
import { useKeysOnSale } from '@/hooks/useKeysOnSale';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import ArticleTranslationTab from '@/features/contentTranslation/ArticleTranslationTab';
import { hasTranslations } from '@/features/contentTranslation/words';
import { CONTENT_TRANSLATION_KEY } from '../../../../shared/contentTranslation';

/** Article content is HTML (see RichTextEditor's header comment) — SEO
 * checks read tag/text signals accordingly, not markdown syntax. */
function stripHtmlForCount(html: string): string {
  return (html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

export interface KnowledgeBaseArticleInput {
  title: string;
  slug: string;
  content: string;
  excerpt: string;
  locale: string;
  status: 'draft' | 'published' | 'archived';
  visible_in_widget: boolean;
  author_user_id?: string | null;
}

type FormData = {
  title: string; slug: string; content: string; excerpt: string;
  locale: string; status: string;
};

/** The author select's "no author shown" choice (stored as null). */
const AUTHOR_NONE = '__none';

/** What the editor says for a text that was emptied. */
const EMPTY_EDITOR = '<p></p>';

type SeoTipId = 'titleLength' | 'excerptLength' | 'cleanSlug' | 'wordCount' | 'headings';

function calcSeoScore(form: FormData) {
  const tips: { id: SeoTipId; passed: boolean }[] = [];
  const seoTitle = form.title;
  tips.push({ id: 'titleLength', passed: seoTitle.length >= 30 && seoTitle.length <= 70 });
  tips.push({ id: 'excerptLength', passed: (form.excerpt || '').length >= 100 && (form.excerpt || '').length <= 170 });
  // Left empty, the server makes it from the title (always a clean one).
  const slug = form.slug.trim() || kbArticleSlug(form.title);
  tips.push({ id: 'cleanSlug', passed: kbSlugHasName(slug) && /^[\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}-]+$/u.test(slug) });
  const wordCount = stripHtmlForCount(form.content).split(/\s+/).filter(Boolean).length;
  tips.push({ id: 'wordCount', passed: wordCount >= 300 });
  tips.push({ id: 'headings', passed: /<h[23][\s>]/i.test(form.content) });
  const passed = tips.filter((t) => t.passed).length;
  const total = tips.length;
  const pct = Math.round((passed / total) * 100);
  return { tips, passed, total, pct };
}

/**
 * Knowledge Base — dedicated create/edit page for a single article.
 * A full page (not an inline panel) so the editor has room to breathe and an
 * article gets its own shareable/bookmarkable URL, same as any other record
 * in the app.
 */
export default function ArticleEditorPage() {
  const { t, dir } = useTranslation();
  const rtl = dir === 'rtl';
  const BackIcon = rtl ? ArrowRight : ArrowLeft;
  const navigate = useNavigate();
  const wsPath = useWorkspacePath();
  const { id } = useParams<{ id?: string }>();
  const isNew = !id;
  const workspace = useCurrentWorkspace();
  const { allowedLocales, canSwitchLanguage } = usePlatformRegion();
  const activeLocales = allowedLocales.length ? allowedLocales : ['en', 'fa', 'tr'];
  const LOCALE_LABELS: Record<string, string> = { en: 'English', fa: 'فارسی', tr: 'Türkçe' };

  const { data: existing, isLoading: articleLoading, error: articleError, refetch: readArticleAgain } = useKBArticle(workspace?.id, id);
  const { user } = useAuth();
  const { data: members } = useWorkspaceMembers(workspace?.id);
  const { run: runSave } = useOneAtATime();
  const createArticle = useCreateKBArticle(workspace?.id);
  const updateArticle = useUpdateKBArticle(workspace?.id);

  // Simple billing phase 4: an article over the plan's limit is read-only
  // (the server refuses the PATCH with 403 kb_article_locked).
  const locked = !isNew && isKBArticleLocked(existing);
  const lockedText = useKBLockedText();
  // Who may not write articles opens a saved one to read, and no empty form.
  const may = useKBPermissions(workspace?.id);
  const readOnly = locked || !may.manage;

  const emptyForm: FormData = {
    title: '', slug: '', content: '', excerpt: '', locale: activeLocales[0] || 'en', status: 'draft',
  };
  const [form, setForm] = useState<FormData>(emptyForm);
  // The saved version the form was filled from.
  const [loaded, setLoaded] = useState<{ form: FormData; updatedAt: string | null } | null>(null);
  // The author shown in the widget (a workspace member, or none). Sent only
  // when changed here: a new article's default is its creator (the server's),
  // an existing one keeps what it has.
  const [authorChoice, setAuthorChoice] = useState<string | null>(null);
  const storedAuthor = isNew ? (user?.id ?? null) : (existing?.author_user_id ?? null);
  const authorValue = (() => {
    const id = authorChoice ?? storedAuthor ?? AUTHOR_NONE;
    // Someone who is no longer a member is not shown in the widget either.
    return id !== AUTHOR_NONE && members && !members.some((m) => m.user_id === id) ? AUTHOR_NONE : id;
  })();

  useEffect(() => {
    if (isNew || !existing) return;
    const updatedAt = existing.updated_at || null;
    if (loaded) {
      // Read again and newer than what is shown (the first copy may be an
      // older read): shown in its place, unless the writer has begun.
      const begun = (Object.keys(form) as Array<keyof FormData>).some((k) => form[k] !== loaded.form[k]);
      if (begun || updatedAt === loaded.updatedAt) return;
    }
    const saved: FormData = {
      title: existing.title || '',
      slug: existing.slug || '',
      content: existing.content || '',
      excerpt: existing.excerpt || '',
      locale: existing.locale || activeLocales[0] || 'en',
      status: existing.status || 'draft',
    };
    setForm(saved);
    setLoaded({ form: saved, updatedAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existing, isNew]);

  const seoScore = useMemo(() => calcSeoScore(form), [form]);
  const wordCount = useMemo(() => stripHtmlForCount(form.content).split(/\s+/).filter(Boolean).length, [form.content]);
  const seoTipLabels: Record<SeoTipId, string> = {
    titleLength: t('knowledgeBase.editor.seo.titleLength'),
    excerptLength: t('knowledgeBase.editor.seo.excerptLength'),
    cleanSlug: t('knowledgeBase.editor.seo.cleanSlug'),
    wordCount: t('knowledgeBase.editor.seo.wordCount'),
    headings: t('knowledgeBase.editor.seo.headings'),
  };

  // What the form started from: the saved article, or the empty form (whose
  // language and status are chosen, not written).
  const start = isNew ? emptyForm : loaded?.form;
  const written = (Object.keys(emptyForm) as Array<keyof FormData>).filter((k) => !isNew || (k !== 'locale' && k !== 'status'));
  const valueOf = (f: FormData, k: keyof FormData) => (k === 'content' && f.content === EMPTY_EDITOR ? '' : f[k]);
  const changed = !readOnly && !!start && (
    (authorChoice !== null && authorChoice !== (storedAuthor ?? AUTHOR_NONE))
    || written.some((k) => valueOf(form, k) !== valueOf(start, k)));
  const saved = useUnsavedChanges(changed);

  // The article in the widget's other languages: its own tab, where the widget offers any.
  // With translations on no plan that can be had, only where the help center has some.
  const [params, setParams] = useSearchParams();
  const { data: overview } = useContentTranslationsOverview(may.manage ? workspace?.id : undefined, { staleTime: 60_000 });
  const onSale = useKeysOnSale(overview?.ready && !overview.allowed ? [CONTENT_TRANSLATION_KEY] : []).length > 0;
  const own = isNew ? form.locale : existing?.locale;
  const languages = overview?.ready && !locked && (overview.allowed || onSale || hasTranslations(overview.kinds.filter((kind) => kind.id === 'kb_article')))
    ? overview.languages.filter((language) => language !== own) : [];
  const tab = languages.length && params.get('tab') === 'translations' ? 'translations' : 'article';
  const asked = params.get('language') ?? '';
  const show = (next: { tab?: string; language?: string }) => setParams((now) => {
    const to = new URLSearchParams(now);
    if (next.tab === 'article') { to.delete('tab'); to.delete('language'); }
    else { to.set('tab', 'translations'); if (next.language) to.set('language', next.language); }
    return to;
  }, { replace: true });

  const goBack = () => navigate(wsPath('/knowledge-base'));

  /**
   * A published article is meant to be visible everywhere it's consumed
   * (public help center, chat widget, Telegram) — there is no longer a
   * separate per-article visibility toggle, so this is always true.
   */
  const handleSave = async () => {
    if (readOnly) return;
    if (form.title.trim().length > KB_TITLE_MAX) {
      toast({
        title: t('knowledgeBase.editor.saveFailed'),
        description: t('knowledgeBase.editor.titleTooLong', { max: KB_TITLE_MAX }),
        variant: 'destructive',
      });
      return;
    }
    // NOTE: `used_by_ai` is intentionally NOT part of the payload so editing
    // an article never overwrites the AI-consumption flag.
    const payload: KnowledgeBaseArticleInput = {
      title: form.title,
      // Empty: the server makes it from the title.
      slug: form.slug.trim(),
      content: form.content,
      excerpt: form.excerpt,
      locale: form.locale,
      status: form.status as KnowledgeBaseArticleInput['status'],
      visible_in_widget: true,
      ...(authorChoice !== null ? { author_user_id: authorChoice === AUTHOR_NONE ? null : authorChoice } : {}),
    };
    try {
      if (id) {
        await updateArticle.mutateAsync({ id, ...payload, ...(loaded?.updatedAt ? { expected_updated_at: loaded.updatedAt } : {}) });
      } else {
        await createArticle.mutateAsync(payload);
      }
      toast({
        title: form.status === 'published'
          ? t('knowledgeBase.editor.publishedSuccess')
          : t('knowledgeBase.editor.savedSuccess'),
      });
      saved();
      goBack();
    } catch (e) {
      const err = e instanceof KnowledgeBaseApiError ? e : null;
      const description =
        err?.code === 'knowledge_base_permission_denied'
          ? t(err.permission === 'can_publish_knowledge_base' ? 'knowledgeBase.editor.permissionDenied' : 'knowledgeBase.editor.manageDenied')
          : err?.code === 'kb_article_locked'
            ? lockedText('saveBlocked')
          : err?.code === 'invalid_author'
            ? t('knowledgeBase.editor.authorInvalid')
          : err?.code === 'slug_taken'
            ? t('knowledgeBase.editor.slugTaken')
          : err?.code === 'article_changed'
            ? t('knowledgeBase.editor.articleChanged')
          : err?.upgradeRequired
            ? planRefusalText(err) ?? t('planRefusal.limit')
            : undefined;
      toast({ title: t('knowledgeBase.editor.saveFailed'), description, variant: 'destructive' });
    }
  };

  if (isNew && !may.manage) {
    return (
      <div className="py-16 text-center" dir={dir}>
        <p className="text-sm text-muted-foreground mb-4">{t('knowledgeBase.editor.manageDenied')}</p>
        <Button variant="outline" onClick={goBack} className="gap-2">
          <BackIcon className="h-4 w-4" />{t('knowledgeBase.editor.back')}
        </Button>
      </div>
    );
  }
  if (!isNew && articleLoading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!isNew && !articleLoading && !existing) {
    // Only the server's own "not found" says the article is gone.
    const unread = !!articleError && !(articleError instanceof KnowledgeBaseApiError && articleError.status === 404);
    return (
      <div className="py-16 text-center" dir={dir}>
        {unread
          ? <LoadFailed compact title={t('common.loadFailed')} onRetry={readArticleAgain} />
          : <p className="text-sm text-muted-foreground mb-4">{t('knowledgeBase.editor.notFound')}</p>}
        <Button variant="outline" onClick={goBack} className="gap-2">
          <BackIcon className="h-4 w-4" />{t('knowledgeBase.editor.back')}
        </Button>
      </div>
    );
  }

  const articleForm = (
    <div className="p-4 sm:p-6 space-y-4">
      {locked && (
        <div data-kb-locked-notice role="status" className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5 text-xs text-foreground">
          <Lock className="h-3.5 w-3.5 mt-0.5 shrink-0 text-warning" />
          <span>{lockedText('editorNotice')}</span>
        </div>
      )}
      {/* Shown read-only (locked, or not theirs to write): every field is disabled. */}
      <fieldset disabled={readOnly} className="space-y-4 min-w-0">
      <div>
        <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
          {t('knowledgeBase.editor.titleLabel')} <span className="text-destructive">*</span>
        </label>
        <Input value={form.title} onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))} placeholder={t('knowledgeBase.editor.titlePlaceholder')} className="text-base" />
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground mb-1.5 block">{t('knowledgeBase.editor.contentLabel')}</label>
        {/* The editor has no read-only mode: a read-only article's body can't be focused. */}
        <div className={readOnly ? 'pointer-events-none opacity-80' : undefined} aria-disabled={readOnly || undefined}>
          <RichTextEditor
            value={form.content}
            onChange={(html) => { if (!readOnly) setForm((p) => ({ ...p, content: html })); }}
            placeholder={t('knowledgeBase.editor.contentPlaceholder')}
            dir={dir}
          />
        </div>
        <div className="mt-1 px-1 flex items-center justify-between text-[10px] text-muted-foreground">
          <span>{t('knowledgeBase.editor.wordCount', { count: String(wordCount) })}</span>
        </div>
      </div>

      <div className={`grid grid-cols-1 gap-3 ${canSwitchLanguage ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
        <div>
          <label className="text-xs font-medium text-muted-foreground mb-1.5 block">{t('knowledgeBase.editor.slugLabel')}</label>
          <Input value={form.slug} onChange={(e) => setForm((p) => ({ ...p, slug: e.target.value }))} dir="ltr" placeholder="my-article-slug" />
          <p className="text-[10px] text-muted-foreground mt-1">{t('knowledgeBase.editor.slugHint')}</p>
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground mb-1.5 block">{t('common.status')}</label>
          <Select value={form.status} onValueChange={(v) => setForm((p) => ({ ...p, status: v }))}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="draft">{t('knowledgeBase.draft')}</SelectItem>
              <SelectItem value="published" disabled={!may.publish}>{t('knowledgeBase.published')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {canSwitchLanguage && (
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1.5 block">{t('knowledgeBase.editor.localeLabel')}</label>
            <Select value={form.locale} onValueChange={(v) => setForm((p) => ({ ...p, locale: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {activeLocales.map((loc) => (
                  <SelectItem key={loc} value={loc}>{LOCALE_LABELS[loc] || loc}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      <div>
        <label htmlFor="kb-article-author" className="text-xs font-medium text-muted-foreground mb-1.5 block">{t('knowledgeBase.editor.authorLabel')}</label>
        <Select value={authorValue} onValueChange={(v) => setAuthorChoice(v)}>
          <SelectTrigger id="kb-article-author" data-kb-author className="sm:max-w-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={AUTHOR_NONE}>{t('knowledgeBase.editor.authorNone')}</SelectItem>
            {(members ?? []).map((m) => (
              <SelectItem key={m.user_id} value={m.user_id}>{m.full_name || m.email || m.user_id}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-[10px] text-muted-foreground mt-1">{t('knowledgeBase.editor.authorHint')}</p>
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground mb-1.5 block">{t('knowledgeBase.editor.excerptLabel')}</label>
        <Input value={form.excerpt} onChange={(e) => setForm((p) => ({ ...p, excerpt: e.target.value }))} placeholder={t('knowledgeBase.editor.excerptPlaceholder')} />
      </div>

      <div className="border border-border rounded-xl overflow-hidden">
        <div className="px-4 py-3 bg-secondary/30 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-primary" />
            <span className="text-xs font-semibold text-foreground">{t('knowledgeBase.editor.seoScore')}</span>
          </div>
          <div className="flex items-center gap-2">
            <div className={`w-2 h-2 rounded-full ${seoScore.pct >= 80 ? 'bg-success' : seoScore.pct >= 50 ? 'bg-warning' : 'bg-destructive'}`} />
            <span className={`text-xs font-bold ${seoScore.pct >= 80 ? 'text-success' : seoScore.pct >= 50 ? 'text-warning' : 'text-destructive'}`}>
              {seoScore.pct}%
            </span>
          </div>
        </div>
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
          {seoScore.tips.map((tip) => (
            <div key={tip.id} className="flex items-center gap-2 text-xs">
              {tip.passed ? <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" /> : <AlertCircle className="w-3.5 h-3.5 text-muted-foreground shrink-0" />}
              <span className={tip.passed ? 'text-foreground' : 'text-muted-foreground'}>{seoTipLabels[tip.id]}</span>
            </div>
          ))}
        </div>
      </div>

      </fieldset>

      <div className="flex items-center justify-end gap-3 pt-2 border-t border-border">
        <Button variant="outline" onClick={goBack}>{may.manage ? t('common.cancel') : t('knowledgeBase.editor.back')}</Button>
        {may.manage && <Button
          onClick={() => runSave(handleSave)}
          disabled={locked || createArticle.isPending || updateArticle.isPending || !form.title}
          title={locked ? lockedText('tooltip') : undefined}
        >
          {createArticle.isPending || updateArticle.isPending
            ? t('common.loading')
            : form.status === 'published'
              ? t('knowledgeBase.editor.publishAction')
              : id ? t('common.save') : t('common.create')}
        </Button>}
      </div>
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in" dir={dir}>
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={goBack} className="gap-1.5 shrink-0">
          <BackIcon className="w-4 h-4" />{t('knowledgeBase.editor.back')}
        </Button>
      </div>

      <div className="card-elevated">
        <div className="px-4 sm:px-6 py-4 border-b border-border flex items-center gap-2 bg-secondary/30">
          <FileText className="w-4 h-4 text-primary" />
          <h1 className="text-base font-semibold text-foreground">
            {isNew ? t('knowledgeBase.newArticle') : may.manage ? t('knowledgeBase.editor.editTitle') : t('knowledgeBase.editor.view')}
          </h1>
        </div>

        {!languages.length ? articleForm : (
          // Only what the tab itself holds is lost by leaving it; the article's own form stays.
          <Tabs value={tab} onValueChange={(next) => (changed ? show({ tab: next }) : askFirst(() => show({ tab: next })))} activationMode="manual">
            <TabsList className="mx-4 mt-4 h-auto sm:mx-6">
              <TabsTrigger value="article" className="min-h-10">{t('contentTranslationHelp.article')}</TabsTrigger>
              <TabsTrigger value="translations" className="min-h-10">{t('contentTranslationHelp.tab')}</TabsTrigger>
            </TabsList>
            <TabsContent value="article" className="mt-0">{articleForm}</TabsContent>
            <TabsContent value="translations" className="mt-0 p-4 sm:p-6">
              {!workspace || !existing || isNew || changed ? (
                <div className="space-y-3" data-save-first>
                  <p className="text-sm text-muted-foreground">{t(isNew ? 'contentTranslationHelp.saveFirst' : 'contentTranslationHelp.saveChangesFirst')}</p>
                  <Button variant="outline" className="h-11" onClick={() => show({ tab: 'article' })}>{t('contentTranslationHelp.backToArticle')}</Button>
                </div>
              ) : (
                <ArticleTranslationTab
                  workspaceId={workspace.id} articleId={existing.id} published={existing.status === 'published'}
                  languages={languages} language={languages.includes(asked) ? asked : languages[0]} onLanguage={(language) => show({ language })}
                  allowed={overview!.allowed} ai={overview!.ai}
                  canPublish={overview!.kinds.find((kind) => kind.id === 'kb_article')?.can_publish ?? may.publish}
                />
              )}
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}
