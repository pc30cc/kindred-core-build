/**
 * The getting-started guide's place in the panel (AppLayout, both shells;
 * docs/operations/ONBOARDING_GUIDE.md). Light on purpose: it reads the
 * person's guide state and the same section facts as the menu, and loads the
 * guide's code (OnboardingExperience) only when there is something to show:
 *  - the first sign-in's run (never finished or skipped, the brand's switch
 *    on, a member of this workspace);
 *  - a replay asked for from the account menu or the checklist (bus.ts);
 *  - the setup checklist (owner and admins, after their first run);
 *  - the AI tip after an upgrade.
 *
 * Never in the native (iPhone/Android) shell, and never in the way: a failed
 * read, a missing migration or a guide that fails to load shows nothing.
 */
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isNativePlatform } from '@/lib/native';
import { useWorkspaceSections } from '@/hooks/useWorkspaceSections';
import { useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { teamChatPageVisible } from '@/lib/planAccess';
import { isRoutableChatRole } from '../../../shared/chatRoles';
import { useOnboardingState } from './api';
import { onOnboardingGuideRequest } from './bus';
import { aiTipDue, autoStarts, canReplay, checklistItems, showsChecklist, type GuideFacts, type PlanFacts } from './steps';
import type { GuideRun } from './OnboardingExperience';

const OnboardingExperience = lazy(() => import('./OnboardingExperience'));

/** How long a run waits for the plan and the role before it goes on with what is known. */
const FACTS_GRACE_MS = 6000;

/** The guide is an extra: if its code cannot load, the panel goes on without it. */
class QuietBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function OnboardingHost({ workspaceId }: { workspaceId: string | null | undefined }) {
  const native = isNativePlatform();
  const { data: view } = useOnboardingState(workspaceId, !native);
  const sections = useWorkspaceSections();
  const { data: role, isSuccess: roleRead } = useWorkspaceRole(workspaceId ?? undefined);

  const facts: GuideFacts = useMemo(
    () => ({
      isAdmin: sections.isAdmin,
      isOwner: role === 'owner',
      hasChatStatus: isRoutableChatRole(role ?? null),
      visible: sections.visible,
      teamChatPage: teamChatPageVisible({ plan: sections.plan, inboxAllowed: sections.inboxAllowed, roleKnown: sections.roleKnown }),
      goals: view?.goals ?? [],
    }),
    [sections, role, view?.goals],
  );

  const plan: PlanFacts = useMemo(
    () => ({
      planReady: sections.plan.status === 'ready',
      planHasAi: sections.plan.module('ai_assistant'),
      aiSurface: sections.aiSurface,
      native,
    }),
    [sections.plan, sections.aiSurface, native],
  );

  // ── Runs ───────────────────────────────────────────────────────────────
  const [run, setRun] = useState<GuideRun | null>(null);
  const nextId = useRef(1);
  const autoTried = useRef(false);
  const auto = autoStarts(view, native) && view?.role != null;
  useEffect(() => {
    if (!auto || autoTried.current) return;
    // Once per page: a run put off without a save (offline) waits for the next sign-in.
    autoTried.current = true;
    setRun({ kind: 'auto', id: nextId.current++ });
  }, [auto]);

  const replayable = canReplay(view, native);
  const replayableRef = useRef(replayable);
  replayableRef.current = replayable;
  useEffect(
    () =>
      onOnboardingGuideRequest(() => {
        if (replayableRef.current) setRun({ kind: 'replay', id: nextId.current++ });
      }),
    [],
  );

  // Another workspace: whatever run was open there ends.
  const lastWorkspace = useRef(workspaceId);
  useEffect(() => {
    if (lastWorkspace.current !== workspaceId) setRun(null);
    lastWorkspace.current = workspaceId;
  }, [workspaceId]);

  const endRun = useCallback(() => setRun(null), []);

  // ── The facts a run needs before its welcome card ──────────────────────
  const settled =
    sections.ready &&
    sections.roleKnown &&
    roleRead &&
    (!sections.isAdmin || (sections.aiSurface !== null && sections.callCenterEnabled !== null));
  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => {
    if (!run || settled) return;
    const id = window.setTimeout(() => setGraceOver(true), FACTS_GRACE_MS);
    return () => window.clearTimeout(id);
  }, [run, settled]);
  const factsReady = settled || graceOver;

  const items = view?.checklist ? checklistItems(facts) : [];
  const wanted = !!view && (run !== null || showsChecklist(view, items, native) || aiTipDue(view, facts, native));
  if (!wanted || !view || !workspaceId || native) return null;

  return (
    <QuietBoundary>
      <Suspense fallback={null}>
        <OnboardingExperience
          workspaceId={workspaceId}
          view={view}
          facts={facts}
          plan={plan}
          factsReady={factsReady}
          run={run}
          onRunEnd={endRun}
        />
      </Suspense>
    </QuietBoundary>
  );
}
