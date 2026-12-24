/**
 * The getting-started guide itself (owner, 2026-12-20;
 * docs/operations/ONBOARDING_GUIDE.md), loaded only when there is something
 * to show (OnboardingHost): the first sign-in's run, a replay from the
 * account menu, the setup checklist or the AI tip.
 *
 * A run goes: the brand intro (first sign-in only) → the welcome card with
 * its goals → the spotlight tour → the AI card (the owner, on a plan without
 * AI) → the closing card. Between runs, the checklist sits in the corner
 * (owner and admins) and the AI tip lights the AI section once, the first
 * time it is there for someone whose run did not show it, when the page is
 * at rest (nobody typing in a field, no dialog open). Every choice is saved
 * on the server (PUT /api/onboarding), so a person sees the first-sign-in run
 * once, on whichever device: one finished or put off elsewhere ends a
 * first-sign-in run still at its intro or welcome here. A call comes first:
 * while one rings or is on (any surface marked `data-call-surface`, an
 * operator's call by its own state, or any other dialog of the panel), the
 * guide steps aside and comes back where it was once the page is at rest
 * again.
 */
import './onboarding.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { focusManager, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/toast';
import { useTranslation } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useProfile } from '@/hooks/useProfile';
import { Button } from '@/components/ui/button';
import { useOperatorCallOptional } from '@/features/calls/OperatorCallContext';
import { commandPaletteShortcut } from '@/themes/art/shell/commandPalette';
import type { OnboardingGoal, OnboardingTip, OnboardingView } from '../../../shared/onboarding';
import { ONBOARDING_REFRESH_MS, onboardingQueryKey, quietly, useOnboardingSave } from './api';
import { holdPanelShortcuts } from './heldKeys';
import { requestOnboardingGuide } from './bus';
import { BrandIntro } from './BrandIntro';
import { WelcomeDialog } from './WelcomeDialog';
import { SpotlightCard, TourOverlay, type SpotStep, type TourLabels } from './TourOverlay';
import { AiTeaserCard, DoneCard } from './EndCards';
import { SetupChecklist } from './SetupChecklist';
import { unfoldChecklist } from './checklistFold';
import { findTourTarget } from './tourGeometry';
import {
  AI_TIP_ANCHORS,
  aiTipDue,
  checklistItems,
  defaultGoals,
  offeredGoals,
  showsAiTeaser,
  showsChecklist,
  stepsOnScreen,
  tourSteps,
  type GuideFacts,
  type PlanFacts,
  type TourStep,
} from './steps';

/** A mouse or trackpad is at hand (a phone's touch screen alone: no keyboard shortcuts to offer). */
function hasKeyboard(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia('(any-pointer: fine)').matches;
}

/** Kept left to right inside a right-to-left sentence ("⌘K", not "K⌘"). */
function isolated(text: string): string {
  return `\u2066${text}\u2069`;
}

/**
 * The first of `selector` that is up: not the guide's own, nor one kept in
 * the page while closed or hidden. (Not aria-hidden: a modal of the guide's
 * own, the welcome card, puts that on the rest of the page, a ringing call
 * included.)
 */
function upOnPage(selector: string): boolean {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    if (el.closest('[data-onboarding]')) continue;
    // Closed, unless it still holds focus (a layer closing gives it back as it goes).
    if (el.getAttribute('data-state') === 'closed' && !el.contains(document.activeElement)) continue;
    // A drawer kept in the page while closed (the Super Admin's menu on a phone).
    if (el.closest('[hidden], [inert]')) continue;
    // Not drawn at all (display: none), where the browser can tell.
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) continue;
    return true;
  }
  return false;
}

/**
 * A call rings or is on: every call surface carries `data-call-surface` (the
 * colleague call's card and window, the operator's call window, minimized
 * included, its card docked in the Inbox, the Live Desk's console).
 */
function callUp(): boolean {
  return upOnPage('[data-call-surface]');
}

/** Another layer of the panel is up: a call, or any other dialog (a picture shown large, a Radix dialog). */
function otherDialogUp(): boolean {
  return upOnPage('[role="dialog"], [role="alertdialog"], [data-call-surface]');
}

