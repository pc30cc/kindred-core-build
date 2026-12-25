/**
 * Email logs, contact channel badges/call history, workspace provider
 * settings, and workspace privacy-export storage override. Replaces direct
 * browser supabase.from() calls from useEmailLogs.ts / useContactChannels.ts /
 * useWorkspacePrivacyStorage.ts — all auth.uid()-RLS-gated, silently broken
 * today under first-party auth.
 *
 * Authorization mirrors the RLS policies being replaced:
 *  - email_logs SELECT: owner/admin only ("Admins can view email logs").
 *  - workspace_provider_settings: owner/admin only for ALL operations.
 *  - provider_configs (privacy_export_storage): owner/admin only, per the
 *    hook's own pre-existing comment.
 *  - conversations/call_sessions/call_recordings (channel badges + call
 *    history): plain member-level, matching the contacts/conversations
 *    precedent already established elsewhere in this migration.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { readRows } from '../lib/pagedRows.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { keepStoredRuntimeSecrets, redactRuntimeConfigValue } from '../lib/secretRedaction.js';
import { authorizeWorkspaceAccess } from '../lib/workspaceAuth.js';
import { checkWorkspaceProviderBaseUrl } from '../../shared/ai/endpointPolicy.js';
import {
  WORKSPACE_PRIVACY_STORAGE_PROVIDERS,
  workspacePrivacyStorageMissing,
  workspacePrivacyStorageRefusalForRaw,
} from '../services/privacy/storageResolver.js';
import { hydrateUserAvatars } from '../services/storage/urlResolver.js';
import { callWaitSeconds } from '../services/calls/callWait.js';
import { redactEmailLogRows } from '../services/email/redactLogMetadata.js';

export const workspaceIntegrationsRouter = Router();

function serverConfigOf(req): ServerConfig {
  return req.serverConfig as ServerConfig;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// ── Email logs ──────────────────────────────────────────────────────────
// Explicit columns, and `metadata` is redacted on the way out: older rows (and
// anything written before the insert-side redaction) may hold template data
// with raw reset/verify links, OTP codes or invite links.
const EMAIL_LOG_COLUMNS =
  'id, workspace_id, recipient_email, subject, status, provider_name, error_message, metadata, created_at, sent_at';

const emailLogsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: z.string().max(50).optional(),
});

workspaceIntegrationsRouter.get('/:workspaceId/email-logs', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = emailLogsQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true }))) return;
  const sb = getServiceClient(config);
  let query = sb
    .from('email_logs')
    .select(EMAIL_LOG_COLUMNS)
    .eq('workspace_id', req.params.workspaceId)
    .order('created_at', { ascending: false })
    .limit(parsed.data.limit);
  if (parsed.data.status) query = query.eq('status', parsed.data.status);
  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ logs: redactEmailLogRows(data) });
});

// ── Contact channel badges + call history ──────────────────────────────
const CALL_SESSION_COLUMNS =
  'id, context_id, call_type, direction, state, entry_source, duration_seconds, created_at, started_at, connected_at, ended_at, end_reason, assigned_agent_id, recording_enabled, recording_state, visitor_name, visitor_phone, visitor_email';

workspaceIntegrationsRouter.get('/:workspaceId/contact-channels', async (req, res) => {
  const config = serverConfigOf(req);
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId))) return;
  const sb = getServiceClient(config);

  // Every conversation with a contact, page by page (the data layer caps a
  // read at DATABASE_MAX_ROWS).
  const { data: convs, error } = await readRows<{ id: string; contact_id: string }>((from, to) => sb
    .from('conversations')
    .select('id, contact_id')
    .eq('workspace_id', req.params.workspaceId)
    .not('contact_id', 'is', null)
    .order('id', { ascending: true })
    .range(from, to));
  if (error) return res.status(500).json({ error: error.message });

  const convToContact = new Map<string, string>();
  const map: Record<string, { chat: boolean; call: boolean; calls: number; lastCallAt: string | null }> = {};
  for (const c of (convs ?? [])) {
    convToContact.set(c.id, c.contact_id);
    if (!map[c.contact_id]) map[c.contact_id] = { chat: false, call: false, calls: 0, lastCallAt: null };
  }

  const convIds = Array.from(convToContact.keys());
  const callConvIds = new Set<string>();
  if (convIds.length) {
    for (const part of chunk(convIds, 150)) {
      const { data: sessions, error: sessErr } = await sb
        .from('call_sessions')
        .select(CALL_SESSION_COLUMNS)
        .eq('workspace_id', req.params.workspaceId)
        .eq('context_type', 'conversation')
        .in('context_id', part)
        .order('created_at', { ascending: false });
      if (sessErr) return res.status(500).json({ error: sessErr.message });
      for (const s of (sessions ?? [])) {
        const contactId = convToContact.get(s.context_id);
        if (!contactId) continue;
        callConvIds.add(s.context_id);
        const entry = map[contactId];
        entry.call = true;
        entry.calls += 1;
        const at = s.created_at ?? null;
        if (at && (!entry.lastCallAt || at > entry.lastCallAt)) entry.lastCallAt = at;
      }
    }
  }

  for (const [convId, contactId] of convToContact) {
    if (!callConvIds.has(convId)) map[contactId].chat = true;
  }

  return res.json({ channels: map });
});

workspaceIntegrationsRouter.get('/:workspaceId/contacts/:contactId/calls', async (req, res) => {
  const config = serverConfigOf(req);
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId))) return;
  const sb = getServiceClient(config);
  const { workspaceId, contactId } = req.params;

  // Tenant check via the contact's own workspace_id — same load-then-
  // authorize pattern used throughout contacts.ts / conversations.ts.
  const { data: contact } = await sb
    .from('contacts')
    .select('id')
    .eq('id', contactId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!contact) return res.status(404).json({ error: 'Contact not found' });

  const { data: convs, error } = await sb.from('conversations').select('id').eq('contact_id', contactId);
  if (error) return res.status(500).json({ error: error.message });
  const convIds = ((convs ?? [])).map((c) => c.id);
  if (!convIds.length) return res.json({ calls: [] });

  const sessions = [];
  for (const part of chunk(convIds, 150)) {
    const { data, error: sessErr } = await sb
      .from('call_sessions')
      .select(CALL_SESSION_COLUMNS)
      .eq('workspace_id', workspaceId)
      .eq('context_type', 'conversation')
      .in('context_id', part)
      .order('created_at', { ascending: false });
    if (sessErr) return res.status(500).json({ error: sessErr.message });
    sessions.push(...((data ?? [])));
  }
  if (!sessions.length) return res.json({ calls: [] });

  const agentIds = Array.from(new Set(sessions.map((s) => s.assigned_agent_id).filter(Boolean))) as string[];
  const profiles: Record<string, { full_name: string | null; email: string; avatar_url: string | null }> = {};
  if (agentIds.length) {
    const { data: profs } = await sb.from('profiles').select('id, full_name, email, avatar_storage_key').in('id', agentIds);
    // Avatars are derived from the stored key for the current provider.
    for (const p of await hydrateUserAvatars(config, profs ?? [])) {
      profiles[p.id] = { full_name: p.full_name, email: p.email, avatar_url: p.avatar_url };
    }
  }

  const recordings: Record<string, { duration_seconds?: number | null; size_bytes?: number | null }> = {};
  for (const part of chunk(sessions.map((s) => s.id), 150)) {
    const { data: recs } = await sb
      .from('call_recordings')
      .select('call_session_id, duration_seconds, size_bytes, created_at')
      .in('call_session_id', part);
    for (const r of (recs ?? [])) recordings[r.call_session_id] = r;
  }

  const calls = sessions.map((s) => {
    const p = s.assigned_agent_id ? profiles[s.assigned_agent_id] : null;
    const rec = recordings[s.id] ?? null;
    return {
      id: s.id,
      call_type: s.call_type,
      direction: s.direction,
      state: s.state,
      entry_source: s.entry_source ?? null,
      duration_seconds: s.duration_seconds ?? null,
      wait_seconds: callWaitSeconds(s),
      created_at: s.created_at,
      ended_at: s.ended_at ?? null,
      end_reason: s.end_reason ?? null,
      agent_name: p ? p.full_name || p.email : null,
      agent_avatar: p?.avatar_url ?? null,
      recording_state: s.recording_state ?? null,
      recording_available: !!rec,
      recording_duration: rec?.duration_seconds ?? null,
      recording_size_bytes: rec?.size_bytes ?? null,
      conversation_id: s.context_id ?? null,
    };
  });
  return res.json({ calls });
});

// ── Workspace email templates (owner/admin ALL, per RLS) ───────────────
workspaceIntegrationsRouter.get('/:workspaceId/email-templates', async (req, res) => {
  const config = serverConfigOf(req);
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true }))) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('email_templates')
    .select('*')
    .eq('workspace_id', req.params.workspaceId)
    .order('slug');
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ templates: data });
});

// ── Workspace provider settings ────────────────────────────────────────
/**
 * A provider row as the browser may see it: every field but `secrets`, which
 * becomes `secretSet` (which secret names are stored, never their values).
 * The secrets never leave the server again (docs/design/2026-12-16-ai-models.md
 * §2.12): the PUT merges a blank secret with the stored one itself.
 */
