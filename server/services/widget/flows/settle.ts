/**
 * What a guided flow leaves in a conversation (docs/visitor-widget/P3B.md
 * §4.5): one row that says what the visitor chose, written again in place as
 * they go on, and, when they are handed to the team, their own message after
 * it. Every write can be made again: the rows are found by the run's client
 * ids, and `settled_step` moves last, so that a retry, or the next read,
 * finishes what a crash left. Nothing here logs what was chosen.
 */
import { randomUUID } from 'node:crypto';
import {
  answeredPath, flowAnswerLines, flowLastAnswer, flowStep, flowSummaryBody, FLOW_SUMMARY_KIND, type FlowAnswerLine, type FlowSummaryMeta,
} from '../../../../shared/widgetFlows.js';
import type { FlowWordKey } from '../../../../shared/widgetFlowWords.js';
import { cutText } from '../../../../shared/cutText.js';
import { checkMaxConversationsAllowance } from '../../billing/conversationLimit.js';
import { markNeedsHuman } from '../../ai-agent/handoffState.js';
import { patchConversationMetadata } from '../../conversationMetadata.js';
import { buildMessageEnvelope, publishConversationEvent } from '../../realtime/publish.js';
import { formAsk, readWidgetForm, type FormAsk } from '../forms/ask.js';
import {
  checkAnswers, keepSubmission, linkPrechatAnswers, readSubmission, SUBMISSION_CHANGED, submissionHash,
  type FormVisitor, type PreparedForm, type Refusal, type SubmissionRow, type SubmitBody,
} from '../forms/submissions.js';
import { finishFormAnswer } from '../forms/threadAnswers.js';
import {
  contactForConversation, createOpenConversation, findOpenConversation, linkVisitorContact, type ConversationVisitor,
} from '../openConversation.js';
import { deliverVisitorMessage, type StoredVisitorMessage } from '../visitorMessage.js';
import { visitorFlowWords } from '../visitorWords.js';
import { advanceFlowRun, noteFlowRun, readFlowRevision, readFlowRun, saidPath, unhandFlowRun, type FlowRun } from './runs.js';
import { flowTexts, pathIn, type FlowTexts } from './views.js';
import { chatIsOpen, type FlowScene, type FlowVisitor } from './world.js';

type Flow = Pick<FlowScene, 'flowId' | 'doc'>;
const MESSAGE_COLUMNS = 'id, conversation_id, sender_type, body, created_at, metadata, seen_at';

/** A run's words are said in the language it began in, whatever the visitor reads in later. */
interface Voice { ask: FormAsk; words: Record<FlowWordKey, string>; texts: FlowTexts }
async function voiceOf(visitor: FormVisitor, flow: Flow, run: FlowRun): Promise<Voice> {
  const ask = await formAsk(visitor.config, visitor.req, visitor.workspaceId, run.language);
  return {
    ask, words: visitorFlowWords(run.language).words,
    texts: await flowTexts(visitor.config, ask.snap, visitor.workspaceId, flow, run.language),
  };
}
const linesOf = (flow: Flow, voice: Voice, run: FlowRun): FlowAnswerLine[] =>
  flowAnswerLines(flow.flowId, flow.doc, pathIn(voice.texts, saidPath(run)), voice.texts.text);

// ─── The conversation ─────────────────────────────────────────────────────

/** What a run's conversation is opened under: a message typed in the run at the same moment (POST /message) finds the same one. */
const threadKeyOf = (run: Pick<FlowRun, 'id'>): string => `flow:${run.id}`;

/**
 * The visitor's conversation the run goes on in: its own while it is live, the
 * one on screen, their live one, else a new one. Null when the month has none
 * left: it is asked here again, because the chat the hand-over was decided
 * with may have been closed since.
 */
