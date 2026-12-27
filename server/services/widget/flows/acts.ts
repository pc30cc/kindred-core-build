/**
 * What a visitor does in a guided flow (docs/visitor-widget/P3B.md §4.3 and
 * §4.4): begin one, act on the step they stand on, and find it again after a
 * reload. The server decides where every step leads; the database lets a move
 * happen once (runs.ts); what it leaves in a conversation is settle.ts'.
 */
import { randomUUID } from 'node:crypto';
import {
  answeredPath, applyFlowAct, FLOW_LIMITS, flowDepartment, flowEarlier, flowRestarts, flowStands, flowStart, flowStep, type FlowAct, type FlowPlace, type FlowState,
} from '../../../../shared/widgetFlows.js';
import { CHAT_NOT_ENABLED, widgetChatOpen } from '../chatGate.js';
import { getWorkspaceWidgetSnapshot } from '../configSnapshot.js';
import type { Refusal, SubmitBody } from '../forms/submissions.js';
import { refuseBeyondMessages } from '../security.js';
import { planHasFlows } from './publicFlows.js';
import { advanceFlowRun, readFlowRevision, readFlowRun, readLiveRevision, readNewestFlowRun, startFlowRun, type FlowRun } from './runs.js';
import { settleFlowRun, submitFlowForm } from './settle.js';
import { flowStateOf } from './views.js';
import { flowScene, type FlowScene, type FlowVisitor } from './world.js';

export type FlowAnswer = { state: FlowState | null } | { refused: Refusal };
/** `form`: the answers, as a form in the chat sends them. */
export type VisitorAct = Exclude<FlowAct, { do: 'form' }> | { do: 'form'; submit: SubmitBody };
export interface ActBody { actionId: string; step: number; node: string; conversationId: string | null; locale: string; act: VisitorAct }

/** An ended run is still shown this long after: what a reload right after it asks for. */
const SHOWN_AFTER_MS = 10 * 60_000;

const refuse = (status: number, body: Record<string, unknown>): { refused: Refusal } => ({ refused: { status, body } });
const NOT_FOUND = refuse(404, { error: 'flow_not_found' });
const PLAN_UNREADABLE = refuse(503, { error: 'entitlements_unavailable', retryable: true });

/** Whether the plan has the flows. A plan that cannot be read is no "no": nothing is ended for it. */
async function flowsPlan(visitor: FlowVisitor): Promise<'on' | 'off' | 'unreadable'> {
  const { entitlements } = await getWorkspaceWidgetSnapshot(visitor.config, visitor.workspaceId);
  if (planHasFlows(entitlements)) return 'on';
  return !entitlements || entitlements.degraded ? 'unreadable' : 'off';
}
const closedChat = async (visitor: FlowVisitor): Promise<{ refused: Refusal } | null> =>
  ((await widgetChatOpen(visitor.config, visitor.sb, visitor.workspaceId)) ? null : refuse(403, CHAT_NOT_ENABLED));

/** The scene of a run, on the revision it began on. Null when there is no such revision any more. */
async function sceneOf(visitor: FlowVisitor, run: FlowRun, locale: string): Promise<FlowScene | { refused: Refusal } | null> {
  const doc = await readFlowRevision(visitor.sb, visitor.workspaceId, run.flowId, run.revision);
  return doc ? flowScene(visitor, { flowId: run.flowId, doc }, run, locale) : null;
}
const settled = async (scene: FlowScene, run: FlowRun, onScreen: string | null = null): Promise<FlowState> =>
  flowStateOf(scene, await settleFlowRun(scene, run, onScreen));

/** What is written to the team counts as a message. Null when it may be. */
const tooMany = (visitor: FlowVisitor): { refused: Refusal } | null => {
  const refused = refuseBeyondMessages(visitor.req, visitor.res);
  return refused && { refused };
};

