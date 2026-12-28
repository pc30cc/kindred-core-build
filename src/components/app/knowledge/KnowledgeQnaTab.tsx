import { useEffect, useRef, useState } from 'react';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { usePlatformRegion } from '@/hooks/usePlatformRegion';
import { useTranslation } from '@/i18n';
import { aiAgentApi } from '@/lib/ai-agent-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { sameInput, useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { FlowSelect } from '@/features/widgetFlows/FlowSelect';
import { flowsOffered, type FlowOffer } from '@/features/widgetFlows/flowOffer';
import { flowErrorWords, flowWord } from '@/features/widgetFlows/words';
import { widgetFlowsApi } from '@/lib/widget-flows-api';
import {
  MessageCircleQuestion, Loader2, Plus, Trash2, Pencil, Save, X, Search,
  GraduationCap, CheckCircle2, HelpCircle, Waypoints,
} from 'lucide-react';

/**
 * Knowledge Base — Q&A tab.
 *
 * Same `ai_agent_qna` data every consumer reads: the AI assistant's
 * retrieval, the Telegram plugin's FAQ menu, and (going forward) any other
 * channel. This is the ONE place operators author it — there is no
 * per-channel copy of this content anywhere else. Writing is the owner's and
 * the admins' (`readOnly`: everyone else reads the list).
 */
type QnaItem = {
  id: string;
  question: string;
  answer: string;
  locale: string;
  enabled: boolean;
  /** The guided flow it starts when a visitor presses it in the widget. */
  flow_id?: string | null;
};

/** A refused change; the server's reason is in its body. */
type QnaApiError = Error & { body?: { error?: string } };

/** Entries read at a time. */
const PAGE = 100;
/** The largest page the server gives. */
const MAX_PAGE = 500;

const LOCALE_LABELS: Record<string, string> = { en: 'English', fa: 'فارسی', tr: 'Türkçe' };

