import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ReadPending } from '@/components/common/ReadPending';
import { useTranslation } from '@/i18n';
import { useCurrentWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { usePlatformRegion } from '@/hooks/usePlatformRegion';
import { useKBArticles, useDeleteKBArticle, useKBLockedText, useKBPermissions, isKBArticleLocked } from '@/hooks/useKnowledgeBase';
import { KnowledgeBaseApiError } from '@/lib/knowledge-base-api';
import { toast } from '@/hooks/use-toast';
import { lazyPage } from '@/lib/perf/lazyPage';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import KnowledgeQnaTab from '@/components/app/knowledge/KnowledgeQnaTab';
import KnowledgeFilesTab from '@/components/app/knowledge/KnowledgeFilesTab';
import { useKnowledgeAiTabs } from '@/components/app/knowledge/useKnowledgeAiTabs';
import { isKbAiTab, kbTabFromParam, type KbTab } from '@/components/app/knowledge/knowledgeBaseTabs';
import { TranslateLink } from '@/features/contentTranslation/TranslateLink';
import { askFirst } from '@/features/unsaved/unsavedChanges';
import { searchable, textMatcher } from '@/lib/searchText';
import {
  Plus, Trash2, BookOpen, Search, Eye, ThumbsUp, Globe,
  FileText, Edit, BookMarked, MessageCircleQuestion, Sparkles, Lock,
  GraduationCap, Gauge, Loader2,
} from 'lucide-react';

// The assistant's tabs are the AI section's knowledge pages as they are
// (embedded), each downloaded the first time it is opened: the Knowledge
// Base itself loads no more than before, and nothing of them for a member
// who never sees them.
const WebPagesTab = lazyPage(() => import('@/pages/app/ai-agent/WebPagesPage'));
const LearningTab = lazyPage(() => import('@/pages/app/ai-agent/LearningCandidatesPage'));
const StatusTab = lazyPage(() => import('@/components/app/knowledge/KnowledgeStatusTab'));

const TAB_TRIGGER = 'flex-1 sm:flex-initial gap-2.5 rounded-xl px-6 py-3.5 text-base font-bold data-[state=active]:shadow-md';

/**
 * Knowledge Base — the ONE place knowledge is managed. Articles, Q&A and
 * files live here as tabs; every consumer (AI retrieval, the chat widget,
 * the Telegram plugin's FAQ/help-article menu) reads the SAME rows — there
 * is no per-surface copy of this content anywhere else.
 *
 * Creating/editing an article and the AI-powered "scan my website" builder
 * are each their own dedicated page (ArticleEditorPage, AiBuilderPage). The
 * AI builder is gated by its own plan entitlement (`ai_kb_builder`);
 * articles, Q&A and files have no AI dependency and stay fully usable on
 * any plan, for every member who may write them; the others read them
 * (useKBPermissions: the server's own answer).
 *
 * The assistant's own tabs (owner, 2026-11-01: the site's pages it crawls,
 * learning from operators, its knowledge status; knowledgeBaseTabs.ts) were
 * the AI section's knowledge pages. They show only to those who may manage
 * the assistant, by the AI section's own rule (useKnowledgeAiTabs.ts), and
 * never change what the rest of this page offers.
 */
export default function KnowledgeBasePage() {
  const { t, dir } = useTranslation();
  const workspace = useCurrentWorkspace();
  const navigate = useNavigate();
  const wsPath = useWorkspacePath();
  const [params, setParams] = useSearchParams();
  const aiTabs = useKnowledgeAiTabs();
  const requested = kbTabFromParam(params.get('tab'));
  // A link to one of the assistant's tabs waits for the member's role, the
  // plan and the AI switches; a member who may not see it gets Articles.
  const waitingForAiTab = isKbAiTab(requested) && !aiTabs.known;
  const activeTab: KbTab =
    requested && (!isKbAiTab(requested) || waitingForAiTab || aiTabs[requested]) ? requested : 'articles';
  // The platform's active region/language mode decides which article
  // languages exist here — a single-language platform must not offer a
  // language picker or let articles be authored in a language visitors on
  // this platform can never see.
  const { allowedLocales, canSwitchLanguage } = usePlatformRegion();
  const activeLocales = allowedLocales.length ? allowedLocales : ['en', 'fa', 'tr'];
  const LOCALE_LABELS: Record<string, string> = { en: 'English', fa: 'فارسی', tr: 'Türkçe' };
  const [locale, setLocale] = useState(activeLocales[0] || 'en');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  // The list must never hide articles just because they were authored in a
  // language the platform no longer offers for NEW content — a Turkish
  // article on a now-Persian-only platform still exists and still needs to
  // be visible/editable/deletable.
  const listLocale = canSwitchLanguage ? locale : undefined;
  // Every status at once: the counts on top are of all of them, whatever the
  // list below is narrowed to.
  const articleList = useKBArticles(workspace?.id, listLocale);
  const { data: articles, refetch: refetchArticles } = articleList;

  const setActiveTab = (value: string) => {
    const next = new URLSearchParams(params);
    const tab = kbTabFromParam(value);
    if (tab && tab !== 'articles') next.set('tab', tab); else next.delete('tab');
    setParams(next, { replace: true });
    // Back on Articles: one may have been made meanwhile (a learned answer
    // published as an article, on the learning tab).
    if (tab === 'articles' && activeTab !== 'articles') void refetchArticles();
  };
  const deleteArticle = useDeleteKBArticle(workspace?.id);
  const lockedText = useKBLockedText();
  // Who may not write reads here: no button that only ends in a refusal.
  const may = useKBPermissions(workspace?.id);

  // Gone for good, from the help center, the widget and the AI: asked first.
  const handleDelete = (article: { id: string; title: string }) => {
    if (!window.confirm(t('knowledgeBase.deleteConfirm', { title: article.title }))) return;
    deleteArticle.mutate(article.id, {
      onError: (e) => toast({
        variant: 'destructive',
        title: t('knowledgeBase.deleteFailed'),
        description: e instanceof KnowledgeBaseApiError && e.code === 'knowledge_base_permission_denied'
          ? t('knowledgeBase.deleteDenied')
          : undefined,
      }),
    });
  };

  const query = searchQuery.trim();
  const inTitle = textMatcher(query);
  const filtered = articles?.filter((a) =>
    (statusFilter === 'all' || a.status === statusFilter)
    && (!query || inTitle(searchable(a.title)))
  );

  // Visitors' votes from the widget and the help center, on the articles listed.
  const helpfulVotes = articles?.reduce((sum, a) => sum + (a.feedback?.helpful ?? 0), 0) ?? '—';
  const publishedCount = articles?.filter((a) => a.status === 'published').length ?? '—';

  const statusBadge: Record<string, string> = {
    draft: 'bg-muted text-muted-foreground',
    published: 'bg-success/15 text-success border border-success/20',
    archived: 'bg-warning/15 text-warning border border-warning/20',
  };
  const statusLabel: Record<string, string> = {
    draft: t('knowledgeBase.draft'),
    published: t('knowledgeBase.published'),
    archived: t('knowledgeBase.archived'),
  };

  return (
    <div className="space-y-6 animate-fade-in" dir={dir}>
      {/* Hero header */}
      <div data-page-hero="knowledge-base" className="relative overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-br from-primary/10 via-primary/5 to-transparent p-6 sm:p-8">
        <div className="pointer-events-none absolute -top-16 -end-16 h-56 w-56 rounded-full bg-primary/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-20 -start-10 h-48 w-48 rounded-full bg-primary/10 blur-3xl" />
        <div className="relative flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-4">
            <div data-hero-icon className="h-12 w-12 rounded-2xl bg-gradient-to-br from-primary to-primary/60 shadow-lg shadow-primary/30 flex items-center justify-center shrink-0">
              <BookMarked className="h-6 w-6 text-primary-foreground" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">{t('knowledgeBase.title')}</h1>
              <p className="text-sm text-muted-foreground mt-1.5 max-w-xl">
                {t('knowledgeBase.subtitle')}
              </p>
              {activeTab === 'articles' && may.manage && <TranslateLink kind="kb_article" className="mt-2 text-xs" />}
            </div>
          </div>
          {activeTab === 'articles' && may.manage && (
            <div data-hero-tools className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => navigate(wsPath('/knowledge-base/ai-builder'))} className="gap-2">
                <Sparkles className="w-4 h-4" />
                <span>{t('knowledgeBase.aiBuilder.cta')}</span>
              </Button>
              <Button onClick={() => navigate(wsPath('/knowledge-base/articles/new'))} className="gap-2 shadow-md shadow-primary/20">
                <Plus className="w-4 h-4" />
                <span>{t('knowledgeBase.newArticle')}</span>
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Big, unmistakable section switch — Articles vs Q&A are different
          content types with different consumers; this must never read as
          a minor filter toggle. */}
      <Tabs value={activeTab} onValueChange={(next) => askFirst(() => setActiveTab(next))} activationMode="manual" className="space-y-6">
        <TabsList data-kb-tabs className="h-auto w-full flex-wrap sm:w-auto gap-2 rounded-2xl bg-muted/60 p-2">
          <TabsTrigger value="articles" data-kb-tab="articles" className={TAB_TRIGGER}>
            <BookOpen className="w-5 h-5" /> {t('knowledgeBase.tabs.articles')}
          </TabsTrigger>
          <TabsTrigger value="qna" data-kb-tab="qna" className={TAB_TRIGGER}>
            <MessageCircleQuestion className="w-5 h-5" /> {t('knowledgeBase.tabs.qna')}
          </TabsTrigger>
          <TabsTrigger value="files" data-kb-tab="files" className={TAB_TRIGGER}>
            <FileText className="w-5 h-5" /> {t('knowledgeBase.tabs.files')}
          </TabsTrigger>
          {aiTabs.web && (
            <TabsTrigger value="web" data-kb-tab="web" className={TAB_TRIGGER}>
              <Globe className="w-5 h-5" /> {t('aiAgent.kbTabs.web')}
            </TabsTrigger>
          )}
          {aiTabs.learning && (
            <TabsTrigger value="learning" data-kb-tab="learning" className={TAB_TRIGGER}>
              <GraduationCap className="w-5 h-5" /> {t('aiAgent.kbTabs.learning')}
            </TabsTrigger>
          )}
          {aiTabs.status && (
            <TabsTrigger value="status" data-kb-tab="status" className={TAB_TRIGGER}>
              <Gauge className="w-5 h-5" /> {t('aiAgent.kbTabs.status')}
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="articles" className="space-y-6 mt-0">
          {/* Stats */}
          <div data-kb-stats className="grid grid-cols-3 gap-2.5">
            <div className="stat-card flex flex-col items-center text-center px-2 py-3">
              <BookOpen className="w-4 h-4 text-primary mb-1" />
              <div className="text-lg font-bold text-foreground">{articles?.length ?? '—'}</div>
              <div className="text-[11px] text-muted-foreground">{t('knowledgeBase.stats.articles')}</div>
            </div>
            <div className="stat-card flex flex-col items-center text-center px-2 py-3">
              <ThumbsUp className="w-4 h-4 text-success mb-1" />
              <div className="text-lg font-bold text-foreground">{helpfulVotes}</div>
              <div className="text-[11px] text-muted-foreground">{t('knowledgeBase.stats.helpful')}</div>
            </div>
            <div className="stat-card flex flex-col items-center text-center px-2 py-3">
              <Globe className="w-4 h-4 text-warning mb-1" />
              <div className="text-lg font-bold text-foreground">{publishedCount}</div>
              <div className="text-[11px] text-muted-foreground">{t('knowledgeBase.published')}</div>
            </div>
          </div>

          {/* Filters */}
          <div className="flex gap-3 flex-wrap">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                className="ps-9"
                placeholder={t('knowledgeBase.searchArticles')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            {canSwitchLanguage && (
              <Select value={locale} onValueChange={setLocale}>
                <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {activeLocales.map((loc) => (
                    <SelectItem key={loc} value={loc}>{LOCALE_LABELS[loc] || loc}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('knowledgeBase.status.all')}</SelectItem>
                <SelectItem value="draft">{t('knowledgeBase.draft')}</SelectItem>
                <SelectItem value="published">{t('knowledgeBase.published')}</SelectItem>
                <SelectItem value="archived">{t('knowledgeBase.archived')}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Article List */}
          <div className="card-elevated">
            <div className="px-5 py-4 border-b border-border">
              <h2 data-card-title className="text-sm font-semibold text-foreground">{t('knowledgeBase.allArticles')}</h2>
            </div>
            {!articles || !filtered ? (
              <ReadPending
                query={articleList}
                skeleton={
                  <div className="p-8 space-y-3">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="animate-pulse flex items-center gap-3 px-5 py-3">
                        <div className="w-8 h-8 rounded-lg bg-muted" />
                        <div className="flex-1 space-y-2">
                          <div className="h-3.5 bg-muted rounded w-48" />
                          <div className="h-2.5 bg-muted rounded w-32" />
                        </div>
                      </div>
                    ))}
                  </div>
                }
              />
            ) : !filtered.length ? (
              <div className="py-16 px-4 text-center">
                <BookOpen className="w-10 h-10 text-muted-foreground/30 mx-auto mb-3" />
                <p className="text-sm font-medium text-foreground mb-1 [overflow-wrap:anywhere]">
                  {!articles.length
                    ? t('knowledgeBase.noArticles')
                    : query ? t('knowledgeBase.noMatch', { query }) : t('knowledgeBase.noneInStatus')}
                </p>
                {!articles.length && may.manage && <p className="text-xs text-muted-foreground">{t('knowledgeBase.noArticlesHint')}</p>}
              </div>
            ) : (
              <div className="divide-y divide-border/50">
                {filtered.map((article) => {
                  // Over the plan's article limit: hidden from the help center,
                  // the widget and the AI, read-only here; delete stays open.
                  const locked = isKBArticleLocked(article);
                  return (
                  <div key={article.id} data-kb-locked={locked ? 'true' : undefined} className="px-5 py-3.5 hover:bg-muted/30 transition-colors flex items-center gap-4">
                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${locked ? 'bg-muted' : 'bg-primary/10'}`}>
                      {locked ? <Lock className="w-4 h-4 text-muted-foreground" /> : <FileText className="w-4 h-4 text-primary" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`text-sm font-medium truncate ${locked ? 'text-muted-foreground' : 'text-foreground'}`}>{article.title}</span>
                        <Badge data-kb-status={article.status} className={`text-[10px] px-1.5 py-0 ${statusBadge[article.status]}`}>{statusLabel[article.status] || article.status}</Badge>
                        {locked && (
                          <Badge data-kb-lock-badge variant="outline" className="text-[10px] px-1.5 py-0 gap-1" title={lockedText('tooltip')}>
                            <Lock className="h-2.5 w-2.5" />{lockedText('badge')}
                          </Badge>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {/* A locked article opens read-only (the owner can still read it). */}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => navigate(wsPath(`/knowledge-base/articles/${article.id}`))}
                        title={locked ? lockedText('tooltip') : may.manage ? t('common.edit') : t('knowledgeBase.editor.view')}
                      >
                        {locked || !may.manage ? <Eye className="h-3.5 w-3.5" /> : <Edit className="h-3.5 w-3.5" />}
                      </Button>
                      {may.manage && (
                        <Button variant="ghost" size="icon" className="h-8 w-8" data-kb-delete onClick={() => handleDelete(article)} title={t('common.delete')}>
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </TabsContent>

        <TabsContent value="qna" className="mt-0">
          <KnowledgeQnaTab readOnly={!may.sources} />
        </TabsContent>

        <TabsContent value="files" className="mt-0">
          <KnowledgeFilesTab readOnly={!may.sources} />
        </TabsContent>

        {aiTabs.web && (
          <TabsContent value="web" className="mt-0">
            <WebPagesTab embedded />
          </TabsContent>
        )}
        {aiTabs.learning && (
          <TabsContent value="learning" className="mt-0">
            <LearningTab embedded />
          </TabsContent>
        )}
        {aiTabs.status && (
          <TabsContent value="status" className="mt-0">
            <StatusTab />
          </TabsContent>
        )}
        {waitingForAiTab && (
          <TabsContent value={activeTab} className="mt-0">
            <div data-kb-tab-waiting className="flex justify-center py-20">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