export function redactProviderSetting(row: Record<string, unknown>): Record<string, unknown> {
  const { secrets, ...rest } = row;
  const secretSet: Record<string, boolean> = {};
  if (secrets && typeof secrets === 'object' && !Array.isArray(secrets)) {
    for (const [name, value] of Object.entries(secrets as Record<string, unknown>)) {
      if (value !== null && value !== undefined && value !== '') secretSet[name] = true;
    }
  }
  return { ...rest, secretSet };
}

workspaceIntegrationsRouter.get('/:workspaceId/providers', async (req, res) => {
  const config = serverConfigOf(req);
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true }))) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_provider_settings')
    .select('*')
    .eq('workspace_id', req.params.workspaceId)
    .order('provider_type');
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ settings: ((data ?? []) as Array<Record<string, unknown>>).map(redactProviderSetting) });
});

/**
 * `email` is deliberately NOT in this enum.
 *
 * Email transport is platform infrastructure: one provider, configured by a
 * platform admin in Super Admin → Providers → Communication → Email and stored
 * in `app_runtime_config.default_email_provider`. A workspace admin holds
 * `manage` on their own workspace, which is not the same authority, and a
 * workspace-scoped email provider would have let them redirect the platform's
 * own password resets, verification codes and invitations through their
 * account.
 *
 * Removing the card from Settings → Providers was not enough on its own —
 * this route is reachable directly. A zod enum rejects the value outright
 * (400) rather than stripping it, so a client that still sends
 * `provider_type: 'email'` is told no instead of silently writing nothing.
 */
