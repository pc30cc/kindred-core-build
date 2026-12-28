/**
 * Colleagues — internal operator-to-operator chat inside the inbox.
 * Left: workspace operator directory (presence, unread, last message).
 * Right: 1:1 thread with the selected colleague; its header carries the
 * colleague call buttons (voice, video) when the plan allows that kind of
 * call (planAccess.ts `teamCallAllowed`, TEAM_CALLS.md "Web panel"), never
 * for oneself. The call itself is the app shell's (TeamCallProvider).
 * Every colleague call leaves one line in the thread, written by the server
 * when it ends (TEAM_CALLS.md, "The call in the chat"): a call bubble
 * (TeamCallLogBubble) that calls back through the same gate, and the list
 * previews it by its icon and title.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Send, Users, MessageSquare, Loader2, ArrowLeft,
  Paperclip, Mic, Square, Trash2, FileText, ImageIcon, X, Phone, Video,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { toast } from '@/hooks/use-toast';
import { EmojiPicker } from '@/components/inbox/EmojiPicker';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { MessageAttachmentView, humanSize } from '@/components/inbox/MessageAttachmentView';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';
import { toastSendFailed, useComposerDraft } from '@/hooks/useComposerDraft';
import { useStickToBottom } from '@/hooks/useStickToBottom';
import { useAutoGrow } from '@/hooks/useAutoGrow';
import { useKeepScrollOnPrepend } from '@/hooks/useKeepScrollOnPrepend';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarImage } from '@/components/ui/avatar';
import { OperatorAvatarFallback } from '@/components/ui/operator-avatar-fallback';
import { useRoleLabel } from '@/hooks/useRoleLabel';
import { cn } from '@/lib/utils';
import { useTranslation, type TranslationKey } from '@/i18n';
import { PreviewWords } from '@/components/inbox/PreviewWords';
import { useAuth } from '@/features/auth/AuthContext';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { searchable, textMatcher } from '@/lib/searchText';
import { setOpenTeamThread } from '@/features/notifications/teamChatAlert';
import { useTeamPresence, presenceMap } from '@/hooks/useTeamPresence';
import { PRESENCE_DOT_CLASS, presenceHintKey, presenceLabelKey, presenceLabelOf, presenceStateOf } from '@/lib/presenceState';
import {
  useColleagues,
  useTeamThread,
  useSendTeamMessage,
  useMarkTeamThreadRead,
  type Colleague,
} from '@/hooks/useTeamChat';
import { formatTime, formatRelative, formatLongDate } from '@/lib/date';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { teamCallAllowed, type TeamCallKind } from '@/lib/planAccess';
import { useTeamCall } from '@/features/teamCalls/teamCallState';
import { teamChatCallOf } from '@/features/teamCalls/teamCallLog';
import { TeamCallLogBubble, TeamCallLogPreview } from '@/components/inbox/TeamCallLogBubble';
import { ToastsBelow } from '@/components/ui/toast-place';
import { useInboxColumns } from '@/hooks/useInboxColumns';

const ALLOWED_TEAM_MIMES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'application/pdf', 'text/plain',
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav',
]);
/** What the server takes in one message (routes/teamChat.ts, sendSchema). */
const MAX_TEAM_TEXT = 5000;

