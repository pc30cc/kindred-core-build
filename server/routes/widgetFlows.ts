/**
 * The workspace's guided flows and what visitors chose in them, for the panel
 * (plan key `visitor_flows`, migration 450b; docs/visitor-widget/P3B.md §4.2).
 *
 *   GET    /api/widget-flows/:workspaceId                { available, planned, limit, flows, questions? }
 *   POST   /api/widget-flows/:workspaceId                201 { flow }
 *   GET    /api/widget-flows/:workspaceId/runs           { runs }          who may use the Inbox
 *   GET    /api/widget-flows/:workspaceId/:id            { flow }
 *   PUT    /api/widget-flows/:workspaceId/:id            { flow }          the draft; visitors keep what is live
 *   DELETE /api/widget-flows/:workspaceId/:id            204               without the plan too
 *   POST   /api/widget-flows/:workspaceId/:id/publish    { flow }
 *   POST   /api/widget-flows/:workspaceId/:id/pause      { flow }          without the plan too
 *   POST   /api/widget-flows/:workspaceId/:id/resume     { flow }
 *   POST   /api/widget-flows/:workspaceId/:id/duplicate  201 { flow }
 *   GET    /api/widget-flows/:workspaceId/:id/revisions  { revisions }
 *   POST   /api/widget-flows/:workspaceId/:id/restore    { flow }          an old revision becomes the draft
 *   POST   /api/widget-flows/:workspaceId/:id/images     201 { key, url }
 *
 * All but /runs are the owner's and the admins'. A save says which draft it
 * changes, and never writes over another's. The audit log names the flow,
 * never what it says or what was chosen in it.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { selectInChunks } from '../lib/chunkedIn.js';
import { mayUseInbox } from '../lib/inboxAccess.js';
import { isMissingColumnError } from '../lib/missingColumn.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { recordAudit } from '../services/auditLog.js';
import { storageUploadAllowed } from '../services/billing/planStops.js';
import {
  CONTACT_LOCK_COLUMNS, isContactLocked, isConversationLocked, resolveContactChatLocks, type ContactLockRow, type ConversationLockRow,
} from '../services/contactChatLocks.js';
import { uploadForOwner } from '../services/storage/index.js';
import { widgetAssetKey } from '../services/storage/keys.js';
import { createStorageUrlResolver } from '../services/storage/urlResolver.js';
import { resolveWidgetEntitlements, type WidgetEntitlements } from '../services/widget/entitlements.js';
import { deletedFlowImage, deleteUnusedFlowImages, flowImageUrls } from '../services/widget/flows/images.js';
import { planHasFlows } from '../services/widget/flows/publicFlows.js';
import { flowReferences } from '../services/widget/flows/references.js';
import { FLOW_RUN_COLUMNS, flowRunOf, readFlowRevision, readFlowRevisions, readRevisionDocuments, saidPath, type FlowRun } from '../services/widget/flows/runs.js';
import { isFlowsTableMissing, readWidgetFlows, WIDGET_FLOW_COLUMNS, widgetFlowOf, type WidgetFlow } from '../services/widget/flows/store.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import { VISITOR_FLOWS_KEY } from '../../shared/visitorWidgetPlanKeys.js';
import {
  cleanFlowDocument, EMPTY_FLOW_DOCUMENT, flowAnswerLines, flowImageKeys, FLOW_LIMITS, FLOWS_MIGRATION_REQUIRED, validateFlow, type FlowDocument,
} from '../../shared/widgetFlows.js';
import { decodedImage, fabImageSchema } from './widgetSettings.js';

export const widgetFlowsRouter: Router = express.Router();

const RUNS = 20;
const REVISIONS = 50;
const uuid = z.string().uuid();
const version = z.number().int().min(1).max(2_147_483_646);
const name = z.string().transform((v) => v.replace(/\s+/g, ' ').trim()).refine((v) => v.length > 0 && [...v].length <= FLOW_LIMITS.name);
const createBody = z.object({ name, draft: z.unknown().optional() });
const updateBody = z.object({ expected_version: version, name: name.optional(), draft: z.unknown().optional() });
const publishBody = z.object({ expected_version: version });
const duplicateBody = z.object({ name });
const restoreBody = z.object({ revision: version, expected_version: version });
const runsQuery = z.object({ conversation_id: uuid.optional(), contact_id: uuid.optional() }).refine((q) => !!q.conversation_id !== !!q.contact_id);

const NOT_FOUND = { error: 'flow_not_found' } as const;
const INVALID = { error: 'invalid_request' } as const;

/** A failure nobody caused. */
function failed(res: Response, err: unknown): void {
  console.error('[widget-flows] route failed:', err instanceof Error ? err.message : err);
  if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
}

