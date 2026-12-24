/**
 * The getting-started guide's state (GET/PUT /api/onboarding,
 * server/routes/onboarding.ts; migration 309).
 *
 * One query per workspace, shared by the host that opens the guide and the
 * account menu's "Getting started guide" entry. A failed read means "no
 * guide" for now (nothing opens, no menu entry): the guide is never in the
 * way. It is read again on focus and every few minutes until one works, and
 * a late answer starts no run (OnboardingHost).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/toast';
import { useTranslation } from '@/i18n';
import { API_BASE } from '@/lib/apiBase';
import { authFetch } from '@/lib/authFetch';
import type { OnboardingUpdate, OnboardingView } from '../../../shared/onboarding';

export type { OnboardingUpdate, OnboardingView };

export class OnboardingError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
    this.name = 'OnboardingError';
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(`${API_BASE}/api/onboarding${path}`, {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  if (!res.ok) throw new OnboardingError(typeof body.error === 'string' ? body.error : `http_${res.status}`, res.status);
  return body as T;
}

export const onboardingApi = {
  get: (workspaceId: string | null | undefined) =>
    call<OnboardingView>(workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''),
  save: (update: OnboardingUpdate) => call<{ ok: true }>('', { method: 'PUT', body: JSON.stringify(update) }),
};

export const onboardingQueryKey = (workspaceId: string | null | undefined) => ['onboarding', workspaceId ?? null] as const;

/**
 * A first-sign-in run may still be open on this page: read again on focus, so
 * a run finished or put off in another tab or device ends here too.
 */
function firstRunOpen(view: OnboardingView | undefined): boolean {
  return !!view?.enabled && view.tour.outcome === null && !view.impersonated;
}

/** How often the state is read again while the checklist is drawn, or after a read that failed. */
export const ONBOARDING_REFRESH_MS = 5 * 60_000;

/**
 * Nothing read yet, and the read failed: read again on focus and every few
 * minutes, so the checklist and the account menu's entry come back. (The
 * first read alone decides a first-sign-in run, OnboardingHost: a late
 * answer starts none.)
 */
function unreadAfterError(state: { data: OnboardingView | undefined; status: string }): boolean {
  return state.data === undefined && state.status === 'error';
}

/** The person's guide state for a workspace (null while signed out or before a workspace is known). */
export function useOnboardingState(workspaceId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: onboardingQueryKey(workspaceId),
    queryFn: () => onboardingApi.get(workspaceId),
    enabled: enabled && !!workspaceId,
    // Nothing changes between reads but a first run's end elsewhere (read on
    // every focus while one is open) and a read that failed (read again).
    // The checklist's ticks are read again only while it is drawn
    // (OnboardingExperience), never behind a conversation screen.
    staleTime: 30_000,
    refetchOnWindowFocus: (query) => (firstRunOpen(query.state.data) ? 'always' : unreadAfterError(query.state)),
    refetchInterval: (query) => (unreadAfterError(query.state) ? ONBOARDING_REFRESH_MS : false),
  });
}

/** Saves the person never saw being made: their failure is not announced. */
const quietSaves = new WeakSet<OnboardingUpdate>();

/** Marks a save as quiet (useOnboardingSave says nothing if it fails). */
export function quietly(update: OnboardingUpdate): OnboardingUpdate {
  quietSaves.add(update);
  return update;
}

/**
 * Saves a change and updates every cached view at once (the server's answer
 * is only `ok`), then reads it again to pick up anything else. A read already
 * on its way is dropped first (it would bring the old state back over the
 * change); a save that fails puts the view back and says so (but a quiet
 * one).
 */
export function useOnboardingSave(workspaceId: string | null | undefined) {
  const qc = useQueryClient();
  const { t } = useTranslation();
  return useMutation({
    mutationFn: (update: OnboardingUpdate) => onboardingApi.save(update),
    onMutate: async (update) => {
      const key = onboardingQueryKey(workspaceId);
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<OnboardingView>(key);
      if (prev) qc.setQueryData<OnboardingView>(key, applyUpdate(prev, update, workspaceId));
      return { prev };
    },
    onError: (_err, update, ctx) => {
      if (ctx?.prev) qc.setQueryData(onboardingQueryKey(workspaceId), ctx.prev);
      if (!quietSaves.has(update)) toast.error(t('onboarding.saveFailed'));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['onboarding'] }),
  });
}

/** What a saved change does to the view, for the optimistic update (the server's rules: a skip keeps a finished tour finished). */
export function applyUpdate(view: OnboardingView, update: OnboardingUpdate, workspaceId: string | null | undefined): OnboardingView {
  switch (update.action) {
    case 'tour': {
      const tipsSeen = update.tips ? Array.from(new Set([...view.tipsSeen, ...update.tips])) : view.tipsSeen;
      if (update.outcome === 'skipped' && view.tour.outcome === 'completed') return { ...view, tipsSeen };
      return {
        ...view,
        tour: { ...view.tour, outcome: update.outcome, finishedAt: new Date().toISOString() },
        goals: update.goals ?? view.goals,
        tipsSeen,
      };
    }
    case 'goals':
      return { ...view, goals: update.goals };
    case 'tip':
      return { ...view, tipsSeen: view.tipsSeen.includes(update.tip) ? view.tipsSeen : [...view.tipsSeen, update.tip] };
    case 'checklist':
      return update.workspaceId === workspaceId && view.checklist
        ? { ...view, checklist: { ...view.checklist, hidden: update.hidden } }
        : view;
  }
}