function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export default function TeamChatPanel({ openPeerId, onPeerOpened }: {
  /** The thread a notice leads to; `onPeerOpened` says it is open. */
  openPeerId?: string | null;
  onPeerOpened?: () => void;
} = {}) {
  const { t, dir, locale } = useTranslation();
  const { user } = useAuth();
  const workspace = useCurrentWorkspace();
  const [search, setSearch] = useState('');
  // As the Inbox beside it: where both do not fit, list and thread take turns.
  const { sideBySide, pageRef } = useInboxColumns({ listWidth: 340, detailsWidth: 0, art: false });
  const onePane = !sideBySide;
  const [peerId, setPeerId] = useState<string | null>(openPeerId ?? null);
  // The thread's rows, and the box they scroll in (the ScrollArea's own).
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const attachRows = useCallback((el: HTMLDivElement | null) => {
    rowsRef.current = el;
    scrollerRef.current = el?.closest<HTMLElement>('[data-radix-scroll-area-viewport]') ?? null;
  }, []);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: dirData, isLoading, isError: listFailed, refetch: readListAgain } = useColleagues(workspace?.id);
  const { data: presence } = useTeamPresence(workspace?.id);
  const pMap = useMemo(() => presenceMap(presence?.presence), [presence]);
  const {
    data: threadData, isLoading: threadLoading, hasOlder, loadingOlder, loadOlder,
    isError: threadFailed, refetch: readThreadAgain,
  } = useTeamThread(workspace?.id, peerId);
  const send = useSendTeamMessage(workspace?.id);
  const markRead = useMarkTeamThreadRead(workspace?.id);
  const recorder = useVoiceRecorder();
  // Colleague calls: offered by the plan's one rule, from the app shell's
  // call controls (absent outside it, e.g. the phone app's own shell).
  const teamCall = useTeamCall();
  const plan = usePlanAccess(workspace?.id);

  // The message being written, with its file: each colleague has their own.
  const composer = useComposerDraft({ box: 'team', workspaceId: workspace?.id, threadId: peerId, allowedMimes: ALLOWED_TEAM_MIMES });
  const { text: draft, setText: setDraft, attachment: att } = composer;
  useAutoGrow(inputRef, draft);

  const roleLabel = useRoleLabel();
  useEffect(() => {
    if (!openPeerId) return;
    setPeerId(openPeerId);
    onPeerOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPeerId]);
  const colleagues = dirData?.colleagues ?? [];
  const peer: Colleague | undefined = colleagues.find(c => c.user_id === peerId);
  // The list names who can be written to. Until it answers the chosen thread
  // waits for it; a colleague it does not name has no thread to show, and a
  // list that could not be read is shown with its retry.
  const awaitingList = !!peerId && !dirData && !listFailed;
  const threadOpen = !!peer || awaitingList;
  // No notice for the thread in front of the member.
  const openThreadId = threadOpen ? peerId : null;
  useEffect(() => {
    setOpenTeamThread(openThreadId);
    return () => setOpenTeamThread(null);
  }, [openThreadId]);

  // The kinds of colleague call the plan offers with this colleague (never oneself).
  const callKinds: TeamCallKind[] = teamCall && workspace?.id && user?.id && peer && peer.user_id !== user.id
    ? (['audio', 'video'] as TeamCallKind[]).filter((kind) => teamCallAllowed(plan, kind))
    : [];
  // A call already on (placing, ringing, in it): no other is placed meanwhile.
  const callBusy = !!teamCall?.session && teamCall.session.phase !== 'ended';
  /** Rings this colleague: the header's buttons and a call line's call back (only for a kind in callKinds). */
  const placeTeamCall = (kind: TeamCallKind) => {
    if (!teamCall || !workspace?.id || !peer || callBusy || !callKinds.includes(kind)) return;
    void teamCall.placeCall({
      workspaceId: workspace.id,
      peer: { user_id: peer.user_id, name: peer.full_name, avatar_url: peer.avatar_url },
      channel: kind,
    });
  };
  const messages = threadData?.messages ?? [];

  const filtered = useMemo(() => {
    if (!search.trim()) return colleagues;
    const inText = textMatcher(search);
    return colleagues.filter(c => [c.full_name, c.email].some(v => !!v && inText(searchable(v))));
  }, [colleagues, search]);

  useEffect(() => {
    if (peerId && (peer?.unread ?? 0) > 0) markRead.mutate(peerId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peerId, peer?.unread]);

  // Keyed on the newest message, not on how many there are: the page is full
  // at 200, and an older page put before the rows is no new message.
  const newest = messages[messages.length - 1];
  useStickToBottom(scrollerRef, rowsRef, {
    conversationKey: peerId,
    revision: newest?.id,
    own: !!user && newest?.sender_id === user.id,
  });
  const keepScroll = useKeepScrollOnPrepend(scrollerRef, threadData?.messages);

  // Switching colleague drops a voice note still being recorded.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { recorder.cancel(); }, [openThreadId]);
  // A microphone that was refused or is missing: said, or the button would seem dead.
  useEffect(() => {
    if (recorder.error) toast({ title: t('inbox.micUnavailable'), variant: 'destructive' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorder.error]);

  const onFilePicked: React.ChangeEventHandler<HTMLInputElement> = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void composer.upload(file);
  };

  const insertEmoji = (emoji: string) => {
    const el = inputRef.current;
    if (!el) { setDraft((d) => d + emoji); return; }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + emoji + draft.slice(end);
    setDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + emoji.length;
      el.setSelectionRange(caret, caret);
    });
  };

  const stopAndSendVoice = async () => {
    const file = await recorder.stop();
    if (file) void composer.upload(file);
  };

  // This colleague's own message on its way; another's is not waited for.
  const sending = send.isPending && send.variables?.recipient_id === peerId;
  const sendDisabled = !composer.canSend || !peerId || sending;

  const submit = async () => {
    if (!peerId || sendDisabled) return;
    if (draft.trim().length > MAX_TEAM_TEXT) {
      toast({
        title: t('inbox.sendFailed'),
        description: t('inbox.messageTooLong', { max: MAX_TEAM_TEXT }),
        variant: 'destructive',
      });
      return;
    }
    const taken = composer.take();
    if (!taken) return;
    try {
      await send.mutateAsync({
        recipient_id: peerId, body: taken.text.trim(), attachment_id: taken.attachmentId, client_message_id: taken.clientMessageId,
      });
    } catch (err) {
      toastSendFailed(t, err, { lostFile: taken.restore() });
    }
  };

  // Internal presence: active / away / disconnected / offline. `isOnline`
  // stays for spots that only need a boolean.
  const stateOf = (id: string) => presenceStateOf(pMap.get(id));
  const isOnline = (id: string) => {
    const s = stateOf(id);
    return s === 'active' || s === 'away';
  };


  return (
    <div ref={pageRef} className="flex h-full w-full" dir={dir}>
      {/* ─── Directory ─── */}
      <div data-inbox="list" className={cn(
        'shrink-0 border-e border-border flex flex-col bg-card',
        onePane ? 'w-full' : 'w-[300px] lg:w-[340px]',
        onePane && threadOpen && 'hidden',
      )}>
        <div data-inbox="list-header" className="p-3 border-b border-border space-y-2.5">
          <div className="flex items-center gap-2">
            <Users data-inbox="list-icon" className="w-[18px] h-[18px] text-primary" />
            <h2 className="text-[15px] font-bold text-foreground">{t('inbox.colleagues') || 'Colleagues'}</h2>
            <span data-inbox="list-count" className="text-[11px] bg-primary/15 text-primary px-1.5 py-0.5 rounded-full font-semibold tabular-nums">
              {dirData ? colleagues.length : '—'}
            </span>
          </div>
          <div data-inbox="search" className="relative">
            <Search className={cn('absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground', dir === 'rtl' ? 'right-2.5' : 'left-2.5')} />
            <Input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t('inbox.searchColleagues') || 'Search colleagues...'}
              className={cn('h-9 text-[13px] bg-secondary/50 border-transparent focus:border-primary/30', dir === 'rtl' ? 'pr-8' : 'pl-8')}
              dir={dir}
            />
          </div>
        </div>

        <ToastsBelow />
        <ScrollArea data-inbox="rows" className="flex-1 [&>div>div]:!block">
          {isLoading ? (
            <div className="p-3 space-y-2" dir={dir}>
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="flex gap-3 p-2 animate-pulse">
                  <div className="w-10 h-10 rounded-full bg-secondary/60 shrink-0" />
                  <div className="flex-1 space-y-2 py-1">
                    <div className="h-3 bg-secondary/60 rounded w-2/3" />
                    <div className="h-2.5 bg-secondary/40 rounded w-1/2" />
                  </div>
                </div>
              ))}
            </div>
          ) : listFailed && !dirData ? (
            <LoadFailed title={t('inbox.colleaguesLoadFailed')} onRetry={readListAgain} />
          ) : !filtered.length && colleagues.length ? (
            <p role="status" data-inbox="list-no-match" className="px-6 py-10 text-center text-[13px] text-muted-foreground">
              {t('inbox.noColleagueMatches', { query: search.trim() })}
            </p>
          ) : !filtered.length ? (
            <div className="py-16 px-6 text-center flex flex-col items-center gap-3">
              <div data-inbox="list-empty" className="w-14 h-14 rounded-2xl bg-secondary/40 flex items-center justify-center">
                <Users className="w-7 h-7 text-muted-foreground/40" />
              </div>
              <p className="text-[13px] font-medium text-foreground">{t('inbox.noColleagues') || 'No colleagues yet'}</p>
              <p className="text-[11px] text-muted-foreground">{t('inbox.noColleaguesHint') || 'Invite teammates to your workspace to start chatting.'}</p>
            </div>
          ) : (
            filtered.map(c => {
              const active = c.user_id === peerId;
              const pState = stateOf(c.user_id);
              const lastCall = teamChatCallOf(c.last_message?.call);
              return (
                <button
                  key={c.user_id}
                  data-inbox="row"
                  data-state={active ? 'selected' : c.unread > 0 ? 'unread' : undefined}
                  onClick={() => setPeerId(c.user_id)}
                  className={cn(
                    'w-full text-start flex gap-3 px-3 py-3 border-b border-border/30 transition-colors',
                    active ? 'bg-primary/[0.07]' : c.unread > 0 ? 'bg-primary/[0.04] hover:bg-primary/[0.08]' : 'hover:bg-muted/40',
                  )}
                >
                  <div className="relative shrink-0">
                    <Avatar className="w-10 h-10">
                      <AvatarImage src={c.avatar_url ?? undefined} alt={c.full_name || c.email || ''} />
                      <OperatorAvatarFallback />
                    </Avatar>
                    <span className={cn(
                      'absolute -bottom-0.5 -end-0.5 w-3 h-3 rounded-full border-2 border-card',
                      PRESENCE_DOT_CLASS[pState],
                    )} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span dir="auto" className="text-[13px] font-semibold text-foreground truncate">
                        {c.full_name || c.email || t('inbox.unknownUser') || 'Unknown'}
                      </span>
                      {c.last_message && (
                        <bdi className="ms-auto text-[10.5px] text-muted-foreground shrink-0" dir="auto">
                          {formatRelative(c.last_message.created_at)}
                        </bdi>
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5">
                      {lastCall ? (
                        // A call's line: its icon and title, never its body.
                        <TeamCallLogPreview
                          call={lastCall}
                          viewerIsCaller={user?.id ? lastCall.caller_id === user.id : !!c.last_message?.outgoing}
                        />
                      ) : (
                        <span className="min-w-0 text-[11.5px] text-muted-foreground truncate">
                          {c.last_message?.body
                            ? <PreviewWords prefix={c.last_message.outgoing ? `${t('inbox.you') || 'You'}:` : ''}>{c.last_message.body}</PreviewWords>
                            : c.last_message
                            ? (c.last_message.outgoing ? `${t('inbox.you') || 'You'}: ` : '')
                              + (c.last_message.attachment_kind === 'image' ? (t('inbox.previewImage') || 'Photo')
                                  : c.last_message.attachment_kind === 'audio' ? (t('inbox.previewAudio') || 'Voice message')
                                  : c.last_message.attachment_kind === 'video' ? (t('inbox.previewVideo') || 'Video')
                                  : c.last_message.attachment_kind ? (t('inbox.previewFile') || 'File')
                                  : '')
                            : roleLabel(c.role)}
                        </span>
                      )}
                      {c.unread > 0 && (
                        <span className="ms-auto text-[10.5px] min-w-[18px] h-[18px] flex items-center justify-center rounded-full px-1.5 font-bold bg-primary text-primary-foreground tabular-nums">
                          {c.unread > 99 ? '99+' : c.unread}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </ScrollArea>
      </div>

      {/* ─── Thread ─── */}
      <div data-inbox="thread" className={cn('flex-1 flex flex-col bg-background min-w-0', onePane && !threadOpen ? 'hidden' : 'flex')}>
        {awaitingList ? (
          <div role="status" aria-label={t('common.loading')} className="flex-1 flex items-center justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
          </div>
        ) : !peer ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center px-6">
            <div data-inbox="list-empty" className="w-16 h-16 rounded-2xl bg-secondary/40 flex items-center justify-center">
              <MessageSquare className="w-8 h-8 text-muted-foreground/40" />
            </div>
            <p className="text-[14px] font-semibold text-foreground">{t('inbox.selectColleague') || 'Select a colleague'}</p>
            <p className="text-[12px] text-muted-foreground max-w-xs">
              {t('inbox.selectColleagueHint') || 'Private messages between operators. Visitors never see them.'}
            </p>
          </div>
        ) : (
          <>
            <div data-inbox="chat-header" className="h-14 px-3 border-b border-border flex items-center gap-3 bg-card">
              <button
                className={cn(!onePane && 'hidden', 'p-2 rounded-md hover:bg-secondary text-muted-foreground')}
                onClick={() => setPeerId(null)}
                aria-label={t('inbox.back') || 'Back'}
              >
                <ArrowLeft className={cn('w-4 h-4', dir === 'rtl' && 'rotate-180')} />
              </button>
              <div className="relative">
                <Avatar className="w-9 h-9">
                  <AvatarImage src={peer.avatar_url ?? undefined} alt={peer.full_name || ''} />
                  <OperatorAvatarFallback />
                </Avatar>
                <span className={cn(
                  'absolute -bottom-0.5 -end-0.5 w-3 h-3 rounded-full border-2 border-card',
                  PRESENCE_DOT_CLASS[stateOf(peer.user_id)],
                )} title={t(presenceHintKey(presenceLabelOf(pMap.get(peer.user_id))) as TranslationKey) || undefined} />
              </div>
              <div className="min-w-0">
                <p dir="auto" className="text-[13.5px] font-semibold text-foreground truncate">{peer.full_name || peer.email}</p>
                <p className="text-[11px] text-muted-foreground truncate">
                  {t(presenceLabelKey(presenceLabelOf(pMap.get(peer.user_id))) as TranslationKey) || (isOnline(peer.user_id) ? 'Online' : 'Offline')}
                </p>
              </div>
              {teamCall && workspace?.id && callKinds.length > 0 && (() => {
                const name = peer.full_name || t('teamCall.colleague');
                return (
                  <div className="ms-auto flex items-center gap-1" data-team-call-buttons>
                    {callKinds.map((kind) => {
                      const label = t(kind === 'video' ? 'teamCall.callVideoWith' : 'teamCall.callVoiceWith', { name });
                      return (
                        <button
                          key={kind}
                          type="button"
                          aria-label={label}
                          title={label}
                          disabled={callBusy}
                          data-team-call-button={kind}
                          onClick={() => placeTeamCall(kind)}
                          className="p-2 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40 disabled:pointer-events-none"
                        >
                          {kind === 'video' ? <Video className="w-4 h-4" /> : <Phone className="w-4 h-4" />}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
              <span className={cn(
                'text-[10.5px] px-2 py-1 rounded-full bg-secondary text-muted-foreground font-medium',
                callKinds.length === 0 && 'ms-auto',
              )}>
                {t('inbox.internalOnly') || 'Internal only'}
              </span>
            </div>

            <ToastsBelow />
            <ScrollArea className="flex-1">
              <div ref={attachRows} className="px-4 py-4 space-y-1.5 max-w-3xl mx-auto">
                {hasOlder && (
                  <div className="flex justify-center pb-3" data-inbox="load-older">
                    <button
                      type="button"
                      className="rounded-full border border-border/60 bg-card px-3 py-1 text-xs text-muted-foreground hover:bg-secondary/60 disabled:opacity-60"
                      disabled={loadingOlder}
                      onClick={() => { void loadOlder(keepScroll.prepare); }}
                    >
                      {loadingOlder ? <Loader2 className="inline h-3 w-3 animate-spin" aria-hidden /> : null}
                      <span className={loadingOlder ? 'ms-1.5' : undefined}>{t('inbox.loadOlder')}</span>
                    </button>
                  </div>
                )}
                {threadLoading && !messages.length ? (
                  <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
                ) : threadFailed && !threadData ? (
                  <LoadFailed title={t('inbox.threadLoadFailed')} onRetry={readThreadAgain} />
                ) : !messages.length ? (
                  <div className="py-14 text-center text-[12.5px] text-muted-foreground">
                    {t('inbox.emptyTeamThread') || 'No messages yet — say hello.'}
                  </div>
                ) : (
                  messages.map((m, i) => {
                    const mine = m.sender_id === user?.id;
                    const prev = messages[i - 1];
                    const grouped = prev && prev.sender_id === m.sender_id
                      && Date.parse(m.created_at) - Date.parse(prev.created_at) < 5 * 60_000;
                    const dayChanged = !prev || formatLongDate(prev.created_at) !== formatLongDate(m.created_at);
                    // A colleague call's line: on the caller's side, titled for
                    // this member; it calls back through the header's gate.
                    const call = teamChatCallOf(m.call);
                    const callerIsMe = call ? call.caller_id === user?.id : false;
                    return (
                      <div key={m.id}>
                        {dayChanged && (
                          <div className="flex items-center gap-3 my-4">
                            <div className="h-px flex-1 bg-border/60" />
                            <bdi className="text-[10.5px] text-muted-foreground">{formatLongDate(m.created_at)}</bdi>
                            <div className="h-px flex-1 bg-border/60" />
                          </div>
                        )}
                        {call ? (
                          <div className={cn('flex', callerIsMe ? 'justify-end' : 'justify-start', grouped ? 'mt-0.5' : 'mt-3')}>
                            <TeamCallLogBubble
                              call={call}
                              createdAt={m.created_at}
                              viewerIsCaller={callerIsMe}
                              callBack={callKinds.includes(call.channel)
                                ? { disabled: callBusy, onCallBack: () => placeTeamCall(call.channel) }
                                : null}
                            />
                          </div>
                        ) : (
                          <div className={cn('flex', mine ? 'justify-end' : 'justify-start', grouped ? 'mt-0.5' : 'mt-3')}>
                            <div data-inbox="bubble" data-from={mine ? 'agent' : 'contact'} className={cn(
                              'min-w-0 max-w-[75%] rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed shadow-sm',
                              mine
                                ? 'bg-primary text-primary-foreground rounded-ee-md'
                                : 'bg-card border border-border text-foreground rounded-es-md',
                            )}>
                              {/* Same media bubbles the Inbox renders — image
                                  lightbox, voice player, file card — on both
                                  sides of the thread. */}
                              {m.attachment && (
                                <div className={cn(m.body ? 'mb-1.5' : '')}>
                                  <MessageAttachmentView att={m.attachment} t={t} isAgent={mine} />
                                </div>
                              )}
                              {!!m.body && (
                                <p className="whitespace-pre-wrap break-words" dir="auto" data-latin-digits="">{m.body}</p>
                              )}
                              <div className={cn('mt-1 text-[10px] tabular-nums', mine ? 'text-primary-foreground/70 text-end' : 'text-muted-foreground')}>
                                {formatTime(m.created_at)}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </ScrollArea>

            <div data-inbox="composer" className="border-t border-border bg-card p-3">
              <div className="max-w-3xl mx-auto">
                {/* Pending attachment chip */}
                {att.status !== 'idle' && (
                  <div className="mb-2 flex items-center gap-2 rounded-lg border border-border bg-secondary/40 px-2.5 py-2">
                    <div className="w-8 h-8 rounded-md bg-background flex items-center justify-center shrink-0 text-muted-foreground">
                      {att.mimeType.startsWith('image/') ? <ImageIcon className="w-4 h-4" />
                        : att.mimeType.startsWith('audio/') ? <Mic className="w-4 h-4" />
                        : <FileText className="w-4 h-4" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div dir="auto" className="text-[12px] font-medium text-foreground truncate">{att.fileName}</div>
                      <div className="text-[10px] text-muted-foreground flex items-center gap-1.5">
                        <span>{humanSize(att.sizeBytes, locale)}</span>
                        <span className="opacity-40">•</span>
                        <span className={cn(
                          att.status === 'error' ? 'text-destructive'
                            : att.status === 'ready' ? 'text-success' : 'text-muted-foreground',
                        )}>
                          {att.status === 'uploading' && (t('inbox.attachUploading') || 'Uploading…')}
                          {att.status === 'ready' && (t('inbox.attachReady') || 'Ready to send')}
                          {att.status === 'error' && (att.error || t('inbox.attachUploadFailed') || 'Upload failed')}
                        </span>
                      </div>
                      {att.status === 'uploading' && <Progress value={att.progress} className="h-1 mt-1.5" />}
                    </div>
                    {att.status === 'error' && att.file && (
                      <button
                        onClick={composer.retryUpload}
                        className="text-[11px] font-medium text-primary hover:underline px-1.5"
                      >
                        {t('inbox.attachRetry') || 'Retry'}
                      </button>
                    )}
                    <button
                      onClick={composer.removeAttachment}
                      className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-destructive transition-colors shrink-0"
                      aria-label={t('inbox.attachRemove') || 'Remove'}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Composer bar — same geometry as the Inbox composer. */}
                <div data-inbox="composer-box" className={cn(
                  'relative flex gap-1 items-end rounded-xl border bg-background p-1.5 transition-shadow shadow-sm',
                  'border-border focus-within:border-primary/40 focus-within:ring-2 focus-within:ring-primary/15',
                )}>
                  <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain,audio/*"
                    onChange={onFilePicked}
                  />

                  {recorder.recording ? (
                    <div className="flex-1 flex items-center gap-3 px-2 py-1.5" dir="ltr">
                      <span className="w-2.5 h-2.5 rounded-full bg-destructive animate-pulse shrink-0" />
                      <span className="text-[12px] tabular-nums text-foreground">{clock(recorder.seconds)}</span>
                      <span className="text-[11.5px] text-muted-foreground truncate">
                        {t('inbox.recording') || 'Recording voice message…'}
                      </span>
                      <button
                        type="button"
                        onClick={() => recorder.cancel()}
                        className="ms-auto h-9 w-9 flex items-center justify-center rounded-lg text-muted-foreground hover:text-destructive hover:bg-secondary transition-colors"
                        title={t('inbox.cancelRecording') || 'Discard'}
                        aria-label={t('inbox.cancelRecording') || 'Discard'}
                      >
                        <Trash2 className="w-[18px] h-[18px]" />
                      </button>
                      <Button
                        onClick={() => void stopAndSendVoice()}
                        className="h-9 gap-1.5 px-3 transition-transform active:scale-95"
                      >
                        <Square className="w-3.5 h-3.5 fill-current" />
                        {t('inbox.stopRecording') || 'Stop'}
                      </Button>
                    </div>
                  ) : (
                    <>
                      <button
                        onClick={() => fileInputRef.current?.click()}
                        disabled={att.status === 'uploading'}
                        className="h-9 w-9 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors shrink-0 self-center disabled:opacity-40 disabled:cursor-not-allowed"
                        title={t('inbox.attachFile') || 'Attach file'}
                        aria-label={t('inbox.attachFile') || 'Attach file'}
                      >
                        <Paperclip className="w-[18px] h-[18px]" />
                      </button>
                      <EmojiPicker onPick={insertEmoji} />
                      {recorder.supported && (
                        <button
                          onClick={() => void recorder.start()}
                          disabled={att.status === 'uploading'}
                          className="h-9 w-9 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors shrink-0 self-center disabled:opacity-40 disabled:cursor-not-allowed"
                          title={t('inbox.recordVoice') || 'Record voice message'}
                          aria-label={t('inbox.recordVoice') || 'Record voice message'}
                        >
                          <Mic className="w-[18px] h-[18px]" />
                        </button>
                      )}
                      <textarea
                        ref={inputRef}
                        value={draft}
                        onChange={e => setDraft(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(); }
                        }}
                        rows={1}
                        dir={dir}
                        placeholder={(t('inbox.messageColleague') || 'Message {{name}}').replace('{{name}}', peer.full_name || peer.email || '')}
                        className="flex-1 min-h-[36px] max-h-32 resize-none border-0 bg-transparent text-[14px] leading-relaxed focus:outline-none px-1.5 py-1.5"
                      />
                      <Button
                        onClick={() => void submit()}
                        disabled={sendDisabled}
                        title={t('inbox.send') || 'Send'}
                        aria-label={t('inbox.send') || 'Send'}
                        className="h-9 gap-1.5 px-3 shrink-0 transition-transform active:scale-95"
                      >
                        {sending
                          ? <Loader2 className="w-4 h-4 animate-spin" />
                          : <Send className={cn('w-4 h-4', dir === 'rtl' && '-scale-x-100')} />}
                        <span className="hidden sm:inline text-[12.5px]">{t('inbox.send') || 'Send'}</span>
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </div>

          </>
        )}
      </div>
    </div>
  );
}
