/**
 * Contacts API — canonical TS-first create / import chokepoint.
 *
 * Flow:
 *   1. Identity = first-party session cookie (server/lib/workspaceAuth.ts).
 *   2. Verify the user is a workspace member via `is_workspace_member`.
 *   3. Compose entitlements + enforce `max_contacts` through the
 *      existing TypeScript stack (`requireLimit` / `checkEntitlementFromDB`
 *      + `usageFnForLimit('max_contacts')`). No SQL-side composer.
 *   4. Insert via the service-role client.
 *
 * Bulk import is all-or-nothing on the limit: if the post-insert count
 * would exceed the effective limit, the entire batch is rejected with a
 * structured 403 and zero rows are inserted. People the workspace already
 * has (the same email or phone) are left out first and only reported.
 *
 * Update / delete / tags / notes are intentionally NOT exposed here —
 * they remain direct PostgREST operations and are out of scope for
 * this enforcement boundary.
 */

import { Router } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import {
  enforceMaxContactsCreate,
  assertContactsBatchFits,
  insertContactsWithinLimit,
} from '../services/billing/contactsLimit.js';
import { clearEntitlementCache } from '../middleware/featureGating.js';
import { checkEntitlementFromDB, enforceModule } from '../middleware/featureGating.js';
import { isUnreadableEntitlementReason } from '../services/billing/entitlementParse.js';
import {
  resolveIpVisibilityPolicy,
  resolveContactNetworkProfile,
} from '../services/visitors/networkProfile.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { INBOX_NOT_ALLOWED, mayUseInbox } from '../lib/inboxAccess.js';
import { readRows } from '../lib/pagedRows.js';
import { FLOW_SUMMARY_KIND } from '../../shared/widgetFlows.js';
import type { Edition } from '../../shared/edition.js';
import { CONTACT_EMAIL, CONTACT_ROW_LIMITS, isContactPhone } from '../../shared/contactRow.js';
import {
  editedPhone,
  phoneHeldInOtherSpelling,
  storedEmail,
  storedPhone,
  withoutKnownContacts,
} from '../services/contactIdentifiers.js';
import { getPlatformEditionOrNull } from '../services/platformRegion.js';
import {
  IDENTIFIER_COLUMNS,
  isContactIdentityConflict,
  metadataWithoutRemoved,
  type IdentifierColumn,
} from '../services/widget/claimedIdentity.js';
import { hydrateContactAvatars, hydrateUserAvatars } from '../services/storage/urlResolver.js';
import { operatorLocale } from '../services/operatorLocale.js';
import { missingFileFields, operatorErasedText, withOperatorSystemBody } from '../services/operatorSystemText.js';
import {
  contactLockedBody,
  contactRowForPanel,
  forgetContactLocks,
  isContactLocked,
  isConversationLocked,
  resolveContactChatLocks,
  type ContactLockRow,
} from '../services/contactChatLocks.js';
import { contactForPanel, withoutStoredIp } from '../services/billing/locks/redact.js';
import { countContacts, parseContactsPage, readContactsPage } from '../services/contactPages.js';

export const contactsRouter = Router();

/** The part of a contact's metadata the team edits: its company. Everything else there is the widget's, a channel's or a store's. */
const TEAM_METADATA_KEYS = ['company', 'org', 'organization'] as const;

/**
 * The metadata to store when the team saves a contact: what the row holds NOW,
 * with only the company taken from what was sent (none in it: the field was
 * emptied). The page sends the whole metadata it read earlier, and the widget
 * or a store may have written there since. An e-mail or phone the team
 * `emptied` leaves the metadata with its field. `metadata: null` when nothing
 * changes.
 */
