/**
 * Which parts of the getting-started guide a person gets (owner,
 * 2026-12-20; docs/operations/ONBOARDING_GUIDE.md). Pure: the host and the
 * tests feed it the same facts the sidebar reads (useWorkspaceSections), so
 * the tour never points at a section the person cannot open.
 *
 *  - The tour of the owner and admins: inbox, widget, the messengers and the
 *    call center when picked as goals (and the plan has them), the AI
 *    assistant when the plan has it, the knowledge base, the team, search and
 *    the account menu.
 *  - Everyone else: their inbox (or the team chat when they have no inbox),
 *    search and the account menu.
 *  - The AI card after the tour: the owner only, on a plan without AI while
 *    the platform offers AI at all, never in the native shell.
 *  - The checklist: the owner and admins, one item per section they have
 *    (the messenger item only where the plan lets them connect one).
 *  - The AI tip: the first time the AI section is there for an owner or
 *    admin whose run did not show it (a plan upgraded, or a role or a
 *    workspace that has it).
 */
import type { AppSection } from '@/lib/planAccess';
import type { ChecklistStep, OnboardingGoal, OnboardingView } from '../../../shared/onboarding';

export type TourStepId =
  | 'inbox'
  | 'widget'
  | 'channels'
  | 'calls'
  | 'ai'
  | 'kb'
  | 'team'
  | 'teamChat'
  | 'search'
  | 'account';

/** The texts of a step: `onboarding.tour.steps.<key>.title` / `.body`. */
export type TourTextKey =
  | 'inbox'
  | 'inboxMember'
  | 'widget'
  | 'channels'
  | 'calls'
  | 'ai'
  | 'kb'
  | 'kbNoAi'
  | 'team'
  | 'teamChat'
  | 'search'
  | 'account'
  | 'accountNoStatus';

export interface TourStep {
  id: TourStepId;
  /** `data-tour` values to look for, in order; the first one on screen is spotlit (none: a centred card). */
  anchors: readonly string[];
  text: TourTextKey;
  /** Left out where the screen has none of its anchors (stepsOnScreen). */
  optional?: boolean;
}

export interface GuideFacts {
  /** The workspace's owner or an admin. */
  isAdmin: boolean;
  isOwner: boolean;
  /** The person receives chats, so the account menu carries their status (shared/chatRoles.ts). */
  hasChatStatus: boolean;
  /** A section is in the menu for this person (useWorkspaceSections().visible). */
  visible: (section: AppSection) => boolean;
  /** The team chat has a page of its own in the menu (a member without the Inbox). */
  teamChatPage: boolean;
  /**
   * A messenger can be connected here: the plugins section is in the menu
   * and the plan has at least one messenger channel (Telegram, Bale,
   * WhatsApp, Instagram, X; the plugins themselves refuse the rest).
   */
  messengers: boolean;
  goals: readonly OnboardingGoal[];
}

// The menu's elements carry `data-tour` (AppSidebar, AppTopBar, the phone's
// bottom bar, the Art shell's header, top menu and side menu, UserMenu).
// `nav-more` is the Art top menu's "More", where a section lives when the bar
// has no room for it (the widget and plugins always do); `nav-menu` is the
// phone's bottom bar "Menu", which opens the whole menu.
const STEP = {
  inbox: { id: 'inbox', anchors: ['nav-inbox', 'nav-more', 'nav-menu'] },
  widget: { id: 'widget', anchors: ['nav-widget', 'nav-more', 'nav-menu'] },
  channels: { id: 'channels', anchors: ['nav-plugins', 'nav-more', 'nav-menu'] },
  calls: { id: 'calls', anchors: ['nav-callCenter', 'nav-more', 'nav-menu'] },
  ai: { id: 'ai', anchors: ['nav-aiAgent', 'nav-more', 'nav-menu'] },
  kb: { id: 'kb', anchors: ['nav-knowledgeBase', 'nav-more', 'nav-menu'] },
  team: { id: 'team', anchors: ['nav-team', 'nav-more', 'nav-menu'] },
  teamChat: { id: 'teamChat', anchors: ['nav-teamChat', 'nav-more', 'nav-menu'] },
  // A phone's classic shell has no search (and no keyboard for its shortcut).
  search: { id: 'search', anchors: ['search', 'nav-search'], optional: true },
  account: { id: 'account', anchors: ['account'] },
} as const satisfies Record<TourStepId, Omit<TourStep, 'text'>>;

/** Where the AI tip points: the AI section, else the menu it lives in. */
export const AI_TIP_ANCHORS: readonly string[] = STEP.ai.anchors;

function step(id: TourStepId, text: TourTextKey): TourStep {
  return { ...STEP[id], text };
}

/** The tour, in order. */
export function tourSteps(facts: GuideFacts): TourStep[] {
  const steps: TourStep[] = [];
  const account = step('account', facts.hasChatStatus ? 'account' : 'accountNoStatus');
  if (!facts.isAdmin) {
    if (facts.visible('inbox')) steps.push(step('inbox', 'inboxMember'));
    else if (facts.teamChatPage) steps.push(step('teamChat', 'teamChat'));
    steps.push(step('search', 'search'), account);
    return steps;
  }
  const ai = facts.visible('aiAgent');
  if (facts.visible('inbox')) steps.push(step('inbox', 'inbox'));
  if (facts.visible('widget')) steps.push(step('widget', 'widget'));
  if (facts.goals.includes('channels') && facts.messengers) steps.push(step('channels', 'channels'));
  if (facts.goals.includes('calls') && facts.visible('callCenter')) steps.push(step('calls', 'calls'));
  if (ai) steps.push(step('ai', 'ai'));
  steps.push(step('kb', ai ? 'kb' : 'kbNoAi'), step('team', 'team'), step('search', 'search'), account);
  return steps;
}

