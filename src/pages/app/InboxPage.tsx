import { Fragment, useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { useBranding } from '@/hooks/useBranding';
import { useConversations, useConversationMessages, useSendMessage, useUpdateConversation, useDeleteAllConversations, useMarkConversationSeen, useInboxTabCounts, useInboxCounts, useMessageReaction, type InboxQueue } from '@/hooks/useConversations';
import type { MessageAttachment } from '@/hooks/useConversations';
import { useInboxRealtime } from '@/hooks/useInboxRealtime';
import { emitInvitationChanged } from '@/lib/call-invitations-events';
import { emitCallEnded } from '@/lib/call-end-events';
import { useGeoEnrichmentRealtime } from '@/hooks/useGeoEnrichmentRealtime';
import { useVisitorPresenceForConversation } from '@/hooks/useVisitorPresence';
import { conversationsApi } from '@/lib/conversations-api';
import { useQueryClient } from '@tanstack/react-query';
import { useIsGlobalAdmin } from '@/hooks/useAdmin';
import { useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { useInboxDepartments } from '@/hooks/useInboxDepartments';
import { SendFormMenu } from '@/features/widgetForms/SendFormMenu';
import { FormAnswersCard } from '@/features/widgetForms/FormAnswersCard';
import { TicketCard, TicketRowLine } from '@/features/widgetTickets/ConversationTicket';
import { ticketSearchTexts } from '@/features/widgetTickets/words';
import { FlowRunsCard, FlowSummaryRow } from '@/features/widgetFlows/FlowRuns';
import { formErrorWords, isFormError } from '@/features/widgetForms/words';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { WIDGET_COUPONS_KEY } from '../../../shared/visitorWidgetPlanKeys';
import type { SendableCoupon } from '@/features/widgetShop/api';
import { SendCouponMenu } from '@/features/widgetShop/SendCouponMenu';
import { ShopMessageNote } from '@/features/widgetShop/ShopMessageNote';
import { useSendableCoupons } from '@/features/widgetShop/useCoupons';
import { couponErrorWords, isCouponError, shopWords } from '@/features/widgetShop/words';
import type { WidgetForm } from '@/lib/widget-forms-api';
import { FLOW_SUMMARY_KIND } from '../../../shared/widgetFlows';
import { endedByVisitor } from '@/features/chatControls/endedByVisitor';
import { FORM_ANSWERS_KIND } from '../../../shared/widgetForms';
import {
  canSeeAllConversations, effectiveInboxScope, isAssignmentConflict, readStoredInboxScope, writeStoredInboxScope, type InboxScope,
} from '@/lib/inboxAccess';
import { handoffTip } from '@/lib/ai-agent/runReason';
import { departmentFilterOptions, departmentNameOf, matchesDepartmentFilter } from '@/lib/inboxDepartments';
import { DepartmentFilter } from '@/components/inbox/DepartmentFilter';
import { ClosedConversationNotice } from '@/components/inbox/ClosedConversationNotice';
import { quickStatusAction, replyNeedsReopen } from '@/lib/inboxReply';
import { CONVERSATION_STATUSES, conversationStatusLabel } from '@/lib/conversationStatus';
import { lastSeenTeamMessageId } from '@/lib/inboxSeen';
import { conversationReplyLocale } from '@/lib/inboxLanguage';
import { operatorDisplayName, previewOperatorLabel, type KnownOperator } from '@/lib/operatorName';
import { isTypingSuppressed } from '@/realtime/policySnapshot';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Phone, Trash2 } from 'lucide-react';
import { useAuth } from '@/features/auth/AuthContext';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Textarea } from '@/components/ui/textarea';
import { Progress } from '@/components/ui/progress';
import {
  Inbox, Send, CheckCircle2, Filter, MessageSquare,
  ChevronDown, ChevronUp, Search, Archive,
  UserCheck, AlertCircle, Clock, X,
  Mail, Globe, User, Eye, ChevronLeft, ChevronRight,
  Loader2, Bot, Copy, CornerUpLeft, Paperclip, RefreshCw,
  Hash, FileText, Download, ImageIcon,
  Ban, ShieldOff, Users, Languages, Play, Pause, Mic, Building2, RotateCcw,
} from 'lucide-react';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  readSendActionPref, writeSendActionPref, type PostSendAction,
} from '@/lib/send-action-pref';
import { cn } from '@/lib/utils';
import { copyText } from '@/lib/clipboard';
import { VisitorNetworkCard } from '@/features/visitors/VisitorNetworkCard';
import { contactDisplayName, isAnonymousContact } from '@/lib/contact-display';
import { localizedCountryName } from '@/lib/geo/countryLocalization';
import { toast } from '@/hooks/use-toast';
import { ConversationActionPanel } from '@/components/inbox/ConversationActionPanel';
import { AiGuidancePanel } from '@/components/inbox/AiGuidancePanel';
import { GuidanceComposer } from '@/components/inbox/GuidanceComposer';
import { ConversationActivityPanel } from '@/components/inbox/ConversationActivityPanel';
import { AiSuggestionCard } from '@/components/inbox/AiSuggestionCard';
import { OperatorAssistPanel } from '@/components/inbox/OperatorAssistPanel';
import { aiAgentApi } from '@/lib/ai-agent-api';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { SidebarCallCard } from '@/components/inbox/SidebarCallCard';
import { CannedResponsePicker, type CannedPickerHandle } from '@/components/canned-responses/CannedResponsePicker';
import { interpolate, unresolvedPlaceholders } from '@/components/canned-responses/interpolation';
import { useTrackCannedResponseUse } from '@/hooks/useCannedResponses';
import { lockedReason, useComposerDraft } from '@/hooks/useComposerDraft';
import type { CannedLocale, CannedResponse } from '@/lib/canned-responses-api';
import { useProfile } from '@/hooks/useProfile';
import { Zap } from 'lucide-react';
import { OperatorSilhouette, WorkspaceGlyph } from '@/components/ui/avatar-glyphs';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { VisitorSafetyActions } from '@/components/inbox/VisitorSafetyActions';
import { nameInitials } from '@/lib/nameInitials';
import { FileOnTheWay, MessageAttachmentView, humanSize } from '@/components/inbox/MessageAttachmentView';
import { MessageText } from '@/components/inbox/MessageText';
import { useReplyBox } from '@/components/inbox/replyBox';
import { OutgoingPreview } from '@/components/inbox/translation/OutgoingPreview';
import { ThreadTranslationBar, TranslateThreadButton } from '@/components/inbox/translation/ThreadTranslationBar';
import { shownText, useOtherTexts, type TextAttributes } from '@/components/inbox/translation/bubbleText';
import { TranslatedBubble, TranslateMessageButton } from '@/components/inbox/translation/TranslatedBubble';
import { useThreadTranslation } from '@/hooks/useThreadTranslation';
import type { TakenTranslation } from '@/hooks/useOutgoingTranslation';
import { ChannelBadge, ChannelIdentityCard, resolveChannelKey } from '@/components/inbox/ChannelBadge';
import { ChannelOffNotice, NotDeliveredLine } from '@/components/inbox/ChannelDelivery';
import { MissingFiles } from '@/components/inbox/MissingFiles';
import { missingFilesText, type MissingFile } from '../../../shared/channels/missingFile';
import { resolveClientPlatform } from '@/components/inbox/clientPlatform';
import { ContactDrawer } from '@/features/contacts/ContactDrawer';
import { ReplyNotDelivered } from '@/features/plugins/ReplyNotDelivered';
import { threadOnScreen, useKeepThreadSeen } from '@/features/notifications/keepThreadSeen';
import { PresenceBadge, PresenceDot } from '@/components/inbox/PresenceIndicator';
import { formatTime, formatLongDate, formatRelative, formatDateTime } from '@/lib/date';
import TeamChatPanel from '@/components/inbox/TeamChatPanel';
import { useColleagues } from '@/hooks/useTeamChat';
import { useWorkspaceSections } from '@/hooks/useWorkspaceSections';
import { aiQueueVisible, colleaguesQueueVisible, needsHumanQueueVisible } from '@/lib/planAccess';
import {
  setOperatorMessageSoundEnabled,
  useOperatorMessageSound,
} from '@/features/notifications/operatorMessageSound';
import { Volume2, VolumeX, Lock } from 'lucide-react';
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
import { useLinkedConversation } from '@/hooks/useLinkedConversation';
import { useLeftConversation } from '@/hooks/useLeftConversation';
import { usePhoneThreadHistory } from '@/hooks/usePhoneThreadHistory';
import { useStickToBottom } from '@/hooks/useStickToBottom';
import { useAutoGrow } from '@/hooks/useAutoGrow';
import { useKeepScrollOnPrepend } from '@/hooks/useKeepScrollOnPrepend';
import { usePanelTheme } from '@/themes/usePanelTheme';
import { isArtFamilyTheme } from '../../../shared/panelThemes';
import {
  systemMessageText, attachmentPreviewText,
  type SystemMessageMeta, type AttachmentPreviewKind,
  erasedMessageText,
} from '@/lib/systemMessageText';
import { SystemNoticeRow } from '@/components/inbox/SystemNoticeRow';
// English placeholder subjects ("New conversation", "Offline message") show
// as the localized "untitled" instead; the list is shared with the server's
// emails.
import { isBotProvider } from '../../../shared/channels/botProviders';
import { isPlaceholderSubject } from '../../../shared/conversationSubject';
import { MessageReactionChips, ReactionPickerButton } from '@/components/inbox/MessageReactions';
import { PreviewWords } from '@/components/inbox/PreviewWords';
import { ToastsBelow } from '@/components/ui/toast-place';
import { MIN_DETAILS_WIDTH, MIN_LIST_WIDTH, useInboxColumns } from '@/hooks/useInboxColumns';
import { ActiveCallWatch } from '@/features/calls/ActiveCallWatch';
import { getUnconfirmedIdentifier } from '@/features/contacts/utils';
import { matchesInboxSearch } from '@/lib/inboxSearch';
import { tagLabel } from '@/lib/conversationTags';

const API_BASE = RESOLVED_API_BASE || '';
const ALLOWED_OPERATOR_MIMES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'application/pdf', 'text/plain',
]);


// ─── Constants ───
const statusColors: Record<string, string> = {
  open: 'bg-success/15 text-success border-success/20',
  pending: 'bg-warning/15 text-warning border-warning/20',
  resolved: 'bg-info/15 text-info border-info/20',
  closed: 'bg-muted text-muted-foreground border-border',
};
const statusDots: Record<string, string> = {
  open: 'bg-success',
  pending: 'bg-warning',
  resolved: 'bg-info',
  closed: 'bg-muted-foreground',
};
const priorityColors: Record<string, string> = {
  low: 'text-muted-foreground', normal: 'text-info', high: 'text-warning', urgent: 'text-destructive',
};

type FilterStatus = 'all' | 'open' | 'pending' | 'resolved' | 'closed';

/** A conversation row as the inbox lists it (server-enriched). */
type InboxConversation = NonNullable<ReturnType<typeof useConversations>['data']>[number] & {
  needs_reply?: boolean | null;
  waiting_since?: string | null;
  ai_state?: string | null;
  is_spam?: boolean | null;
  /** Since when their visitor is blocked (visitor_blocks). */
  visitor_blocked_at?: string | null;
  /** The visitor's chosen (or routed) department; absent from older servers. */
  department_id?: string | null;
  department_name?: string | null;
  /** When the visitor last read the conversation in the widget (null: never); for "Seen". */
  visitor_last_read_at?: string | null;
};

/** The conversation metadata fields the inbox reads. */
interface ConversationMeta {
  ai_state?: string;
  ai_handoff_reason?: string;
  channel?: string;
  client_platform?: string;
  /** Why a closed conversation was closed: 'inactivity' (the timer), 'operator' or 'visitor' ("End chat"). */
  closed_reason?: string;
  [key: string]: unknown;
}

/** Copies and says so, or says that the browser did not let it. */
async function copyWithToast(text: string, copied: string, failed: string): Promise<void> {
  if (await copyText(text)) toast({ title: copied });
  else toast({ title: failed, variant: 'destructive' });
}

/** The message of a thrown error, if it has one. */
function errorText(e: unknown): string | undefined {
  return e instanceof Error ? e.message : undefined;
}

function metaOf(conv: { metadata?: unknown } | null | undefined): ConversationMeta {
  const meta = conv?.metadata;
  return meta && typeof meta === 'object' && !Array.isArray(meta) ? (meta as ConversationMeta) : {};
}

/** Display title for a conversation: contact identity first, subject second. */
function conversationTitle(
  conv: InboxConversation | null | undefined,
  t: (k: string, vars?: Record<string, string>) => string,
  locale?: string,
): string {
  return (
    (conv?.contacts
      ? contactDisplayName(conv.contacts, conv?.contact_id ?? conv?.id, t, conv?.visitor_network?.geo, locale)
      : '')
    || (isPlaceholderSubject(conv?.subject) ? '' : conv.subject)
    || t('contacts.conversationUntitled')
  );
}

type ExtraChip = 'needs_human' | 'assigned_to_me' | 'colleagues';
type SidebarTab = 'info' | 'activity';

/**
 * Renders children into the app top bar slot when available.
 * Now that the filter tabs live inside the conversation list, the slot only
 * carries a compact context summary (current view + unread count).
 * `onRoom` hears how wide the slot is.
 */
function ToolbarPortal({ children, onRoom }: { children: React.ReactNode; onRoom: (width: number) => void }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const resolve = () => {
      const el = document.getElementById('topbar-page-slot');
      setSlot((prev) => (prev === el && el && el.isConnected ? prev : el));
    };
    resolve();
    const mo = new MutationObserver(resolve);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);
  useEffect(() => {
    if (!slot || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => onRoom(slot.clientWidth));
    observer.observe(slot);
    return () => observer.disconnect();
  }, [slot, onRoom]);
  return slot && slot.isConnected ? createPortal(children, slot) : null;
}