const upsertProviderSchema = z.object({
  // `webhook` is refused: no event is ever sent to a workspace's own address.
  // GET and DELETE still serve a row saved before.
  provider_type: z.enum(['ai']),
  provider_name: z.string().min(1).max(100),
  enabled: z.boolean(),
  config: z.record(z.string(), z.unknown()),
  secrets: z.record(z.string(), z.unknown()),
});

/**
 * SSRF guard on write for a workspace AI endpoint (`base_url` / `endpoint`):
 * https to a public host only, unless the operator allow-listed the host in
 * AI_PROVIDER_PRIVATE_HOSTS. The AI Runtime enforces the same policy again at
 * connect time (with DNS pinning) — this just rejects a bad value up front.
 */
async function invalidAiEndpoint(cfg: Record<string, unknown>): Promise<string | null> {
  for (const key of ['base_url', 'endpoint']) {
    const value = cfg[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') return key;
    if (!value.trim()) continue;
    const check = await checkWorkspaceProviderBaseUrl(value.trim());
    if (!check.ok) return key;
  }
  return null;
}

workspaceIntegrationsRouter.put('/:workspaceId/providers', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = upsertProviderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true }))) return;
  if (parsed.data.provider_type === 'ai') {
    const badKey = await invalidAiEndpoint(parsed.data.config);
    if (badKey) {
      return res.status(400).json({
        error: 'invalid_base_url',
        message: `${badKey} must be an https URL on a public host`,
      });
    }
  }
  const sb = getServiceClient(config);
  // The browser no longer holds the stored secrets (the GET answers
  // secretSet only): a secret sent blank, or not sent, keeps the stored one;
  // null removes it.
  const { data: stored, error: storedError } = await sb
    .from('workspace_provider_settings')
    .select('secrets')
    .eq('workspace_id', req.params.workspaceId)
    .eq('provider_type', parsed.data.provider_type)
    .maybeSingle();
  if (storedError) return res.status(500).json({ error: storedError.message });
  const secrets: Record<string, unknown> = { ...(((stored as { secrets?: Record<string, unknown> } | null)?.secrets) ?? {}) };
  for (const [name, value] of Object.entries(parsed.data.secrets)) {
    if (value === null) delete secrets[name];
    else if (value !== undefined && value !== '') secrets[name] = value;
  }
  const { data, error } = await sb
    .from('workspace_provider_settings')
    .upsert(
      { workspace_id: req.params.workspaceId, ...parsed.data, secrets },
      { onConflict: 'workspace_id,provider_type' },
    )
    .select()
    .single();
  if (error) return res.status(500).json({ error: error.message });
  // provider_type 'call' is the widget's call-channel overrides.
  publishCacheInvalidation([`widget:${req.params.workspaceId}`]);
  return res.json({ setting: redactProviderSetting((data ?? {}) as Record<string, unknown>) });
});

