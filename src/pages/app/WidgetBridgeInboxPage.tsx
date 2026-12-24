import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient, useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Send, Settings, Globe, Loader2, MessageCircleReply, Clock, Bot, MousePointerClick } from 'lucide-react';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import { useBridgeSettings, useBridgeInbox } from '@/features/widget-bridge/hooks';
import { bridgeInboxFilters, type BridgeInboxFilter, type BridgeReplyCheck } from '../../../shared/widgetBridge';
import { Input } from '@/components/ui/input';
import { BridgeErrorNotice } from '@/features/widget-bridge/SettingsPanel';
import { bridgeRequest, type BridgeMessage } from '@/features/widget-bridge/api';

export default function WidgetBridgeInboxPage() {
  const { t, dir, locale } = useTranslation();
  const { user } = useAuth();
  const workspace = useCurrentWorkspace();
  const qc = useQueryClient();
  const settings = useBridgeSettings(workspace?.id);
  const [filter, setFilter] = useState<BridgeInboxFilter>('all');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const timer = setTimeout(() => setQ(search.trim().toLowerCase()), 300); return () => clearTimeout(timer); }, [search]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const draftRequest = useRef<{ body: string; contactId: string; id: string } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const inbox = useBridgeInbox(workspace?.id, !!settings.data, filter, q);
  const contact = inbox.sites?.find(value => value.id === selectedId && !value.deleting);
  const when = (value: string | null | undefined) => value
    ? new Date(value).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const messages = useInfiniteQuery({
    queryKey: ['widget-bridge-messages', user?.id, workspace?.id, selectedId],
    enabled: !!workspace && !!contact, initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => bridgeRequest<{ messages: BridgeMessage[]; hasMore: boolean }>(workspace!.id,
      `/contacts/${selectedId}/messages${pageParam ? `?before=${pageParam}` : ''}`),
    getNextPageParam: page => page.hasMore ? page.messages[0]?.id : undefined,
    retry: false, refetchInterval: 3000,
  });
  const send = useMutation({
    mutationFn: (value: { body: string; contactId: string; id: string }) => bridgeRequest(workspace!.id, `/contacts/${value.contactId}/messages`, 'POST', {
      body: value.body, clientMessageId: value.id,
    }),
    onSuccess: (_data, value) => {
      if (draftRequest.current?.id === value.id) { setDraft(''); draftRequest.current = null; }
      void qc.invalidateQueries({ queryKey: ['widget-bridge-messages'] });
    },
  });
  // Opening a conversation asks the worker to visit the site once and read
  // its replies; the worker no longer stays on sites to listen.
  const checkKey = ['widget-bridge-check', user?.id, workspace?.id, selectedId];
  const requestCheck = useMutation({
    mutationFn: (id: string) => bridgeRequest<{ check: BridgeReplyCheck }>(workspace!.id, `/contacts/${id}/check`, 'POST'),
    onSuccess: result => { qc.setQueryData(checkKey, result); },
  });
  const check = useQuery({
    queryKey: checkKey, enabled: !!workspace && !!selectedId, retry: false,
    queryFn: () => bridgeRequest<{ check: BridgeReplyCheck }>(workspace!.id, `/contacts/${selectedId}/check`),
    refetchInterval: query => query.state.data?.check?.checking ? 2000 : false,
  });
  const checking = !!check.data?.check?.checking;
  const checkedAt = check.data?.check?.checked_at;
  useEffect(() => { if (workspace && selectedId && contact?.enabled) requestCheck.mutate(selectedId); },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened conversation
    [selectedId, workspace?.id]);
  useEffect(() => { if (checkedAt) { void qc.invalidateQueries({ queryKey: ['widget-bridge-messages'] }); void qc.invalidateQueries({ queryKey: ['widget-bridge-inbox'] }); } },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when a check finishes
    [checkedAt]);
  const classify = useMutation({
    mutationFn: (value: { id: string; aiReplied: boolean }) => bridgeRequest(workspace!.id, `/contacts/${value.id}/ai-reply`, 'PUT', { aiReplied: value.aiReplied }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey:['widget-bridge-inbox'] }); },
  });
  const thread = [...(messages.data?.pages || [])].reverse().flatMap(page => page.messages);
  const lastMessageId = thread[thread.length - 1]?.id;
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'nearest' }); }, [lastMessageId, selectedId]);
  const canSend = settings.data?.settings.enabled && contact?.enabled && !contact.deleting && !send.isPending;
  const submit = () => {
    const body = draft.trim();
    if (!canSend || !contact || !body) return;
    if (draftRequest.current?.body !== body || draftRequest.current?.contactId !== contact.id) {
      draftRequest.current = { body, contactId: contact.id, id: randomUuid() };
    }
    send.mutate(draftRequest.current);
  };
  if (settings.error) return <div className="p-6"><BridgeErrorNotice error={settings.error} /></div>;
  return <div className="flex h-full min-h-0 flex-col" dir={dir}>
    <header className="flex items-center justify-between gap-3 border-b p-4"><div>
      <h1 className="font-semibold">{t('widgetBridge.title')}</h1><p className="text-xs text-muted-foreground">{t('widgetBridge.inboxDescription')}</p>
    </div><Button variant="outline" asChild><Link to="/admin/widget-bridge"><Settings className="me-2 h-4 w-4" />{t('widgetBridge.settings')}</Link></Button></header>
    <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
      <aside className="flex max-h-72 shrink-0 flex-col border-b sm:max-h-none sm:w-80 sm:border-b-0 sm:border-e" aria-label={t('widgetBridge.sites')}>
        <div className="space-y-2 border-b p-3">
          <p className="text-xs text-muted-foreground">{t('widgetBridge.inbox.help')}</p>
          <div className="flex flex-wrap gap-1" role="tablist">
            {bridgeInboxFilters.map(value => <button key={value} type="button" role="tab" aria-selected={filter === value}
              onClick={() => { setFilter(value); setSelectedId(null); }}
              className={cn('rounded-full border px-2.5 py-1 text-xs', filter === value ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}>
              {t(`widgetBridge.inbox.filters.${value}` as TranslationKey)}{inbox.counts && <span className="ms-1 opacity-80" data-latin-digits>{inbox.counts[value]}</span>}
            </button>)}
          </div>
          <Input dir="ltr" data-latin-digits aria-label={t('widgetBridge.inbox.search')} placeholder={t('widgetBridge.inbox.search')} value={search} maxLength={100}
            onChange={event => setSearch(event.target.value)} className="h-8 text-sm" />
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {inbox.error && <BridgeErrorNotice error={inbox.error} />}
          {inbox.sites && !inbox.sites.length && <p className="p-4 text-sm text-muted-foreground">{t(inbox.counts?.all ? 'widgetBridge.inbox.none' : 'widgetBridge.inbox.empty')}</p>}
          {inbox.sites?.map(value => <button key={value.id} type="button"
            onClick={() => { setSelectedId(value.id); setDraft(''); draftRequest.current = null; send.reset(); }}
            className={cn('flex w-full items-start gap-3 border-b p-3 text-start hover:bg-muted/50', selectedId === value.id && 'bg-primary/10')}>
            <Globe className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <p dir="ltr" data-latin-digits className="truncate text-sm font-medium">{new URL(value.url).hostname}</p>
                <span className="shrink-0 text-[11px] text-muted-foreground">{when(value.last_at)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {value.replies > 0
                  ? <span className="inline-flex items-center gap-1 rounded bg-success/15 px-1.5 py-0.5 text-[11px] text-success"><MessageCircleReply className="h-3 w-3" />{t('widgetBridge.inbox.replied')} · <span data-latin-digits>{value.replies}</span></span>
                  : value.sent > 0
                    ? <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"><Clock className="h-3 w-3" />{t('widgetBridge.inbox.unanswered')}</span>
                    : null}
                {value.uncertain > 0 && !value.sent && <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[11px] text-warning">{t('widgetBridge.inbox.uncertain')}</span>}
                {value.clicks > 0 && <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300"><MousePointerClick className="h-3 w-3" />{t('widgetBridge.inbox.clicked')} · <span data-latin-digits>{value.clicks}</span></span>}
                {value.ai_replied_at && <span className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary"><Bot className="h-3 w-3" />{t('widgetBridge.inbox.filters.ai')}</span>}
              </div>
              <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                <span className="font-medium">{t(value.last_direction === 'inbound' ? 'widgetBridge.inbox.site' : 'widgetBridge.inbox.you')}: </span>{value.last_body}
              </p>
            </div></button>)}
          {inbox.hasNextPage && <Button variant="ghost" className="w-full" disabled={inbox.isFetchingNextPage} onClick={() => void inbox.fetchNextPage()}>{t('widgetBridge.inbox.more')}</Button>}
        </div>
      </aside>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!contact ? <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">{t('widgetBridge.selectSite')}</div> : <>
          <div className="border-b px-4 py-3"><h2 dir="ltr" data-latin-digits className="text-start font-medium">{new URL(contact.url).hostname}</h2>
            <p className="text-xs text-muted-foreground">
              {contact.first_sent_at && <>{t('widgetBridge.inbox.sentAt')}: {when(contact.first_sent_at)}</>}
              {contact.replies > 0 ? <> · {t('widgetBridge.inbox.replyAt')}: {when(contact.last_reply_at)} · <span data-latin-digits>{contact.replies}</span> {t('widgetBridge.inbox.replies')}</> : <> · {t('widgetBridge.inbox.unanswered')}</>}

              {contact.clicks > 0 && <> · {t('widgetBridge.inbox.clickedAt')}: {when(contact.first_click_at)} · <span data-latin-digits>{contact.clicks}</span></>}
            </p>
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {checking
                ? <span className="inline-flex items-center gap-1 text-primary"><Loader2 className="h-3 w-3 animate-spin" />{t('widgetBridge.inbox.checking')}</span>
                : checkedAt && <span>{t('widgetBridge.inbox.checkedAt')}: {when(checkedAt)}</span>}
              {!checking && contact.enabled && <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={requestCheck.isPending} onClick={() => requestCheck.mutate(contact.id)}>{t('widgetBridge.inbox.check')}</Button>}
            </p>
            <Button variant="ghost" disabled={classify.isPending} onClick={()=>classify.mutate({id:contact.id,aiReplied:!contact.ai_replied_at})}>{t(contact.ai_replied_at ? 'widgetBridge.ai.clear' : 'widgetBridge.ai.mark')}</Button>
            {classify.error && <BridgeErrorNotice error={classify.error} />}
            {contact.last_error && <p className="mt-1 text-xs text-destructive">{t(`widgetBridge.remoteErrors.${contact.last_error}` as TranslationKey)}</p>}
          </div>
          <div className="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">
            {messages.hasNextPage && <Button variant="ghost" disabled={messages.isFetchingNextPage} onClick={() => void messages.fetchNextPage()}>{t('widgetBridge.older')}</Button>}
            {messages.error && <BridgeErrorNotice error={messages.error} />}
            {thread.map(message => <div key={message.id} className={cn('flex', message.direction === 'outbound' ? 'justify-end' : 'justify-start')}>
              <div className={cn('max-w-[85%] rounded-xl p-3', message.direction === 'outbound' ? 'bg-primary/10' : 'bg-muted')}>
                {message.ai_label && <p className="mb-1 text-xs text-primary">{t('widgetBridge.ai.title')}: {message.ai_label}</p>}
                <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
                <p className="mt-1 text-xs text-muted-foreground">{when(message.delivered_at ?? message.created_at)}
                  {' · '}{t(`widgetBridge.delivery.${message.delivery}`)}</p>
                {message.delivery === 'uncertain' && <p className="mt-2 text-xs text-warning">{t('widgetBridge.uncertainNotice')}</p>}
              </div>
            </div>)}<div ref={bottom} />
          </div>
          <form className="space-y-2 border-t p-4" onSubmit={event => { event.preventDefault(); submit(); }}>
            {!settings.data?.settings.enabled || !contact.enabled ? <p className="text-xs text-muted-foreground">{t('widgetBridge.disabledNotice')}</p> : null}
            <div className="flex items-end gap-2"><Textarea aria-label={t('widgetBridge.message')} placeholder={t('widgetBridge.message')}
              maxLength={4000} value={draft} disabled={!canSend} className="min-h-20" onChange={event => setDraft(event.target.value)} />
              <Button type="submit" aria-label={t('widgetBridge.send')} disabled={!canSend || !draft.trim()}>{send.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</Button>
            </div>{send.error && <BridgeErrorNotice error={send.error} />}
          </form>
        </>}
      </section>
    </div>
  </div>;
}
