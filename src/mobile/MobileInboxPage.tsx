/**
 * Native (iOS) inbox list.
 *
 * Phone-first rewrite of the desktop three-column Inbox: a large title that
 * collapses into the nav bar, live search, an iOS segmented filter and one
 * full-bleed conversation list. Opening a row pushes the thread screen
 * (MobileConversationPage), and a swipe on a row reveals the same resolve /
 * reopen action the desktop inbox exposes as a button.
 */
import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { Inbox as InboxIcon, MoreHorizontal, Bot, Check, RotateCcw } from 'lucide-react';

import { useTranslation, type TranslationKey } from '@/i18n';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { useConversations, useUpdateConversation, type InboxQueue } from '@/hooks/useConversations';
import { useInboxListRealtime } from '@/hooks/useInboxListRealtime';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { ChannelBadge, resolveChannelKey } from '@/components/inbox/ChannelBadge';
import { resolveClientPlatform } from '@/components/inbox/clientPlatform';
import { contactDisplayName, type ContactDisplayT } from '@/lib/contact-display';
import {
  systemMessageText, attachmentPreviewText,
  type SystemMessageMeta, type AttachmentPreviewKind,
} from '@/lib/systemMessageText';
import { useAuth } from '@/features/auth/AuthContext';
import { formatRelative } from '@/lib/date';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { operatorDisplayName } from '@/lib/operatorName';
import { MobileScreen, MobileNavButton } from './MobileScreen';
import { SwipeRow } from './ios/SwipeRow';
import { MobileSearchField } from './MobileSearchField';
import { MobileSegmented } from './MobileSegmented';
import { NotDeliveredLine } from '@/components/inbox/ChannelDelivery';
import { missingFilesText, type MissingFile } from '../../shared/channels/missingFile';
import type { DeliveryFailureReason } from '../../shared/channels/deliveryFailure';

type MobileFilter = 'open' | 'ai' | 'resolved';

const QUEUES: Record<MobileFilter, { queue: InboxQueue; status?: string }> = {
  open: { queue: 'main', status: 'open' },
  ai: { queue: 'automated' },
  resolved: { queue: 'main', status: 'resolved' },
};

