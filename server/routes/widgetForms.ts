/**
 * The workspace's own widget forms and what visitors answered, for the panel
 * (plan key `advanced_forms`, migration 450; docs/visitor-widget/P3A.md §4.2).
 *
 *   GET    /api/widget-forms/:workspaceId               { available, forms }   any member
 *   POST   /api/widget-forms/:workspaceId               201 { form }           owner, admin
 *   PUT    /api/widget-forms/:workspaceId/:id           { form }               owner, admin; turning it off without the plan too
 *   DELETE /api/widget-forms/:workspaceId/:id           { ok }                 owner, admin; without the plan too
 *   GET    /api/widget-forms/:workspaceId/submissions   { submissions }        who may use the Inbox
 *
 * A save says which revision it changes, and never writes over another's. The
 * audit log names the form, never what it says or what was answered.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { selectInChunks } from '../lib/chunkedIn.js';
import { mayUseInbox } from '../lib/inboxAccess.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { recordAudit } from '../services/auditLog.js';
import {
  CONTACT_LOCK_COLUMNS, isContactLocked, isConversationLocked, resolveContactChatLocks, type ContactLockRow, type ConversationLockRow,
} from '../services/contactChatLocks.js';
import { resolveWidgetEntitlements } from '../services/widget/entitlements.js';
import { readWidgetForm } from '../services/widget/forms/ask.js';
import { planHasForms } from '../services/widget/forms/publicForms.js';
import { isFormsTableMissing, readWidgetForms, WIDGET_FORM_COLUMNS, widgetFormOf, type WidgetForm } from '../services/widget/forms/store.js';
import { SUBMISSION_COLUMNS, submissionOf, type SubmissionRow } from '../services/widget/forms/submissions.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import {
  ADVANCED_FORMS_KEY, cleanFormDocument, FORM_LIMITS, FORM_PLACEMENTS, FORMS_MIGRATION_REQUIRED, type FormDocument, type FormPlacement,
} from '../../shared/widgetForms.js';

export const widgetFormsRouter: Router = express.Router();

const PAGE = 50;
const uuid = z.string().uuid();
const name = z.string().transform((v) => v.replace(/\s+/g, ' ').trim()).refine((v) => v.length > 0 && [...v].length <= FORM_LIMITS.name);
const createBody = z.object({ placement: z.enum(FORM_PLACEMENTS), name, enabled: z.boolean().optional(), document: z.unknown() });
const updateBody = z.object({
  expected_revision: z.number().int().min(1).max(2_147_483_646), name: name.optional(), enabled: z.boolean().optional(), document: z.unknown().optional(),
});
const submissionsQuery = z.object({ conversation_id: uuid.optional(), contact_id: uuid.optional(), before: z.string().datetime({ offset: true }).optional() })
  .refine((q) => !!q.conversation_id !== !!q.contact_id);

const NOT_FOUND = { error: 'form_not_found' } as const;
const INVALID = { error: 'form_invalid', problem: 'invalid' } as const;

const view = (form: WidgetForm) => ({
  id: form.id, placement: form.placement, name: form.name, enabled: form.enabled, revision: form.revision, document: form.document,
});

/** A failure nobody caused. */
function failed(res: Response, err: unknown): void {
  console.error('[widget-forms] route failed:', err instanceof Error ? err.message : err);
  if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
}

/** The writer, once their role and the plan allow the write; else answered. */
async function writer(req: Request, res: Response, plan = true): Promise<{ config: ServerConfig; sb: ServiceClient; userId: string; workspaceId: string } | null> {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return null;
  const config = serverConfigOf(req);
  if (plan) {
    const entitlements = await resolveWidgetEntitlements(config, workspaceId);
    if (!planHasForms(entitlements)) {
      if (entitlements.degraded) res.status(503).json({ error: 'entitlements_unavailable', retryable: true });
      else res.status(403).json({ error: 'plan_upgrade_required', denied: [ADVANCED_FORMS_KEY] });
      return null;
    }
  }
  return { config, sb: getServiceClient(config), userId: auth.userId, workspaceId };
}

/** The document as it may be saved, or null once its problem is answered. */
function documentOf(res: Response, input: unknown, placement: FormPlacement): FormDocument | null {
  const cleaned = cleanFormDocument(input, placement);
  if (cleaned.ok) return cleaned.value;
  const { problem, field, at } = cleaned as Exclude<typeof cleaned, { ok: true }>;
  res.status(400).json({ error: 'form_invalid', problem, ...(field ? { field } : {}), ...(at ? { at } : {}) });
  return null;
}

/** The change says "off" and nothing else: accepted without the plan, as deleting is. */
const turnsOff = ({ enabled, name, document }: z.infer<typeof updateBody>): boolean => enabled === false && name === undefined && document === undefined;