interface Editor { config: ServerConfig; sb: ServiceClient; userId: string; workspaceId: string; entitlements: WidgetEntitlements }

/**
 * The owner or admin asking; else answered. `write`: the plan must have the
 * flows, as every write but a pause and a delete does.
 */
async function editor(req: Request, res: Response, write: boolean): Promise<Editor | null> {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return null;
  const config = serverConfigOf(req);
  const entitlements = await resolveWidgetEntitlements(config, workspaceId);
  if (write && !planHasFlows(entitlements)) {
    if (entitlements.degraded) res.status(503).json({ error: 'entitlements_unavailable', retryable: true });
    else res.status(403).json({ error: 'plan_upgrade_required', denied: [VISITOR_FLOWS_KEY] });
    return null;
  }
  return { config, sb: getServiceClient(config), userId: auth.userId, workspaceId: workspaceId.toLowerCase(), entitlements };
}

async function readFlow({ sb, workspaceId }: Editor, id: string): Promise<WidgetFlow | null> {
  if (!uuid.safeParse(id).success) return null;
  const { data, error } = await sb.from('widget_flows').select(WIDGET_FLOW_COLUMNS).eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
  if (error && !isFlowsTableMissing(error)) throw new Error(`reading a widget flow: ${error.message}`);
  return data ? widgetFlowOf(data as Record<string, unknown>) : null;
}

const summary = (flow: WidgetFlow, live: FlowDocument | null | undefined) => ({
  id: flow.id, name: flow.name, status: flow.status, steps: flow.draft.steps.length, draft_version: flow.draftVersion, live_revision: flow.liveRevision,
  changed: !!live && JSON.stringify(live) !== JSON.stringify(flow.draft), updated_at: flow.updatedAt,
});

/** The flow with its draft, the pictures' addresses and what would keep it from visitors. */
async function detail(by: Editor, flow: WidgetFlow) {
  const [live, images, references] = await Promise.all([
    flow.liveRevision ? readFlowRevision(by.sb, by.workspaceId, flow.id, flow.liveRevision) : null,
    flowImageUrls(by.config, by.workspaceId, flow.draft),
    flowReferences(by.config, by.sb, by.workspaceId, flow.draft, by.entitlements),
  ]);
  return { ...summary(flow, live), draft: flow.draft, images, validation: validateFlow(flow.draft, references) };
}

/** `live`: visitors get something else from now on. */
async function told(by: Editor, action: string, flow: WidgetFlow, before: WidgetFlow | null, live = false): Promise<void> {
  const facts = (f: WidgetFlow | null) => f && { name: f.name, status: f.status, draft_version: f.draftVersion, live_revision: f.liveRevision };
  if (live) publishCacheInvalidation([`widget:${by.workspaceId}`]);
  await recordAudit(by.config, by.sb, {
    user_id: by.userId, workspace_id: by.workspaceId, entity_type: 'widget_flow', entity_id: flow.id, action: `widget_flow.${action}`,
    old_value: facts(before), new_value: action === 'deleted' ? null : facts(flow),
  });
}

/** The draft as it may be saved, or null once its problem is answered. `known`: the pictures that are there for certain. */
async function draftOf(res: Response, by: Editor, input: unknown, known: FlowDocument | null): Promise<FlowDocument | null> {
  const cleaned = cleanFlowDocument(input, by.workspaceId);
  if (cleaned.ok === false) {
    const { problem, step, at } = cleaned;
    res.status(400).json({ error: 'flow_invalid', problem, ...(step ? { step } : {}), ...(at ? { at } : {}) });
    return null;
  }
  const gone = await deletedFlowImage(by.config, by.workspaceId, cleaned.value, new Set(known ? flowImageKeys(known) : []));
  if (gone) {
    res.status(400).json({ error: 'flow_invalid', problem: 'image_deleted', ...gone });
    return null;
  }
  return cleaned.value;
}

