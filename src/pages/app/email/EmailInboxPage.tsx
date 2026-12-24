import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import DOMPurify from 'dompurify';
import { Mail, Star, Paperclip, Send, X, RefreshCw, Loader2, AlertCircle, CheckCircle2, Clock, Search, ChevronLeft, ChevronRight, Reply } from 'lucide-react';
import { useActiveWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { OperatorAvatarFallback } from '@/components/ui/operator-avatar-fallback';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import RichTextEditor from '@/components/app/knowledge/RichTextEditor';
import { ToastsBelow } from '@/components/ui/toast-place';
import { toast } from '@/hooks/use-toast';
import { useInboxColumns } from '@/hooks/useInboxColumns';
import { useMailDraft, useUnsentMail } from '@/hooks/useMailDraft';
import { composerDraftsEpoch } from '@/lib/composerDrafts';
import { cn } from '@/lib/utils';
import { usePanelTheme } from '@/themes/usePanelTheme';
import { isArtFamilyTheme } from '../../../../shared/panelThemes';
import { mailFailureReason } from '../../../../shared/channels/mailFailure';
import { PERSON_SILHOUETTE } from '../../../../shared/avatarGlyphs';
import { personTone } from '@/components/inbox/personTone';
import readerFont400 from '@/assets/fonts/iransans-400.woff2?url';
import readerFont500 from '@/assets/fonts/iransans-500.woff2?url';
import readerFont700 from '@/assets/fonts/iransans-700.woff2?url';
import {
  useEmailThreads,
  useEmailThread,
  useSetEmailThreadRead,
  useSetEmailThreadStarred,
  useSendEmail,
  useGmailConnection,
  useStartGmailOAuth,
  useYahooConnection,
  useStartYahooOAuth,
  useForgetOnRevoked,
  useEmailMailboxSync,
  threadBodyVersion,
} from '@/hooks/useEmailInbox';
import { useAuth } from '@/features/auth/AuthContext';
import { emailCacheScope, clearWorkspaceEmailCache } from '@/lib/emailCache';
import { API_BASE } from '@/lib/apiBase';
import { htmlToPlainText, mailTypedSince } from '@/lib/emailText';
import { parseAddress, readRecipients, replyRecipients } from '@/lib/emailReply';
import { placeMailPictures, readMailPictures, type MailPictures } from '@/lib/emailPictures';
import { randomUuid } from '@/lib/uuid';
import { useQueryClient } from '@tanstack/react-query';
import {
  completeMailOAuth,
  EmailInboxApiError,
  uploadEmailAttachment,
  fileToBase64,
  type StagedEmailAttachment,
  type EmailMessageView,
  type EmailThreadSummary,
  type EmailMailbox,
} from '@/lib/emailInbox-api';

function initialsOf(raw: string): string {
  const { name } = parseAddress(raw);
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  return (words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
}

const AVATAR_COLORS = [
  'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
  'bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300',
];

function addressHash(raw: string): number {
  const key = parseAddress(raw).email.toLowerCase();
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

function avatarColorOf(raw: string): string {
  return AVATAR_COLORS[addressHash(raw) % AVATAR_COLORS.length];
}

/** A five-slot categorical index (1-5) for themes (`data-avatar-tone`), as ContactAvatar's. */
function avatarToneOf(raw: string): number {
  const { name, email } = parseAddress(raw);
  return personTone(email, name);
}

function formatListDate(iso: string | null, locale: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(
    locale,
    sameDay ? { hour: '2-digit', minute: '2-digit' } : sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' },
  ).format(date);
}

function formatAddresses(list: Array<{ email: string }>): string {
  return list.map((a) => parseAddress(a.email).name).join(', ');
}

// ─── Connect gate ───────────────────────────────────────────────────────
//
// A new mailbox is a Gmail one. Yahoo Mail's backend stays in place, but
// Yahoo grants its Mail API (mail-r/mail-w) only under a commercial
// agreement, so a connect button would always fail. A mailbox that was
// connected and is not any more (`lost`) is named, and can be connected
// again whichever it is; beside a lost Yahoo one a Gmail can be connected
// instead. Once connected the page re-renders straight into the inbox.

const PROVIDER_NAME: Record<EmailMailbox, string> = { gmail: 'Gmail', yahoo: 'Yahoo Mail' };

function ConnectEmailCard({ workspaceId, lost, offerGmail }: {
  workspaceId: string;
  lost: { mailbox: EmailMailbox; address: string | null } | null;
  /** The workspace has no Gmail mailbox on the page yet. */
  offerGmail: boolean;
}) {
  const { t } = useTranslation();
  const starts = { gmail: useStartGmailOAuth(workspaceId), yahoo: useStartYahooOAuth(workspaceId) };
  const unsent = useUnsentMail(workspaceId);
  const first = lost?.mailbox ?? 'gmail';
  const offered: EmailMailbox[] = first === 'yahoo' && offerGmail ? ['yahoo', 'gmail'] : [first];
  const pending = starts.gmail.isPending || starts.yahoo.isPending;

  const connect = async (mailbox: EmailMailbox) => {
    // What is written and not sent lives in this page only, so the provider's
    // page opens beside it. The tab is opened within the click, or the
    // browser blocks it.
    const tab = unsent ? window.open('', '_blank') : null;
    if (unsent && !tab) {
      toast({ title: t('emailInbox.newTabBlocked'), variant: 'destructive' });
      return;
    }
    try {
      const { url } = await starts[mailbox].mutateAsync();
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        window.location.href = url;
      }
    } catch {
      tab?.close();
      toast({ title: mailbox === 'gmail' ? t('emailInbox.connectFailed') : t('emailInbox.oauthFailed', { provider: PROVIDER_NAME[mailbox] }), variant: 'destructive' });
    }
  };

  return (
    <div data-email="connect" data-lost={lost ? lost.mailbox : undefined} className="flex h-full flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
      <div data-email="connect-icon" className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
        <Mail className="h-8 w-8" />
      </div>
      <div className="max-w-md space-y-1.5" role={lost ? 'alert' : undefined}>
        <h2 className="text-lg font-semibold text-foreground">{t(lost ? 'emailInbox.lostTitle' : 'emailInbox.connectTitle')}</h2>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]" data-latin-digits={lost ? '' : undefined}>
          {lost
            ? t('emailInbox.lostDescription', { address: `\u2068${lost.address ?? PROVIDER_NAME[lost.mailbox]}\u2069` })
            : t('emailInbox.connectDescription')}
        </p>
        {unsent && <p className="text-sm text-muted-foreground">{t('emailInbox.unsentKept')}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {offered.map((m) => (
          <Button key={m} onClick={() => connect(m)} disabled={pending} size="lg" variant={m === first ? 'default' : 'outline'} className="gap-2">
            {starts[m].isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
            {t(m === 'gmail' ? 'emailInbox.connectGmail' : 'emailInbox.connectYahoo')}
          </Button>
        ))}
      </div>
    </div>
  );
}

// ─── Thread list ────────────────────────────────────────────────────────

function ThreadListItem({
  thread, active, onClick,
}: {
  thread: { id: string; subject: string | null; participants: Array<{ email: string }>; lastMessageAt: string | null; isRead: boolean; isStarred: boolean; lastMessageSnippet: string | null };
  active: boolean;
  onClick: () => void;
}) {
  const { t, locale } = useTranslation();
  const raw = thread.participants[0]?.email || '';
  const sender = raw ? parseAddress(raw) : { name: t('emailInbox.unknownSender'), email: '' };
  const unread = !thread.isRead;
  return (
    <button
      type="button"
      onClick={onClick}
      title={sender.email}
      data-email="row"
      data-state={active ? 'selected' : unread ? 'unread' : undefined}
      className={cn(
        'relative flex w-full min-w-0 items-start gap-3 border-b border-border/60 px-3 py-3 text-start transition-colors hover:bg-accent/60',
        active && 'bg-accent',
      )}
    >
      {unread && <span data-email="row-dot" className="absolute start-1 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-primary" />}
      <Avatar className="mt-0.5 h-9 w-9 shrink-0">
        <AvatarFallback data-avatar-tone={avatarToneOf(raw || '?')} className={cn('text-xs font-semibold', avatarColorOf(raw || '?'))}>{initialsOf(raw || '?')}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          {/* The other side's own name or address, as written: no Persian digits. */}
          <span dir="auto" data-latin-digits="" className={cn('min-w-0 flex-1 truncate text-sm', unread ? 'font-semibold text-foreground' : 'text-foreground/85')}>
            {sender.name}
          </span>
          {thread.isStarred && <Star className="h-3.5 w-3.5 shrink-0 self-center fill-amber-400 text-amber-400" />}
          <span data-email="row-time" className={cn('shrink-0 text-[11px] tabular-nums', unread ? 'font-medium text-primary' : 'text-muted-foreground')}>
            {formatListDate(thread.lastMessageAt, locale)}
          </span>
        </div>
        <div dir="auto" className={cn('truncate text-[13px]', unread ? 'font-medium text-foreground' : 'text-foreground/75')}>
          {thread.subject || t('emailInbox.noSubject')}
        </div>
        {thread.lastMessageSnippet && (
          <div dir="auto" className="line-clamp-1 break-all text-xs text-muted-foreground">{thread.lastMessageSnippet}</div>
        )}
      </div>
    </button>
  );
}

function ThreadListSkeleton() {
  return (
    <div>
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex items-start gap-3 border-b border-border/60 px-3 py-3">
          <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <div className="flex gap-2"><Skeleton className="h-3.5 flex-1" /><Skeleton className="h-3 w-10" /></div>
            <Skeleton className="h-3 w-4/5" />
            <Skeleton className="h-3 w-3/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ThreadList({
  workspaceId, scope, mailbox, activeThreadId, width, hidden, onSelect, onRows,
}: {
  workspaceId: string;
  scope: string | null;
  mailbox: EmailMailbox;
  activeThreadId: string | null;
  /** Beside the open mail; undefined where the two take turns. */
  width: number | undefined;
  hidden: boolean;
  onSelect: (thread: EmailThreadSummary) => void;
  onRows: (threads: EmailThreadSummary[]) => void;
}) {
  const { t } = useTranslation();
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  // Each keystroke would be a Gmail search; wait for a pause in typing.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchInput]);
  const { data, isLoading, isError, refetch, isFetching, isPlaceholderData, hasNextPage, fetchNextPage, isFetchingNextPage } =
    useEmailThreads(workspaceId, scope, { q: search || undefined, unread: unreadOnly || undefined }, mailbox);
  const threads = useMemo(() => data?.pages.flatMap((p) => p.threads) ?? [], [data]);
  // Live inbox: showing this device's copy while Gmail's current page loads.
  // (Yahoo's background polls are not worth a label.)
  const syncing = !!scope && (isPlaceholderData || (isFetching && !isFetchingNextPage));
  useEffect(() => {
    onRows(threads);
  }, [threads, onRows]);
  // Art: one header row like the inbox list's (the search, "Unread" as a
  // pill beside it, refresh), and the refresh circle's spin says it syncs.
  const isArt = isArtFamilyTheme(usePanelTheme().theme);

  const unreadToggle = (
    <Badge
      data-email="unread-toggle"
      data-active={unreadOnly}
      variant={unreadOnly ? 'default' : 'outline'}
      className="cursor-pointer text-xs"
      onClick={() => setUnreadOnly((v) => !v)}
    >
      {t('emailInbox.unreadFilter')}
    </Badge>
  );

  return (
    <div
      data-email="list"
      className={cn('h-full w-full min-w-0 shrink-0 flex-col border-border', hidden ? 'hidden' : 'flex', width !== undefined && 'border-e')}
      style={width === undefined ? undefined : { width }}
    >
      <div data-email="list-search" className="flex items-center gap-2 border-b border-border p-3">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t('emailInbox.searchPlaceholder')}
            className="h-8 ps-8 text-sm"
          />
        </div>
        {isArt && unreadToggle}
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0"
          onClick={() => refetch()}
          disabled={isFetching}
          aria-label={syncing ? t('emailInbox.syncing') : t('inbox.refresh')}
          title={syncing ? t('emailInbox.syncing') : t('inbox.refresh')}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} />
        </Button>
      </div>
      {!isArt && (
      <div data-email="list-filter" className="flex items-center gap-1.5 border-b border-border px-3 py-1.5">
        {unreadToggle}
        {syncing && threads.length > 0 && (
          <span className="ms-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" />
            {t('emailInbox.syncing')}
          </span>
        )}
      </div>
      )}
      <ToastsBelow />
      {/* Radix's viewport wraps children in a display:table div, which lets long
          rows overflow instead of truncating; force it back to block. */}
      <ScrollArea data-email="rows" className="flex-1 [&_[data-radix-scroll-area-viewport]>div]:!block">
        {isLoading && threads.length === 0 ? (
          <ThreadListSkeleton />
        ) : isError && threads.length === 0 ? (
          <div className="flex flex-col items-center gap-2 p-8 text-center text-sm text-muted-foreground">
            <AlertCircle className="h-5 w-5 text-destructive" />
            {t('emailInbox.loadFailed')}
            <Button variant="outline" size="sm" onClick={() => refetch()}>{t('emailInbox.retry')}</Button>
          </div>
        ) : threads.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">{t('emailInbox.noThreads')}</div>
        ) : (
          <>
            {threads.map((thread) => (
              <ThreadListItem key={thread.id} thread={thread} active={thread.id === activeThreadId} onClick={() => onSelect(thread)} />
            ))}
            {hasNextPage && (
              <div className="p-3">
                <Button variant="ghost" size="sm" className="w-full gap-1.5" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>
                  {isFetchingNextPage && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('emailInbox.loadMore')}
                </Button>
              </div>
            )}
          </>
        )}
      </ScrollArea>
    </div>
  );
}

