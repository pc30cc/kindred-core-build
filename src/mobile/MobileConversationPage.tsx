/**
 * Native (iOS) conversation thread.
 *
 * Full-screen reader + composer for a single conversation: pinned nav bar,
 * day separators, chat bubbles with delivery ticks, attachments and a composer
 * that sits flush on the keyboard (driven by `--kb-inset`).
 *
 * Composer anatomy (mirrors iMessage/Telegram):
 *   [ attach ] [ ( mic | text field | emoji | send ) ]
 * The mic sits at the START of the field (before the placeholder) and the send
 * button at its END — so in RTL the send button lands in the left corner.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ChevronLeft,
  ChevronRight,
  Send,
  Paperclip,
  Mic,
  Smile,
  Square,
  X,
  Languages,
  CheckCircle2,
  Bot,
  Loader2,
  Check,
  CheckCheck,
  MoreHorizontal,
  User,
  RotateCcw,
  FileText,
  ClipboardList,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { useTranslation, type TranslationKey } from '@/i18n';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import {
  useConversationMessages,
  useSendMessage,
  useUpdateConversation,
  useMarkConversationSeen,
} from '@/hooks/useConversations';
import { useLinkedConversation } from '@/hooks/useLinkedConversation';
import { useComposerDraft } from '@/hooks/useComposerDraft';
import { useInboxListRealtime } from '@/hooks/useInboxListRealtime';
import { useInboxRealtime } from '@/hooks/useInboxRealtime';
import { useKeepScrollOnPrepend } from '@/hooks/useKeepScrollOnPrepend';
import { useAutoGrow } from '@/hooks/useAutoGrow';
import { useKeepThreadSeen } from '@/features/notifications/keepThreadSeen';
import { ReplyNotDelivered } from '@/features/plugins/ReplyNotDelivered';
import { isReplyUndelivered } from '@/features/plugins/replyDelivery';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { FileOnTheWay, MessageAttachmentView } from '@/components/inbox/MessageAttachmentView';
import { MessageText } from '@/components/inbox/MessageText';
import { MissingFiles } from '@/components/inbox/MissingFiles';
import { useReplyBox } from '@/components/inbox/replyBox';
import { OutgoingPreview } from '@/components/inbox/translation/OutgoingPreview';
import { ThreadTranslationBar, TranslateThreadButton } from '@/components/inbox/translation/ThreadTranslationBar';
import { useOtherTexts } from '@/components/inbox/translation/bubbleText';
import { TranslatedBubble, TranslateMessageButton } from '@/components/inbox/translation/TranslatedBubble';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { useThreadTranslation } from '@/hooks/useThreadTranslation';
import type { TakenTranslation } from '@/hooks/useOutgoingTranslation';
import type { TranslationView } from '../../shared/messageTranslation';
import type { MissingFile } from '../../shared/channels/missingFile';
import { contactDisplayName, type ContactDisplayT } from '@/lib/contact-display';
import { formatTime, formatDate } from '@/lib/date';
import { erasedMessageText, systemMessageText, type SystemMessageMeta } from '@/lib/systemMessageText';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';
import { toast } from '@/lib/toast';
import { MobileEmojiPicker } from './MobileEmojiPicker';
import { SupportRequesterCard } from '@/components/inbox/SupportRequesterCard';
import { REQUESTER_KIND, type RequesterCardMeta } from '@/components/inbox/requesterMeta';
import { MessageReactionChips } from '@/components/inbox/MessageReactions';
import type { MessageReaction } from '@/hooks/useConversations';
import { isReadByVisitor } from '@/lib/inboxSeen';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { resolveChannelKey } from '@/components/inbox/ChannelBadge';
import { REFUSED_TOAST } from '@/features/plugins/useReplyRefused';
import { FormAnswersCard } from '@/features/widgetForms/FormAnswersCard';
import { SendFormMenu } from '@/features/widgetForms/SendFormMenu';
import { formErrorWords, isFormError } from '@/features/widgetForms/words';
import { useFormSubmissions } from '@/hooks/useWidgetForms';
import type { WidgetForm } from '@/lib/widget-forms-api';
import { FORM_ANSWERS_KIND } from '../../shared/widgetForms';

/** One attachment as `MessageAttachmentView` needs it. */
interface TimelineAttachment {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: string;
}