async function metadataWithTeamPart(
  sb: ReturnType<typeof getServiceClient>,
  contactId: string,
  sent: Record<string, unknown> | undefined,
  emptied: readonly IdentifierColumn[],
): Promise<{ metadata: Record<string, unknown> | null; error: { message: string } | null }> {
  const { data, error } = await sb.from('contacts').select('email, phone, metadata').eq('id', contactId).single();
  if (error || !data) return { metadata: null, error: error ?? { message: 'not_found' } };
  const row = data as { email: string | null; phone: string | null; metadata: Record<string, unknown> | null };
  const stored = row.metadata ?? {};
  let next = { ...stored };
  let changed = false;
  for (const key of sent ? TEAM_METADATA_KEYS : []) {
    const value = typeof sent[key] === 'string' ? sent[key].trim() : '';
    if (value) next[key] = value;
    else delete next[key];
    changed ||= stored[key] !== next[key];
  }
  for (const column of emptied) {
    if (!row[column]) continue; // it was empty already
    next = metadataWithoutRemoved(row, next, column);
    changed = true;
  }
  return { metadata: changed ? next : null, error: null };
}

/** The tag/note features a batch of new contacts needs. */
function contactExtrasFeatures(rows: Array<{ tags?: string[] | null; notes?: string | null }>): string[] {
  const features: string[] = [];
  if (rows.some((r) => (r.tags?.length ?? 0) > 0)) features.push('contact_tags');
  if (rows.some((r) => !!r.notes?.trim())) features.push('contact_notes');
  return features;
}

/**
 * The contacts directory is the `contacts` plan module, and its finer actions
 * are plan features — import, edit, tags, notes, bulk — the same keys the app
 * shows or hides its controls by. Writes the 403/503 and returns false when
 * the caller must stop. Deleting a single contact is deliberately not
 * plan-gated: an erasure request must always be possible.
 */
async function contactsPlanAllows(
  req: Parameters<typeof enforceModule>[0],
  res: Parameters<typeof enforceModule>[1],
  config: ServerConfig,
  workspaceId: string,
  features: string[] = [],
): Promise<boolean> {
  if (!(await enforceModule(req, res, workspaceId, 'contacts'))) return false;
  for (const feature of features) {
    const gate = await checkEntitlementFromDB(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, feature, {
      selfHostBillingUnlimited: config.selfHostBillingUnlimited === true,
    });
    if (isUnreadableEntitlementReason(gate.reason)) {
      res.status(503).json({ error: 'entitlement_status_unavailable', feature, retryable: true });
      return false;
    }
    if (!gate.allowed) {
      res.status(403).json({ error: 'feature_not_entitled', feature, reason: gate.reason ?? 'not_entitled' });
      return false;
    }
  }
  return true;
}

/**
 * A contact row as this router handles it: the columns it reads by name,
 * plus whatever else `select('*')` returned and is passed straight through.
 */
type ContactRow = Record<string, unknown> & {
  id: string;
  workspace_id: string;
  phone?: string | null;
  avatar_url?: string | null;
  avatar_storage_key?: string | null;
};

const phoneField = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim() || null : v),
  z.string().max(CONTACT_ROW_LIMITS.phone).nullable().optional(),
);
const PHONE_REFUSED = 'Invalid phone';

/**
 * NO MEDIA URL IS WRITABLE HERE.
 *
 * `avatar_url` used to be part of this schema, which let a workspace caller
 * persist an arbitrary `https://…` into `contacts.avatar_url`. That is the
 * model this platform does not have: a contact avatar WebYar keeps must
 * enter through an ingest path (bytes -> WebYar storage -> canonical key in
 * `contacts.avatar_storage_key`), and its link is derived at read time. A
 * manually typed URL cannot follow a provider promotion, cannot be deleted
 * with the workspace, and is not ours to serve.
 *
 * `.strict()` so the removal is visible: a client still sending
 * `avatar_url` gets a 400 naming the field, not a silent drop.
 *
 * Email and phone are stored in one spelling (services/contactIdentifiers.ts;
 * the phone's needs the edition, so the routes write it); a blank one is none.
 * The limits are the import's too (shared/contactRow.ts).
 */
