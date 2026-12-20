/**
 * The getting-started guide's rules (src/features/onboarding/steps.ts;
 * docs/operations/ONBOARDING_GUIDE.md): who gets which tour, goals, AI card,
 * checklist items and AI tip, when the guide opens by itself, the optimistic
 * update of a save (api.ts applyUpdate) and where the tour's card stands
 * (tourGeometry.ts placeCard).
 */
import { describe, expect, it } from 'vitest';
import type { AppSection } from '@/lib/planAccess';
import {
  aiTipDue,
  autoStarts,
  canReplay,
  checklistItems,
  checklistProgress,
  defaultGoals,
  offeredGoals,
  showsAiTeaser,
  showsChecklist,
  stepsOnScreen,
  tourSteps,
  type GuideFacts,
  type PlanFacts,
} from '@/features/onboarding/steps';
import { applyUpdate } from '@/features/onboarding/api';
import { placeCard } from '@/features/onboarding/tourGeometry';
import type { OnboardingView } from '../../../shared/onboarding';

const ALL: AppSection[] = ['inbox', 'aiAgent', 'callCenter', 'widget', 'plugins', 'billing'];

function facts(over: Partial<GuideFacts> & { sections?: AppSection[] } = {}): GuideFacts {
  const sections = new Set(over.sections ?? ALL);
  return {
    isAdmin: true,
    isOwner: true,
    hasChatStatus: true,
    teamChatPage: false,
    // The plan's messengers come with the plugins unless a test says otherwise.
    messengers: sections.has('plugins'),
    goals: [],
    ...over,
    visible: (s: AppSection) => sections.has(s),
  };
}

function view(over: Partial<OnboardingView> = {}): OnboardingView {
  return {
    available: true,
    enabled: true,
    impersonated: false,
    tour: { outcome: null, version: 1, finishedAt: null },
    goals: [],
    tipsSeen: [],
    role: 'owner',
    checklist: { hidden: false, steps: { widget: false, channel: false, kb: false, ai: false, team: false } },
    ...over,
  };
}

const plan = (over: Partial<PlanFacts> = {}): PlanFacts => ({ planReady: true, planHasAi: false, aiSurface: true, native: false, ...over });

describe('the tour', () => {
  it("the owner's tour follows the menu, the messengers and calls only when picked", () => {
    expect(tourSteps(facts()).map((s) => s.id)).toEqual(['inbox', 'widget', 'ai', 'kb', 'team', 'search', 'account']);
    expect(tourSteps(facts({ goals: ['chat', 'channels', 'calls'] })).map((s) => s.id)).toEqual([
      'inbox', 'widget', 'channels', 'calls', 'ai', 'kb', 'team', 'search', 'account',
    ]);
  });

  it('a plan without AI has no AI step, and the knowledge base says nothing about AI', () => {
    const steps = tourSteps(facts({ sections: ['inbox', 'widget', 'plugins'] }));
    expect(steps.map((s) => s.id)).toEqual(['inbox', 'widget', 'kb', 'team', 'search', 'account']);
    expect(steps.find((s) => s.id === 'kb')?.text).toBe('kbNoAi');
  });

  it('a goal whose section the plan lacks adds no step', () => {
    const steps = tourSteps(facts({ goals: ['calls', 'channels'], sections: ['inbox', 'widget'] }));
    expect(steps.map((s) => s.id)).not.toContain('calls');
    expect(steps.map((s) => s.id)).not.toContain('channels');
  });

  it('the messengers step needs a messenger the plan lets them connect, not only the plugins menu', () => {
    const steps = tourSteps(facts({ goals: ['channels'], messengers: false }));
    expect(steps.map((s) => s.id)).not.toContain('channels');
    expect(tourSteps(facts({ goals: ['channels'] })).map((s) => s.id)).toContain('channels');
  });

  it('a member sees their inbox, search and the account menu; staff without an inbox see the team chat', () => {
    const agent = tourSteps(facts({ isAdmin: false, isOwner: false, sections: ['inbox'] }));
    expect(agent.map((s) => [s.id, s.text])).toEqual([['inbox', 'inboxMember'], ['search', 'search'], ['account', 'account']]);
    const staff = tourSteps(facts({ isAdmin: false, isOwner: false, hasChatStatus: false, teamChatPage: true, sections: [] }));
    expect(staff.map((s) => [s.id, s.text])).toEqual([['teamChat', 'teamChat'], ['search', 'search'], ['account', 'accountNoStatus']]);
  });

  it('every menu step falls back to the Art top menu\'s "More", then the phone\'s "Menu"', () => {
    for (const step of tourSteps(facts({ goals: ['channels', 'calls'] }))) {
      if (step.id === 'search') expect(step.anchors).toEqual(['search', 'nav-search']);
      else if (step.id === 'account') expect(step.anchors).toEqual(['account']);
      else expect(step.anchors.slice(-2)).toEqual(['nav-more', 'nav-menu']);
    }
  });

  it('the search is left out on a screen without one (a phone), never when nothing can be measured', () => {
    const steps = tourSteps(facts());
    const ids = (list: typeof steps) => list.map((s) => s.id);
    // A phone's classic shell: its bottom bar and the account menu, no search.
    const phone = stepsOnScreen(steps, (anchors) => anchors.includes('nav-menu') || anchors.includes('account'));
    expect(ids(phone)).toEqual(['inbox', 'widget', 'ai', 'kb', 'team', 'account']);
    // A desktop: everything.
    expect(ids(stepsOnScreen(steps, () => true))).toEqual(ids(steps));
    // Nothing measurable (a page still laying out): the list as it is.
    expect(ids(stepsOnScreen(steps, () => false))).toEqual(ids(steps));
    // Only the search is optional: a missing menu item keeps its (centred) step.
    const noWidget = stepsOnScreen(steps, (anchors) => anchors[0] !== 'nav-widget');
    expect(ids(noWidget)).toEqual(ids(steps));
  });
});