/**
 * Nobody is typing in a field (one inside a frame included, such as the
 * widget's live preview), no menu or other modal layer holds the page (its
 * lock on the page's pointer), and no other dialog is up: a card may appear
 * without taking a keystroke or a click from them.
 */
function pageAtRest(): boolean {
  const el = document.activeElement;
  if (el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|IFRAME)$/.test(el.tagName))) return false;
  if (document.body.style.pointerEvents === 'none') return false;
  return !otherDialogUp();
}

/** An operator's call that rings (at the visitor's) or is on: true while it lasts, drawn or not. */
function operatorCallOn(phase: string | undefined): boolean {
  return phase === 'waiting' || phase === 'connecting' || phase === 'connected';
}

/**
 * Tells the guide when an operator's call starts and ends, from the call
 * itself: docked in the Inbox with no conversation open, or still ringing
 * at the visitor's, it draws nothing the guide could see. Its own little
 * component, so the call's frequent updates re-render nothing else; told
 * before the guide's own first look (a child's layout effect runs first).
 */
function OperatorCallWatch({ onChange }: { onChange: (on: boolean) => void }) {
  const on = operatorCallOn(useOperatorCallOptional()?.surface.phase);
  useLayoutEffect(() => onChange(on), [on, onChange]);
  return null;
}

/**
 * `read`, looked at now and every half second while `watch` is on; false
 * while it is off. The first look is taken before the screen is painted (a
 * card that must step aside at once never shows for a frame).
 */
function useWatched(read: () => boolean, watch: boolean): boolean {
  const [value, setValue] = useState(false);
  useLayoutEffect(() => {
    if (!watch) return;
    const look = () => setValue(read());
    look();
    const id = window.setInterval(look, 500);
    return () => {
      window.clearInterval(id);
      setValue(false);
    };
  }, [read, watch]);
  return watch && value;
}

/** A run of the welcome and the tour: `auto` on the first sign-in (with the intro), `replay` from the account menu. */
export interface GuideRun {
  kind: 'auto' | 'replay';
  /** A new id is a new request (a second replay restarts from the welcome). */
  id: number;
}

export interface OnboardingExperienceProps {
  workspaceId: string;
  view: OnboardingView;
  facts: GuideFacts;
  plan: PlanFacts;
  /** The plan, the role and the platform's switches are in, so the steps are right. */
  factsReady: boolean;
  run: GuideRun | null;
  onRunEnd: () => void;
  /** The AI tip was shown (or found) on this page: not again, whatever its save did (the host keeps it). */
  tipSpent: boolean;
  onTipSpent: () => void;
}

type Phase = 'intro' | 'welcome' | 'tour' | 'teaser' | 'done' | 'idle';

/**
 * The conversation screens, whose bottom corner is the composer's or the
 * map's: no checklist and no tip there (the path after the workspace slug).
 */
const CONVERSATION_SCREEN = /^\/(inbox|email|team-chat|visitors)(\/|$)/;

function firstNameOf(fullName: unknown): string {
  if (typeof fullName !== 'string') return '';
  return fullName.trim().split(/\s+/)[0] ?? '';
}