/** Runs it on the flow the address names; without one, or on a failure, answers. */
async function withFlow(req: Request, res: Response, write: boolean, work: (by: Editor, flow: WidgetFlow) => Promise<unknown>): Promise<void> {
  const by = await editor(req, res, write);
  if (!by) return;
  try {
    const flow = await readFlow(by, req.params.id);
    if (flow) await work(by, flow);
    else res.status(404).json(NOT_FOUND);
  } catch (err) { failed(res, err); }
}

/** Another editor saved meanwhile: the flow as it is now, or that it is gone. */
async function conflict(res: Response, by: Editor, id: string): Promise<void> {
  const now = await readFlow(by, id);
  if (now) res.status(409).json({ error: 'flow_conflict', flow: await detail(by, now) });
  else res.status(404).json(NOT_FOUND);
}

/** The draft or the name written over the version the editor saw; null once a conflict was answered. */
async function writeDraft(res: Response, by: Editor, before: WidgetFlow, change: { name?: string; draft?: FlowDocument }): Promise<WidgetFlow | null> {
  const { data, error } = await by.sb.from('widget_flows').update({
    ...change, draft_version: before.draftVersion + 1, updated_by: by.userId, updated_at: new Date().toISOString(),
  }).eq('workspace_id', by.workspaceId).eq('id', before.id).eq('draft_version', before.draftVersion).select(WIDGET_FLOW_COLUMNS).maybeSingle();
  if (error) throw new Error(`changing a widget flow: ${error.message}`);
  const flow = data && widgetFlowOf(data as Record<string, unknown>);
  if (!flow) {
    await conflict(res, by, before.id);
    return null;
  }
  const kept = new Set(flowImageKeys(flow.draft));
  await deleteUnusedFlowImages(by.config, by.workspaceId, flowImageKeys(before.draft).filter((key) => !kept.has(key)));
  return flow;
}

/** A new draft; null once its refusal was answered. */
async function insertFlow(res: Response, by: Editor, flow: { name: string; draft: FlowDocument }): Promise<WidgetFlow | null> {
  const { sb, workspaceId, userId } = by;
  const { data: there, error: uncounted } = await sb.from('widget_flows').select('id').eq('workspace_id', workspaceId).limit(FLOW_LIMITS.flows);
  if (uncounted && !isFlowsTableMissing(uncounted)) throw new Error(`counting widget flows: ${uncounted.message}`);
  if ((there?.length ?? 0) >= FLOW_LIMITS.flows) {
    res.status(409).json({ error: 'flow_limit' });
    return null;
  }
  const { data, error } = await sb.from('widget_flows')
    .insert({ workspace_id: workspaceId, ...flow, created_by: userId, updated_by: userId }).select(WIDGET_FLOW_COLUMNS).single();
  if (isFlowsTableMissing(error)) {
    res.status(409).json(FLOWS_MIGRATION_REQUIRED);
    return null;
  }
  const made = data && widgetFlowOf(data as Record<string, unknown>);
  if (!made) throw new Error(`creating a widget flow: ${error?.message ?? 'no row'}`);
  return made;
}

/** Whether that document may go to visitors now; else answered. */
async function publishable(res: Response, by: Editor, doc: FlowDocument): Promise<boolean> {
  const { problems, warnings } = validateFlow(doc, await flowReferences(by.config, by.sb, by.workspaceId, doc, by.entitlements));
  if (problems.length) res.status(422).json({ error: 'flow_not_publishable', problems, warnings });
  return !problems.length;
}

// ─── The list, and what visitors chose ────────────────────────────────────