describe('the welcome card', () => {
  it('asks the owner and admins about what their plan has; members are not asked', () => {
    expect(offeredGoals(facts())).toEqual(['chat', 'ai', 'calls', 'channels']);
    expect(offeredGoals(facts({ sections: ['inbox', 'widget'] }))).toEqual(['chat']);
    expect(offeredGoals(facts({ isAdmin: false }))).toEqual([]);
    // Plugins in the menu, but no messenger in the plan: not offered.
    expect(offeredGoals(facts({ messengers: false }))).toEqual(['chat', 'ai', 'calls']);
  });

  it('picks chat and AI by default, when offered', () => {
    expect(defaultGoals(['chat', 'ai', 'calls'])).toEqual(['chat', 'ai']);
    expect(defaultGoals(['chat', 'channels'])).toEqual(['chat']);
  });
});

describe('the AI card after the tour', () => {
  it('shows for the owner on a plan without AI, where the platform offers AI', () => {
    expect(showsAiTeaser({ isOwner: true }, plan())).toBe(true);
  });

  it('never for an admin, a plan with AI, an unknown or hidden AI, an unread plan, or the native shell', () => {
    expect(showsAiTeaser({ isOwner: false }, plan())).toBe(false);
    expect(showsAiTeaser({ isOwner: true }, plan({ planHasAi: true }))).toBe(false);
    expect(showsAiTeaser({ isOwner: true }, plan({ aiSurface: null }))).toBe(false);
    expect(showsAiTeaser({ isOwner: true }, plan({ aiSurface: false }))).toBe(false);
    expect(showsAiTeaser({ isOwner: true }, plan({ planReady: false }))).toBe(false);
    expect(showsAiTeaser({ isOwner: true }, plan({ native: true }))).toBe(false);
  });
});