export default function KnowledgeQnaTab({ readOnly = false }: { readOnly?: boolean }) {
  const { t, dir, locale: panelLocale } = useTranslation();
  const workspace = useCurrentWorkspace();
  const wsId = workspace?.id;
  const { allowedLocales, canSwitchLanguage } = usePlatformRegion();
  const activeLocales = allowedLocales.length ? allowedLocales : ['en', 'fa', 'tr'];

  const tr = (k: string, fb: string, vars?: Record<string, string>) => {
    const v = t(`aiAgent.qna.${k}` as never, vars) as unknown as string;
    return !v || v === `aiAgent.qna.${k}` ? fb : v;
  };

  const [items, setItems] = useState<QnaItem[]>([]);
  /** How many entries match the search, and what the workspace has in all. */
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({ all: 0, enabled: 0 });
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  /** The search as it is asked of the server: what was typed, once the typing stops. */
  const [search, setSearch] = useState('');
  const [localeFilter, setLocaleFilter] = useState('all');

  const [showAdd, setShowAdd] = useState(false);
  const [q, setQ] = useState('');
  const [a, setA] = useState('');
  const [locale, setLocale] = useState(activeLocales[0] || 'en');
  const [flow, setFlow] = useState('');
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editQ, setEditQ] = useState('');
  const [editA, setEditA] = useState('');
  const [editLocale, setEditLocale] = useState('en');
  const [editFlow, setEditFlow] = useState('');
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const edited = items.find((it) => it.id === editingId);
  useUnsavedChanges(!!q.trim() || !!a.trim() || !!flow
    || (!!edited && !sameInput([editQ, editA, editLocale, editFlow], [edited.question, edited.answer, edited.locale || 'en', edited.flow_id ?? ''])));

  /** The workspace's guided flows, which a question may start; undefined while there is nothing to offer them from. */
  const [flows, setFlows] = useState<FlowOffer>();
  useEffect(() => {
    setFlows(undefined);
    if (!wsId || readOnly) return;
    let gone = false;
    widgetFlowsApi.list(wsId).then((read) => { if (!gone && read.available) setFlows(read); }, () => {});
    return () => { gone = true; };
  }, [wsId, readOnly]);
  const flowText = (key: string) => flowWord(t, panelLocale, key);
  /** The flow of a question, in its form: once there is one to give, and for a question that has one (`saved`). */
  const flowField = (value: string, saved: string, onPick: (id: string) => void) => flows && (saved || flowsOffered(flows)) && (
    <div className="space-y-1" data-qna-flow>
      <FlowSelect offer={flows} value={value} optional={flowText('select.noneQuestion')} notLive={flowText('select.notLiveQuestion')} onPick={onPick} />
      {value && <p className="text-[11px] leading-relaxed text-muted-foreground">{flowText('select.question')}</p>}
    </div>
  );
  /** Why a save did not work: a question that is there already, or the server's word on its flow. */
  const refusal = (e: unknown, fallback: string) => {
    const code = (e as QnaApiError)?.body?.error || (e as QnaApiError)?.message;
    if (code === 'duplicate_qna') return tr('duplicate', 'A similar question already exists');
    return code === 'plan_upgrade_required' || code === 'entitlements_unavailable' || code === 'flows_migration_required'
      ? flowErrorWords(t, flowText, e) : fallback;
  };

  /** The latest read: an answer that comes after a newer question was asked is dropped. */
  const latestRead = useRef(0);

  /** The first page (`offset` 0), or the one after the entries that are shown. */
  async function load(offset: number, limit: number) {
    if (!wsId) return;
    const read = ++latestRead.current;
    const busy = offset ? setLoadingMore : setLoading;
    busy(true);
    try {
      const list = await aiAgentApi.listQna(wsId, {
        q: search, locale: localeFilter === 'all' ? '' : localeFilter, offset, limit,
      });
      if (read !== latestRead.current) return;
      const page: QnaItem[] = list.items || [];
      setItems((shown) => (offset ? [...shown, ...page.filter((it) => !shown.some((other) => other.id === it.id))] : page));
      setTotal(list.total ?? page.length);
      setCounts(list.counts ?? { all: page.length, enabled: page.filter((it) => it.enabled !== false).length });
    } catch (e) {
      if (read !== latestRead.current) return;
      toast({ title: tr('loadFailed', 'Failed to load'), description: (e as Error)?.message, variant: 'destructive' });
    } finally {
      if (read === latestRead.current) { setLoading(false); setLoadingMore(false); }
    }
  }
  /** The list again after a change, as long as it is now. */
  const refresh = () => load(0, Math.min(Math.max(items.length, PAGE), MAX_PAGE));

  useEffect(() => {
    const typed = setTimeout(() => setSearch(searchQuery.trim()), 300);
    return () => clearTimeout(typed);
  }, [searchQuery]);
  useEffect(() => { load(0, PAGE); /* eslint-disable-next-line */ }, [wsId, search, localeFilter]);
  useEffect(() => {
    if (!wsId) return;
    aiAgentApi.getLearningCandidateStats(wsId).then((stats) => setPendingCount(stats?.pending || 0), () => setPendingCount(0));
  }, [wsId]);

  async function createQna() {
    if (!wsId) return;
    if (!q.trim() || !a.trim()) {
      toast({ title: tr('requiredFields', 'Question and answer are required'), variant: 'destructive' });
      return;
    }
    setCreating(true);
    try {
      await aiAgentApi.createQna(wsId, { question: q.trim(), answer: a.trim(), locale, ...(flow ? { flow_id: flow } : {}) });
      setQ(''); setA(''); setFlow(''); setShowAdd(false);
      toast({ title: tr('created', 'Q&A added') });
      refresh();
    } catch (e) {
      toast({ title: refusal(e, tr('createFailed', 'Could not add the Q&A')), variant: 'destructive' });
    } finally {
      setCreating(false);
    }
  }

  async function remove(id: string) {
    if (!confirm(tr('confirmDelete', 'Delete this Q&A?'))) return;
    setDeletingId(id);
    try {
      await aiAgentApi.deleteQna(id);
      refresh();
    } catch (e) {
      toast({ title: tr('deleteFailed', 'Could not delete the Q&A'), description: (e as Error)?.message, variant: 'destructive' });
    } finally {
      setDeletingId(null);
    }
  }

  async function toggleEnabled(item: QnaItem) {
    setTogglingId(item.id);
    setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, enabled: !it.enabled } : it)));
    try {
      await aiAgentApi.updateQna(item.id, { enabled: !item.enabled });
      setCounts((all) => ({ ...all, enabled: all.enabled + (item.enabled ? -1 : 1) }));
    } catch (e) {
      setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, enabled: item.enabled } : it)));
      toast({ title: tr('updateFailed', 'Could not update the Q&A'), description: (e as Error)?.message, variant: 'destructive' });
    } finally {
      setTogglingId(null);
    }
  }

  function startEdit(qi: QnaItem) {
    setEditingId(qi.id);
    setEditQ(qi.question || '');
    setEditA(qi.answer || '');
    setEditLocale(qi.locale || 'en');
    setEditFlow(qi.flow_id ?? '');
  }
  function cancelEdit() {
    setEditingId(null);
    setEditQ(''); setEditA(''); setEditLocale('en'); setEditFlow('');
  }
  async function saveEdit(id: string) {
    if (!editQ.trim() || !editA.trim()) {
      toast({ title: tr('requiredFields', 'Question and answer are required'), variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      await aiAgentApi.updateQna(id, {
        question: editQ.trim(), answer: editA.trim(), locale: editLocale, ...(editFlow === (edited?.flow_id ?? '') ? {} : { flow_id: editFlow || null }),
      });
      toast({ title: tr('updated', 'Q&A updated') });
      cancelEdit();
      refresh();
    } catch (e) {
      toast({ title: refusal(e, tr('updateFailed', 'Could not update the Q&A')), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  }

  if (!wsId) return null;

  return (
    <div className="space-y-6" dir={dir}>
      {/* Stats */}
      <div className="grid grid-cols-3 gap-2.5">
        <div className="stat-card flex flex-col items-center text-center px-2 py-3">
          <MessageCircleQuestion className="w-4 h-4 text-primary mb-1" />
          <div className="text-lg font-bold text-foreground">{counts.all}</div>
          <div className="text-[11px] text-muted-foreground">{tr('stats.total', 'Q&A pairs')}</div>
        </div>
        <div className="stat-card flex flex-col items-center text-center px-2 py-3">
          <CheckCircle2 className="w-4 h-4 text-success mb-1" />
          <div className="text-lg font-bold text-foreground">{counts.enabled}</div>
          <div className="text-[11px] text-muted-foreground">{tr('stats.enabled', 'Enabled')}</div>
        </div>
        <div className="stat-card flex flex-col items-center text-center px-2 py-3">
          <GraduationCap className="w-4 h-4 text-amber-500 mb-1" />
          <div className="text-lg font-bold text-foreground">{pendingCount}</div>
          <div className="text-[11px] text-muted-foreground">{tr('stats.candidates', 'Learning candidates')}</div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex gap-3 flex-wrap items-center">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            className="ps-9"
            placeholder={tr('search', 'Search questions and answers...')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        {canSwitchLanguage && (
          <Select value={localeFilter} onValueChange={setLocaleFilter}>
            <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tr('allLanguages', 'All languages')}</SelectItem>
              {activeLocales.map((loc) => (
                <SelectItem key={loc} value={loc}>{LOCALE_LABELS[loc] || loc}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <div className="flex-1" />
        {!readOnly && <Button
          size="sm"
          className="gap-2"
          aria-expanded={showAdd}
          onClick={() => setShowAdd((v) => !v)}
        >
          <Plus className="w-4 h-4" />
          {tr('add', 'Add')}
        </Button>}
      </div>

      {/* Add form */}
      {showAdd && (
        <div className="card-elevated p-4 space-y-3">
          <div className="text-sm font-medium flex items-center gap-2">
            <Plus className="h-4 w-4" /> {tr('addTitle', 'Add Q&A')}
          </div>
          <Input placeholder={tr('questionPlaceholder', 'Question')} value={q} onChange={(e) => setQ(e.target.value)} />
          <Textarea placeholder={tr('answerPlaceholder', 'Answer')} value={a} onChange={(e) => setA(e.target.value)} rows={3} />
          {flowField(flow, '', setFlow)}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {canSwitchLanguage ? (
              <Select value={locale} onValueChange={setLocale}>
                <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {activeLocales.map((loc) => (
                    <SelectItem key={loc} value={loc}>{LOCALE_LABELS[loc] || loc}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : <span />}
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => { setShowAdd(false); setQ(''); setA(''); setFlow(''); }}>{tr('cancel', 'Cancel')}</Button>
              <Button size="sm" onClick={createQna} disabled={creating || !q.trim() || !a.trim()}>
                {creating ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Plus className="h-4 w-4 me-1" />} {tr('add', 'Add')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* List */}
      <div className="card-elevated">
        <div className="px-5 py-4 border-b border-border">
          <h2 className="text-sm font-semibold text-foreground">{tr('title', 'Questions & Answers')}</h2>
        </div>
        {loading ? (
          <div className="p-8 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="animate-pulse flex items-center gap-3 px-5 py-3">
                <div className="w-8 h-8 rounded-lg bg-muted" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 bg-muted rounded w-64" />
                  <div className="h-2.5 bg-muted rounded w-40" />
                </div>
              </div>
            ))}
          </div>
        ) : !items.length ? (
          <div className="py-16 text-center">
            <HelpCircle className="w-10 h-10 text-muted-foreground/30 mx-auto mb-3" />
            <p className="text-sm font-medium text-foreground mb-1">
              {counts.all ? tr('noMatches', 'No Q&A matches your search.') : tr('empty', 'No Q&A pairs yet.')}
            </p>
            {!counts.all && !readOnly && (
              <p className="text-xs text-muted-foreground">{tr('emptyHint', 'Add the questions visitors ask most — the AI and every connected channel will use them.')}</p>
            )}
          </div>
        ) : (
          <div className="divide-y divide-border/50">
            {items.map((qi) => (
              <div key={qi.id} className="px-5 py-4 hover:bg-muted/30 transition-colors">
                {editingId === qi.id ? (
                  <div className="space-y-2">
                    <Input value={editQ} onChange={(e) => setEditQ(e.target.value)} placeholder={tr('questionPlaceholder', 'Question')} />
                    <Textarea value={editA} onChange={(e) => setEditA(e.target.value)} rows={3} placeholder={tr('answerPlaceholder', 'Answer')} />
                    {flowField(editFlow, qi.flow_id ?? '', setEditFlow)}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {canSwitchLanguage ? (
                        <Select value={editLocale} onValueChange={setEditLocale}>
                          <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {activeLocales.map((loc) => (
                              <SelectItem key={loc} value={loc}>{LOCALE_LABELS[loc] || loc}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : <span />}
                      <div className="flex items-center gap-2">
                        <Button size="sm" variant="ghost" onClick={cancelEdit} disabled={saving}>
                          <X className="h-4 w-4 me-1" /> {tr('cancel', 'Cancel')}
                        </Button>
                        <Button size="sm" onClick={() => saveEdit(qi.id)} disabled={saving}>
                          {saving ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />} {tr('save', 'Save')}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-foreground">{qi.question}</span>
                        
                        {qi.enabled === false && (
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-amber-500/40 text-amber-600">
                            {tr('disabled', 'Disabled')}
                          </Badge>
                        )}
                        {qi.flow_id && flows && (
                          <Badge variant="outline" className="max-w-full gap-1 px-1.5 py-0 text-[10px]">
                            <Waypoints className="h-3 w-3 shrink-0" aria-hidden />
                            <span className="truncate">{flowText('select.label')}: <bdi>{flows.flows?.find((f) => f.id === qi.flow_id)?.name ?? flowText('select.gone')}</bdi></span>
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap mt-1">{qi.answer}</p>
                    </div>
                    {!readOnly && <div className="flex items-center gap-1 shrink-0">
                      <Switch
                        checked={qi.enabled !== false}
                        disabled={togglingId === qi.id}
                        onCheckedChange={() => toggleEnabled(qi)}
                        aria-label={tr('enabledToggle', 'Enabled')}
                      />
                      <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => startEdit(qi)} title={tr('edit', 'Edit')}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => remove(qi.id)}
                        disabled={deletingId === qi.id}
                        title={tr('delete', 'Delete')}
                      >
                        {deletingId === qi.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5 text-destructive" />}
                      </Button>
                    </div>}
                  </div>
                )}
              </div>
            ))}
            {items.length < total && (
              <div className="flex items-center justify-center gap-3 px-5 py-3 text-xs text-muted-foreground">
                <span>{tr('shownOf', `${items.length} / ${total}`, { shown: String(items.length), total: String(total) })}</span>
                <Button size="sm" variant="outline" onClick={() => load(items.length, PAGE)} disabled={loadingMore}>
                  {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin me-1" />} {tr('loadMore', 'Load more')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