async function conversationFor(visitor: FlowVisitor, voice: Voice, run: FlowRun, onScreen: string | null): Promise<string | null> {
  const { config, sb, workspaceId } = visitor;
  const by: ConversationVisitor = { config, supabase: sb, req: visitor.req, workspaceId, signedVisitorId: visitor.visitorId, ownSessionId: null };
  const find = async () => {
    const out = await findOpenConversation(by, { conversation_id: run.conversationId ?? onScreen, force_new_conversation: true });
    if (out.failed === true) throw new Error('conversation_read_failed');
    return out;
  };
  let found = await find();
  if (!found.convId && !(await checkMaxConversationsAllowance(config, workspaceId)).allowed) {
    // The month's last one may be theirs: the same act, sent twice.
    found = await find();
    if (!found.convId) return null;
  }
  let id = found.convId;
  let prechatDepartment: string | null = null;
  if (!id) {
    const made = await createOpenConversation(by, visitor.res, await contactForConversation(by), {
      threadKey: threadKeyOf(run), subject: cutText(voice.words.summary, 80), forceNew: true,
    });
    id = made.convId;
    // What they answered before they had a conversation belongs to this one.
    if (made.created) prechatDepartment = await linkPrechatAnswers(config, sb, { workspaceId, visitorId: visitor.visitorId, conversationId: id });
  } else if (found.withContact !== id) {
    await linkVisitorContact(sb, workspaceId, visitor.visitorId, id);
  }
  const { data, error } = await sb.from('conversations').select('assigned_to, metadata').eq('id', id).maybeSingle();
  if (error || !data) throw new Error(`reading a flow's conversation: ${error?.message ?? 'no row'}`);
  const department = run.departmentId ?? prechatDepartment;
  // Whoever has the conversation keeps it.
  if (department && !data.assigned_to && (data.metadata as { department_id?: unknown } | null)?.department_id !== department) {
    await patchConversationMetadata(config, id, { department_id: department }, workspaceId);
  }
  return id;
}

// ─── The summary ──────────────────────────────────────────────────────────

/** The one row that says what was chosen, as the run stands now; none before the first answer. Gives back its id. */
async function writeSummary(visitor: FormVisitor, flow: Flow, voice: Voice, run: FlowRun, conversationId: string): Promise<string | null> {
  const { config, sb, workspaceId } = visitor;
  const clientId = `flow:${run.id}`;
  let id: string | null = null;
  for (let now = run, attempt = 0; attempt < 3; attempt += 1) {
    const lines = linesOf(flow, voice, now);
    const body = flowSummaryBody(voice.words.summary, lines);
    if (!id) {
      const { data: there, error } = await sb.from('conversation_messages').select('id, body').eq('conversation_id', conversationId)
        .filter('metadata->>client_message_id', 'eq', clientId).maybeSingle();
      if (error) throw new Error(`reading a flow's summary: ${error.message}`);
      if (there && there.body === body) return there.id as string;
      id = (there?.id as string | undefined) ?? null;
    }
    if (id) {
      const { error } = await sb.from('conversation_messages').update({ body }).eq('id', id);
      if (error) throw new Error(`rewriting a flow's summary: ${error.message}`);
    } else {
      if (!lines.length) return null;
      const meta: FlowSummaryMeta = { kind: FLOW_SUMMARY_KIND, v: 1, run_id: run.id };
      const { data, error } = await sb.from('conversation_messages').insert({
        conversation_id: conversationId, sender_type: 'bot', body, metadata: { ...meta, client_message_id: clientId },
      }).select(MESSAGE_COLUMNS).single();
      // Written by a request at the same moment: this one's words go over it.
      if (error?.code === '23505') continue;
      if (!data) throw new Error(`writing a flow's summary: ${error?.message ?? 'no row'}`);
      id = data.id as string;
      publishConversationEvent(config, workspaceId, conversationId, buildMessageEnvelope(data as Parameters<typeof buildMessageEnvelope>[0])).catch(() => {});
    }
    // Moved on while this was being written: the newest answers stand.
    const newest = await readFlowRun(sb, workspaceId, run.visitorId, { id: run.id });
    if (!newest || newest.step === now.step) break;
    now = newest;
  }
  return id;
}

// ─── The hand-over ────────────────────────────────────────────────────────

