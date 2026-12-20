/**
 * The getting-started guide itself (owner, 2026-12-20;
 * docs/operations/ONBOARDING_GUIDE.md), loaded only when there is something
 * to show (OnboardingHost): the first sign-in's run, a replay from the
 * account menu, the setup checklist or the AI tip.
 *
 * A run goes: the brand intro (first sign-in only) → the welcome card with
 * its goals → the spotlight tour → the AI card (the owner, on a plan without
 * AI) → the closing card. Between runs, the checklist sits in the corner
 * (owner and admins) and the AI tip lights the AI section once after an
 * upgrade. Every choice is saved on the server (PUT /api/onboarding), so a
 * person sees the first-sign-in run once, on whichever device.
 */
import './onboarding.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useTranslation } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useProfile } from '@/hooks/useProfile';
import { Button } from '@/components/ui/button';
import { commandPaletteShortcut } from '@/themes/art/shell/commandPalette';
import type { OnboardingGoal, OnboardingTip, OnboardingView } from '../../../shared/onboarding';
import { useOnboardingSave } from './api';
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

export default function OnboardingExperience({ workspaceId, view, facts, plan, factsReady, run, onRunEnd }: OnboardingExperienceProps) {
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
    setIntroLeaving(false);
    setPhase(runKind === 'auto' ? 'intro' : 'welcome');
  }, [runId, runKind]);

  const endRun = useCallback(() => {
    setPhase('idle');
    onRunEnd();
  }, [onRunEnd]);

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
      const keys = step.text === 'search' && hasKeyboard() ? t('onboarding.tour.shortcut', { shortcut: commandPaletteShortcut() }) : '';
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
    if (facts.isAdmin) saveRef.current({ action: 'goals', goals: picked });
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
    // A replay skipped keeps a finished tour finished.
    if (view.tour.outcome !== 'completed') {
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

  const closeChecklist = () => {
    saveRef.current({ action: 'checklist', workspaceId, hidden: true });
    toast(t('onboarding.welcome.replayHint'));
  };

  const [tipClosed, setTipClosed] = useState(false);
  const tipDue = factsReady && aiTipDue(view, facts, false) && !tipClosed;
  const seeTip = useCallback(() => {
    setTipClosed(true);
    saveRef.current({ action: 'tip', tip: 'ai_unlocked' });
  }, []);
  // Someone already on the AI section has found it: the tip is spent quietly.
  useEffect(() => {
    if (tipDue && onAiPage) seeTip();
  }, [tipDue, onAiPage, seeTip]);
  const tipOn = idle && tipDue && !onAiPage && !onConversationScreen;
  const tipPrimary = useRef<HTMLButtonElement>(null);

  const openAi = () => {
    seeTip();
    navigate(wsPath('/ai-agent'));
  };

  return (
    <>
      {phase === 'intro' && (
        <BrandIntro onLeave={() => setIntroLeaving(true)} onDone={() => setPhase((p) => (p === 'intro' ? 'welcome' : p))} />
      )}

      {(phase === 'welcome' || (phase === 'intro' && introLeaving)) && factsReady && (
        <WelcomeDialog
          offered={offered}
          initial={initialGoals}
          firstName={firstNameOf(profile?.full_name)}
          onStart={startTour}
          onLater={later}
        />
      )}

      {phase === 'tour' && steps.length > 0 && (
        <TourOverlay steps={steps} dir={dir} labels={labels} onFinish={finishTour} onSkip={skipTour} />
      )}

      {phase === 'teaser' && <AiTeaserCard onPlans={seePlans} onLater={() => setPhase('done')} />}

      {phase === 'done' && <DoneCard forAdmin={doneForAdmin} onContinue={showChecklistNow} onClose={endRun} />}

      {checklistOn && view.checklist && (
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

      {tipOn && (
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