// ─── Message pieces ──────────────────────────────────────────────────────

/**
 * What to do about a mail that did not go out, null for any other. The text
 * the server keeps with it is for support and is not shown.
 */
function failureText(message: EmailMessageView, mailbox: EmailMailbox, t: (k: TranslationKey, params?: Record<string, string>) => string): string | null {
  if (message.deliveryStatus !== 'failed') return null;
  return t(`emailInbox.notSent.${mailFailureReason(message.deliveryError)}`, { provider: PROVIDER_NAME[mailbox] });
}

function DeliveryStatusBadge({ message, mailbox }: { message: EmailMessageView; mailbox: EmailMailbox }) {
  const { t } = useTranslation();
  if (message.direction !== 'outbound') return null;
  if (message.deliveryStatus === 'queued') {
    return <Badge variant="outline" className="shrink-0 gap-1 text-xs"><Clock className="h-3 w-3" />{t('emailInbox.statusQueued')}</Badge>;
  }
  if (message.deliveryStatus === 'failed') {
    return (
      <Badge variant="destructive" className="shrink-0 gap-1 text-xs" title={failureText(message, mailbox, t) ?? undefined}>
        <AlertCircle className="h-3 w-3" />{t('emailInbox.statusFailed')}
      </Badge>
    );
  }
  return <Badge variant="outline" className="shrink-0 gap-1 text-xs text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-3 w-3" />{t('emailInbox.statusSent')}</Badge>;
}