/** What the visitor says to the team: what they picked last. Null when a form they sent has said it. */
function handedWords(flow: Flow, voice: Voice, run: FlowRun): string | null {
  const answered = answeredPath(run.path);
  const last = answered[answered.length - 1];
  const type = flowStep(flow.doc, run.node)?.type;
  if (last && 'submission' in last && (type === 'form' || type === 'handoff' || type === 'ai')) return null;
  return flowLastAnswer(linesOf(flow, voice, run), run.path) || voice.words.human;
}

async function handOver(visitor: FlowVisitor, flow: Flow, voice: Voice, run: FlowRun, conversationId: string): Promise<void> {
  const { config, sb, workspaceId, visitorId } = visitor;
  const body = handedWords(flow, voice, run);
  if (body) {
    const { data, error } = await sb.from('conversation_messages').insert({
      conversation_id: conversationId, sender_type: 'contact', body,
      metadata: {
        source: 'widget', visitor_id: visitorId, client_message_id: `flow:${run.id}:${run.step}`,
        ...(run.departmentId ? { department_id: run.departmentId } : {}),
        ...(voice.ask.language.uiLanguage ? { ui_language: voice.ask.language.uiLanguage } : {}),
      },
    }).select(MESSAGE_COLUMNS).single();
    if (data) {
      await deliverVisitorMessage(config, sb, {
        workspaceId, conversationId, row: data as StoredVisitorMessage, text: body, senderName: null,
        shownLocale: run.language, uiLanguage: voice.ask.language.uiLanguage, toTeam: true, logTag: 'widget-flow',
      });
      return;
    }
    if (error?.code !== '23505') throw new Error(`writing a flow's message: ${error?.message ?? 'no row'}`);
  }
  // Said before; the team may not have it yet. A chat it has is left as it is.
  await markNeedsHuman(config, { workspaceId, conversationId, reason: 'human_request' });
}

/** Writes what the run's last move left to write, if anything. Safe to call again. */
export async function settleFlowRun(scene: FlowScene, run: FlowRun, onScreen: string | null = null): Promise<FlowRun> {
  if (run.settledStep >= run.step || (run.outcome !== 'human' && !run.conversationId)) return run;
  // Its conversation was closed: nothing is written there any more. A hand-over or a message later says all of it in the next one.
  if (run.outcome !== 'human' && scene.endedChat && scene.endedChat === run.conversationId) return run;
  const { visitor } = scene;
  const voice = await voiceOf(visitor, scene, run);
  let now = run;
  if (run.outcome === 'human') {
    const placed = await inConversation(visitor, voice, run, onScreen);
    if (!placed) return unhandFlowRun(visitor.sb, run);
    now = placed;
  }
  const summaryMessageId = await writeSummary(visitor, scene, voice, now, now.conversationId!);
  if (run.outcome === 'human') await handOver(visitor, scene, voice, now, now.conversationId!);
  return noteFlowRun(visitor.sb, now, { summaryMessageId, settledStep: run.step });
}

/** The run with its conversation, kept with it at once: a retry goes on in the same one. Null when none can be opened. */
async function inConversation(visitor: FlowVisitor, voice: Voice, run: FlowRun, onScreen: string | null): Promise<FlowRun | null> {
  const id = await conversationFor(visitor, voice, run, onScreen);
  if (!id) return null;
  return id === run.conversationId ? run : noteFlowRun(visitor.sb, run, { conversationId: id, summaryMessageId: null });
}

// ─── A form step ──────────────────────────────────────────────────────────

/**
 * The answers of a form step: checked, then kept and said in the
 * conversation, which the team has from then on. A refusal moves nothing and
 * makes no conversation. The same answers sent again give the same row.
 * `full`: no conversation can be opened for them any more.
 */