widgetFlowsRouter.get('/:workspaceId', async (req, res) => {
  const by = await editor(req, res, false);
  if (!by) return;
  const planned = planHasFlows(by.entitlements);
  // A plan that cannot be read right now is no plan without flows.
  if (by.entitlements.degraded && !planned) return res.status(503).json({ error: 'entitlements_unavailable', retryable: true });
  try {
    const flows = await readWidgetFlows(by.sb, by.workspaceId);
    const [lives, there, asked] = await Promise.all([
      readRevisionDocuments(by.sb, by.workspaceId, flows.flatMap((f) => (f.liveRevision ? [{ flowId: f.id, revision: f.liveRevision }] : []))),
      flows.length ? null : by.sb.from('widget_flows').select('id').eq('workspace_id', by.workspaceId).limit(1),
      // The questions of the AI's Q&A that start one (450c).
      by.sb.from('ai_agent_qna').select('flow_id, question').eq('workspace_id', by.workspaceId).not('flow_id', 'is', null).order('created_at').limit(200),
    ]);
    if (asked.error && !isMissingColumnError(asked.error)) throw new Error(`reading the questions that start a flow: ${asked.error.message}`);
    res.json({
      available: !isFlowsTableMissing(there?.error), planned, limit: FLOW_LIMITS.flows,
      flows: flows.map((flow) => summary(flow, lives.get(`${flow.id}:${flow.liveRevision}`))),
      ...(asked.data?.length ? { questions: asked.data } : {}),
    });
  } catch (err) { failed(res, err); }
});

/** The runs this member may read, or null: no such conversation or contact for them. */
async function readableRuns(config: ServerConfig, workspaceId: string, query: { conversation_id?: string; contact_id?: string }): Promise<FlowRun[] | null> {
  const sb = getServiceClient(config);
  const locks = await resolveContactChatLocks(config, workspaceId);
  const runsIn = async (ids: string[]): Promise<FlowRun[]> => {
    const { data, error } = await sb.from('widget_flow_runs').select(FLOW_RUN_COLUMNS).eq('workspace_id', workspaceId).in('conversation_id', ids)
      .order('updated_at', { ascending: false }).limit(RUNS);
    if (error && !isFlowsTableMissing(error)) throw new Error(`reading flow runs: ${error.message}`);
    return (data ?? []).map(flowRunOf);
  };
  if (query.conversation_id) {
    const { data, error } = await sb.from('conversations').select('id, created_at, updated_at').eq('workspace_id', workspaceId).eq('id', query.conversation_id).maybeSingle();
    if (error) throw new Error(`reading a conversation: ${error.message}`);
    return !data || isConversationLocked(locks, data as ConversationLockRow) ? null : runsIn([query.conversation_id]);
  }
  const { data, error } = await sb.from('contacts').select(CONTACT_LOCK_COLUMNS).eq('workspace_id', workspaceId).eq('id', query.contact_id!).maybeSingle();
  if (error) throw new Error(`reading a contact: ${error.message}`);
  if (!data || isContactLocked(locks, data as unknown as ContactLockRow)) return null;
  // Their newest chats: a run is found through its conversation, which is what says whose it is.
  const chats = await sb.from('conversations').select('id, created_at, updated_at').eq('workspace_id', workspaceId).eq('contact_id', query.contact_id!)
    .order('updated_at', { ascending: false }).limit(200);
  if (chats.error) throw new Error(`reading a contact's conversations: ${chats.error.message}`);
  const open = ((chats.data ?? []) as Array<ConversationLockRow & { id: string }>).filter((chat) => !isConversationLocked(locks, chat)).map((chat) => chat.id);
  const found: FlowRun[] = [];
  for (let i = 0; i < open.length; i += 50) found.push(...await runsIn(open.slice(i, i + 50)));
  return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RUNS);
}

