/**
 * The getting-started guide (owner, 2026-12-20; migration 309;
 * docs/operations/ONBOARDING_GUIDE.md): the names the server
 * (server/routes/onboarding.ts) and the panel (src/features/onboarding)
 * share. One welcome card with goals, one spotlight tour, one setup
 * checklist per workspace, and one-time tips.
 */

/** The platform feature flag that turns the guide on or off for a brand (Super Admin → Feature flags). */
export const ONBOARDING_FLAG_KEY = 'onboarding_guide';

/**
 * The tour's version, stored with how a person's tour ended (which tour they
 * saw). Raise it when the tour changes; nothing shows a new version again to
 * people who saw an older one (that would be a decision of its own).
 */
export const ONBOARDING_TOUR_VERSION = 1;

/** What a person picks on the welcome card: the checklist and tour lean on them. */
export const ONBOARDING_GOALS = ['chat', 'ai', 'calls', 'channels'] as const;
export type OnboardingGoal = (typeof ONBOARDING_GOALS)[number];

/** One-time tips: `ai_unlocked`, the AI section's one-step tour after an upgrade to a plan with AI. */
export const ONBOARDING_TIPS = ['ai_unlocked'] as const;
export type OnboardingTip = (typeof ONBOARDING_TIPS)[number];

/** The setup checklist, in order. Each step is read live from the workspace's own data. */
export const CHECKLIST_STEPS = ['widget', 'channel', 'kb', 'ai', 'team'] as const;
export type ChecklistStep = (typeof CHECKLIST_STEPS)[number];

/**
 * How the tour ended for a person. null: never finished or skipped (the
 * panel offers it on the next sign-in); `preexisting`: the account existed
 * before the guide (309's backfill), so it never opens by itself.
 */
export type TourOutcome = 'completed' | 'skipped' | 'preexisting';

/** At most this many workspaces are remembered as "checklist closed" per person (309's CHECK). */
export const CHECKLIST_HIDDEN_MAX = 64;

/** What GET /api/onboarding answers. */
export interface OnboardingView {
  /** 309 is applied (false: no guide at all, and writes answer 409 migration_required). */
  available: boolean;
  /** The brand's switch (false also when unavailable): no guide opens and the menu entry is hidden. */
  enabled: boolean;
  tour: { outcome: TourOutcome | null; version: number; finishedAt: string | null };
  goals: OnboardingGoal[];
  tipsSeen: OnboardingTip[];
  /** The caller's role in the workspace asked about (null: not a member, or no workspace asked). */
  role: string | null;
  /**
   * The workspace's setup checklist: only for its owner or an admin, while
   * the guide is enabled. `hidden`: the person closed it in this workspace.
   */
  checklist: { hidden: boolean; steps: Record<ChecklistStep, boolean> } | null;
}

/** What PUT /api/onboarding takes. */
export type OnboardingUpdate =
  /** `tips`: one-time tips the tour already covered (its AI step stands for `ai_unlocked`). */
  | { action: 'tour'; outcome: 'completed' | 'skipped'; goals?: OnboardingGoal[]; tips?: OnboardingTip[] }
  | { action: 'goals'; goals: OnboardingGoal[] }
  | { action: 'tip'; tip: OnboardingTip }
  | { action: 'checklist'; workspaceId: string; hidden: boolean };

/** A person's goals as stored: known ids only, each once, in the card's order. */
export function normalizeGoals(goals: readonly unknown[] | null | undefined): OnboardingGoal[] {
  const set = new Set((goals ?? []).filter((g): g is string => typeof g === 'string'));
  return ONBOARDING_GOALS.filter((g) => set.has(g));
}

/** The tips as stored: known ids only, each once. */
export function normalizeTips(tips: readonly unknown[] | null | undefined): OnboardingTip[] {
  const set = new Set((tips ?? []).filter((t): t is string => typeof t === 'string'));
  return ONBOARDING_TIPS.filter((t) => set.has(t));
}

/**
 * The workspaces where the checklist is closed after closing (hidden true)
 * or reopening (false) it in one: each once, the newest last, at most
 * CHECKLIST_HIDDEN_MAX (the oldest fall off; they would only show their
 * checklist again).
 */
export function nextHiddenList(current: readonly string[] | null | undefined, workspaceId: string, hidden: boolean): string[] {
  const rest = (current ?? []).filter((id) => id !== workspaceId);
  const next = hidden ? [...rest, workspaceId] : rest;
  return next.slice(-CHECKLIST_HIDDEN_MAX);
}
