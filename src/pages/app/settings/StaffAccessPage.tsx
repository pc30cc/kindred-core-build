/**
 * Staff Access — Internal / non-customer-facing workspace members.
 *
 * For people who do NOT primarily handle visitor conversations:
 *   • billing / finance
 *   • SEO
 *   • analytics
 *   • marketing
 *   • developers
 *   • internal admins
 *   • viewers
 *
 * Department/routing concepts are intentionally absent here. Customer-facing
 * members (agents, support, sales, team leads) are managed on
 * /settings/team-departments.
 *
 * Backend reuse: this page reads/writes the same `workspace_members` table
 * and uses the same `workspace_invitations` flow as the legacy Team page —
 * no schema changes, no new APIs.
 */
import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toast } from '@/lib/toast';
import { SettingsRequestError, settingsErrorMessage } from '@/lib/settingsErrors';
import { useRequestIdBook } from '@/features/invitations/requestIds';
import {
  Shield, Search, Crown, Loader2, Trash2, Settings2, Ban, ShieldCheck,
  ArrowRight, Users,
} from 'lucide-react';

import { useTranslation } from '@/i18n';
import { useActiveWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { SeatLockedBadge, SeatLockedSummary } from '@/components/members/SeatLocked';
import { MemberActionConfirm, type MemberAction } from '@/components/members/MemberActionConfirm';
import { isSeatLocked, type SeatLockable } from '@/hooks/useOwnSeat';
import { useAuth } from '@/features/auth/AuthContext';

import { ReadPending } from '@/components/common/ReadPending';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { OperatorAvatar } from '@/components/ui/operator-avatar';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { InvitationManagement } from '@/features/invitations/InvitationManagement';
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';

/** A row of GET /api/workspace-members, as far as this page reads it. */
interface WorkspaceMemberRow extends SeatLockable {
  id: string;
  user_id: string;
  role: string;
  suspended_at?: string | null;
  department_names?: string[] | null;
  profile?: { full_name?: string | null; email?: string | null; avatar_url?: string | null } | null;
}

/**
 * Internal/staff role identifiers. These map 1:1 to the existing role
 * column on workspace_members — we just present them in a dedicated page.
 * "owner" is shown for completeness when the workspace owner also appears
 * here, but is not invitable from this page.
 */
const STAFF_ROLES = [
  'admin',
  'marketing_manager',
  'seo_manager',
  'analyst',
  'developer',
  'billing',
  'viewer',
] as const;

const API_BASE = RESOLVED_API_BASE;

// Member management goes through the backend (gs_session cookie +
// service_role) rather than direct supabase.from() calls — see
// server/routes/workspaceMembers.ts and TeamPage.tsx's equivalent helper.
async function staffApi<T>(path: string, options?: RequestInit): Promise<T> {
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

const ROLE_BADGE: Record<string, string> = {
  owner: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
  admin: 'bg-primary/10 text-primary border-primary/20',
  marketing_manager: 'bg-pink-500/10 text-pink-400 border-pink-500/20',
  seo_manager: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
  analyst: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
  developer: 'bg-lime-500/10 text-lime-400 border-lime-500/20',
  billing: 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20',
  viewer: 'bg-secondary text-muted-foreground border-border',
};

export default function StaffAccessPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { workspace } = useActiveWorkspace();
  const wsPath = useWorkspacePath();
  const wsId = workspace?.id;
  const qc = useQueryClient();
  const requestIds = useRequestIdBook();

  const memberList = useQuery({
    queryKey: ['ws-members', wsId],
    queryFn: async () => {
      const { members } = await staffApi<{ members: WorkspaceMemberRow[] }>(`/api/workspace-members?workspaceId=${wsId}`);
      return members;
    },
    enabled: !!wsId,
  });
  const allMembers = useMemo(() => memberList.data ?? [], [memberList.data]);
  /** A count of members once they are read; a dash until then, never 0. */
  const countOf = (n: number) => (memberList.data ? String(n) : '—');

  const staffMembers = useMemo(
    () => allMembers.filter((m) =>
      m.role === 'owner' || (STAFF_ROLES as readonly string[]).includes(m.role),
    ),
    [allMembers],
  );

  const [search, setSearch] = useState('');
  const visible = staffMembers.filter((m) =>
    !search ||
    m.profile?.full_name?.toLowerCase().includes(search.toLowerCase()) ||
    m.profile?.email?.toLowerCase().includes(search.toLowerCase()),
  );

  // Admins are the owner's to manage (server/routes/workspaceMembers.ts): an
  // admin is offered neither the role nor a menu on another admin.
  const managesAdmins = allMembers.find((m) => m.user_id === user?.id)?.role !== 'admin';
  const failed = (e: Error) => toast.error(settingsErrorMessage(e, t));

  const updateRole = useMutation({
    mutationFn: async ({ memberId, newRole }: { memberId: string; newRole: string }) => {
      await staffApi(`/api/workspace-members/${memberId}?workspaceId=${wsId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: newRole }),
      });
    },
    onSuccess: () => {
      toast.success(t('staffAccess.roleUpdated'));
      qc.invalidateQueries({ queryKey: ['ws-members', wsId] });
    },
    onError: failed,
  });

  // Suspending and removing ask first; lifting a suspension does not.
  const [asking, setAsking] = useState<MemberAction | null>(null);

  // Banning keeps the membership row (history/audit intact) but the server
  // denies every workspace capability while the ban is active.
  const setBan = useMutation({
    mutationFn: async ({ memberId, suspended }: { memberId: string; suspended: boolean }) => {
      await staffApi(`/api/workspace-members/${memberId}/suspension?workspaceId=${wsId}`, {
        method: 'PATCH',
        body: JSON.stringify({ suspended }),
      });
    },
    onSuccess: (_d, v) => {
      toast.success(t(v.suspended ? 'memberBan.toastBanned' : 'memberBan.toastUnbanned'));
      qc.invalidateQueries({ queryKey: ['ws-members', wsId] });
    },
    onError: failed,
  });

  const removeMember = useMutation({
    mutationFn: async (memberId: string) => {
      // Offboarding is destructive: a transport retry must replay the
      // committed result, so the requestId is stable per logical removal.
      await staffApi(`/api/workspace-members/${memberId}?workspaceId=${wsId}`, {
        method: 'DELETE',
        body: JSON.stringify({ requestId: requestIds.get(`offboard:${wsId}:${memberId}`) }),
      });
    },
    onSettled: (_d, _e, memberId) => requestIds.reset(`offboard:${wsId}:${memberId}`),
    onSuccess: () => {
      toast.success(t('staffAccess.memberRemoved'));
      qc.invalidateQueries({ queryKey: ['ws-members', wsId] });
    },
    onError: failed,
  });


  const roleLabel = (role: string) =>
    t(`staffAccess.roles.${role}` as Parameters<typeof t>[0]);
  const roleHint = (role: string) =>
    t(`staffAccess.hints.${role}` as Parameters<typeof t>[0]);
  const teamLink = (
    <Link to={wsPath('/settings/team-departments')} className="text-primary hover:underline">
      {t('staffAccess.teamLink')}
    </Link>
  );
  const [subtitleBefore, subtitleAfter] = t('staffAccess.subtitleLink').split('{{link}}');

  if (!workspace) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-fade-in">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground flex items-center gap-2">
            <Shield className="h-6 w-6" />
            {t('staffAccess.title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground max-w-2xl">
            {t('staffAccess.subtitle')}{' '}
            {subtitleBefore}{teamLink}{subtitleAfter}
          </p>
        </div>
      </div>

      {/* Access types overview */}
      <Card className="border-border/60">
        <div className="border-b border-border/60 px-5 py-3">
          <h2 className="text-sm font-semibold text-foreground">{t('staffAccess.accessTypes')}</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t('staffAccess.accessTypesHint')}
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4">
          {STAFF_ROLES.map(role => (
            <div key={role}
              className="rounded-lg border border-border/60 bg-background/40 p-3">
              <div className="flex items-center justify-between mb-1">
                <Badge className={`text-[10px] px-2 py-0.5 border ${ROLE_BADGE[role]}`}>
                  {roleLabel(role)}
                </Badge>
                <span className="text-[10px] text-muted-foreground">
                  {(() => {
                    const c = staffMembers.filter((m) => m.role === role).length;
                    return t(c === 1 ? 'staffAccess.memberCount_one' : 'staffAccess.memberCount_other', { count: countOf(c) });
                  })()}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">{roleHint(role)}</p>
            </div>
          ))}
        </div>
      </Card>

      {/* Staff list */}
      <Card className="overflow-hidden border-border/60">
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-3">
          <div className="text-xs text-muted-foreground">
            {t(staffMembers.length === 1 ? 'staffAccess.staffCount_one' : 'staffAccess.staffCount_other', { count: countOf(staffMembers.length) })}
          </div>
          <div className="relative w-full max-w-xs">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t('staffAccess.searchPlaceholder')}
              className="ps-9 h-9 text-xs"
            />
          </div>
        </div>

        <SeatLockedSummary count={staffMembers.filter(isSeatLocked).length} />

        {!memberList.data ? (
          <ReadPending
            query={memberList}
            skeleton={<div className="p-8 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto text-muted-foreground" /></div>}
          />
        ) : visible.length === 0 ? (
          <div className="py-12 text-center">
            {search ? (
              <p className="text-sm text-muted-foreground">{t('staffAccess.noSearchResults')}</p>
            ) : (
              <>
                <div className="mx-auto mb-4 w-12 h-12 rounded-full bg-muted/50 flex items-center justify-center">
                  <Shield className="h-6 w-6 text-muted-foreground" />
                </div>
                <p className="font-medium text-foreground">{t('staffAccess.emptyTitle')}</p>
                <p className="text-sm text-muted-foreground mt-1.5 mb-5 max-w-sm mx-auto">
                  {t('staffAccess.emptyHint')}
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="divide-y divide-border/60">
            {visible.map((m) => {
              const isOwner = m.role === 'owner';
              const isCurrent = m.user_id === user?.id;
              return (
                <div key={m.id} className="flex items-center gap-4 px-4 py-3 hover:bg-muted/30 transition-colors">
                  <OperatorAvatar
                    src={m.profile?.avatar_url}
                    alt={m.profile?.full_name || m.profile?.email || ''}
                    tone="tint"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span dir="auto" className="text-sm font-medium text-foreground truncate">
                        {m.profile?.full_name || '—'}
                      </span>
                      {isCurrent && <Badge variant="outline" className="text-[9px] px-1.5 py-0">{t('staffAccess.youBadge')}</Badge>}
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
                  <div className="hidden md:block text-end">
                    <Badge className={`text-[10px] px-2 py-0.5 border ${ROLE_BADGE[m.role] || 'bg-secondary text-muted-foreground border-border'}`}>
                      {roleLabel(m.role)}
                    </Badge>
                    <div className="text-[10px] text-muted-foreground mt-1 max-w-[260px] truncate">
                      {roleHint(m.role)}
                    </div>
                  </div>
                  {!isOwner && !isCurrent && (managesAdmins || m.role !== 'admin') && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8">
                          <Settings2 className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {STAFF_ROLES.filter((r) => managesAdmins || r !== 'admin').map(r => (
                          <DropdownMenuItem
                            key={r}
                            onClick={() => updateRole.mutate({ memberId: m.id, newRole: r })}
                            className={m.role === r ? 'bg-primary/10' : ''}
                          >
                            {t('staffAccess.changeTo', { role: roleLabel(r) })}
                          </DropdownMenuItem>
                        ))}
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
                          {t('staffAccess.removeMember')}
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

      <MemberActionConfirm
        action={asking}
        onCancel={() => setAsking(null)}
        onConfirm={({ kind, memberId }) => {
          setAsking(null);
          if (kind === 'ban') setBan.mutate({ memberId, suspended: true });
          else removeMember.mutate(memberId);
        }}
      />

      {wsId && <InvitationManagement workspaceId={wsId} mode="staff" />}

      <Card className="p-4 border-border/60 bg-muted/20">
        <div className="flex items-start gap-3 text-sm">
          <ArrowRight className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
          <div className="text-muted-foreground">
            <span className="text-foreground font-medium">{t('staffAccess.footerTitle')}</span>{' '}
            {t('staffAccess.footerText')}{' '}
            <Link to={wsPath('/settings/team-departments')} className="text-primary hover:underline inline-flex items-center gap-1">
              {t('staffAccess.teamLink')}
              <Users className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </Card>

    </div>
  );
}