widgetFlowsRouter.get('/:workspaceId/runs', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  if (!mayUseInbox(auth)) return res.status(404).json({ error: 'not_found' });
  const parsed = runsQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(INVALID);
  const config = serverConfigOf(req);
  try {
    const runs = await readableRuns(config, workspaceId, parsed.data);
    if (!runs) return res.status(404).json({ error: 'not_found' });
    const sb = getServiceClient(config);
    const [names, documents] = await Promise.all([
      selectInChunks<{ id: string; name: string }>([...new Set(runs.map((r) => r.flowId))],
        (ids) => sb.from('widget_flows').select('id, name').eq('workspace_id', workspaceId).in('id', ids), 'flow runs flows'),
      readRevisionDocuments(sb, workspaceId, runs),
    ]);
    res.json({
      runs: runs.map((run) => {
        const doc = documents.get(`${run.flowId}:${run.revision}`);
        return {
          id: run.id, conversation_id: run.conversationId, flow_name: names.find((f) => f.id === run.flowId)?.name ?? '', revision: run.revision,
          status: run.status, outcome: run.outcome, lines: doc ? flowAnswerLines(run.flowId, doc, saidPath(run)) : [], updated_at: run.updatedAt,
        };
      }),
    });
  } catch (err) { failed(res, err); }
});

// ─── One flow ─────────────────────────────────────────────────────────────

widgetFlowsRouter.post('/:workspaceId', async (req, res) => {
  const by = await editor(req, res, true);
  if (!by) return;
  const parsed = createBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(INVALID);
  try {
    const draft = parsed.data.draft === undefined ? { ...EMPTY_FLOW_DOCUMENT } : await draftOf(res, by, parsed.data.draft, null);
    const flow = draft && await insertFlow(res, by, { name: parsed.data.name, draft });
    if (!flow) return;
    await told(by, 'created', flow, null);
    res.status(201).json({ flow: await detail(by, flow) });
  } catch (err) { failed(res, err); }
});

widgetFlowsRouter.get('/:workspaceId/:id', (req, res) =>
  withFlow(req, res, false, async (by, flow) => res.json({ flow: await detail(by, flow) })));

widgetFlowsRouter.put('/:workspaceId/:id', (req, res) => withFlow(req, res, true, async (by, before) => {
  const parsed = updateBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(INVALID);
  const change = parsed.data;
  if (change.expected_version !== before.draftVersion) return conflict(res, by, before.id);
  const draft = change.draft === undefined ? undefined : await draftOf(res, by, change.draft, before.draft);
  if (draft === null) return;
  const flow = await writeDraft(res, by, before, { ...(change.name === undefined ? {} : { name: change.name }), ...(draft ? { draft } : {}) });
  if (!flow) return;
  await told(by, 'updated', flow, before);
  res.json({ flow: await detail(by, flow) });
}));

widgetFlowsRouter.delete('/:workspaceId/:id', (req, res) => withFlow(req, res, false, async (by, flow) => {
  const published = await readFlowRevisions(by.sb, by.workspaceId, flow.id);
  const { error } = await by.sb.from('widget_flows').delete().eq('workspace_id', by.workspaceId).eq('id', flow.id);
  if (error) throw new Error(`deleting a widget flow: ${error.message}`);
  await told(by, 'deleted', flow, flow, true);
  await deleteUnusedFlowImages(by.config, by.workspaceId, [flow.draft, ...published.map((r) => r.document)].flatMap(flowImageKeys));
  res.status(204).end();
}));

widgetFlowsRouter.post('/:workspaceId/:id/publish', (req, res) => withFlow(req, res, true, async (by, before) => {
  const parsed = publishBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(INVALID);
  if (parsed.data.expected_version !== before.draftVersion) return conflict(res, by, before.id);
  if (!(await publishable(res, by, before.draft))) return;
  const { data, error } = await by.sb.rpc('widget_flow_publish', {
    p_workspace_id: by.workspaceId, p_flow_id: before.id, p_expected_version: before.draftVersion, p_actor: by.userId,
  });
  const result = (data as { result?: string } | null)?.result;
  if (error || !result) throw new Error(`publishing a widget flow: ${error?.message ?? 'no answer'}`);
  const flow = result === 'published' ? await readFlow(by, before.id) : null;
  if (!flow) return conflict(res, by, before.id);
  await told(by, 'published', flow, before, true);
  res.json({ flow: await detail(by, flow) });
}));