export default function InboxPage() {
  const { t, dir, locale } = useTranslation();
  const { user } = useAuth();
  const workspace = useCurrentWorkspace();
  const { data: wsBranding } = useBranding(workspace?.id);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { slug: wsSlug } = useParams();
  const queueParam = searchParams.get('queue');
  const filterParam = searchParams.get('filter');
  const statusParam = searchParams.get('status');
  // Channel inbox (plugin channels): presentation-only narrowing of the
  // main list to conversations that arrived through one channel.
  const channelParam = searchParams.get('channel');
  // Department filter (`<id>` or `none`), the same kind of narrowing.
  const departmentParam = searchParams.get('department');


  // queue param is constrained to the real queues. Any other value (incl.
  // the legacy `needs_human`) collapses to Main Inbox; the legacy URL is
  // rewritten by the effect below into `?filter=needs_human`.
  const rawQueue: InboxQueue =
    queueParam === 'automated' ? 'automated'
      : queueParam === 'spam' ? 'spam'
      : 'main';


  const filter: FilterStatus =
    statusParam === 'open' || statusParam === 'pending' ||
    statusParam === 'resolved' || statusParam === 'closed' ||
    statusParam === 'all'
      ? statusParam
      : 'open';
  // The Inbox tab strip follows exactly the rules of the sidebar's inbox links
  // (src/lib/planAccess.ts). While the plan snapshot is unknown the gated tabs
  // stay hidden (placeholders show), so a plan-locked tab never flashes in.
  const sections = useWorkspaceSections();
  const entsReady = sections.ready;
  const { data: inboxCounts } = useInboxCounts(workspace?.id);
  const aiTabAllowed = aiQueueVisible(sections, inboxCounts?.automated ?? 0);
  const needsHumanTabAllowed = needsHumanQueueVisible(sections.plan);
  const colleaguesTabAllowed = colleaguesQueueVisible(sections.plan);
  // AI drafting for the operator is a plan feature the server enforces.
  const operatorAssistAllowed = sections.plan.feature('ai_operator_assist');
  // The contact profile is part of the Contacts section (its API refuses
  // without the plan's `contacts` module).
  const contactsInPlan = sections.visible('contacts');
  const queue: InboxQueue = rawQueue === 'automated' && !aiTabAllowed ? 'main' : rawQueue;
  const isQueueMode = queue !== 'main';



  const rawExtraChip: ExtraChip | null =
    filterParam === 'needs_human' ? 'needs_human'
      : filterParam === 'assigned_to_me' ? 'assigned_to_me'
      : filterParam === 'colleagues' ? 'colleagues'
      : null;
  const extraChip: ExtraChip | null =
    (rawExtraChip === 'needs_human' && !needsHumanTabAllowed) ||
    (rawExtraChip === 'colleagues' && !colleaguesTabAllowed)
      ? null
      : rawExtraChip;


  // Legacy URL redirect: /inbox?queue=needs_human → /inbox?filter=needs_human.
  useEffect(() => {
    if (queueParam !== 'needs_human') return;
    const next = new URLSearchParams(searchParams);
    next.delete('queue');
    next.set('filter', 'needs_human');
    setSearchParams(next, { replace: true });
  }, [queueParam, searchParams, setSearchParams]);

  // The conversation a link opened. It is read by its id and stays open
  // though the list does not hold it, until the list does or another
  // conversation, tab, filter or scope is chosen.
  const [linkedId, setLinkedId] = useState<string | null>(null);

  // The state of the page's history entry (usePhoneThreadHistory, below).
  const entryState = useRef<{ current: unknown } | null>(null);
  const updateUrl = useCallback((updates: Record<string, string | null>) => {
    setLinkedId(null);
    // Always derive from the latest URL. Portal-hosted tab clicks can happen
    // between location renders; closing over searchParams could otherwise
    // restore a stale filter and make the next tab appear unresponsive.
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const [k, v] of Object.entries(updates)) {
        if (v === null || v === '') next.delete(k);
        else next.set(k, v);
      }
      return next;
    }, { replace: true, state: entryState.current?.current });
  }, [setSearchParams]);

  const setFilter = useCallback((s: FilterStatus) => {
    // Status tabs and special tabs are peers in the UI, not cumulative
    // filters. Leaving `filter=needs_human` behind made every later status
    // tab continue to query only handoff conversations.
    updateUrl({ status: s === 'open' ? null : s, filter: null, queue: null });
  }, [updateUrl]);
  const setExtraChip = useCallback((c: ExtraChip | null) => {
    // Special tabs start from the main/open inbox and are mutually exclusive
    // with the status tabs, so one click always has one deterministic query.
    updateUrl({ filter: c, status: null, queue: null });
  }, [updateUrl]);
  // AI tab — the Automated queue is a peer of the status tabs now that the
  // tab strip lives inside the conversation list.
  const setQueueTab = useCallback((q: 'automated' | 'spam' | null) => {
    updateUrl({ queue: q, filter: null, status: q ? 'all' : null });
  }, [updateUrl]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Assignment scope. Everyone (owners included) defaults to 'mine' so a
  // conversation transferred to another operator leaves this Inbox.
  // Supervisors (owner, admin, team lead — the roles the server allows) can
  // flip to the full workspace view at any time: the night the team has gone
  // home with chats still in their names is exactly when it is needed. The
  // choice is kept on this device; the alerts follow it (inboxAccess.ts).
  const { data: wsRole } = useWorkspaceRole(workspace?.id);
  const canSwitchScope = canSeeAllConversations(wsRole);
  const [inboxScope, setInboxScope] = useState<InboxScope>(() => readStoredInboxScope());
  const chooseInboxScope = useCallback((next: InboxScope) => {
    setLinkedId(null);
    setInboxScope(next);
    writeStoredInboxScope(next);
  }, []);
  const scope: InboxScope = effectiveInboxScope(wsRole, inboxScope);
  // The reply being written, with its file: each conversation has its own.
  const composer = useComposerDraft({
    box: 'inbox', workspaceId: workspace?.id, threadId: selectedId, allowedMimes: ALLOWED_OPERATOR_MIMES,
  });
  const { text: message, setText: setMessage, attachment: att, removeAttachment, retryUpload } = composer;
  const [search, setSearch] = useState('');
  const isArt = isArtFamilyTheme(usePanelTheme().theme);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('info');
  const [showMobileList, setShowMobileList] = useState(true);

  // Resizable conversation list width (desktop only)
  const tabsRowRef = useRef<HTMLDivElement | null>(null);
  const hasSavedListWidth = typeof window !== 'undefined' && Number(localStorage.getItem('inbox.listWidth')) >= 260;
  const [listWidth, setListWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('inbox.listWidth'));
    return saved >= 260 && saved <= 640 ? saved : 410;
  });
  // Resizable right details panel (desktop only)
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('inbox.sidebarWidth'));
    return saved >= 240 && saved <= 600 ? saved : 300;
  });
  const {
    wide, sideBySide, listWidth: listShown, maxListWidth, detailsBeside, maxDetailsWidth, onePane, pageRef, fromStart,
  } = useInboxColumns({ listWidth, detailsWidth: sidebarWidth, art: isArt });
  // Beside the thread the details stay as the person left them (open at
  // first). As a drawer they cover the thread, so they wait to be asked for.
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const showSidebar = detailsBeside ? detailsOpen : drawerOpen;
  const setShowSidebar = detailsBeside ? setDetailsOpen : setDrawerOpen;
  const wereBeside = useRef<boolean | null>(null);
  useEffect(() => {
    if (onePane === undefined) return;
    if (wereBeside.current !== null && wereBeside.current !== detailsBeside) setDrawerOpen(false);
    wereBeside.current = detailsBeside;
  }, [onePane, detailsBeside]);
  // Default width = just a few pixels past the last top tab ("همکاران").
  useLayoutEffect(() => {
    if (hasSavedListWidth) return;
    const el = tabsRowRef.current;
    if (!el) return;
    const fit = Math.round(el.scrollWidth) + 10;
    setListWidth(Math.min(640, Math.max(260, fit)));
  }, [hasSavedListWidth]);
  const [topBarRoom, setTopBarRoom] = useState(0);
  const [isResizing, setIsResizing] = useState(false);

  useEffect(() => {
    if (!isResizing) return;
    const isRtl = document.documentElement.dir === 'rtl';
    const onMove = (e: MouseEvent) => {
      setListWidth(Math.min(maxListWidth, Math.max(MIN_LIST_WIDTH, Math.round(fromStart(e.clientX, isRtl)))));
    };
    const onUp = () => setIsResizing(false);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isResizing, maxListWidth, fromStart]);
  useEffect(() => {
    localStorage.setItem('inbox.listWidth', String(listWidth));
  }, [listWidth]);
  // On the small layout the thread covers the list: Back closes it.
  const { linkState, keepState } = usePhoneThreadHistory({
    phone: onePane,
    threadId: selectedId && !showMobileList && extraChip !== 'colleagues' ? selectedId : null,
    onOpen: useCallback((id: string) => { setSelectedId(id); setLinkedId(id); setShowMobileList(false); }, []),
    onClose: useCallback(() => { setSelectedId(null); setShowMobileList(true); setDrawerOpen(false); }, []),
  });
  entryState.current = keepState;

  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const sidebarResizeStartRef = useRef({ pointerX: 0, width: 300 });
  useEffect(() => {
    if (!isResizingSidebar) return;
    const isRtl = dir === 'rtl';
    const onMove = (e: PointerEvent) => {
      const delta = e.clientX - sidebarResizeStartRef.current.pointerX;
      const nextWidth = sidebarResizeStartRef.current.width + (isRtl ? delta : -delta);
      setSidebarWidth(Math.min(maxDetailsWidth, Math.max(MIN_DETAILS_WIDTH, nextWidth)));
    };
    const onUp = () => setIsResizingSidebar(false);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dir, isResizingSidebar, maxDetailsWidth]);
  useEffect(() => {
    localStorage.setItem('inbox.sidebarWidth', String(sidebarWidth));
  }, [sidebarWidth]);


  // The conversation of the operator's call. Its card is in the details; while
  // they are closed the call goes on in its own window.
  const [activeCallConversationId, setActiveCallConversationId] = useState<string | null>(null);
  const callConversation = useRef<string | null>(null);
  const callChanged = useCallback((id: string | null) => { callConversation.current = id; setActiveCallConversationId(id); }, []);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContentRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const selectedSnapshotRef = useRef<InboxConversation | null>(null);
  const pendingScrollConvRef = useRef<string | null>(null);

  // Deep link: /inbox?c=<conversationId> — open that conversation directly
  // (e.g. coming from the contact detail page). Without a status of its own
  // the "all" filter is taken, so the list shows it when it is in this queue
  // and scope.
  const deepLinkConvId = searchParams.get('c');
  useEffect(() => {
    if (!deepLinkConvId) return;
    setSelectedId(deepLinkConvId);
    setLinkedId(deepLinkConvId);
    setShowMobileList(false);
    // The call's window sends back here to its card, which the details hold.
    if (callConversation.current === deepLinkConvId) { setDetailsOpen(true); setDrawerOpen(true); }
    // A cached "every status" list may predate the conversation.
    if (workspace?.id) {
      void qc.invalidateQueries({ queryKey: ['conversations', workspace.id], predicate: (q) => q.queryKey[3] === undefined });
    }
    pendingScrollConvRef.current = deepLinkConvId;
    const next = new URLSearchParams(searchParams);
    next.delete('c');
    // A link that names its box keeps it.
    if (!next.has('status')) next.set('status', 'all');
    // Nor may a department filter hide it.
    next.delete('department');
    setSearchParams(next, { replace: true, state: linkState(deepLinkConvId) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkConvId]);

  const {
    data: listedConversations,
    isLoading: isLoadingConvos,
    isPlaceholderData: isStaleConvos,
    isFetching: isFetchingConvos,
    isError: listFailed,
    refetch: readListAgain,
    hasOlder: listHasOlder,
    loadingOlder: listLoadingOlder,
    loadOlder: loadOlderConversations,
  } = useConversations(
    workspace?.id,
    filter === 'all' ? undefined : filter === 'resolved' ? 'resolved,closed' : filter,
    queue,
    queue === 'main'
      ? {
          needsHuman: extraChip === 'needs_human',
          assignedToMe: extraChip === 'assigned_to_me' ? (user?.id ?? null) : null,
          scope,
        }
      : { scope },
  );
  const conversations = listedConversations as InboxConversation[] | undefined;
  const linkHeld = !!linkedId && linkedId === selectedId;
  const { data: linkedRows, isPending: isLinkPending } = useLinkedConversation(workspace?.id, linkHeld ? linkedId : null);
  const rawSelected = conversations?.find((c) => c.id === selectedId)
    ?? (linkHeld ? (linkedRows as InboxConversation[] | undefined)?.[0] : undefined);
  // A chat locked by the plan's retention (phase 4) is never read: the server
  // answers 403 conversation_locked, and the thread shows the locked panel.
  const selectedLocked = !!rawSelected?.locked_by_retention;
  const {
    data: rawMessages,
    hasOlder: threadHasOlder,
    loadingOlder: threadLoadingOlder,
    loadOlder: loadOlderMessages,
    isError: threadFailed,
    refetch: readThreadAgain,
    channelOff,
    translated: threadTranslated,
  } = useConversationMessages(selectedLocked ? undefined : (selectedId ?? undefined));
  // Reacting to a visitor's message (the server marks which: `can_react`).
  const react = useMessageReaction(selectedId ?? undefined, workspace?.id, () => {
    toast({ title: t('inbox.reactionFailed'), variant: 'destructive' });
  });
  const sendMessage = useSendMessage();
  const updateConv = useUpdateConversation();
  // A conversation's status, priority or tags. The row shows the change at
  // once and goes back when it was refused: the operator is told, since they
  // may be in another chat by then (hence mutateAsync, heard for every call).
  const changeConversation = (change: Omit<Parameters<typeof updateConv.mutateAsync>[0], 'workspace_id'>) => {
    if (!workspace?.id) return;
    if (change.status) movedByMe(change.id);
    updateConv.mutateAsync({ ...change, workspace_id: workspace.id }).catch((err: unknown) => {
      toast({ title: t('inbox.actionFailed'), description: lockedReason(t, err), variant: 'destructive' });
    });
  };
  const deleteAll = useDeleteAllConversations();
  const markSeen = useMarkConversationSeen();
  const { data: isGlobalAdmin } = useIsGlobalAdmin();

  // The team as the Inbox names its members (src/lib/operatorName.ts):
  // colleagues from the directory, and the reader.
  const { data: profile } = useProfile();
  const { data: colleagueDir } = useColleagues(workspace?.id);
  const operatorById = useMemo(() => {
    const map = new Map<string, KnownOperator>();
    for (const c of colleagueDir?.colleagues ?? []) map.set(c.user_id, { full_name: c.full_name, email: c.email });
    if (user?.id) map.set(user.id, { full_name: profile?.full_name ?? null, email: profile?.email ?? user.email ?? null });
    return map;
  }, [colleagueDir, user?.id, user?.email, profile?.full_name, profile?.email]);
  const { movedByMe, left: conversationLeft, notFound: linkNotFound } = useLeftConversation({
    workspaceId: workspace?.id,
    viewerId: user?.id,
    nameOf: useCallback((id: string) => operatorDisplayName({ known: operatorById.get(id) }, t), [operatorById, t]),
  });

  // Phase 7 — Mark conversation as seen the moment an operator selects it.
  // Honest semantics: this only fires on real user selection, never on
  // background fetch, hover, list render, assignment, or preload.
  useEffect(() => {
    if (!selectedId) return;
    markSeen.mutate(selectedId);
    // We intentionally depend only on selectedId so re-renders triggered by
    // unrelated state (filters, search, sidebar) do NOT re-fire the seen
    // event. Re-firing is harmless (monotonic update returns 0 affected
    // rows after the first call) but we still avoid the wasted RPC.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);
  // A visitor message arriving while the operator reads the thread is read
  // too (or once they come back to the tab), so the Inbox badge never counts
  // the chat on their screen. Only while it is on screen (threadOnScreen):
  // under the Colleagues view, or behind the list on a phone, it stays unread.
  const onScreen = threadOnScreen({ selectedId, view: extraChip, isDesktop: sideBySide, showList: showMobileList });
  const { takeReply, takeSuggestion, tell } = useReplyBox(composer, selectedId, onScreen);
  const keepSeen = useKeepThreadSeen(onScreen ? selectedId : null, markSeen.mutate);
  // The same thread back on screen: what arrived meanwhile is read once (a
  // new selection is marked by the effect above).
  const seenView = useRef({ id: selectedId, on: onScreen });
  useEffect(() => {
    const prev = seenView.current;
    seenView.current = { id: selectedId, on: onScreen };
    if (selectedId && onScreen && !prev.on && prev.id === selectedId) {
      markSeen.mutate(selectedId);
      // And read again once: without realtime (polling) nothing else
      // refreshes the thread while it was off screen (the mark no longer
      // re-reads it).
      void qc.invalidateQueries({ queryKey: ['messages', selectedId] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, onScreen]);

  // Wire inbox to the active realtime provider (Centrifugo / Supabase / polling).
  // - On `message` push: refetch the message list (visitor replies appear live).
  // - On `typing` push from the visitor: flash a transient "typing…" indicator.
  const qc = useQueryClient();
  const [visitorTypingUntil, setVisitorTypingUntil] = useState(0);
  const visitorTypingActive = visitorTypingUntil > Date.now();

  // Tick re-renders so the typing indicator auto-hides without an extra event.
  useEffect(() => {
    if (!visitorTypingActive) return;
    const t = setTimeout(() => setVisitorTypingUntil(0), Math.max(250, visitorTypingUntil - Date.now()));
    return () => clearTimeout(t);
  }, [visitorTypingUntil, visitorTypingActive]);

  useInboxRealtime({
    workspaceId: workspace?.id,
    conversationId: selectedId ?? undefined,
    onMessage: keepSeen,
    // useInboxRealtime re-reads this thread's messages and its list row.
    // The queue and tab counters count conversations by status and AI state,
    // which a message on an open thread does not change; the status and AI
    // events that do change them refresh the counters in useInboxListRealtime.
    onTyping: (payload) => {
      // Only react to visitor typing (ignore agent self-echo just in case).
      const actor = (payload as { actor?: string })?.actor;
      if (actor && actor !== 'visitor') return;
      // Show indicator for ~3.5s; subsequent events extend the window.
      setVisitorTypingUntil(Date.now() + 3500);
    },
    // Phase 5 — this conversation's operator-side events (heard on the
    // workspace inbox channel, see useInboxRealtime). Refresh notes/timeline
    // caches so the open thread reflects new notes, status/priority/
    // assignment/tag changes immediately.
    onEvent: (payload) => {
      const kind = (payload as { kind?: string })?.kind;
      const convId = (payload as { conversation_id?: string })?.conversation_id;
      if (!kind || !convId) return;
      // Phase 9 — forward invitation lifecycle events to OperatorCallPanel
      // so the operator's panel updates instantly without waiting for its
      // 4s/15s polling tick. Polling remains a safety net.
      if (kind === 'call_invitation_changed') {
        const p = payload as Record<string, unknown>;
        emitInvitationChanged({
          workspace_id: String(p.workspace_id ?? workspace?.id ?? ''),
          conversation_id: String(p.conversation_id ?? convId),
          invitation_id: String(p.invitation_id ?? ''),
          status: (p.status as 'pending' | 'joined' | 'expired' | 'cancelled' | 'declined') ?? 'pending',
          channel: (p.channel as 'audio' | 'video') ?? 'audio',
          expires_at: (p.expires_at as string | null) ?? null,
        });
        // also refresh timeline so the lifecycle row appears immediately
        qc.invalidateQueries({ queryKey: ['conversation-timeline', convId, workspace?.id] });
        return;
      }
      // Pass A — server fan-out of call:ended events. Forwards to the
      // OperatorCallProvider so the floating window collapses to its
      // terminal state with a duration the moment either side ends the
      // call (visitor hangup, operator hangup, room webhook, …).
      if (kind === 'call:ended') {
        const p = payload as Record<string, unknown>;
        emitCallEnded({
          workspace_id: String(p.workspace_id ?? workspace?.id ?? ''),
          conversation_id: String(p.conversation_id ?? convId),
          call_session_id: String(p.call_session_id ?? ''),
          ended_by: (p.ended_by as 'operator' | 'visitor' | 'system') ?? 'system',
          reason: (p.reason as 'operator_ended' | 'visitor_ended' | 'system_ended' | 'failed') ?? 'system_ended',
          duration_seconds: typeof p.duration_seconds === 'number' ? p.duration_seconds : 0,
          ended_at: String(p.ended_at ?? new Date().toISOString()),
        });
        qc.invalidateQueries({ queryKey: ['conversation-timeline', convId, workspace?.id] });
        return;
      }
      if (kind === 'note_added' || kind === 'note_deleted') {
        qc.invalidateQueries({ queryKey: ['conversation-notes', convId, workspace?.id] });
        qc.invalidateQueries({ queryKey: ['conversation-timeline', convId, workspace?.id] });
        return;
      }
      if (
        kind === 'conversation_updated' ||
        kind === 'conversation_resolved' ||
        kind === 'conversation_reopened' ||
        kind === 'timeline_event'
      ) {
        qc.invalidateQueries({ queryKey: ['conversation-timeline', convId, workspace?.id] });
        // The list-level patch is handled by useInboxListRealtime below.
      }
    },
  });

  // The operator-only inbox-list channel (live list patches), the chime,
  // the banners and "assigned to you" are the app shell's
  // (useOperatorInboxAlerts in AppLayout), so they work on every page.
  // Refresh IP/geo once async enrichment lands (reuses the visitors channel).
  useGeoEnrichmentRealtime(workspace?.id);

  // Header mute toggle (per-device).
  const { on: soundOn, paused: soundPaused } = useOperatorMessageSound();

  // Visitor presence (online/idle/offline + current page) — polling-safe via 10s refetch.
  const { data: presence } = useVisitorPresenceForConversation(workspace?.id, selectedId ?? undefined);

  const typedEmail = rawSelected?.contacts ? getUnconfirmedIdentifier(rawSelected.contacts, 'email') : null;
  const typedPhone = rawSelected?.contacts ? getUnconfirmedIdentifier(rawSelected.contacts, 'phone') : null;
  const presenceMark = presence && presence.status !== 'unknown' ? (
    <span data-inbox="presence" className="absolute -bottom-0.5 -end-0.5 rounded-full bg-card p-[1.5px] shadow-sm">
      <PresenceDot state={presence.status as 'online' | 'idle' | 'offline'} size={12} />
    </span>
  ) : null;

  // A take-over that did not go through. 409 (`already_assigned`): routing
  // or a colleague assigned the conversation first — said as such, and the
  // lists are read again to show who has it.
  const takeOverFailed = useCallback((err: unknown) => {
    const conflict = isAssignmentConflict(err);
    toast({
      title: t('inbox.takeOverFailed') || 'Take-over failed',
      description: conflict ? t('inbox.assignmentChanged') : (errorText(err) || '—'),
      variant: 'destructive',
    });
    if (conflict && workspace?.id) {
      void qc.invalidateQueries({ queryKey: ['conversations', workspace.id] });
      void qc.invalidateQueries({ queryKey: ['inbox-counts', workspace.id] });
      void qc.invalidateQueries({ queryKey: ['inbox-tab-counts', workspace.id] });
    }
  }, [t, workspace?.id, qc]);

  const handleDeleteAll = async () => {
    if (!workspace?.id) return;
    try {
      const res = await deleteAll.mutateAsync(workspace.id);
      setSelectedId(null);
      toast({
        title: t('inbox.deleteAllDone', { count: res.deleted }),
      });
    } catch (e) {
      toast({
        title: t('inbox.deleteAllFailed'),
        description: errorText(e) || undefined,
        variant: 'destructive',
      });
    }
  };

  if (rawSelected) selectedSnapshotRef.current = rawSelected;
  const selected = rawSelected ?? (
    selectedId && activeCallConversationId === selectedId && selectedSnapshotRef.current?.id === selectedId
      ? selectedSnapshotRef.current
      : undefined
  );

  // "Seen": the newest team message the visitor has read (I-03), from the
  // conversation's visitor_last_read_at, kept live by `visitor_read` events.
  const visitorLastReadAt = (selected as InboxConversation | undefined)?.visitor_last_read_at ?? null;
  const seenMessageId = useMemo(
    () => lastSeenTeamMessageId(rawMessages, visitorLastReadAt),
    [rawMessages, visitorLastReadAt],
  );

  /* Human Guidance UX — guidance surfaces (composer mode switch + sidebar
     viewer) exist only while the AI still owns the conversation. */
  /** Where its messages come from (`widget` when nothing says otherwise). */
  const selectedChannel = resolveChannelKey(selected?.metadata);
  // What "Send a discount code" offers in a chat of the website; asked for only with the plan.
  const couponsPlanned = usePlanAccess(workspace?.id).feature(WIDGET_COUPONS_KEY);
  const { data: sendableCoupons, refetch: rereadSendableCoupons } = useSendableCoupons(workspace?.id, couponsPlanned && selectedChannel === 'widget');
  const aiManagedConversation = metaOf(selected).ai_state === 'ai_managed';
  const customer = { name: conversationTitle(selected, t, locale), channel: metaOf(selected).channel };



  const [contactDrawerId, setContactDrawerId] = useState<string | null>(null);
  // A contact over the plan's limit (D4) has no page to open.
  const contactLocked = !!selected?.contacts?.locked;
  const openContactProfile = useCallback(() => {
    const cid = selected?.contact_id;
    if (!cid || !contactsInPlan || selected?.contacts?.locked) return;
    setContactDrawerId(cid);
  }, [selected, contactsInPlan]);

  // Selection safety — when the active conversation drops out of the
  // current queue/filter (AI handoff, takeover, spam toggle, platform AI
  // disabled repair, filter change), clear the selection on desktop and
  // return to the list on mobile. We keep selection if the conversation
  // is in an active call (handled by the snapshot fallback above), or was
  // opened by a link and is still being read, or lives in another list.
  // One that left the very list it was open in was moved by somebody: the
  // operator is told, unless it was their own doing (useLeftConversation).
  const listView = JSON.stringify([workspace?.id, queue, filter, extraChip, scope]);
  const heldIn = useRef<{ id: string; view: string; by: string | null } | null>(null);
  const draftKept = !!message.trim() || att.status !== 'idle';
  useEffect(() => {
    if (linkedId && linkedId !== selectedId) setLinkedId(null);
    if (!selectedId) return;
    if (!conversations) return; // still loading
    // Another tab's rows shown while this one loads say nothing about it.
    if (isStaleConvos) return;
    const listed = conversations.find(c => c.id === selectedId);
    // In a list read since the link: from here on it is a row like any other.
    if (listed && linkedId && !isFetchingConvos) setLinkedId(null);
    if (listed) {
      // `by` is who had it when it was opened: its row may already show the next one.
      if (heldIn.current?.id !== selectedId || heldIn.current.view !== listView) {
        heldIn.current = { id: selectedId, view: listView, by: listed.assigned_to ?? null };
      }
      return;
    }
    if (linkHeld && (isLinkPending || linkedRows?.length)) return;
    if (activeCallConversationId === selectedId) return;
    if (linkHeld && linkedRows) linkNotFound();
    else if (heldIn.current?.id === selectedId && heldIn.current.view === listView) void conversationLeft(selectedId, heldIn.current.by, draftKept);
    heldIn.current = null;
    setSelectedId(null);
    setShowMobileList(true);
  }, [conversations, isStaleConvos, isFetchingConvos, selectedId, activeCallConversationId, linkedId, linkHeld, isLinkPending, linkedRows, listView, draftKept, conversationLeft, linkNotFound]);

  // Deep-link scroll: once the target conversation is rendered in the list,
  // bring it into view (centered) so the operator lands right on it.
  useEffect(() => {
    const target = pendingScrollConvRef.current;
    if (!target || !conversations) return;
    if (!conversations.some(c => c.id === target)) return;
    const raf = requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-conv-id="${target}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // Drawn or not (a search may hide it), its queue is found.
      pendingScrollConvRef.current = null;
    });
    return () => cancelAnimationFrame(raf);
  }, [conversations, selectedId]);

  // Keep the thread pinned to its newest message. Opening a conversation
  // jumps; a message arriving while you are already at the bottom glides;
  // a late-loading image re-pins instead of pushing the newest message out
  // of view. See useStickToBottom for why the old one-line version was not
  // enough.
  // The revision is the NEWEST message: an older page put before the rows
  // is no new message (useKeepScrollOnPrepend keeps the reader's place).
  const newestMessage = rawMessages?.[rawMessages.length - 1];
  /** Changes with every form the visitor fills in, so its card is read again. */
  const formAnswersToken = rawMessages?.filter((m) => metaOf(m).kind === FORM_ANSWERS_KIND).map((m) => m.id).join();
  /** While the thread has a guided flow, with every message: the visitor may have gone on in it. */
  const flowRunsToken = rawMessages?.some((m) => metaOf(m).kind === FLOW_SUMMARY_KIND) ? newestMessage?.id : undefined;
  useStickToBottom(messagesContainerRef, messagesContentRef, {
    conversationKey: selectedId,
    revision: newestMessage?.id,
    own: !!user && newestMessage?.sender_type === 'agent' && newestMessage.sender_id === user.id,
  });
  const keepScroll = useKeepScrollOnPrepend(messagesContainerRef, rawMessages);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const onFilePicked: React.ChangeEventHandler<HTMLInputElement> = (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file later
    if (file) void composer.upload(file);
  };

  // Phase 1 — operator typing emit (throttled to ≤1 publish per 2s while typing).
  // Declared early so the canned-responses onMessageChange can reference it.
  const lastTypingSentRef = useRef(0);
  const emitTyping = useCallback(() => {
    if (!workspace?.id || !selectedId) return;
    // Phase 6C — drop client-side typing when the effective policy says so.
    // Server-side suppression remains the backstop; this just avoids
    // wasting a round-trip when we know it'll be suppressed.
    if (isTypingSuppressed()) return;
    const now = Date.now();
    if (now - lastTypingSentRef.current < 2000) return;
    lastTypingSentRef.current = now;
    conversationsApi.sendTyping({
      workspace_id: workspace.id,
      conversation_id: selectedId,
    });
  }, [workspace?.id, selectedId]);

  // ─── Phase 6 — Canned responses integration ───
  // Locale used to rank: profile preferred locale → UI locale → 'en'.
  const operatorLocale: CannedLocale = useMemo(() => {
    const candidates = [profile?.preferred_locale, (typeof window !== 'undefined' ? localStorage.getItem('app-locale') : null)];
    for (const c of candidates) {
      if (c === 'en' || c === 'fa' || c === 'tr') return c;
    }
    return 'en';
  }, [profile?.preferred_locale]);
  // Canned responses rank by the language this conversation is answered in
  // (the visitor's, else the widget's), not the operator's panel (I-14).
  const replyLocale: CannedLocale = useMemo(() => conversationReplyLocale({
    visitorTexts: (rawMessages ?? [])
      .filter((m) => m.sender_type === 'contact' && !erasedMessageText(m, t))
      .map((m) => m.body)
      .reverse(),
    widgetLocale: workspace?.widget_locale,
    workspaceLocale: workspace?.default_locale,
    operatorLocale,
  }), [t, rawMessages, workspace?.widget_locale, workspace?.default_locale, operatorLocale]);

  const trackUseMut = useTrackCannedResponseUse(workspace?.id);

  // Picker state.
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null);
  useAutoGrow(messageInputRef, message);
  const pickerRef = useRef<CannedPickerHandle | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSlash, setPickerSlash] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  // Anchor index (in message) of the leading '/' for slash mode.
  const slashAnchorRef = useRef<number | null>(null);

  // Pending tracked rows: snippet of inserted body → row id.
  // We only fire track-use on real send AND only if the inserted snippet is
  // still present in the final message body (operator may have deleted it).
  // Each waits with the draft of the conversation it was inserted in.
  const pendingTrackRef = useRef<{ conversationId: string | null; id: string; snippet: string }[]>([]);

  const closePicker = useCallback(() => {
    setPickerOpen(false);
    setPickerSlash(false);
    setPickerQuery('');
    slashAnchorRef.current = null;
  }, []);

  // Reset picker when switching conversations.
  useEffect(() => { closePicker(); }, [selectedId, closePicker]);

  // Slash-trigger detection on the current caret position.
  // A trigger exists when the character before the caret-token is line-start
  // or whitespace, the token starts with '/', and contains no spaces.
  const detectSlashTrigger = useCallback((value: string, caret: number): { anchor: number; query: string } | null => {
    if (caret <= 0) return null;
    // Walk backwards from caret to find the '/' or invalidate.
    let i = caret - 1;
    while (i >= 0) {
      const ch = value[i];
      if (ch === '/') break;
      if (ch === ' ' || ch === '\n' || ch === '\t') return null;
      i--;
    }
    if (i < 0 || value[i] !== '/') return null;
    const before = i === 0 ? '\n' : value[i - 1];
    if (before !== ' ' && before !== '\n' && before !== '\t') return null;
    const query = value.slice(i + 1, caret);
    // Limit to a reasonable shortcut length.
    if (query.length > 41) return null;
    return { anchor: i, query };
  }, []);

  const onMessageChange = useCallback((value: string) => {
    setMessage(value);
    if (value) emitTyping();
    const ta = messageInputRef.current;
    const caret = ta?.selectionStart ?? value.length;
    const trig = detectSlashTrigger(value, caret);
    if (trig) {
      slashAnchorRef.current = trig.anchor;
      setPickerSlash(true);
      setPickerOpen(true);
      setPickerQuery(trig.query);
    } else if (pickerSlash) {
      // Slash got cancelled (user deleted '/' or typed a space).
      closePicker();
    }
  }, [setMessage, detectSlashTrigger, emitTyping, pickerSlash, closePicker]);

  // Insert a canned row into the current draft.
  const insertCanned = useCallback((row: CannedResponse) => {
    const ctx = {
      contact: {
        // An older anonymous contact carries the literal 'Visitor' as its
        // name: that is no name (a reply would greet "Visitor" in English).
        name: isAnonymousContact(selected?.contacts) ? null : (selected?.contacts?.name ?? null),
        email: selected?.contacts?.email ?? null,
      },
      workspace: { name: workspace?.name ?? null },
      agent: {
        name: profile?.full_name ?? null,
        first_name: (profile?.full_name ?? '').split(' ')[0] || null,
        email: profile?.email ?? user?.email ?? null,
      },
    };
    const expanded = interpolate(row.body, ctx);

    setMessage((prev) => {
      let before = '';
      let after = '';
      if (pickerSlash && slashAnchorRef.current !== null) {
        // Replace `/query` segment.
        const ta = messageInputRef.current;
        const caret = ta?.selectionStart ?? prev.length;
        before = prev.slice(0, slashAnchorRef.current);
        after = prev.slice(caret);
      } else {
        // Toolbar mode: insert at current caret (or end), wrap with newlines
        // when the existing draft is non-empty.
        const ta = messageInputRef.current;
        const caret = ta?.selectionStart ?? prev.length;
        before = prev.slice(0, caret);
        after = prev.slice(caret);
      }
      const needsLeadingSep = before.length > 0 && !/\s$/.test(before);
      const needsTrailingSpace = after.length > 0 && !/^\s/.test(after);
      const inserted = `${needsLeadingSep ? '\n' : ''}${expanded}${needsTrailingSpace ? ' ' : ''}`;
      // Track only the expanded body for later send-time verification.
      pendingTrackRef.current.push({ conversationId: selectedId, id: row.id, snippet: expanded });
      const next = before + inserted + after;
      // Restore caret after insertion.
      requestAnimationFrame(() => {
        const ta = messageInputRef.current;
        if (!ta) return;
        const pos = (before + inserted).length;
        ta.focus();
        try { ta.setSelectionRange(pos, pos); } catch { /* noop */ }
      });
      return next;
    });
    closePicker();
  }, [setMessage, selectedId, closePicker, pickerSlash, profile?.full_name, profile?.email, selected?.contacts, user?.email, workspace?.name]);

  // Fire track-use only for inserted rows whose body is still present in the
  // final sent message. We DO NOT track on preview / open / browse.
  const flushPendingTrackUse = useCallback((conversationId: string, sentBody: string) => {
    const remaining: typeof pendingTrackRef.current = [];
    const seenIds = new Set<string>();
    for (const entry of pendingTrackRef.current) {
      if (entry.conversationId !== conversationId) { remaining.push(entry); continue; }
      if (sentBody.includes(entry.snippet) && !seenIds.has(entry.id)) {
        seenIds.add(entry.id);
        trackUseMut.mutate(entry.id);
      }
    }
    pendingTrackRef.current = remaining;
  }, [trackUseMut]);

  /* Human Guidance UX — the composer has two modes:
     'reply' → public operator message, 'guide' → private AI steering. */
  const [composerMode, setComposerMode] = useState<'reply' | 'guide'>('reply');
  const [guidanceRequestId, setGuidanceRequestId] = useState<string | null>(null);
  const [guidanceRefresh, setGuidanceRefresh] = useState(0);

  /* Split Send — the agent's preferred action is remembered per agent
     (localStorage, user-scoped). Enter runs exactly this action. */
  const [sendAction, setSendAction] = useState<PostSendAction>('none');
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  useEffect(() => { setSendAction(readSendActionPref(user?.id)); }, [user?.id]);
  const chooseSendAction = (action: PostSendAction) => {
    setSendAction(action);
    writeSendActionPref(user?.id, action);
  };

  const sendActionMeta: Record<PostSendAction, { label: string; short: string; hint: string; icon: typeof Send }> = {
    none: {
      label: t('inbox.sendOnly') || 'Send',
      short: t('inbox.sendOnlyShort') || 'Send',
      hint: t('inbox.sendOnlyHint') || 'Send the reply. Conversation status stays unchanged.',
      icon: Send,
    },
    wait_for_customer: {
      label: t('inbox.sendAndWait') || 'Send & wait for customer',
      short: t('inbox.sendAndWaitShort') || 'Wait',
      hint: t('inbox.sendAndWaitHint') || 'Send, then move the conversation to Waiting for customer.',
      icon: Clock,
    },
    resolve: {
      label: t('inbox.sendAndResolve') || 'Send & resolve',
      short: t('inbox.sendAndResolveShort') || 'Resolve',
      hint: t('inbox.sendAndResolveHint') || 'Send, then mark the conversation resolved.',
      icon: CheckCircle2,
    },
  };

  // A closed conversation is over for the visitor: their next message starts
  // a new one. Replying here reopens it first, so the answer arrives in this
  // thread (ClosedConversationNotice says so above the composer).
  const selectedClosed = replyNeedsReopen(selected?.status);
  const [reopeningId, setReopeningId] = useState<string | null>(null);
  const reopening = !!selectedId && reopeningId === selectedId;
  const openIdRef = useRef(selectedId);
  openIdRef.current = selectedId;
  const reopenSelected = useCallback(async (): Promise<boolean> => {
    if (!workspace?.id || !selectedId) return false;
    setReopeningId(selectedId);
    movedByMe(selectedId);
    try {
      // One the AI held with nobody on it (the system's inactivity close
      // leaves the AI's hold as it was; only the Closed tab lists it):
      // taken over first, as the header's Take over does. Reopened as it
      // is, it would go back to the AI, unassigned, and out of this list.
      // A failed take-over sends no reopen.
      if (metaOf(selected).ai_state === 'ai_managed' && !selected?.assigned_to) {
        try {
          await aiAgentApi.takeOverConversation(workspace.id, selectedId, true);
        } catch (e) {
          takeOverFailed(e);
          return false;
        }
      }
      await updateConv.mutateAsync({ id: selectedId, workspace_id: workspace.id, status: 'open' });
      qc.invalidateQueries({ queryKey: ['inbox-tab-counts'] });
      // Reopened from the Resolved tab, it would drop out of that list (and
      // out of the selection) under the operator's hands: show every status,
      // read afresh (a cached "every status" list predates the reopen and
      // would drop the selection before its refetch lands). Not when another
      // conversation was opened meanwhile: that one's list stays.
      if (openIdRef.current === selectedId && (filter === 'resolved' || filter === 'closed')) {
        qc.removeQueries({ queryKey: ['conversations', workspace.id], predicate: (q) => q.queryKey[3] === undefined });
        setFilter('all');
      }
      return true;
    } catch {
      toast({ title: t('inbox.reopenFailed'), variant: 'destructive' });
      return false;
    } finally {
      setReopeningId((id) => (id === selectedId ? null : id));
    }
  }, [workspace?.id, selectedId, selected, updateConv, qc, t, filter, setFilter, takeOverFailed, movedByMe]);

  // Translation (docs/visitor-widget/P2B.md): while it is on here, a reply is
  // seen in the visitor's language first, and only then sent.
  const translation = useThreadTranslation({
    workspaceId: workspace?.id,
    conversationId: selectedLocked ? null : selectedId,
    conversation: selected,
    messages: rawMessages,
    translated: threadTranslated,
    draftKey: composer.key,
    draftText: message,
    plan: sections.plan,
  });
  const otherTexts = useOtherTexts();
  const { outgoing } = translation;
  /** What the Send button does with the words in the box. */
  const translates = translation.gate !== 'off' && !!message.trim() && outgoing.draftState !== 'skipped';
  const translationHolds = translates
    && (translation.gate === 'wait' || outgoing.draftState === 'translating' || outgoing.draftState === 'failed' || outgoing.taking);

  // The open conversation's own send; one of another conversation is not waited for.
  const sending = sendMessage.isPending && sendMessage.variables?.conversationId === selectedId;
  const sendDisabled = sending || reopening || !composer.canSend || translationHolds;

  const handleSend = async (actionOverride?: PostSendAction) => {
    if (!workspace?.id || !selectedId || !user || reopening || !composer.canSend) return;
    // A placeholder that did not resolve (a typo, an unknown variable) never
    // reaches the visitor as raw braces (I-08); the draft stays as it is.
    const leftover = unresolvedPlaceholders(message);
    if (leftover.length) {
      toast({
        title: t('inbox.unresolvedPlaceholderTitle') || 'This reply still has a placeholder',
        description: t('inbox.unresolvedPlaceholderDesc', { placeholders: leftover.join(' ') }),
        variant: 'destructive',
      });
      return;
    }
    const action = actionOverride ?? sendAction;
    if (translates) {
      // Seen first; the next Enter sends what was seen. While it is being
      // translated, or could not be, nothing goes by itself.
      if (outgoing.draftState === 'none' && translation.gate !== 'wait') void outgoing.preview(action);
      else if (outgoing.draftState === 'ready') await sendTranslatedDraft(actionOverride);
      return;
    }
    // Already in the visitor's language: it goes as it is.
    if (outgoing.draftState === 'skipped') outgoing.takeOriginal('draft');
    await sendDraft(action);
  };

  /** The words in the box in the visitor's language, as they were seen. */
  const sendTranslatedDraft = async (actionOverride?: PostSendAction) => {
    if (!workspace?.id || !selectedId || !user || sending || reopening || !composer.canSend) return;
    const translated = await outgoing.takeForSend('draft');
    if (translated) await sendDraft(actionOverride ?? translated.action ?? sendAction, translated);
  };

  /** What stands in the box, or its translation, is sent. */
  const sendDraft = async (action: PostSendAction, translated?: TakenTranslation) => {
    if (!workspace?.id) return;
    // Taken out of the composer at once, so the operator can keep typing
    // without waiting on the network round-trip. From here on this message is
    // about the conversation it was written in, whichever is open when the
    // answers come. The realtime publish + React-Query invalidate (in
    // useSendMessage) reconcile it into the thread; if it is refused, it comes
    // back into its box.
    const reply = takeReply(customer, !!translated);
    if (!reply) { translated?.putBack(); return; }
    // Reopen a closed conversation before the reply goes in; if that fails
    // (it says so itself) the draft is back where it was.
    if (selectedClosed && !(await reopenSelected())) {
      reply.putBack();
      translated?.putBack();
      return;
    }
    flushPendingTrackUse(reply.conversationId, reply.body);
    movedByMe(reply.conversationId);
    // `mutateAsync`: every send hears its own answer, also when the next one
    // is already waiting for it. A failure is `onFailed`'s to tell.
    const sent = await sendMessage
      .mutateAsync({
        ...reply,
        ...(translated && {
          body: translated.body,
          translationId: translated.translationId,
          // The operator's own words are back in the box, and what the visitor would have read above it.
          onFailed: (error: unknown) => { reply.onFailed(error); translated.putBack(error); },
        }),
        workspaceId: workspace.id,
        // Internal notes never travel through this composer path, and the
        // status transition is applied server-side only after the message row
        // really exists — a failed send leaves the status untouched.
        postSendAction: action,
      })
      .catch(() => null);
    if (!sent) return;
    const res = sent as { attachment_unavailable?: boolean; post_send?: { changed?: boolean; blocked?: string | null } };
    if (res?.attachment_unavailable) toast({ title: t('inbox.attachNotSent'), variant: 'destructive' });
    if (action === 'none') return;
    // Status buckets changed → refresh tab counters immediately, and
    // tell the operator when the server refused the transition
    // (a newer customer message, or a failed provider delivery).
    qc.invalidateQueries({ queryKey: ['inbox-tab-counts'] });
    if (res?.post_send?.changed) {
      toast({
        title: action === 'resolve'
          ? (t('inbox.sendAndResolve') || 'Send & resolve')
          : (t('inbox.sendAndWait') || 'Send & wait for customer'),
      });
    } else if (res?.post_send?.blocked && res.post_send.blocked !== 'no_change') {
      toast({
        variant: 'destructive',
        title: t('inbox.sendActionBlocked') || 'Status was not changed',
        description: res.post_send.blocked === 'customer_replied' ? t('inbox.sendActionCustomerReplied') : undefined,
      });
    }
  };

  // The suggestion card's "Send now".
  const sendSuggestion = async (text: string, action?: PostSendAction): Promise<boolean> => {
    if (!workspace?.id || !selectedId || !user || translation.gate === 'wait') return false;
    // The card waits until its translation was sent, or was not.
    if (translation.gate !== 'off') return outgoing.suggest(text, action ?? sendAction);
    return deliverSuggestion(text, action ?? sendAction);
  };
  const deliverSuggestion = async (text: string, action: PostSendAction, translated?: TakenTranslation): Promise<boolean> => {
    if (!workspace?.id) return false;
    const reply = selectedClosed && !(await reopenSelected()) ? null : takeSuggestion(text, customer, !!translated);
    if (!reply) { translated?.putBack(); return false; }
    movedByMe(reply.conversationId);
    return sendMessage
      .mutateAsync({
        ...reply,
        ...(translated && {
          body: translated.body,
          translationId: translated.translationId,
          onFailed: (error: unknown) => { reply.onFailed(error); translated.putBack(error); },
        }),
        workspaceId: workspace.id,
        postSendAction: action,
      })
      .then(() => { translated?.sent(); return true; }, () => false);
  };

  /** One of the workspace's forms, to the visitor of a widget conversation. What stands in the box stays there. */
  const sendForm = async (form: WidgetForm, clientMessageId: string): Promise<boolean> => {
    if (!workspace?.id || !selectedId || !user || sending || reopening) return false;
    const to = customer;
    if (selectedClosed && !(await reopenSelected())) return false;
    movedByMe(selectedId);
    return sendMessage
      .mutateAsync({
        workspaceId: workspace.id, conversationId: selectedId, body: '', formId: form.id, clientMessageId,
        onFailed: (error) => {
          if (isFormError(error)) toast({ title: t('widgetForms.send.failed'), description: formErrorWords(t, error), variant: 'destructive' });
          else tell(error, to, []);
        },
      })
      .then(() => true, () => false);
  };

  /** One of the workspace's discount codes, the same way. */
  const sendCoupon = async (coupon: SendableCoupon, clientMessageId: string): Promise<boolean> => {
    if (!workspace?.id || !selectedId || !user || sending || reopening) return false;
    const to = customer;
    if (selectedClosed && !(await reopenSelected())) return false;
    movedByMe(selectedId);
    return sendMessage
      .mutateAsync({
        workspaceId: workspace.id, conversationId: selectedId, body: '', couponId: coupon.id, clientMessageId,
        onFailed: (error) => {
          const w = shopWords(t, locale);
          if (isCouponError(error)) toast({ title: w('inbox.failed'), description: couponErrorWords(t, w, error), variant: 'destructive' });
          else tell(error, to, []);
          // Ended or turned off meanwhile: it goes from the menu.
          void rereadSendableCoupons();
        },
      })
      .then(() => true, () => false);
  };

  // The preview's own buttons, for whichever reply it shows.
  const sendPreviewed = async () => {
    if (outgoing.slot === 'draft') { await sendTranslatedDraft(); return; }
    const translated = await outgoing.takeForSend('suggestion');
    if (translated) await deliverSuggestion(translated.source, translated.action ?? sendAction, translated);
  };
  const sendPreviewedOriginal = async () => {
    if (outgoing.slot === 'draft' && !composer.canSend) return;
    const original = outgoing.takeOriginal();
    if (!original) return;
    const action = original.action ?? sendAction;
    if (outgoing.slot === 'draft') await sendDraft(action);
    else original.settle(await deliverSuggestion(original.text, action));
  };

  // Reset the visitor typing indicator and the composer's mode when switching conversations.
  useEffect(() => {
    setComposerMode('reply');
    setGuidanceRequestId(null);
    setVisitorTypingUntil(0);
    lastTypingSentRef.current = 0;
  }, [selectedId]);

  const sendTitle = translates
    ? t(translation.gate === 'wait' ? 'messageTranslation.preview.waiting'
      : outgoing.draftState === 'ready' ? 'messageTranslation.preview.sendTranslation' : 'messageTranslation.preview.preview')
    : selectedClosed ? t('inbox.reopenAndSend') : sendActionMeta[sendAction].label;

  const timeAgo = (date: string) => {
    const diff = Date.now() - new Date(date).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return t('inbox.now') || 'now';
    // Locale-aware relative time (src/lib/date.ts).
    return formatRelative(date);
  };

  /* Every tab shows its own number immediately — counts come from parallel
     server-side HEAD counts, not from the (filter-scoped) conversation list.
     This also keeps tab widths stable while switching filters. */
  const { data: tabCounts } = useInboxTabCounts(workspace?.id, scope);
  const colleagueUnread = colleagueDir?.total_unread ?? 0;
  const stableCounts: Record<string, number> = tabCounts ?? {};

  /* Live tabs: when a tab's counter grows (new conversation/message landed in
     that bucket) its dot blinks green until the operator opens that tab. */
  const prevCountsRef = useRef<Record<string, number> | null>(null);
  const [liveTabs, setLiveTabs] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!tabCounts) return;
    const prev = prevCountsRef.current;
    prevCountsRef.current = { ...tabCounts };
    if (!prev) return;
    const grown: Record<string, boolean> = {};
    for (const key of Object.keys(tabCounts)) {
      if ((tabCounts[key] ?? 0) > (prev[key] ?? 0)) grown[key] = true;
    }
    if (Object.keys(grown).length) setLiveTabs((s) => ({ ...s, ...grown }));
  }, [tabCounts]);
  // Opening a tab clears its "new activity" pulse.
  useEffect(() => {
    setLiveTabs((s) => (s[filter] ? { ...s, [filter]: false } : s));
  }, [filter]);
  useEffect(() => {
    if (extraChip === 'needs_human') {
      setLiveTabs((s) => (s.needs_human ? { ...s, needs_human: false } : s));
    }
  }, [extraChip]);

  // Departments: the row badge, the list filter and the transfer picker.
  const { data: inboxDepartments } = useInboxDepartments(workspace?.id);
  const departmentNames = useMemo(
    () => new Map((inboxDepartments ?? []).map((d) => [d.id, d.name] as [string, string])),
    [inboxDepartments],
  );
  const departmentOptions = useMemo(
    () => departmentFilterOptions(inboxDepartments, conversations),
    [inboxDepartments, conversations],
  );

  const filteredConvos = useMemo(() => {
    if (!conversations) return [];
    const filtered = conversations.filter(c => {
      if (channelParam) {
        const ch = resolveChannelKey(c?.metadata, c?.contacts?.metadata);
        if (ch !== channelParam) return false;
      }
      if (!matchesDepartmentFilter(c, departmentParam)) return false;
      return matchesInboxSearch(search, conversationTitle(c, t, locale), c.contacts, ticketSearchTexts(c.ticket));
    });

    // Actionable first: threads where the customer is waiting for US
    // (needs_reply, derived server-side from the message stream) outrank
    // merely-unread ones; within each group the server's updated_at DESC
    // order is preserved (stable sort).
    return [...filtered].sort((a: InboxConversation, b: InboxConversation) => {
      const na = a.needs_reply ? 1 : 0;
      const nb = b.needs_reply ? 1 : 0;
      if (na !== nb) return nb - na;
      // Inside the needs-reply group, the customer who has waited LONGEST
      // comes first. `waiting_since` is the first unanswered customer turn,
      // so unlike updated_at it is not bumped by assignment, routing metadata
      // or delivery receipts.
      if (na === 1 && nb === 1) {
        const wa = a.waiting_since ?? '';
        const wb = b.waiting_since ?? '';
        if (wa && wb && wa !== wb) return wa < wb ? -1 : 1;
        if (wa && !wb) return -1;
        if (!wa && wb) return 1;
      }
      const ua = (a.unread_count ?? 0) > 0 ? 1 : 0;
      const ub = (b.unread_count ?? 0) > 0 ? 1 : 0;
      if (ua !== ub) return ub - ua;
      return 0;
    });

  }, [conversations, search, t, locale, channelParam, departmentParam]);

  // The header counts the list below it, with its channel, department and
  // search; "+" while the list goes on past the pages read.
  const listedCount = conversations ? `${filteredConvos.length}${listHasOlder ? '+' : ''}` : '—';
  const totalUnread = useMemo(() => filteredConvos.reduce((n, c) => n + (c.unread_count ?? 0), 0), [filteredConvos]);

  // One name per status on every operator surface (src/lib/conversationStatus.ts).
  const statusLabels: Record<string, string> = Object.fromEntries(
    CONVERSATION_STATUSES.map((status) => [status, conversationStatusLabel(t, status)]),
  );

  const pillCount = (active: boolean, tone: 'primary' | 'destructive' = 'primary') => cn(
    'text-[10.5px] min-w-[18px] h-[18px] flex items-center justify-center rounded-full px-1.5 font-bold tabular-nums transition-opacity duration-150',
    active
      ? (tone === 'destructive' ? 'bg-destructive/20 text-destructive' : 'bg-primary/20 text-primary')
      : 'bg-secondary text-muted-foreground',
  );




  /* Secondary views sit on the bottom edge of the top bar as folder tabs
     that visually connect to the inbox surface below. */
  const headTabBase =
    'group relative flex h-[40px] items-center gap-2 px-4 -mb-px text-[14px] font-bold whitespace-nowrap ' +
    'rounded-t-xl border border-b-0 transition-all duration-150 ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
  const headTabState = (active: boolean, tone: 'primary' | 'destructive' = 'primary') => cn(
    active
      ? cn(
          'bg-card shadow-[0_-2px_6px_hsl(var(--foreground)/0.06)]',
          tone === 'destructive'
            ? 'border-destructive/40 text-destructive'
            : 'border-primary/40 text-primary',
        )
      : 'bg-muted/40 border-border/60 text-muted-foreground hover:bg-muted/70 hover:text-foreground',
  );
  /* Covers the 1px bottom border of the bar so the active tab merges with the panel. */
  const headTabSeam = (active: boolean) => cn(
    'pointer-events-none absolute inset-x-0 -bottom-px h-[2px] transition-opacity duration-150',
    active ? 'bg-card opacity-100' : 'opacity-0',
  );
  /* Top accent line on the active tab, like a colored folder edge. */
  const headTabAccent = (active: boolean, tone: 'primary' | 'destructive' = 'primary') => cn(
    'pointer-events-none absolute inset-x-0 top-0 h-[3px] rounded-t-xl transition-opacity duration-150',
    tone === 'destructive' ? 'bg-destructive' : 'bg-primary',
    active ? 'opacity-100' : 'opacity-0',
  );



  /* The top tab strip mirrors the conversation-list column: same width, and
     it collapses to icon-only tabs when the column is dragged narrow, or when
     the top bar has no room for their names beside its own buttons. */
  const toolbarWidth = isArt ? listWidth : listShown;
  const narrowList = sideBySide && toolbarWidth < 330;
  const inTopBar = wide && !isArt;
  const compactTabs = narrowList || (inTopBar && topBarRoom > 0 && topBarRoom < (sideBySide ? Math.min(toolbarWidth, 400) : 400));

  const toolbarTabsNode = (
          <div
            ref={tabsRowRef}
            data-inbox="tabs"
            role="tablist"
            aria-label={t('inbox.title') || 'Inbox'}
            className="flex h-full items-end gap-1"
            dir={dir}
          >
            {/* Only the active-conversation tab lives in the top row. */}
            {(['open'] as FilterStatus[]).map((s) => {
              const count = stableCounts[s] || 0;
              const isActive = !isQueueMode && !extraChip && filter === s;
              const dotColor = 'bg-success';
              return (
                <button
                  key={s}
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => { setExtraChip(null); setQueueTab(null); setFilter(s); }}
                  data-inbox-tab
                  className={cn(headTabBase, headTabState(isActive), compactTabs && 'px-2.5')}
                  title={statusLabels[s]}
                >
                  <span data-inbox-tab-dot className="relative flex w-2 h-2 items-center justify-center">
                    {liveTabs[s] && (
                      <span className="absolute inline-flex w-full h-full rounded-full bg-success opacity-75 animate-ping" />
                    )}
                    <span className={cn(
                      'relative inline-flex w-2 h-2 rounded-full',
                      liveTabs[s] ? 'bg-success animate-pulse' : isActive ? dotColor : 'bg-muted-foreground/40',
                    )} />
                  </span>
                  {/* Art on a phone: the views that are not open show their icon alone (inbox.css). */}
                  {isArt && !compactTabs && <MessageSquare data-inbox-tab-icon className="hidden w-4 h-4" />}
                  {compactTabs ? <Inbox className="w-4 h-4" /> : statusLabels[s]}
                  <span
                    data-inbox-count
                    aria-hidden={count === 0}
                    className={cn(pillCount(isActive), count === 0 && 'hidden')}
                  >{count}</span>
                  <span data-inbox-tab-deco className={headTabAccent(isActive)} />
                  <span data-inbox-tab-deco className={headTabSeam(isActive)} />
                </button>
              );
            })}
            {/* Plan snapshot still loading — placeholders instead of guessing. */}
            {!entsReady ? (
              <>
                <Skeleton className="h-8 w-24 rounded-full" />
                <Skeleton className="h-8 w-28 rounded-full" />
                <Skeleton className="h-8 w-24 rounded-full" />
              </>
            ) : null}
            {/* AI (Automated queue) — AI-managed conversations. Plan-gated. */}
            {aiTabAllowed ? (
            <button

              role="tab"
              aria-selected={queue === 'automated'}
              onClick={() => setQueueTab(queue === 'automated' ? null : 'automated')}
              title={t('inbox.automatedInbox') || 'AI'}
              data-inbox-tab
              className={cn(headTabBase, headTabState(queue === 'automated'), compactTabs && 'px-2.5')}
            >
              <Bot className="w-4 h-4" />
              {!compactTabs && (t('inbox.aiTab') || t('inbox.automatedInbox') || 'AI')}
              <span
                data-inbox-count
                aria-hidden={(stableCounts.automated || 0) === 0}
                className={cn(pillCount(queue === 'automated'), (stableCounts.automated || 0) === 0 && 'hidden')}
              >{stableCounts.automated || 0}</span>
              <span data-inbox-tab-deco className={headTabAccent(queue === 'automated')} />
              <span data-inbox-tab-deco className={headTabSeam(queue === 'automated')} />
            </button>
            ) : null}


            {/* Needs human tab removed from the top bar (still reachable from
                the sidebar sub-menu). */}

            {/* Colleagues — internal operator-to-operator chat. Plan-gated. */}
            {colleaguesTabAllowed ? (
            <button

              role="tab"
              aria-selected={extraChip === 'colleagues'}
              onClick={() => setExtraChip(extraChip === 'colleagues' ? null : 'colleagues')}
              data-inbox-tab
              className={cn(headTabBase, headTabState(extraChip === 'colleagues'), compactTabs && 'px-2.5')}
              title={t('inbox.colleagues') || 'Colleagues'}
            >
              {colleagueUnread > 0 && extraChip !== 'colleagues' ? (
                <span className="relative flex w-2 h-2 items-center justify-center">
                  <span className="absolute inline-flex w-full h-full rounded-full bg-success opacity-75 animate-ping" />
                  <span className="relative inline-flex w-2 h-2 rounded-full bg-success animate-pulse" />
                </span>
              ) : (
                <Users className="w-4 h-4" />
              )}
              {!compactTabs && (t('inbox.colleagues') || 'Colleagues')}
              <span
                data-inbox-count
                aria-hidden={colleagueUnread === 0}
                className={cn(
                  'text-[10.5px] min-w-[18px] h-[18px] flex items-center justify-center rounded-full px-1.5 font-bold tabular-nums',
                  colleagueUnread === 0 && 'hidden',
                  extraChip === 'colleagues' ? 'bg-primary/20 text-primary' : 'bg-primary text-primary-foreground',
                )}
              >{colleagueUnread > 99 ? '99+' : colleagueUnread}</span>
              <span data-inbox-tab-deco className={headTabAccent(extraChip === 'colleagues')} />
              <span data-inbox-tab-deco className={headTabSeam(extraChip === 'colleagues')} />
            </button>
            ) : null}

          </div>
  );



  /* Top bar — only the three status tabs moved into the list; the other
     views stay here as tabs, next to a compact unread indicator. */
  const topBarSummary = (
    <ToolbarPortal onRoom={setTopBarRoom}>
      <div
        data-inbox="toolbar"
        className={cn(
          'flex h-full items-end gap-2 ps-0 pe-1 pb-0',
          // Never over the bar's own buttons: what is left out scrolls.
          inTopBar ? 'min-w-0 overflow-x-auto [scrollbar-width:none]' : 'shrink-0 overflow-hidden',
        )}
        style={sideBySide ? { width: toolbarWidth } : undefined}
        dir={dir}
      >
        {toolbarTabsNode}
      </div>

    </ToolbarPortal>
  );


  if (extraChip === 'colleagues') {
    return (
      <div
        ref={pageRef}
        data-inbox="page"
        data-inbox-view="colleagues"
        className="flex h-full flex-col"
        dir={dir}
        // Art: the colleagues list keeps the conversation list's width, so the
        // column does not jump between the views (inbox.css).
        style={isArt ? ({ '--art-inbox-list': sideBySide ? `${listShown}px` : '100%' } as CSSProperties) : undefined}
      >
        {topBarSummary}
        <div className="flex-1 min-h-0 flex"><TeamChatPanel openPeerId={searchParams.get('peer')} onPeerOpened={() => updateUrl({ peer: null })} /></div>
      </div>
    );
  }



  return (
    <div
      ref={pageRef}
      data-inbox="page"
      // On a phone the open thread replaces the list (theme.css hides Art's
      // context bar meanwhile).
      data-inbox-thread-open={selectedId && !showMobileList ? 'true' : 'false'}
      className="flex h-full"
      dir={dir}
    >
      {topBarSummary}
      <ActiveCallWatch onChange={callChanged} />

      {/* ═══════ LEFT: Conversation List ═══════ */}
      <div
        data-inbox="list"
        className={cn(
          'w-full shrink-0 border-e border-border flex flex-col bg-card relative',
          !sideBySide && selectedId && !showMobileList ? 'hidden' : 'flex'
        )}
        style={sideBySide ? { width: listShown } : undefined}
      >
        {/* Resize handle (desktop) */}
        <div
          data-inbox="resize"
          onMouseDown={() => setIsResizing(true)}
          onDoubleClick={() => setListWidth(340)}
          className={cn(
            sideBySide ? 'block' : 'hidden',
            'absolute inset-y-0 w-1.5 cursor-col-resize z-20 hover:bg-primary/30 transition-colors',
            isResizing && 'bg-primary/40'
          )}
          style={{ insetInlineEnd: -3 }}
          role="separator"
          aria-orientation="vertical"
        />

        {/* Header */}
        <div data-inbox="list-header" className="p-3 border-b border-border space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-y-2">
            <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <Inbox data-inbox="list-icon" className="w-[18px] h-[18px] shrink-0 text-primary" />
              <h2 className="text-[15px] font-bold text-foreground">{t('inbox.title') || 'Inbox'}</h2>
              <span data-inbox="list-count" className="text-[11px] bg-primary/15 text-primary px-1.5 py-0.5 rounded-full font-semibold tabular-nums">
                {listedCount}
              </span>
              {totalUnread > 0 && (
                <span
                  data-inbox="list-new"
                  className="text-[11px] bg-primary text-primary-foreground px-1.5 py-0.5 rounded-full font-bold shadow-sm animate-fade-in"
                  title={`${totalUnread} ${t('inbox.unread') || 'Unread'}`}
                >
                  {totalUnread > 99 ? '99+' : totalUnread} {t('inbox.newBadge') || 'new'}
                </span>
              )}
            </div>
            <div className="ms-auto flex min-w-0 max-w-full items-center gap-1">
              <DepartmentFilter
                options={departmentOptions}
                value={departmentParam}
                onChange={(v) => updateUrl({ department: v })}
                compact={narrowList}
                t={t}
                dir={dir}
              />
              <label
                data-inbox="list-all"
                data-active={filter === 'all'}
                title={t('inbox.all') || 'All'}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-1 text-[11.5px] font-medium cursor-pointer transition-colors',
                  filter === 'all'
                    ? 'border-primary/40 bg-primary/10 text-primary'
                    : 'border-border/60 bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                )}
              >
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-primary cursor-pointer"
                  checked={filter === 'all'}
                  onChange={(e) => {
                    setExtraChip(null);
                    setQueueTab(null);
                    setFilter(e.target.checked ? 'all' : 'open');
                  }}
                />
                {t('inbox.all') || 'All'}
              </label>
              <button
                data-inbox="list-action"
                aria-label={t('inbox.refresh') || 'Refresh'}
                title={t('inbox.refresh') || 'Refresh'}
                onClick={() => qc.invalidateQueries({ queryKey: ['conversations'] })}
                className="p-2 rounded-md hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <RefreshCw className="w-4 h-4" />
              </button>

              <button
                data-inbox="list-action"
                aria-label={soundOn ? (t('inbox.muteSound') || 'Mute message sound') : (t('inbox.unmuteSound') || 'Unmute message sound')}
                title={soundPaused
                  ? t('notifications.disableAllHelp')
                  : soundOn ? (t('inbox.muteSound') || 'Mute message sound') : (t('inbox.unmuteSound') || 'Unmute message sound')}
                disabled={soundPaused}
                onClick={() => setOperatorMessageSoundEnabled(!soundOn)}
                className={cn(
                  'p-2 rounded-md hover:bg-secondary transition-colors disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  soundOn ? 'text-muted-foreground hover:text-foreground' : 'text-destructive hover:text-destructive'
                )}
              >
                {soundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
              {isGlobalAdmin && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <button
                    data-inbox="list-action"
                    title={t('inbox.deleteAllTip') || 'Delete all conversations'}
                    aria-label={t('inbox.deleteAllTip') || 'Delete all conversations'}
                    disabled={deleteAll.isPending}
                    className="p-2 rounded-md hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {deleteAll.isPending
                      ? <Loader2 className="w-4 h-4 animate-spin" />
                      : <Trash2 className="w-4 h-4" />}
                  </button>
                </AlertDialogTrigger>
                <AlertDialogContent dir={dir}>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('inbox.deleteAllTitle') || 'Delete all conversations?'}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t('inbox.deleteAllDesc') || 'This permanently deletes every conversation of this workspace, in every tab and of every operator, with its messages.'}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('inbox.cancel') || 'Cancel'}</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={handleDeleteAll}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    >
                      {t('inbox.deleteAllConfirm') || 'Delete all'}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              )}
            </div>
          </div>

          {/* Filter tabs (status + AI + extra chips) — live inside the list */}



          {/* Queue context line (Automated / Spam) */}
          {isQueueMode && (
            <div className="flex items-center gap-2 px-1">
              {queue === 'automated' ? (
                <>
                  <Bot className="w-3.5 h-3.5 text-primary" />
                  <span className="text-[12px] font-semibold text-foreground">{t('inbox.automatedInbox') || 'Automated'}</span>
                  <span className="text-[11px] text-muted-foreground truncate">{t('inbox.automatedDesc') || 'AI-managed conversations'}</span>
                </>
              ) : (
                <>
                  <Ban className="w-3.5 h-3.5 text-warning" />
                  <span className="text-[12px] font-semibold text-foreground">{t('inbox.spamInbox') || 'Spam'}</span>
                  <span className="text-[11px] text-muted-foreground truncate">{t('inbox.spamDesc') || 'Quarantined conversations'}</span>
                </>
              )}
              <span className="ms-auto text-[11px] bg-secondary text-foreground/70 px-1.5 py-0.5 rounded-full font-bold tabular-nums">
                {listedCount}
              </span>
            </div>
          )}




        </div>

        <ToastsBelow />
        {/* Conversation items */}
        <ScrollArea
          data-inbox="rows"
          // The status the open view already names (Active): a row's own chip
          // for it says nothing new, so a theme may leave it out (Art).
          data-view-status={!isQueueMode && !extraChip && filter !== 'all' ? filter : undefined}
          className="flex-1 [&>div>div]:!block"
        >
          {/* While switching tab/queue react-query keeps the previous list as
              placeholder data — showing it would flash the wrong conversations.
              Treat placeholder state as loading and render skeletons instead. */}
          {(isLoadingConvos || isStaleConvos) ? (
            <div className="px-3 py-3 space-y-2" dir={dir} aria-busy="true" aria-label={t('inbox.loadingConversations') || 'Loading conversations'}>
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="flex gap-3 p-2 animate-pulse">
                  <div className="w-10 h-10 rounded-full bg-secondary/60 shrink-0" />
                  <div className="flex-1 space-y-2 py-1">
                    <div className="h-3 bg-secondary/60 rounded w-3/4" />
                    <div className="h-2.5 bg-secondary/40 rounded w-1/2" />
                  </div>
                </div>
              ))}
            </div>
          ) : listFailed && !conversations ? (
            <LoadFailed title={t('inbox.listLoadFailed')} onRetry={readListAgain} />
          ) : !filteredConvos?.length ? (
            <div className="py-16 px-6 text-center flex flex-col items-center gap-3">
              <div data-inbox="list-empty" className="w-14 h-14 rounded-2xl bg-secondary/40 flex items-center justify-center">
                {queue === 'automated' ? (
                  <Bot className="w-7 h-7 text-muted-foreground/40" />
                ) : queue === 'spam' ? (
                  <Ban className="w-7 h-7 text-muted-foreground/40" />
                ) : extraChip === 'needs_human' ? (
                  <AlertCircle className="w-7 h-7 text-muted-foreground/40" />
                ) : (
                  <MessageSquare className="w-7 h-7 text-muted-foreground/40" />
                )}
              </div>
              <div>
                <p className="text-[13px] font-medium text-foreground">
                  {search
                    ? t('inbox.emptyNoMatches')
                    : queue === 'automated'
                      ? t('inbox.emptyAutomated')
                      : queue === 'spam'
                        ? t('inbox.emptySpam')
                        : extraChip === 'needs_human'
                          ? t('inbox.emptyNeedsHuman')
                          : (t('inbox.emptyNoConversations') || t('inbox.noMessages'))}
                </p>
                <p className="text-[11px] text-muted-foreground mt-1">
                  {search
                    ? `"${search}"`
                    : queue === 'automated'
                      ? t('inbox.emptyAutomatedHint')
                      : queue === 'spam'
                        ? t('inbox.emptySpamHint')
                        : extraChip === 'needs_human'
                          ? t('inbox.emptyNeedsHumanHint')
                          : (filter !== 'all' ? statusLabels[filter] : '')}
                </p>
              </div>
            </div>
          ) : (
            filteredConvos.map(conv => {
              if (conv.locked_by_retention) {
                return (
                  <LockedConversationRow
                    key={conv.id}
                    id={conv.id}
                    title={conversationTitle(conv, t, locale)}
                    badge={t('inbox.locked.badge')}
                    tooltip={typeof conv.retention_days === 'number'
                      ? t('inbox.locked.tooltip', { days: String(conv.retention_days) })
                      : t('inbox.locked.descNoDays')}
                    dir={dir}
                  />
                );
              }
              const isActive = selectedId === conv.id;
              const name = conversationTitle(conv, t, locale);
              const unreadCount = conv?.unread_count ?? 0;
              const hasUnread = unreadCount > 0 && !isActive;

              return (
                <div
                  key={conv.id}
                  data-conv-id={conv.id}
                  data-inbox="row"
                  data-state={isActive ? 'selected' : hasUnread ? 'unread' : undefined}
                  onClick={() => { setSelectedId(conv.id); setShowMobileList(false); }}
                  className={cn(
                    'group/item relative px-3 py-3 cursor-pointer transition-colors border-b border-border/30',
                    isActive
                      ? 'bg-primary/[0.07]'
                      : hasUnread
                        ? 'bg-primary/[0.04] hover:bg-primary/[0.08]'
                        : 'hover:bg-secondary/40'
                  )}
                  dir={dir}
                >
                  {/* Active / unread indicator rail (LTR/RTL aware) */}
                  {(isActive || hasUnread) && (
                    <div data-inbox="row-rail" className={cn(
                      'absolute top-0 bottom-0 w-[3px] rounded-full',
                      isActive ? 'bg-primary' : 'bg-primary/70',
                      dir === 'rtl' ? 'right-0' : 'left-0',
                    )} />
                  )}
                  <div className="flex items-start gap-3">
                    {/* Avatar — a dot on it means presence, which the list does not
                        know: the status is a chip in the row. */}
                    <div className="relative shrink-0">
                      <ContactAvatar
                        name={conv.contacts?.name}
                        email={conv.contacts?.email}
                        avatarUrl={conv.contacts?.avatar_url}
                        os={conv?.visitor_os}
                        device={conv?.visitor_device}
                        countryCode={conv?.visitor_country_code}
                        countryName={localizedCountryName(conv?.visitor_country_code, locale, conv?.visitor_country_name)}
                        size="lg"
                        ringClassName={
                          isActive ? 'ring-primary/40'
                          : hasUnread ? 'ring-primary/50'
                          : 'ring-border/50'
                        }
                      />
                    </div>

                    {/* Content */}
                    <div className={cn('flex-1 min-w-0', dir === 'rtl' ? 'text-right' : 'text-left')}>
                      {/* Row 1: Name + time */}
                      <div className="flex items-baseline justify-between gap-2 mb-0.5">
                        <span className={cn(
                          'truncate leading-tight flex items-center gap-1.5 min-w-0',
                          hasUnread ? 'text-[14px] font-bold text-foreground' : 'text-[14px] font-medium text-foreground/85',
                        )}>
                          {hasUnread && (
                            <span
                              data-inbox="row-dot"
                              className="w-2 h-2 rounded-full bg-primary shrink-0 shadow-[0_0_0_3px_hsl(var(--primary)/0.18)] animate-pulse"
                              aria-label={t('inbox.unread') || 'Unread'}
                            />
                          )}
                          <span dir="auto" className="truncate">{name}</span>
                          {(() => {
                            const ch = resolveChannelKey(conv?.metadata, conv?.contacts?.metadata);
                            if (ch === 'widget') return null;
                            const app = resolveClientPlatform(conv?.metadata, conv?.contacts?.metadata);
                            return <ChannelBadge channel={ch} t={t} clientPlatform={app} size="xs" className="shrink-0" />;
                          })()}
                        </span>
                        <span data-inbox="row-time" className={cn(
                          'text-[11px] shrink-0 tabular-nums',
                          hasUnread ? 'text-primary font-semibold' : 'text-muted-foreground',
                        )} dir="auto">
                          {/* Art: "assigned" beside the time, so a row needs no third line for it. */}
                          {isArt && conv.assigned_to && (
                            <UserCheck
                              data-inbox="row-assigned-mark"
                              className="w-3.5 h-3.5"
                              aria-label={t('inbox.assigned') || 'Assigned'}
                            />
                          )}
                          {conv.updated_at ? timeAgo(conv.updated_at) : ''}
                        </span>
                      </div>
                      {/* Row 2: Subject / preview */}
                      <div className="flex items-start justify-between gap-2 mb-1.5">
                        <p data-inbox="preview" className={cn(
                          'text-[12.5px] truncate leading-snug flex-1 min-w-0',
                          hasUnread ? 'text-foreground font-medium' : 'text-muted-foreground',
                        )}>
                          {(() => {
                            const last = conv?.last_message as
                              | { body: string; missing_files?: MissingFile[] | null; sender_type: string; sender_id?: string | null; sender_name?: string | null; attachment_kind?: string | null; system_kind?: string | null; system_meta?: SystemMessageMeta | null; erased?: boolean }
                              | null
                              | undefined;
                            // Every system notice is persisted in English and
                            // frozen at insert time — rebuild the sentence from
                            // metadata so the preview follows the app locale.
                            // One shared localizer, so the list can never know
                            // about fewer kinds than the thread beside it.
                            if (last?.system_kind) {
                              const localized = systemMessageText(
                                { ...(last.system_meta || {}), kind: last.system_kind }, t,
                              );
                              if (localized) return localized;
                            }
                            if (last?.erased) return t('inbox.system.erased');
                            // Name the operator who actually wrote the last
                            // reply; only fall back to "You" when it was me.
                            const agentLabel = !last ? '' : previewOperatorLabel(
                              { id: last.sender_id, name: last.sender_name, known: last.sender_id ? operatorById.get(last.sender_id) : null },
                              user?.id,
                              t,
                            );
                            const prefix = !last ? '' :
                              last.sender_type === 'agent' ? `${agentLabel}:`
                              : (last.sender_type === 'ai' || last.sender_type === 'bot') ? `${t('inbox.previewAi') || 'AI'}:`
                              : '';
                            // The body as written (a code «A1234» keeps its
                            // Latin digits in the Persian panel, I-04).
                            if (last?.body) return <PreviewWords prefix={prefix}>{last.body}</PreviewWords>;
                            // Nothing but files that did not come: which, and why.
                            if (last?.missing_files?.length && !last.attachment_kind) {
                              return missingFilesText(last.missing_files, t, locale);
                            }
                            // Attachment-only turn: describe the media instead
                            // of falling through to "no messages yet". A whole
                            // sentence, not `prefix` + a verb fragment — the
                            // two cannot agree grammatically (see
                            // attachmentPreviewText).
                            if (last?.attachment_kind) {
                              const isMe = last.sender_type === 'agent'
                                && !!last.sender_id && !!user?.id && last.sender_id === user.id;
                              const senderName = last.sender_type === 'agent'
                                ? operatorDisplayName({ name: last.sender_name, known: last.sender_id ? operatorById.get(last.sender_id) : null }, t)
                                : (last.sender_type === 'ai' || last.sender_type === 'bot')
                                  ? (t('inbox.previewAi') || 'AI')
                                  // The visitor. Their contact row may have no
                                  // name yet, in which case the localizer
                                  // supplies a generic subject rather than
                                  // leaving the sentence without one.
                                  : (conv.contacts?.name || null);
                              return attachmentPreviewText(
                                last.attachment_kind as AttachmentPreviewKind,
                                { isMe, name: senderName },
                                t,
                              );
                            }
                            return isPlaceholderSubject(conv.subject)
                              ? (t('inbox.noMessages') || 'No messages yet')
                              : <PreviewWords>{conv.subject}</PreviewWords>;

                          })()}
                        </p>
                        {hasUnread && unreadCount > 0 && (
                          <span
                            data-inbox="row-count"
                            className="shrink-0 inline-flex items-center justify-center min-w-[20px] h-[20px] px-1.5 rounded-full bg-primary text-primary-foreground text-[11px] font-bold tabular-nums shadow-sm"
                            aria-label={`${unreadCount} ${t('inbox.unreadAria') || 'unread messages'}`}
                          >
                            {unreadCount > 99 ? '99+' : unreadCount}
                          </span>
                        )}
                      </div>
                      {conv.last_message?.delivery_failure && (
                        <NotDeliveredLine
                          reason={conv.last_message.delivery_failure}
                          t={t}
                          dir={dir as 'ltr' | 'rtl'}
                          mark="row-not-delivered"
                          className="mt-0 mb-1.5"
                        />
                      )}
                      {conv.ticket && <TicketRowLine ticket={conv.ticket} />}
                      {/* Row 3: Status + meta */}
                      <div data-inbox="row-meta" className="flex items-center gap-1.5 flex-wrap">
                        <span data-inbox="row-status" data-status={conv.status ?? 'open'} className={cn(
                          'inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md font-medium',
                          'bg-secondary/60 text-foreground/70',
                        )}>
                          <span className={cn('w-1.5 h-1.5 rounded-full', statusDots[conv.status ?? 'open'])} />
                          {statusLabels[conv.status ?? 'open']}
                        </span>
                        {conv.status === 'closed' && metaOf(conv).closed_reason === 'inactivity' && (
                          <span data-inbox="row-closed-auto" className="text-[11px] px-2 py-0.5 rounded-md font-medium bg-secondary/60 text-muted-foreground">
                            {t('inbox.closedAuto') || 'Automatic'}
                          </span>
                        )}
                        {endedByVisitor(conv) && (
                          <span data-inbox="row-closed-visitor" className="text-[11px] px-2 py-0.5 rounded-md font-medium bg-secondary/60 text-muted-foreground">
                            {t('inbox.closedVisitor')}
                          </span>
                        )}
                        {conv.priority && conv.priority !== 'normal' && (
                          <span className={cn(
                            'text-[11px] px-2 py-0.5 rounded-md font-medium bg-secondary/60',
                            priorityColors[conv.priority] || 'text-muted-foreground',
                          )}>
                            {t(`inbox.priority_${conv.priority}`) || conv.priority}
                          </span>
                        )}
                        {/* Needs Reply — the customer is waiting for US. Independent
                            of unread: opening the thread clears unread, not this. */}
                        {conv?.needs_reply && (
                          <span
                            className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md font-medium bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20"
                            title={t('inbox.needsReplyTip') || 'Customer is waiting for a reply'}
                          >
                            <Clock className="w-3 h-3" /> {t('inbox.needsReply') || 'Needs reply'}
                          </span>
                        )}
                        {conv.assigned_to && (
                          <span data-inbox="row-assigned" className="text-[11px] text-muted-foreground/60 flex items-center" title={t('inbox.assigned') || 'Assigned'}>
                            <UserCheck className="w-3.5 h-3.5" />
                          </span>
                        )}
                        {(() => {
                          const dept = departmentNameOf(conv, departmentNames);
                          if (!dept) return null;
                          return (
                            <span
                              data-inbox="row-department"
                              className="inline-flex max-w-[8rem] items-center gap-1 text-[11px] px-2 py-0.5 rounded-md font-medium bg-secondary/60 text-foreground/70"
                              title={`${t('inbox.department')}: ${dept}`}
                            >
                              <Building2 className="w-3 h-3 shrink-0" />
                              <span className="truncate">{dept}</span>
                            </span>
                          );
                        })()}
                        {/* AI lifecycle badge — Automated / Needs human / Human active */}
                        {(() => {
                          const aiState = metaOf(conv).ai_state
                            || conv?.ai_state;
                          if (!aiState) return null;
                          const reason = metaOf(conv).ai_handoff_reason as string | undefined;
                          if (aiState === 'ai_managed') {
                            return (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md font-medium bg-primary/10 text-primary border border-primary/20"
                                title={t('inbox.aiManagedTip') || 'AI is currently handling this conversation'}
                              >
                                <Bot className="w-3 h-3" /> {t('inbox.timeline.ai')}
                              </span>
                            );
                          }
                          if (aiState === 'needs_human') {
                            const titleText = handoffTip(t, reason);
                            return (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md font-medium bg-destructive/10 text-destructive border border-destructive/20"
                                title={titleText}
                              >
                                <AlertCircle className="w-3 h-3" /> {t('inbox.needsHuman') || 'Needs human'}
                              </span>
                            );
                          }
                          if (aiState === 'human_active') {
                            return (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md font-medium bg-secondary text-foreground/70 border border-border"
                                title={t('inbox.humanActiveTip') || 'Operator has taken over'}
                              >
                                <UserCheck className="w-3 h-3" /> {t('inbox.human') || 'Human'}
                              </span>
                            );
                          }
                          return null;
                        })()}
                        {/* Inline take-over action on Automated / Needs human rows */}
                        {(() => {
                          const aiState = metaOf(conv).ai_state
                            || conv?.ai_state;
                          if (aiState !== 'ai_managed' && aiState !== 'needs_human') return null;
                          // Don't offer take-over on spam rows.
                          if (conv?.is_spam) return null;
                          return (
                            <button
                              onClick={async (e) => {
                                e.stopPropagation();
                                if (!workspace?.id) return;
                                // Open the conversation immediately so the
                                // operator can reply right away.
                                setSelectedId(conv.id);
                                setShowMobileList(false);
                                movedByMe(conv.id);
                                try {
                                  await aiAgentApi.takeOverConversation(workspace.id, conv.id, true);
                                  toast({ title: t('inbox.takenOverTitle') || 'Taken over', description: t('inbox.takenOverDesc') || 'AI will stop auto-replying.' });
                                  qc.invalidateQueries({ queryKey: ['conversations', workspace.id] });
                                  qc.invalidateQueries({ queryKey: ['conversation', conv.id] });
                                  qc.invalidateQueries({ queryKey: ['inbox-counts', workspace.id] });
                                  qc.invalidateQueries({ queryKey: ['inbox-tab-counts', workspace.id] });
                                } catch (err) {
                                  takeOverFailed(err);
                                }
                              }}

                              className="text-[11px] px-2 py-0.5 rounded-md font-semibold bg-secondary hover:bg-primary hover:text-primary-foreground text-foreground/70 transition-colors"
                              title={t('inbox.takeOverTip') || 'Take over this conversation'}
                            >
                              {t('inbox.takeOver') || 'Take over'}
                            </button>
                          );
                        })()}
                        {/* Spam badge — visible in any queue when flagged */}
                        {conv?.is_spam && (
                          <span
                            className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md font-medium bg-warning/15 text-warning border border-warning/30"
                            title={t('inbox.markedSpamTitle') || 'Marked as spam'}
                          >
                            <Ban className="w-3 h-3" /> {t('inbox.spam') || 'Spam'}
                          </span>
                        )}
                        {/* Selected-conversation typing indicator (live) */}
                        {isActive && visitorTypingActive && (
                          <span className="ms-auto inline-flex items-center gap-1 text-[11px] text-primary font-medium" aria-label={t('inbox.visitorTyping') || 'typing…'}>
                            <span className="flex gap-0.5">
                              <span className="w-1 h-1 rounded-full bg-primary animate-bounce" style={{ animationDelay: '0ms' }} />
                              <span className="w-1 h-1 rounded-full bg-primary animate-bounce" style={{ animationDelay: '120ms' }} />
                              <span className="w-1 h-1 rounded-full bg-primary animate-bounce" style={{ animationDelay: '240ms' }} />
                            </span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
          {/* The list's further pages. Also under a search or a filter that
              matches nothing yet: it looks through the rows read so far. */}
          {listHasOlder && (
            <div className="flex justify-center py-3" data-inbox="list-load-older">
              <button
                type="button"
                className="rounded-full border border-border/60 bg-card px-3 py-1 text-xs text-muted-foreground hover:bg-secondary/60 disabled:opacity-60"
                disabled={listLoadingOlder}
                onClick={() => { void loadOlderConversations(); }}
              >
                {listLoadingOlder ? <Loader2 className="inline h-3 w-3 animate-spin" aria-hidden /> : null}
                <span className={listLoadingOlder ? 'ms-1.5' : undefined}>{t('inbox.loadOlderConversations')}</span>
              </button>
            </div>
          )}
        </ScrollArea>

        {/* Supervisors' workspace scope switch, pinned right above search. */}
        {canSwitchScope ? (
          <div data-inbox="scope" className="px-3 pt-2.5 border-t border-border/60 bg-card/60">
            <label
              className={cn(
                'flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-[11.5px] font-medium cursor-pointer transition-colors',
                scope === 'all'
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border/60 bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground',
              )}
            >
              <input
                type="checkbox"
                className="h-3.5 w-3.5 shrink-0 accent-primary cursor-pointer"
                checked={scope === 'all'}
                onChange={(e) => chooseInboxScope(e.target.checked ? 'all' : 'mine')}
              />
              <Users className="w-3.5 h-3.5 shrink-0" />
              <span className="shrink-0">{t('inbox.scopeAll') || 'All conversations'}</span>
              <span className="truncate text-[10.5px] font-normal text-muted-foreground">
                {t('inbox.scopeHint') || 'Show conversations assigned to other operators too'}
              </span>
            </label>
          </div>
        ) : null}

        {/* Search — pinned at the bottom of the conversation list.
            Hidden on mobile/PWA: the bottom tab bar owns that space there. */}
        <div data-inbox="search" className="hidden md:block p-3 border-t border-border/60 bg-card/60">
          <div className="relative">
            <Search className={cn('absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground', dir === 'rtl' ? 'right-2.5' : 'left-2.5')} />
            <Input
              placeholder={t('inbox.search') || 'Search conversations...'}
              value={search}
              onChange={e => setSearch(e.target.value)}
              className={cn('h-9 text-[13px] bg-secondary/50 border-transparent focus:border-transparent', dir === 'rtl' ? 'pr-8' : 'pl-8')}
              dir={dir}
            />
          </div>
        </div>
      </div>


      {/* ═══════ CENTER: Chat Panel ═══════ */}
      <div data-inbox="thread" className={cn(
        'flex-1 flex flex-col min-w-0',
        !sideBySide && (!selectedId || showMobileList) ? 'hidden' : 'flex'
      )}>
        {selected?.locked_by_retention ? (
          <LockedConversationPanel
            title={t('inbox.locked.title')}
            desc={typeof selected.retention_days === 'number'
              ? t('inbox.locked.desc', { days: String(selected.retention_days) })
              : t('inbox.locked.descNoDays')}
            upgrade={t('inbox.locked.upgrade')}
            back={t('inbox.locked.back')}
            onUpgrade={() => navigate(`/${wsSlug}/billing`)}
            onBack={() => { setSelectedId(null); setShowMobileList(true); }}
            dir={dir}
          />
        ) : !selected ? (
          <div data-inbox="empty" className="flex-1 flex flex-col items-center justify-center text-muted-foreground bg-background px-6 text-center">
            {wsBranding?.logo_url ? (
              <img
                data-inbox="empty-logo"
                src={wsBranding.logo_url}
                alt={workspace?.name || 'workspace logo'}
                className="w-16 h-16 mb-4 rounded-2xl object-contain bg-card p-2 border border-border"
                style={{ boxShadow: 'var(--shadow-glow)' }}
              />
            ) : (
              <div data-inbox="empty-tile" className="w-16 h-16 rounded-2xl bg-primary mb-4 flex items-center justify-center text-primary-foreground" style={{ boxShadow: 'var(--shadow-glow)' }}>
                <WorkspaceGlyph />
              </div>
            )}
            <h2 className="text-lg font-semibold text-foreground">{workspace?.name || t('nav.inbox') || 'Inbox'}</h2>
            <p className="text-sm text-muted-foreground mt-1 max-w-xs">
              {t('inbox.selectConversation') || 'Select a conversation to start replying'}
            </p>
          </div>
        ) : (
          <>
            {/* ── Chat Header — Desktop ── */}
            <div data-inbox="chat-header" className={cn(sideBySide ? 'flex' : 'hidden', 'flex-wrap gap-x-2 gap-y-1.5 px-4 py-2.5 [container-type:inline-size] border-b border-border items-center justify-between shrink-0 bg-card/50')}>
              {/* The name keeps its room: what does not fit beside it goes to a second line. */}
              <div className="flex min-w-0 flex-[1_1_14rem] items-center gap-2.5">
                <div className="relative shrink-0">
                  <ContactAvatar
                    name={selected.contacts?.name}
                    email={selected.contacts?.email}
                    avatarUrl={selected.contacts?.avatar_url}
                    os={selected?.visitor_os}
                    device={selected?.visitor_device}
                    countryCode={selected?.visitor_country_code}
                    countryName={localizedCountryName(selected?.visitor_country_code, locale, selected?.visitor_country_name)}
                    size="md"
                  />
                  {presenceMark}
                </div>
                <div className="min-w-0">
                  <button
                    type="button"
                    dir="auto"
                    onClick={openContactProfile}
                    disabled={!selected?.contact_id || !contactsInPlan || contactLocked}
                    className="block max-w-full truncate text-[14.5px] font-bold text-foreground hover:text-primary transition-colors disabled:hover:text-foreground disabled:cursor-default"
                    title={contactLocked ? t('inbox.locked.contactHidden') : (t('inbox.openContact') || 'View contact')}
                  >
                    {conversationTitle(selected, t, locale)}
                  </button>
                  {/* The address gives way first, down to a few letters; then a chip goes to the next line. */}
                  <div className="text-[12px] text-muted-foreground flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    {contactLocked && (
                      <span data-inbox="contact-locked" className="inline-flex items-center gap-1 text-warning" title={t('inbox.locked.contactHidden')}>
                        <Lock className="w-3 h-3" />{t('inbox.locked.contactName')}
                      </span>
                    )}
                    {(() => {
                      const ch = resolveChannelKey(selected?.metadata, selected?.contacts?.metadata);
                      if (ch === 'widget') return null;
                      const app = resolveClientPlatform(selected?.metadata, selected?.contacts?.metadata);
                      return <ChannelBadge channel={ch} t={t} clientPlatform={app} size="xs" />;
                    })()}
                    {selected.contacts?.email && <span dir="ltr" data-latin-digits="" className="min-w-0 max-w-max flex-[1_1_4rem] truncate">{selected.contacts.email}</span>}
                    {/* What they typed themselves, where nothing confirmed is known. */}
                    {!selected.contacts?.email && (typedEmail || typedPhone) && (
                      <span data-inbox="typed-address" className="flex min-w-0 max-w-max flex-[1_1_10rem] items-center gap-1">
                        <bdi dir="ltr" data-latin-digits="" className="truncate">{typedEmail || typedPhone}</bdi>
                        <span className="shrink-0 whitespace-nowrap">({t('inbox.notConfirmed')})</span>
                      </span>
                    )}
                    {presence && presence.status !== 'unknown' && (
                      <>
                        {(selected.contacts?.email || typedEmail || typedPhone) && <span className="opacity-30">•</span>}
                        <PresenceBadge
                          state={presence.status as 'online' | 'idle' | 'offline'}
                          title={presence.current_page || undefined}
                          label={
                            presence.status === 'online'
                              ? (t('inbox.presenceOnline') || 'Online')
                              : presence.status === 'idle'
                                ? (t('inbox.presenceIdle') || 'Idle')
                                : (t('inbox.presenceOffline') || 'Offline')
                          }
                        />
                      </>
                    )}
                  </div>
                </div>
              </div>
              <div className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5 whitespace-nowrap">
                {metaOf(selected).ai_state === 'ai_managed' && (
                  <>
                    {/* A narrow header keeps the icon; the words stay its name and its tooltip. */}
                    <Badge data-inbox="ai-managed" variant="secondary" className="text-[11px] gap-1" title={t('inbox.aiManaged')}>
                      <Bot aria-hidden className="w-3.5 h-3.5 shrink-0" />
                      <span className="sr-only [@container_(min-width:38rem)]:not-sr-only">{t('inbox.aiManaged')}</span>
                    </Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 px-3 text-[11.5px] font-semibold"
                      onClick={async () => {
                        if (!workspace?.id || !selectedId) return;
                        movedByMe(selectedId);
                        try {
                          await aiAgentApi.takeOverConversation(workspace.id, selectedId, true);
                          toast({ title: t('inbox.takenOverTitle') || 'Conversation taken over', description: t('inbox.takenOverDesc') || 'AI will stop auto-replying.' });
                          qc.invalidateQueries({ queryKey: ['conversations', workspace.id] });
                          qc.invalidateQueries({ queryKey: ['inbox-counts', workspace.id] });
                                  qc.invalidateQueries({ queryKey: ['inbox-tab-counts', workspace.id] });
                        } catch (e) {
                          takeOverFailed(e);
                        }
                      }}
                    >
                      <UserCheck className={cn('w-3.5 h-3.5', dir === 'rtl' ? 'ml-1' : 'mr-1')} />
                      {t('inbox.takeOver') || 'Take over'}
                    </Button>
                  </>
                )}
                {metaOf(selected).ai_state === 'needs_human' && (
                  <>
                    <Badge
                      variant="destructive"
                      className="text-[11px] gap-1"
                      title={handoffTip(t, metaOf(selected).ai_handoff_reason)}
                    >
                      <AlertCircle className="w-3.5 h-3.5" /> {t('inbox.needsHuman') || 'Needs human'}
                    </Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 px-3 text-[11.5px] font-semibold"
                      onClick={async () => {
                        if (!workspace?.id || !selectedId) return;
                        movedByMe(selectedId);
                        try {
                          await aiAgentApi.takeOverConversation(workspace.id, selectedId, true);
                          toast({ title: t('inbox.takenOverTitle') || 'Conversation taken over', description: t('inbox.takenOverDesc') || 'Assigned to you.' });
                          qc.invalidateQueries({ queryKey: ['conversations', workspace.id] });
                          qc.invalidateQueries({ queryKey: ['inbox-counts', workspace.id] });
                                  qc.invalidateQueries({ queryKey: ['inbox-tab-counts', workspace.id] });
                        } catch (e) {
                          takeOverFailed(e);
                        }
                      }}
                    >
                      <UserCheck className={cn('w-3.5 h-3.5', dir === 'rtl' ? 'ml-1' : 'mr-1')} />
                      {t('inbox.takeOver') || 'Take over'}
                    </Button>
                  </>
                )}
                {metaOf(selected).ai_state === 'human_active' && (
                  <Badge variant="outline" className="text-[11px] gap-1">
                    <UserCheck className="w-3.5 h-3.5" /> {t('inbox.humanActive') || 'Human active'}
                  </Badge>
                )}
                {selected?.is_spam && (
                  <Badge
                    variant="outline"
                    className="text-[11px] gap-1 border-warning/40 text-warning bg-warning/10"
                    title={t('inbox.spamTip') || 'This conversation is marked as spam.'}
                  >
                    <Ban className="w-3.5 h-3.5" /> {selected?.visitor_blocked_at ? t('visitorBlocks.blocked') : t('inbox.spam') || 'Spam'}
                  </Badge>
                )}
                <TranslateThreadButton key={`desk-${selectedId}`} translation={translation} />
                <button
                  data-inbox="chat-action"
                  data-active={showSidebar}
                  aria-label={showSidebar ? (t('inbox.hideDetails') || 'Hide details') : (t('inbox.showDetails') || 'Show details')}
                  aria-expanded={showSidebar}
                  title={showSidebar ? (t('inbox.hideDetails') || 'Hide details') : (t('inbox.showDetails') || 'Show details')}
                  onClick={() => setShowSidebar(!showSidebar)}
                  className={cn(
                    'p-2 rounded-md transition-colors',
                    showSidebar ? 'text-primary bg-primary/10' : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
                  )}
                >
                  <Eye className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* ── Chat Header — Mobile ── */}
            <div data-inbox="chat-header-mobile" className={cn(sideBySide ? 'hidden' : 'flex', 'items-center gap-2 px-2 py-2 bg-card/60 border-b border-border/50 shrink-0')}>
              <button
                aria-label={t('inbox.back') || 'Back to conversations'}
                onClick={() => { setSelectedId(null); setShowMobileList(true); }}
                className="p-2 -m-1 rounded-xl hover:bg-secondary text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {dir === 'rtl' ? <ChevronRight className="w-5 h-5" /> : <ChevronLeft className="w-5 h-5" />}
              </button>
              {/* Art: the same tinted avatar as the list and the thread. */}
              {isArt ? (
                <ContactAvatar
                  name={selected.contacts?.name}
                  email={selected.contacts?.email}
                  avatarUrl={selected.contacts?.avatar_url}
                  os={selected?.visitor_os}
                  device={selected?.visitor_device}
                  size="md"
                />
              ) : (
              <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0 overflow-hidden">
                {selected.contacts?.avatar_url ? (
                  <img src={selected.contacts.avatar_url} alt="" className="w-full h-full object-cover" />
                ) : (
                <span className="text-sm font-bold text-primary">
                  {nameInitials(selected.contacts?.name || selected.contacts?.email || '', 1) || '?'}
                </span>
                )}
              </div>
              )}
              <div className="flex-1 min-w-0">
                <div dir="auto" className="text-[14px] font-bold text-foreground truncate">
                  {conversationTitle(selected, t, locale)}
                </div>
                <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                  <span className={cn('px-1.5 py-0.5 rounded-full text-[10.5px] font-medium border', statusColors[selected.status ?? 'open'])}>
                    {statusLabels[selected.status ?? 'open']}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                {(selected.status === 'open' || selected.status === 'pending') && (
                  <button
                    aria-label={t('inbox.markAwaitingReply') || 'Awaiting customer reply'}
                    onClick={() => changeConversation({
                      id: selectedId,
                      status: selected.status === 'pending' ? 'open' : 'pending',
                    })}
                    className={cn(
                      'p-2 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      selected.status === 'pending' ? 'text-warning bg-warning/10' : 'text-muted-foreground hover:bg-warning/10 hover:text-warning',
                    )}
                  >
                    <Clock className="w-5 h-5" />
                  </button>
                )}
                {selected.status === 'open' && (
                  <button
                    aria-label={t('inbox.resolve') || 'Resolve'}
                    onClick={() => changeConversation({ id: selectedId, status: 'resolved' })}
                    className="p-2 rounded-xl text-success hover:bg-success/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <CheckCircle2 className="w-5 h-5" />
                  </button>
                )}
                {quickStatusAction(selected.status) === 'reopen' && (
                  <button
                    aria-label={t('inbox.reopen') || 'Reopen'}
                    title={t('inbox.reopen') || 'Reopen'}
                    disabled={reopening}
                    onClick={() => { void reopenSelected(); }}
                    className="p-2 rounded-xl text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    <RotateCcw className="w-5 h-5" />
                  </button>
                )}

                <TranslateThreadButton key={`phone-${selectedId}`} translation={translation} iconOnly className="rounded-xl [&>svg]:h-5 [&>svg]:w-5" />
                <button
                  aria-label={showSidebar ? (t('inbox.hideDetails') || 'Hide details') : (t('inbox.showDetails') || 'Show details')}
                  aria-expanded={showSidebar}
                  onClick={() => setShowSidebar(!showSidebar)}
                  className="p-2 rounded-xl text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Eye className="w-5 h-5" />
                </button>
              </div>
            </div>

            <ThreadTranslationBar translation={translation} />

            <ToastsBelow />
            {/* ── Messages Area ──
                Operator UI convention: "you" (agent/AI) align RIGHT, visitor LEFT.
                Mirrors WhatsApp/Intercom/Crisp behavior so operators read their
                own replies on the side closest to the composer. */}
            <div
              data-inbox="messages"
              className="flex-1 overflow-y-auto px-3 sm:px-4 py-4 bg-background overscroll-contain"
              ref={messagesContainerRef}
              role="log"
              aria-live="polite"
              aria-relevant="additions"
            >
              {/* One wrapper around every row, so a ResizeObserver can watch
                  the content height directly — that is how a late image gets
                  the thread re-pinned instead of leaving the newest message
                  below the fold. */}
              <div ref={messagesContentRef}>
              {threadHasOlder && (
                <div className="flex justify-center pb-3" data-inbox="load-older">
                  <button
                    type="button"
                    className="rounded-full border border-border/60 bg-card px-3 py-1 text-xs text-muted-foreground hover:bg-secondary/60 disabled:opacity-60"
                    disabled={threadLoadingOlder}
                    onClick={() => { void loadOlderMessages(keepScroll.prepare); }}
                  >
                    {threadLoadingOlder ? <Loader2 className="inline h-3 w-3 animate-spin" aria-hidden /> : null}
                    <span className={threadLoadingOlder ? 'ms-1.5' : undefined}>{t('inbox.loadOlder')}</span>
                  </button>
                </div>
              )}
              {threadFailed && !rawMessages && (
                <LoadFailed title={t('inbox.threadLoadFailed')} onRetry={readThreadAgain} />
              )}
              {rawMessages?.map((row, idx) => {
                // Erased at the visitor's request: said in the reader's language wherever the text is used below.
                const erased = erasedMessageText(row, t);
                const msg = erased ? { ...row, body: erased } : row;
                const isVisitor = msg.sender_type === 'contact';
                const isAgent = !isVisitor;
                const isAi = msg.sender_type === 'ai';
                const prev = idx > 0 ? rawMessages[idx - 1] : null;
                const senderKey = (item: typeof msg | null) => {
                  if (!item) return '';
                  if (item.sender_type === 'agent') return `agent:${item.sender_id || 'unknown'}`;
                  if (item.sender_type === 'ai' || item.sender_type === 'bot') return 'ai';
                  if (item.sender_type === 'contact') return `contact:${item.sender_id || selected?.contact_id || 'visitor'}`;
                  return `${item.sender_type}:${item.sender_id || 'system'}`;
                };
                // Day separator — a new calendar day starts a fresh divider.
                const dayKey = (d?: string | null) => (d ? new Date(d).toDateString() : '');
                const showDaySeparator = !prev || dayKey(prev.created_at) !== dayKey(msg.created_at);
                // Channel menu taps (e.g. Telegram bot buttons) are navigation,
                // not conversation content: consecutive taps collapse into a
                // single horizontal strip so they never mix with real messages.
                const isMenuEvent = (m: { metadata?: unknown } | null | undefined) =>
                  String(metaOf(m).channel_menu_event || '') === 'true';
                // What a visitor chose in a guided flow: a card of its own, nobody's bubble.
                const flowRun = (m: { metadata?: unknown }) => (metaOf(m).kind === FLOW_SUMMARY_KIND ? String(metaOf(m).run_id ?? '') : '');
                const stands = (m: typeof msg) => isMenuEvent(m) || !!flowRun(m);
                const sameSenderAsPrev = !!prev
                  && !showDaySeparator
                  && !stands(prev)
                  && !stands(msg)
                  && senderKey(prev) === senderKey(msg);
                const dayLabel = (() => {
                  const d = new Date(msg.created_at);
                  const today = new Date();
                  const yesterday = new Date(Date.now() - 86400000);
                  if (d.toDateString() === today.toDateString()) return t('inbox.today') || 'Today';
                  if (d.toDateString() === yesterday.toDateString()) return t('inbox.yesterday') || 'Yesterday';
                  return formatLongDate(d);
                })();
                const sender = msg as { sender_name?: string | null; sender_avatar?: string | null };
                const senderName = sender.sender_name;
                const senderAvatar = sender.sender_avatar;
                const agentLabel = isAi
                  ? (senderName || t('inbox.aiAssistant') || 'AI assistant')
                  // A channel bot's automated rows (menus) have no person behind them.
                  : msg.sender_type === 'bot'
                    ? (senderName || t('inbox.support') || 'Support')
                    : operatorDisplayName({ name: senderName, known: msg.sender_id ? operatorById.get(msg.sender_id) : null }, t);
                // One identity marker per consecutive sender group. A different
                // operator, AI/visitor switch, or new day starts a fresh group.
                // Identity marker (avatar + name + time) sits *below* the last
                // message of each consecutive sender group.
                const next = idx < (rawMessages?.length || 0) - 1 ? rawMessages[idx + 1] : null;
                const nextStartsNewDay = !!next && dayKey(next.created_at) !== dayKey(msg.created_at);
                const sameSenderAsNext = !!next
                  && !nextStartsNewDay
                  && !stands(next)
                  && !stands(msg)
                  && senderKey(next) === senderKey(msg);
                const showAvatar = !sameSenderAsNext;
                const showMeta = !sameSenderAsNext;
                // Inside a streak, show the timestamp beside the hover actions
                // when this message came notably later than the previous one.
                const timeGapFromPrev = !!prev && sameSenderAsPrev && !showMeta
                  && (new Date(msg.created_at).getTime() - new Date(prev.created_at).getTime()) > 5 * 60 * 1000;
                // Pass A — system call_ended summary renders as a centered
                // pill, not as an operator/visitor bubble.
                const meta = (msg as { metadata?: Record<string, unknown> | null }).metadata || {};

                // Before the first row of a day, whatever kind of row it is.
                const daySeparator = showDaySeparator && (
                  <div data-inbox="day" className="flex items-center gap-3 my-3">
                    <div className="h-px flex-1 bg-border/70" />
                    <span className="text-[11px] font-medium text-muted-foreground px-2.5 py-0.5 rounded-full bg-muted/60 border border-border/50">
                      {dayLabel}
                    </span>
                    <div className="h-px flex-1 bg-border/70" />
                  </div>
                );

                if (isMenuEvent(msg)) {
                  // One strip per day.
                  if (prev && isMenuEvent(prev) && !showDaySeparator) return null;
                  const run: typeof rawMessages = [];
                  for (let i = idx; i < (rawMessages?.length || 0); i++) {
                    if (!isMenuEvent(rawMessages[i]) || dayKey(rawMessages[i].created_at) !== dayKey(msg.created_at)) break;
                    run.push(rawMessages[i]);
                  }
                  return (
                    <Fragment key={msg.id}>
                    {daySeparator}
                    <div className="flex justify-center my-3">
                      <div className="max-w-full">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap px-1">

                          <span className="text-[10px] text-muted-foreground/70 shrink-0">
                            {t('inbox.menuTaps') && !t('inbox.menuTaps').startsWith('inbox.')
                              ? t('inbox.menuTaps')
                              : 'Menu'}
                          </span>
                          {run.map((item) => (
                            <span
                              key={item.id}
                              data-latin-digits=""
                              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-muted/50 border border-border/50 text-[11px] text-muted-foreground whitespace-nowrap"
                            >
                              {item.body}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                    </Fragment>
                  );
                }


                // System notices are stored in English by the server; every
                // one is drawn from its metadata in the app locale, as a
                // centred notice — never an operator bubble with reply and
                // copy, even for a kind this thread does not know yet.
                if (msg.sender_type === 'system') {
                  return (
                    <Fragment key={msg.id}>
                      {daySeparator}
                      <SystemNoticeRow body={msg.body} meta={meta} t={t} />
                    </Fragment>
                  );
                }
                if (flowRun(msg) && selectedId) {
                  return (
                    <Fragment key={msg.id}>
                      {daySeparator}
                      <FlowSummaryRow workspaceId={workspace?.id} conversationId={selectedId} runId={flowRun(msg)} body={msg.body} at={msg.created_at} />
                    </Fragment>
                  );
                }
                const inbound = translation.inboundOf(msg);
                const other = otherTexts.has(msg.id);
                return (
                  <div key={msg.id}>
                  {daySeparator}
                  <div
                    dir="ltr"
                    className={cn(
                      'flex gap-2.5 group items-end',
                      isAgent ? 'flex-row-reverse' : 'flex-row',
                      sameSenderAsPrev ? 'mt-1' : 'mt-3',
                    )}
                  >
                    {/* Avatar column — beside the last bubble of each streak */}
                    {showAvatar ? (
                      isAgent ? (
                        <div data-inbox="agent-avatar" data-ai={isAi || undefined} className={cn(
                          'w-9 h-9 rounded-full flex items-center justify-center shrink-0 mb-5 shadow-sm ring-1 overflow-hidden text-[12px] font-bold',
                          isAi
                            ? 'bg-accent/30 text-accent-foreground ring-accent/40'
                            : 'bg-brand-violet/15 text-brand-violet ring-brand-violet/30',
                        )}
                          title={agentLabel}
                        >
                          {!isAi && senderAvatar ? (
                            <img src={senderAvatar} alt={agentLabel} className="w-full h-full object-cover" />
                          ) : isAi ? (
                            <Bot className="w-[18px] h-[18px]" />
                          ) : (
                            <OperatorSilhouette />
                          )}
                        </div>
                      ) : (
                        <ContactAvatar
                          name={selected?.contacts?.name}
                          email={selected?.contacts?.email}
                          avatarUrl={selected?.contacts?.avatar_url}
                          os={selected?.visitor_os}
                          device={selected?.visitor_device}
                          countryCode={selected?.visitor_country_code}
                          countryName={localizedCountryName(selected?.visitor_country_code, locale, selected?.visitor_country_name)}
                          size="sm"
                          className="mb-5"
                        />
                      )
                    ) : (
                      <div className="w-9 shrink-0" aria-hidden />
                    )}
                    <div className={cn('max-w-[82%] sm:max-w-[75%] flex flex-col min-w-0', isAgent ? 'items-end' : 'items-start')}>
                      <div className={cn('flex items-center gap-1 min-w-0 max-w-full', isAgent ? 'flex-row-reverse' : 'flex-row')}>
                      <div dir={dir} data-inbox="bubble" data-from={isAgent ? 'agent' : 'contact'} className={cn(
                        'min-w-0 text-[14px] leading-[1.7]',
                        (() => {
                          const m = msg as { attachment?: unknown; attachments?: unknown[] | null };
                          const hasAtt = !!(m.attachment || (m.attachments && m.attachments.length));
                          return hasAtt && !(msg.body || '').trim();
                        })()
                          ? 'text-foreground'
                          : cn('rounded-2xl px-4 py-2.5 shadow-sm', isAgent
                            ? 'bg-primary/10 text-foreground border border-primary/20 rounded-br-sm dark:bg-primary/15'
                            : 'bg-secondary text-foreground rounded-bl-sm'),
                      )}>
                        {(() => {
                          const m = msg as { attachment?: MessageAttachment | null; attachments?: MessageAttachment[] | null };
                          const list = (m.attachments && m.attachments.length ? m.attachments : m.attachment ? [m.attachment] : []);
                          if (!list.length) return null;
                          return (
                            <div className="flex flex-col gap-1.5 mb-1">
                              {list.map((a) => (
                                <MessageAttachmentView key={a.id} att={a} t={t} isAgent={isAgent} />
                              ))}
                            </div>
                          );
                        })()}
                        <FileOnTheWay metadata={msg.metadata} since={msg.created_at} t={t} />

                        <MissingFiles files={msg.missing_files} t={t} locale={locale} dir={dir as 'ltr' | 'rtl'} />

                        <TranslatedBubble message={msg} inbound={inbound} both={otherTexts.both} other={other} onToggle={() => otherTexts.toggle(msg.id)}>
                        {(raw: string, written: TextAttributes, below: boolean) => {
                          // Quoted replies arrive as leading "> author: text" lines.
                          const lines = raw.split('\n');
                          const quoteLines: string[] = [];
                          let i = 0;
                          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
                            quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
                            i++;
                          }
                          const rest = lines.slice(i).join('\n').replace(/^\n+/, '');
                          if (!quoteLines.length) {
                            // What the visitor or operator wrote, as written: the
                            // Persian panel's digit conversion is for its own
                            // interface only (I-04), so an order code «A1234»
                            // stays copyable.
                            return raw ? (
                              <p {...written} data-latin-digits="" className={cn((msg as { attachment?: unknown }).attachment && !below ? 'mt-2' : '', 'whitespace-pre-wrap [overflow-wrap:anywhere]')}><MessageText text={raw} /></p>
                            ) : null;
                          }
                          const qText = quoteLines.join('\n').trim();
                          const m = qText.match(/^([^:\n]{1,40}):\s([\s\S]+)$/);
                          const qAuthor = m ? m[1] : null;
                          const qBody = m ? m[2] : qText;
                          return (
                            <>
                              <div className={cn(
                                'rounded-lg px-2.5 py-1.5 mb-1.5 text-[12.5px] leading-[1.6] border-s-2',
                                isAgent
                                  ? 'bg-background/70 border-primary/60 text-muted-foreground'
                                  : 'bg-background/70 border-primary/60 text-muted-foreground',
                              )}>
                                {qAuthor && <div dir="auto" data-latin-digits="" className="[overflow-wrap:anywhere] font-semibold text-[11px] mb-0.5 opacity-90">{qAuthor}</div>}
                                <div dir="auto" data-latin-digits="" className="line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere]">{qBody}</div>
                              </div>
                              {rest && <p {...written} data-latin-digits="" className="whitespace-pre-wrap [overflow-wrap:anywhere]"><MessageText text={rest} /></p>}
                            </>
                          );
                        }}
                        </TranslatedBubble>
                        <ShopMessageNote metadata={msg.metadata} coupons={sendableCoupons} />
                      </div>
                      {/* Side actions — hugging the bubble (shown on hover, and
                          while one of them has the keyboard focus) */}
                      <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                        {timeGapFromPrev && (
                          <bdi dir={dir} className="text-[11px] text-muted-foreground" title={formatDateTime(msg.created_at)}>
                            {formatTime(msg.created_at)}
                          </bdi>
                        )}
                        {msg.can_react && (
                          <ReactionPickerButton
                            reactions={msg.reactions}
                            onToggle={(emoji, on) => react.mutate({ messageId: msg.id, emoji, on })}
                          />
                        )}
                        <button
                          onClick={() => {
                            const author = isAgent
                              ? agentLabel
                              : contactDisplayName(selected?.contacts, selected?.contact_id ?? selectedId, t, selected?.visitor_network?.geo, locale);
                            const snippet = String(msg.body || '').replace(/\s*\n+\s*/g, ' ').trim().slice(0, 180);
                            setMessage((prevDraft) => `> ${author}: ${snippet}\n\n${prevDraft}`);
                          }}
                          className="text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted/60"
                          aria-label={t('inbox.reply') || 'Reply'}
                          title={t('inbox.reply') || 'Reply'}
                        >
                          <CornerUpLeft className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => { void copyWithToast(shownText(msg, inbound, other, otherTexts.both).text, t('inbox.copied'), t('common.copyFailed')); }}
                          className="text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted/60"
                          aria-label={t('inbox.copy') || 'Copy message'}
                          title={t('inbox.copy') || 'Copy message'}
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <TranslateMessageButton
                          inbound={inbound}
                          className="text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted/60"
                        />
                      </div>
                      </div>
                      {/* Reactions: the operators' on a visitor's message (each
                          chip toggles this operator's own), the visitor's ❤️
                          on a team message (shown only). */}
                      {msg.reactions?.length ? (
                        <MessageReactionChips
                          reactions={msg.reactions}
                          canToggle={!!msg.can_react}
                          onToggle={(emoji, on) => react.mutate({ messageId: msg.id, emoji, on })}
                          align={isAgent ? 'end' : 'start'}
                        />
                      ) : null}
                      {isAgent && (
                        <ReplyNotDelivered metadata={meta} channel={metaOf(selected).channel} showReason={showMeta} className="text-start" />
                      )}
                      {/* Name + time strip below the LAST bubble of a streak */}
                      {showMeta && (
                        <div className={cn(
                          'flex items-center gap-1.5 mt-1',
                          isAgent ? 'flex-row-reverse' : 'flex-row',
                        )}>
                          <div dir={dir} className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                            <span className="font-medium">
                              <bdi>
                                {isAgent
                                  ? agentLabel
                                  : contactDisplayName(selected?.contacts, selected?.contact_id ?? selectedId, t, selected?.visitor_network?.geo, locale)}
                              </bdi>
                            </span>
                            {isAi && (
                              <span className="px-1.5 py-px rounded bg-accent/40 text-accent-foreground text-[10px] font-semibold uppercase tracking-wide">
                                {t('inbox.auto') || 'AUTO'}
                              </span>
                            )}
                            <span className="opacity-30">•</span>
                            <bdi title={formatDateTime(msg.created_at)}>{formatTime(msg.created_at)}</bdi>
                          </div>
                          {msg.id === seenMessageId && (
                            <span data-inbox="seen" className="text-[11px] text-primary/70 font-medium flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5" /> {t('inbox.seen') || 'Seen'}
                            </span>
                          )}
                        </div>
                      )}
                      {/* Inside a streak the strip is on its last bubble; the
                          visitor's "Seen" stays on the message they read. */}
                      {!showMeta && msg.id === seenMessageId && (
                        <span data-inbox="seen" className="mt-1 text-[11px] text-primary/70 font-medium flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" /> {t('inbox.seen') || 'Seen'}
                        </span>
                      )}
                    </div>
                  </div>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
              </div>
            </div>

            {/* ── Visitor typing indicator ── */}
            {visitorTypingActive && (
              <div className="px-4 py-1.5 text-[11px] text-muted-foreground flex items-center gap-2 bg-background border-t border-border/40" dir={dir}>
                <span className="inline-flex gap-0.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-primary/60 animate-bounce" style={{ animationDelay: '0ms' }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-primary/60 animate-bounce" style={{ animationDelay: '150ms' }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-primary/60 animate-bounce" style={{ animationDelay: '300ms' }} />
                </span>
                <span>
                  <bdi>{contactDisplayName(selected?.contacts, selected?.contact_id ?? selectedId, t, selected?.visitor_network?.geo, locale)}</bdi> {t('inbox.visitorTyping') || 'typing…'}
                </span>
              </div>
            )}

            {/* ── Input Area ── */}
            <div
              data-inbox="composer"
              // The AI's box is tall: on a small phone it scrolls. The reply box may not, its pickers open above it.
              className={cn('border-t border-border px-3 py-3 bg-card/60', aiManagedConversation ? 'min-h-0 overflow-y-auto' : 'shrink-0')}
              style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
              dir={dir}
            >
              {/* Phase 2 — AI Agent suggestion card (suggest_only mode).
                  Visitor never sees this. "Send now" delivers as a normal
                  operator message, not as an AI message. */}
              {selectedId && !aiManagedConversation && (
                <AiSuggestionCard
                  conversationId={selectedId}
                  dir={dir}
                  t={t}
                  onInsert={(text) => {
                    setMessage((prev) => (prev ? `${prev}\n${text}` : text));
                    requestAnimationFrame(() => {
                      messageInputRef.current?.focus();
                    });
                  }}
                  sendAction={sendAction}
                  onSendNow={sendSuggestion}
                />
              )}
              {selectedId && !aiManagedConversation && (
                <div className="mb-2 flex items-start gap-2 flex-wrap">
                  {workspace?.id && operatorAssistAllowed && (
                    <div className="[&>div]:mb-0">
                      <OperatorAssistPanel
                        key={selectedId}
                        workspaceId={workspace.id}
                        conversationId={selectedId}
                        composerHasText={!!message.trim()}
                        dir={dir}
                        onInsert={(text, mode) => {
                          setMessage((prev) =>
                            mode === 'append' && prev
                              ? `${prev}\n\n---\nAI draft:\n${text}`
                              : text,
                          );
                          requestAnimationFrame(() => messageInputRef.current?.focus());
                        }}
                      />
                    </div>
                  )}
                  {/* Send mode lives on the Send button itself (split button). */}

                </div>
              )}

              {/* Human Guidance UX — composer mode switch. Only while the AI
                  still owns the conversation; a human takeover hides it. */}
              {/* AI-managed conversations are guidance-only: the operator
                  steers the AI instead of replying or using AI drafts. */}
              {selectedId && aiManagedConversation && (
                <div className="mb-2 inline-flex items-center gap-1 rounded-lg border border-border/60 bg-secondary/40 px-2.5 py-1 text-[11px] font-medium text-primary">
                  <Bot className="w-3.5 h-3.5" />
                  {t('inbox.guidance.modeGuide')}
                </div>
              )}

              {channelOff && (
                <ChannelOffNotice
                  channel={selectedChannel}
                  role={wsRole}
                  t={t}
                  dir={dir as 'ltr' | 'rtl'}
                />
              )}

              {selectedId && aiManagedConversation ? (
                <GuidanceComposer
                  key={selectedId}
                  workspaceId={workspace?.id ?? ''}
                  conversationId={selectedId}
                  customer={customer}
                  onScreen={onScreen}
                  dir={dir as 'ltr' | 'rtl'}
                  answeringRequestId={guidanceRequestId}
                  // Only the question that was answered: another one may be chosen by then.
                  onClearAnsweringRequest={() => setGuidanceRequestId((id) => (id === guidanceRequestId ? null : id))}
                  onChanged={() => setGuidanceRefresh((n) => n + 1)}
                />
              ) : (
              <>
              {selectedClosed && (
                <ClosedConversationNotice
                  onReopen={() => { void reopenSelected(); }}
                  pending={reopening}
                  t={t}
                  dir={dir}
                />
              )}
              <OutgoingPreview
                translation={translation}
                // A file still uploading, or that failed, holds the box's reply back.
                disabled={sending || reopening || (outgoing.slot === 'draft' && !composer.canSend)}
                enterSends
                onUsed={() => messageInputRef.current?.focus()}
                onSendTranslation={() => { void sendPreviewed(); }}
                onSendOriginal={() => { void sendPreviewedOriginal(); }}
              />
              {/* Pending attachment chip */}
              {att.status !== 'idle' && (
                <div className="mb-2 flex items-center gap-2 rounded-lg border border-border bg-secondary/40 px-2.5 py-2">
                  <div className="w-8 h-8 rounded-md bg-background flex items-center justify-center shrink-0 text-muted-foreground">
                    {att.mimeType.startsWith('image/')
                      ? <ImageIcon className="w-4 h-4" />
                      : <FileText className="w-4 h-4" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div dir="auto" className="text-[12px] font-medium text-foreground truncate">{att.fileName}</div>
                    <div className="text-[10px] text-muted-foreground flex items-center gap-1.5">
                      <span>{humanSize(att.sizeBytes, locale)}</span>
                      <span className="opacity-40">•</span>
                      <span className={cn(
                        att.status === 'error' ? 'text-destructive' :
                        att.status === 'ready' ? 'text-success' : 'text-muted-foreground'
                      )}>
                        {att.status === 'uploading' && (t('inbox.attachUploading') || 'Uploading…')}
                        {att.status === 'ready' && (t('inbox.attachReady') || 'Ready to send')}
                        {att.status === 'error' && (att.error || t('inbox.attachUploadFailed') || 'Upload failed')}
                      </span>
                    </div>
                    {att.status === 'uploading' && (
                      <Progress value={att.progress} className="h-1 mt-1.5" />
                    )}
                  </div>
                  {att.status === 'error' && (
                    <button
                      onClick={retryUpload}
                      className="text-[11px] font-medium text-primary hover:underline px-1.5"
                    >
                      {t('inbox.attachRetry') || 'Retry'}
                    </button>
                  )}
                  <button
                    onClick={removeAttachment}
                    className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-destructive transition-colors shrink-0"
                    aria-label={t('inbox.attachRemove') || 'Remove'}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              <div data-inbox="composer-box" className={cn(
                'relative flex gap-1 items-end rounded-xl border bg-background p-1.5 transition-shadow shadow-sm',
                'border-border focus-within:border-primary/40 focus-within:ring-2 focus-within:ring-primary/15',
              )}>
                <CannedResponsePicker
                  ref={pickerRef}
                  workspaceId={workspace?.id}
                  locale={replyLocale}
                  query={pickerQuery}
                  open={pickerOpen}
                  slashMode={pickerSlash}
                  onSelect={insertCanned}
                  onQueryChange={setPickerQuery}
                  onClose={closePicker}
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain"
                  onChange={onFilePicked}
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={att.status === 'uploading'}
                  className="h-9 w-9 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors shrink-0 self-center disabled:opacity-40 disabled:cursor-not-allowed"
                  title={t('inbox.attachFile') || 'Attach file'}
                  aria-label={t('inbox.attachFile') || 'Attach file'}
                >
                  <Paperclip className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (pickerOpen && !pickerSlash) { closePicker(); return; }
                    setPickerSlash(false);
                    setPickerQuery('');
                    slashAnchorRef.current = null;
                    setPickerOpen(true);
                  }}
                  className={cn(
                    'h-9 w-9 flex items-center justify-center rounded-lg transition-colors shrink-0 self-center',
                    pickerOpen && !pickerSlash
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted-foreground hover:text-foreground hover:bg-secondary',
                  )}
                  title={t('inbox.cannedResponsesTip') || 'Canned responses'}
                  aria-label={t('inbox.cannedResponses') || 'Canned responses'}
                >
                  <Zap className="w-[18px] h-[18px]" />
                </button>
                {selectedChannel === 'widget' && selectedId && (
                  <SendFormMenu workspaceId={workspace?.id} conversationId={selectedId} disabled={sending || reopening} onSend={sendForm} />
                )}
                {selectedChannel === 'widget' && selectedId && (
                  <SendCouponMenu coupons={sendableCoupons} conversationId={selectedId} disabled={sending || reopening} onSend={sendCoupon} />
                )}
                <Textarea
                  ref={messageInputRef}
                  placeholder={t('inbox.typeMessage') || 'Type a message...'}
                  value={message}
                  onChange={e => onMessageChange(e.target.value)}
                  onSelect={() => {
                    // Re-evaluate trigger on caret moves.
                    const ta = messageInputRef.current;
                    if (!ta) return;
                    const trig = detectSlashTrigger(ta.value, ta.selectionStart ?? 0);
                    if (trig) {
                      slashAnchorRef.current = trig.anchor;
                      setPickerSlash(true); setPickerOpen(true); setPickerQuery(trig.query);
                    } else if (pickerSlash) {
                      closePicker();
                    }
                  }}
                  onKeyDown={e => {
                    // Enter that picks a word of an input method (Japanese, Chinese, Korean) is not "send".
                    if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) return;
                    // Held down it never sends: what one press translated is seen before another sends it.
                    if (e.key === 'Enter' && !e.shiftKey && e.repeat) { e.preventDefault(); return; }
                    // Picker key handling takes precedence when open.
                    if (pickerOpen && pickerSlash) {
                      if (e.key === 'ArrowDown') { if (pickerRef.current?.moveHighlight(1)) { e.preventDefault(); return; } }
                      else if (e.key === 'ArrowUp') { if (pickerRef.current?.moveHighlight(-1)) { e.preventDefault(); return; } }
                      else if (e.key === 'Enter' || e.key === 'Tab') {
                        if (pickerRef.current?.commit()) { e.preventDefault(); return; }
                      } else if (e.key === 'Escape') { e.preventDefault(); closePicker(); return; }
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  className="min-h-[36px] max-h-32 resize-none border-0 bg-transparent text-[14px] leading-relaxed placeholder:truncate focus-visible:ring-0 px-1.5 py-1.5"
                  rows={1}
                  // Translated: written in the operator's language, whichever way the panel's own runs.
                  dir={translation.gate === 'on' && message ? 'auto' : dir}
                />
                {/* Send — split button: main action + mode chooser. */}
                <div data-inbox="send-split" className="flex items-stretch shrink-0 rounded-lg overflow-hidden">
                  <Button
                    onClick={() => handleSend()}
                    disabled={sendDisabled}
                    title={sendTitle}
                    aria-label={sendTitle}
                    data-inbox="send"
                    className="h-9 gap-1.5 px-2.5 rounded-none transition-transform active:scale-95"
                  >
                    {sending || reopening
                      ? <Loader2 className="w-4 h-4 animate-spin" />
                      : translates && outgoing.draftState === 'none'
                        ? <Languages className="w-4 h-4" />
                        : <Send className="w-4 h-4 rtl:-scale-x-100" />}
                    <span className="hidden md:inline text-[11px] font-medium max-w-[9rem] truncate">
                      {translates
                        ? t(outgoing.draftState === 'ready' ? 'messageTranslation.preview.send' : 'messageTranslation.preview.previewShort')
                        : selectedClosed ? t('inbox.reopenAndSend') : sendActionMeta[sendAction].short}
                    </span>

                  </Button>
                  <DropdownMenu open={sendMenuOpen} onOpenChange={setSendMenuOpen}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        disabled={sending}
                        aria-label={t('inbox.sendActions') || 'Send actions'}
                        className="h-9 w-7 px-0 rounded-none border-s border-primary-foreground/20"
                      >
                        {sendMenuOpen
                          ? <ChevronDown className="w-3.5 h-3.5" />
                          : <ChevronUp className="w-3.5 h-3.5" />}
                      </Button>

                    </DropdownMenuTrigger>
                    <DropdownMenuContent align={dir === 'rtl' ? 'start' : 'end'} side="top" className="w-64">
                      <DropdownMenuLabel className="text-[11px] text-muted-foreground">
                        {t('inbox.sendActions') || 'Send actions'}
                      </DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      {(['none', 'wait_for_customer', 'resolve'] as PostSendAction[]).map((a) => {
                        const Icon = sendActionMeta[a].icon;
                        const active = a === sendAction;
                        return (
                          <DropdownMenuItem
                            key={a}
                            onSelect={() => {
                              chooseSendAction(a);
                              // Picking an action with a draft ready sends
                              // right away — the operator expects one click,
                              // not "choose, then press Send".
                              if (!sendDisabled) void handleSend(a);
                            }}

                            className="gap-2 items-start"
                          >
                            <Icon className={cn('w-4 h-4 mt-0.5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
                            <div className="min-w-0">
                              <div className={cn('text-[12px]', active && 'font-semibold text-primary')}>
                                {sendActionMeta[a].label}
                              </div>
                              <div className="text-[10px] text-muted-foreground leading-snug">
                                {sendActionMeta[a].hint}
                              </div>
                            </div>
                          </DropdownMenuItem>
                        );
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>


              </div>
              <div data-inbox="composer-hints" className="text-[10px] text-muted-foreground/60 mt-1.5 px-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                {([['Enter', 'inbox.enterToSend'], ['Shift+Enter', 'inbox.hintNewLine'], ['/', 'inbox.hintShortcuts']] as const).map(([key, does], index, all) => (
                  <span key={key} className="flex items-center gap-2">
                    <kbd className="px-1 py-0.5 rounded bg-secondary/60 border border-border/40 text-[9px] font-mono font-semibold">{key}</kbd>
                    {t(does)}
                    {index < all.length - 1 && <span className="opacity-30">·</span>}
                  </span>
                ))}
              </div>
              </>
              )}
            </div>
          </>
        )}
      </div>

      {/* ═══════ RIGHT: Contact Sidebar ═══════
          A column of its own where the thread keeps its room beside it, else
          a drawer over the thread (from inline-end; a tap beside it closes). */}
      {selected && !selected.locked_by_retention && showSidebar && (
        <>
          {!detailsBeside ? (
            <button
              type="button"
              aria-label={t('inbox.closePanel') || 'Close panel'}
              onClick={() => setShowSidebar(false)}
              data-inbox="info-backdrop"
              className="fixed inset-0 z-40 bg-foreground/30 backdrop-blur-[2px] animate-in fade-in"
            />
          ) : (
          /* Resize divider — real flex column so the whole panel resizes */
          <div
            data-inbox="resize"
            onPointerDown={(event) => {
              event.preventDefault();
              (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
              sidebarResizeStartRef.current = { pointerX: event.clientX, width: sidebarWidth };
              setIsResizingSidebar(true);
            }}
            onPointerMove={(event) => {
              if (!isResizingSidebar) return;
              const delta = event.clientX - sidebarResizeStartRef.current.pointerX;
              const next = sidebarResizeStartRef.current.width + (dir === 'rtl' ? delta : -delta);
              setSidebarWidth(Math.min(maxDetailsWidth, Math.max(MIN_DETAILS_WIDTH, next)));
            }}
            onPointerUp={(event) => {
              (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
              setIsResizingSidebar(false);
            }}
            onDoubleClick={() => setSidebarWidth(Math.min(300, maxDetailsWidth))}
            className={cn(
              'shrink-0 w-1.5 cursor-col-resize touch-none select-none z-30 bg-border/40 hover:bg-primary/40 transition-colors',
              isResizingSidebar && 'bg-primary/60'
            )}
            role="separator"
            aria-orientation="vertical"
          />
          )}
          <div
            data-inbox="info"
            data-drawer={!detailsBeside || undefined}
            className={cn(
              'flex border-s border-border flex-col bg-card shrink-0 overflow-hidden',
              !detailsBeside && 'fixed top-0 bottom-0 z-50 w-[300px] max-w-[88vw] shadow-elevated',
              !detailsBeside && (dir === 'rtl' ? 'left-0' : 'right-0'),
            )}
            style={detailsBeside ? {
              width: sidebarWidth,
              minWidth: sidebarWidth,
              maxWidth: sidebarWidth,
              flexBasis: sidebarWidth,
              flexGrow: 0,
              flexShrink: 0,
            } : undefined}
          >


          {/* Invitation-first call entry point (replaces legacy queue dock + panel) */}
          {/* An invitation is a card in the website's chat: neither a channel nor the support window shows one. */}
          {workspace?.id && selectedId && !isBotProvider(selectedChannel) && selectedChannel !== 'platform_support' && (
            <div data-inbox="info-call" className="p-2.5 border-b border-border bg-card/40">
              <SidebarCallCard
                workspaceId={workspace.id}
                conversationId={selectedId}
                contactName={selected?.contacts?.name ?? null}
              />
            </div>
          )}
          {/* Sidebar tabs */}
          <div data-inbox="info-tabs" className="flex border-b border-border bg-card/60">
            {([
              { id: 'info' as SidebarTab, label: t('inbox.info') || 'Info', icon: User },
              { id: 'activity' as SidebarTab, label: t('inbox.activity') || 'Activity', icon: Clock },
            ]).map(tab => (
              <button
                key={tab.id}
                data-active={sidebarTab === tab.id}
                onClick={() => setSidebarTab(tab.id)}
                className={cn(
                  'flex-1 flex items-center justify-center gap-1.5 py-3 text-[12.5px] font-semibold transition-all border-b-2',
                  sidebarTab === tab.id
                    ? 'border-primary text-primary bg-primary/5'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                <tab.icon className="w-4 h-4" />
                {tab.label}
              </button>
            ))}
            {/* The drawer closes from its own corner too. */}
            {!detailsBeside && (
              <button
                type="button"
                data-inbox="info-close"
                aria-label={t('inbox.closePanel') || 'Close panel'}
                title={t('inbox.closePanel') || 'Close panel'}
                onClick={() => setShowSidebar(false)}
                className="mx-1.5 my-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <ScrollArea className="flex-1 [&>div>div]:!block">
            {sidebarTab === 'info' && (
              <div data-inbox="info-body" className="p-3 space-y-2.5" dir={dir}>
                {/* Contact Hero */}
                <div data-inbox="info-hero" className="rounded-xl bg-gradient-to-b from-primary/5 to-transparent border border-border/50 p-4">
                  <div className="flex items-center gap-3">
                    <div className="relative shrink-0">
                      <ContactAvatar
                        name={selected.contacts?.name}
                        email={selected.contacts?.email}
                        avatarUrl={selected.contacts?.avatar_url}
                        os={selected?.visitor_os}
                        device={selected?.visitor_device}
                        countryCode={selected?.visitor_country_code}
                        countryName={localizedCountryName(selected?.visitor_country_code, locale, selected?.visitor_country_name)}
                        size="lg"
                        ringClassName="ring-2 ring-primary/20"
                      />
                      {presenceMark}
                    </div>
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        dir="auto"
                        onClick={openContactProfile}
                        disabled={!selected?.contact_id || !contactsInPlan || contactLocked}
                        title={t('inbox.openContact') || 'View contact'}
                        className="block w-full text-[15px] font-bold text-foreground truncate hover:text-primary transition-colors disabled:hover:text-foreground disabled:cursor-default"
                      >
                        {contactDisplayName(selected.contacts, selected?.contact_id ?? selectedId, t, selected?.visitor_network?.geo, locale)}
                      </button>
                      <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                        <span className={cn('text-[11px] px-2 py-0.5 rounded-full border font-medium', statusColors[selected.status ?? 'open'])}>
                          {statusLabels[selected.status ?? 'open']}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Quick actions — spam + resolve, right under the profile */}
                  <div className="mt-3 flex items-center gap-2">
                    {selected?.visitor_blocked_at ? null : selected?.is_spam ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 flex-1 px-2 text-[11.5px] font-semibold"
                        onClick={async () => {
                          if (!workspace?.id || !selectedId) return;
                          movedByMe(selectedId);
                          try {
                            await conversationsApi.unmarkSpam({ workspace_id: workspace.id, conversation_id: selectedId });
                            toast({ title: t('inbox.removedFromSpam') || 'Removed from spam' });
                            qc.invalidateQueries({ queryKey: ['conversations', workspace.id] });
                          } catch (e) {
                            toast({ title: t('inbox.actionFailed') || 'Action failed', description: errorText(e) || '—', variant: 'destructive' });
                          }
                        }}
                      >
                        <ShieldOff className={cn('w-3.5 h-3.5', dir === 'rtl' ? 'ml-1' : 'mr-1')} />
                        {t('inbox.notSpam') || 'Not spam'}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 flex-1 px-2 text-[11.5px] font-semibold text-muted-foreground hover:text-warning hover:border-warning/40"
                        onClick={async () => {
                          if (!workspace?.id || !selectedId) return;
                          movedByMe(selectedId);
                          try {
                            await conversationsApi.markSpam({ workspace_id: workspace.id, conversation_id: selectedId });
                            toast({
                              title: t('inbox.markedSpamTitle') || 'Marked as spam',
                              description: t('inbox.markedSpamDesc') || 'Conversation moved to Spam.',
                            });
                            qc.invalidateQueries({ queryKey: ['conversations', workspace.id] });
                          } catch (e) {
                            toast({ title: t('inbox.actionFailed') || 'Action failed', description: errorText(e) || '—', variant: 'destructive' });
                          }
                        }}
                      >
                        <Ban className={cn('w-3.5 h-3.5', dir === 'rtl' ? 'ml-1' : 'mr-1')} />
                        {t('inbox.markSpam') || 'Mark as spam'}
                      </Button>
                    )}
                    {quickStatusAction(selected.status) === 'reopen' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        data-inbox="reopen"
                        className="h-8 flex-1 px-2 text-[11.5px] font-semibold"
                        disabled={reopening}
                        onClick={() => { void reopenSelected(); }}
                      >
                        <RotateCcw className={cn('w-3.5 h-3.5', dir === 'rtl' ? 'ml-1' : 'mr-1')} />
                        {t('inbox.reopen') || 'Reopen'}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        data-inbox="resolve"
                        className="h-8 flex-1 px-2 text-[11.5px] font-semibold bg-success/10 border-success/20 text-success hover:bg-success/20"
                        onClick={() => changeConversation({ id: selectedId, status: 'resolved' })}
                      >
                        <CheckCircle2 className={cn('w-3.5 h-3.5', dir === 'rtl' ? 'ml-1' : 'mr-1')} />
                        {t('inbox.resolve') || 'Resolve'}
                      </Button>
                    )}
                  </div>

                  {workspace?.id && selectedId && metaOf(selected).channel !== 'platform_support' && (
                    <VisitorSafetyActions
                      key={selectedId}
                      workspaceId={workspace.id}
                      conversationId={selectedId}
                      blocked={!!selected?.visitor_blocked_at}
                      onMoving={() => movedByMe(selectedId)}
                      onChanged={() => { void qc.invalidateQueries({ queryKey: ['conversations', workspace.id] }); }}
                    />
                  )}

                  {/* Awaiting-customer-reply parking. The thread leaves the
                      active queue until the customer writes again — the
                      server flips it back to Open automatically. */}
                  {(selected.status === 'open' || selected.status === 'pending') && (
                    <div className="mt-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className={cn(
                          'h-8 w-full px-2 text-[11.5px] font-semibold transition-colors',
                          selected.status === 'pending'
                            ? 'bg-warning/15 border-warning/30 text-warning hover:bg-warning/25'
                            : '',
                        )}
                        title={
                          selected.status === 'pending'
                            ? (t('inbox.awaitingReplyActiveHint') || 'Waiting for the customer. Returns to Active automatically when they reply.')
                            : (t('inbox.markAwaitingReplyHint') || 'Park this thread until the customer replies.')
                        }
                        onClick={() => changeConversation({
                          id: selectedId,
                          status: selected.status === 'pending' ? 'open' : 'pending',
                        })}
                      >
                        <Clock className={cn('w-3.5 h-3.5', dir === 'rtl' ? 'ml-1' : 'mr-1')} />
                        {selected.status === 'pending'
                          ? (t('inbox.backToActive') || 'Back to Active')
                          : (t('inbox.markAwaitingReply') || 'Awaiting customer reply')}
                      </Button>
                    </div>
                  )}
                </div>


                {/* Contact Details (Art leaves the card out when there is no email:
                    its rows join the profile card, inbox.css). */}
                {(!isArt || !!(selected.contacts?.email || typedEmail || typedPhone)) && (
                <div data-inbox-fact="email" className="rounded-xl border border-border/50 bg-card/60 divide-y divide-border/20">
                  {selected.contacts?.email && (
                    <div className="flex items-center gap-2.5 px-3 py-2.5 group/row hover:bg-secondary/20">
                      <Mail className="w-4 h-4 text-primary shrink-0" />
                      <span data-latin-digits="" className="text-[12.5px] text-foreground truncate flex-1 font-medium" dir="ltr">{selected.contacts.email}</span>
                      <button
                        onClick={() => { void copyWithToast(selected.contacts?.email || '', t('inbox.copiedShort'), t('common.copyFailed')); }}
                        className="opacity-0 group-hover/row:opacity-100 text-muted-foreground hover:text-foreground"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  {([[Mail, 'contacts.emailUnconfirmed', typedEmail], [Phone, 'contacts.phoneUnconfirmed', typedPhone]] as const).map(([Icon, label, value]) => value && (
                    <div key={label} data-inbox="typed-row" className="flex items-center gap-2.5 px-3 py-2.5">
                      <Icon className="w-4 h-4 text-muted-foreground shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] text-muted-foreground">{t(label)}</div>
                        <div data-latin-digits="" dir="ltr" className="truncate text-[12.5px] font-medium text-foreground rtl:text-right">{value}</div>
                      </div>
                    </div>
                  ))}
                </div>
                )}

                {/* Provider-side identity (Telegram & other channels). */}
                <ChannelIdentityCard
                  metadata={{
                    ...((selected?.contacts?.metadata as Record<string, unknown> | null | undefined) || {}),
                    ...((metaOf(selected).channel ? { channel: metaOf(selected).channel } : {}) as Record<string, unknown>),
                    // The app this conversation was written from, over the contact's latest.
                    ...(metaOf(selected).client_platform ? { client_platform: metaOf(selected).client_platform } : {}),
                  }}
                  t={t}
                  dir={dir === 'rtl' ? 'rtl' : 'ltr'}
                />

                {/* Canonical visitor network identity (shared with Call Center
                    and the Visitors drawer — one endpoint, one policy). */}
                <VisitorNetworkCard
                  workspaceId={workspace?.id}
                  reference={{ conversationId: selectedId }}
                  t={t}
                  dir={dir === 'rtl' ? 'rtl' : 'ltr'}
                  locale={locale}
                />

                {/* Stats */}
                <div data-inbox-fact="stats" className="rounded-xl border border-border/50 bg-card/60 p-2.5">
                  <div className="grid grid-cols-2 gap-1.5">
                    <div className="bg-secondary/30 rounded-lg py-2 px-2 text-center border border-border/20">
                      {/* The messages loaded; "+" while earlier ones are not. */}
                      <div className="text-lg font-extrabold text-foreground tabular-nums">{rawMessages ? `${rawMessages.length}${threadHasOlder ? '+' : ''}` : '—'}</div>
                      <div className="text-[11px] text-muted-foreground">{t('inbox.messages') || 'Messages'}</div>
                    </div>
                    <div className="bg-secondary/30 rounded-lg py-2 px-2 text-center border border-border/20">
                      <div className="text-[13px] font-extrabold text-foreground">{selected.created_at ? timeAgo(selected.created_at) : '—'}</div>
                      <div className="text-[11px] text-muted-foreground">{t('inbox.started')}</div>
                    </div>
                  </div>
                </div>

                {/* The visitor's ticket this conversation is. */}
                {selected.ticket && <TicketCard ticket={selected.ticket} />}

                {/* Tags */}
                {selected.tags && selected.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selected.tags.map((tag: string) => (
                      <span key={tag} data-latin-digits="" className="text-xs px-2 py-1 rounded-lg bg-secondary/40 text-muted-foreground border border-border/40 font-medium">
                        <Hash className="w-3 h-3 inline text-primary/50" />{tagLabel(tag, t)}
                      </span>
                    ))}
                  </div>
                )}

                {/* vNext — private operator guidance while the AI is handling this. */}
                {selectedId && (
                  <AiGuidancePanel
                    key={`guidance-${selectedId}`}
                    conversationId={selectedId}
                    aiManaged={aiManagedConversation}
                    dir={dir as 'ltr' | 'rtl'}
                    refreshToken={guidanceRefresh}
                    onAnswerRequest={(requestId) => {
                      setGuidanceRequestId(requestId);
                      setComposerMode('guide');
                    }}
                  />
                )}

                {/* What the visitor filled in, before the chat and in it. */}
                {selectedChannel === 'widget' && selectedId && (
                  <>
                    <FormAnswersCard key={`answers-${selectedId}`} workspaceId={workspace?.id} conversationId={selectedId} refreshToken={formAnswersToken} />
                    <FlowRunsCard key={`flows-${selectedId}`} workspaceId={workspace?.id} conversationId={selectedId} refreshToken={flowRunsToken} />
                  </>
                )}

                {/* Phase 3 — Editable action panel */}
                <ConversationActionPanel
                  key={`actions-${selectedId}`}
                  conversationId={selectedId!}
                  workspaceId={workspace?.id ?? ''}
                  status={selected.status ?? 'open'}
                  priority={selected.priority ?? 'normal'}
                  assignedTo={selected.assigned_to ?? null}
                  departmentId={selected.department_id ?? null}
                  departmentName={departmentNameOf(selected, departmentNames)}
                  viewerId={user?.id ?? null}
                  viewerRole={wsRole ?? null}
                  locale={locale}
                  tags={selected.tags ?? []}
                  onMutate={(vars) => changeConversation({ id: selectedId!, ...vars })}
                  onAssign={() => movedByMe(selectedId!)}
                  isPending={updateConv.isPending}
                  t={t}
                  dir={dir}
                />
                <div className="rounded-xl border border-border/50 bg-card/60 px-3 py-2 flex items-center justify-between">
                  <span className="text-[12px] text-muted-foreground">{t('inbox.created') || 'Created'}</span>
                  <bdi className="text-[12px] font-medium text-foreground">
                    {selected.created_at ? formatLongDate(selected.created_at) : '—'}
                  </bdi>
                </div>
              </div>
            )}

            {sidebarTab === 'activity' && selectedId && workspace?.id && (
              <ConversationActivityPanel
                key={selectedId}
                conversationId={selectedId}
                workspaceId={workspace.id}
                currentUserId={user?.id ?? null}
                t={t}
                dir={dir}
              />
            )}
          </ScrollArea>
        </div>
        </>
      )}
      <ContactDrawer
        contactId={contactDrawerId}
        open={!!contactDrawerId}
        onOpenChange={(o) => { if (!o) setContactDrawerId(null); }}
      />
    </div>
  );
}

/**
 * A chat older than the plan's retention (phase 4) in the list: the server
 * sent no preview, so the row is a blurred placeholder that cannot be opened.
 * A message from the visitor moves it back in, unlocked.
 */
function LockedConversationRow({ id, title, badge, tooltip, dir }: {
  id: string;
  title: string;
  badge: string;
  tooltip: string;
  dir: 'ltr' | 'rtl';
}) {
  return (
    <div
      data-conv-id={id}
      data-inbox="row"
      data-state="locked"
      aria-disabled="true"
      title={tooltip}
      className="relative px-3 py-3 border-b border-border/30 cursor-not-allowed select-none"
      dir={dir}
    >
      <div className="flex items-start gap-3 pointer-events-none">
        <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center shrink-0">
          <Lock className="w-4 h-4 text-muted-foreground" />
        </div>
        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[14px] font-medium text-muted-foreground blur-[2px]">{title}</span>
            <span className="inline-flex items-center gap-1 text-[10.5px] px-1.5 py-0.5 rounded-md font-medium bg-warning/10 text-warning shrink-0">
              <Lock className="w-3 h-3" />{badge}
            </span>
          </div>
          <span aria-hidden className="block h-3 w-3/4 rounded bg-muted-foreground/15 blur-sm" />
        </div>
      </div>
    </div>
  );
}

/** What a locked chat shows instead of its thread (a deep link to it, for one). */
function LockedConversationPanel({ title, desc, upgrade, back, onUpgrade, onBack, dir }: {
  title: string;
  desc: string;
  upgrade: string;
  back: string;
  onUpgrade: () => void;
  onBack: () => void;
  dir: 'ltr' | 'rtl';
}) {
  return (
    <div data-inbox="locked" className="flex-1 flex flex-col items-center justify-center gap-4 bg-background px-6 text-center" dir={dir}>
      <div className="w-14 h-14 rounded-2xl bg-warning/10 flex items-center justify-center">
        <Lock className="h-6 w-6 text-warning" />
      </div>
      <div className="space-y-1.5 max-w-sm">
        <h2 className="text-lg font-semibold text-foreground">{title}</h2>
        <p className="text-sm text-muted-foreground">{desc}</p>
      </div>
      <div className="flex items-center gap-2">
        <Button onClick={onUpgrade}>{upgrade}</Button>
        <Button variant="outline" onClick={onBack}>{back}</Button>
      </div>
    </div>
  );
}
