import { useParams, useNavigate, Link } from 'react-router-dom';
import { useTranslation, type TranslationKey } from '@/i18n';
import { formatDateTime, formatRelative } from '@/lib/date';
import { useContact, useContactConversations, useUpdateContact, useDeleteContact } from '@/hooks/useContacts';
import { isPlanLockedError } from '@/lib/contacts-api';
import { useContactCalls, useContactChannels, type ContactCall } from '@/hooks/useContactChannels';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  ArrowLeft, ArrowRight, Mail, Phone, MapPin, Building2, Calendar, MessageSquare,
  Trash2, Edit3, Save, X, Loader2, Activity, User as UserIcon, StickyNote, Clock, Tag, Bot,
  PhoneCall, Video, Mic, Timer, Hourglass,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import {
  contactSaveError, getDisplayName,
  getCompanyFromMetadata, getLocalizedLocation, getUnconfirmedIdentifier,
} from '@/features/contacts/utils';
import { ContactPrivacyActions } from '@/components/privacy/ContactPrivacyActions';
import { ContactEditDialog, type ContactEditValues } from '@/features/contacts/ContactEditDialog';
import { FormAnswersCard } from '@/features/widgetForms/FormAnswersCard';

import { ReadPending } from '@/components/common/ReadPending';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { ChannelBadge, ChannelIdentityCard, resolveChannelKey } from '@/components/inbox/ChannelBadge';
import { resolveClientPlatform } from '@/components/inbox/clientPlatform';
import { useContactIp } from '@/hooks/useContactIp';
import { useVisitorNetwork } from '@/hooks/useVisitorNetwork';
import { Globe, Lock } from 'lucide-react';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { inboxAllowed } from '@/lib/inboxAccess';
import { isReadOnlyRole } from '../../../shared/readOnlyRole';
import { systemMessageText, type SystemMessageMeta } from '@/lib/systemMessageText';
import { CONVERSATION_STATUS_BADGE, conversationStatusLabel, normalizeConversationStatus } from '@/lib/conversationStatus';
import { endedByVisitor } from '@/features/chatControls/endedByVisitor';
import { isPlaceholderSubject } from '../../../shared/conversationSubject';
import { missingFilesText, type MissingFile } from '../../../shared/channels/missingFile';

type LabelT = (k: TranslationKey) => string;

/** The chats or the calls, on their way. */
const readingRows = <div className="flex justify-center py-16"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>;

/**
 * Conversation subjects are sometimes persisted with an English default
 * ("New conversation", "Offline message"). Map those defaults onto the
 * active locale so the Persian UI never leaks English strings
 * (shared/conversationSubject.ts, the inbox's list).
 */
function conversationTitle(conv: { subject?: string | null } | null | undefined, t: LabelT): string {
  const subject = (conv?.subject ?? '').trim();
  if (isPlaceholderSubject(subject)) {
    return t('contacts.conversationUntitled');
  }
  return subject;
}

function formatDuration(seconds?: number | null): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

function callTypeLabel(type: string, t: LabelT): string {
  switch (type) {
    case 'video': return t('contacts.callTypeVideo');
    case 'screenshare': return t('contacts.callTypeScreenshare');
    case 'meeting': return t('contacts.callTypeMeeting');
    default: return t('contacts.callTypeAudio');
  }
}

function callStateLabel(state: string, t: LabelT): string {
  switch (state) {
    case 'ended': return t('contacts.callStateEnded');
    case 'active': case 'connecting': case 'ringing': case 'pending': return t('contacts.callStateActive');
    case 'missed': return t('contacts.callStateMissed');
    case 'failed': return t('contacts.callStateFailed');
    case 'cancelled': return t('contacts.callStateCancelled');
    default: return t('contacts.callStateOther');
  }
}