/** The fields of a message this screen actually renders. */
interface TimelineMessage {
  id: string;
  body: string | null;
  sender_type: string;
  created_at: string;
  attachments?: TimelineAttachment[] | null;
  attachment?: TimelineAttachment | null;
  missing_files?: MissingFile[] | null;
  seen_at?: string | null;
  read_at?: string | null;
  metadata?: SystemMessageMeta | null;
  reactions?: MessageReaction[];
  translation?: TranslationView | null;
}

/** The fields of a conversation this screen actually reads. */
interface TimelineConversation {
  id: string;
  status?: string;
  contacts?: {
    id?: string | null;
    name?: string | null;
    email?: string | null;
    avatar_url?: string | null;
    visitor_code?: string | null;
    is_online?: boolean | null;
    metadata?: { os?: string | null; device?: string | null } | null;
  } | null;
  visitor_status?: string | null;
  metadata?: { ai_state?: string | null; channel?: string | null } | null;
  ai_state?: string | null;
  visitor_os?: string | null;
  visitor_device?: string | null;
  visitor_country_code?: string | null;
  visitor_country_name?: string | null;
  /** When the visitor last read it in the widget (null: never); for the read ticks. */
  visitor_last_read_at?: string | null;
}

/** What the server takes from an operator (conversationAttachments.ts); recorded voice notes are audio files. */
const ALLOWED_MIMES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'application/pdf', 'text/plain',
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav',
]);