export async function submitFlowForm(
  scene: FlowScene, run: FlowRun, formId: string, submit: SubmitBody, onScreen: string | null,
): Promise<{ run: FlowRun; submission: SubmissionRow } | { refused: Refusal } | { full: true }> {
  const { visitor } = scene;
  const { sb, workspaceId, visitorId } = visitor;
  const hash = submissionHash(formId, submit.answers);
  const existing = await readSubmission(sb, workspaceId, visitorId, { clientId: submit.client_submission_id });
  if (existing && (existing.request_hash !== hash || !existing.conversation_id)) return SUBMISSION_CHANGED;
  let prepared: PreparedForm;
  if (existing) {
    prepared = { ask: scene.ask, form: existing.form_id ? await readWidgetForm(sb, workspaceId, existing.form_id) : null, submit, hash, existing, answers: existing.answers };
  } else {
    const { form } = scene.forms.get(formId)!;
    const checked = await checkAnswers(visitor, scene.ask, form, submit);
    if ('refused' in checked) return checked;
    prepared = { ask: scene.ask, form, submit, hash, existing: null, answers: checked.answers };
  }
  const voice = await voiceOf(visitor, scene, run);
  const now = existing ? run : await inConversation(visitor, voice, run, onScreen);
  if (!now) return { full: true };
  const conversationId = existing?.conversation_id ?? now.conversationId!;
  const summaryMessageId = await writeSummary(visitor, scene, voice, now, conversationId);
  const kept = existing ?? await keepSubmission(visitor, prepared, { conversationId });
  if ('refused' in kept) return kept;
  const submission = kept.message_id ? kept : await finishFormAnswer(visitor, prepared, kept, true);
  // Its message may have been told by a request that ended before this.
  await markNeedsHuman(visitor.config, { workspaceId, conversationId, reason: 'human_request' });
  return { run: await noteFlowRun(sb, now, { conversationId, summaryMessageId }), submission };
}

// ─── A message written in the middle of a flow ────────────────────────────

export interface FlowOfMessage {
  /** The department chosen on the way. */
  departmentId: string | null;
  /** The message, or the ticket, is stored: the flow is over, in that conversation. */
  over(outcome: 'said' | 'offline' | 'ticket'): Promise<void>;
}

/** The key a conversation is opened under for a message written in a flow, so that a hand-over at the same moment makes no second one. Null: no run of theirs. */
export async function flowThreadKey(visitor: FormVisitor, runId: string | null | undefined): Promise<string | null> {
  if (!runId || !visitor.visitorId) return null;
  try {
    const run = await readFlowRun(visitor.sb, visitor.workspaceId, visitor.visitorId, { id: runId });
    return run ? threadKeyOf(run) : null;
  } catch (err) {
    console.warn('[widget-flow] a message without its flow:', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * The flow a visitor wrote their message in (`flow_run` of POST /message,
 * /offline-messages and /tickets): its summary goes before the message (after
 * a ticket, whose own is stored with it), and it ends with it. Only a run of
 * this visitor's that is going on and is not in another conversation still
 * (from one that was closed it comes along to this one); anything else is no
 * flow. Never throws: the message is what matters.
 */
export async function flowOfMessage(visitor: FormVisitor, runId: string | null | undefined, conversationId: string): Promise<FlowOfMessage | null> {
  if (!runId || !visitor.visitorId) return null;
  const { sb, workspaceId, visitorId } = visitor;
  const skipped = (err: unknown) => { console.warn('[widget-flow] a message without its flow:', err instanceof Error ? err.message : err); };
  try {
    const run = await readFlowRun(sb, workspaceId, visitorId, { id: runId });
    if (!run || run.status !== 'active') return null;
    if (run.conversationId && run.conversationId !== conversationId && await chatIsOpen(visitor, run.conversationId)) return null;
    const doc = await readFlowRevision(sb, workspaceId, run.flowId, run.revision);
    if (!doc) return null;
    const flow = { flowId: run.flowId, doc };
    const summaryMessageId = await writeSummary(visitor, flow, await voiceOf(visitor, flow, run), run, conversationId);
    return {
      departmentId: run.departmentId,
      async over(outcome) {
        try {
          const onAi = flowStep(doc, run.node)?.type === 'ai' && !run.outcome;
          const moved = await advanceFlowRun(sb, run, randomUUID(), null, {
            node: null, path: null, status: 'ended', outcome: outcome !== 'said' ? outcome : onAi ? 'ai' : 'message', departmentId: run.departmentId,
          });
          if (moved.result === 'advanced') await noteFlowRun(sb, moved.run, { conversationId, summaryMessageId, settledStep: moved.run.step });
        } catch (err) { skipped(err); }
      },
    };
  } catch (err) {
    skipped(err);
    return null;
  }
}