type Writer = NonNullable<Awaited<ReturnType<typeof writer>>>;
/** The audit row, and the widgets that show the form. */
async function saved(by: Writer, action: string, form: WidgetForm, before: WidgetForm | null): Promise<void> {
  const facts = (f: WidgetForm | null) => f && { name: f.name, placement: f.placement, enabled: f.enabled, revision: f.revision };
  publishCacheInvalidation([`widget:${by.workspaceId}`]);
  await recordAudit(by.config, by.sb, {
    user_id: by.userId, workspace_id: by.workspaceId, entity_type: 'widget_form', entity_id: form.id, action: `widget_form.${action}`,
    old_value: facts(before), new_value: action === 'deleted' ? null : facts(form),
  });
}

widgetFormsRouter.get('/:workspaceId', async (req, res) => {
  const { workspaceId } = req.params;
  if (!(await authorizeWorkspaceAccess(req, res, workspaceId))) return;
  const config = serverConfigOf(req);
  try {
    const [entitlements, forms] = await Promise.all([resolveWidgetEntitlements(config, workspaceId), readWidgetForms(getServiceClient(config), workspaceId)]);
    // A plan that cannot be read right now is no plan without forms.
    if (entitlements.degraded && !planHasForms(entitlements)) return res.status(503).json({ error: 'entitlements_unavailable', retryable: true });
    res.json({ available: planHasForms(entitlements), forms: forms.map(view) });
  } catch (err) { failed(res, err); }
});

widgetFormsRouter.post('/:workspaceId', async (req, res) => {
  const by = await writer(req, res);
  if (!by) return;
  const parsed = createBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ...INVALID, ...(parsed.error.issues[0]?.path[0] === 'name' ? { at: 'name' } : {}) });
  const { placement, enabled } = parsed.data;
  const document = documentOf(res, parsed.data.document, placement);
  if (!document) return;
  const { sb, workspaceId } = by;
  try {
    if (placement === 'chat') {
      const { count, error } = await sb.from('widget_forms').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).eq('placement', 'chat');
      if (isFormsTableMissing(error)) return res.status(409).json(FORMS_MIGRATION_REQUIRED);
      if (error) throw new Error(`counting widget forms: ${error.message}`);
      if ((count ?? 0) >= FORM_LIMITS.chatForms) return res.status(409).json({ error: 'form_limit' });
    }
    const { data, error } = await sb.from('widget_forms').insert({
      workspace_id: workspaceId, placement, name: parsed.data.name, enabled: enabled ?? true, document, created_by: by.userId, updated_by: by.userId,
    }).select(WIDGET_FORM_COLUMNS).single();
    if (isFormsTableMissing(error)) return res.status(409).json(FORMS_MIGRATION_REQUIRED);
    if (error?.code === '23505') return res.status(409).json({ error: 'form_exists' });
    const form = data && widgetFormOf(data as Record<string, unknown>);
    if (!form) throw new Error(`creating a widget form: ${error?.message ?? 'no row'}`);
    await saved(by, 'created', form, null);
    res.status(201).json({ form: view(form) });
  } catch (err) { failed(res, err); }
});

widgetFormsRouter.put('/:workspaceId/:id', async (req, res) => {
  const parsed = updateBody.safeParse(req.body);
  const by = await writer(req, res, !(parsed.success && turnsOff(parsed.data)));
  if (!by) return;
  if (!uuid.safeParse(req.params.id).success) return res.status(404).json(NOT_FOUND);
  if (!parsed.success) return res.status(400).json({ ...INVALID, ...(parsed.error.issues[0]?.path[0] === 'name' ? { at: 'name' } : {}) });
  const { sb, workspaceId } = by;
  const change = parsed.data;
  try {
    const before = await readWidgetForm(sb, workspaceId, req.params.id);
    if (!before) return res.status(404).json(NOT_FOUND);
    let document: FormDocument | null = null;
    if (change.document !== undefined) {
      document = documentOf(res, change.document, before.placement);
      if (!document) return;
    }
    if (change.expected_revision !== before.revision) return res.status(409).json({ error: 'form_conflict', form: view(before) });
    // The revision is what an answer was given to: a new name or a switch leaves it.
    const reworded = !!document && JSON.stringify(document) !== JSON.stringify(before.document);
    const { data, error } = await sb.from('widget_forms').update({
      ...(change.name === undefined ? {} : { name: change.name }),
      ...(change.enabled === undefined ? {} : { enabled: change.enabled }),
      ...(reworded ? { document, revision: before.revision + 1 } : {}),
      updated_by: by.userId, updated_at: new Date().toISOString(),
    }).eq('workspace_id', workspaceId).eq('id', before.id).eq('revision', before.revision).select(WIDGET_FORM_COLUMNS).maybeSingle();
    if (error) throw new Error(`changing a widget form: ${error.message}`);
    const form = data && widgetFormOf(data as Record<string, unknown>);
    if (!form) {
      const now = await readWidgetForm(sb, workspaceId, before.id);
      return now ? res.status(409).json({ error: 'form_conflict', form: view(now) }) : res.status(404).json(NOT_FOUND);
    }
    await saved(by, 'updated', form, before);
    res.json({ form: view(form) });
  } catch (err) { failed(res, err); }
});