const contactSchema = z.object({
  email: z.preprocess(
    (v) => (typeof v === 'string' ? storedEmail(v) : v),
    z.string().regex(CONTACT_EMAIL, 'Invalid email').max(CONTACT_ROW_LIMITS.email).nullable().optional(),
  ),
  name: z.string().max(CONTACT_ROW_LIMITS.name).nullable().optional(),
  phone: phoneField.refine((v) => !v || isContactPhone(v), PHONE_REFUSED),
  tags: boundedArray(z.string().max(CONTACT_ROW_LIMITS.tag), CONTACT_ROW_LIMITS.tags).optional(),
  notes: z.string().max(CONTACT_ROW_LIMITS.notes).nullable().optional(),
  metadata: z.record(z.unknown()).optional(),
}).strict();

const createSchema = contactSchema.extend({
  workspace_id: z.string().uuid(),
});

const bulkSchema = z.object({
  workspace_id: z.string().uuid(),
  contacts: boundedArray(contactSchema, CONTACT_ROW_LIMITS.rows, 1),
});

async function authorizeWorkspaceMember(
  req,
  res,
  _config: ServerConfig,
  workspaceId: string,
  opts: { write?: boolean } = {},
): Promise<{ userId: string; role: string | null } | null> {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, opts);
  if (!auth) return null;
  // Workspace role drives the raw-IP decision (see networkProfile.ts).
  return { userId: auth.userId, role: auth.role };
}

/**
 * Neither avatar column is set here: a contact created through the API has
 * no avatar until an ingest path stores one and writes its key.
 */
function normalizeContactRow(c: z.infer<typeof contactSchema>, workspaceId: string, edition: Edition | null) {
  return {
    workspace_id: workspaceId,
    email: c.email ?? null,
    name: c.name ?? null,
    phone: c.phone ? storedPhone(c.phone, edition) : null,
    tags: c.tags ?? [],
    notes: c.notes ?? null,
    metadata: c.metadata ?? {},
  };
}

const PHONE_TAKEN = { error: 'contact_exists', field: 'phone' };

/**
 * 409 when the write was refused because another contact of the workspace has
 * this email or phone. True when the caller must stop.
 */
function refuseTakenIdentity(res, error: unknown): boolean {
  if (!isContactIdentityConflict(error)) return false;
  const field = String((error as { message?: string }).message).includes('_email_') ? 'email' : 'phone';
  res.status(409).json({ error: 'contact_exists', field });
  return true;
}