export default function OnboardingExperience({
  workspaceId,
  view,
  facts,
  plan,
  factsReady,
  run,
  onRunEnd,
  tipSpent,
  onTipSpent,
}: OnboardingExperienceProps) {
  const { t, dir } = useTranslation();
  const navigate = useNavigate();
  const wsPath = useWorkspacePath();
  const { pathname } = useLocation();
  const { data: profile } = useProfile();
  const save = useOnboardingSave(workspaceId);
  const saveRef = useRef(save.mutate);
  saveRef.current = save.mutate;

  const [phase, setPhase] = useState<Phase>('idle');
  // The intro fades straight into the welcome card, drawn under it as it goes.
  const [introLeaving, setIntroLeaving] = useState(false);
  const [goals, setGoals] = useState<OnboardingGoal[]>([]);
  const [steps, setSteps] = useState<SpotStep[]>([]);
  // The AI section was part of this run (its tour step, or the menu it lives in).
  const aiSeen = useRef(false);
  // The goals as last picked on the welcome card (kept while it steps aside for a call).
  const picks = useRef<OnboardingGoal[] | null>(null);

  const subPath = pathname.replace(/^\/[^/]+/, '');
  const onConversationScreen = CONVERSATION_SCREEN.test(subPath);
  const onAiPage = /^\/ai-agent(\/|$)/.test(subPath);

  // A new request starts (or restarts) the run; the host ending it (another
  // workspace) closes whatever was open.
  const runId = run?.id ?? null;
  const runKind = run?.kind ?? null;
  useEffect(() => {
    if (runId === null) {
      setPhase('idle');
      return;
    }
    aiSeen.current = false;
    picks.current = null;
    setIntroLeaving(false);
    setPhase(runKind === 'auto' ? 'intro' : 'welcome');
  }, [runId, runKind]);

  const endRun = useCallback(() => {
    setPhase('idle');
    onRunEnd();
  }, [onRunEnd]);

  // The tour was finished or put off elsewhere (another tab or device): a
  // first-sign-in run still at its intro or welcome card ends here too. The
  // query reads again when the tab comes back (visibility); a window that
  // stayed visible (another window beside it, another device) gets focus
  // instead, so that is read here.
  const qc = useQueryClient();
  const outcome = view.tour.outcome;
  useEffect(() => {
    if (runKind === 'auto' && (phase === 'intro' || phase === 'welcome') && outcome !== null) endRun();
  }, [runKind, phase, outcome, endRun]);
  const firstRunWaits = runKind === 'auto' && (phase === 'intro' || phase === 'welcome');
  useEffect(() => {
    if (!firstRunWaits) return;
    const queryKey = onboardingQueryKey(workspaceId);
    const onFocus = () => void qc.refetchQueries({ queryKey });
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [firstRunWaits, qc, workspaceId]);

  const tipsFor = (): { tips?: OnboardingTip[] } => (aiSeen.current ? { tips: ['ai_unlocked'] } : {});
  const goalsFor = (picked: OnboardingGoal[]): { goals?: OnboardingGoal[] } => (facts.isAdmin ? { goals: picked } : {});

  // ── Welcome ────────────────────────────────────────────────────────────
  const offered = useMemo(() => offeredGoals(facts), [facts]);
  const initialGoals = useMemo(() => {
    const saved = view.goals.filter((g) => offered.includes(g));
    return saved.length > 0 ? saved : defaultGoals(offered);
  }, [offered, view.goals]);

  const text = useCallback(
    (step: TourStep): SpotStep => {
      const body = t(`onboarding.tour.steps.${step.text}.body`);
      // The search's keyboard shortcut, where there is a keyboard to press it on.
      const keys = step.text === 'search' && hasKeyboard() ? t('onboarding.tour.shortcut', { shortcut: isolated(commandPaletteShortcut()) }) : '';
      return {
        key: step.id,
        anchors: step.anchors,
        title: t(`onboarding.tour.steps.${step.text}.title`),
        body: keys ? `${body} ${keys}` : body,
      };
    },
    [t],
  );

  const startTour = (picked: OnboardingGoal[]) => {
    setGoals(picked);
    // Sent again with how the tour ends: a failure here is not worth a word.
    if (facts.isAdmin) saveRef.current(quietly({ action: 'goals', goals: picked }));
    // What this screen shows, measured once: the list stays as it starts.
    const list = stepsOnScreen(tourSteps({ ...facts, goals: picked }), (anchors) => findTourTarget(anchors) !== null);
    aiSeen.current = facts.visible('aiAgent');
    setSteps(list.map(text));
    setPhase('tour');
  };

  const later = (picked: OnboardingGoal[]) => {
    // A replay put off changes nothing; the first sign-in's is remembered as skipped.
    if (runKind === 'auto') {
      aiSeen.current = facts.visible('aiAgent');
      saveRef.current({ action: 'tour', outcome: 'skipped', ...goalsFor(picked), ...tipsFor() });
    }
    endRun();
  };

  // ── Tour ───────────────────────────────────────────────────────────────
  const labels: TourLabels = useMemo(
    () => ({
      next: t('onboarding.tour.next'),
      back: t('onboarding.tour.back'),
      skip: t('onboarding.tour.skip'),
      finish: t('onboarding.tour.finish'),
      keys: t('onboarding.tour.keys'),
      stepOf: (current: number, total: number) => t('onboarding.tour.stepOf', { current, total }),
      hints: {
        'nav-more': t('onboarding.tour.underMore', { more: t('artShell.more') }),
        'nav-menu': t('onboarding.tour.underMenu', { menu: t('nav.menu') }),
      },
    }),
    [t],
  );

  const finishTour = () => {
    saveRef.current({ action: 'tour', outcome: 'completed', ...goalsFor(goals), ...tipsFor() });
    setPhase(showsAiTeaser(facts, plan) ? 'teaser' : 'done');
  };

  const skipTour = () => {
    // A replay skipped keeps a finished tour finished (here and on the
    // server), but the AI it showed counts as seen: its tip is not due.
    if (view.tour.outcome !== 'completed' || aiSeen.current) {
      saveRef.current({ action: 'tour', outcome: 'skipped', ...goalsFor(goals), ...tipsFor() });
    }
    endRun();
  };

  // ── After the tour ─────────────────────────────────────────────────────
  const items = useMemo(() => (view.checklist ? checklistItems(facts) : []), [facts, view.checklist]);
  const doneForAdmin = items.length > 0;

  const showChecklistNow = () => {
    if (doneForAdmin) {
      unfoldChecklist(workspaceId);
      if (view.checklist?.hidden) saveRef.current({ action: 'checklist', workspaceId, hidden: false });
      if (onConversationScreen) navigate(wsPath(''));
    }
    endRun();
  };

  const seePlans = () => {
    endRun();
    navigate(wsPath('/billing'));
  };

  // ── Between runs: the checklist and the AI tip ─────────────────────────
  const idle = phase === 'idle' && run === null;
  const checklistOn = idle && !onConversationScreen && showsChecklist(view, items, false);

  // While the checklist is drawn its ticks follow what happens elsewhere in
  // the panel: read again as it appears, on focus (the tab's or the
  // window's), each once the last read is 30 s old, and every few minutes.
  // Never while it is not drawn (a conversation screen, a run on screen).
  useEffect(() => {
    if (!checklistOn) return;
    const queryKey = onboardingQueryKey(workspaceId);
    const readIfStale = () => void qc.refetchQueries({ queryKey, stale: true });
    if (focusManager.isFocused()) readIfStale();
    const offFocus = focusManager.subscribe((focused) => {
      if (focused) readIfStale();
    });
    window.addEventListener('focus', readIfStale);
    const id = window.setInterval(() => {
      if (focusManager.isFocused()) void qc.refetchQueries({ queryKey });
    }, ONBOARDING_REFRESH_MS);
    return () => {
      offFocus();
      window.removeEventListener('focus', readIfStale);
      window.clearInterval(id);
    };
  }, [checklistOn, qc, workspaceId]);

  const closeChecklist = () => {
    saveRef.current({ action: 'checklist', workspaceId, hidden: true });
    toast(t('onboarding.welcome.replayHint'));
  };

  const tipDue = factsReady && aiTipDue(view, facts, false) && !tipSpent;
  const seeTip = useCallback(() => {
    onTipSpent();
    saveRef.current({ action: 'tip', tip: 'ai_unlocked' });
  }, [onTipSpent]);
  // Someone already on the AI section has found it: the tip is spent quietly
  // (never drawn, so a failed save is not announced either).
  useEffect(() => {
    if (!tipDue || !onAiPage) return;
    onTipSpent();
    saveRef.current(quietly({ action: 'tip', tip: 'ai_unlocked' }));
  }, [tipDue, onAiPage, onTipSpent]);
  const tipWaits = idle && tipDue && !onAiPage && !onConversationScreen;
  // An operator's call, known from the call itself (OperatorCallWatch).
  const operatorCall = useRef(false);
  const onOperatorCall = useCallback((on: boolean) => {
    operatorCall.current = on;
  }, []);
  // It appears when the page is at rest, then stays until answered.
  const [tipShown, setTipShown] = useState(false);
  const restNow = useCallback(() => !operatorCall.current && pageAtRest(), []);
  const atRest = useWatched(restNow, tipWaits && !tipShown);
  const tipOn = tipWaits && (tipShown || atRest);
  useEffect(() => {
    if (tipOn && !tipShown) setTipShown(true);
  }, [tipOn, tipShown]);

  // ── A call (another layer of the panel) comes first ────────────────────
  // While one rings or is on (or any other dialog is up), the guide steps
  // aside: its intro ends, its cards and the tour's light go (the page takes
  // clicks and keys again). They come back where they were once it is gone
  // and nobody is typing (a card back from aside takes focus: a reply typed
  // after the call must not lose it, nor answer the card). A call, not any
  // dialog, is said once a run; the tip comes back without a word.
  const running = phase !== 'idle';
  const watchAside = running || tipOn;
  const steppedAside = useRef(false);
  const lookAside = useCallback(() => {
    if (operatorCall.current || otherDialogUp()) {
      steppedAside.current = true;
      return true;
    }
    if (steppedAside.current && !pageAtRest()) return true;
    steppedAside.current = false;
    return false;
  }, []);
  const aside = useWatched(lookAside, watchAside);
  useEffect(() => {
    if (!watchAside) steppedAside.current = false;
  }, [watchAside]);
  useEffect(() => {
    if (aside && phase === 'intro') setPhase('welcome');
  }, [aside, phase]);
  const callNow = useCallback(() => operatorCall.current || callUp(), []);
  const onCall = useWatched(callNow, running && aside);
  const toldAside = useRef<number | null>(null);
  useEffect(() => {
    if (!onCall || runId === null || toldAside.current === runId) return;
    toldAside.current = runId;
    toast(t('onboarding.asideForCall'));
  }, [onCall, runId, t]);
  // The panel's own shortcuts (Ctrl/⌘ with a key: the search's would open
  // over the guide and put it aside) wait while a run is on screen, as
  // during the tour (TourOverlay).
  useEffect(() => {
    if (!running || aside) return;
    window.addEventListener('keydown', holdPanelShortcuts, true);
    return () => window.removeEventListener('keydown', holdPanelShortcuts, true);
  }, [running, aside]);
  const tipPrimary = useRef<HTMLButtonElement>(null);

  const openAi = () => {
    seeTip();
    navigate(wsPath('/ai-agent'));
  };

  return (
    <>
      <OperatorCallWatch onChange={onOperatorCall} />

      {phase === 'intro' && (
        <BrandIntro onLeave={() => setIntroLeaving(true)} onDone={() => setPhase((p) => (p === 'intro' ? 'welcome' : p))} />
      )}

      {(phase === 'welcome' || (phase === 'intro' && introLeaving)) && factsReady && !aside && (
        <WelcomeDialog
          live={phase === 'welcome'}
          offered={offered}
          initial={picks.current ?? initialGoals}
          onPick={(picked) => {
            picks.current = picked;
          }}
          firstName={firstNameOf(profile?.full_name)}
          onStart={startTour}
          onLater={later}
        />
      )}

      {phase === 'tour' && steps.length > 0 && (
        <TourOverlay steps={steps} dir={dir} labels={labels} hidden={aside} onFinish={finishTour} onSkip={skipTour} />
      )}

      {phase === 'teaser' && !aside && <AiTeaserCard onPlans={seePlans} onLater={() => setPhase('done')} />}

      {phase === 'done' && !aside && <DoneCard forAdmin={doneForAdmin} onContinue={showChecklistNow} onClose={endRun} />}

      {checklistOn && view.checklist?.steps && (
        <SetupChecklist
          key={workspaceId}
          workspaceId={workspaceId}
          items={items}
          steps={view.checklist.steps}
          wsPath={wsPath}
          onClose={closeChecklist}
          onReplay={requestOnboardingGuide}
        />
      )}

      {tipOn && !aside && (
        <SpotlightCard
          step={{ key: 'ai-tip', anchors: AI_TIP_ANCHORS, title: t('onboarding.aiTip.title'), body: t('onboarding.aiTip.body') }}
          dir={dir}
          eyebrow={t('onboarding.aiTip.badge')}
          hints={labels.hints}
          primaryRef={tipPrimary}
          onEscape={seeTip}
          onEnter={openAi}
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={seeTip} className="ms-auto rounded-xl">
                {t('onboarding.aiTip.dismiss')}
              </Button>
              <Button ref={tipPrimary} type="button" size="sm" onClick={openAi} className="rounded-xl">
                {t('onboarding.aiTip.open')}
              </Button>
            </>
          }
        />
      )}
    </>
  );
}