export default function MobileConversationPage() {
  const { t, locale, dir } = useTranslation();
  const navigate = useNavigate();
  const { slug, conversationId } = useParams<{ slug: string; conversationId: string }>();
  const workspace = useCurrentWorkspace();

  // By its id, not out of a list: the AI's conversations and a colleague's are
  // in no list this phone holds.
  const { data: opened } = useLinkedConversation(workspace?.id, conversationId ?? null);
  const conversation = (opened as unknown as TimelineConversation[] | undefined)?.[0];

  // Its row follows the workspace's news (this screen has no list and no app
  // shell to do it). Deleted meanwhile: back to the list, as the desktop Inbox.
  useInboxListRealtime(workspace?.id);
  const deleted = opened?.length === 0;
  useEffect(() => {
    if (deleted) navigate(`/${slug}/inbox`, { replace: true });
  }, [deleted, navigate, slug]);

  const { data: messages, isLoading, hasOlder, loadingOlder, loadOlder, translated: threadTranslated } = useConversationMessages(conversationId);
  const sendMessage = useSendMessage();
  const updateConversation = useUpdateConversation();
  const markSeen = useMarkConversationSeen();

  // Who is answering decides the composer controls.
  //
  // Not the plan: `widget_attachments`, `widget_voice_notes` and `widget_emoji`
  // govern what VISITORS may do in the chat widget (their registry
  // definitions, and the only place the server enforces them). Operator
  // attachments also carry files to Telegram, WhatsApp and Instagram chats,
  // so gating them on a widget key hid them wherever the key is off (its
  // default) — the desktop inbox never did. One rule for both.
  //
  // `metadata.ai_state` first, then the top-level column — the same precedence
  // InboxPage reads them in. While the AI owns a thread the operator is
  // steering it, not talking to the visitor: the desktop inbox swaps the whole
  // composer for its guidance composer, and sending a file or a voice note
  // into a conversation the AI is answering would put content in front of the
  // visitor the AI knows nothing about. Nor before it is known who answers.
  const operatorAnswers =
    !!conversation && (conversation.metadata?.ai_state || conversation.ai_state) !== 'ai_managed';
  const canAttach = operatorAnswers;
  const canRecordVoice = operatorAnswers;
  const canUseEmoji = operatorAnswers;

  // contactDisplayName and MessageAttachmentView are keyed by plain strings;
  // the app's `t` is keyed by TranslationKey. This adapter bridges the two
  // without erasing either type.
  const displayT: ContactDisplayT = (key, vars) => t(key as TranslationKey, vars);

  // The reply and its one file (a pick or a voice note): the desktop inbox's
  // own composer, so both stay with this conversation, also when the operator
  // leaves it while a file uploads or a send is on its way. The preview (with
  // its own send button) lives at the bottom of the thread.
  const composer = useComposerDraft({
    box: 'inbox', workspaceId: workspace?.id, threadId: conversationId ?? null, allowedMimes: ALLOWED_MIMES,
  });
  const { text: draft, setText: setDraft, attachment, upload: uploadFile, retryUpload, removeAttachment } = composer;
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const previewFile = attachment.mimeType.startsWith('image/') ? attachment.file : null;
  useEffect(() => {
    if (!previewFile) return;
    const url = URL.createObjectURL(previewFile);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
      setPreviewUrl(null);
    };
  }, [previewFile]);
  const { takeReply, tell } = useReplyBox(composer, conversationId);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  /** Keep pinning to the newest message unless the operator scrolled up. */
  const stickToBottom = useRef(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(textRef, draft);
  const recorder = useVoiceRecorder();


  // Voice notes: surface permission/support failures instead of a dead button.
  const toggleRecording = async () => {
    if (recorder.recording) {
      const file = await recorder.stop();
      if (file) await uploadFile(file);
      return;
    }
    if (!recorder.supported) {
      toast.error(t('inbox.voiceUnsupported'));
      return;
    }
    setEmojiOpen(false);
    await recorder.start();
  };

  useEffect(() => {
    if (recorder.error) toast.error(t('inbox.micDenied'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorder.error]);

  // A visitor message arriving while the thread is on screen is read too.
  const keepSeen = useKeepThreadSeen(conversationId, markSeen.mutate);
  useInboxRealtime({ workspaceId: workspace?.id, conversationId, onMessage: keepSeen });

  // Mark the thread as read once on open.
  useEffect(() => {
    if (conversationId) markSeen.mutate(conversationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  /**
   * Jump to the newest message. Uses the scroller directly (not
   * scrollIntoView) so late-loading media can re-pin the thread reliably.
   */
  const scrollToEnd = (smooth = false) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  useEffect(() => {
    stickToBottom.current = true;
  }, [conversationId]);

  // The NEWEST message, not the count: an older page put before the rows is
  // no new message, and must not pull the reader down (keepScroll keeps
  // their place instead).
  const newestId = messages?.length ? messages[messages.length - 1]?.id : undefined;
  useEffect(() => {
    scrollToEnd();
    // A second pass after layout settles (fonts, bubbles, safe areas).
    const id = window.setTimeout(() => scrollToEnd(), 60);
    return () => window.clearTimeout(id);
  }, [newestId, attachment.status, previewUrl, emojiOpen, conversationId]);
  const keepScroll = useKeepScrollOnPrepend(scrollerRef, messages);

  /**
   * Images/videos have no height until they decode, so a thread ending with
   * media used to stop short of the last message. Observing the content box
   * re-pins the view every time it grows while the operator is at the bottom;
   * so does a view that gets shorter, as the message box grows.
   */
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stickToBottom.current) scrollToEnd();
    });
    ro.observe(content);
    if (scrollerRef.current) ro.observe(scrollerRef.current);
    return () => ro.disconnect();
  }, []);

  const handleScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  };


  const name = conversation
    ? contactDisplayName(conversation.contacts, conversation.id, displayT, conversation.visitor_country_name, locale)
    : '';

  // Translation, by the desktop inbox's rule: while it is on here, a reply is
  // seen in the visitor's language first, and only then sent.
  const plan = usePlanAccess(workspace?.id);
  const translation = useThreadTranslation({
    workspaceId: workspace?.id,
    conversationId: conversationId ?? null,
    conversation,
    messages: messages as unknown as TimelineMessage[] | undefined,
    translated: threadTranslated,
    draftKey: composer.key,
    draftText: draft,
    plan,
  });
  const { outgoing } = translation;
  const otherTexts = useOtherTexts();
  const translates = translation.gate !== 'off' && !!draft.trim() && outgoing.draftState !== 'skipped';
  const translationHolds = translates
    && (translation.gate === 'wait' || outgoing.draftState === 'translating' || outgoing.draftState === 'failed' || outgoing.taking);
  const sendLabel = !translates ? t('inbox.send')
    : t(translation.gate === 'wait' ? 'messageTranslation.preview.waiting'
      : outgoing.draftState === 'ready' ? 'messageTranslation.preview.sendTranslation' : 'messageTranslation.preview.preview');

  const handleSend = async () => {
    if (!conversationId || !workspace?.id || sendMessage.isPending || !composer.canSend || translationHolds) return;
    if (translates) {
      if (outgoing.draftState === 'none') void outgoing.preview();
      else await sendTranslated();
      return;
    }
    if (outgoing.draftState === 'skipped') outgoing.takeOriginal('draft');
    await sendDraft();
  };
  const sendTranslated = async () => {
    if (sendMessage.isPending || !composer.canSend) return;
    const translated = await outgoing.takeForSend('draft');
    if (translated) await sendDraft(translated);
  };
  const sendOriginal = async () => {
    if (sendMessage.isPending || !composer.canSend) return;
    if (outgoing.takeOriginal('draft')) await sendDraft();
  };

  /** What stands in the box, or its translation, is sent. */
  const sendDraft = async (translated?: TakenTranslation) => {
    if (!workspace?.id) return;
    const reply = takeReply({ name: name || t('inbox.visitor'), channel: conversation?.metadata?.channel }, !!translated);
    if (!reply) { translated?.putBack(); return; }
    // `mutateAsync`: heard also when the operator has left the screen. A
    // failure is `onFailed`'s to tell; the row is read again after either.
    const sent = await sendMessage
      .mutateAsync({
        ...reply,
        body: reply.body.trim(),
        ...(translated && {
          body: translated.body,
          translationId: translated.translationId,
          onFailed: (error: unknown) => { reply.onFailed(error); translated.putBack(error); },
        }),
        workspaceId: workspace.id,
      })
      .catch(() => null);
    if (sent?.attachment_unavailable) toast.error(t('inbox.attachNotSent'));
  };

  // The workspace's forms (docs/visitor-widget/P3A.md), by the desktop inbox's
  // rule: only the website's chat has them. What was answered before the chat
  // is in no message, and its visitor may be no contact yet: the menu has it.
  const website = !!conversation && resolveChannelKey(conversation.metadata) === 'widget';
  const { submissions: formAnswers, refetch: rereadFormAnswers } = useFormSubmissions(workspace?.id, website && conversationId ? { conversationId } : null);
  /** The conversation whose answers are open. */
  const [answersOf, setAnswersOf] = useState<string | null>(null);
  const formAnswersToken = messages?.filter((m) => (m.metadata as { kind?: string } | null)?.kind === FORM_ANSWERS_KIND).map((m) => m.id).join();
  useEffect(() => {
    if (website && formAnswersToken) void rereadFormAnswers();
  }, [website, formAnswersToken, rereadFormAnswers]);

  /** One of them, to the visitor. What stands in the box stays there. */
  const sendForm = async (form: WidgetForm, clientMessageId: string): Promise<boolean> => {
    if (!workspace?.id || !conversationId || sendMessage.isPending) return false;
    const to = { name: name || t('inbox.visitor'), channel: conversation?.metadata?.channel };
    return sendMessage
      .mutateAsync({
        workspaceId: workspace.id, conversationId, body: '', formId: form.id, clientMessageId,
        onFailed: (error) => {
          if (isFormError(error)) toast.error(t('widgetForms.send.failed'), { description: formErrorWords(t, error), ...REFUSED_TOAST });
          else tell(error, to, []);
        },
      })
      .then(() => true, () => false);
  };

  const insertEmoji = (emoji: string) => {
    setDraft((d) => d + emoji);
    setEmojiOpen(false);
    // Bring the keyboard straight back so typing continues naturally.
    window.setTimeout(() => textRef.current?.focus(), 0);
  };

  const BackIcon = dir === 'rtl' ? ChevronRight : ChevronLeft;
  const isResolved = conversation?.status === 'resolved' || conversation?.status === 'closed';
  const isOnline = conversation?.visitor_status === 'online' || !!conversation?.contacts?.is_online;
  const { canSend } = composer;

  const list = (messages ?? []) as unknown as TimelineMessage[];

  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-muted/40">
      {/* Nav bar — back button, then the visitor profile right beside it */}
      <header className="shrink-0 flex items-center gap-1 bg-card/90 px-1.5 pt-[env(safe-area-inset-top)] pb-1.5 shadow-[0_1px_0_0_hsl(var(--border)/0.7)] backdrop-blur-2xl">
        <button
          type="button"
          onClick={() => navigate(`/${slug}/inbox`)}
          className="shrink-0 rounded-full p-1 text-primary transition-transform active:scale-90"
          aria-label="Back"
        >
          <BackIcon className="h-[26px] w-[26px]" />
        </button>

        <button
          type="button"
          onClick={() =>
            conversation?.contacts?.id && navigate(`/${slug}/contacts/${conversation.contacts.id}`)
          }
          className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-0.5 py-0.5 text-start active:opacity-70"
        >
          <span className="relative shrink-0">
            <ContactAvatar
              name={conversation?.contacts?.name}
              email={conversation?.contacts?.email}
              avatarUrl={conversation?.contacts?.avatar_url}
              os={conversation?.visitor_os ?? conversation?.contacts?.metadata?.os}
              device={conversation?.visitor_device ?? conversation?.contacts?.metadata?.device}
              countryCode={conversation?.visitor_country_code}
              countryName={conversation?.visitor_country_name}
              size="sm"
            />
            {isOnline && (
              <span className="absolute -bottom-0.5 -end-0.5 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-card" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span dir="auto" className="block truncate text-[14px] font-semibold leading-tight text-foreground">
              {name || '…'}
            </span>
            {conversation?.contacts?.email && (
              // `plaintext` keeps the address itself LTR while the line stays
              // aligned to the reading direction (right, under the name, in fa).
              <span
                className="block truncate text-start text-[10.5px] leading-tight text-muted-foreground"
                style={{ unicodeBidi: 'plaintext' }}
              >
                {conversation.contacts.email}
              </span>
            )}
          </span>

        </button>

        <TranslateThreadButton
          key={conversationId}
          translation={translation}
          iconOnly
          className="flex h-9 w-9 shrink-0 justify-center rounded-full p-0 text-primary active:bg-muted [&>svg]:h-[20px] [&>svg]:w-[20px]"
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-primary transition-transform active:scale-90 active:bg-muted"
              aria-label="Actions"
            >
              <MoreHorizontal className="h-[22px] w-[22px]" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56 rounded-2xl">
            {conversation?.contacts?.id && (
              <DropdownMenuItem
                onClick={() => navigate(`/${slug}/contacts/${conversation.contacts.id}`)}
              >
                <User className="me-2 h-4 w-4" /> {t('nav.profile')}
              </DropdownMenuItem>
            )}
            {formAnswers.length > 0 && (
              <DropdownMenuItem onClick={() => setAnswersOf(conversationId ?? null)}>
                <ClipboardList className="me-2 h-4 w-4" /> {t('widgetForms.answers.title')}
              </DropdownMenuItem>
            )}
            {conversationId && (
              <DropdownMenuItem
                onClick={() =>
                  updateConversation.mutate({
                    id: conversationId,
                    workspace_id: workspace!.id,
                    status: isResolved ? 'open' : 'resolved',
                  })
                }
              >
                {isResolved ? (
                  <>
                    <RotateCcw className="me-2 h-4 w-4" /> {t('inbox.reopen')}
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="me-2 h-4 w-4" /> {t('inbox.resolve')}
                  </>
                )}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <ThreadTranslationBar translation={translation} className="bg-card/95" />

      {/* Messages */}
      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain"
      >
        <div ref={contentRef} className="px-3 py-4 space-y-1.5">
        {!isLoading && hasOlder && (
          <div className="flex justify-center pb-2">
            <button
              type="button"
              className="rounded-full bg-card px-3 py-1 text-[12px] text-muted-foreground shadow-sm disabled:opacity-60"
              disabled={loadingOlder}
              onClick={() => { void loadOlder(keepScroll.prepare); }}
            >
              {t('inbox.loadOlder')}
            </button>
          </div>
        )}

        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className={cn('h-14 rounded-3xl', i % 2 ? 'w-2/3 ms-auto' : 'w-1/2')} />
            ))}
          </div>
        ) : (
          list.map((m, i) => {
            const isOutbound = m.sender_type === 'agent' || m.sender_type === 'ai' || m.sender_type === 'bot';
            const prev = list[i - 1];
            const showDay =
              !prev ||
              new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();

            if (m.sender_type === 'system' && (m.metadata as { kind?: string } | null)?.kind === REQUESTER_KIND) {
              return <SupportRequesterCard key={m.id} meta={m.metadata as RequesterCardMeta} />;
            }
            if (m.sender_type === 'system') {
              return (
                <div key={m.id} className="flex justify-center py-1">
                  <p className="max-w-[85%] rounded-full bg-card px-3 py-1 text-center text-[12px] text-muted-foreground shadow-sm">
                    {/* Stored in English; rebuilt from metadata to follow the app's language. */}
                    {systemMessageText(m.metadata, displayT) ?? m.body}
                  </p>
                </div>
              );
            }

            const body = erasedMessageText(m, displayT) ?? m.body;
            const said = { ...m, body };
            const inbound = translation.inboundOf(said);
            const atts = m.attachments ?? (m.attachment ? [m.attachment] : []);
            return (
              <div key={m.id}>
                {showDay && (
                  <div className="flex justify-center py-3">
                    <span className="rounded-full bg-card px-3 py-1 text-[12px] font-medium text-muted-foreground shadow-sm">
                      {formatDate(m.created_at)}
                    </span>
                  </div>
                )}
                {/* Operator bubbles sit on the reading-direction START side
                    (right in Persian), visitor bubbles on the END side. */}
                <div className={cn('flex', isOutbound ? 'justify-start' : 'justify-end')}>
                  <div
                    className={cn(
                      'min-w-0 max-w-[82%] px-3.5 py-2 shadow-[0_1px_2px_hsl(220_40%_20%/0.08)]',
                      isOutbound
                        ? 'rounded-[20px] rounded-es-[6px] bg-primary/15 text-foreground'
                        : 'rounded-[20px] rounded-ee-[6px] bg-card text-foreground',
                    )}
                  >
                    {m.sender_type === 'ai' && (
                      <span className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-primary">
                        <Bot className="h-3.5 w-3.5" /> {t('inbox.timeline.ai')}
                      </span>
                    )}
                    {atts.length > 0 && (
                      <div className="mb-1 space-y-1">
                        {atts.map((att) => (
                          <MessageAttachmentView key={att.id} att={att} t={displayT} isAgent={isOutbound} />
                        ))}
                      </div>
                    )}
                    <FileOnTheWay metadata={m.metadata} since={m.created_at} t={displayT} />
                    <MissingFiles files={m.missing_files} t={displayT} locale={locale} dir={dir as 'ltr' | 'rtl'} />
                    {body && (
                      <TranslatedBubble message={said} inbound={inbound} both={otherTexts.both} other={otherTexts.has(m.id)} onToggle={() => otherTexts.toggle(m.id)}>
                        {(text, written, below) => (
                          <p {...written} data-latin-digits="" className={cn('whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]', below ? 'text-[13px]' : 'text-[15px]')}>
                            <MessageText text={text} />
                          </p>
                        )}
                      </TranslatedBubble>
                    )}
                    <TranslateMessageButton inbound={inbound} withText className="mt-1 text-[11px] font-medium text-primary" />
                    <span className="mt-1 flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
                      {formatTime(m.created_at)}
                      {isOutbound && !isReplyUndelivered(m.metadata) &&
                        (isReadByVisitor(m, conversation?.visitor_last_read_at) ? (
                          <CheckCheck className="h-3.5 w-3.5 text-primary" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        ))}
                    </span>
                  </div>
                </div>
                {isOutbound && <ReplyNotDelivered metadata={m.metadata} channel={conversation?.metadata?.channel} className="px-1" />}
                {/* Reactions, shown (reacting is the desktop inbox's). */}
                {m.reactions?.length ? (
                  <div className="px-1">
                    <MessageReactionChips reactions={m.reactions} canToggle={false} align={isOutbound ? 'start' : 'end'} />
                  </div>
                ) : null}
              </div>
            );
          })
        )}

        {/* Pending attachment: previewed as an outgoing bubble, uploading in
            place, with its own send button. */}
        {attachment.status !== 'idle' && (
          <div className="flex justify-start pt-1">
            <div className="relative max-w-[70%] overflow-hidden rounded-[20px] rounded-es-[6px] bg-primary/15 p-1.5 shadow-[0_1px_2px_hsl(220_40%_20%/0.08)]">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt={attachment.fileName}
                  className="max-h-56 w-full rounded-[15px] object-cover"
                />
              ) : (
                <div className="flex items-center gap-2 px-2 py-2 text-[13px]">
                  <FileText className="h-5 w-5 shrink-0 text-primary" />
                  <span dir="auto" className="min-w-0 flex-1 truncate">{attachment.fileName}</span>
                </div>
              )}

              {attachment.status === 'uploading' && (
                <div className="absolute inset-0 flex items-center justify-center bg-background/55 backdrop-blur-[2px]">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" />
                </div>
              )}

              <div className="mt-1.5 flex items-center justify-between gap-2 px-1">
                <button
                  type="button"
                  onClick={removeAttachment}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground active:scale-90"
                  aria-label="Remove attachment"
                >
                  <X className="h-4 w-4" />
                </button>
                {attachment.status === 'error' && (
                  <button
                    type="button"
                    onClick={retryUpload}
                    className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-primary active:scale-95"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t('inbox.attachRetry')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSend}
                  disabled={!canSend || sendMessage.isPending || translationHolds}
                  className={cn(
                    'flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-all active:scale-95',
                    canSend
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground',
                  )}
                >
                  <Send className="h-3.5 w-3.5 rtl:-scale-x-100" />
                  {sendLabel}
                </button>
              </div>
            </div>
          </div>
        )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* Composer + emoji panel — flush on the keyboard */}
      <div
        className="shrink-0 bg-card/95 shadow-[0_-1px_0_0_hsl(var(--border)/0.7)] backdrop-blur-2xl"
        style={{
          // The keyboard height lifts the whole bar; when the emoji panel is
          // open the keyboard is dismissed and the panel takes its place.
          marginBottom: 'var(--kb-inset, 0px)',
          paddingBottom: emojiOpen
            ? 'env(safe-area-inset-bottom)'
            : 'calc(2px + max(0px, env(safe-area-inset-bottom) - var(--kb-inset, 0px)))',
        }}
      >
        <OutgoingPreview
          translation={translation}
          disabled={sendMessage.isPending || !composer.canSend}
          // A tap leaves the on-screen keyboard as it was.
          onUsed={(byKeyboard) => { if (byKeyboard) textRef.current?.focus(); }}
          onSendTranslation={() => { void sendTranslated(); }}
          onSendOriginal={() => { void sendOriginal(); }}
          className="mx-2 mb-0 mt-2"
        />
        {recorder.recording ? (
          <div className="flex items-center gap-2 px-2 pt-1.5">
            <button
              type="button"
              onClick={() => recorder.cancel()}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground active:scale-90"
              aria-label="Cancel recording"
            >
              <X className="h-5 w-5" />
            </button>
            <div className="flex flex-1 items-center gap-2 rounded-[22px] bg-destructive/10 px-4 py-2.5 text-[15px] text-destructive">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-destructive" />
              <span className="font-medium tabular-nums">
                {String(Math.floor(recorder.seconds / 60)).padStart(2, '0')}:
                {String(recorder.seconds % 60).padStart(2, '0')}
              </span>
            </div>
            <button
              type="button"
              onClick={toggleRecording}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md active:scale-90"
              aria-label="Stop recording"
            >
              <Square className="h-4 w-4 fill-current" />
            </button>
          </div>
        ) : (
          <div className="flex items-end gap-1 px-2 pt-1.5">
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void uploadFile(file);
              }}
            />
            {canAttach && (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex h-11 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground active:scale-90"
                aria-label="Attach file"
              >
                <Paperclip className="h-[22px] w-[22px]" />
              </button>
            )}
            {/* A form goes alone: words in the box take its room. */}
            {website && operatorAnswers && conversationId && (
              <SendFormMenu
                workspaceId={workspace?.id}
                conversationId={conversationId}
                disabled={sendMessage.isPending}
                onSend={sendForm}
                className={cn('h-11 rounded-full active:scale-90 [&>svg]:h-[21px] [&>svg]:w-[21px]', draft && 'hidden')}
              />
            )}

            {/* Everything else lives INSIDE the message field. */}
            <div className="flex min-h-[44px] min-w-0 flex-1 items-end gap-0.5 rounded-[22px] bg-muted/70 px-1.5 py-1 focus-within:bg-muted">
              {canRecordVoice && (
                <button
                  type="button"
                  onClick={toggleRecording}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-transform active:scale-90"
                  aria-label="Record voice message"
                >
                  <Mic className="h-[21px] w-[21px]" />
                </button>
              )}

              <textarea
                ref={textRef}
                value={draft}
                dir={translation.gate === 'on' && draft ? 'auto' : undefined}
                onFocus={() => setEmojiOpen(false)}
                onChange={(e) => setDraft(e.target.value)}
                rows={1}
                placeholder={t('inbox.typeMessage')}
                className="max-h-32 min-h-[36px] min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-[16px] leading-tight text-foreground outline-none placeholder:truncate placeholder:text-muted-foreground"
              />

              <button
                type="button"
                onClick={() => {
                  if (!emojiOpen) textRef.current?.blur();
                  setEmojiOpen((v) => !v);
                }}
                className={cn(
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors active:scale-90',
                  emojiOpen ? 'text-primary' : 'text-muted-foreground',
                  !canUseEmoji && 'hidden',
                )}
                aria-label="Emoji"
              >
                <Smile className="h-[21px] w-[21px]" />
              </button>

              <button
                type="button"
                onClick={handleSend}
                disabled={!canSend || sendMessage.isPending || translationHolds}
                aria-label={sendLabel}
                className={cn(
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-all active:scale-90',
                  canSend
                    ? 'bg-primary text-primary-foreground shadow-md'
                    : 'bg-transparent text-muted-foreground',
                )}
              >
                {sendMessage.isPending ? (
                  <Loader2 className="h-[18px] w-[18px] animate-spin" />
                ) : translates && outgoing.draftState === 'none' ? (
                  <Languages className="h-[18px] w-[18px]" />
                ) : (
                  <Send className="h-[18px] w-[18px] rtl:-scale-x-100" />
                )}
              </button>
            </div>
          </div>
        )}

        {emojiOpen && canUseEmoji && !recorder.recording && <MobileEmojiPicker onPick={insertEmoji} />}
      </div>

      <Sheet open={!!conversationId && answersOf === conversationId && formAnswers.length > 0} onOpenChange={() => setAnswersOf(null)}>
        <SheetContent
          side="bottom" dir={dir} aria-describedby={undefined}
          // From its top: the first thing to press is a file further down.
          onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}
          className="outline-none max-h-[85dvh] overflow-y-auto rounded-t-[20px] border-0 p-4 pb-[calc(16px+env(safe-area-inset-bottom))]"
        >
          <SheetTitle className="pe-10 text-start text-[17px]">{t('widgetForms.answers.title')}</SheetTitle>
          {conversationId && <FormAnswersCard workspaceId={workspace?.id} conversationId={conversationId} className="border-0 bg-transparent p-0 pt-3 [&>h3]:hidden [&_dd]:text-[15px]/snug [&_dt]:text-[13px] [&_p]:text-[14px]/snug [&_time]:text-[12px]" />}
        </SheetContent>
      </Sheet>
    </div>
  );
}