describe('the checklist', () => {
  it("lists only the admin's sections, in order", () => {
    expect(checklistItems(facts())).toEqual(['widget', 'channel', 'kb', 'ai', 'team']);
    expect(checklistItems(facts({ sections: ['inbox'] }))).toEqual(['kb', 'team']);
    expect(checklistItems(facts({ isAdmin: false }))).toEqual([]);
    // No messenger in the plan: no item that could never be ticked.
    expect(checklistItems(facts({ messengers: false }))).toEqual(['widget', 'kb', 'ai', 'team']);
  });

  it('shows after the first run, until closed in the workspace', () => {
    const items = checklistItems(facts());
    expect(showsChecklist(view(), items, false)).toBe(false); // the run first
    expect(showsChecklist(view({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' } }), items, false)).toBe(true);
    expect(showsChecklist(view({ tour: { outcome: 'skipped', version: 1, finishedAt: 'x' } }), items, false)).toBe(true);
    expect(showsChecklist(view({ tour: { outcome: 'preexisting', version: 1, finishedAt: null } }), items, false)).toBe(false);
    const closed = view({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, checklist: { hidden: true, steps: view().checklist!.steps } });
    expect(showsChecklist(closed, items, false)).toBe(false);
    expect(showsChecklist(view({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, checklist: null }), items, false)).toBe(false);
    expect(showsChecklist(view({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' } }), items, true)).toBe(false);
  });

  it('counts the ticks of its own items only', () => {
    const v = view({ checklist: { hidden: false, steps: { widget: true, channel: true, kb: false, ai: true, team: false } } });
    expect(checklistProgress(v, ['widget', 'kb', 'team'])).toEqual({ done: 1, total: 3 });
    expect(checklistProgress(undefined, ['kb'])).toEqual({ done: 0, total: 1 });
  });
});

describe('when the guide opens', () => {
  it('by itself: on, never finished or skipped, not in the native shell', () => {
    expect(autoStarts(view(), false)).toBe(true);
    expect(autoStarts(view(), true)).toBe(false);
    expect(autoStarts(view({ enabled: false }), false)).toBe(false);
    expect(autoStarts(view({ available: false, enabled: false }), false)).toBe(false);
    expect(autoStarts(view({ tour: { outcome: 'preexisting', version: 1, finishedAt: null } }), false)).toBe(false);
    expect(autoStarts(view({ tour: { outcome: 'skipped', version: 1, finishedAt: 'x' } }), false)).toBe(false);
    expect(autoStarts(undefined, false)).toBe(false);
    // A Super Admin signed in as the person ("Login as user"): never by itself.
    expect(autoStarts(view({ impersonated: true }), false)).toBe(false);
  });

  it('from the account menu: whenever the guide is on, accounts from before it included', () => {
    expect(canReplay(view({ tour: { outcome: 'preexisting', version: 1, finishedAt: null } }), false)).toBe(true);
    expect(canReplay(view({ enabled: false }), false)).toBe(false);
    expect(canReplay(view(), true)).toBe(false);
  });

  it('the AI tip: once, for an admin who has been through the guide, when AI appears', () => {
    const done = view({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' } });
    expect(aiTipDue(done, facts(), false)).toBe(true);
    expect(aiTipDue({ ...done, tipsSeen: ['ai_unlocked'] }, facts(), false)).toBe(false);
    expect(aiTipDue(done, facts({ sections: ['inbox'] }), false)).toBe(false);
    expect(aiTipDue(done, facts({ isAdmin: false }), false)).toBe(false);
    expect(aiTipDue(view(), facts(), false)).toBe(false);
    expect(aiTipDue(view({ tour: { outcome: 'preexisting', version: 1, finishedAt: null } }), facts(), false)).toBe(false);
  });
});

describe('a save, before the server answers', () => {
  it('the tour: its outcome, goals and the tips it covered', () => {
    const next = applyUpdate(view({ tipsSeen: [] }), { action: 'tour', outcome: 'completed', goals: ['chat'], tips: ['ai_unlocked'] }, 'ws1');
    expect(next.tour.outcome).toBe('completed');
    expect(next.tour.finishedAt).not.toBeNull();
    expect(next.goals).toEqual(['chat']);
    expect(next.tipsSeen).toEqual(['ai_unlocked']);
    // The tour never reopens a checklist closed in the workspace.
    const closed = view({ checklist: { hidden: true, steps: view().checklist!.steps } });
    expect(applyUpdate(closed, { action: 'tour', outcome: 'skipped' }, 'ws1').checklist?.hidden).toBe(true);
  });

  it('a skip after the tour was finished (another tab, a replay) keeps it finished, with its goals', () => {
    const finished = view({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, goals: ['chat', 'calls'] });
    const next = applyUpdate(finished, { action: 'tour', outcome: 'skipped', goals: ['chat'], tips: ['ai_unlocked'] }, 'ws1');
    expect(next.tour).toEqual(finished.tour);
    expect(next.goals).toEqual(['chat', 'calls']);
    expect(next.tipsSeen).toEqual(['ai_unlocked']);
    // A finished tour can be finished again, and a skipped one finished.
    expect(applyUpdate(view({ tour: { outcome: 'skipped', version: 1, finishedAt: 'x' } }), { action: 'tour', outcome: 'completed' }, 'ws1').tour.outcome).toBe('completed');
  });

  it('a tip once; the checklist of this workspace only', () => {
    const seen = view({ tipsSeen: ['ai_unlocked'] });
    expect(applyUpdate(seen, { action: 'tip', tip: 'ai_unlocked' }, 'ws1').tipsSeen).toEqual(['ai_unlocked']);
    expect(applyUpdate(view(), { action: 'checklist', workspaceId: 'ws1', hidden: true }, 'ws1').checklist?.hidden).toBe(true);
    expect(applyUpdate(view(), { action: 'checklist', workspaceId: 'ws2', hidden: true }, 'ws1').checklist?.hidden).toBe(false);
  });
});

describe("the tour card's place", () => {
  const card = { w: 340, h: 200 };
  const screen = { w: 1440, h: 900 };

  it('beside a side-menu item, towards the middle, its arrow at the item', () => {
    // A right-hand rail (Persian): the card on its left.
    const right = placeCard({ x: 1220, y: 300, w: 200, h: 40 }, card, screen);
    expect(right.x + card.w).toBeLessThanOrEqual(1220);
    expect(right.arrow?.side).toBe('right');
    // A left-hand rail (English): the card on its right.
    const left = placeCard({ x: 20, y: 300, w: 200, h: 40 }, card, screen);
    expect(left.x).toBeGreaterThanOrEqual(220);
    expect(left.arrow?.side).toBe('left');
  });

  it('under an item of the top bar, inside the window', () => {
    const below = placeCard({ x: 1300, y: 10, w: 48, h: 48 }, card, screen);
    expect(below.y).toBeGreaterThan(58);
    expect(below.arrow?.side).toBe('top');
    expect(below.x + card.w).toBeLessThanOrEqual(screen.w - 12);
  });

  it('in the middle when there is nothing to point at, or no room', () => {
    expect(placeCard(null, card, screen)).toEqual({ x: 550, y: 350, arrow: null });
    const tiny = placeCard({ x: 0, y: 70, w: 360, h: 640 }, card, { w: 360, h: 720 });
    expect(tiny.arrow).toBeNull();
  });
});