/**
 * A run that ended up with nobody there, come back to: once somebody can take
 * it, it is handed over when the visitor asked for it again (`pressed`), as
 * it would be for a new visitor, and after a reload stands on its step again
 * with the ways on. Else it stays as it is.
 */
async function reconsider(visitor: FlowVisitor, scene: FlowScene, run: FlowRun, pressed: boolean): Promise<FlowRun | { refused: Refusal }> {
  if (run.status !== 'active' || run.outcome !== 'offline') return run;
  const there = await scene.moveTo({ step: run.node, path: run.path, leads: 'human' }, run.departmentId);
  if (there.outcome !== 'human') return run;
  const over = pressed ? tooMany(visitor) : null;
  if (over) return over;
  const move = pressed ? there : await scene.moveTo(flowStands(scene.doc, { step: run.node, path: answeredPath(run.path) }), run.departmentId);
  const moved = await advanceFlowRun(visitor.sb, run, randomUUID(), { step: run.step, node: run.node }, move);
  return moved.result === 'not_found' ? run : moved.run;
}

/** POST /api/widget/flows/start. */
export async function startFlow(visitor: FlowVisitor, input: { flowId: string; startId: string; locale: string }): Promise<FlowAnswer> {
  const { sb, workspaceId, visitorId } = visitor;
  const off = await closedChat(visitor);
  if (off) return off;
  const plan = await flowsPlan(visitor);
  if (plan !== 'on') return plan === 'off' ? NOT_FOUND : PLAN_UNREADABLE;
  const again = async (run: FlowRun): Promise<FlowAnswer> => {
    const scene = await sceneOf(visitor, run, input.locale);
    if (!scene) return NOT_FOUND;
    if ('refused' in scene) return scene;
    const now = await reconsider(visitor, scene, run, true);
    return 'refused' in now ? now : { state: await settled(scene, now) };
  };
  const begun = await readFlowRun(sb, workspaceId, visitorId, { startId: input.startId });
  if (begun) return again(begun);

  const revision = await readLiveRevision(sb, workspaceId, input.flowId);
  const doc = revision ? await readFlowRevision(sb, workspaceId, input.flowId, revision) : null;
  if (!revision || !doc) return NOT_FOUND;
  const scene = await flowScene(visitor, { flowId: input.flowId, doc }, null, input.locale);
  if ('refused' in scene) return scene;
  const place = flowStart(doc, scene.world);
  const move = await scene.moveTo(place, flowDepartment(doc, place));
  const over = move.outcome === 'human' ? tooMany(visitor) : null;
  if (over) return over;
  const started = await startFlowRun(sb, {
    workspaceId, visitorId, flowId: input.flowId, revision, startId: input.startId, language: scene.ask.language.id, move,
  });
  if (started.result === 'gone') return NOT_FOUND;
  return started.result === 'started' ? { state: await settled(scene, started.run) } : again(started.run);
}

