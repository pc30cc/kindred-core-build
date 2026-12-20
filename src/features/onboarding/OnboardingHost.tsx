/**
 * The getting-started guide's place in the panel (AppLayout, both shells;
 * docs/operations/ONBOARDING_GUIDE.md). Light on purpose: it reads the
 * person's guide state and the same section facts as the menu, and loads the
 * guide's code (OnboardingExperience) only when there is something to show:
 *  - the first sign-in's run (never finished or skipped, the brand's switch
 *    on, a member of this workspace), decided by the page's first read of
 *    each workspace's state, its retries included, and started at most once
 *    per page (a read that fails, or a switch turned on later, leaves it to
 *    the next page load: never in the middle of work);
 *  - a replay asked for from the account menu or the checklist (bus.ts),
 *    never in place of an open first sign-in's run;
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
import { BOT_PROVIDER_IDS } from '../../../shared/channels/botProviders';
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
  const { data: view, status: readStatus } = useOnboardingState(workspaceId, !native);
  const sections = useWorkspaceSections();
  const { data: role, isSuccess: roleRead } = useWorkspaceRole(workspaceId ?? undefined);

  const facts: GuideFacts = useMemo(
    () => ({
      isAdmin: sections.isAdmin,
      isOwner: role === 'owner',
      hasChatStatus: isRoutableChatRole(role ?? null),
      visible: sections.visible,
      teamChatPage: teamChatPageVisible({ plan: sections.plan, inboxAllowed: sections.inboxAllowed, roleKnown: sections.roleKnown }),
      messengers: sections.visible('plugins') && BOT_PROVIDER_IDS.some((id) => sections.plan.channel(id)),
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
  // Another workspace: whatever run was open there ends. (Before the
  // decision below, which may start the new workspace's run in this render.)
  const lastWorkspace = useRef(workspaceId);
  useEffect(() => {
    if (lastWorkspace.current !== workspaceId) setRun(null);
    lastWorkspace.current = workspaceId;
  }, [workspaceId]);

  // The first sign-in's run is decided by the first read of each workspace's
  // state on this page (its retries included), and starts at most once per
  // page: a run put off without a save (offline) waits for the next page load.
  const autoStarted = useRef(false);
  const decided = useRef(new Set<string>());
  useEffect(() => {
    if (!workspaceId || readStatus === 'pending' || autoStarted.current || decided.current.has(workspaceId)) return;
    decided.current.add(workspaceId);
    if (readStatus === 'success' && autoStarts(view, native) && view?.role != null) {
      autoStarted.current = true;
      setRun({ kind: 'auto', id: nextId.current++ });
    }
  }, [workspaceId, readStatus, view, native]);

  const replayable = canReplay(view, native);
  const replayableRef = useRef(replayable);
  replayableRef.current = replayable;
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(
    () =>
      onOnboardingGuideRequest(() => {
        // A replay restarts a replay, but never replaces the first sign-in's
        // run (open, or aside for a call): its "Later" must still be saved.
        if (replayableRef.current && runRef.current?.kind !== 'auto') setRun({ kind: 'replay', id: nextId.current++ });
      }),
    [],
  );

  const endRun = useCallback(() => setRun(null), []);

  // The AI tip shows once per page whatever its save does (a failed save
  // would bring it back on every read): seen here, it is spent.
  const [tipSpent, setTipSpent] = useState(false);
  const spendTip = useCallback(() => setTipSpent(true), []);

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
  const tipWanted = !tipSpent && aiTipDue(view, facts, native);
  const wanted = !!view && (run !== null || showsChecklist(view, items, native) || tipWanted);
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
          tipSpent={tipSpent}
          onTipSpent={spendTip}
        />
      </Suspense>
    </QuietBoundary>
  );
}