export default function ContactDetailPage() {
  const { t, dir, locale } = useTranslation();
  const rtl = dir === 'rtl';
  const { id, slug: wsSlug } = useParams();
  const navigate = useNavigate();
  const { data: contact, isLoading, error: contactError, refetch } = useContact(id);
  // A contact over the plan's limit (phase 4) answers 403 contact_locked:
  // once it has, nothing else about it is read. Until then the side reads
  // start with the contact, in parallel, as they always did.
  const lockedError = isPlanLockedError(contactError, 'contact_locked') ? contactError : null;
  const readId = lockedError ? undefined : id;
  const workspace = useCurrentWorkspace();
  const { data: role, isLoading: roleLoading } = useWorkspaceRole(workspace?.id);
  // A contact's chats are the Inbox's (shared/chatRoles.ts): the server hands
  // them to nobody else, so a member without one sees no count and no tab.
  const mayReadChats = inboxAllowed(role);
  const chatList = useContactConversations(mayReadChats && !roleLoading ? readId : undefined);
  const conversations = chatList.data;
  // Where the contact comes from is no secret of the Inbox's: the list says it too.
  const { data: channels } = useContactChannels(mayReadChats ? undefined : workspace?.id);
  const callsRead = useContactCalls(workspace?.id, readId);
  const calls = callsRead.data;
  const { data: ipState } = useContactIp(readId);
  const updateMutation = useUpdateContact();
  const deleteMutation = useDeleteContact();
  // Live session-based city — the same canonical source Inbox reads — takes
  // precedence over the metadata.city snapshot getDisplayName falls back to
  // (that one is only ever written once a visitor identifies; a still-
  // anonymous contact wouldn't have it yet). Not gated by contact_ip_
  // visibility: geo isn't the paid IP feature useContactIp is.
  const { data: networkProfile } = useVisitorNetwork(workspace?.id, { contactId: readId });
  // Editing, tags and notes are plan features (contact_edit / contact_tags /
  // contact_notes), offered only when the plan says yes — the server refuses
  // them otherwise.
  const plan = usePlanAccess(workspace?.id);
  // A read-only member (viewer) sees the contact without the buttons.
  const readOnly = isReadOnlyRole(role);
  const canEdit = plan.feature('contact_edit');
  const canTags = plan.feature('contact_tags');
  const canNotes = plan.feature('contact_notes');

  const [editing, setEditing] = useState(false);

  const handleSave = async (values: ContactEditValues) => {
    if (!contact) return;
    try {
      // Of all this, the server takes the company only: the widget or a store
      // may have written to the rest since this page read it.
      const meta = { ...((contact.metadata ?? {}) as Record<string, unknown>) };
      if (values.company.trim()) meta.company = values.company.trim();
      else { delete meta.company; delete meta.org; delete meta.organization; }
      const patch: Parameters<typeof updateMutation.mutateAsync>[0] & { notes?: string | null } = {
        id: contact.id,
        name: values.name || null,
        email: values.email || null,
        phone: values.phone || null,
        // Tags and notes travel only when the plan includes them (the dialog
        // leaves them out otherwise), so a save never trips a plan gate.
        ...(values.notes !== undefined ? { notes: values.notes || null } : {}),
        ...(values.tags !== undefined ? { tags: values.tags } : {}),
        metadata: meta as Parameters<typeof updateMutation.mutateAsync>[0]['metadata'],
      };
      await updateMutation.mutateAsync(patch);
      toast({ title: t('contacts.toastUpdated') });
      setEditing(false);
    } catch (e) {
      toast({ title: t('contacts.toastError'), description: contactSaveError(e, t), variant: 'destructive' });
    }
  };


  const handleDelete = async () => {
    if (!contact) return;
    try {
      await deleteMutation.mutateAsync(contact.id);
      toast({ title: t('contacts.toastDeleted') });
      navigate(`/${wsSlug}/contacts`);
    } catch (e) {
      toast({ title: t('contacts.toastError'), description: contactSaveError(e, t), variant: 'destructive' });
    }
  };

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-3" dir={dir}>
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">{t('contacts.loading')}</p>
      </div>
    );
  }

  if (lockedError && id) {
    const limit = lockedError.body.limit;
    return (
      <div data-page-locked="contact" className="flex flex-col items-center justify-center py-24 gap-4 px-6 text-center" dir={dir}>
        <div className="w-12 h-12 rounded-full bg-warning/10 flex items-center justify-center">
          <Lock className="w-5 h-5 text-warning" />
        </div>
        <div className="space-y-1.5 max-w-md">
          <h2 className="text-base font-semibold text-foreground">{t('contacts.locked.title')}</h2>
          <p className="text-sm text-muted-foreground">
            {typeof limit === 'number'
              ? t('contacts.locked.desc', { limit: String(limit) })
              : t('contacts.locked.descNoLimit')}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-center">
          <Button onClick={() => navigate(`/${wsSlug}/billing`)}>{t('contacts.locked.upgrade')}</Button>
          <Link to={`/${wsSlug}/contacts`}>
            <Button variant="outline">{t('contacts.locked.back')}</Button>
          </Link>
          {/* Deleting stays open: it frees a slot under the plan's limit. */}
          {!readOnly && <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" className="text-destructive gap-1.5">
                <Trash2 className="w-4 h-4" />{t('contacts.delete')}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent dir={dir}>
              <AlertDialogHeader>
                <AlertDialogTitle className="text-start">{t('contacts.deleteOneTitle')}</AlertDialogTitle>
                <AlertDialogDescription className="text-start">
                  {t('contacts.deleteOneDesc', { name: t('contacts.locked.name') })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('contacts.cancel')}</AlertDialogCancel>
                <AlertDialogAction
                  onClick={async () => {
                    try {
                      await deleteMutation.mutateAsync(id);
                      toast({ title: t('contacts.toastDeleted') });
                      navigate(`/${wsSlug}/contacts`);
                    } catch (e) {
                      toast({ title: t('contacts.toastError'), description: contactSaveError(e, t), variant: 'destructive' });
                    }
                  }}
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                >
                  {t('contacts.delete')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>}
        </div>
      </div>
    );
  }

  if (!contact) {
    // Only the server's own "not found" says the contact is gone.
    return (
      <div data-page-empty="contact" className="flex flex-col items-center justify-center py-24 gap-3" dir={dir}>
        <p className="text-muted-foreground">{t(contactError ? 'contacts.loadFailed' : 'contacts.notFound')}</p>
        {contactError && <Button onClick={() => void refetch()}>{t('common.retry')}</Button>}
        <Link to={`/${wsSlug}/contacts`}>
          <Button variant="outline">{t('contacts.backToContacts')}</Button>
        </Link>
      </div>
    );
  }

  const company = getCompanyFromMetadata(contact);
  const otherEmail = getUnconfirmedIdentifier(contact, 'email');
  const otherPhone = getUnconfirmedIdentifier(contact, 'phone');
  const { label: location } = getLocalizedLocation(contact, locale, networkProfile?.geo ?? null);
  const BackIcon = rtl ? ArrowRight : ArrowLeft;
  const billingHref = `/${wsSlug}/billing`;
  const ipLocked = ipState?.status === 'locked';
  const ipValue = ipState?.status === 'ok' ? ipState.ip : null;
  const callList = (calls ?? []) as ContactCall[];
  const contactNotes = (contact as { notes?: string | null } | null | undefined)?.notes;
  const totalTalk = callList.reduce((acc, c) => acc + (c.duration_seconds ?? 0), 0);
  const hasCalls = callList.length > 0;
  const hasChat = mayReadChats
    ? (conversations ?? []).some((c: { id: string }) => !callList.some((call) => call.conversation_id === c.id))
    : channels?.[contact.id]?.chat === true;
  // Told once both sides are read: "unknown" is an answer, not a failed read.
  const sourceRead = !!calls && !!(mayReadChats ? conversations : channels);
  const sourceLabel = !sourceRead
    ? '—'
    : hasCalls && hasChat
    ? t('contacts.sourceBoth')
    : hasCalls
      ? t('contacts.sourceCall')
      : hasChat || (conversations ?? []).length
        ? t('contacts.sourceChat')
        : t('contacts.sourceUnknown');

  return (
    <div className="flex flex-col h-full bg-background" dir={dir}>
      {/* Toolbar */}
      <div className="sticky top-0 z-10 border-b border-border bg-card px-4 sm:px-6 py-2.5 flex items-center gap-3 flex-wrap">
        <Button variant="ghost" size="sm" onClick={() => navigate(`/${wsSlug}/contacts`)} className="gap-1.5 shrink-0">
          <BackIcon className="w-4 h-4" />{t('contacts.back')}
        </Button>
        <ContactAvatar
          name={getDisplayName(contact, t, networkProfile?.geo, locale)}
          email={contact.email}
          avatarUrl={contact.avatar_url}
          os={networkProfile?.device?.os}
          device={networkProfile?.device?.device}
          countryCode={networkProfile?.geo?.country_code}
          countryName={networkProfile?.geo?.country}
          size="sm"
        />
        <div className="min-w-0 flex-1">
          <h1 dir="auto" className="text-sm font-semibold text-foreground truncate leading-tight">{getDisplayName(contact, t, networkProfile?.geo, locale)}</h1>
          <p dir="auto" className="text-[11px] text-muted-foreground truncate" data-latin-digits="">
            {[company, contact.email, contact.phone].filter(Boolean).join(' · ') || '—'}
          </p>
        </div>
        <div className="hidden sm:flex items-center gap-3 text-[11px] text-muted-foreground shrink-0">
          {mayReadChats && <span className="inline-flex items-center gap-1"><MessageSquare className="w-3.5 h-3.5" />{conversations?.length ?? '—'}</span>}
          <span className="inline-flex items-center gap-1"><PhoneCall className="w-3.5 h-3.5" />{calls?.length ?? '—'}</span>
          {contact.updated_at && (
            <span className="inline-flex items-center gap-1"><Clock className="w-3.5 h-3.5" />{formatRelative(contact.updated_at)}</span>
          )}
        </div>
        {!readOnly && <>
          {canEdit ? (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)} className="gap-1.5">
              <Edit3 className="w-3.5 h-3.5" />{t('contacts.edit')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5 opacity-60"
              onClick={() => navigate(billingHref)}
              title={t('contacts.featureLockedDesc')}
            >
              <Lock className="w-3.5 h-3.5" />{t('contacts.edit')}
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" variant="outline" className="gap-1.5 text-destructive border-destructive/30 hover:bg-destructive/10">
                <Trash2 className="w-3.5 h-3.5" />{t('contacts.delete')}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent dir={dir}>
              <AlertDialogHeader className="text-start sm:text-start">
                <AlertDialogTitle className="text-start">{t('contacts.deleteOneTitle')}</AlertDialogTitle>
                <AlertDialogDescription className="text-start">
                  {t('contacts.deleteOneDesc', { name: getDisplayName(contact, t, networkProfile?.geo, locale) })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter className="sm:justify-start gap-2">
                <AlertDialogCancel>{t('contacts.cancel')}</AlertDialogCancel>
                <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                  {t('contacts.delete')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>}

      </div>

      <div className="flex-1 overflow-auto">
        <div className="max-w-6xl mx-auto p-4 sm:p-5">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Sidebar */}
            <Card className="lg:col-span-1 h-fit">
              <CardContent className="p-4">
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold mb-3">
                  {t('contacts.contactChannels')}
                </p>
                <div className="mb-3 flex flex-wrap items-center gap-1.5">
                  {resolveChannelKey(contact.metadata) !== 'widget' ? (
                    <ChannelBadge
                      channel={resolveChannelKey(contact.metadata)}
                      t={t as (k: string) => string}
                      clientPlatform={resolveClientPlatform(contact.metadata)}
                    />
                  ) : (
                    <Badge variant="secondary" className="text-[10px] gap-1">
                      {hasCalls ? <PhoneCall className="w-3 h-3" /> : <MessageSquare className="w-3 h-3" />}
                      {sourceLabel}
                    </Badge>
                  )}
                </div>
                <ChannelIdentityCard metadata={contact.metadata} t={t as (k: string) => string} dir={dir === 'rtl' ? 'rtl' : 'ltr'} className="mb-3" />
                <div className="space-y-3.5">
                  <Row icon={Mail} label={t('contacts.email')} value={contact.email} latin />
                  {otherEmail && <Row icon={Mail} label={t('contacts.emailUnconfirmed')} value={otherEmail} latin />}
                  <Row icon={Phone} label={t('contacts.phone')} value={contact.phone} latin />
                  {otherPhone && <Row icon={Phone} label={t('contacts.phoneUnconfirmed')} value={otherPhone} latin />}
                  <Row icon={Building2} label={t('contacts.company')} value={company} latin />
                  <Row icon={MapPin} label={t('contacts.location')} value={location} />
                  <Row icon={Calendar} label={t('contacts.createdAt')} value={contact.created_at ? formatDateTime(contact.created_at) : null} />
                  <Row icon={Clock} label={t('contacts.updatedAt')} value={contact.updated_at ? formatDateTime(contact.updated_at) : null} />
                </div>
                {canTags && (
                <div className="mt-4 pt-4 border-t border-border">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold mb-2">
                    {t('contacts.tags')}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(contact.tags ?? []).length ? (
                      (contact.tags ?? []).map((tag) => (
                        <Badge key={tag} variant="secondary" className="text-[10px]">{tag}</Badge>
                      ))
                    ) : (
                      <span className="text-[11px] text-muted-foreground">{t('contacts.noTags')}</span>
                    )}
                  </div>
                </div>
                )}
              </CardContent>
            </Card>

            {/* Main */}
            <div className="lg:col-span-2">
              <Tabs defaultValue="overview" dir={dir}>
                <TabsList className="w-full justify-start flex-wrap h-auto">
                  <TabsTrigger value="overview" className="gap-1.5"><UserIcon className="w-3.5 h-3.5" />{t('contacts.tabOverview')}</TabsTrigger>
                  {mayReadChats && <TabsTrigger value="conversations" className="gap-1.5"><MessageSquare className="w-3.5 h-3.5" />{t('contacts.tabChats')}</TabsTrigger>}
                  <TabsTrigger value="calls" className="gap-1.5"><PhoneCall className="w-3.5 h-3.5" />{t('contacts.tabCalls')}</TabsTrigger>
                  {canNotes && <TabsTrigger value="notes" className="gap-1.5"><StickyNote className="w-3.5 h-3.5" />{t('contacts.tabNotes')}</TabsTrigger>}
                  {canTags && <TabsTrigger value="tags" className="gap-1.5"><Tag className="w-3.5 h-3.5" />{t('contacts.tabTags')}</TabsTrigger>}
                  <TabsTrigger value="activity" className="gap-1.5"><Activity className="w-3.5 h-3.5" />{t('contacts.tabActivity')}</TabsTrigger>
                </TabsList>

                <TabsContent value="overview" className="mt-4">
                  <Card className="border-border/70">
                    <CardContent className="p-5 space-y-4">
                      {(
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">

                          <Row icon={UserIcon} label={t('contacts.name')} value={getDisplayName(contact, t, networkProfile?.geo, locale)} />
                          <Row icon={Mail} label={t('contacts.email')} value={contact.email} latin />
                          <Row icon={Phone} label={t('contacts.phone')} value={contact.phone} latin />
                          <Row icon={Building2} label={t('contacts.company')} value={company} latin />
                          <Row icon={MapPin} label={t('contacts.location')} value={location} />
                          {ipLocked ? (
                            <div className="flex items-start gap-2.5">
                              <Lock className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
                              <div className="min-w-0">
                                <p className="text-[11px] text-muted-foreground">{t('contacts.ipAddress')}</p>
                                <button
                                  type="button"
                                  onClick={() =>
                                    toast({
                                      title: t('contacts.ipLockedTitle'),
                                      description: t('contacts.ipLockedDesc'),
                                      action: undefined,
                                    })
                                  }
                                  className="mt-0.5 inline-flex items-center gap-1.5 rounded-md bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted"
                                >
                                  <span className="select-none tracking-widest">•••••••</span>
                                  <Link to={billingHref} className="text-primary hover:underline">
                                    {t('contacts.ipLocked')}
                                  </Link>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <Row icon={Globe} label={t('contacts.ipAddress')} value={ipState ? ipValue || t('contacts.ipUnavailable') : null} />
                          )}
                          {mayReadChats && <Row icon={MessageSquare} label={t('contacts.tabChats')} value={conversations && String(conversations.length)} />}
                          <Row icon={PhoneCall} label={t('contacts.tabCalls')} value={calls && String(calls.length)} />
                          <Row icon={Activity} label={t('contacts.colSource')} value={sourceLabel} />
                        </div>
                      )}
                    </CardContent>
                  </Card>
                  {/* What they filled in is the Inbox's to read, as their chats are. */}
                  {mayReadChats && !roleLoading && <FormAnswersCard workspaceId={contact.workspace_id} contactId={contact.id} className="mt-4" />}
                </TabsContent>

                <TabsContent value="conversations" className="mt-4">
                  <Card className="border-border/70">
                    <CardContent className="p-0">
                      <ScrollArea className="max-h-[500px]">
                        {!conversations ? (
                          <ReadPending query={chatList} skeleton={readingRows} />
                        ) : !conversations.length ? (
                          <div className="text-center py-16 text-muted-foreground">
                            <MessageSquare className="w-10 h-10 mx-auto mb-2 text-muted-foreground/30" />
                            <p className="text-sm">{t('contacts.noConversations')}</p>
                          </div>
                        ) : (
                          <div className="divide-y divide-border">
                            {conversations.map((conv) => (
                              <div
                                key={conv.id}
                                className={cn('p-4 hover:bg-secondary/50 cursor-pointer transition-colors', rtl && 'text-right')}
                                onClick={() => navigate(`/${wsSlug}/inbox?c=${conv.id}`)}
                                title={t('contacts.openConversation')}
                              >
                                <p dir="auto" className="font-medium text-sm text-foreground line-clamp-1">
                                  {conversationTitle(conv, t)}
                                </p>
                                {(() => {
                                  // A system notice is stored in English and
                                  // frozen at insert time, so its sentence is
                                  // rebuilt from metadata rather than shown raw.
                                  const preview = systemMessageText(
                                    conv.last_message_meta as SystemMessageMeta | null, t,
                                  ) ?? (conv.last_message_erased ? t('inbox.system.erased') : conv.last_message_missing_files?.length
                                    ? missingFilesText(conv.last_message_missing_files as MissingFile[], t, locale)
                                    : conv.last_message_body);
                                  return preview ? (
                                    <p dir="auto" className="text-xs text-muted-foreground line-clamp-1 mt-1">
                                      {preview}
                                    </p>
                                  ) : null;
                                })()}
                                <div className="flex items-center gap-2 mt-1.5">
                                  {conv.locked_by_retention ? (
                                    // Older than the plan keeps chats (phase 4): listed without content.
                                    <span
                                      data-conv-locked
                                      title={t('inbox.locked.descNoDays')}
                                      className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-medium bg-warning/10 text-warning"
                                    >
                                      <Lock className="w-3 h-3" />
                                      {t('inbox.locked.badge')}
                                    </span>
                                  ) : null}
                                  {conv.handled_by_operator ? (
                                    <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-medium bg-primary/10 text-primary">
                                      <UserIcon className="w-3 h-3" />
                                      {conv.operator_name || t('contacts.handledByOperator')}
                                    </span>
                                  ) : conv.handled_by_ai ? (
                                    <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-medium bg-accent/15 text-accent-foreground">
                                      <Bot className="w-3 h-3" />
                                      {t('contacts.handledByAi')}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-medium bg-muted text-muted-foreground">
                                      {t('contacts.handledByUnassigned')}
                                    </span>
                                  )}
                                  {conv.handled_by_operator && conv.handled_by_ai ? (
                                    <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-medium bg-accent/15 text-accent-foreground">
                                      <Bot className="w-3 h-3" />
                                      {t('contacts.handledByAi')}
                                    </span>
                                  ) : null}
                                  <span data-status={normalizeConversationStatus(conv.status)} className={cn(
                                    'text-[10px] px-1.5 py-0.5 rounded-full font-medium',
                                    CONVERSATION_STATUS_BADGE[normalizeConversationStatus(conv.status)],
                                  )}>
                                    {conversationStatusLabel(t, conv.status)}
                                  </span>
                                  {endedByVisitor(conv) && (
                                    <span data-ended-by-visitor className="text-[10px] px-1.5 py-0.5 rounded-full font-medium bg-muted text-muted-foreground">
                                      {t('inbox.closedVisitor')}
                                    </span>
                                  )}
                                  <span className="text-[10px] text-muted-foreground">{formatRelative(conv.updated_at)}</span>
                                  <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                                    <Clock className="w-3 h-3" />
                                    {formatDateTime(conv.updated_at)}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </ScrollArea>
                    </CardContent>
                  </Card>
                </TabsContent>

                <TabsContent value="calls" className="mt-4">
                  <Card className="border-border/70">
                    <CardContent className="p-0">
                      {hasCalls && (
                        <div className={cn('px-4 py-2.5 border-b border-border text-[11px] text-muted-foreground', rtl && 'text-right')}>
                          {t('contacts.callTotals', { count: String(callList.length), duration: formatDuration(totalTalk) })}
                        </div>
                      )}
                      <ScrollArea className="max-h-[500px]">
                        {!calls ? (
                          <ReadPending query={callsRead} skeleton={readingRows} />
                        ) : !hasCalls ? (
                          <div className="text-center py-16 text-muted-foreground">
                            <PhoneCall className="w-10 h-10 mx-auto mb-2 text-muted-foreground/30" />
                            <p className="text-sm">{t('contacts.noCalls')}</p>
                          </div>
                        ) : (
                          <div className="divide-y divide-border">
                            {callList.map((call) => {
                              const TypeIcon = call.call_type === 'video' || call.call_type === 'screenshare' ? Video : PhoneCall;
                              return (
                                <div
                                  key={call.id}
                                  className={cn('p-4 transition-colors', rtl && 'text-right', mayReadChats && call.conversation_id && 'hover:bg-secondary/50 cursor-pointer')}
                                  onClick={() => mayReadChats && call.conversation_id && navigate(`/${wsSlug}/inbox?c=${call.conversation_id}`)}
                                >
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                                      <TypeIcon className="w-3.5 h-3.5 text-primary" />
                                      {callTypeLabel(call.call_type, t)}
                                    </span>
                                    <span className="text-[10px] px-1.5 py-0.5 rounded-full font-medium bg-secondary text-muted-foreground">
                                      {call.direction === 'outbound' ? t('contacts.callDirectionOutbound') : t('contacts.callDirectionInbound')}
                                    </span>
                                    <span className={cn(
                                      'text-[10px] px-1.5 py-0.5 rounded-full font-medium',
                                      call.state === 'ended' ? 'bg-muted text-muted-foreground' :
                                      call.state === 'missed' || call.state === 'failed' ? 'bg-destructive/10 text-destructive' :
                                      'bg-success/15 text-success',
                                    )}>
                                      {callStateLabel(call.state, t)}
                                    </span>
                                    {call.recording_available ? (
                                      <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-medium bg-primary/10 text-primary">
                                        <Mic className="w-3 h-3" />
                                        {t('contacts.callRecordingAvailable')}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="flex items-center gap-3 mt-2 flex-wrap text-[11px] text-muted-foreground">
                                    <span className="inline-flex items-center gap-1">
                                      <Timer className="w-3 h-3" />
                                      {t('contacts.callDuration')}: {formatDuration(call.duration_seconds)}
                                    </span>
                                    {call.wait_seconds != null && <span className="inline-flex items-center gap-1">
                                      <Hourglass className="w-3 h-3" />
                                      {t('contacts.callWait')}: {formatDuration(call.wait_seconds)}
                                    </span>}
                                    <span className="inline-flex items-center gap-1">
                                      <UserIcon className="w-3 h-3" />
                                      {call.agent_name || t('contacts.callNoAgent')}
                                    </span>
                                    <span className="inline-flex items-center gap-1">
                                      <Clock className="w-3 h-3" />
                                      {formatDateTime(call.created_at)}
                                    </span>
                                    <span>{formatRelative(call.created_at)}</span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </ScrollArea>
                    </CardContent>
                  </Card>
                </TabsContent>

                <TabsContent value="notes" className="mt-4">
                  <Card className="border-border/70">
                    <CardContent className="p-5 space-y-3">
                      <div className="flex items-center gap-2 text-muted-foreground">
                        <StickyNote className="w-3.5 h-3.5" />
                        <p className="text-[11px] uppercase tracking-wide font-semibold">{t('contacts.notesTitle')}</p>
                      </div>
                      {contactNotes ? (
                        <p className="whitespace-pre-wrap text-foreground leading-7 rounded-lg bg-secondary/50 p-4">
                          {contactNotes}
                        </p>
                      ) : (
                        <p className="text-muted-foreground text-sm rounded-lg border border-dashed border-border p-4">
                          {t(canEdit && !readOnly ? 'contacts.notesEmpty' : 'inbox.noNotes')}
                        </p>
                      )}

                    </CardContent>
                  </Card>
                </TabsContent>

                <TabsContent value="tags" className="mt-4">
                  <Card className="border-border/70">
                    <CardContent className="p-5 space-y-3">
                      {(contact.tags ?? []).length ? (

                        <div className="flex flex-wrap gap-2">
                          {(contact.tags ?? []).map((tag) => (
                            <Badge key={tag} variant="secondary" className="text-xs">{tag}</Badge>
                          ))}
                        </div>
                      ) : (
                        <p className="text-muted-foreground text-sm rounded-lg border border-dashed border-border p-4">
                          {t('contacts.noTags')}
                        </p>
                      )}
                    </CardContent>
                  </Card>
                </TabsContent>

                <TabsContent value="activity" className="mt-4">
                  <Card className="border-border/70">
                    <CardContent className="p-5 space-y-3">
                      <ActivityRow time={contact.created_at} label={t('contacts.activityCreated')} />
                      {contact.updated_at !== contact.created_at && (
                        <ActivityRow time={contact.updated_at} label={t('contacts.activityUpdated')} />
                      )}
                    </CardContent>
                  </Card>
                  <div className="mt-4">
                    <ContactPrivacyActions contactId={contact.id} contactLabel={getDisplayName(contact, t, networkProfile?.geo, locale)} />
                  </div>
                </TabsContent>
              </Tabs>
            </div>
          </div>
        </div>
      </div>

      <ContactEditDialog
        open={editing}
        onOpenChange={setEditing}
        contact={contact}
        saving={updateMutation.isPending}
        onSave={handleSave}
        allowTags={canTags}
        allowNotes={canNotes}
      />
    </div>

  );
}

/** `latin`: the value is the contact's own data (email, phone, company), shown as written — no Persian digits (I-04). */
function Row({ icon: Icon, label, value, latin }: { icon: React.ElementType; label: string; value?: string | null; latin?: boolean }) {
  return (
    <div className="flex items-start gap-3">
      <div className="w-8 h-8 rounded-lg bg-secondary flex items-center justify-center shrink-0">
        <Icon className="w-4 h-4 text-muted-foreground" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">{label}</p>
        <p dir={latin && value ? 'auto' : undefined} className="text-sm text-foreground truncate" data-latin-digits={latin && value ? '' : undefined}>{value || '—'}</p>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
    </div>
  );
}

function ActivityRow({ time, label }: { time?: string | null; label: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="w-2 h-2 rounded-full bg-primary mt-1.5 shrink-0" />
      <div className="flex-1">
        <p className="text-sm text-foreground">{label}</p>
        <p className="text-[11px] text-muted-foreground">{time ? formatDateTime(time) : ''}</p>
      </div>
    </div>
  );
}