/** POST /api/widget/flows/runs/:id/act. */
export async function actInFlow(visitor: FlowVisitor, runId: string, body: ActBody): Promise<FlowAnswer> {
  const { sb, workspaceId, visitorId } = visitor;
  const off = await closedChat(visitor);
  if (off) return off;
  const run = await readFlowRun(sb, workspaceId, visitorId, { id: runId });
  if (!run) return NOT_FOUND;
  const plan = await flowsPlan(visitor);
  if (plan === 'unreadable') return PLAN_UNREADABLE;
  const scene = await sceneOf(visitor, run, body.locale);
  if (!scene) return NOT_FOUND;
  if ('refused' in scene) return scene;
  const { doc } = scene;

  const stale = async (at: FlowRun): Promise<FlowAnswer> => refuse(409, { error: 'flow_stale', state: await settled(scene, at) });
  const ended = async (at: FlowRun): Promise<FlowAnswer> => refuse(410, { error: 'flow_ended', state: await settled(scene, at) });
  if (run.actions.includes(body.actionId)) return { state: await settled(scene, run, body.conversationId) };
  // (A flow that finished may still be followed by a person.)
  if (run.status !== 'active' && !(run.outcome === 'finished' && body.act.do === 'human')) return ended(run);
  if (run.step !== body.step || run.node !== body.node) return stale(run);

  const on = { step: run.step, node: run.node };
  // Paused, or not in the plan any more. The way to a person stays open.
  if (body.act.do !== 'human' && (plan === 'off' || !(await readLiveRevision(sb, workspaceId, run.flowId)))) {
    const closed = await advanceFlowRun(sb, run, body.actionId, on, {
      node: null, path: null, status: 'ended', outcome: 'replaced', departmentId: run.departmentId,
    });
    return closed.result === 'not_found' ? NOT_FOUND : closed.result === 'stale' ? stale(closed.run) : ended(closed.run);
  }

  let standing = run;
  let written = false;
  let place: FlowPlace | null;
  if (body.act.do === 'form') {
    const step = flowStep(doc, run.node);
    if (step?.type !== 'form') return stale(run);
    if (!scene.world.formAsks(step.form_id)) {
      // Switched off, deleted or asking nothing since it was drawn: the team instead.
      place = { step: run.node, path: run.path, leads: 'human' };
    } else {
      const over = tooMany(visitor);
      if (over) return over;
      written = true;
      const sent = await submitFlowForm(scene, run, step.form_id, body.act.submit, body.conversationId);
      if ('refused' in sent) return sent;
      if ('full' in sent) {
        place = { step: run.node, path: run.path, leads: 'human' };
      } else {
        standing = sent.run;
        place = applyFlowAct(doc, { step: run.node, path: run.path }, { do: 'form', submission: sent.submission.id },
          // The chat is the team's from here on: the AI does not answer in it.
          { ...scene.world, aiAnswers: false });
      }
    }
  } else {
    place = applyFlowAct(doc, { step: run.node, path: run.path }, body.act, scene.world);
  }
  if (!place) return stale(run);
  // (The answers of its form may have made the conversation just now: it is with the team.)
  const move = await scene.moveTo(place, flowDepartment(doc, place), standing.conversationId);
  const over = move.outcome === 'human' && !written ? tooMany(visitor) : null;
  if (over) return over;
  const moved = await advanceFlowRun(sb, standing, body.actionId, on,
    flowRestarts(doc, run.node, body.act) ? { ...move, earlier: flowEarlier(run.earlier, run.path) } : move);
  if (moved.result === 'not_found') return NOT_FOUND;
  if (moved.result === 'stale') return stale(moved.run);
  if (moved.result === 'ended') return ended(moved.run);
  return { state: await settled(scene, moved.run, body.conversationId) };
}

/** GET /api/widget/flows/current: what a reload finds, or nothing. */
export async function currentFlow(visitor: FlowVisitor, locale: string): Promise<FlowAnswer> {
  const { sb, workspaceId, visitorId } = visitor;
  const off = await closedChat(visitor);
  if (off) return off;
  const run = await readNewestFlowRun(sb, workspaceId, visitorId);
  const age = run ? Date.now() - Date.parse(run.updatedAt) : 0;
  if (!run || run.outcome === 'replaced' || age > (run.status === 'active' ? FLOW_LIMITS.idleHours * 3_600_000 : SHOWN_AFTER_MS)) return { state: null };
  if (run.status === 'active') {
    const plan = await flowsPlan(visitor);
    if (plan === 'unreadable') return PLAN_UNREADABLE;
    if (plan === 'off' || !(await readLiveRevision(sb, workspaceId, run.flowId))) return { state: null };
  }
  const scene = await sceneOf(visitor, run, locale);
  if (!scene) return { state: null };
  if ('refused' in scene) return scene;
  // Its conversation was closed: nothing of it goes on (a start begins anew).
  if (scene.endedChat) return { state: null };
  const now = await reconsider(visitor, scene, run, false);
  return 'refused' in now ? now : { state: await settled(scene, now) };
}
