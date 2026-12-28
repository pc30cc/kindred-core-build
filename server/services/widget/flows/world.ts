/**
 * A guided flow as it is for one visitor now (docs/visitor-widget/P3B.md §4):
 * what of its steps can be asked at this moment, and whether the team is there
 * to take the chat. Read from the database on every request, not from the
 * widget's cached config. Reading it writes nothing.
 */
import type { Response } from 'express';
import type { FormOption, PublicForm } from '../../../../shared/widgetForms.js';
import { flowFormIds, type FlowDocument, type FlowPlace, type FlowWorld } from '../../../../shared/widgetFlows.js';
import { ticketMode } from '../../../../shared/visitorTickets.js';
import { checkMaxConversationsAllowance } from '../../billing/conversationLimit.js';
import { resolveWidgetVisibleDepartments } from '../../calls/departments.js';
import { aiWillAnswer } from '../../chatRouting.js';
import { resolveAvailability } from '../availability.js';
import { formAsk, FORMS_UNREADABLE, formsPlan, readWidgetForm, type FormAsk } from '../forms/ask.js';
import type { WidgetForm } from '../forms/store.js';
import type { FormVisitor, Refusal } from '../forms/submissions.js';
import { findLiveTicket } from '../tickets/rows.js';
import { findLiveVisitorConversation, isLiveConversationStatus, resolveVisitorConversationScope } from '../visitorConversations.js';
import { justClosedForInactivity } from '../../idleCloseRace.js';
import type { FlowMove, FlowRun } from './runs.js';

export type FlowVisitor = FormVisitor & { visitorId: string; res: Response };

export interface FlowScene {
  visitor: FlowVisitor;
  flowId: string;
  doc: FlowDocument;
  /** The language the request reads in, and the snapshot it was decided by. */
  ask: FormAsk;
  world: FlowWorld;
  /** The forms that can be asked now, as this visitor is asked them. */
  forms: ReadonlyMap<string, { form: WidgetForm; shown: PublicForm }>;
  /** The run's own conversation, once it has ended: nobody goes on in it. */
  endedChat: string | null;
  /**
   * What the run becomes at that place: the team takes it, or a message is
   * left for them. `conversationId`: the one it has by then, if not the one
   * the scene was read with.
   */
  moveTo(place: FlowPlace, departmentId: string | null, conversationId?: string | null): Promise<FlowMove>;
}

interface HeldChat { id: string; assigned_to: string | null; metadata: Record<string, unknown> | null }

/** That conversation, while it can be written in: live, or closed for quiet a moment ago (the next message brings it back). */
async function openChat({ sb, workspaceId }: Pick<FlowVisitor, 'sb' | 'workspaceId'>, id: string): Promise<HeldChat | null> {
  const { data, error } = await sb.from('conversations').select('id, status, assigned_to, metadata').eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
  if (error) throw new Error(`reading a flow's conversation: ${error.message}`);
  return data && (isLiveConversationStatus(data.status) || justClosedForInactivity(data)) ? data as HeldChat : null;
}
/** Whether what is written now goes on in that conversation. */
export const chatIsOpen = async (visitor: Pick<FlowVisitor, 'sb' | 'workspaceId'>, id: string): Promise<boolean> => !!(await openChat(visitor, id));

/** The visitor's conversation a hand-over would go on in, or null. */
async function chatOf(visitor: FlowVisitor, run: FlowRun | null): Promise<HeldChat | null> {
  const { sb, workspaceId, visitorId } = visitor;
  const own = run?.conversationId ? await openChat(visitor, run.conversationId) : null;
  if (own) return own;
  const live = await findLiveVisitorConversation(sb, workspaceId, await resolveVisitorConversationScope(sb, workspaceId, visitorId));
  return live ? openChat(visitor, live.id) : null;
}

/** `run`: null while it is about to begin. Refused (503) while the plan of its forms cannot be read. Throws when anything else cannot. */
export async function flowScene(
  visitor: FlowVisitor, flow: { flowId: string; doc: FlowDocument }, run: FlowRun | null, locale: unknown,
): Promise<FlowScene | { refused: Refusal }> {
  const { config, sb, workspaceId } = visitor;
  const { doc } = flow;
  const has = (type: FlowDocument['steps'][number]['type']) => doc.steps.some((step) => step.type === type);
  const ask = await formAsk(config, visitor.req, workspaceId, locale);
  const plan = has('form') ? formsPlan(ask.snap) : 'off';
  if (plan === 'unreadable') return { refused: FORMS_UNREADABLE };

  const [departments, asked, chat] = await Promise.all([
    has('department') ? resolveWidgetVisibleDepartments(config, workspaceId, 'chat') : [],
    plan === 'on' ? Promise.all(flowFormIds(doc).map((id) => readWidgetForm(sb, workspaceId, id))) : [],
    chatOf(visitor, run),
  ]);
  let allowance: Promise<boolean> | null = null;
  // A conversation of theirs costs no other. A count that cannot be read is
  // as POST /message takes it: none is opened.
  const mayOpen = () => (allowance ??= chat ? Promise.resolve(true) : checkMaxConversationsAllowance(config, workspaceId).then((a) => a.allowed));
  const opens = has('form') || has('ai') ? await mayOpen() : false;

  const forms = new Map<string, { form: WidgetForm; shown: PublicForm }>();
  for (const form of opens ? asked : []) {
    if (!form?.enabled || form.placement !== 'chat') continue;
    const shown = await ask.show(form);
    if (shown.fields.length) forms.set(form.id, { form, shown });
  }
  const tickets = has('ticket') && ticketMode(ask.snap.entitlements?.features, ask.snap.settings) !== 'off' && !(await findLiveTicket(sb, workspaceId, await resolveVisitorConversationScope(sb, workspaceId, visitor.visitorId)));
  const aiAnswers = opens && has('ai') && !chat?.assigned_to && await aiWillAnswer(config, workspaceId, chat?.metadata ?? {});
  const offered: FormOption[] = departments.map((d) => ({ id: d.id, label: d.name }));

  return {
    visitor, flowId: flow.flowId, doc, ask, forms,
    endedChat: run?.conversationId && chat?.id !== run.conversationId ? run.conversationId : null,
    world: {
      departments: (step) => (step.departments.length ? offered.filter((d) => step.departments.includes(d.id)) : offered),
      formAsks: (id) => forms.has(id),
      aiAnswers,
      tickets,
    },
    async moveTo(place, departmentId, conversationId = run?.conversationId ?? null) {
      const at = { node: place.step, path: place.path, departmentId };
      if (place.leads === 'stay') return { ...at, status: 'active', outcome: null };
      if (place.leads === 'finished') return { ...at, status: 'ended', outcome: 'finished' };
      // The team has this conversation already (a form's answers): it stays there, whoever is in. One that has ended is nobody's.
      const handed = !!conversationId && (chat?.id === conversationId || await chatIsOpen(visitor, conversationId))
        || (await resolveAvailability(config, { workspaceId, locale: ask.language.id })).state === 'online' && await mayOpen();
      return handed ? { ...at, status: 'ended', outcome: 'human' } : { ...at, status: 'active', outcome: 'offline' };
    },
  };
}