widgetFormsRouter.delete('/:workspaceId/:id', async (req, res) => {
  const by = await writer(req, res, false);
  if (!by) return;
  if (!uuid.safeParse(req.params.id).success) return res.status(404).json(NOT_FOUND);
  try {
    const { data, error } = await by.sb.from('widget_forms').delete().eq('workspace_id', by.workspaceId).eq('id', req.params.id).select(WIDGET_FORM_COLUMNS).maybeSingle();
    if (error && !isFormsTableMissing(error)) throw new Error(`deleting a widget form: ${error.message}`);
    const form = data && widgetFormOf(data as Record<string, unknown>);
    if (!form) return res.status(404).json(NOT_FOUND);
    await saved(by, 'deleted', form, form);
    res.json({ ok: true });
  } catch (err) { failed(res, err); }
});

// ─── What visitors answered ───────────────────────────────────────────────

/** The rows this member may read, or null: no such conversation or contact for them. */
async function readableSubmissions(
  config: ServerConfig, workspaceId: string, query: { conversation_id?: string; contact_id?: string; before?: string },
): Promise<SubmissionRow[] | null> {
  const sb = getServiceClient(config);
  const locks = await resolveContactChatLocks(config, workspaceId);
  if (query.conversation_id) {
    const { data, error } = await sb.from('conversations').select('id, created_at, updated_at').eq('workspace_id', workspaceId).eq('id', query.conversation_id).maybeSingle();
    if (error) throw new Error(`reading a conversation: ${error.message}`);
    if (!data || isConversationLocked(locks, data as ConversationLockRow)) return null;
  } else {
    const { data, error } = await sb.from('contacts').select(CONTACT_LOCK_COLUMNS).eq('workspace_id', workspaceId).eq('id', query.contact_id!).maybeSingle();
    if (error) throw new Error(`reading a contact: ${error.message}`);
    if (!data || isContactLocked(locks, data as unknown as ContactLockRow)) return null;
  }
  let rows = sb.from('widget_form_submissions').select(SUBMISSION_COLUMNS).eq('workspace_id', workspaceId);
  rows = query.conversation_id ? rows.eq('conversation_id', query.conversation_id) : rows.eq('contact_id', query.contact_id!);
  if (query.before) rows = rows.lt('created_at', query.before);
  const { data, error } = await rows.order('created_at', { ascending: false }).limit(PAGE);
  if (error) {
    if (isFormsTableMissing(error)) return [];
    throw new Error(`reading form submissions: ${error.message}`);
  }
  const submissions = (data ?? []).map(submissionOf);
  // A chat older than the plan's history is not read through its contact either.
  if (query.conversation_id || !locks.enabled || !locks.conversation?.cut) return submissions;
  const chats = await selectInChunks<ConversationLockRow & { id: string }>(
    [...new Set(submissions.flatMap((s) => s.conversation_id ?? []))],
    (ids) => sb.from('conversations').select('id, created_at, updated_at').eq('workspace_id', workspaceId).in('id', ids),
    'widget form submissions conversations',
  );
  const locked = new Set(chats.filter((chat) => isConversationLocked(locks, chat)).map((chat) => chat.id));
  return submissions.filter((s) => !s.conversation_id || !locked.has(s.conversation_id));
}

widgetFormsRouter.get('/:workspaceId/submissions', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  if (!mayUseInbox(auth)) return res.status(404).json({ error: 'not_found' });
  const parsed = submissionsQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  const config = serverConfigOf(req);
  try {
    const rows = await readableSubmissions(config, workspaceId, parsed.data);
    if (!rows) return res.status(404).json({ error: 'not_found' });
    const fileOf = (row: SubmissionRow) => row.answers.find((a) => a.type === 'attachment' && typeof a.value === 'string')?.value as string | undefined;
    const files = await selectInChunks<{ id: string; file_name: string; status: string }>(
      rows.flatMap((row) => fileOf(row) ?? []),
      (ids) => getServiceClient(config).from('conversation_attachments').select('id, file_name, status').eq('workspace_id', workspaceId).in('id', ids),
      'widget form submissions files',
    );
    res.json({
      submissions: rows.map((row) => {
        const file = files.find((f) => f.id === fileOf(row));
        return {
          id: row.id, form_id: row.form_id, form_name: row.form_name, placement: row.placement, answers: row.answers, language: row.language,
          revision: row.revision, conversation_id: row.conversation_id, message_id: row.message_id,
          ...(file ? { attachment: { id: file.id, file_name: file.file_name, status: file.status } } : {}),
          created_at: row.created_at, updated_at: row.updated_at,
        };
      }),
    });
  } catch (err) { failed(res, err); }
});