export default function MobileInboxPage() {
  const { t, locale, dir } = useTranslation();
  const navigate = useNavigate();
  const { slug } = useParams<{ slug: string }>();
  const workspace = useCurrentWorkspace();
  const { user } = useAuth();

  const [filter, setFilter] = useState<MobileFilter>('open');
  const [query, setQuery] = useState('');

  // `contactDisplayName`/`getDisplayName` take a plain (key, vars) function;
  // the app's `t` is keyed by TranslationKey. This adapter bridges the two
  // without erasing either type.
  const displayT: ContactDisplayT = (key, vars) => t(key as TranslationKey, vars);

  const active = QUEUES[filter];
  const queryClient = useQueryClient();
  const { data: conversations, isLoading, hasOlder, loadingOlder, loadOlder } = useConversations(
    workspace?.id,
    active.status,
    active.queue,
  );
  useInboxListRealtime(workspace?.id);
  const updateConversation = useUpdateConversation();

  // The same status change the desktop inbox exposes as a button, reached the
  // way a phone reaches it. The mutation is optimistic, so the row leaves the
  // list immediately and rolls back on failure.
  const setStatus = (id: string, status: 'open' | 'resolved') => {
    if (!workspace?.id) return;
    updateConversation.mutate({ id, workspace_id: workspace.id, status });
  };

  const rows = useMemo(() => {
    const list = conversations ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) => {
      const name = contactDisplayName(c.contacts, c.id, displayT, c.visitor_country_name, locale);
      return (
        name.toLowerCase().includes(q) ||
        (c.last_message?.body || '').toLowerCase().includes(q) ||
        (c.contacts?.email || '').toLowerCase().includes(q)
      );
    });
  }, [conversations, query, t, locale]);

  return (
    <MobileScreen
      largeTitle
      title={workspace?.name || t('nav.inbox')}
      actions={<MobileNavButton icon={MoreHorizontal} label={t('nav.settings')} onClick={() => navigate(`/${slug}/settings`)} />}
      toolbar={
        <div className="space-y-2.5">
          <MobileSearchField value={query} onChange={setQuery} placeholder={t('inbox.search')} />
          <MobileSegmented<MobileFilter>
            value={filter}
            onChange={setFilter}
            options={[
              { key: 'open', label: t('inbox.open') },
              { key: 'ai', label: t('inbox.aiManaged') },
              { key: 'resolved', label: t('inbox.resolved') },
            ]}
          />
        </div>
      }
      onRefresh={() =>
        queryClient.refetchQueries({ queryKey: ['conversations'], type: 'active' })
      }
      bodyClassName="pb-6"
    >
      {isLoading ? (
        <div className="divide-y divide-border/70 bg-card">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 px-4 py-3">
              <Skeleton className="h-[52px] w-[52px] rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-1/3" />
                <Skeleton className="h-3 w-2/3" />
              </div>
            </div>
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 pt-28 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
            <InboxIcon className="h-8 w-8 text-primary" />
          </div>
          <p className="text-[15px] text-muted-foreground">{t('inbox.emptyNoConversations')}</p>
        </div>
      ) : (
        <ul className="bg-card divide-y divide-border/70">
          {rows.map((c) => {
            const name = contactDisplayName(c.contacts, c.id, displayT, c.visitor_country_name, locale);
            const unread = c.unread_count || 0;
            const last = c.last_message as
              | { body: string; created_at: string; sender_type: string; sender_id?: string | null; sender_name?: string | null; missing_files?: MissingFile[] | null; delivery_failure?: DeliveryFailureReason | null; attachment_kind?: string | null; system_kind?: string | null; system_meta?: SystemMessageMeta | null; erased?: boolean }
              | null
              | undefined;
            // The desktop list's rule (InboxPage): a system notice is stored
            // in English, so it is written from its kind in the app's
            // language; an attachment-only turn is described; else the body.
            const systemText = last?.system_kind
              ? systemMessageText({ ...(last.system_meta || {}), kind: last.system_kind }, t)
              : last?.erased ? t('inbox.system.erased') : null;
            const missingText = !systemText && !last?.body && !last?.attachment_kind && last?.missing_files?.length
              ? missingFilesText(last.missing_files, displayT, locale)
              : null;
            const attachmentText = !systemText && !last?.body && last?.attachment_kind
              ? attachmentPreviewText(
                last.attachment_kind as AttachmentPreviewKind,
                {
                  isMe: last.sender_type === 'agent' && !!last.sender_id && last.sender_id === user?.id,
                  name: last.sender_type === 'agent'
                    ? operatorDisplayName({ name: last.sender_name }, t)
                    : (last.sender_type === 'ai' || last.sender_type === 'bot')
                      ? (t('inbox.previewAi') || 'AI')
                      : (c.contacts?.name || null),
                },
                t,
              )
              : null;
            const channel = resolveChannelKey(c.metadata, c.contacts?.metadata);
            const clientPlatform = resolveClientPlatform(c.metadata, c.contacts?.metadata);
            return (
              <li key={c.id}>
                <SwipeRow
                  rtl={dir === 'rtl'}
                  actions={[
                    filter === 'resolved'
                      ? {
                          key: 'reopen',
                          // Actions are verbs; «باز» / "Open" is the status (I-02).
                          label: t('inbox.reopen'),
                          icon: RotateCcw,
                          onAction: () => setStatus(c.id, 'open'),
                        }
                      : {
                          key: 'resolve',
                          label: t('inbox.resolve'),
                          icon: Check,
                          onAction: () => setStatus(c.id, 'resolved'),
                        },
                  ]}
                >
                <button
                  type="button"
                  onClick={() => navigate(`/${slug}/inbox/${c.id}`)}
                  className="flex w-full items-start gap-3 px-4 py-3 text-start transition-colors active:bg-muted/70"
                >
                  <ContactAvatar
                    name={c.contacts?.name}
                    email={c.contacts?.email}
                    avatarUrl={c.contacts?.avatar_url}
                    os={c.visitor_os}
                    device={c.visitor_device}
                    countryCode={c.visitor_country_code}
                    countryName={c.visitor_country_name}
                    size="lg"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span
                        dir="auto"
                        className={cn(
                          'truncate text-[16px] text-foreground',
                          unread > 0 ? 'font-bold' : 'font-semibold',
                        )}
                      >
                        {name}
                      </span>
                      <span className="ms-auto shrink-0 text-[12px] text-muted-foreground">
                        {formatRelative(last?.created_at || c.updated_at)}
                      </span>
                    </div>

                    <div className="mt-0.5 flex items-start gap-2">
                      <p
                        // A person's words in their own direction; the panel's sentences in its.
                        dir={systemText || missingText || attachmentText ? undefined : 'auto'}
                        className={cn(
                          'line-clamp-2 flex-1 text-[14px] leading-snug',
                          unread > 0 ? 'text-foreground' : 'text-muted-foreground',
                        )}
                      >
                        {last?.sender_type === 'ai' && (
                          <Bot className="me-1 inline h-3.5 w-3.5 -translate-y-px text-primary" />
                        )}
                        {systemText || missingText || attachmentText || (
                          <>
                            {last?.sender_type === 'agent' ? '↩ ' : ''}
                            {last?.body || '—'}
                          </>
                        )}
                      </p>
                      {unread > 0 && (
                        <span className="mt-0.5 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">
                          {unread}
                        </span>
                      )}
                    </div>

                    {last?.delivery_failure && (
                      <NotDeliveredLine reason={last.delivery_failure} t={displayT} dir={dir as 'ltr' | 'rtl'} mark="row-not-delivered" className="text-[12px]" />
                    )}

                    <div className="mt-1.5 flex justify-end">
                      <ChannelBadge channel={channel} t={displayT} clientPlatform={clientPlatform} size="xs" />
                    </div>
                  </div>
                </button>
                </SwipeRow>
              </li>
            );
          })}
        </ul>
      )}
      {/* The list's further pages, also under a search that matches nothing
          yet: it looks through the rows read so far. */}
      {hasOlder && (
        <div className="flex justify-center py-4">
          <button
            type="button"
            className="rounded-full border border-border/60 bg-card px-4 py-1.5 text-[13px] text-muted-foreground active:bg-muted disabled:opacity-60"
            disabled={loadingOlder}
            onClick={() => { void loadOlder(); }}
          >
            {t('inbox.loadOlderConversations')}
          </button>
        </div>
      )}
    </MobileScreen>
  );
}