/**
 * The steps this screen can show: an optional step (the search) is left out
 * when none of its anchors is on screen while other steps' are. A page where
 * nothing can be measured keeps every step.
 */
export function stepsOnScreen<T extends Pick<TourStep, 'anchors' | 'optional'>>(
  steps: readonly T[],
  shown: (anchors: readonly string[]) => boolean,
): T[] {
  const lit = steps.map((s) => shown(s.anchors));
  if (!lit.some(Boolean)) return [...steps];
  return steps.filter((s, i) => !s.optional || lit[i]);
}

/**
 * The goals the welcome card offers: the owner and admins only (a member did
 * not choose the product), and only what the plan has: AI and the call
 * center each when their section is in the menu, the messengers when one can
 * be connected.
 */
export function offeredGoals(facts: Pick<GuideFacts, 'visible' | 'isAdmin' | 'messengers'>): OnboardingGoal[] {
  if (!facts.isAdmin) return [];
  const goals: OnboardingGoal[] = ['chat'];
  if (facts.visible('aiAgent')) goals.push('ai');
  if (facts.visible('callCenter')) goals.push('calls');
  if (facts.messengers) goals.push('channels');
  return goals;
}

/** The goals picked by default on the welcome card (the ones offered among chat and AI). */
export function defaultGoals(offered: readonly OnboardingGoal[]): OnboardingGoal[] {
  return offered.filter((g) => g === 'chat' || g === 'ai');
}

export interface PlanFacts {
  /** The plan snapshot is in. */
  planReady: boolean;
  /** The plan has the AI module (`ai_assistant`). */
  planHasAi: boolean;
  /** The platform has AI switched on and shown to customers (null while unknown). */
  aiSurface: boolean | null;
  /** The panel runs inside the iPhone/Android shell. */
  native: boolean;
}

/** The AI card after the tour: the owner, on a plan without AI, where the platform offers AI. */
export function showsAiTeaser(facts: Pick<GuideFacts, 'isOwner'>, plan: PlanFacts): boolean {
  return facts.isOwner && plan.planReady && !plan.planHasAi && plan.aiSurface === true && !plan.native;
}

/** The checklist's items, in order: only the sections this person has (a messenger only where one can be connected). */
export function checklistItems(facts: Pick<GuideFacts, 'isAdmin' | 'visible' | 'messengers'>): ChecklistStep[] {
  if (!facts.isAdmin) return [];
  const items: ChecklistStep[] = [];
  if (facts.visible('widget')) items.push('widget');
  if (facts.messengers) items.push('channel');
  items.push('kb');
  if (facts.visible('aiAgent')) items.push('ai');
  items.push('team');
  return items;
}

/**
 * The guide opens by itself: on, never finished or skipped, not in the
 * native shell, and not for a Super Admin signed in as the person.
 */
export function autoStarts(view: OnboardingView | undefined, native: boolean): boolean {
  return !!view && view.available && view.enabled && view.tour.outcome === null && !view.impersonated && !native;
}

/** The person may open the guide from the account menu. */
export function canReplay(view: OnboardingView | undefined, native: boolean): boolean {
  return !!view && view.available && view.enabled && !native;
}

/**
 * The checklist shows: on, for the owner or an admin, not closed in this
 * workspace, and not before the person has been through the welcome (an
 * account from before the guide sees it only after replaying the tour). Only
 * with ticks the server read: right after a save opens it (the tour ended,
 * the checklist brought back), it waits for that read rather than draw
 * every item as not done.
 */
export function showsChecklist(view: OnboardingView | undefined, items: readonly ChecklistStep[], native: boolean): boolean {
  if (!view || !view.available || !view.enabled || native || !view.checklist || items.length === 0) return false;
  if (view.checklist.hidden || !view.checklist.steps) return false;
  return view.tour.outcome === 'completed' || view.tour.outcome === 'skipped';
}

/** The AI tip is due: the AI section is there for someone whose run did not show it (one tip per person, whatever brought it). */
export function aiTipDue(view: OnboardingView | undefined, facts: Pick<GuideFacts, 'isAdmin' | 'visible'>, native: boolean): boolean {
  if (!view || !view.available || !view.enabled || native || !facts.isAdmin) return false;
  if (view.tour.outcome !== 'completed' && view.tour.outcome !== 'skipped') return false;
  return facts.visible('aiAgent') && !view.tipsSeen.includes('ai_unlocked');
}

/** How many of the person's checklist items are done. */
export function checklistProgress(view: OnboardingView | undefined, items: readonly ChecklistStep[]): { done: number; total: number } {
  const steps = view?.checklist?.steps;
  const done = steps ? items.filter((i) => steps[i]).length : 0;
  return { done, total: items.length };
}
