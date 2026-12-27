import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation, type TranslationKey } from '@/i18n';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useContact, useUpdateContact, useDeleteContact, useContactConversations } from '@/hooks/useContacts';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { toast } from '@/hooks/use-toast';
import {
  Mail, Phone, MapPin, Building2, Calendar, Tag, MessageSquare,
  ExternalLink, Trash2, Save, Loader2, User as UserIcon, Activity,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { isPlanLockedError } from '@/lib/contacts-api';
import { contactSaveError, getDisplayName, timeAgo, getCompanyFromMetadata, getLocalizedLocation, getUnconfirmedIdentifier, phoneRefused } from './utils';
import { ContactPrivacyActions } from '@/components/privacy/ContactPrivacyActions';
import { FormAnswersCard } from '@/features/widgetForms/FormAnswersCard';
import { FlowRunsCard } from '@/features/widgetFlows/FlowRuns';
import { useVisitorNetwork } from '@/hooks/useVisitorNetwork';
import { ReadPending } from '@/components/common/ReadPending';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { ChannelBadge, ChannelIdentityCard, resolveChannelKey } from '@/components/inbox/ChannelBadge';
import { resolveClientPlatform } from '@/components/inbox/clientPlatform';
import { formatDateTime } from '@/lib/date';
import { typedTags } from '@/lib/typedTags';
import { CONVERSATION_STATUS_BADGE, conversationStatusLabel, normalizeConversationStatus } from '@/lib/conversationStatus';
import { endedByVisitor } from '@/features/chatControls/endedByVisitor';
import { isPlaceholderSubject } from '../../../shared/conversationSubject';

interface Props {
  contactId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Conversation subjects are sometimes persisted with an English default
 * ("New conversation", "Offline message"). Map those onto the active
 * locale (shared/conversationSubject.ts, the inbox's list).
 */
function conversationTitle(conv: { subject?: string | null } | null | undefined, t: (k: TranslationKey) => string): string {
  const subject = (conv?.subject ?? '').trim();
  if (isPlaceholderSubject(subject)) {
    return t('contacts.conversationUntitled');
  }
  return subject;
}

/** A contact's tags as the form's one line. */
const tagsText = (tags: string[] | null | undefined) => (tags ?? []).join(', ');

export function ContactDrawer({ contactId, open, onOpenChange }: Props) {
  const navigate = useNavigate();
  const { t, dir, locale } = useTranslation();
  const params = useParams();
  const wsSlug = params.wsSlug ?? params.slug;
  const { data: contact, isLoading, error, refetch } = useContact(contactId ?? undefined);
  const chatList = useContactConversations(contactId ?? undefined);
  const conversations = chatList.data;
  // Live session-based city (same canonical source Inbox reads) — see the
  // identical note in ContactDetailPage.tsx. Scoped by the contact's own
  // workspace_id rather than useCurrentWorkspace() since that's already on
  // the fetched row and this drawer never needs a separate workspace fetch.
  const { data: networkProfile } = useVisitorNetwork(contact?.workspace_id, { contactId: contactId ?? undefined });
  const updateMutation = useUpdateContact();
  const deleteMutation = useDeleteContact();
  // Editing, tags and notes are plan features, offered only when the plan
  // says yes (the server refuses them otherwise). Deleting stays available:
  // an erasure request must always be possible.
  const plan = usePlanAccess(contact?.workspace_id);
  const canEdit = plan.feature('contact_edit');
  const canTags = plan.feature('contact_tags');
  const canNotes = plan.feature('contact_notes');
  const contactNotes = (contact as { notes?: string | null } | null | undefined)?.notes ?? null;
  const contactMetadata = (contact as { metadata?: Record<string, unknown> | null } | null | undefined)?.metadata ?? null;

  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', phone: '', notes: '', tags: '' });
  const [pressed, setPressed] = useState(false);

  // The form belongs to the contact it was opened for. The Inbox keeps one
  // drawer mounted for every contact, so closing it or showing another
  // contact ends the edit.
  useEffect(() => {
    setEditing(false);
  }, [contactId, open]);

  const startEdit = () => {
    if (!contact) return;
    setForm({
      name: contact.name ?? '',
      email: contact.email ?? '',
      phone: contact.phone ?? '',
      notes: contactNotes ?? '',
      tags: tagsText(contact.tags),
    });
    setPressed(false);
    setEditing(true);
  };

  // A phone the server would refuse is said once the save was pressed.
  const badPhone = phoneRefused(form.phone, contact?.phone);

  const handleSave = async () => {
    if (!contact) return;
    setPressed(badPhone);
    if (badPhone) return;
    try {
      const patch: Parameters<typeof updateMutation.mutateAsync>[0] & { notes?: string | null } = {
        id: contact.id,
        name: form.name || null,
        email: form.email || null,
        phone: form.phone || null,
        ...(canNotes ? { notes: form.notes || null } : {}),
        ...(canTags ? { tags: form.tags === tagsText(contact.tags) ? contact.tags ?? [] : typedTags(form.tags) } : {}),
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
      onOpenChange(false);
    } catch (e) {
      toast({ title: t('contacts.toastError'), description: contactSaveError(e, t), variant: 'destructive' });
    }
  };

  const location = contact ? getLocalizedLocation(contact, locale, networkProfile?.geo ?? null) : { label: null, flag: null };
  const company = contact ? getCompanyFromMetadata(contact) : null;
  const otherEmail = contact ? getUnconfirmedIdentifier(contact, 'email') : null;
  const otherPhone = contact ? getUnconfirmedIdentifier(contact, 'phone') : null;
  const displayName = contact ? getDisplayName(contact, t, networkProfile?.geo, locale) : '';

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={dir === 'rtl' ? 'left' : 'right'} dir={dir} className="w-full sm:max-w-md p-0 flex flex-col">
        {/* The panel has its name before the contact is read, and when it is not. */}
        {(isLoading || !contact) && <SheetTitle className="sr-only">{t('contacts.profileDetails')}</SheetTitle>}
        {isLoading ? (
          <div className="flex-1 flex items-center justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-primary" />
          </div>
        ) : !contact ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
            {t(isPlanLockedError(error) ? 'contacts.locked.error' : error ? 'contacts.loadFailed' : 'contacts.notFound')}
            {error && !isPlanLockedError(error) && (
              <Button size="sm" variant="outline" onClick={() => void refetch()}>{t('common.retry')}</Button>
            )}
          </div>
        ) : (
          <>
            <SheetHeader className="p-5 border-b border-border bg-gradient-to-br from-primary/5 to-transparent text-start">
              <div className="flex items-start gap-3">
                <ContactAvatar
                  name={displayName}
                  email={contact.email}
                  avatarUrl={contact.avatar_url}
                  os={networkProfile?.device?.os}
                  device={networkProfile?.device?.device}
                  countryCode={networkProfile?.geo?.country_code}
                  countryName={networkProfile?.geo?.country}
                  size="lg"
                />
                <div className="flex-1 min-w-0">
                  <SheetTitle className="text-base text-start">{displayName}</SheetTitle>
                  {contact.email && (
                    <p dir="ltr" className="text-xs text-muted-foreground truncate rtl:text-right" data-latin-digits="">{contact.email}</p>
                  )}
                  <div className="flex flex-wrap gap-1 mt-2">
                    {resolveChannelKey(contactMetadata) !== 'widget' && (
                      <ChannelBadge
                        channel={resolveChannelKey(contactMetadata)}
                        t={t as (k: string) => string}
                        clientPlatform={resolveClientPlatform(contactMetadata)}
                        size="xs"
                      />
                    )}
                    {canTags && (contact.tags ?? []).slice(0, 3).map((tag) => (
                      <Badge key={tag} variant="secondary" className="text-[10px] h-5">{tag}</Badge>
                    ))}
                  </div>
                </div>
              </div>
              <div className="flex gap-2 pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs flex-1"
                  onClick={() => {
                    onOpenChange(false);
                    navigate(`/${wsSlug}/contacts/${contact.id}`);
                  }}
                >
                  <ExternalLink className="w-3 h-3 me-1.5" />
                  {t('contacts.openFullPage')}
                </Button>
                {!editing && canEdit && (
                  <Button size="sm" className="h-8 text-xs" onClick={startEdit}>
                    {t('contacts.edit')}
                  </Button>
                )}
              </div>
            </SheetHeader>

            <Tabs defaultValue="info" dir={dir} className="flex-1 flex flex-col overflow-hidden text-start">
              <TabsList className="mx-5 mt-3 grid grid-cols-3 h-9">
                <TabsTrigger value="info" className="text-xs">
                  <UserIcon className="w-3.5 h-3.5 me-1" />{t('contacts.tabInfo')}
                </TabsTrigger>
                <TabsTrigger value="conversations" className="text-xs">
                  <MessageSquare className="w-3.5 h-3.5 me-1" />{t('contacts.tabChats')}
                </TabsTrigger>
                <TabsTrigger value="activity" className="text-xs">
                  <Activity className="w-3.5 h-3.5 me-1" />{t('contacts.tabActivity')}
                </TabsTrigger>
              </TabsList>

              <ScrollArea dir={dir} className="flex-1">
                <TabsContent value="info" className="p-5 space-y-4 mt-0 text-start">
                  <ChannelIdentityCard metadata={contactMetadata} t={t as (k: string) => string} dir={dir === 'rtl' ? 'rtl' : 'ltr'} />
                  {editing ? (
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <Label className="text-xs">{t('contacts.name')}</Label>
                        <Input value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} className="h-9" />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">{t('contacts.email')}</Label>
                        <Input type="email" value={form.email} onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))} className="h-9" />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">{t('contacts.phone')}</Label>
                        <Input value={form.phone} aria-invalid={(pressed && badPhone) || undefined} onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))} className="h-9" />
                        {pressed && badPhone && <p role="alert" className="text-[11px] text-destructive">{t('contacts.phoneInvalid')}</p>}
                      </div>
                      {canTags && (
                        <div className="space-y-1.5">
                          <Label className="text-xs">{t('contacts.tagsComma')}</Label>
                          <Input value={form.tags} onChange={(e) => setForm((p) => ({ ...p, tags: e.target.value }))} className="h-9" />
                        </div>
                      )}
                      {canNotes && (
                        <div className="space-y-1.5">
                          <Label className="text-xs">{t('contacts.notes')}</Label>
                          <Textarea value={form.notes} onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))} rows={4} />
                        </div>
                      )}
                      <div className="flex gap-2 pt-1">
                        <Button size="sm" onClick={handleSave} disabled={updateMutation.isPending} className="flex-1">
                          {updateMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <><Save className="w-3.5 h-3.5 me-1.5" />{t('contacts.save')}</>}
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setEditing(false)} className="flex-1">{t('contacts.cancel')}</Button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <InfoRow icon={Mail} label={t('contacts.email')} value={contact.email} latin />
                      {otherEmail && <InfoRow icon={Mail} label={t('contacts.emailUnconfirmed')} value={otherEmail} latin />}
                      <InfoRow icon={Phone} label={t('contacts.phone')} value={contact.phone} latin />
                      {otherPhone && <InfoRow icon={Phone} label={t('contacts.phoneUnconfirmed')} value={otherPhone} latin />}
                      <InfoRow icon={Building2} label={t('contacts.company')} value={company} latin />
                      <InfoRow icon={MapPin} label={t('contacts.location')} value={location.label} />
                      <InfoRow icon={Calendar} label={t('contacts.createdAt')} value={contact.created_at ? formatDateTime(contact.created_at, undefined, locale) : null} />
                      <InfoRow icon={Calendar} label={t('contacts.updatedAt')} value={contact.updated_at ? timeAgo(contact.updated_at) : null} />
                      {canTags && (contact.tags ?? []).length > 0 && (
                        <div className="space-y-1.5 pt-2">
                          <p className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold flex items-center gap-1.5">
                            <Tag className="w-3 h-3" />{t('contacts.tagsLabel')}
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {(contact.tags ?? []).map((tag) => (
                              <Badge key={tag} variant="secondary" className="text-xs">{tag}</Badge>
                            ))}
                          </div>
                        </div>
                      )}
                      {canNotes && contactNotes && (
                        <div className="space-y-1.5 pt-2 border-t border-border">
                          <p className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">{t('contacts.notes')}</p>
                          <p className="text-sm text-foreground whitespace-pre-wrap">{contactNotes}</p>
                        </div>
                      )}
                      <FormAnswersCard workspaceId={contact.workspace_id} contactId={contact.id} />
                      <FlowRunsCard workspaceId={contact.workspace_id} contactId={contact.id} />

                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button variant="outline" size="sm" className="w-full mt-4 text-destructive border-destructive/30 hover:bg-destructive/10">
                            <Trash2 className="w-3.5 h-3.5 me-1.5" />{t('contacts.deleteContact')}
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent dir={dir}>
                          <AlertDialogHeader>
                            <AlertDialogTitle className="text-start">{t('contacts.deleteOneTitle')}</AlertDialogTitle>
                            <AlertDialogDescription className="text-start">
                              {t('contacts.deleteOneDesc', { name: displayName })}
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>{t('contacts.cancel')}</AlertDialogCancel>
                            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                              {t('contacts.delete')}
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                      <div className="pt-4">
                        <ContactPrivacyActions contactId={contact.id} contactLabel={displayName} />
                      </div>
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="conversations" className="p-5 space-y-2 mt-0 text-start">
                  {!conversations ? (
                    <ReadPending query={chatList} skeleton={<div className="flex justify-center py-12"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>} />
                  ) : !conversations.length ? (
                    <div className="text-center py-12 text-sm text-muted-foreground">
                      <MessageSquare className="w-10 h-10 mx-auto mb-2 text-muted-foreground/30" />
                      {t('contacts.noConversations')}
                    </div>
                  ) : (
                    conversations.map((conv) => (
                      <div
                        key={conv.id}
                        className="p-3 rounded-lg border border-border hover:bg-accent/40 cursor-pointer transition-colors"
                        onClick={() => {
                          onOpenChange(false);
                          navigate(`/${wsSlug}/inbox?c=${conv.id}`);
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-sm font-medium text-foreground line-clamp-1 text-start" dir="auto">
                            {conversationTitle(conv, t)}
                          </p>
                          <span className="text-[10px] text-muted-foreground shrink-0">
                            {timeAgo(conv.updated_at)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mt-1.5">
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
                        </div>
                      </div>
                    ))
                  )}
                </TabsContent>

                <TabsContent value="activity" className="p-5 mt-0 text-start">
                  <div className="space-y-3">
                    <ActivityItem time={contact.created_at} label={t('contacts.activityCreated')} locale={locale} />
                    {contact.updated_at !== contact.created_at && (
                      <ActivityItem time={contact.updated_at} label={t('contacts.activityUpdated')} locale={locale} />
                    )}
                  </div>
                </TabsContent>
              </ScrollArea>
            </Tabs>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** `latin`: the value is the contact's own data (email, phone, company), shown as written — no Persian digits (I-04). */
function InfoRow({ icon: Icon, label, value, latin }: { icon: React.ElementType; label: string; value?: string | null; latin?: boolean }) {
  return (
    <div className="flex items-start gap-3 py-1.5 text-start">
      <div className="w-8 h-8 rounded-lg bg-secondary flex items-center justify-center shrink-0">
        <Icon className="w-3.5 h-3.5 text-muted-foreground" />
      </div>
      <div className="flex-1 min-w-0 text-start">
        <p className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">{label}</p>
        <p className="text-sm text-foreground truncate" dir="auto" data-latin-digits={latin && value ? '' : undefined}>{value || '—'}</p>
      </div>
    </div>
  );
}

function ActivityItem({ time, label, locale }: { time?: string | null; label: string; locale?: string }) {
  return (
    <div className="flex items-start gap-3 text-start">
      <div className="w-2 h-2 rounded-full bg-primary mt-1.5 shrink-0" />
      <div className="flex-1 text-start">
        <p className="text-sm text-foreground">{label}</p>
        <p className="text-[11px] text-muted-foreground">{time ? formatDateTime(time, undefined, locale) : ''}</p>
      </div>
    </div>
  );
}
