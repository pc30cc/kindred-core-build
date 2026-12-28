/**
 * Team & Departments — Customer-facing operations hub.
 *
 * This is the primary place a workspace owner manages everything related
 * to people who handle visitors:
 *
 *   • Section A — Departments (routing groups: Sales, Support, Demo…)
 *   • Section B — Team Members (customer-facing roles only), with who
 *     receives chats: each member's "Receive chats" switch and maximum of
 *     open chats (the owner's too), and the rules in plain words
 *     (components/members/MemberChatRouting.tsx)
 *
 * Internal/non-customer-facing roles (billing, SEO, analytics, developer,
 * marketing, viewer, admin) live on /settings/staff-access. The mental
 * model is intentionally split:
 *
 *   Team & Departments → who handles customers, where they get routed
 *   Staff Access       → who handles internal workspace work
 *
 * No backend logic is rewritten — this page composes the existing
 * workspace_departments / workspace_department_members tables and the
 * existing role/permission system.
 */
import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useRequestIdBook } from '@/features/invitations/requestIds';
import { InvitationManagement } from '@/features/invitations/InvitationManagement';
import { toast } from '@/lib/toast';
import { SettingsRequestError, settingsErrorMessage } from '@/lib/settingsErrors';
import {
  Building2, Plus, Trash2, Users, MessageSquare, Phone, Video,
  Loader2, UserPlus, Crown,
  Mail, Search, Settings2, ArrowRight, Ban, ShieldCheck,
} from 'lucide-react';

import { useActiveWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { SeatLockedBadge, SeatLockedSummary } from '@/components/members/SeatLocked';
import { MemberActionConfirm, type MemberAction } from '@/components/members/MemberActionConfirm';
import { isSeatLocked, type SeatLockable } from '@/hooks/useOwnSeat';
import { useAuth } from '@/features/auth/AuthContext';
import { ReadPending } from '@/components/common/ReadPending';
import { useTranslation } from '@/i18n';
import { useTeamPresence, presenceMap } from '@/hooks/useTeamPresence';
import { PhoneCall } from 'lucide-react';
import {
  useCallCenterCapabilities,
  useCallCenterSettings,
  useUpdateCallCenterSettings,
} from '@/hooks/useCallCenter';
import { useWorkspaceEffectiveEntitlements } from '@/hooks/useEntitlements';
import { useWorkspaceMembers } from '@/hooks/useWorkspaceMembers';
import { useWidgetSettings } from '@/hooks/useWidgetSettings';
import { useChatRoutingPolicy } from '@/hooks/useChatRouting';
import { DEFAULT_CHAT_CAPACITY } from '@/lib/chat-routing-api';
import {
  ChatReceiversNote,
  MemberChatRoutingControls,
  type MemberChatRoutingRow,
} from '@/components/members/MemberChatRouting';
import { isRoutableChatRole } from '../../../../shared/chatRoles';
import {
  listDepartments, createDepartment, updateDepartment, deleteDepartment,
  listDepartmentMembers, setDepartmentMembers,
  type Department,
} from '@/lib/workspace-departments-api';

const API_BASE = RESOLVED_API_BASE;

// Team/member management goes through the backend (gs_session cookie +
// service_role) rather than direct supabase.from() calls — the dashboard's
// browser session no longer carries a Supabase Auth JWT, so auth.uid()-scoped
// RLS on a direct query would silently return/write nothing. See
// server/routes/workspaceMembers.ts.
async function teamApi<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new SettingsRequestError(body?.error || `HTTP ${res.status}`, res.status);
  }
  return res.json();
}

import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { OperatorAvatar } from '@/components/ui/operator-avatar';
import { Checkbox } from '@/components/ui/checkbox';
import { TranslateLink } from '@/features/contentTranslation/TranslateLink';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';

/** A row of GET /api/workspace-members, as far as this page reads it. */
interface WorkspaceMemberRow extends SeatLockable {
  id: string;
  user_id: string;
  role: string;
  suspended_at?: string | null;
  department_names?: string[] | null;
  /** Migration 278: "Receive chats automatically" (default on) and their own maximum (null = default). */
  receives_chats?: boolean | null;
  max_concurrent_chats?: number | null;
  profile?: { full_name?: string | null; email?: string | null; avatar_url?: string | null } | null;
}

/**
 * Customer-facing roles are stored in `workspace_members.role` but are
 * intentionally NOT exposed in this UI. Workspace owners think in terms of
 * "team members" and "departments" — not raw role taxonomy. The base role
 * (`agent`) is assigned silently when inviting from this page.
 *
 * Who counts is shared/chatRoles.ts (ROUTABLE_CHAT_ROLES): the owner (they
 * answer chats and calls too) and the team roles, legacy values included
 * (`team_lead`, `support_agent`, `sales_agent`), shown as plain team
 * members. The same list decides who chat routing may give a chat.
 */
const isCustomerFacingRole = isRoutableChatRole;

/**
 * Reads again everything that shows departments or who is in them. The member
 * lines take their departments from the member list, not from the departments.
 */
