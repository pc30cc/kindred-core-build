/**
 * The getting-started guide's state (GET/PUT /api/onboarding,
 * server/routes/onboarding.ts; migration 309).
 *
 * One query per workspace, shared by the host that opens the guide and the
 * account menu's "Getting started guide" entry. A failed read means "no
 * guide" (nothing opens, no menu entry): the guide is never in the way.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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

/** The person's guide state for a workspace (null while signed out or before a workspace is known). */
export function useOnboardingState(workspaceId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: onboardingQueryKey(workspaceId),
    queryFn: () => onboardingApi.get(workspaceId),
    enabled: enabled && !!workspaceId,
    // The checklist's ticks follow what happens elsewhere in the panel: read
    // again on focus and every few minutes while the panel is open.
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });
}

/**
 * Saves a change and updates every cached view at once (the server's answer
 * is only `ok`), then reads it again to pick up anything else.
 */
export function useOnboardingSave(workspaceId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (update: OnboardingUpdate) => onboardingApi.save(update),
    onMutate: (update) => {
      const key = onboardingQueryKey(workspaceId);
      const prev = qc.getQueryData<OnboardingView>(key);
      if (prev) qc.setQueryData<OnboardingView>(key, applyUpdate(prev, update, workspaceId));
      return { prev };
    },
    onError: (_err, _update, ctx) => {
      if (ctx?.prev) qc.setQueryData(onboardingQueryKey(workspaceId), ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['onboarding'] }),
  });
}

/** What a saved change does to the view, for the optimistic update. */
export function applyUpdate(view: OnboardingView, update: OnboardingUpdate, workspaceId: string | null | undefined): OnboardingView {
  switch (update.action) {
    case 'tour':
      return {
        ...view,
        tour: { ...view.tour, outcome: update.outcome, finishedAt: new Date().toISOString() },
        goals: update.goals ?? view.goals,
        tipsSeen: update.tips ? Array.from(new Set([...view.tipsSeen, ...update.tips])) : view.tipsSeen,
      };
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