/** Whether visitors may start it; the flow as it is then, which another editor may have changed or deleted. */
async function setStatus(res: Response, by: Editor, before: WidgetFlow, status: 'live' | 'paused', action: string): Promise<void> {
  // Said already, or a draft visitors never got.
  if (before.status === status || !before.liveRevision) {
    res.json({ flow: await detail(by, before) });
    return;
  }
  const { data, error } = await by.sb.from('widget_flows').update({ status, updated_by: by.userId, updated_at: new Date().toISOString() })
    .eq('workspace_id', by.workspaceId).eq('id', before.id).eq('live_revision', before.liveRevision).select(WIDGET_FLOW_COLUMNS).maybeSingle();
  if (error) throw new Error(`switching a widget flow: ${error.message}`);
  const flow = data && widgetFlowOf(data as Record<string, unknown>);
  // Published or deleted in between: what was checked is not what would go live.
  if (!flow) return conflict(res, by, before.id);
  await told(by, action, flow, before, true);
  res.json({ flow: await detail(by, flow) });
}

widgetFlowsRouter.post('/:workspaceId/:id/pause', (req, res) =>
  withFlow(req, res, false, (by, flow) => setStatus(res, by, flow, 'paused', 'paused')));

widgetFlowsRouter.post('/:workspaceId/:id/resume', (req, res) => withFlow(req, res, true, async (by, flow) => {
  const live = flow.liveRevision ? await readFlowRevision(by.sb, by.workspaceId, flow.id, flow.liveRevision) : null;
  if (!live) return res.status(404).json({ error: 'revision_not_found' });
  if (await publishable(res, by, live)) await setStatus(res, by, flow, 'live', 'resumed');
}));

widgetFlowsRouter.post('/:workspaceId/:id/duplicate', (req, res) => withFlow(req, res, true, async (by, source) => {
  const parsed = duplicateBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(INVALID);
  const flow = await insertFlow(res, by, { name: parsed.data.name, draft: source.draft });
  if (!flow) return;
  await told(by, 'duplicated', flow, null);
  res.status(201).json({ flow: await detail(by, flow) });
}));

widgetFlowsRouter.get('/:workspaceId/:id/revisions', (req, res) => withFlow(req, res, false, async (by, flow) => {
  const revisions = await readFlowRevisions(by.sb, by.workspaceId, flow.id, REVISIONS);
  const people = await selectInChunks<{ id: string; full_name: string | null }>(
    [...new Set(revisions.flatMap((r) => r.createdBy ?? []))],
    (ids) => by.sb.from('profiles').select('id, full_name').in('id', ids), 'flow revisions authors',
  );
  res.json({
    revisions: revisions.map((r) => ({
      revision: r.revision, created_at: r.createdAt, by: people.find((p) => p.id === r.createdBy)?.full_name || null,
      steps: r.document.steps.length, live: r.revision === flow.liveRevision,
    })),
  });
}));

widgetFlowsRouter.post('/:workspaceId/:id/restore', (req, res) => withFlow(req, res, true, async (by, before) => {
  const parsed = restoreBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(INVALID);
  if (parsed.data.expected_version !== before.draftVersion) return conflict(res, by, before.id);
  const draft = await readFlowRevision(by.sb, by.workspaceId, before.id, parsed.data.revision);
  if (!draft) return res.status(404).json({ error: 'revision_not_found' });
  const flow = await writeDraft(res, by, before, { draft });
  if (!flow) return;
  await told(by, 'restored', flow, before);
  res.json({ flow: await detail(by, flow) });
}));

/** A card's picture: the home cards' way, and like theirs it is the flow's once a save names its key. */
widgetFlowsRouter.post('/:workspaceId/:id/images', (req, res) => withFlow(req, res, true, async (by) => {
  const parsed = fabImageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(INVALID);
  const image = decodedImage(res, parsed.data, 'card', FLOW_LIMITS.imageBytes);
  if (!image || !(await storageUploadAllowed(by.config, by.workspaceId, res))) return;
  const key = widgetAssetKey({ workspaceId: by.workspaceId, category: 'flow', fileName: `card.${image.ext}` });
  const uploaded = await uploadForOwner(by.config, {
    owner: { kind: 'workspace', workspaceId: by.workspaceId }, fileKey: key, data: image.buffer, contentType: image.contentType,
  });
  if (!uploaded.success) return res.status(502).json({ error: 'upload_failed' });
  res.status(201).json({ key, url: await createStorageUrlResolver(by.config).workspace(by.workspaceId, key) });
}));