// DELETE stays open to every provider_type on purpose: it can only remove a
// row, and removing a legacy workspace email provider left over from before
// this rule is precisely what it should still be able to do.
workspaceIntegrationsRouter.delete('/:workspaceId/providers/:providerType', async (req, res) => {
  const config = serverConfigOf(req);
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true }))) return;
  const sb = getServiceClient(config);
  const { error } = await sb
    .from('workspace_provider_settings')
    .delete()
    .eq('workspace_id', req.params.workspaceId)
    .eq('provider_type', req.params.providerType);
  if (error) return res.status(500).json({ error: error.message });
  publishCacheInvalidation([`widget:${req.params.workspaceId}`]);
  return res.json({ success: true });
});

// ── Workspace privacy-export storage override ──────────────────────────
const PRIVACY_STORAGE_TYPE = 'privacy_export_storage';

type PrivacyStorageRow = { id: string; provider_name: string; config: Record<string, unknown> | null };

/**
 * The storage as the browser may see it: its keys stay on the server, and
 * `secretSet` says which ones are saved (as redactProviderSetting above).
 * `missing` names what it still lacks: with any, the platform's is in use.
 */
function redactPrivacyStorage(row: PrivacyStorageRow): Record<string, unknown> {
  const { value, secretKeysSet } = redactRuntimeConfigValue(row.config ?? {});
  return {
    ...row,
    config: value,
    secretSet: Object.fromEntries(secretKeysSet.map((name) => [name, true])),
    missing: workspacePrivacyStorageMissing(row.provider_name, row.config ?? {}),
  };
}

workspaceIntegrationsRouter.get('/:workspaceId/privacy-storage', async (req, res) => {
  const config = serverConfigOf(req);
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true }))) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('provider_configs')
    .select('*')
    .eq('workspace_id', req.params.workspaceId)
    .eq('provider_type', PRIVACY_STORAGE_TYPE)
    .eq('is_active', true)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ storage: data ? redactPrivacyStorage(data as PrivacyStorageRow) : null });
});