/** A send the server refused or did not answer: what was written stays where it was. */
function toastMailNotSent(err: unknown, t: (k: TranslationKey) => string): void {
  const gone = err instanceof EmailInboxApiError && err.code === 'email_not_connected';
  toast({ title: t('emailInbox.sendFailed'), description: t(gone ? 'emailInbox.lostTitle' : 'emailInbox.sendFailedKept'), variant: 'destructive' });
}

/** The direction goes with the mail: each reader's program would else lay Persian out as English. */
const directedMail = (html: string) => `<div dir="auto">${html}</div>`;

// ─── Reply composer (inline, bottom of thread) ─────────────────────────

function ReplyComposer({
  workspaceId, scope, mailbox, threadId, defaultTo, defaultSubject, onePane,
}: { workspaceId: string; scope: string | null; mailbox: EmailMailbox; threadId: string; defaultTo: string[]; defaultSubject: string; onePane: boolean }) {
  const live = mailbox === 'gmail';
  const { t, dir } = useTranslation();
  // The reply belongs to its mail: it waits there while another one is open,
  // and a send or an upload that ends later finds it there.
  const { html, files: attachments, sending, patch, now } = useMailDraft(workspaceId, threadId);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sendEmailMutation = useSendEmail(workspaceId, scope, mailbox);
  const forgetOnRevoked = useForgetOnRevoked(workspaceId, scope, mailbox);
  // Art, and a phone in any look: the reply waits as one line under the
  // message and opens on a click (the message keeps the room); classic keeps
  // the editor open.
  const folds = isArtFamilyTheme(usePanelTheme().theme) || onePane;
  const [open, setOpen] = useState(false);
  const composerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!folds || !open) return;
    const frame = requestAnimationFrame(() => composerRef.current?.querySelector<HTMLElement>('.ProseMirror')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [folds, open]);

  const plainText = useMemo(() => htmlToPlainText(html), [html]);

  const handleFiles = async (files: File[]) => {
    if (!files.length) return;
    // A live (Gmail) inbox stores nothing: files stay in the browser and go
    // out with the reply itself.
    if (live) {
      patch((d) => ({ files: [...d.files, ...files.map((file) => ({ filename: file.name, file }))] }));
      return;
    }
    setUploading(true);
    const epoch = composerDraftsEpoch();
    try {
      const staged = await Promise.all(files.map((f) => uploadEmailAttachment(workspaceId, f, mailbox)));
      if (epoch === composerDraftsEpoch()) patch((d) => ({ files: [...d.files, ...staged.map((a) => ({ filename: a.filename, staged: a }))] }));
    } catch (err) {
      forgetOnRevoked(err);
      toast({ title: t('emailInbox.attachmentUploadFailed'), variant: 'destructive' });
    } finally {
      setUploading(false);
    }
  };

  const handleSend = async () => {
    // Reading attachments happens before the request starts, so the
    // mutation's own pending flag would leave a window for a second click.
    const { sending: onItsWay, requestId } = now();
    if (!plainText || onItsWay) return;
    // One id per reply, kept across retries until it goes out, so a retry
    // after a timeout cannot send it twice.
    const clientRequestId = requestId ?? randomUuid();
    patch({ sending: true, requestId: clientRequestId });
    try {
      await sendEmailMutation.mutateAsync({
        clientRequestId,
        threadId,
        to: defaultTo,
        subject: defaultSubject,
        textBody: plainText,
        htmlBody: directedMail(html),
        attachments: attachments.flatMap((a) => (a.staged ? [a.staged] : [])),
        inlineAttachments: await Promise.all(
          attachments.flatMap((a) => (a.file ? [a.file] : [])).map(async (file) => ({
            filename: file.name,
            contentType: file.type || 'application/octet-stream',
            dataBase64: await fileToBase64(file),
          })),
        ),
      });
      // Only what went leaves the box: what was written or attached while it
      // was on its way is the next reply.
      const left = now();
      const next = mailTypedSince(html, left.html);
      const files = left.files.filter((a) => !attachments.includes(a));
      patch({ html: next, files, requestId: null, sending: false });
      if (!next && !files.length) setOpen(false);
      toast({ title: t('emailInbox.sent') });
    } catch (err) {
      patch({ sending: false });
      toastMailNotSent(err, t);
    }
  };

  if (folds && !open) {
    // A draft left closed shows its first words instead of the prompt.
    return (
      <button
        type="button"
        data-email="reply-open"
        data-draft={plainText || attachments.length > 0 ? 'true' : undefined}
        onClick={() => setOpen(true)}
        className="flex h-11 w-full min-w-0 items-center gap-2.5 rounded-full border border-input bg-background px-4 text-start text-sm text-muted-foreground"
      >
        <Reply className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span dir="auto" className="min-w-0 flex-1 truncate">
          {plainText || t('artInbox.replyTo', { name: defaultTo.join(', ') })}
        </span>
        {attachments.length > 0 && <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      </button>
    );
  }

  return (
    // A long reply scrolls in its editor: the mail above it keeps its room, and Send stays in sight.
    <div ref={composerRef} data-email="composer" className="rounded-lg border border-border bg-card [&_.ProseMirror]:max-h-[35dvh] [&_.ProseMirror]:overflow-y-auto">
      <div data-email="composer-to" className="flex items-center gap-1 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
        <span className="shrink-0">{t('emailInbox.replyingTo')}</span>
        <span dir="auto" className="min-w-0 [overflow-wrap:anywhere]" data-latin-digits="">{defaultTo.join(', ')}</span>
        {folds && (
          <button
            type="button"
            data-email="reply-close"
            className="ms-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setOpen(false)}
            aria-label={t('artInbox.closeReply')}
            title={t('artInbox.closeReply')}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>
      <RichTextEditor value={html} onChange={(next) => patch({ html: next })} placeholder={t('emailInbox.replyPlaceholder')} dir={plainText ? 'auto' : dir} minHeightClassName={onePane ? 'min-h-[72px]' : 'min-h-[120px]'} />
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2 border-t border-border px-3 py-2">
          {attachments.map((att, i) => (
            <span key={i} className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-secondary/60 px-2 py-1 text-xs">
              <Paperclip className="h-3 w-3 shrink-0" />
              <span dir="auto" className="min-w-0 truncate">{att.filename}</span>
              <button type="button" className="shrink-0" aria-label={t('emailInbox.removeFile')} onClick={() => patch((d) => ({ files: d.files.filter((f) => f !== att) }))}>
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div data-email="composer-actions" className={cn('flex items-center justify-between border-t border-border px-3 py-2', onePane && 'sticky bottom-0 rounded-b-lg bg-card')}>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            // Copied first: emptying the input empties its list too. Left
            // full, picking the same file again would change nothing.
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            void handleFiles(files);
          }}
        />
        <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
          {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Paperclip className="h-3.5 w-3.5" />}
          {t('emailInbox.attach')}
        </Button>
        <Button size="sm" className="gap-1.5" onClick={handleSend} disabled={!plainText || sending}>
          {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          {t('emailInbox.send')}
        </Button>
      </div>
    </div>
  );
}

// ─── Thread reader ──────────────────────────────────────────────────────
//
// The same shape as the Windows app's reader: the thread as one white page
// in an isolated frame (no scripts, email styles cannot leak into the app or
// the app's into the email), the latest message's body first (its header is
// drawn above the frame), then the earlier ones newest first, each a folded
// card that opens on a click.

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A correspondent (a contact) in the classic reader: their own look, not the team's silhouette. */
const PERSON_PATH = 'M12 12c2.7 0 4.8-2.1 4.8-4.8S14.7 2.4 12 2.4 7.2 4.5 7.2 7.2 9.3 12 12 12zm0 2.4c-3.2 0-9.6 1.6-9.6 4.8v2.4h19.2v-2.4c0-3.2-6.4-4.8-9.6-4.8z';
const TINTS = ['#e0565b', '#e0913a', '#2f9e6a', '#2f86d6', '#6a5ae0', '#c450b8'];

function tintOf(raw: string): string {
  const key = parseAddress(raw).email.toLowerCase();
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return TINTS[Math.abs(hash) % TINTS.length];
}

function fullDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/** Where a mail's file is read. Our own route is asked for the open mailbox: without it the server takes Gmail's. */
function attachmentHref(att: EmailMessageView['attachments'][number], mailbox: EmailMailbox): string {
  const path = att.downloadPath || att.url || '';
  if (!path) return '#';
  if (/^https?:\/\//.test(path)) return path;
  return `${API_BASE || window.location.origin}${path}${path.includes('?') ? '&' : '?'}provider=${mailbox}`;
}

/** What the reader needs besides the messages: whose mailbox they are in, and the pictures read so far. */
type ReaderFiles = { mailbox: EmailMailbox; pictures: MailPictures };

type Words = (k: string, params?: Record<string, string>) => string;

function bodyHtml(m: EmailMessageView, t: Words, files: ReaderFiles): string {
  const isHtml = !!(m.htmlBody && m.htmlBody.trim());
  // `data-kind`: a theme's reader stylesheet can tell an HTML mail (written
  // for a light page) from plain text, message by message.
  const parts: string[] = [`<div class="b" dir="auto" data-kind="${isHtml ? 'html' : 'text'}">`];
  if (isHtml && m.htmlBody) {
    const body = DOMPurify.sanitize(m.htmlBody, { FORCE_BODY: true, ADD_ATTR: ['target'], FORBID_TAGS: ['form', 'input', 'button'], RETURN_DOM: true }) as HTMLElement;
    placeMailPictures(body, m, files.pictures);
    parts.push(body.innerHTML);
  } else {
    parts.push('<pre>', escapeHtml(m.textBody || m.snippet || ''), '</pre>');
  }
  parts.push('</div>');
  if (m.attachments.length) {
    parts.push('<div class="files">');
    for (const a of m.attachments) {
      if (a.missing) {
        parts.push(`<span class="file" dir="auto">📎 ${escapeHtml(a.filename)}</span>`);
        continue;
      }
      parts.push(`<a class="file" dir="auto" href="${escapeHtml(attachmentHref(a, files.mailbox))}">📎 ${escapeHtml(a.filename || t('emailInbox.attach'))}</a>`);
    }
    parts.push('</div>');
  }
  const failure = failureText(m, files.mailbox, t);
  if (failure) parts.push(`<div class="err">${escapeHtml(failure)}</div>`);
  return parts.join('');
}

/**
 * Art's reader (`readerDocument`'s `art`): the message on its own sheet that
 * ends where the text ends, the earlier messages' count in the locale's
 * digits and their senders as initials in the person's tone (our own
 * mailbox's as the person silhouette, never initials).
 */
type ArtReader = { css: string };

function readerDocument(messages: EmailMessageView[], files: ReaderFiles, dir: string, locale: string, t: Words, extraCss = '', art?: ArtReader): string {
  const css = [
    'html,body{background:#ffffff}',
    "body{margin:0;padding:14px 18px 20px;font-family:'Segoe UI Variable Text','Segoe UI',Vazirmatn,Tahoma,system-ui,sans-serif;font-size:14px;line-height:1.55;color:#1f2633}",
    '.b{overflow-wrap:anywhere}.b img{max-width:100%;height:auto}.b table{max-width:100%}pre{white-space:pre-wrap;font-family:inherit;margin:0}',
    'a{color:#2f6ae0}',
    '.err{margin-top:12px;padding:8px 12px;border-radius:8px;background:#fdecec;color:#c62f35;font-size:12.5px}',
    '.earlier{margin-top:26px;padding-top:14px;border-top:1px solid #e6e9ef}',
    '.et{font-size:12px;font-weight:600;color:#6b7485;margin:0 2px 10px}',
    'details{border:1px solid #e3e7ee;border-radius:12px;margin-bottom:10px;background:#f8f9fb;overflow:hidden}',
    'details[open]{background:#ffffff}',
    'summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:12px;padding:10px 14px}',
    'summary::-webkit-details-marker{display:none}',
    'summary:hover{background:#eef2f8}',
    '.av{flex:none;position:relative;width:30px;height:30px;border-radius:50%;background:#eef1f5;display:flex;align-items:center;justify-content:center;overflow:hidden}',
    '.av i{position:absolute;inset:0;border-radius:50%;opacity:.24}',
    '.av svg{position:relative;width:46%;height:46%;opacity:.85}',
    // Our own mailbox's sender: the person silhouette at its share of the tile.
    '.av[data-us] svg{width:62%;height:62%}',
    '.who{flex:none;max-width:40%;font-weight:600;font-size:13px;color:#0f1729;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.sn{flex:1;min-width:0;font-size:12.5px;color:#6b7485;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    'details[open] .sn{visibility:hidden}',
    '.dt{flex:none;font-size:12px;color:#98a2b3;white-space:nowrap}',
    '.in{padding:4px 16px 16px;border-top:1px solid #eef0f4}',
    '.meta{font-size:12px;color:#6b7485;margin:8px 0 12px;overflow-wrap:anywhere}',
    '.files{margin-top:12px;display:flex;flex-wrap:wrap;gap:6px}',
    '.file{font-size:12px;color:#3b4252;background:#f1f4f9;border-radius:8px;padding:4px 10px;text-decoration:none}',
    '.file:hover{background:#e6ebf3}',
  ].join('');
  const out: string[] = [
    `<!doctype html><html dir="${dir}"><head><meta charset="utf-8"><base target="_blank"><style>${css}${extraCss}${art ? art.css : ''}</style></head><body>`,
  ];
  if (art) out.push('<div class="sheet">');
  const latest = messages[messages.length - 1];
  if (latest) out.push(bodyHtml(latest, t, files));
  if (messages.length > 1) {
    const count = art ? new Intl.NumberFormat(locale).format(messages.length - 1) : String(messages.length - 1);
    out.push(`<div class="earlier"><div class="et">${escapeHtml(t('emailInbox.earlierMessages').replace('{n}', count))}</div>`);
    for (let i = messages.length - 2; i >= 0; i--) {
      const m = messages[i];
      const from = parseAddress(m.fromAddress);
      const tint = tintOf(m.fromAddress);
      const snippet = (m.snippet || m.textBody || '').replace(/\s+/g, ' ').trim();
      out.push(
        '<details><summary>',
        // Our own mailbox's messages wear the person silhouette, never
        // initials (owner, 2026-10-24); a correspondent (a contact) keeps
        // their own look: initials in Art, the classic reader's person.
        m.direction === 'outbound'
          ? art
            ? `<span class="av" data-us="1"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${PERSON_SILHOUETTE}"/></svg></span>`
            : `<span class="av" data-us="1"><i style="background:${tint}"></i><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="${tint}" d="${PERSON_SILHOUETTE}"/></svg></span>`
          : art
            ? `<span class="av" data-tone="${avatarToneOf(m.fromAddress)}">${escapeHtml(initialsOf(m.fromAddress))}</span>`
            : `<span class="av"><i style="background:${tint}"></i><svg viewBox="0 0 24 24"><path fill="${tint}" d="${PERSON_PATH}"/></svg></span>`,
        `<span class="who" dir="auto">${escapeHtml(from.name)}</span>`,
        `<span class="sn" dir="auto">${escapeHtml(snippet)}</span>`,
        `<span class="dt">${escapeHtml(formatListDate(m.sentAt, locale))}</span>`,
        '</summary><div class="in"><div class="meta">',
        escapeHtml(`${t('emailInbox.from')}: ${m.fromAddress}`), '<br>',
        escapeHtml(`${t('emailInbox.to')}: ${formatAddressList(m.toAddresses)}`),
      );
      if (m.ccAddresses.length) out.push('<br>', escapeHtml(`Cc: ${formatAddressList(m.ccAddresses)}`));
      out.push('<br>', escapeHtml(fullDate(m.sentAt, locale)), '</div>', bodyHtml(m, t, files), '</div></details>');
    }
    out.push('</div>');
  }
  if (art) out.push('</div>');
  out.push('</body></html>');
  return out.join('');
}

function formatAddressList(list: Array<{ email: string }>): string {
  return list.map((a) => a.email).join(', ');
}

function LatestMessageHeader({ message, mailbox }: { message: EmailMessageView; mailbox: EmailMailbox }) {
  const { t, locale } = useTranslation();
  const from = parseAddress(message.fromAddress);
  return (
    <div data-email="message-header" className="flex items-start gap-3 border-b border-border px-4 py-3">
      <Avatar className="h-9 w-9 shrink-0">
        {message.direction === 'outbound' ? (
          // Sent from our own mailbox: the person silhouette, never initials.
          <OperatorAvatarFallback />
        ) : (
          <AvatarFallback data-avatar-tone={avatarToneOf(message.fromAddress)} className={cn('text-xs font-semibold', avatarColorOf(message.fromAddress))}>{initialsOf(message.fromAddress)}</AvatarFallback>
        )}
      </Avatar>
      <div className="min-w-0 flex-1">
        {/* On a phone the date goes under a long name, so both can be read. */}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 sm:flex-nowrap">
          <span dir="auto" data-latin-digits="" className="max-w-full truncate text-sm font-semibold text-foreground">{from.name}</span>
          <span dir="ltr" className="hidden truncate text-xs text-muted-foreground sm:inline" data-latin-digits="">&lt;{from.email}&gt;</span>
          <DeliveryStatusBadge message={message} mailbox={mailbox} />
          <span className="ms-auto shrink-0 text-xs text-muted-foreground">{fullDate(message.sentAt, locale)}</span>
        </div>
        <div dir="auto" data-latin-digits="" className="mt-0.5 truncate text-xs text-muted-foreground">
          {t('emailInbox.to')}: {formatAddresses(message.toAddresses)}
          {message.ccAddresses.length > 0 && ` · Cc: ${formatAddresses(message.ccAddresses)}`}
        </div>
      </div>
    </div>
  );
}

// Art: the message in the panel's own paper and ink instead of a white page.
// The frame cannot see the app's CSS variables, so their current values are
// written into its stylesheet. The frame itself is see-through (its colour
// scheme matches the panel's) and the message lies on it as a sheet that ends
// where the text ends, so a short message is a short sheet on the page, not
// an empty box. In dark mode an HTML mail (written for a light page) keeps a
// soft ivory page of its own, message by message; the reader around it, the
// earlier messages and plain-text mail stay on the dark sheet.
function artReaderCss(): string {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const raw = (name: string) => style.getPropertyValue(name).trim();
  const token = (name: string, alpha?: number) => (alpha === undefined ? `hsl(${raw(name)})` : `hsl(${raw(name)} / ${alpha})`);
  if (!raw('--card')) return '';
  const dark = root.classList.contains('dark');
  const line = token('--foreground', 0.08);
  const shadow = [raw('--art-hairline'), raw('--art-ui-card-shadow')].filter(Boolean).join(', ') || `0 0 0 1px ${line}`;
  const font = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
  const tones = [1, 2, 3, 4, 5]
    .filter((n) => raw(`--plan-${n}`))
    .map((n) => {
      const tone = raw(`--plan-${n}`);
      return `.av[data-tone="${n}"]{background:hsl(${tone} / ${dark ? 0.2 : 0.14});color:color-mix(in oklab, hsl(${tone}) ${dark ? 62 : 70}%, ${token('--foreground')})}`;
    });
  return [
    `:root{color-scheme:${dark ? 'dark' : 'light'}}`,
    'html,body{background:transparent}',
    // 8px around the sheet for its hairline and shadow; the frame's own
    // inline padding (inbox.css) brings its edges in line with the header.
    `body{padding:4px 8px 24px;color:${token('--foreground')};font-family:${font}}`,
    `.sheet{background:${token('--card')};border-radius:20px;box-shadow:${shadow};padding:18px 22px 20px}`,
    '@media (max-width:640px){body{padding-bottom:16px}.sheet{padding:14px 16px 16px}}',
    `a{color:${token('--primary')}}`,
    `.err{background:${token('--destructive', 0.1)};color:${token('--destructive')}}`,
    `.earlier,.in{border-top-color:${line}}`,
    '.earlier{margin-top:22px}',
    `.et,.sn,.meta,.dt{color:${token('--muted-foreground')}}`,
    // A snippet in the other script still starts beside the sender's name.
    '.sn{text-align:-webkit-match-parent;text-align:match-parent}',
    `details{border-color:${line};border-radius:14px;background:${token('--muted', 0.55)}}`,
    `details[open]{background:${token('--card')}}`,
    `summary:hover{background:${token('--muted')}}`,
    `.av{background:${token('--muted')};color:${token('--muted-foreground')};font-size:11px;font-weight:600;letter-spacing:.02em}`,
    ...tones,
    // Our side: the clay tint of the panel's operator avatar.
    `.av[data-us]{background:${token('--primary', dark ? 0.16 : 0.1)};color:${token('--primary')}}`,
    '.av[data-us] svg{opacity:1}',
    `.who{color:${token('--foreground')}}`,
    `.file{color:${token('--foreground')};background:${token('--muted')};border-radius:9999px;padding:4px 12px}`,
    `.file:hover{background:${token('--accent')}}`,
    ...(dark
      ? [
          '.b[data-kind="html"]{color-scheme:light;background:#f4f1ea;color:#1f2633;border-radius:12px;padding:14px 16px}',
          '.b[data-kind="html"] a{color:#a14e2c}',
        ]
      : []),
  ].join('');
}

let readerFontFaces: Promise<string> | null = null;

/**
 * The app's typeface for Art's reader. The sandboxed frame has no origin to
 * fetch the app's font files from, so they go in as data: URLs (fetched once;
 * the reader falls back to the system face if that fails).
 */
function loadReaderFontFaces(): Promise<string> {
  if (!readerFontFaces) {
    const faces: Array<[string, string]> = [[readerFont400, '400'], [readerFont500, '500'], [readerFont700, '600 800']];
    readerFontFaces = Promise.all(
      faces.map(async ([url, weight]) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(String(response.status));
        const blob = await response.blob();
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        return `@font-face{font-family:'IRANSans';font-style:normal;font-weight:${weight};font-display:swap;src:url("${data}") format('woff2')}`;
      }),
    ).then((list) => list.join(''), () => '');
  }
  return readerFontFaces;
}

/** Art's reader stylesheet, kept in step with light/dark and the theme. */
function useArtReaderCss(enabled: boolean): string {
  const [css, setCss] = useState(() => (enabled ? artReaderCss() : ''));
  const [fonts, setFonts] = useState('');
  useEffect(() => {
    if (!enabled) {
      setCss('');
      return;
    }
    const update = () => setCss(artReaderCss());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-panel-theme'] });
    return () => observer.disconnect();
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void loadReaderFontFaces().then((faces) => {
      if (live) setFonts(faces);
    });
    return () => {
      live = false;
    };
  }, [enabled]);
  return enabled && css ? fonts + css : '';
}

/** The mail's own pictures: the shown message's as soon as they are here, then the earlier ones'. */
function useMailPictures(messages: EmailMessageView[], mailbox: EmailMailbox): MailPictures {
  const [pictures, setPictures] = useState<MailPictures>(() => new Map());
  const known = useRef(pictures);
  useEffect(() => {
    const stop = new AbortController();
    const read = (part: EmailMessageView[]) => readMailPictures(part, (file) => attachmentHref(file, mailbox), stop.signal, known.current);
    void (async () => {
      for (const part of [messages.slice(-1), messages.slice(0, -1)]) {
        const found = await read(part);
        if (stop.signal.aborted) return;
        if (!found.size) continue;
        known.current = new Map([...known.current, ...found]);
        setPictures(known.current);
      }
    })();
    return () => stop.abort();
  }, [messages, mailbox]);
  return pictures;
}

function ThreadReader({ messages, mailbox }: { messages: EmailMessageView[]; mailbox: EmailMailbox }) {
  const { t, locale, dir } = useTranslation();
  const artCss = useArtReaderCss(isArtFamilyTheme(usePanelTheme().theme));
  const pictures = useMailPictures(messages, mailbox);
  const doc = useMemo(
    () => readerDocument(messages, { mailbox, pictures }, dir || 'ltr', locale, (k, params) => t(k as TranslationKey, params), '', artCss ? { css: artCss } : undefined),
    [messages, mailbox, pictures, dir, locale, t, artCss],
  );
  return (
    <iframe
      // A frame that loads a second document leaves an entry in the browser's
      // history, and Back would undo that first; a new frame leaves none.
      key={doc}
      data-email="sheet"
      title="email"
      srcDoc={doc}
      // No scripts, no same-origin: the email can neither run code nor reach
      // the app. Links and attachment chips open in a new tab.
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      className="h-full w-full flex-1 border-0 bg-white"
    />
  );
}

// ─── Thread view ────────────────────────────────────────────────────────

/** Where the open mail stands in the list's place: the way back to it. */
function BackToMails({ onBack }: { onBack: () => void }) {
  const { t, dir } = useTranslation();
  return (
    <Button
      variant="ghost"
      size="icon"
      data-email="back"
      className="h-9 w-9 shrink-0"
      aria-label={t('artInbox.backToEmails')}
      title={t('artInbox.backToEmails')}
      onClick={onBack}
    >
      {dir === 'rtl' ? <ChevronRight className="h-5 w-5" /> : <ChevronLeft className="h-5 w-5" />}
    </Button>
  );
}

function ThreadView({
  workspaceId, scope, mailbox, account, threadId, row, onePane, onBack,
}: {
  workspaceId: string;
  scope: string | null;
  mailbox: EmailMailbox;
  /** The connected mailbox's own address. */
  account: string;
  threadId: string;
  row: { isRead: boolean; isStarred: boolean; version: string | null } | null;
  /** It covers the list. */
  onePane: boolean;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const { data, isLoading, error, refetch } = useEmailThread(workspaceId, scope, threadId, row, mailbox);
  const setRead = useSetEmailThreadRead(workspaceId, scope, mailbox);
  const setStarred = useSetEmailThreadStarred(workspaceId, scope, mailbox);

  useEffect(() => {
    if (data?.thread && !data.thread.isRead) {
      setRead.mutate({ threadId, isRead: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, data?.thread?.isRead]);

  if (error && !data) {
    const gone = error instanceof EmailInboxApiError && error.status === 404;
    return (
      <div data-email="reader" role="alert" className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground">
        <AlertCircle className="h-5 w-5 text-destructive" />
        {t(gone ? 'emailInbox.threadNotFound' : 'emailInbox.threadLoadFailed')}
        <div className="flex flex-wrap items-center justify-center gap-2">
          {!gone && <Button variant="outline" size="sm" onClick={() => void refetch()}>{t('emailInbox.retry')}</Button>}
          {/* On a phone the reader stands in the list's place. */}
          <Button variant="ghost" size="sm" onClick={onBack}>{t('artInbox.backToEmails')}</Button>
        </div>
      </div>
    );
  }

  if (isLoading || !data) {
    return (
      <div data-email="reader" className="flex min-w-0 flex-1 flex-col gap-4 p-4">
        {onePane && <BackToMails onBack={onBack} />}
        <Skeleton className="h-6 w-2/3" />
        <div className="flex items-center gap-3"><Skeleton className="h-8 w-8 rounded-full" /><Skeleton className="h-4 w-48" /></div>
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }

  const { thread, messages } = data;
  const replyTo = replyRecipients(messages, thread.participants, account);

  return (
    <div data-email="reader" className="flex min-w-0 flex-1 flex-col">
      <div data-email="reader-header" className="flex items-center gap-2 border-b border-border px-4 py-3">
        {onePane && <BackToMails onBack={onBack} />}
        <h2 dir="auto" className="min-w-0 flex-1 truncate text-base font-semibold text-foreground">{thread.subject || t('emailInbox.noSubject')}</h2>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0"
          onClick={() => setStarred.mutate({ threadId, starred: !thread.isStarred })}
        >
          <Star className={cn('h-4 w-4', thread.isStarred && 'fill-amber-400 text-amber-400')} />
        </Button>
      </div>
      <ToastsBelow />
      {messages.length > 0 && <LatestMessageHeader message={messages[messages.length - 1]} mailbox={mailbox} />}
      <div data-email="sheet-frame" className="flex min-h-0 flex-1">
        <ThreadReader messages={messages} mailbox={mailbox} />
      </div>
      {replyTo.length > 0 && (
        <div data-email="reply" className={cn('border-t border-border', onePane ? 'min-h-0 overflow-y-auto p-3' : 'p-4')}>
          <ReplyComposer workspaceId={workspaceId} scope={scope} mailbox={mailbox} threadId={threadId} defaultTo={replyTo} defaultSubject={thread.subject || ''} onePane={onePane} />
        </div>
      )}
    </div>
  );
}

// ─── Compose (new thread) dialog ────────────────────────────────────────

function ComposeDialog({ workspaceId, scope, mailbox, open, onOpenChange }: { workspaceId: string; scope: string | null; mailbox: EmailMailbox; open: boolean; onOpenChange: (v: boolean) => void }) {
  const { t, dir } = useTranslation();
  // Kept like a reply: closed, or with the mailbox lost, it is still there.
  const { to, subject, html, sending, patch, now } = useMailDraft(workspaceId, null);
  const setTo = (next: string) => patch({ to: next });
  // Shown once sending was tried, and gone as soon as the field is right.
  const [toChecked, setToChecked] = useState(false);
  const sendEmailMutation = useSendEmail(workspaceId, scope, mailbox);
  const toRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setToChecked(false); }, [open]);

  const plainText = useMemo(() => htmlToPlainText(html), [html]);
  const { list: toList, wrong } = useMemo(() => readRecipients(to), [to]);
  const toError = toChecked && wrong.length > 0
    ? t(wrong.length > 1 ? 'emailInbox.wrongAddresses' : 'emailInbox.wrongAddress', { address: wrong.map((a) => `\u2068${a}\u2069`).join(t('emailInbox.listSeparator')) })
    : null;

  const handleSend = async () => {
    const { sending: onItsWay, requestId } = now();
    if (!plainText || onItsWay) return;
    if (wrong.length || !toList.length) {
      setToChecked(true);
      toRef.current?.focus();
      return;
    }
    // Kept until it goes out: a retry cannot send it twice.
    const clientRequestId = requestId ?? randomUuid();
    patch({ sending: true, requestId: clientRequestId });
    try {
      await sendEmailMutation.mutateAsync({
        clientRequestId,
        to: toList,
        subject: subject.trim(),
        textBody: plainText,
        htmlBody: directedMail(html),
      });
      // Only the mail that went leaves the dialog: what was written while it
      // was on its way stays, with whom it is to.
      const left = now();
      const next = mailTypedSince(html, left.html);
      patch({ html: next, requestId: null, sending: false });
      if (!next && left.to === to && left.subject === subject) {
        patch({ to: '', subject: '' });
        setToChecked(false);
        onOpenChange(false);
      }
      toast({ title: t('emailInbox.sent') });
    } catch (err) {
      patch({ sending: false });
      toastMailNotSent(err, t);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-email="compose" className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('emailInbox.compose')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <Input
            ref={toRef}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            onPaste={(e) => {
              // A field of one line drops line breaks: a column of addresses would become one word.
              const pasted = e.clipboardData.getData('text');
              if (!/[\r\n]/.test(pasted.trim())) return;
              e.preventDefault();
              const { selectionStart, selectionEnd } = e.currentTarget;
              const lines = pasted.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean).join(', ');
              setTo(to.slice(0, selectionStart ?? to.length) + lines + to.slice(selectionEnd ?? to.length));
            }}
            placeholder={t('emailInbox.toPlaceholder')}
            aria-label={t('emailInbox.to')}
            aria-invalid={toError ? true : undefined}
            aria-describedby={toError ? 'compose-to-error' : undefined}
            className={cn(toError && 'border-destructive focus-visible:ring-destructive')}
            data-latin-digits=""
          />
          {toError && <p id="compose-to-error" role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]" data-latin-digits="">{toError}</p>}
          <Input value={subject} onChange={(e) => patch({ subject: e.target.value })} placeholder={t('emailInbox.subjectPlaceholder')} />
          <RichTextEditor value={html} onChange={(next) => patch({ html: next })} placeholder={t('emailInbox.bodyPlaceholder')} dir={plainText ? 'auto' : dir} minHeightClassName="min-h-[180px]" />
        </div>
        <DialogFooter>
          <Button
            onClick={handleSend}
            disabled={!to.trim() || !plainText || sending}
            className="gap-1.5"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {t('emailInbox.send')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What to do about a mailbox that did not connect. The codes are the
 * callback's and /oauth/complete's (server/routes/plugins.ts), after the
 * provider's own prefix; one not named here gets the general sentence.
 */
const OAUTH_FAILURES: Record<string, TranslationKey> = {
  access_denied: 'emailInbox.oauthError.denied',
  insufficient_scope: 'emailInbox.oauthError.scope',
  account_already_connected: 'emailInbox.oauthError.elsewhere',
  invalid_state: 'emailInbox.oauthError.expired',
  not_configured: 'emailInbox.oauthError.notConfigured',
  timeout: 'emailInbox.oauthError.noAnswer',
  network_error: 'emailInbox.oauthError.noAnswer',
  rate_limited: 'emailInbox.oauthError.noAnswer',
};

function oauthFailureText(reason: string | null, provider: string, t: (k: TranslationKey, params?: Record<string, string>) => string): string {
  const key = OAUTH_FAILURES[(reason ?? '').replace(/^(?:gmail|yahoo)_/, '')];
  return t(key ?? 'plugins.error.generic', { provider });
}

/** The list's own width; it gives way to the open mail (useInboxColumns). */
const LIST_WIDTH = 360;

// ─── Page shell ─────────────────────────────────────────────────────────

export default function EmailInboxPage() {
  const { t } = useTranslation();
  const { workspace } = useActiveWorkspace();
  const workspaceId = workspace?.id;
  const wsPath = useWorkspacePath();
  const navigate = useNavigate();
  const { threadId } = useParams<{ threadId?: string }>();
  const [composeOpen, setComposeOpen] = useState(false);
  const { user } = useAuth();
  // The list beside the open mail, or, on a phone and wherever the mail would
  // be left too little room, the two in turns (the Inbox's rule).
  const isArt = isArtFamilyTheme(usePanelTheme().theme);
  const { sideBySide, listWidth, pageRef } = useInboxColumns({ listWidth: LIST_WIDTH, detailsWidth: 0, art: isArt });
  const onePane = !sideBySide;
  // The address carries the open mail, so Back closes it. Its history entry
  // says how many entries lie between it and the list: the page's own way
  // back goes back by that many and leaves none of them behind.
  const { state: entry } = useLocation();
  const mailDepth = Number((entry as { mailDepth?: unknown } | null)?.mailDepth) || 0;
  const openThread = (id: string) => {
    if (id === threadId) return;
    navigate(wsPath(`/email/${id}`), { state: { mailDepth: !threadId ? 1 : mailDepth && mailDepth + 1 } });
  };
  const closeThread = () => (mailDepth > 0 ? navigate(-mailDepth) : navigate(wsPath('/email'), { replace: true }));
  // The list's current rows: an open thread takes its cache version and
  // read/star flags from its row, so it follows list refreshes.
  const [rows, setRows] = useState<Map<string, EmailThreadSummary>>(() => new Map());
  const onRows = useCallback((threads: EmailThreadSummary[]) => {
    setRows(new Map(threads.map((t) => [t.id, t])));
  }, []);

  // OAuth callbacks come back as ?gmail=connected|error&reason=… — tell the
  // user the outcome once, then drop the params from the URL.
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  // The provider's consent came back with a code: finish the connect with
  // this member's own session (the server refuses anyone but the member who
  // started it), then report it like the callbacks below.
  const completingOAuth = useRef<string | null>(null);
  useEffect(() => {
    const provider = searchParams.get('mail_oauth');
    const state = searchParams.get('state') || '';
    const code = searchParams.get('code') || '';
    if (provider !== 'gmail' && provider !== 'yahoo') return;
    if (completingOAuth.current === state) return;
    completingOAuth.current = state;
    const next = new URLSearchParams(searchParams);
    next.delete('mail_oauth');
    next.delete('state');
    next.delete('code');
    setSearchParams(next, { replace: true });
    if (!state || !code) return;
    void completeMailOAuth(provider, state, code)
      .then(() => {
        next.set(provider, 'connected');
      })
      .catch((err: unknown) => {
        const reason = err instanceof EmailInboxApiError ? err.code : `${provider}_unexpected_error`;
        next.set(provider, 'error');
        next.set('reason', reason);
      })
      .finally(() => {
        void queryClient.invalidateQueries({ queryKey: [`${provider}-connection`] });
        setSearchParams(next, { replace: true });
      });
  }, [searchParams, setSearchParams, queryClient]);

  useEffect(() => {
    const provider = searchParams.has('yahoo') ? 'yahoo' : searchParams.has('gmail') ? 'gmail' : null;
    if (!provider) return;
    const name = PROVIDER_NAME[provider];
    if (searchParams.get(provider) === 'connected') {
      toast({ title: t('emailInbox.oauthConnected', { provider: name }) });
    } else {
      toast({
        title: t('emailInbox.oauthFailed', { provider: name }),
        description: oauthFailureText(searchParams.get('reason'), name, t),
        variant: 'destructive',
      });
    }
    const next = new URLSearchParams(searchParams);
    next.delete(provider);
    next.delete('reason');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, t]);

  const gmailConnection = useGmailConnection(workspaceId);
  const yahooConnection = useYahooConnection(workspaceId);
  const { data: gmailConnectionData, isLoading: gmailConnectionLoading, isSuccess: gmailConnectionKnown } = gmailConnection;
  const { data: yahooConnectionData, isLoading: yahooConnectionLoading, isSuccess: yahooConnectionKnown } = yahooConnection;

  // A workspace may have Gmail and Yahoo Mail both connected (the apps can
  // connect either). The page shows one at a time, Gmail first, and names it
  // on every request (`?provider=`): without that the server always answered
  // for Gmail, and a Yahoo mailbox beside it could not be reached from here.
  // A connected Gmail inbox is read live.
  const gmailConnected = !!gmailConnectionData?.connection.connected;
  const yahooConnected = !!yahooConnectionData?.connection.connected;
  // One that was connected and is not any more (its access was withdrawn)
  // stays on the page's list, to be connected again; the page does not leave
  // it for the other one on its own.
  const isLost = (m: EmailMailbox) => (m === 'gmail' ? gmailConnectionData : yahooConnectionData)?.connection.status === 'error';
  const here = { gmail: gmailConnected || isLost('gmail'), yahoo: yahooConnected || isLost('yahoo') };
  const [pickedMailbox, setPickedMailbox] = useState<EmailMailbox | null>(null);
  const shownMailbox = useRef<EmailMailbox | null>(null);
  const mailbox: EmailMailbox | null =
    pickedMailbox && here[pickedMailbox] ? pickedMailbox
      : shownMailbox.current && isLost(shownMailbox.current) ? shownMailbox.current
        : gmailConnected ? 'gmail'
          : yahooConnected ? 'yahoo'
            : here.gmail ? 'gmail'
              : here.yahoo ? 'yahoo'
                : null;
  useEffect(() => { shownMailbox.current = mailbox; }, [mailbox]);
  const lost = !!mailbox && isLost(mailbox);
  const accountOf = (m: EmailMailbox) =>
    (m === 'gmail' ? gmailConnectionData?.connection.emailAddress : yahooConnectionData?.connection.emailAddress) ?? null;
  const connectedAccount = mailbox ? accountOf(mailbox) : null;
  const live = mailbox === 'gmail' && !lost;
  // Only the live (Gmail) inbox keeps a device cache; Yahoo reads the server.
  const scope = live && user?.id && workspaceId && connectedAccount
    ? emailCacheScope(user.id, workspaceId, connectedAccount)
    : null;
  useEmailMailboxSync(workspaceId, scope);

  // Keep only the connected mailbox's copy on this device: a disconnect (seen
  // from any device), a revoked grant or a different mailbox drops the rest.
  // Only on answers the server actually gave: a failed or offline lookup
  // says nothing about the connection and must not wipe the cache.
  const connectionsKnown = !!workspaceId && gmailConnectionKnown && yahooConnectionKnown && !!user?.id;
  useEffect(() => {
    if (connectionsKnown && workspaceId) void clearWorkspaceEmailCache(workspaceId, scope);
  }, [connectionsKnown, workspaceId, scope]);

  const openRow = threadId ? rows.get(threadId) : undefined;
  const openRowView = useMemo(
    () => (openRow ? { isRead: openRow.isRead, isStarred: openRow.isStarred, version: threadBodyVersion(openRow) } : null),
    [openRow],
  );

  if (!workspaceId || gmailConnectionLoading || yahooConnectionLoading) {
    return <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }

  // Asked and not answered: whether a mailbox is connected is not known, so
  // connecting one is not offered.
  const unanswered = [gmailConnection, yahooConnection].filter((q) => q.isError && !q.data);
  if (!mailbox && unanswered.length > 0) {
    return (
      <div data-email="connection-failed" role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground">
        <AlertCircle className="h-5 w-5 text-destructive" />
        {t('emailInbox.loadFailed')}
        <Button variant="outline" size="sm" onClick={() => unanswered.forEach((q) => void q.refetch())}>{t('emailInbox.retry')}</Button>
      </div>
    );
  }

  const connectAgain = mailbox && lost ? <ConnectEmailCard key={mailbox} workspaceId={workspaceId} lost={{ mailbox, address: connectedAccount }} offerGmail={!here.gmail} /> : null;
  if (!mailbox || (!lost && !connectedAccount)) return <ConnectEmailCard workspaceId={workspaceId} lost={null} offerGmail />;
  const both = here.gmail && here.yahoo;
  if (connectAgain && !both) return connectAgain;

  return (
    <div ref={pageRef} data-email="page" className="flex h-full min-h-0 flex-col">
      {/* Where the open mail covers the list, it covers the mailbox's bar too. */}
      <div data-email="bar" className={cn('items-center gap-3 border-b border-border px-4 py-2.5', onePane && threadId && !lost ? 'hidden' : 'flex')}>
        <Mail className="h-4 w-4 shrink-0 text-muted-foreground" />
        {both ? (
          <select
            data-email="mailbox-picker"
            aria-label={t('emailInbox.mailbox')}
            value={mailbox}
            onChange={(e) => {
              setPickedMailbox(e.target.value as EmailMailbox);
              navigate(wsPath('/email'));
            }}
            className="h-8 min-w-0 rounded-md border border-input bg-background px-2 text-sm font-medium text-foreground"
          >
            {(['gmail', 'yahoo'] as const).map((m) => (
              <option key={m} value={m}>{(accountOf(m) ?? PROVIDER_NAME[m]) + (isLost(m) ? ` (${t('emailInbox.lostShort')})` : '')}</option>
            ))}
          </select>
        ) : (
          <span dir="ltr" className="min-w-0 truncate text-sm font-medium text-foreground" title={connectedAccount ?? undefined} data-latin-digits="">{connectedAccount}</span>
        )}
        {!lost && (
          <Button size="sm" className="ms-auto shrink-0 gap-1.5" onClick={() => setComposeOpen(true)}>
            <Send className="h-3.5 w-3.5" />
            {t('emailInbox.compose')}
          </Button>
        )}
      </div>
      {connectAgain ?? (
      <div className="flex min-h-0 flex-1">
        <ThreadList
          workspaceId={workspaceId}
          scope={scope}
          mailbox={mailbox}
          activeThreadId={threadId || null}
          width={onePane ? undefined : listWidth}
          hidden={onePane && !!threadId}
          onSelect={(thread) => openThread(thread.id)}
          onRows={onRows}
        />
        {threadId ? (
          <ThreadView
            key={threadId}
            workspaceId={workspaceId}
            scope={scope}
            mailbox={mailbox}
            account={connectedAccount ?? ''}
            threadId={threadId}
            row={openRowView}
            onePane={onePane}
            onBack={closeThread}
          />
        ) : (
          <div data-email="empty" className={cn('flex-1 items-center justify-center text-sm text-muted-foreground', onePane ? 'hidden' : 'flex')}>{t('emailInbox.selectThread')}</div>
        )}
      </div>
      )}
      <ComposeDialog workspaceId={workspaceId} scope={scope} mailbox={mailbox} open={composeOpen && !lost} onOpenChange={setComposeOpen} />
    </div>
  );
}