contactsRouter.post('/', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid payload',
        details: parsed.error.flatten().fieldErrors,
        // `fieldErrors` is empty for an unrecognized key (a field this
        // schema deliberately dropped, such as the old `avatar_url`), so
        // the raw issues are surfaced too — a stale client must be told
        // WHICH key was refused, not just that something was.
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const auth = await authorizeWorkspaceMember(req, res, config, parsed.data.workspace_id, { write: true });
    if (!auth) return;

    // Plan gate: manual contact creation must be entitled, and so must any
    // tags or notes it carries.
    if (!(await contactsPlanAllows(req, res, config, parsed.data.workspace_id, [
      'contact_create',
      ...contactExtrasFeatures([parsed.data]),
    ]))) return;

    // Canonical TS limit check, evaluated on the workspace authorized above.
    const ok = await enforceMaxContactsCreate(req, res, parsed.data.workspace_id);
    if (!ok) return;

    const sb = getServiceClient(config);
    const edition = await getPlatformEditionOrNull(config);
    const row = normalizeContactRow(parsed.data, parsed.data.workspace_id, edition);
    if (await phoneHeldInOtherSpelling(sb, parsed.data.workspace_id, row.phone, edition)) {
      return res.status(409).json(PHONE_TAKEN);
    }
    const made = await insertContactsWithinLimit<ContactRow>(req, res, sb, parsed.data.workspace_id, [row], 'single');
    if (!made) return;
    if (refuseTakenIdentity(res, made.error)) return;
    if (made.error) {
      return res.status(500).json({ error: made.error.message });
    }
    const data = made.row;
    // Invalidate cached entitlement so a subsequent at-cap check sees the
    // new occupancy on the next request (cache TTL is 60s otherwise).
    clearEntitlementCache(parsed.data.workspace_id);
    await hydrateContactAvatars(config, parsed.data.workspace_id, data ? [data] : []);
    return res.json({ ok: true, contact: withoutStoredIp(data) });
  } catch (err) {
    console.error('[contacts/create] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

contactsRouter.post('/bulk', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = bulkSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid payload',
        details: parsed.error.flatten().fieldErrors,
        // `fieldErrors` is empty for an unrecognized key (a field this
        // schema deliberately dropped, such as the old `avatar_url`), so
        // the raw issues are surfaced too — a stale client must be told
        // WHICH key was refused, not just that something was.
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const auth = await authorizeWorkspaceMember(req, res, config, parsed.data.workspace_id, { write: true });
    if (!auth) return;
    if (!(await contactsPlanAllows(req, res, config, parsed.data.workspace_id, [
      'contact_import',
      ...contactExtrasFeatures(parsed.data.contacts),
    ]))) return;

    const workspaceId = parsed.data.workspace_id;
    const edition = await getPlatformEditionOrNull(config);
    const rows = parsed.data.contacts.map((c) => normalizeContactRow(c, workspaceId, edition));
    const sb = getServiceClient(config);
    // One statement: a person who is already a contact would refuse the whole
    // file. A second round only when a contact was added in between.
    let inserted = 0;
    for (let round = 1; ; round++) {
      const { fresh, error: readError } = await withoutKnownContacts(sb, workspaceId, rows, edition);
      if (readError) return res.status(500).json({ error: readError.message || 'read_failed', inserted: 0 });

      // All-or-nothing pre-check, on the contacts the import would add.
      if (!(await assertContactsBatchFits(req, res, workspaceId, fresh.length))) return;
      if (fresh.length === 0) break;

      const made = await insertContactsWithinLimit(req, res, sb, workspaceId, fresh, 'bulk');
      if (!made) return;
      if (made.error && round < 3 && isContactIdentityConflict(made.error)) continue;
      if (refuseTakenIdentity(res, made.error)) return;
      if (made.error) return res.status(500).json({ error: made.error.message, inserted: 0 });
      inserted = made.count;
      break;
    }
    clearEntitlementCache(workspaceId);
    return res.json({ ok: true, inserted, skipped_duplicates: rows.length - inserted });
  } catch (err) {
    console.error('[contacts/bulk] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════
// GET / — list contacts for a workspace.
// GET /:id, GET /:id/conversations, PATCH /:id, DELETE /:id, POST /bulk-delete
//
// Replace the direct supabase.from('contacts'/'conversations'/
// 'conversation_messages'/'profiles') reads/writes in src/hooks/useContacts.ts,
// which relied on RLS scoped to auth.uid() (silently empty/no-op without a
// Supabase Auth session) and — for update/delete — accepted a bare contact
// id with NO workspace check of any kind (a service-role write reachable
// from any authenticated caller for any contact id, regardless of tenant).
//
// Every id-based route below loads the row FIRST and authorizes against
// ITS OWN workspace_id (mirroring the existing GET /:id/ip pattern just
// below) rather than trusting a client-supplied workspace_id — a caller
// can't launder access to a foreign contact by pairing its id with a
// workspace_id they legitimately belong to.
// ═══════════════════════════════════════════════

contactsRouter.get('/', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const workspaceId = String(req.query.workspace_id || '');
    if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
    const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
    if (!auth) return;
    if (!(await contactsPlanAllows(req, res, config, workspaceId))) return;

    const sb = getServiceClient(config);
    // `?limit=`: one page of it, for a list that reads on as it is scrolled.
    const asked = parseContactsPage(req.query);
    if (asked === 'invalid') return res.status(400).json({ error: 'invalid_page' });
    if (asked) {
      const [page, locks, counts] = await Promise.all([
        readContactsPage(sb, workspaceId, asked),
        resolveContactChatLocks(config, workspaceId),
        // With the first page only: the ones after it change no total.
        asked.before || asked.q ? null : countContacts(sb, workspaceId),
      ]);
      if (page.error) return res.status(500).json({ error: page.error.message });
      const contacts = page.rows
        .map((row) => contactRowForPanel(locks, row))
        // A locked contact says nothing of itself, not even that it matched.
        .filter((c) => !c.locked || (asked.shelf === 'all' && !asked.q));
      await hydrateContactAvatars(config, workspaceId, contacts.filter((c) => !c.locked));
      return res.json({ contacts, next: page.next, ...(counts ? { counts } : {}) });
    }
    // Every contact, paged: one read stops at DATABASE_MAX_ROWS (1000)
    // without a word, and the page's total ("N contacts") is this list's length.
    const [{ data, error }, locks] = await Promise.all([
      readRows<ContactRow>((from, to) => sb
        .from('contacts')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)),
      resolveContactChatLocks(config, workspaceId),
    ]);
    if (error) return res.status(500).json({ error: error.message });
    // Plan locks (phase 4): every row carries `locked`; a locked contact is
    // redacted here, so its details never reach the browser. The list keeps
    // its order and its count.
    const contacts = (data || []).map((row) => contactRowForPanel(locks, row));
    // Our own avatars are derived from their keys for the workspace's
    // current provider; externally supplied ones pass straight through.
    await hydrateContactAvatars(config, workspaceId, contacts.filter((c) => !c.locked));
    return res.json({ contacts });
  } catch (err) {
    console.error('[contacts list] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

/** Loads a contact and authorizes the caller against its OWN workspace_id. Sends the response and returns null on any failure. */
async function loadAndAuthorizeContact(
  req,
  res,
  config: ServerConfig,
  sb: ReturnType<typeof getServiceClient>,
  contactId: string,
  opts: { manage?: boolean; write?: boolean } = {},
): Promise<{ contact: ContactRow; userId: string | null; inbox: boolean } | null> {
  const { data: contact } = await sb.from('contacts').select('*').eq('id', contactId).maybeSingle();
  if (!contact) {
    res.status(404).json({ error: 'not_found' });
    return null;
  }
  const auth = await authorizeWorkspaceAccess(req, res, contact.workspace_id, opts);
  if (!auth) return null;
  return { contact, userId: auth.userId ?? null, inbox: mayUseInbox(auth) };
}

/**
 * Plan lock (phase 4): a contact over the plan's max_contacts cannot be
 * opened, edited or looked up; deleting it stays allowed. Writes the 403 and
 * returns true when the caller must stop. Fail open.
 */
async function refuseLockedContact(res, config: ServerConfig, contact: ContactLockRow & { workspace_id: string }): Promise<boolean> {
  const locks = await resolveContactChatLocks(config, contact.workspace_id);
  if (!isContactLocked(locks, contact)) return false;
  res.status(403).json(contactLockedBody(locks));
  return true;
}

contactsRouter.get('/:id', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);
    const loaded = await loadAndAuthorizeContact(req, res, config, sb, req.params.id);
    if (!loaded) return;
    if (!(await contactsPlanAllows(req, res, config, loaded.contact.workspace_id))) return;
    if (await refuseLockedContact(res, config, loaded.contact)) return;
    await hydrateContactAvatars(config, loaded.contact.workspace_id, [loaded.contact]);
    return res.json({ contact: contactForPanel(loaded.contact, false) });
  } catch (err) {
    console.error('[contacts get] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

contactsRouter.get('/:id/conversations', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);
    const loaded = await loadAndAuthorizeContact(req, res, config, sb, req.params.id);
    if (!loaded) return;
    // A contact's conversations and their last messages are the Inbox's:
    // staff without one (shared/chatRoles.ts) are refused here as on every
    // /api/conversations route.
    if (!loaded.inbox) return res.status(403).json(INBOX_NOT_ALLOWED);
    if (!(await contactsPlanAllows(req, res, config, loaded.contact.workspace_id))) return;
    if (await refuseLockedContact(res, config, loaded.contact)) return;
    const locks = await resolveContactChatLocks(config, loaded.contact.workspace_id);

    const { data: convData, error: convErr } = await sb
      .from('conversations')
      .select('*')
      .eq('workspace_id', loaded.contact.workspace_id)
      .eq('contact_id', req.params.id)
      .order('updated_at', { ascending: false });
    if (convErr) return res.status(500).json({ error: convErr.message });
    const convs = (convData ?? []);
    if (!convs.length) return res.json({ conversations: [] });

    // A chat older than the plan's retention is listed without its content.
    const lockedConv = new Set(convs.filter((c) => isConversationLocked(locks, c)).map((c) => c.id));
    const ids = convs.map((c) => c.id).filter((id) => !lockedConv.has(id));
    // Every message's sender, page by page: one read stops at
    // DATABASE_MAX_ROWS (1000) without a word, which gave a long history's
    // oldest message as its "last", the wrong operator and a capped count.
    // The bodies are read below for the last message of each only.
    type ThreadRow = { id: string; conversation_id: string; sender_type: string; sender_id: string | null; created_at: string; kind?: string | null };
    const [senders, readerLocale] = await Promise.all([
      ids.length === 0 ? { data: [] as ThreadRow[], error: null } : readRows<ThreadRow>((from, to) => sb
        .from('conversation_messages')
        .select('id, conversation_id, sender_type, sender_id, created_at, kind:metadata->>kind')
        .in('conversation_id', ids)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)),
      // A system preview's body is written in this operator's language.
      operatorLocale(config, loaded.userId),
    ]);
    if (senders.error) return res.status(500).json({ error: senders.error.message || 'read_failed' });
    const lastIdOf = new Map<string, string>();
    for (const m of senders.data) lastIdOf.set(m.conversation_id, m.id);
    const lastIds = [...lastIdOf.values()];
    const { data: lastRows, error: lastErr } = lastIds.length === 0 ? { data: [], error: null } : await sb
      .from('conversation_messages')
      .select('id, conversation_id, sender_type, sender_id, body, created_at, metadata')
      .in('id', lastIds);
    if (lastErr) return res.status(500).json({ error: lastErr.message });
    const lastById = new Map((lastRows ?? []).map((m) => [m.id as string, m]));
    const msgs = senders.data;

    const operatorIds = new Set<string>();
    for (const c of convs) if (c.assigned_to) operatorIds.add(c.assigned_to);
    for (const m of (msgs ?? [])) {
      if (m.sender_type === 'agent' && m.sender_id) operatorIds.add(m.sender_id);
    }

    const profiles: Record<string, { full_name: string | null; email: string; avatar_url: string | null }> = {};
    if (operatorIds.size) {
      const { data: profs } = await sb
        .from('profiles')
        .select('id, full_name, email, avatar_storage_key')
        .in('id', Array.from(operatorIds));
      for (const p of await hydrateUserAvatars(config, profs ?? [])) {
        profiles[p.id] = { full_name: p.full_name, email: p.email, avatar_url: p.avatar_url };
      }
    }

    const result = convs.map((c) => {
      if (lockedConv.has(c.id)) {
        return {
          ...c,
          subject: null,
          locked_by_retention: true,
          handled_by_ai: false,
          handled_by_operator: false,
          operator_name: null,
          operator_avatar: null,
          last_message_body: null,
          last_message_meta: null,
          message_count: 0,
        };
      }
      const mine = ((msgs ?? [])).filter((m) => m.conversation_id === c.id);
      // (What they chose in a guided flow is a 'bot' row nobody said.)
      const hasAi = mine.some((m) => m.sender_type === 'ai' || (m.sender_type === 'bot' && m.kind !== FLOW_SUMMARY_KIND));
      const agentMsgs = mine.filter((m) => m.sender_type === 'agent' && m.sender_id);
      const lastAgentId = agentMsgs.length ? agentMsgs[agentMsgs.length - 1].sender_id : null;
      const operatorId = lastAgentId || c.assigned_to || null;
      const operator = operatorId ? profiles[operatorId] ?? null : null;
      const last = mine.length ? lastById.get(mine[mine.length - 1].id) ?? null : null;
      // Stored in English: written in the reader's language for a client
      // that prints the body, the stand-in names nulled in the metadata.
      const lastMessage = last
        ? { ...withOperatorSystemBody(last, readerLocale), ...missingFileFields(last, readerLocale) }
        : null;
      return {
        ...c,
        handled_by_ai: hasAi,
        handled_by_operator: !!operator,
        operator_name: operator ? operator.full_name || operator.email : null,
        operator_avatar: operator?.avatar_url ?? null,
        last_message_body: lastMessage?.body ?? null,
        // System notices are stored in English and frozen at insert time, so
        // the preview has to rebuild the sentence from metadata — see
        // shared/systemMessageText.ts.
        last_message_meta:
          lastMessage?.sender_type === 'system' ? (lastMessage.metadata ?? null) : null,
        // The visitor's message was erased: the page says so in its own language.
        ...(last && operatorErasedText(last, readerLocale) !== null ? { last_message_erased: true } : {}),
        // The last message is nothing but files that did not come: a client
        // that words them itself does so in place of the body.
        ...(lastMessage?.body_is_notice ? { last_message_missing_files: lastMessage.missing_files } : {}),
        message_count: mine.length,
        locked_by_retention: false,
      };
    });
    return res.json({ conversations: result });
  } catch (err) {
    console.error('[contacts conversations] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

/** The phone is checked beside the row's own (below): the panel sends every field, touched or not. */
const updateContactSchema = contactSchema.extend({ phone: phoneField }).partial();

contactsRouter.patch('/:id', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = updateContactSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid payload',
        details: parsed.error.flatten().fieldErrors,
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const sb = getServiceClient(config);
    const loaded = await loadAndAuthorizeContact(req, res, config, sb, req.params.id, { write: true });
    if (!loaded) return;
    // Editing is a plan feature; so are the tags and notes it may carry.
    const features = ['contact_edit'];
    if ('tags' in parsed.data) features.push('contact_tags');
    if ('notes' in parsed.data) features.push('contact_notes');
    if (!(await contactsPlanAllows(req, res, config, loaded.contact.workspace_id, features))) return;
    if (await refuseLockedContact(res, config, loaded.contact)) return;

    const { metadata: sentMetadata, phone: sentPhone, ...others } = parsed.data;
    const fields: Omit<typeof parsed.data, 'metadata'> = others;
    if (sentPhone !== undefined) {
      const edition = await getPlatformEditionOrNull(config);
      const phone = editedPhone(sentPhone, loaded.contact.phone ?? null, edition);
      if (phone && !isContactPhone(phone)) {
        return res.status(400).json({
          error: 'Invalid payload',
          details: { phone: [PHONE_REFUSED] },
          issues: [{ path: 'phone', message: PHONE_REFUSED }],
        });
      }
      if (await phoneHeldInOtherSpelling(sb, loaded.contact.workspace_id, phone, edition, req.params.id)) {
        return res.status(409).json(PHONE_TAKEN);
      }
      if (phone !== undefined) fields.phone = phone;
    }
    const emptied = IDENTIFIER_COLUMNS.filter((column) => column in fields && !fields[column]);
    const team = sentMetadata || emptied.length
      ? await metadataWithTeamPart(sb, req.params.id, sentMetadata, emptied)
      : { metadata: null, error: null };
    if (team.error) return res.status(500).json({ error: team.error.message });

    const { data, error } = await sb
      .from('contacts')
      // No avatar field can reach here — the schema has none (see
      // contactSchema). Both avatar columns are owned exclusively by the
      // ingest path.
      .update({ ...fields, ...(team.metadata ? { metadata: team.metadata } : {}), updated_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select()
      .single();
    if (refuseTakenIdentity(res, error)) return;
    if (error) return res.status(500).json({ error: error.message });
    await hydrateContactAvatars(config, loaded.contact.workspace_id, data ? [data] : []);
    return res.json({ ok: true, contact: withoutStoredIp(data) });
  } catch (err) {
    console.error('[contacts update] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

contactsRouter.delete('/:id', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);
    const loaded = await loadAndAuthorizeContact(req, res, config, sb, req.params.id, { write: true });
    if (!loaded) return;

    // Deleting stays open for a locked contact (an erasure request, or making
    // room under the plan's limit).
    const { error } = await sb.from('contacts').delete().eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });
    forgetContactLocks(loaded.contact.workspace_id);
    return res.json({ ok: true });
  } catch (err) {
    console.error('[contacts delete] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// POST /bulk-delete — every id must resolve to the SAME workspace, and the
// caller must be a member of it (matches the original "Members can delete
// contacts" RLS policy — bulk delete was never owner/admin-only). A batch
// mixing ids from more than one workspace (or containing an id the caller
// can't reach) is rejected in full — no partial deletes, and no "figure
// out which ids are foreign" signal handed back beyond a generic rejection.
const bulkDeleteSchema = z.object({ ids: boundedArray(z.string().uuid(), 1000, 1) });

contactsRouter.post('/bulk-delete', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_body' });
    const sb = getServiceClient(config);

    const { data: rows, error: loadErr } = await sb
      .from('contacts')
      .select('id, workspace_id')
      .in('id', parsed.data.ids);
    if (loadErr) return res.status(500).json({ error: loadErr.message });
    const found = (rows || []) as Array<{ id: string; workspace_id: string }>;
    if (found.length !== parsed.data.ids.length) {
      return res.status(400).json({ error: 'unknown_contact_id' });
    }
    const workspaceIds = new Set(found.map((r) => r.workspace_id));
    if (workspaceIds.size !== 1) {
      return res.status(400).json({ error: 'mixed_workspace_batch' });
    }
    const [workspaceId] = workspaceIds;
    const auth = await authorizeWorkspaceMember(req, res, config, workspaceId, { write: true });
    if (!auth) return;
    if (!(await contactsPlanAllows(req, res, config, workspaceId, ['bulk_contact_actions']))) return;

    const { error: delErr } = await sb.from('contacts').delete().in('id', parsed.data.ids);
    if (delErr) return res.status(500).json({ error: delErr.message });
    forgetContactLocks(workspaceId);
    return res.json({ deleted: parsed.data.ids.length });
  } catch (err) {
    console.error('[contacts bulk-delete] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════
// GET /:id/ip — Plan-gated visitor IP lookup for the contact detail page.
//
// The IP is never part of the regular contact payload — it's resolved on
// demand here so a workspace without the `contact_ip_visibility`
// entitlement never has it leave the server at all.
//
// This route owns NO policy of its own: it delegates to the canonical
// `resolveIpVisibilityPolicy` + `resolveContactNetworkProfile` in
// services/visitors/networkProfile.ts, so the three states are identical to
// Inbox / Visitors / Call Center:
//   • no entitlement                  → 403, nothing (not even masked)
//   • entitled, non-admin member      → masked value only
//   • entitled, owner/admin           → raw (when store_raw_ip persisted one)
// `store_raw_ip = false` means no raw IP was ever written, so even an owner
// only receives the masked / hash placeholder form.
// ═══════════════════════════════════════════════
contactsRouter.get('/:id/ip', async (req, res) => {
  try {
    const contactId = req.params.id;
    if (!contactId) return res.status(400).json({ error: 'missing_id' });
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);

    const { data: contact } = await sb
      .from('contacts')
      .select('id, workspace_id, created_at, is_spam, name, email, phone, metadata')
      .eq('id', contactId)
      .maybeSingle();
    if (!contact) return res.status(404).json({ error: 'not_found' });

    const auth = await authorizeWorkspaceMember(req, res, config, contact.workspace_id);
    if (!auth) return;
    if (await refuseLockedContact(res, config, contact)) return;

    const policy = await resolveIpVisibilityPolicy(config, contact.workspace_id, auth.role);
    if (!policy.entitled) {
      return res.status(403).json({ error: 'feature_not_entitled', feature: 'contact_ip_visibility' });
    }

    const profile = await resolveContactNetworkProfile(
      config,
      contact.workspace_id,
      contactId,
      policy,
    );
    if (!profile) return res.json({ ip: null, ip_view: null });
    return res.json({
      // Back-compat scalar: raw for admins, masked/placeholder for everyone
      // else — never the raw value for a non-admin member.
      ip: profile.ip.display || null,
      ip_view: profile.ip,
      visitor_session_id: profile.visitor_session_id,
    });
  } catch (err) {
    console.error('[contacts/ip] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});