function invalidateDepartments(qc: QueryClient, wsId: string | undefined) {
  for (const key of [
    'workspace-departments', 'ws-departments-list', 'ws-members', 'workspace-members',
    'department-members', 'ws-department-member-assignments',
  ]) {
    qc.invalidateQueries({ queryKey: [key, wsId] });
  }
}

export default function TeamDepartmentsPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { workspace } = useActiveWorkspace();
  const wsPath = useWorkspacePath();
  const wsId = workspace?.id;
  const qc = useQueryClient();
  const requestIds = useRequestIdBook();

  /* ─── Departments ─── */
  const departmentList = useQuery({
    queryKey: ['workspace-departments', wsId],
    queryFn: () => listDepartments(wsId!),
    enabled: !!wsId,
  });
  const departments = departmentList.data ?? [];

  const [showCreateDept, setShowCreateDept] = useState(false);
  const [editingDept, setEditingDept] = useState<Department | null>(null);
  const [membersFor, setMembersFor] = useState<Department | null>(null);

  const invalidateDepts = () => invalidateDepartments(qc, wsId);

  const toggleEnabled = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      updateDepartment(wsId!, id, { enabled }),
    onSuccess: invalidateDepts,
    onError: (e: Error) => toast.error(settingsErrorMessage(e, t)),
  });

  const removeDept = useMutation({
    mutationFn: (id: string) => deleteDepartment(wsId!, id),
    onSuccess: () => { toast.success(t('teamDept.toastDeptDeleted')); invalidateDepts(); },
    onError: (e: Error) => toast.error(t(e.message === 'department_in_pending_invitation'
      ? 'teamDept.toastDeptInvited'
      : 'teamDept.toastDeptDeleteFailed')),
  });

  /* ─── Members (customer-facing only) ─── */
  const memberList = useQuery({
    queryKey: ['ws-members', wsId],
    queryFn: async () => {
      const { members } = await teamApi<{ members: WorkspaceMemberRow[] }>(`/api/workspace-members?workspaceId=${wsId}`);
      return members;
    },
    enabled: !!wsId,
  });

  const allMembers = useMemo(() => memberList.data ?? [], [memberList.data]);

  const customerMembers = useMemo(
    () => allMembers.filter((m) => isCustomerFacingRole(m.role)),
    [allMembers],
  );

  /* ─── Department assignments per user ─── */
  const deptsByUser = new Map<string, string[]>(
    allMembers.map((m) => [m.user_id, m.department_names ?? []]),
  );

  /* ─── Presence + filters ─── */
  const { data: presenceData } = useTeamPresence(wsId);
  const presenceByUser = presenceMap(presenceData?.presence);

  /* ─── Chat routing: the workspace default maximum, the mode, the platform's rules ─── */
  const { data: widgetSettings } = useWidgetSettings(wsId);
  const { data: routingPolicy } = useChatRoutingPolicy(wsId);
  // Null while the workspace's settings are not read: no number is told then.
  const defaultMaxChats = widgetSettings === undefined ? null : widgetSettings?.default_max_concurrent_chats ?? DEFAULT_CHAT_CAPACITY;
  const onChatRoutingSaved = (row: MemberChatRoutingRow) => {
    qc.setQueryData<WorkspaceMemberRow[]>(['ws-members', wsId], (rows) =>
      rows?.map((r) => (r.id === row.id
        ? { ...r, receives_chats: row.receives_chats, max_concurrent_chats: row.max_concurrent_chats }
        : r)),
    );
  };

  const [search, setSearch] = useState('');
  const visibleMembers = customerMembers.filter((m) =>
    !search ||
    m.profile?.full_name?.toLowerCase().includes(search.toLowerCase()) ||
    m.profile?.email?.toLowerCase().includes(search.toLowerCase()),
  );

  /* ─── Standalone Call Center master switch ─── */
  const { data: ccCaps } = useCallCenterCapabilities(wsId);
  const { data: ccSettings } = useCallCenterSettings(wsId);
  const updateCc = useUpdateCallCenterSettings(wsId);
  const ccPlatformEnabled = !!ccCaps?.platform_enabled;
  const ccEnabled = !!ccSettings?.settings?.enabled;

  /* ─── Plan entitlements: hide anything the plan does not include ─── */
  const { data: ent } = useWorkspaceEffectiveEntitlements(wsId);
  const has = (bucket: 'modules' | 'features' | 'channels', key: string, fallback = false) => {
    const v = ent?.[bucket]?.[key];
    return v ? !!v.value : fallback;
  };
  const planCaps = {
    // While entitlements load we stay conservative and show nothing new.
    loaded: !!ent,
    chat: has('modules', 'chat'),
    tickets: has('modules', 'help_center'),
    widgetVoice: has('modules', 'voice_video') && has('channels', 'voice'),
    widgetVideo: has('modules', 'voice_video') && has('channels', 'video'),
    callCenter: has('modules', 'call_center') && ccPlatformEnabled,
    ccVoice: has('modules', 'call_center') && has('channels', 'voice'),
    ccVideo: has('modules', 'call_center') && has('channels', 'video'),
    ccCallback: has('features', 'call_callbacks') && !!ccCaps?.platform_callback_enabled,
  };
  // A plan without automatic routing assigns as Manual, whatever is stored.
  const manualAssignment = (!!ent && !has('features', 'widget_assignment_routing'))
    || widgetSettings?.assignment_mode === 'manual';

  const toggleCallCenter = (enabled: boolean) => {
    updateCc.mutate(
      { enabled },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ['call-center'] });
          toast.success(t(enabled ? 'teamDept.ccMasterOn' : 'teamDept.ccMasterOff'));
        },
        onError: (e: Error) => toast.error(settingsErrorMessage(e, t)),
      },
    );
  };


  /* ─── Member actions ─── */
  const [editDeptsFor, setEditDeptsFor] = useState<{ userId: string; name: string } | null>(null);

  // Suspending and removing ask first; lifting a suspension does not.
  const [asking, setAsking] = useState<MemberAction | null>(null);

  const setBan = useMutation({
    mutationFn: async ({ memberId, suspended }: { memberId: string; suspended: boolean }) => {
      await teamApi(`/api/workspace-members/${memberId}/suspension?workspaceId=${wsId}`, {
        method: 'PATCH',
        body: JSON.stringify({ suspended }),
      });
    },
    onSuccess: (_d, v) => {
      toast.success(t(v.suspended ? 'memberBan.toastBanned' : 'memberBan.toastUnbanned'));
      qc.invalidateQueries({ queryKey: ['ws-members', wsId] });
    },
    onError: (e: Error) => toast.error(settingsErrorMessage(e, t)),
  });

  const removeMember = useMutation({
    mutationFn: async (memberId: string) => {
      // Offboarding is destructive: a transport retry must replay the
      // committed result, so the requestId is stable per logical removal.
      await teamApi(`/api/workspace-members/${memberId}?workspaceId=${wsId}`, {
        method: 'DELETE',
        body: JSON.stringify({ requestId: requestIds.get(`offboard:${wsId}:${memberId}`) }),
      });
    },
    onSettled: (_d, _e, memberId) => requestIds.reset(`offboard:${wsId}:${memberId}`),
    onSuccess: () => {
      toast.success(t('teamDept.toastMemberRemoved'));
      // The department dialogs' people too.
      invalidateDepts();
    },
    onError: (e: Error) => toast.error(settingsErrorMessage(e, t)),
  });

  if (!workspace) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-fade-in">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground flex items-center gap-2">
            <Users className="h-6 w-6" />
            {t('teamDept.title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground max-w-2xl">
            {t('teamDept.subtitleBefore')}
            <Link to={wsPath('/settings/staff-access')} className="text-primary hover:underline">
              {t('teamDept.staffAccess')}
            </Link>.
          </p>
        </div>
      </div>





      {/* ═══════════ Section A — Departments ═══════════ */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              {t('teamDept.departments')}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t('teamDept.departmentsHint')}
            </p>
            <TranslateLink kind="department" className="mt-1" />
          </div>
          <Button onClick={() => setShowCreateDept(true)} size="sm">
            <Plus className="h-4 w-4 me-2" /> {t('teamDept.newDepartment')}
          </Button>
        </div>

        <Card className="p-0 overflow-hidden border-border/60">
          {!departmentList.data ? (
            <ReadPending query={departmentList} skeleton={<div className="p-8 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto text-muted-foreground" /></div>} />
          ) : departments.length === 0 ? (
            <div className="p-12 text-center">
              <div className="mx-auto mb-4 w-12 h-12 rounded-full bg-muted/50 flex items-center justify-center">
                <Building2 className="h-6 w-6 text-muted-foreground" />
              </div>
              <p className="font-medium text-foreground">{t('teamDept.noDepartments')}</p>
              <p className="text-sm text-muted-foreground mt-1.5 mb-5 max-w-sm mx-auto">
                {t('teamDept.noDepartmentsHint')}
              </p>
              <Button variant="outline" onClick={() => setShowCreateDept(true)}>
                <Plus className="h-4 w-4 me-2" /> {t('teamDept.newDepartment')}
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-border/60">
              {departments.map((d) => (
                <div key={d.id} data-department-row className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 hover:bg-muted/30 transition-colors sm:flex-nowrap">
                  {/* A phone: the name and its channels take the first line alone, the buttons the next. */}
                  <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-foreground truncate">{d.name}</span>
                      {!d.enabled && <Badge variant="outline" className="text-[10px]">{t('teamDept.disabledBadge')}</Badge>}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-muted-foreground">
                      {d.chat_enabled && <span className="flex items-center gap-1"><MessageSquare className="h-3 w-3" /> {t('teamDept.chLiveChat')}</span>}
                      {d.tickets_enabled && <span className="flex items-center gap-1"><MessageSquare className="h-3 w-3" /> {t('teamDept.chTickets')}</span>}
                      {d.audio_enabled && <span className="flex items-center gap-1"><Phone className="h-3 w-3" /> {t('teamDept.chWidgetVoice')}</span>}
                      {d.video_enabled && <span className="flex items-center gap-1"><Video className="h-3 w-3" /> {t('teamDept.chWidgetVideo')}</span>}
                      {d.cc_voice_enabled && <span className="flex items-center gap-1"><Phone className="h-3 w-3" /> {t('teamDept.chCcVoice')}</span>}
                      {d.cc_video_enabled && <span className="flex items-center gap-1"><Video className="h-3 w-3" /> {t('teamDept.chCcVideo')}</span>}
                      {d.cc_callback_enabled && <span className="flex items-center gap-1"><Phone className="h-3 w-3" /> {t('teamDept.chCcCallback')}</span>}
                      {!d.chat_enabled && !d.tickets_enabled && !d.audio_enabled && !d.video_enabled
                        && !d.cc_voice_enabled && !d.cc_video_enabled && !d.cc_callback_enabled && (
                        <span className="italic">{t('teamDept.noChannels')}</span>
                      )}
                    </div>
                  </div>
                  {/* Each names its department: read out, "Edit" alone is every row's. */}
                  <Button variant="ghost" size="sm" aria-label={`${t('teamDept.membersBtn')}: ${d.name}`} onClick={() => setMembersFor(d)}>
                    <Users className="h-4 w-4 me-1" /> {t('teamDept.membersBtn')}
                  </Button>
                  <Switch
                    checked={d.enabled}
                    aria-label={`${t('teamDept.deptEnabled')}: ${d.name}`}
                    onCheckedChange={(v) => toggleEnabled.mutate({ id: d.id, enabled: v })}
                  />
                  <Button variant="ghost" size="sm" aria-label={`${t('teamDept.editBtn')}: ${d.name}`} onClick={() => setEditingDept(d)}>{t('teamDept.editBtn')}</Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t('common.delete')}: ${d.name}`}
                    onClick={() => { if (confirm(t('teamDept.deleteDeptConfirm', { name: d.name }))) removeDept.mutate(d.id); }}
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      </section>

      {/* ═══════════ Section B — Team Members ═══════════ */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
              <Users className="h-4 w-4 text-muted-foreground" />
              {t('teamDept.teamMembers')}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t('teamDept.teamMembersHint')}
            </p>
          </div>
        </div>

        {defaultMaxChats !== null && (
          <ChatReceiversNote
            generalPoolEnabled={routingPolicy?.general_pool_enabled !== false}
            manual={manualAssignment}
            defaultMax={defaultMaxChats}
            behaviourPath={wsPath('/widget')}
          />
        )}

        <Card className="overflow-hidden border-border/60">
          <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-3">
            <div className="text-xs text-muted-foreground">
              {t('teamDept.memberCount', { count: memberList.data ? String(customerMembers.length) : '—' })}
            </div>
            <div className="relative w-full max-w-xs">
              <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={t('teamDept.searchPlaceholder')}
                className="ps-9 h-9 text-xs"
              />
            </div>
          </div>

          <SeatLockedSummary count={customerMembers.filter(isSeatLocked).length} />

          {!memberList.data ? (
            <ReadPending query={memberList} skeleton={<div className="p-8 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto text-muted-foreground" /></div>} />
          ) : visibleMembers.length === 0 ? (
            <div className="py-12 text-center">
              {search ? (
                <p className="text-sm text-muted-foreground">{t('teamDept.noSearchResults')}</p>
              ) : (
                <>
                  <div className="mx-auto mb-4 w-12 h-12 rounded-full bg-muted/50 flex items-center justify-center">
                    <UserPlus className="h-6 w-6 text-muted-foreground" />
                  </div>
                  <p className="font-medium text-foreground">{t('teamDept.noMembers')}</p>
                  <p className="text-sm text-muted-foreground mt-1.5 mb-5 max-w-sm mx-auto">
                    {t('teamDept.noMembersHint')}
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="divide-y divide-border/60">
              {visibleMembers.map((m) => {
                const isOwner = m.role === 'owner';
                const isCurrent = m.user_id === user?.id;
                const presence = presenceByUser.get(m.user_id);
                const isOnline = presence?.state === 'online';
                const userDepts = deptsByUser.get(m.user_id) ?? [];
                const memberName = m.profile?.full_name || m.profile?.email || t('teamDept.memberFallback');
                return (
                  <div key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 hover:bg-muted/30 transition-colors">
                    <div className="relative shrink-0">
                      <OperatorAvatar
                        src={m.profile?.avatar_url}
                        alt={m.profile?.full_name || m.profile?.email || ''}
                        tone="tint"
                      />
                      <span
                        aria-hidden
                        title={isOnline ? t('teamDept.online') : t('teamDept.offline')}
                        className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-background ${isOnline ? 'bg-emerald-500' : 'bg-muted-foreground/40'}`}
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span dir="auto" className="text-sm font-medium text-foreground truncate">
                          {m.profile?.full_name || '—'}
                        </span>
                        {isCurrent && <Badge variant="outline" className="text-[9px] px-1.5 py-0">{t('teamDept.youBadge')}</Badge>}
                        {isOwner && <Crown className="w-3.5 h-3.5 text-amber-400" />}
                        {m.suspended_at && (
                          <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-destructive/40 text-destructive">
                            {t('memberBan.bannedBadge')}
                          </Badge>
                        )}
                        {isSeatLocked(m) && <SeatLockedBadge />}
                      </div>
                      <p dir="ltr" className="text-xs text-muted-foreground truncate">{m.profile?.email}</p>
                    </div>

                    {/* Department membership. A phone: a line of its own, as the owner and you have no menu. */}
                    <div className="order-last basis-full ps-[3.25rem] md:order-none md:basis-auto md:ps-0">
                      <button
                        type="button"
                        onClick={() => setEditDeptsFor({
                          userId: m.user_id,
                          name: m.profile?.full_name || m.profile?.email || 'member',
                        })}
                        title={userDepts.length ? userDepts.join(', ') : t('teamDept.noDeptTooltip')}
                        aria-label={`${t('teamDept.manageDepartments')}: ${memberName}, ${userDepts.length ? userDepts.join(', ') : t('teamDept.generalPool')}`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background/40 px-2.5 py-1 text-[10px] text-muted-foreground hover:text-foreground hover:border-border transition-colors max-w-[200px]"
                      >
                        <Building2 className="w-3 h-3 shrink-0" />
                        <span className="truncate">
                          {userDepts.length === 0
                            ? t('teamDept.generalPool')
                            : userDepts.length === 1
                              ? userDepts[0]
                              : `${userDepts[0]} +${userDepts.length - 1}`}
                        </span>
                      </button>
                    </div>

                    {/* Chat routing — everyone here, the owner and you included. */}
                    <div className="order-last basis-full ps-[3.25rem] md:order-none md:basis-auto md:ps-0">
                      <MemberChatRoutingControls
                        workspaceId={wsId!}
                        memberId={m.id}
                        name={memberName}
                        receivesChats={m.receives_chats !== false}
                        maxConcurrentChats={m.max_concurrent_chats ?? null}
                        defaultMax={defaultMaxChats}
                        onSaved={onChatRoutingSaved}
                      />
                    </div>

                    {!isOwner && !isCurrent && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`${t('common.actions')}: ${memberName}`}>
                            <Settings2 className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onClick={() => setEditDeptsFor({
                              userId: m.user_id,
                              name: m.profile?.full_name || m.profile?.email || 'member',
                            })}
                          >
                            <Building2 className="w-3.5 h-3.5 me-2" />
                            {t('teamDept.manageDepartments')}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => (m.suspended_at
                              ? setBan.mutate({ memberId: m.id, suspended: false })
                              : setAsking({ kind: 'ban', memberId: m.id, name: m.profile?.full_name || m.profile?.email || '—' }))}
                          >
                            {m.suspended_at
                              ? <ShieldCheck className="w-3.5 h-3.5 me-2" />
                              : <Ban className="w-3.5 h-3.5 me-2" />}
                            {t(m.suspended_at ? 'memberBan.unbanAction' : 'memberBan.banAction')}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => setAsking({ kind: 'remove', memberId: m.id, name: m.profile?.full_name || m.profile?.email || '—' })}
                            className="text-destructive focus:text-destructive"
                          >
                            <Trash2 className="w-3.5 h-3.5 me-2" />
                            {t('teamDept.removeMember')}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </section>

      <MemberActionConfirm
        action={asking}
        onCancel={() => setAsking(null)}
        onConfirm={({ kind, memberId }) => {
          setAsking(null);
          if (kind === 'ban') setBan.mutate({ memberId, suspended: true });
          else removeMember.mutate(memberId);
        }}
      />

      {/* Pointer to Staff Access */}
      <Card className="p-4 border-border/60 bg-muted/20">
        <div className="flex items-start gap-3 text-sm">
          <ArrowRight className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
          <div className="text-muted-foreground">
            <span className="text-foreground font-medium">{t('teamDept.pointerTitle')}</span>{' '}
            {t('teamDept.pointerTextBefore')}
            <Link to={wsPath('/settings/staff-access')} className="text-primary hover:underline">
              {t('teamDept.staffAccess')}
            </Link>.
          </div>
        </div>
      </Card>

      {/* Dialogs */}
      {showCreateDept && wsId && (
        <DepartmentDialog mode="create" departments={departments} workspaceId={wsId}
          ccPlatformEnabled={ccPlatformEnabled} ccEnabled={ccEnabled} planCaps={planCaps}
          ccBusy={updateCc.isPending || !ccSettings} onToggleCc={toggleCallCenter}
          onClose={() => setShowCreateDept(false)} onSaved={invalidateDepts} />
      )}
      {editingDept && wsId && (
        <DepartmentDialog mode="edit" department={editingDept} departments={departments} workspaceId={wsId}
          ccPlatformEnabled={ccPlatformEnabled} ccEnabled={ccEnabled} planCaps={planCaps}
          ccBusy={updateCc.isPending || !ccSettings} onToggleCc={toggleCallCenter}
          onClose={() => setEditingDept(null)} onSaved={invalidateDepts} />
      )}
      {membersFor && wsId && (
        <DeptMembersDialog department={membersFor} workspaceId={wsId}
          onClose={() => setMembersFor(null)} onSaved={invalidateDepts} />
      )}
      {editDeptsFor && wsId && (
        <MemberDepartmentsDialog
          workspaceId={wsId}
          memberUserId={editDeptsFor.userId}
          memberName={editDeptsFor.name}
          onClose={() => setEditDeptsFor(null)}
        />
      )}

      {wsId && (
        <InvitationManagement workspaceId={wsId} mode="customer_facing" onCreateDepartment={() => setShowCreateDept(true)} />
      )}

    </div>
  );
}

/* ──────────────────────────────────────────────────────────── */
/* Helpers                                                       */
/* ──────────────────────────────────────────────────────────── */

function ToggleRow({
  label, checked, onChange, disabled,
}: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <Label className={`text-xs ${disabled ? 'text-muted-foreground' : 'text-foreground'}`}>{label}</Label>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={label} />
    </div>
  );
}

/**
 * What a dialog saves replaces the whole set, so it starts from the set as it
 * is now: read each time it opens, never a copy kept from the last time.
 */
const READ_ON_OPEN = { gcTime: 0 } as const;

/** In place of a dialog's list until it is read: nothing can be chosen or saved before. */
function ListReading({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  if (!failed) {
    return (
      <div className="py-8 text-center" role="status" aria-label={t('common.loading')}>
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return (
    <div className="space-y-3 py-8 text-center" role="alert">
      <p className="text-sm text-muted-foreground">{t('settings.errors.generic')}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>{t('common.retry')}</Button>
    </div>
  );
}

/** Two departments with this in common read the same to the team and to visitors. */
const sameName = (name: string) => name.replace(/[\s\u200c]+/g, '').toLowerCase();

type DeptPlanCaps = {
  loaded: boolean;
  chat: boolean;
  tickets: boolean;
  widgetVoice: boolean;
  widgetVideo: boolean;
  callCenter: boolean;
  ccVoice: boolean;
  ccVideo: boolean;
  ccCallback: boolean;
};

function DepartmentDialog({
  mode, department, departments, workspaceId, onClose, onSaved,
  ccPlatformEnabled, ccEnabled, ccBusy, onToggleCc, planCaps,
}: {
  mode: 'create' | 'edit';
  department?: Department;
  /** The workspace's departments: a second one with the same name is not saved. */
  departments: Department[];
  workspaceId: string;
  onClose: () => void;
  onSaved: () => void;
  ccPlatformEnabled: boolean;
  ccEnabled: boolean;
  ccBusy: boolean;
  onToggleCc: (v: boolean) => void;
  planCaps: DeptPlanCaps;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    name: department?.name || '',
    enabled: department?.enabled ?? true,
    chat_enabled: department?.chat_enabled ?? true,
    audio_enabled: department?.audio_enabled ?? false,
    video_enabled: department?.video_enabled ?? false,
    sort_order: department?.sort_order ?? 0,
    tickets_enabled: department?.tickets_enabled ?? false,
    cc_voice_enabled: department?.cc_voice_enabled ?? false,
    cc_video_enabled: department?.cc_video_enabled ?? false,
    cc_callback_enabled: department?.cc_callback_enabled ?? false,
  });
  /* Standalone Call Center master — scoped to THIS department only.
     The general pool (members without a department) is never affected. */
  const [deptCcEnabled, setDeptCcEnabled] = useState(
    !!(department?.cc_voice_enabled || department?.cc_video_enabled || department?.cc_callback_enabled),
  );


  // One that already shares its name keeps it while its other settings change.
  const nameTaken = sameName(form.name) !== '' && sameName(form.name) !== sameName(department?.name ?? '')
    && departments.some((d) => d.id !== department?.id && sameName(d.name) === sameName(form.name));

  const save = useMutation({
    mutationFn: () => mode === 'create'
      ? createDepartment(workspaceId, form)
      : updateDepartment(workspaceId, department!.id, form),
    onSuccess: () => {
      toast.success(mode === 'create' ? t('teamDept.toastDeptCreated') : t('teamDept.toastDeptUpdated'));
      onSaved(); onClose();
    },
    onError: (e: Error) => toast.error(settingsErrorMessage(e, t)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{mode === 'create' ? t('teamDept.dlgNewDept') : t('teamDept.dlgEditDept')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-5 py-2">
          <div className="space-y-1.5">
            <Label className="text-xs">{t('teamDept.fieldName')}</Label>
            <Input
              value={form.name}
              maxLength={64}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder={t('teamDept.namePlaceholder')}
              aria-invalid={nameTaken}
            />
            {nameTaken && <p role="alert" className="text-xs text-destructive">{t('teamDept.nameTaken')}</p>}
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t('teamDept.sortOrder')}</Label>
            <Input
              type="number"
              value={form.sort_order}
              onChange={(e) => setForm({ ...form, sort_order: Number(e.target.value) || 0 })}
            />
            <p className="text-[11px] text-muted-foreground">{t('teamDept.sortOrderHint')}</p>
          </div>
          {(planCaps.chat || planCaps.tickets) && (
            <div className="space-y-2.5 rounded-md border border-border/60 bg-muted/20 p-3">
              <Label className="text-xs uppercase tracking-wide text-muted-foreground">{t('teamDept.grpMessaging')}</Label>
              {planCaps.chat && (
                <ToggleRow label={t('teamDept.chLiveChat')} checked={form.chat_enabled}
                  onChange={(v) => setForm({ ...form, chat_enabled: v })} />
              )}
              {planCaps.tickets && (
                <ToggleRow label={t('teamDept.chTickets')} checked={form.tickets_enabled}
                  onChange={(v) => setForm({ ...form, tickets_enabled: v })} />
              )}
            </div>
          )}
          {(planCaps.widgetVoice || planCaps.widgetVideo) && (
            <div className="space-y-2.5 rounded-md border border-border/60 bg-muted/20 p-3">
              <Label className="text-xs uppercase tracking-wide text-muted-foreground">{t('teamDept.grpWidgetCalls')}</Label>
              <p className="text-[11px] text-muted-foreground -mt-1">
                {t('teamDept.grpWidgetCallsHint')}
              </p>
              {planCaps.widgetVoice && (
                <ToggleRow label={t('teamDept.tgWidgetVoice')} checked={form.audio_enabled}
                  onChange={(v) => setForm({ ...form, audio_enabled: v })} />
              )}
              {planCaps.widgetVideo && (
                <ToggleRow label={t('teamDept.tgWidgetVideo')} checked={form.video_enabled}
                  onChange={(v) => setForm({ ...form, video_enabled: v })} />
              )}
            </div>
          )}
          {planCaps.callCenter && (
            <div className="space-y-2.5 rounded-md border border-border/60 bg-muted/20 p-3">
              <Label className="text-xs uppercase tracking-wide text-muted-foreground">{t('teamDept.grpCallCenter')}</Label>
              <div className="rounded-md border border-border/60 bg-background/60 p-2.5 space-y-1">
                <ToggleRow
                  label={t('teamDept.ccMasterTitle')}
                  checked={ccPlatformEnabled && deptCcEnabled}
                  disabled={!ccPlatformEnabled}
                  onChange={(v) => {
                    setDeptCcEnabled(v);
                    if (!v) {
                      setForm((f) => ({
                        ...f,
                        cc_voice_enabled: false,
                        cc_video_enabled: false,
                        cc_callback_enabled: false,
                      }));
                    }
                  }}
                />
                <p className="text-[11px] text-muted-foreground">
                  {ccPlatformEnabled ? t('teamDept.ccMasterHint') : t('teamDept.ccMasterPlatformOff')}
                </p>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t('teamDept.grpCallCenterHint')}
              </p>
              {planCaps.ccVoice && (
                <ToggleRow label={t('teamDept.tgCcVoice')} checked={form.cc_voice_enabled}
                  disabled={!ccPlatformEnabled || !deptCcEnabled}
                  onChange={(v) => setForm({ ...form, cc_voice_enabled: v })} />
              )}
              {planCaps.ccVideo && (
                <ToggleRow label={t('teamDept.tgCcVideo')} checked={form.cc_video_enabled}
                  disabled={!ccPlatformEnabled || !deptCcEnabled}
                  onChange={(v) => setForm({ ...form, cc_video_enabled: v })} />
              )}
              {planCaps.ccCallback && (
                <ToggleRow label={t('teamDept.tgCcCallback')} checked={form.cc_callback_enabled}
                  disabled={!ccPlatformEnabled || !deptCcEnabled}
                  onChange={(v) => setForm({ ...form, cc_callback_enabled: v })} />
              )}
            </div>
          )}

          <div className="rounded-md border border-border/60 p-3">
            <ToggleRow label={t('teamDept.deptEnabled')} checked={form.enabled}
              onChange={(v) => setForm({ ...form, enabled: v })} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t('teamDept.cancel')}</Button>
          <Button onClick={() => save.mutate()} disabled={!form.name.trim() || nameTaken || save.isPending}>
            {save.isPending && <Loader2 className="h-4 w-4 me-2 animate-spin" />} {t('teamDept.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeptMembersDialog({
  department, workspaceId, onClose, onSaved,
}: {
  department: Department;
  workspaceId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const wsMembers = useWorkspaceMembers(workspaceId);
  const allWsMembers = useMemo(() => wsMembers.data ?? [], [wsMembers.data]);
  // Departments are customer-facing routing buckets, so the picker only
  // surfaces customer-facing members. Internal staff (billing, SEO,
  // analytics, developer, marketing, viewer, admin) live on Staff Access
  // and must never appear here.
  const members = useMemo(
    () => allWsMembers.filter((m) => isCustomerFacingRole(m.role)),
    [allWsMembers],
  );
  const assigned = useQuery({
    queryKey: ['department-members', workspaceId, department.id],
    queryFn: () => listDepartmentMembers(workspaceId, department.id),
    ...READ_ON_OPEN,
  });
  const ready = !!assigned.data && !!wsMembers.data;
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const sel = useMemo(() => selected ?? new Set(assigned.data), [selected, assigned.data]);

  const save = useMutation({
    mutationFn: () => setDepartmentMembers(workspaceId, department.id, Array.from(sel)),
    onSuccess: () => { toast.success(t('teamDept.toastMembersUpdated')); onSaved(); onClose(); },
    onError: (e: Error) => {
      toast.error(settingsErrorMessage(e, t));
      // Someone chosen left meanwhile: start again from the list as it is.
      if (e.message === 'not_workspace_members') { setSelected(null); onSaved(); }
    },
  });

  const toggle = (uid: string) => {
    const next = new Set<string>(sel);
    if (next.has(uid)) next.delete(uid); else next.add(uid);
    setSelected(next);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('teamDept.dlgDeptMembersTitle', { name: department.name })}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">
          {t('teamDept.dlgDeptMembersHint')}
        </p>
        <div className="space-y-1 max-h-[50vh] overflow-y-auto py-2">
          {!ready ? (
            <ListReading
              failed={assigned.isError || wsMembers.isError}
              onRetry={() => { void assigned.refetch(); if (wsMembers.isError) void wsMembers.refetch(); }}
            />
          ) : members.length === 0 ? (
            <div className="text-center py-8">
              <Users className="h-8 w-8 mx-auto text-muted-foreground/50 mb-2" />
              <p className="text-sm font-medium text-foreground">{t('teamDept.noMembers')}</p>
              <p className="text-xs text-muted-foreground mt-1">
                {t('teamDept.dlgNoMembersHint')}
              </p>
            </div>
          ) : (
            members.map((m) => (
              <label key={m.user_id}
                className="flex items-center gap-3 p-2 rounded-md hover:bg-muted/40 cursor-pointer">
                <Checkbox checked={sel.has(m.user_id)} onCheckedChange={() => toggle(m.user_id)} />
                <OperatorAvatar src={m.avatar_url} className="h-7 w-7" tone="tint" />
                <div className="flex-1 min-w-0">
                  <div dir="auto" className="text-sm text-foreground truncate">{m.full_name || m.email}</div>
                  <div dir="ltr" className="text-xs text-muted-foreground truncate">{m.email}</div>
                </div>
              </label>
            ))
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t('teamDept.cancel')}</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !ready}>
            {save.isPending && <Loader2 className="h-4 w-4 me-2 animate-spin" />} {t('teamDept.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MemberDepartmentsDialog({
  workspaceId, memberUserId, memberName, onClose,
}: {
  workspaceId: string;
  memberUserId: string;
  memberName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const departmentList = useQuery({
    queryKey: ['ws-departments-list', workspaceId],
    queryFn: () => listDepartments(workspaceId),
  });
  const departments = departmentList.data ?? [];
  const assigned = useQuery<string[]>({
    queryKey: ['ws-department-member-assignments', workspaceId, memberUserId],
    queryFn: async () => {
      const { department_ids } = await teamApi<{ department_ids: string[] }>(
        `/api/workspace-members/user/${memberUserId}/departments?workspaceId=${workspaceId}`,
      );
      return department_ids ?? [];
    },
    ...READ_ON_OPEN,
  });
  const ready = !!assigned.data && !!departmentList.data;

  const [draft, setDraft] = useState<Set<string> | null>(null);
  const sel = useMemo<Set<string>>(
    () => draft ?? new Set<string>(assigned.data),
    [draft, assigned.data],
  );

  const save = useMutation({
    mutationFn: async () => {
      await teamApi(`/api/workspace-members/user/${memberUserId}/departments?workspaceId=${workspaceId}`, {
        method: 'PUT',
        body: JSON.stringify({ department_ids: Array.from(sel) }),
      });
    },
    onSuccess: () => {
      toast.success(t('teamDept.toastDeptsUpdated'));
      invalidateDepartments(queryClient, workspaceId);
      onClose();
    },
    onError: (e: Error) => {
      toast.error(settingsErrorMessage(e, t));
      // One chosen was deleted meanwhile: start again from the list as it is.
      if (e.message === 'department_not_in_workspace') { setDraft(null); invalidateDepartments(queryClient, workspaceId); }
    },
  });

  const toggle = (id: string) => {
    const next = new Set<string>(sel);
    if (next.has(id)) next.delete(id); else next.add(id);
    setDraft(next);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('teamDept.dlgAssignDepts', { name: memberName })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-1 max-h-[50vh] overflow-y-auto py-2">
          {!ready ? (
            <ListReading
              failed={assigned.isError || departmentList.isError}
              onRetry={() => { void assigned.refetch(); if (departmentList.isError) void departmentList.refetch(); }}
            />
          ) : departments.length === 0 ? (
            <div className="text-center py-8">
              <Building2 className="h-8 w-8 mx-auto text-muted-foreground/50 mb-2" />
              <p className="text-sm font-medium text-foreground">{t('teamDept.noDepartments')}</p>
              <p className="text-xs text-muted-foreground mt-1">
                {t('teamDept.dlgNoDeptsHint')}
              </p>
            </div>
          ) : (
            departments.map((d) => (
              <label key={d.id}
                className="flex items-center gap-3 p-2 rounded-md hover:bg-muted/40 cursor-pointer">
                <Checkbox checked={sel.has(d.id)} onCheckedChange={() => toggle(d.id)} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-foreground truncate">{d.name}</div>
                  {!d.enabled && (
                    <div className="text-[10px] text-muted-foreground mt-0.5">{t('teamDept.disabledBadge')}</div>
                  )}
                </div>
              </label>
            ))
          )}
        </div>
        <p className="text-xs text-muted-foreground border-t border-border/60 pt-3">
          {t('teamDept.generalPoolNote')}
        </p>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t('teamDept.cancel')}</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !ready}>
            {save.isPending && <Loader2 className="h-4 w-4 me-2 animate-spin" />} {t('teamDept.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* Canonical customer-facing base role (shared invitation UI reuses it) */
export const DEFAULT_CUSTOMER_FACING_ROLE = 'agent' as const;