// `local` is not offered to a workspace: it named a directory on the
// server's own disk (storageResolver.ts, WORKSPACE_PRIVACY_STORAGE_PROVIDERS).
const upsertPrivacyStorageSchema = z.object({
  provider_name: z.enum(WORKSPACE_PRIVACY_STORAGE_PROVIDERS),
  config: z.record(z.string(), z.unknown()),
});

workspaceIntegrationsRouter.put('/:workspaceId/privacy-storage', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = upsertPrivacyStorageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true }))) return;
  const sb = getServiceClient(config);
  const { data: active, error: activeError } = await sb
    .from('provider_configs')
    .select('id, provider_name, config')
    .eq('workspace_id', req.params.workspaceId)
    .eq('provider_type', PRIVACY_STORAGE_TYPE)
    .eq('is_active', true)
    .order('created_at', { ascending: false });
  if (activeError) return res.status(500).json({ error: activeError.message });
  const inUse = (active ?? []) as PrivacyStorageRow[];

  // The form never received the stored keys (the GET above): one sent blank
  // or left out keeps the stored one, while the provider stays the same.
  const next = { provider_name: parsed.data.provider_name, config: parsed.data.config };
  const { config: storageConfig } = keepStoredRuntimeSecrets(
    inUse[0] ? { provider_name: inUse[0].provider_name, config: inUse[0].config } : null,
    next,
  ) as typeof next;

  // The server uploads to and downloads from this storage itself, so its
  // address must be a public https host with a plain bucket and region
  // (SSRF): refused here, and again whenever the override is used.
  const refusal = await workspacePrivacyStorageRefusalForRaw(next.provider_name, storageConfig);
  if (refusal) {
    return res.status(400).json({
      error: 'invalid_storage_config',
      reason: refusal,
      message: 'The endpoint must be an https address on a public host, with a plain bucket name and region.',
    });
  }

  // Without what its provider needs it could hold no export: it is not made
  // the storage in use.
  const missing = workspacePrivacyStorageMissing(next.provider_name, storageConfig);
  if (missing.length) return res.status(400).json({ error: 'incomplete_storage_config', missing });

  // The new choice is written before the former one is turned off, so a save
  // that fails, or two at once, never leaves the workspace without a storage
  // of its own (its exports would go to the platform's). A provider has one
  // row per workspace: saved again, or taken up again, it is that row.
  const { data, error } = await sb
    .from('provider_configs')
    .upsert(
      {
        workspace_id: req.params.workspaceId,
        provider_type: PRIVACY_STORAGE_TYPE,
        provider_name: next.provider_name,
        is_active: true,
        config: storageConfig,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id,provider_type,provider_name' },
    )
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: error.message });
  const former = inUse.filter((row) => row.provider_name !== next.provider_name).map((row) => row.id);
  if (former.length) {
    const { error: formerError } = await sb
      .from('provider_configs')
      .update({ is_active: false })
      .eq('workspace_id', req.params.workspaceId)
      .in('id', former);
    if (formerError) return res.status(500).json({ error: formerError.message });
  }
  publishCacheInvalidation([`widget:${req.params.workspaceId}`]);
  return res.json({ storage: redactPrivacyStorage(data as PrivacyStorageRow) });
});

workspaceIntegrationsRouter.delete('/:workspaceId/privacy-storage', async (req, res) => {
  const config = serverConfigOf(req);
  if (!(await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true }))) return;
  const sb = getServiceClient(config);
  const { error } = await sb
    .from('provider_configs')
    .delete()
    .eq('workspace_id', req.params.workspaceId)
    .eq('provider_type', PRIVACY_STORAGE_TYPE);
  if (error) return res.status(500).json({ error: error.message });
  publishCacheInvalidation([`widget:${req.params.workspaceId}`]);
  return res.json({ success: true });
});
