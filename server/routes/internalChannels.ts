/**
 * Core ↔ Channels internal API.
 *
 * Callers: the Channels Gateway (ingest) and the Channels Worker (process,
 * credential-free job context, delivery-result callbacks). Never reachable
 * from a browser: every route requires the shared `CORE_INTERNAL_SECRET` and
 * the router is mounted outside the public /api CORS surface.
 *
 * CORE OWNS EVERY CANONICAL WRITE. The worker calls these endpoints instead
 * of touching contacts / conversations / conversation_messages itself.
 */

import { createHash } from 'node:crypto';
import { Router, raw } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import {
  INTERNAL_SECRET_HEADER,
  internalSecretFingerprint,
  requireInternalService,
} from '../lib/internalAuth.js';
import { isRefusedForItsValues } from '../lib/refusedValues.js';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import {
  correctRoundedAccountId,
  getIntegrationById,
  getIntegrationByPublicId,
  updateIntegration,
} from '../services/channels/integrations.js';
import {
  applyConnectFailure,
  applyConnectSuccess,
  applyDiagnosticsResult,
  applyDisconnectResult,
  applyProfileSyncResult,
  applyWebhookRepairResult,
  connectPreflight,
  providerWebhookContract,
  TelegramConnectError,
} from '../services/channels/telegram/setup.js';
import {
  CORE_INTERNAL_SERVICE_NAME,
  INTERNAL_CHANNEL_ROUTES,
} from '../../shared/channels/internalRoutes.js';
import {
  completeOperation,
  getOperation,
  markOperationRunning,
  type ProviderOperation,
} from '../services/channels/operations.js';
import {
  persistContactAvatar,
  persistInboundAttachment,
  recordMediaOutcomes,
  type TelegramMediaOutcome,
} from '../services/channels/telegram/mediaIngest.js';
import { applyLookedUpName } from '../services/channels/contactName.js';
import { markAvatarChecked, markAvatarLookupFailed } from '../services/channels/telegram/avatarSync.js';
import { botJobType, enqueueChannelJob, enqueueNextPoll, queueMetrics } from '../services/channels/jobs.js';
import { BOT_PROVIDER_IDS } from '../../shared/channels/botProviders.js';
import { processInboundMessage } from '../services/channels/inboundProcessing.js';
import { normalizeTelegramUpdate } from '../services/channels/telegram/normalize.js';
import { whatsappToBotUpdates } from '../services/channels/whatsapp/toBotUpdate.js';
import { extractWhatsAppDeliveryStatuses } from '../services/channels/whatsapp/deliveryStatus.js';
import { applyProviderDeliveryStatuses } from '../services/channels/deliveryStatus.js';
import { instagramToBotUpdates } from '../services/channels/instagram/toBotUpdate.js';
import {
  isMetaSignedDialect,
  resolveMetaAppSecrets,
  verifyMetaSignature,
  warnUnverifiedMetaWebhook,
} from '../services/channels/metaSignature.js';
import { ownMetaWebhook, warnSkippedMetaAccount } from '../services/channels/metaAccount.js';
import { botProvider } from '../../shared/channels/botProviders.js';
import { handleTelegramCallbackQuery } from '../services/channels/telegram/runtime.js';
import { getPlatformAllowedLocales } from '../services/platformRegion.js';
import { publishOperatorEvent } from '../services/realtime/publish.js';
import { deleteFile, downloadFile, uploadFile } from '../services/storage/index.js';
import { emailAttachmentKey } from '../services/storage/keys.js';
import { notifyEmailMessage } from '../services/push/index.js';
import { scheduleYahooMailboxChanged } from '../services/email/yahooChangeNotifier.js';
import {
  composeAttachmentName,
  CONTENT_NOT_STORED,
  isComposeAttachmentKey,
  isOwnLegacyEmailAttachmentKey,
} from '../services/email/inbox.js';
import { checkStorageUpload, isProviderStopped } from '../services/billing/planStops.js';
import { cutText } from '../../shared/cutText.js';

export const internalChannelsRouter = Router();

/**
 * GET /auth-diagnostic — deliberately UNAUTHENTICATED, mounted before the
 * guard below.
 *
 * When the Gateway or Worker cannot authenticate, the 401 alone cannot tell
 * an operator whether the secret differs or a reverse proxy swallowed the
 * credential. This endpoint answers exactly that, and nothing else:
 *   - whether Core has a secret configured at all,
 *   - which credential headers actually survived the proxy hop,
 *   - whether the caller's NON-REVERSIBLE fingerprint matches Core's.
 *
 * No secret, and no part of one, is ever returned: the caller sends a
 * truncated salted SHA-256 and receives a boolean.
 */
internalChannelsRouter.get('/auth-diagnostic', (req: Request, res) => {
  const expected = serverConfigOf(req)?.coreInternalSecret;
  const presentedFingerprint =
    typeof req.query?.fingerprint === 'string' ? req.query.fingerprint.trim() : '';

  res.json({
    configured: !!expected,
    saw_authorization_header: typeof req.headers?.authorization === 'string',
    saw_internal_secret_header: typeof req.headers?.[INTERNAL_SECRET_HEADER] === 'string',
    fingerprint_matches: expected && presentedFingerprint
      ? internalSecretFingerprint(expected) === presentedFingerprint
      : null,
    // Proves which Core build answered, so a 404 on an existing route can be
    // attributed to a stale deployment rather than a code defect.
    service: CORE_INTERNAL_SERVICE_NAME,
    build: CORE_BUILD,
    routes: INTERNAL_CHANNEL_ROUTES,
  });

});

internalChannelsRouter.use((req, res, next) => {
  if (!requireInternalService(req, res)) return;
  next();
});


/**
 * POST /ingest — durable capture of a verified provider webhook.
 *
 * The Gateway has already verified the webhook secret; it has NO database
 * access, so Core resolves the integration, persists the raw envelope and
 * enqueues a job. Returns quickly so the provider is not kept waiting.
 *
 * A channel the workspace's plan no longer has is STOPPED, its settings and
 * integration kept (simple billing phase 4, D8): the update is acknowledged
 * with 200 `{ accepted: false, reason: 'plan_locked' }` and nothing is
 * created, so the provider does not retry it. Messages sent meanwhile are not
 * received. Only while billing locks are on; an unreadable plan stops nothing.
 */
const ingestSchema = z.object({
  provider: z.enum(BOT_PROVIDER_IDS),
  public_integration_id: z.string().min(10).max(128),
  update: z.record(z.unknown()),
  received_at: z.string().optional(),
  /**
   * Meta providers only: the exact webhook body bytes (base64) and the
   * `X-Hub-Signature-256` header, forwarded by the credential-free Gateway so
   * Core can verify the app-secret signature (see metaSignature.ts).
   */
  raw_body_b64: z.string().max(4_000_000).optional(),
  signature_256: z.string().max(256).nullable().optional(),
});

internalChannelsRouter.post('/ingest', async (req: Request, res) => {
  const parsed = ingestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const config = serverConfigOf(req);
    const integration = await getIntegrationByPublicId(config, parsed.data.public_integration_id);
    if (!integration) return res.status(404).json({ error: 'unknown_integration' });
    // The Gateway derives the expected webhook secret from the provider in the
    // URL path. An integration must only ever be reachable through its OWN
    // provider's path, otherwise a request for e.g. a WhatsApp integration
    // could be pushed through a laxer provider's authentication rules and
    // parsed with the wrong dialect. Answered exactly like an unknown id
    // (permanent, non-retryable, nothing disclosed).
    if (integration.provider !== parsed.data.provider) {
      console.warn(
        `[internal-channels] ingest rejected: integration ${integration.id} is ${integration.provider}, webhook path said ${parsed.data.provider}`,
      );
      return res.status(404).json({ error: 'unknown_integration' });
    }
    if (integration.status === 'disconnected') return res.status(410).json({ error: 'integration_disconnected' });

    const sb = getServiceClient(config);
    const dialect = botProvider(parsed.data.provider).dialect;

    // Meta webhooks: verify X-Hub-Signature-256 whenever an app secret is
    // configured for this integration (or platform-wide). Without one, the
    // legacy behaviour (public-id-only authenticity) is kept, with a warning.
    let body: Record<string, unknown> = parsed.data.update;
    if (isMetaSignedDialect(dialect)) {
      const secrets = await resolveMetaAppSecrets(config, integration);
      if (secrets.length) {
        const raw = parsed.data.raw_body_b64 != null ? Buffer.from(parsed.data.raw_body_b64, 'base64') : null;
        if (!raw || !verifyMetaSignature(raw, parsed.data.signature_256, secrets)) {
          console.warn(`[internal-channels] ${parsed.data.provider} webhook rejected: invalid X-Hub-Signature-256 (integration ${integration.id})`);
          return res.status(401).json({ error: 'invalid_signature' });
        }
        // Process exactly the bytes that were signed.
        try {
          const signed = JSON.parse(raw.toString('utf8'));
          if (!signed || typeof signed !== 'object' || Array.isArray(signed)) throw new Error('not an object');
          body = signed as Record<string, unknown>;
        } catch {
          return res.status(400).json({ error: 'invalid_payload' });
        }
      } else {
        warnUnverifiedMetaWebhook(integration.id, parsed.data.provider);
      }
    }

    if (await isProviderStopped(config, integration.workspace_id, parsed.data.provider)) {
      return res.status(200).json({ accepted: false, reason: 'plan_locked' });
    }

    // Every number of a Meta app posts to its one callback URL: only what is
    // addressed to the connected one is this channel's.
    if (isMetaSignedDialect(dialect)) {
      const own = ownMetaWebhook(dialect, body, integration.external_account_id);
      if (own.skipped) warnSkippedMetaAccount(integration.id, parsed.data.provider);
      body = own.body;
    }

    // Protocol translation happens ONCE, here: WhatsApp Cloud batches several
    // messages (plus non-conversational delivery statuses) into one webhook
    // body, so it expands into zero or more bot-shaped updates. Every other
    // provider already speaks the shared envelope.
    const updates =
      dialect === 'whatsapp-cloud'
        ? whatsappToBotUpdates(body)
        : dialect === 'instagram-graph'
          ? instagramToBotUpdates(body)
          : [body];


    // DELIVERY STATUSES take a separate, narrow path. They are outbound
    // receipts, not customer content: they must never enter the inbound job
    // pipeline (no conversation resume, no unread, no AI routing). Handled
    // inline because Core owns the write and no provider call is needed.
    let receiptsNotSaved: unknown = null;
    if (dialect === 'whatsapp-cloud') {
      const statuses = extractWhatsAppDeliveryStatuses(body);
      if (statuses.length) {
        await applyProviderDeliveryStatuses(config, {
          provider: parsed.data.provider,
          workspaceId: integration.workspace_id,
          integrationId: integration.id,
          statuses,
        }).catch((err: unknown) => { receiptsNotSaved = err ?? new Error('delivery receipts not saved'); });
      }
    }

    for (const update of updates) {
      await enqueueChannelJob(sb, {
        provider: parsed.data.provider,
        jobType: botJobType(parsed.data.provider, 'inbound_event'),
        workspaceId: integration.workspace_id,
        integrationId: integration.id,
        payload: {
          update,
          received_at: parsed.data.received_at ?? new Date().toISOString(),
        },
      });
    }

    // The customer's messages are safe by now. A receipt the database did not
    // take is not: answered with an error, Meta sends the body again. What was
    // saved is left as it is then (a known message, a repeated receipt).
    if (receiptsNotSaved) throw receiptsNotSaved;

    res.status(202).json({ status: 'queued' });

  } catch (err) {
    console.error('[internal-channels] ingest failed:', err);
    res.status(500).json({ error: 'ingest_failed' });
  }
});

/**
 * POST /process-inbound — the Worker asks Core to turn a queued provider
 * update into canonical business data. Core owns all writes.
 *
 * Updates of a channel the plan has stopped (queued before the stop, or
 * polled — X has no webhook) are acknowledged and dropped like at /ingest.
 */
const processSchema = z.object({
  provider: z.enum(BOT_PROVIDER_IDS),
  integration_id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  update: z.record(z.unknown()),
});

internalChannelsRouter.post('/process-inbound', async (req: Request, res) => {
  const parsed = processSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const config = serverConfigOf(req);

    if (await isProviderStopped(config, parsed.data.workspace_id, parsed.data.provider)) {
      return res.json({ status: 'plan_locked', accepted: false });
    }

    // Inline menu taps never become conversation messages: they are UI
    // navigation, handled and acknowledged here.
    if (parsed.data.update?.callback_query) {
      await handleTelegramCallbackQuery(config, {
        workspaceId: parsed.data.workspace_id,
        provider: parsed.data.provider,
        update: parsed.data.update,
      });
      return res.json({ status: 'menu_handled' });
    }

    const normalized = normalizeTelegramUpdate(parsed.data.update, {
      workspaceId: parsed.data.workspace_id,
      integrationId: parsed.data.integration_id,
      provider: parsed.data.provider,
      locale: (await getPlatformAllowedLocales(config).catch(() => []))[0],
    });
    if (!normalized) return res.json({ status: 'ignored' });

    const result = await processInboundMessage(config, normalized);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    console.error('[internal-channels] process failed:', message);
    res.status(500).json({ error: 'processing_failed', details: message });
  }
});

/**
 * POST /x/reschedule-poll — the ONLY way the X poll loop advances to its
 * next tick. X has no push webhook on accessible API tiers (see
 * `shared/channels/botProviders.ts`, `supportsPolling`), so the Worker polls
 * `GET /2/dm_events` itself, but — CORE OWNS EVERY CANONICAL WRITE, `channel_jobs`
 * included — it asks Core to enqueue the next tick rather than writing the
 * job row itself.
 */
const rescheduleXPollSchema = z.object({
  integration_id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  self_user_id: z.string().min(1).max(64),
  // Where the loop is: when the account was connected, and the newest message read.
  since: z.string().max(64).nullable().optional(),
  last_event_id: z.string().max(64).nullable().optional(),
  delay_ms: z.number().int().min(1_000).max(600_000).optional(),
});

internalChannelsRouter.post('/x/reschedule-poll', async (req: Request, res) => {
  const parsed = rescheduleXPollSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);
    // At most one waiting run per integration: a forked loop merges back.
    const { enqueued } = await enqueueNextPoll(sb, {
      provider: 'x',
      jobType: 'x_poll_dm_events',
      workspaceId: parsed.data.workspace_id,
      integrationId: parsed.data.integration_id,
      payload: {
        self_user_id: parsed.data.self_user_id,
        since: parsed.data.since ?? null,
        last_event_id: parsed.data.last_event_id ?? null,
      },
      availableAt: new Date(Date.now() + (parsed.data.delay_ms ?? 60_000)),
    });
    await correctRoundedAccountId(config, parsed.data.integration_id, parsed.data.self_user_id);
    res.json({ ok: true, ...(enqueued ? {} : { already_scheduled: true }) });
  } catch (err) {
    console.error('[internal-channels] x reschedule-poll failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'reschedule_failed' });
  }
});

/**
 * POST /outbound-result — the ONLY way a delivery outcome reaches canonical
 * data. The Worker never updates conversation_messages itself.
 */
const outboundResultSchema = z.object({
  provider: z.enum(BOT_PROVIDER_IDS),
  integration_id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  message_id: z.string().uuid(),
  outcome: z.enum(['sent', 'failed']),
  external_message_id: z.union([z.string(), z.number()]).nullable().optional(),
  error_code: z.string().max(120).nullable().optional(),
});

/** Row shape read back from `conversation_messages` for a delivery-result update. */
interface ConversationMessageRow {
  id: string;
  conversation_id: string;
  metadata: Record<string, unknown> | null;
}

internalChannelsRouter.post('/outbound-result', async (req: Request, res) => {
  const parsed = outboundResultSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });
  const data = parsed.data;

  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);

    const { data: existingRow, error: readError } = await sb
      .from('conversation_messages')
      .select('id, conversation_id, metadata')
      .eq('id', data.message_id)
      .maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!existingRow) return res.status(404).json({ error: 'unknown_message' });
    const existing = existingRow as unknown as ConversationMessageRow;

    const previousMetadata = ((existing.metadata ?? {}) as Record<string, unknown>);
    const previousOutcome = String(previousMetadata.channel_delivery ?? '');

    // IDEMPOTENCY — the worker can legitimately report the same terminal
    // outcome twice (immediate non-retryable error, then retry exhaustion on
    // the same job). Re-writing the row would emit a duplicate realtime event
    // and bump the conversation for no reason.
    if (previousOutcome === data.outcome && data.outcome === 'failed') {
      return res.json({ ok: true, deduped: true });
    }
    // TRANSPORT-level failure after the transport already accepted the message
    // is not a fact the worker can know: the send returned 2xx. (A genuine
    // async provider rejection arrives on the provider's own status webhook
    // and travels the delivery-status path, which MAY downgrade 'sent'.)
    if (previousOutcome === 'sent' && data.outcome === 'failed') {
      return res.json({ ok: true, ignored: 'already_sent' });
    }
    // The provider's async ladder is ahead of this report (a delayed worker
    // callback must never pull 'delivered'/'read' back down to 'sent', nor
    // resurrect a terminally failed message).
    if (
      (previousOutcome === 'delivered' || previousOutcome === 'read' || previousOutcome === 'failed') &&
      data.outcome === 'sent'
    ) {
      return res.json({ ok: true, ignored: 'stale_outcome' });
    }

    const metadata = { ...previousMetadata };
    metadata.channel_delivery = data.outcome;
    metadata.channel_delivery_at = new Date().toISOString();
    if (data.external_message_id != null) metadata.channel_message_id = String(data.external_message_id);
    if (data.error_code) metadata.channel_delivery_error = data.error_code.slice(0, 120);
    else delete metadata.channel_delivery_error;

    const { error: writeError } = await sb
      .from('conversation_messages')
      .update({ metadata })
      .eq('id', data.message_id);
    if (writeError) throw new Error(writeError.message);

    if (data.outcome === 'failed') {
      // The customer never received this answer, so the derived Needs Reply
      // obligation may have just come back. Needs Reply is computed on read
      // from the message stream, so the Inbox only has to re-fetch — no
      // column, no backfill. `reason` tells the client to invalidate rather
      // than to patch a field it cannot recompute locally.
      const conversationId = existing.conversation_id ?? null;
      if (conversationId) {
        void publishOperatorEvent(config, {
          kind: 'conversation_updated',
          conversation_id: conversationId,
          workspace_id: data.workspace_id,
          actor_id: null,
          changes: {},
          reason: 'outbound_delivery_failed',
          message_id: data.message_id,
          updated_at: new Date().toISOString(),
        });
      }
    }

    if (data.outcome === 'sent') {
      await updateIntegration(config, data.integration_id, {
        last_outbound_at: new Date().toISOString(),
      });
    } else if (data.error_code) {
      await updateIntegration(config, data.integration_id, {
        last_error_code: data.error_code.slice(0, 120),
        last_error_at: new Date().toISOString(),
      });
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[internal-channels] outbound-result failed:', err);
    res.status(500).json({ error: 'outbound_result_failed' });
  }
});

/**
 * ── Gmail (Email Inbox) ──────────────────────────────────────────────
 *
 * Email has its own dedicated schema (email_threads/email_messages/
 * email_attachments — 163_email_inbox.sql), never conversations, so these
 * are separate from the bot-shaped routes above rather than reusing
 * /process-inbound or /outbound-result.
 */

/**
 * A new email, on the phones of those who follow the workspace's traffic.
 *
 * Only a message that arrived just now: connecting a mailbox, or catching up
 * after an outage, imports mail that is hours or years old, and a phone
 * buzzing once for each of those would be a phone switched off by evening.
 */
const EMAIL_PUSH_WINDOW_MS = 15 * 60 * 1000;

function notifyNewEmail(
  config: ServerConfig,
  // Loose, because the parsed body's fields read as optional here; the
  // schema has already required the ones that matter.
  data: {
    workspace_id?: string;
    subject?: string | null;
    message?: { from_address?: string; snippet?: string | null; text_body?: string | null; sent_at?: string | null };
  },
  threadId: string,
  messageId: string,
  provider: 'gmail' | 'yahoo',
): void {
  if (!data.workspace_id || !data.message) return;
  const sentAt = data.message.sent_at ? Date.parse(data.message.sent_at) : Date.now();
  if (!Number.isFinite(sentAt) || Date.now() - sentAt > EMAIL_PUSH_WINDOW_MS) return;
  void notifyEmailMessage(config, {
    workspaceId: data.workspace_id,
    threadId,
    messageId,
    from: data.message.from_address ?? null,
    subject: data.subject ?? null,
    snippet: data.message.snippet ?? (data.message.text_body ? cutText(data.message.text_body, 300) : null),
    provider,
  });
}

const gmailUpsertSchema = z.object({
  integration_id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  gmail_thread_id: z.string().min(1),
  subject: z.string().nullable().optional(),
  participants: z.array(z.object({ email: z.string() })).optional(),
  message: z.object({
    external_message_id: z.string().min(1),
    in_reply_to: z.string().nullable().optional(),
    references: z.array(z.string()).optional(),
    from_address: z.string().min(1),
    to_addresses: z.array(z.string()).optional(),
    cc_addresses: z.array(z.string()).optional(),
    bcc_addresses: z.array(z.string()).optional(),
    text_body: z.string().nullable().optional(),
    html_body: z.string().nullable().optional(),
    snippet: z.string().nullable().optional(),
    sent_at: z.string().nullable().optional(),
  }),
});

/**
 * POST /gmail/upsert-thread-message — the ONLY way a parsed inbound Gmail
 * message becomes canonical data. Idempotent on (thread_id,
 * external_message_id): `history.list` can legitimately hand back the same
 * message id twice (overlapping pages, a retried job) and this must never
 * duplicate it.
 */
internalChannelsRouter.post('/gmail/upsert-thread-message', async (req: Request, res) => {
  // Retired: Gmail content is never stored (docs/EMAIL_INBOX_ARCHITECTURE.md).
  // A Worker still running the old import gets a permanent refusal.
  return res.status(410).json({ error: 'gmail_content_storage_disabled' });
  const parsed = gmailUpsertSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });
  const data = parsed.data;

  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);

    const { data: existingThread } = await sb
      .from('email_threads')
      .select('id, is_read')
      .eq('integration_id', data.integration_id)
      .eq('external_thread_id', data.gmail_thread_id)
      .maybeSingle();

    let threadId: string;
    if (existingThread) {
      threadId = existingThread.id;
      await sb
        .from('email_threads')
        .update({
          subject: data.subject ?? undefined,
          last_message_at: data.message.sent_at ?? new Date().toISOString(),
          is_read: false,
        })
        .eq('id', threadId);
    } else {
      const { data: newThread, error: threadError } = await sb
        .from('email_threads')
        .insert({
          workspace_id: data.workspace_id,
          integration_id: data.integration_id,
          provider: 'gmail',
          external_thread_id: data.gmail_thread_id,
          subject: data.subject ?? null,
          participants: data.participants ?? [],
          last_message_at: data.message.sent_at ?? new Date().toISOString(),
          is_read: false,
        })
        .select('id')
        .single();
      if (threadError || !newThread) throw new Error(threadError?.message || 'thread insert failed');
      threadId = newThread.id;
    }

    const { data: inserted, error: insertError } = await sb
      .from('email_messages')
      .insert({
        thread_id: threadId,
        workspace_id: data.workspace_id,
        external_message_id: data.message.external_message_id,
        in_reply_to: data.message.in_reply_to ?? null,
        message_references: data.message.references ?? [],
        direction: 'inbound',
        from_address: data.message.from_address,
        to_addresses: (data.message.to_addresses ?? []).map((email) => ({ email })),
        cc_addresses: (data.message.cc_addresses ?? []).map((email) => ({ email })),
        bcc_addresses: (data.message.bcc_addresses ?? []).map((email) => ({ email })),
        text_body: data.message.text_body ?? null,
        html_body: data.message.html_body ?? null,
        snippet: data.message.snippet ?? null,
        is_read: false,
        sent_at: data.message.sent_at ?? new Date().toISOString(),
        delivery_status: 'sent',
      })
      .select('id')
      .single();

    if (insertError) {
      // 23505 = unique_violation on (thread_id, external_message_id) — this
      // exact message was already stored by an earlier/overlapping sync.
      if (insertError.code === '23505') {
        const { data: existingMessage } = await sb
          .from('email_messages')
          .select('id')
          .eq('thread_id', threadId)
          .eq('external_message_id', data.message.external_message_id)
          .maybeSingle();
        return res.json({ thread_id: threadId, message_id: existingMessage?.id ?? null, is_new_message: false });
      }
      throw new Error(insertError.message);
    }

    await updateIntegration(config, data.integration_id, { last_inbound_at: new Date().toISOString() });
    res.json({ thread_id: threadId, message_id: inserted!.id, is_new_message: true });
    notifyNewEmail(config, data, threadId, inserted!.id, 'gmail');
  } catch (err) {
    console.error('[internal-channels] gmail upsert-thread-message failed:', err);
    res.status(500).json({ error: 'gmail_upsert_failed' });
  }
});

/**
 * POST /gmail/attachment-ingest — raw provider bytes crossing the network
 * boundary, same shape as /media-ingest but writing `email_attachments`
 * instead of a Telegram-shaped conversation attachment.
 */
internalChannelsRouter.post(
  '/gmail/attachment-ingest',
  raw({ type: '*/*', limit: '25mb' }),
  async (req: Request, res) => {
    // Retired with /gmail/upsert-thread-message above.
    return res.status(410).json({ error: 'gmail_content_storage_disabled' });
    try {
      const config = serverConfigOf(req);
      const messageId = String(req.query.message_id || '');
      const filename = String(req.query.filename || 'attachment').replace(/[^\w.\- ]+/g, '_').slice(0, 150);
      const contentType = req.query.content_type ? String(req.query.content_type) : 'application/octet-stream';
      const contentId = req.query.content_id ? String(req.query.content_id) : null;
      if (!messageId) return res.status(400).json({ error: 'missing_message_id' });

      const sb = getServiceClient(config);
      const { data: message } = await sb
        .from('email_messages')
        .select('id, workspace_id')
        .eq('id', messageId)
        .maybeSingle();
      if (!message) return res.status(404).json({ error: 'unknown_message' });

      const bytes = Buffer.isBuffer(req.body) ? (req.body as Buffer) : Buffer.alloc(0);
      if (!bytes.byteLength) return res.status(400).json({ error: 'empty_body' });

      const fileKey = emailAttachmentKey({ workspaceId: message.workspace_id, fileName: filename });
      const uploadResult = await uploadFile(config, { workspaceId: message.workspace_id, fileKey, data: bytes, contentType, anyFileType: true });
      if (!uploadResult.success || !uploadResult.fileKey) {
        return res.status(502).json({ error: 'attachment_upload_failed', details: uploadResult.error });
      }

      const { error: insertError } = await sb.from('email_attachments').insert({
        message_id: messageId,
        workspace_id: message.workspace_id,
        filename,
        content_type: contentType,
        size_bytes: bytes.byteLength,
        storage_key: uploadResult.fileKey,
        content_id: contentId,
      });
      if (insertError) throw new Error(insertError.message);

      res.json({ ok: true });
    } catch (err) {
      console.error('[internal-channels] gmail attachment-ingest failed:', err);
      res.status(500).json({ error: 'gmail_attachment_ingest_failed' });
    }
  },
);

/**
 * POST /gmail/history-checkpoint — advances the stored `historyId` an
 * integration's next `history.list` call resumes from. Merged into
 * channel_integrations.metadata rather than a dedicated column, matching
 * how every other channel stores provider-specific runtime state.
 */
const gmailCheckpointSchema = z.object({
  integration_id: z.string().uuid(),
  history_id: z.string().min(1),
});

internalChannelsRouter.post('/gmail/history-checkpoint', async (req: Request, res) => {
  const parsed = gmailCheckpointSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const config = serverConfigOf(req);
    const integration = await getIntegrationById(config, parsed.data.integration_id);
    if (!integration) return res.status(404).json({ error: 'unknown_integration' });
    // Unchanged checkpoint → nothing to write (see /yahoo/poll-checkpoint).
    if (integration.metadata?.gmail_history_id === parsed.data.history_id) return res.json({ ok: true });
    await updateIntegration(config, integration.id, {
      metadata: { ...integration.metadata, gmail_history_id: parsed.data.history_id },
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[internal-channels] gmail history-checkpoint failed:', err);
    res.status(500).json({ error: 'gmail_checkpoint_failed' });
  }
});

/**
 * POST /gmail/outbound-result — the ONLY way a reply's send outcome reaches
 * `email_messages.delivery_status`. The Worker never writes email_messages
 * directly.
 */
const gmailOutboundResultSchema = z.object({
  email_message_id: z.string().uuid(),
  integration_id: z.string().uuid().nullable().optional(),
  outcome: z.enum(['sent', 'failed']),
  error_message: z.string().max(1000).nullable().optional(),
  // Present only for a brand-new (non-reply) thread: composeReply() inserts
  // the local thread row with a `pending-<messageId>` placeholder before
  // Gmail has assigned a real threadId (that only exists once the message
  // is actually sent) — this is how it gets patched to the real one.
  local_thread_id: z.string().uuid().nullable().optional(),
  gmail_thread_id: z.string().min(1).nullable().optional(),
});

internalChannelsRouter.post('/gmail/outbound-result', async (req: Request, res) => {
  const parsed = gmailOutboundResultSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });
  const data = parsed.data;

  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);
    let update = sb
      .from('email_messages')
      .update({
        delivery_status: data.outcome,
        delivery_error: data.outcome === 'failed' ? (data.error_message || 'unknown error').slice(0, 1000) : null,
      })
      .eq('id', data.email_message_id);
    // A late 'failed' (a run that lost its claim, or one that could not tell
    // whether the mail went) never overwrites a 'sent' already recorded.
    if (data.outcome === 'failed') update = update.neq('delivery_status', 'sent');
    const { error } = await update;
    if (error) throw new Error(error.message);

    if (data.outcome === 'sent' && data.local_thread_id && data.gmail_thread_id) {
      await sb
        .from('email_threads')
        .update({ external_thread_id: data.gmail_thread_id })
        .eq('id', data.local_thread_id)
        .like('external_thread_id', 'pending-%');
    }

    if (data.integration_id) {
      if (data.outcome === 'sent') {
        await updateIntegration(config, data.integration_id, { last_outbound_at: new Date().toISOString() });
      } else {
        await updateIntegration(config, data.integration_id, {
          last_error_code: 'gmail_send_failed',
          last_error_at: new Date().toISOString(),
        });
      }
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[internal-channels] gmail outbound-result failed:', err);
    res.status(500).json({ error: 'gmail_outbound_result_failed' });
  }
});

/**
 * POST /yahoo/reschedule-poll — the ONLY way the Yahoo IMAP poll loop
 * advances to its next tick, exactly mirroring /x/reschedule-poll above
 * (self-rescheduling poll, no push webhook available for third-party IMAP
 * apps) — CORE OWNS EVERY CANONICAL WRITE, `channel_jobs` included, so the
 * Worker asks Core to enqueue the next tick rather than writing it itself.
 */
const heldMailSchema = boundedArray(z.object({
  uid: z.number().int().positive(),
  uid_validity: z.number().int().positive().nullable(),
  tries: z.number().int().positive(),
}), 100);
const rescheduleYahooPollSchema = z.object({
  integration_id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  email_address: z.string().email(),
  since_uid: z.number().int().positive().nullable().optional(),
  // The numbering (UIDVALIDITY) `since_uid` was read under.
  uid_validity: z.number().int().positive().nullable().optional(),
  // The spam folder's own checkpoint (pollYahooInbox's `spam`).
  spam_since_uid: z.number().int().positive().nullable().optional(),
  spam_uid_validity: z.number().int().positive().nullable().optional(),
  // The mails that hold a checkpoint back, with how often each was tried
  // (worker/channels/yahooMail.ts).
  held: heldMailSchema.optional(),
  spam_held: heldMailSchema.optional(),
  delay_ms: z.number().int().min(1_000).max(600_000).optional(),
});

internalChannelsRouter.post('/yahoo/reschedule-poll', async (req: Request, res) => {
  const parsed = rescheduleYahooPollSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);
    // At most one waiting run per integration: a forked loop merges back.
    const { enqueued } = await enqueueNextPoll(sb, {
      provider: 'yahoo',
      jobType: 'yahoo_poll_inbox',
      workspaceId: parsed.data.workspace_id,
      integrationId: parsed.data.integration_id,
      payload: {
        email_address: parsed.data.email_address,
        since_uid: parsed.data.since_uid ?? null,
        uid_validity: parsed.data.uid_validity ?? null,
        spam_since_uid: parsed.data.spam_since_uid ?? null,
        spam_uid_validity: parsed.data.spam_uid_validity ?? null,
        ...(parsed.data.held?.length ? { held: parsed.data.held } : {}),
        ...(parsed.data.spam_held?.length ? { spam_held: parsed.data.spam_held } : {}),
      },
      availableAt: new Date(Date.now() + (parsed.data.delay_ms ?? 75_000)),
    });
    res.json({ ok: true, ...(enqueued ? {} : { already_scheduled: true }) });
  } catch (err) {
    console.error('[internal-channels] yahoo reschedule-poll failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'reschedule_failed' });
  }
});

/**
 * ── Yahoo Mail (Email Inbox, phase 2) ───────────────────────────────────
 *
 * Same email_threads/email_messages/email_attachments schema as Gmail, but
 * IMAP has no native "thread id" the way Gmail's API does — Core derives
 * one from standard threading headers (References[0] if present, else
 * In-Reply-To, else the message's own Message-ID — the oldest ancestor in
 * the References chain per RFC 2822 §3.6.4 is a stable proxy for "the
 * conversation this belongs to").
 */

/**
 * The longest message id kept as it came. A header line ends at 998 bytes
 * (RFC 5322), and the unique indexes these ids are in take about 2,700.
 */
const MAIL_ID_MAX_BYTES = 1000;

/**
 * A message id as it is stored and looked up. One past the limit is replaced
 * by an id made from it, always the same one, so the mail is known when it
 * comes again and an answer that cites it still finds its thread.
 */
function storedMailId(id: string): string {
  if (Buffer.byteLength(id) <= MAIL_ID_MAX_BYTES) return id;
  return `<${createHash('sha256').update(id).digest('hex')}@long-id.invalid>`;
}

function deriveYahooThreadId(input: { messageIdHeader: string; inReplyTo: string | null; references: string[] }): string {
  return input.references[0] || input.inReplyTo || input.messageIdHeader;
}

/** The ids a mail cites, at most: the thread's first one and the latest. */
const REFERENCES_MAX = 100;
function citedIds(references: string[] = []): string[] {
  return references.length > REFERENCES_MAX ? [references[0], ...references.slice(1 - REFERENCES_MAX)] : references;
}

/** The files stored for a message. One that is only noted as missing is not among them. */
async function storedAttachments(sb: ReturnType<typeof getServiceClient>, messageId: string) {
  const { data, error } = await sb
    .from('email_attachments')
    .select('filename, content_id, storage_key')
    .eq('message_id', messageId);
  if (error) throw writeFailure(error, 'attachments unreadable');
  return ((data ?? []) as Array<{ filename: string; content_id: string | null; storage_key: string | null }>)
    .filter((row) => row.storage_key)
    .map(({ filename, content_id }) => ({ filename, content_id }));
}

/**
 * The time a mail is stored under, which orders the thread list and the
 * thread. Never later than now, and now when the time given cannot be read:
 * a mail dated years ahead would stay above every other one.
 */
function storedMailTime(sentAt: string | null | undefined): string {
  const now = Date.now();
  const ms = sentAt ? Date.parse(sentAt) : NaN;
  return new Date(ms > 0 ? Math.min(ms, now) : now).toISOString();
}

/**
 * A thread's last-message time after a mail of `mailTime`: it only moves
 * forward (a mail delivered late does not sink an active thread), except from
 * a time that has not come yet, which no mail can have.
 */
function threadTimeAfter(current: string | null | undefined, mailTime: string): string {
  const ms = current ? Date.parse(current) : NaN;
  return ms > Date.parse(mailTime) && ms <= Date.now() ? current! : mailTime;
}

/**
 * The thread of this mailbox that a message answers, found by any message id
 * it cites (In-Reply-To, References) rather than by its thread root alone: a
 * reply filed as spam is kept only when it belongs to one of our threads, and
 * some mail clients cite the last message only.
 */
async function threadCitedBy(
  sb: ReturnType<typeof getServiceClient>,
  data: z.infer<typeof yahooUpsertSchema>,
): Promise<{ id: string; last_message_at: string | null } | null> {
  const cited = Array.from(new Set([data.message.in_reply_to, ...(data.message.references ?? [])].filter(Boolean) as string[])).slice(0, 50);
  if (!cited.length) return null;
  const { data: messages, error: messagesError } = await sb
    .from('email_messages')
    .select('thread_id')
    .eq('workspace_id', data.workspace_id)
    .in('external_message_id', cited)
    .limit(50);
  // A failed read is not "no thread of ours": the poll would pass the reply for good.
  if (messagesError) throw writeFailure(messagesError, 'cited messages unreadable');
  const threadIds = Array.from(new Set(((messages ?? []) as Array<{ thread_id: string }>).map((m) => m.thread_id)));
  if (!threadIds.length) return null;
  const { data: thread, error: threadError } = await sb
    .from('email_threads')
    .select('id, last_message_at')
    .eq('integration_id', data.integration_id)
    .in('id', threadIds)
    .limit(1)
    .maybeSingle();
  if (threadError) throw writeFailure(threadError, 'cited thread unreadable');
  return (thread as { id: string; last_message_at: string | null } | null) ?? null;
}

const yahooUpsertSchema = z.object({
  integration_id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  subject: z.string().nullable().optional(),
  participants: z.array(z.object({ email: z.string() })).optional(),
  // From the spam folder: kept only as part of a thread this mailbox has.
  reply_only: z.boolean().optional(),
  // The mail itself could not be stored: this row stands for it.
  content_missing: z.boolean().optional(),
  message: z.object({
    external_message_id: z.string().min(1).transform(storedMailId),
    in_reply_to: z.string().transform(storedMailId).nullable().optional(),
    references: z.array(z.string().transform(storedMailId)).optional(),
    from_address: z.string().min(1),
    reply_to_addresses: z.array(z.string()).optional(),
    to_addresses: z.array(z.string()).optional(),
    cc_addresses: z.array(z.string()).optional(),
    bcc_addresses: z.array(z.string()).optional(),
    text_body: z.string().nullable().optional(),
    html_body: z.string().nullable().optional(),
    snippet: z.string().nullable().optional(),
    sent_at: z.string().nullable().optional(),
  }),
});

/** A failed write as an error that says which kind (its SQLSTATE); the row the database names with it stays out. */
function writeFailure(error: { message?: string; code?: string } | null, fallback: string): Error {
  return Object.assign(new Error(error?.message || fallback), { code: error?.code });
}

internalChannelsRouter.post('/yahoo/upsert-thread-message', async (req: Request, res) => {
  const parsed = yahooUpsertSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });
  const data = { ...parsed.data, message: { ...parsed.data.message, references: citedIds(parsed.data.message.references) } };

  try {
    const config = serverConfigOf(req);
    // Yahoo Mail is a plan channel: while the plan has stopped it the poller
    // keeps its checkpoint moving, and what arrives meanwhile is not stored
    // (simple billing phase 4, D8). No attachment follows a message that is
    // not new.
    if (await isProviderStopped(config, data.workspace_id, 'yahoomail')) {
      return res.json({ thread_id: null, message_id: null, is_new_message: false, accepted: false, reason: 'plan_locked' });
    }
    const sb = getServiceClient(config);
    // What the poller still has to send of a message Core knows: the files
    // that are not in the answer.
    const knownAnswer = async (threadId: string, messageId: string) => ({
      thread_id: threadId, message_id: messageId, is_new_message: false, stored_attachments: await storedAttachments(sb, messageId),
    });
    const externalThreadId = deriveYahooThreadId({
      messageIdHeader: data.message.external_message_id,
      inReplyTo: data.message.in_reply_to ?? null,
      references: data.message.references ?? [],
    });

    const mailTime = storedMailTime(data.message.sent_at);

    const threadByRoot = async () => {
      const { data: thread, error } = await sb
        .from('email_threads')
        .select('id, last_message_at')
        .eq('integration_id', data.integration_id)
        .eq('external_thread_id', externalThreadId)
        .maybeSingle();
      if (error) throw writeFailure(error, 'thread unreadable');
      return thread;
    };
    let existingThread = await threadByRoot() ?? (data.reply_only ? await threadCitedBy(sb, data) : null);
    if (data.reply_only && !existingThread) {
      return res.json({ thread_id: null, message_id: null, is_new_message: false, accepted: false, reason: 'not_a_reply' });
    }

    let threadId: string;
    if (!existingThread) {
      const { data: newThread, error: threadError } = await sb
        .from('email_threads')
        .insert({
          workspace_id: data.workspace_id,
          integration_id: data.integration_id,
          provider: 'yahoo',
          external_thread_id: externalThreadId,
          subject: data.subject ?? null,
          participants: data.participants ?? [],
          last_message_at: mailTime,
          is_read: false,
        })
        .select('id')
        .single();
      // Another message of this thread was stored at the same moment: this one
      // goes on with that thread.
      if (threadError?.code === '23505') existingThread = await threadByRoot();
      if (!existingThread && !newThread) throw writeFailure(threadError, 'thread insert failed');
      if (newThread) threadId = newThread.id;
    }
    if (existingThread) {
      threadId = existingThread.id;
      // A message this thread already holds is a re-delivery: answer exactly
      // as the duplicate branch below does, and leave the thread alone. The
      // IMAP poller re-posts a message whenever it reads it again, and each
      // re-post used to mark the thread unread again, and then attempt an
      // insert that could only die on the (thread_id, external_message_id)
      // unique constraint, leaving a dead tuple and WAL behind every time.
      const { data: knownMessage } = await sb
        .from('email_messages')
        .select('id')
        .eq('thread_id', threadId)
        .eq('external_message_id', data.message.external_message_id)
        .maybeSingle();
      if (knownMessage) return res.json(await knownAnswer(threadId, knownMessage.id));
    }

    const replyTo = (data.message.reply_to_addresses ?? []).map((email) => ({ email }));
    const insertMessage = (extra: { reply_to_addresses?: Array<{ email: string }> }) => sb
      .from('email_messages')
      .insert({
        thread_id: threadId,
        workspace_id: data.workspace_id,
        external_message_id: data.message.external_message_id,
        in_reply_to: data.message.in_reply_to ?? null,
        message_references: data.message.references ?? [],
        direction: 'inbound',
        from_address: data.message.from_address,
        ...extra,
        to_addresses: (data.message.to_addresses ?? []).map((email) => ({ email })),
        cc_addresses: (data.message.cc_addresses ?? []).map((email) => ({ email })),
        bcc_addresses: (data.message.bcc_addresses ?? []).map((email) => ({ email })),
        text_body: data.message.text_body ?? null,
        html_body: data.message.html_body ?? null,
        snippet: data.message.snippet ?? null,
        is_read: false,
        sent_at: mailTime,
        delivery_status: 'sent',
        ...(data.content_missing ? { delivery_error: CONTENT_NOT_STORED } : {}),
      })
      .select('id')
      .single();
    let { data: inserted, error: insertError } = await insertMessage(replyTo.length ? { reply_to_addresses: replyTo } : {});
    // A database without migration 383 keeps the mail, without its Reply-To.
    if (insertError && insertError.code !== '23505' && /reply_to_addresses/.test(insertError.message ?? '')) {
      ({ data: inserted, error: insertError } = await insertMessage({}));
    }

    if (insertError) {
      if (insertError.code === '23505') {
        const { data: existingMessage, error: existingError } = await sb
          .from('email_messages')
          .select('id')
          .eq('thread_id', threadId)
          .eq('external_message_id', data.message.external_message_id)
          .maybeSingle();
        if (existingError || !existingMessage) throw writeFailure(existingError, 'known message unreadable');
        return res.json(await knownAnswer(threadId, existingMessage.id));
      }
      // A thread made for this message is nothing without it.
      if (!existingThread) await sb.from('email_threads').delete().eq('id', threadId);
      throw writeFailure(insertError, 'message insert failed');
    }

    // Only now that the message is there: a mail that is not stored does not
    // turn its thread unread.
    if (existingThread) {
      const { error: threadError } = await sb
        .from('email_threads')
        .update({
          subject: data.subject ?? undefined,
          last_message_at: threadTimeAfter(existingThread.last_message_at, mailTime),
          is_read: false,
        })
        .eq('id', threadId);
      if (threadError) console.error('[internal-channels] yahoo thread not updated:', threadError.message);
    }

    await updateIntegration(config, data.integration_id, { last_inbound_at: new Date().toISOString() });
    res.json({ thread_id: threadId, message_id: inserted!.id, is_new_message: true });
    // Only a newly stored message changes the mailbox: re-deliveries and
    // duplicates answered above say nothing. Content-free, like Gmail's.
    scheduleYahooMailboxChanged(config, data.workspace_id, data.integration_id);
    notifyNewEmail(config, { ...data, message: { ...data.message, sent_at: mailTime } }, threadId, inserted!.id, 'yahoo');
  } catch (err) {
    // Refused for what the mail holds, as it would be every time: the poll
    // passes over it (a 4xx) instead of stopping at it (a 5xx). The database's
    // own words may quote the mail, so only its code is logged.
    if (isRefusedForItsValues(err)) {
      console.error('[internal-channels] yahoo mail cannot be stored:', (err as { code?: string }).code);
      return res.status(422).json({ error: 'mail_not_storable' });
    }
    console.error('[internal-channels] yahoo upsert-thread-message failed:', err);
    res.status(500).json({ error: 'yahoo_upsert_failed' });
  }
});

/**
 * POST /yahoo/attachment-ingest — one file of a stored mail, its raw bytes as
 * the body. Once per message, name and content id: a file sent again is not
 * stored again. With `failed=1` (and no body) the poller says it could not
 * hand the file over: the row is kept without a storage key, so the thread
 * shows that a file is missing, and a later upload fills it.
 */
internalChannelsRouter.post(
  '/yahoo/attachment-ingest',
  raw({ type: '*/*', limit: '25mb' }),
  async (req: Request, res) => {
    try {
      const config = serverConfigOf(req);
      const messageId = String(req.query.message_id || '');
      const filename = composeAttachmentName(String(req.query.filename || ''));
      const contentType = req.query.content_type ? String(req.query.content_type) : 'application/octet-stream';
      const contentId = req.query.content_id ? String(req.query.content_id) : null;
      if (!messageId) return res.status(400).json({ error: 'missing_message_id' });

      const sb = getServiceClient(config);
      const { data: message, error: messageError } = await sb
        .from('email_messages')
        .select('id, workspace_id')
        .eq('id', messageId)
        .maybeSingle();
      if (messageError) throw writeFailure(messageError, 'message unreadable');
      if (!message) return res.status(404).json({ error: 'unknown_message' });

      const sameFile = sb.from('email_attachments').select('id, storage_key').eq('message_id', messageId).eq('filename', filename);
      const { data: known, error: knownError } = await (contentId === null ? sameFile.is('content_id', null) : sameFile.eq('content_id', contentId))
        .limit(1)
        .maybeSingle();
      if (knownError) throw writeFailure(knownError, 'attachment unreadable');
      if (known?.storage_key) return res.json({ ok: true, already_stored: true });
      const noteMissing = async (size: number) => {
        if (known) return;
        const { error } = await sb.from('email_attachments').insert({
          message_id: messageId,
          workspace_id: message.workspace_id,
          filename,
          content_type: contentType,
          size_bytes: Number.isSafeInteger(size) && size >= 0 ? size : null,
          storage_key: null,
          content_id: contentId,
        });
        if (error) throw writeFailure(error, 'attachment insert failed');
      };
      if (req.query.failed === '1') {
        await noteMissing(Number(req.query.size_bytes));
        return res.json({ ok: true });
      }

      const bytes = Buffer.isBuffer(req.body) ? (req.body as Buffer) : Buffer.alloc(0);
      if (!bytes.byteLength) return res.status(400).json({ error: 'empty_body' });

      // Storage over the plan's limit blocks new files only (simple billing
      // phase 4): the message is already kept, its file is only noted.
      // Answered 200 so the poller neither retries nor logs it as a failure;
      // a limit that could not be read says nothing yet, and is tried again.
      const storage = await checkStorageUpload(config, message.workspace_id);
      if (!storage.allowed) {
        if (storage.status !== 403) return res.status(502).json({ error: 'storage_limit_unreadable' });
        await noteMissing(bytes.byteLength).catch((noteErr: Error) => {
          console.error('[internal-channels] yahoo missing attachment not noted:', noteErr.message);
        });
        return res.json({ ok: false, skipped: 'storage_limit', status: storage.status });
      }

      const fileKey = emailAttachmentKey({ workspaceId: message.workspace_id, fileName: filename });
      const uploadResult = await uploadFile(config, { workspaceId: message.workspace_id, fileKey, data: bytes, contentType, anyFileType: true });
      if (!uploadResult.success || !uploadResult.fileKey) {
        return res.status(502).json({ error: 'attachment_upload_failed', details: uploadResult.error });
      }

      const file = { content_type: contentType, size_bytes: bytes.byteLength, storage_key: uploadResult.fileKey };
      const { error: rowError } = known
        ? await sb.from('email_attachments').update(file).eq('id', known.id)
        : await sb.from('email_attachments').insert({
            message_id: messageId, workspace_id: message.workspace_id, filename, content_id: contentId, ...file,
          });
      if (rowError) {
        // It is sent again: a file no row names would stay behind each time.
        await deleteFile(config, message.workspace_id, uploadResult.fileKey).catch(() => {});
        throw writeFailure(rowError, 'attachment insert failed');
      }

      res.json({ ok: true });
    } catch (err) {
      if (isRefusedForItsValues(err)) {
        console.error('[internal-channels] yahoo attachment cannot be stored:', (err as { code?: string }).code);
        return res.status(422).json({ error: 'attachment_not_storable' });
      }
      console.error('[internal-channels] yahoo attachment-ingest failed:', err);
      res.status(500).json({ error: 'yahoo_attachment_ingest_failed' });
    }
  },
);

/**
 * POST /yahoo/poll-checkpoint — advances the stored IMAP UID watermark
 * (channel_integrations.metadata.yahoo_last_uid) the next poll resumes from,
 * with the numbering it was read under (yahoo_uid_validity).
 */
const yahooCheckpointSchema = z.object({
  integration_id: z.string().uuid(),
  last_uid: z.number().int().positive().optional(),
  uid_validity: z.number().int().positive().nullable().optional(),
  // The spam folder's checkpoint (yahoo_last_spam_uid), when it moved.
  last_spam_uid: z.number().int().positive().optional(),
  spam_uid_validity: z.number().int().positive().nullable().optional(),
}).refine((v) => v.last_uid !== undefined || v.last_spam_uid !== undefined);

internalChannelsRouter.post('/yahoo/poll-checkpoint', async (req: Request, res) => {
  const parsed = yahooCheckpointSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const config = serverConfigOf(req);
    const integration = await getIntegrationById(config, parsed.data.integration_id);
    if (!integration) return res.status(404).json({ error: 'unknown_integration' });
    // Only an ADVANCED watermark is written. The worker reports its
    // checkpoint after every poll, including the (usual) poll that found
    // nothing, which rewrote channel_integrations with the value it held.
    const next = {
      ...(parsed.data.last_uid !== undefined ? { yahoo_last_uid: parsed.data.last_uid } : {}),
      ...(parsed.data.uid_validity ? { yahoo_uid_validity: parsed.data.uid_validity } : {}),
      ...(parsed.data.last_spam_uid !== undefined ? { yahoo_last_spam_uid: parsed.data.last_spam_uid } : {}),
      ...(parsed.data.spam_uid_validity ? { yahoo_spam_uid_validity: parsed.data.spam_uid_validity } : {}),
    };
    if (Object.entries(next).every(([key, value]) => integration.metadata?.[key] === value)) return res.json({ ok: true });
    await updateIntegration(config, integration.id, {
      metadata: { ...integration.metadata, ...next },
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[internal-channels] yahoo poll-checkpoint failed:', err);
    res.status(500).json({ error: 'yahoo_checkpoint_failed' });
  }
});

/**
 * POST /yahoo/grant-revoked — Yahoo no longer honours the mailbox's grant (the
 * member took it back, or changed the password). The mailbox is marked
 * errored, as Gmail's is, so the panel asks for a reconnect, which seeds a new
 * poll loop; the Worker ends the old one. Optional for the Worker: with a Core
 * that does not have it, polling goes on.
 */
const yahooGrantRevokedSchema = z.object({ integration_id: z.string().uuid(), workspace_id: z.string().uuid() });
internalChannelsRouter.post('/yahoo/grant-revoked', async (req: Request, res) => {
  const parsed = yahooGrantRevokedSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });
  try {
    const config = serverConfigOf(req);
    const integration = await getIntegrationById(config, parsed.data.integration_id);
    if (!integration || integration.workspace_id !== parsed.data.workspace_id || integration.provider !== 'yahoo') {
      return res.status(404).json({ error: 'unknown_integration' });
    }
    if (integration.status !== 'disconnected') {
      await updateIntegration(config, integration.id, {
        status: 'error',
        last_error_code: 'yahoo_token_revoked',
        last_error_at: new Date().toISOString(),
      });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[internal-channels] yahoo grant-revoked failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'yahoo_grant_revoked_failed' });
  }
});

/** POST /yahoo/outbound-result — same shape as /gmail/outbound-result (no thread-id patch-up needed: Yahoo's thread id is derived from headers already present at compose time, never a provider-assigned id learned only after sending). */
const yahooOutboundResultSchema = z.object({
  email_message_id: z.string().uuid(),
  integration_id: z.string().uuid().nullable().optional(),
  outcome: z.enum(['sent', 'failed']),
  error_message: z.string().max(1000).nullable().optional(),
});

internalChannelsRouter.post('/yahoo/outbound-result', async (req: Request, res) => {
  const parsed = yahooOutboundResultSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });
  const data = parsed.data;

  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);
    let update = sb
      .from('email_messages')
      .update({
        delivery_status: data.outcome,
        delivery_error: data.outcome === 'failed' ? (data.error_message || 'unknown error').slice(0, 1000) : null,
      })
      .eq('id', data.email_message_id);
    // A late 'failed' (a run that lost its claim, or one that could not tell
    // whether the mail went) never overwrites a 'sent' already recorded.
    if (data.outcome === 'failed') update = update.neq('delivery_status', 'sent');
    const { error } = await update;
    if (error) throw new Error(error.message);

    if (data.integration_id) {
      if (data.outcome === 'sent') {
        await updateIntegration(config, data.integration_id, { last_outbound_at: new Date().toISOString() });
      } else {
        await updateIntegration(config, data.integration_id, {
          last_error_code: 'yahoo_send_failed',
          last_error_at: new Date().toISOString(),
        });
      }
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[internal-channels] yahoo outbound-result failed:', err);
    res.status(500).json({ error: 'yahoo_outbound_result_failed' });
  }
});

/**
 * POST /mail/outbound-attachment — one file of a queued mailbox reply, as
 * bytes, for the Worker to attach. Read by key from the storage provider that
 * is primary now, so the Worker needs no public URL (private buckets, local
 * storage) and a file it cannot get fails the job instead of the mail going
 * out without it. Only a file of that very message is served. 410: the row or
 * the file is gone, which no retry fixes.
 */
const mailOutboundAttachmentSchema = z.object({
  email_message_id: z.string().uuid(),
  attachment_id: z.string().uuid(),
});

internalChannelsRouter.post('/mail/outbound-attachment', async (req: Request, res) => {
  const parsed = mailOutboundAttachmentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);
    const { data: row, error } = await sb
      .from('email_attachments')
      .select('workspace_id, storage_key, content_type')
      .eq('id', parsed.data.attachment_id)
      .eq('message_id', parsed.data.email_message_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const found = row as { workspace_id: string; storage_key: string; content_type: string | null } | null;
    if (!found) return res.status(410).json({ error: 'attachment_missing' });
    const legacy = isOwnLegacyEmailAttachmentKey(found.workspace_id, found.storage_key);
    if (!legacy && !isComposeAttachmentKey(found.workspace_id, found.storage_key)) {
      return res.status(410).json({ error: 'attachment_missing' });
    }
    const file = await downloadFile(config, found.workspace_id, found.storage_key, { allowLegacyKey: legacy });
    if (!file.success || !file.data) {
      // A file the provider no longer has is gone; anything else may pass.
      if (/not ?found|404|ENOENT/i.test(file.error || '')) return res.status(410).json({ error: 'attachment_missing' });
      return res.status(502).json({ error: 'attachment_unreadable' });
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.send(file.data);
  } catch (err) {
    console.error('[internal-channels] mail outbound-attachment failed:', err);
    res.status(500).json({ error: 'mail_outbound_attachment_failed' });
  }
});

/**
 * POST /heartbeat — WORKER_KIND=channels liveness, consumed by the Super
 * Admin runtime health panel.
 */
const heartbeatSchema = z.object({
  worker_id: z.string().min(3).max(120),
  worker_kind: z.string().min(3).max(40),
  code_version: z.string().max(80).nullable().optional(),
  metadata: z.record(z.unknown()).optional(),
});

internalChannelsRouter.post('/heartbeat', async (req: Request, res) => {
  const parsed = heartbeatSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const config = serverConfigOf(req);
    // CHANNELS_WORKER_HEARTBEAT=off — the Core-side mirror of the worker's
    // own beacon. Answer ok so a worker that has NOT been given the same
    // value never treats a deliberately silenced write as a delivery
    // failure; plugins.ts relaxes its staleness gate under the same flag.
    if (config.channelsWorkerHeartbeatEnabled === false) return res.json({ ok: true, skipped: true });
    const sb = getServiceClient(config);
    const { error } = await sb.from('channel_worker_heartbeats').upsert(
      {
        worker_id: parsed.data.worker_id,
        worker_kind: parsed.data.worker_kind,
        last_seen_at: new Date().toISOString(),
        code_version: parsed.data.code_version ?? null,
        metadata: parsed.data.metadata ?? {},
      },
      { onConflict: 'worker_id' },
    );
    if (error) throw new Error(error.message);
    res.json({ ok: true });
  } catch (err) {
    console.error('[internal-channels] heartbeat failed:', err);
    res.status(500).json({ error: 'heartbeat_failed' });
  }
});

/** GET /health — queue depth + lag for the Super Admin runtime panel. */
internalChannelsRouter.get('/health', async (req: Request, res) => {
  try {
    const metrics = await queueMetrics(getServiceClient(serverConfigOf(req)));
    res.json({ ok: true, queue: metrics });
  } catch (err) {
    console.error('[internal-channels] health failed:', err);
    res.status(500).json({ ok: false });
  }
});

/**
 * The contract this Core build actually serves. Exposed on the diagnostic and
 * readiness endpoints so a caller that gets a 404 can PROVE whether it is
 * talking to a stale Core deployment (or an entirely different service)
 * instead of guessing. No secrets, no data — just handler names.
 */
export { INTERNAL_CHANNEL_ROUTES };


const CORE_BUILD =
  process.env.APP_VERSION || process.env.GIT_SHA || process.env.SOURCE_COMMIT || null;

/** GET /ready — used by the Gateway's readiness probe. No secrets. */
internalChannelsRouter.get('/ready', (_req, res) => {
  res.json({
    ok: true,
    service: CORE_INTERNAL_SERVICE_NAME,
    build: CORE_BUILD,
    routes: INTERNAL_CHANNEL_ROUTES,
  });
});


/**
 * ── PROVIDER OPERATION BOUNDARY ──────────────────────────────────────
 *
 * Core never opens a socket to a provider. The Worker fetches the operation
 * it claimed, executes the provider calls, and reports FACTS back here; Core
 * applies every canonical write.
 */

/** GET /operations/:id — the operation record for a claimed job. No secrets. */
internalChannelsRouter.get('/operations/:id', async (req: Request, res) => {
  try {
    const operation = await getOperation(serverConfigOf(req), String(req.params.id));
    if (!operation) return res.status(404).json({ error: 'unknown_operation' });
    await markOperationRunning(serverConfigOf(req), operation.id);
    res.json({ operation });
  } catch (err) {
    console.error('[internal-channels] operation read failed:', err);
    res.status(500).json({ error: 'operation_read_failed' });
  }
});

/**
 * POST /connect-preflight — ownership is decided by the DATABASE, before the
 * Worker mutates anything on the provider. Returns the ingress URL and the
 * derived webhook secret for this integration (never the bot credential).
 */
const preflightSchema = z.object({
  operation_id: z.string().uuid(),
  bot_id: z.union([z.string(), z.number()]),
});

internalChannelsRouter.post('/connect-preflight', async (req: Request, res) => {
  const parsed = preflightSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const result = await connectPreflight(serverConfigOf(req), {
      operationId: parsed.data.operation_id,
      botId: String(parsed.data.bot_id),
    });
    res.json({
      webhook_url: result.webhookUrl,
      secret_token: result.secretToken,
      has_previous_token: result.hasPreviousToken,
      open_disconnect_id: result.openDisconnectId,
    });
  } catch (err) {
    if (err instanceof TelegramConnectError) {
      const conflict = err.code === 'duplicate_bot' || err.code === 'different_bot_requires_disconnect';
      return res.status(conflict ? 409 : 400).json({ error: err.code, details: err.message });
    }
    console.error('[internal-channels] preflight failed:', err);
    res.status(500).json({ error: 'preflight_failed' });
  }
});

/**
 * POST /webhook-contract — ingress contract for an ALREADY-OWNED bot.
 *
 * Webhook repair / reconnect must not re-run the connect preflight: ownership
 * is settled, there is no staged credential, and re-claiming the account
 * would corrupt a healthy reservation. This returns only the ingress URL and
 * the derived webhook secret — never the bot credential.
 */
const webhookContractSchema = z.object({ operation_id: z.string().uuid() });

internalChannelsRouter.post('/webhook-contract', async (req: Request, res) => {
  const parsed = webhookContractSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const contract = await providerWebhookContract(serverConfigOf(req), {
      operationId: parsed.data.operation_id,
    });
    res.json({
      webhook_url: contract.webhookUrl,
      secret_token: contract.secretToken,
      integration_id: contract.integrationId,
    });
  } catch (err) {
    if (err instanceof TelegramConnectError) {
      return res.status(err.code === 'unknown_operation' ? 404 : 400).json({ error: err.code, details: err.message });
    }
    console.error('[internal-channels] webhook contract failed:', err);
    res.status(500).json({ error: 'webhook_contract_failed' });
  }
});


/**
 * POST /operation-result — the ONLY way a provider outcome becomes canonical
 * data. The response may carry a `rollback` instruction the Worker must
 * execute on the provider (Core cannot).
 */
/**
 * Shape of the free-form `result` bag the Worker reports back on
 * /operation-result. Every field is provider/operation-specific and
 * optional — only the branch matching `operation.operation` reads any of
 * them.
 */
interface OperationResultPayload {
  bot_id?: unknown;
  username?: string | null;
  first_name?: string | null;
  webhook_url?: string | null;
  webhook_removed?: boolean;
  error_code?: string | null;
  error_message?: string | null;
  repaired?: boolean;
  pending_update_count?: unknown;
  last_error_message?: string | null;
  last_error_at?: string | null;
  applied?: unknown;
  name?: string | null;
  outcomes?: unknown;
  no_photo?: boolean;
  /** The person's name, from a channel whose messages carry only a number. */
  profile?: { name?: unknown; username?: unknown } | null;
  [key: string]: unknown;
}

const operationResultSchema = z.object({
  operation_id: z.string().uuid(),
  status: z.enum(['succeeded', 'failed']),
  error_code: z.string().max(120).optional(),
  error_message: z.string().max(1000).optional(),
  result: z.record(z.unknown()).optional(),
});

internalChannelsRouter.post('/operation-result', async (req: Request, res) => {
  const parsed = operationResultSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_payload' });

  try {
    const config = serverConfigOf(req);
    const operation = await getOperation(config, parsed.data.operation_id);
    if (!operation) return res.status(404).json({ error: 'unknown_operation' });
    if (operation.status === 'succeeded' || operation.status === 'failed') {
      // Duplicate report after a lease expiry — never rewrite history.
      return res.json({ ok: true, duplicate: true });
    }

    const payload = (parsed.data.result ?? {}) as unknown as OperationResultPayload;

    // A profile lookup gives the name whether or not the photo came with it;
    // one that failed before it had an answer looked nothing up.
    if (operation.operation === 'avatar_fetch' && operation.request.contact_id
      && (parsed.data.status === 'succeeded' || payload.profile)) {
      await applyLookedUpName(config, {
        workspaceId: operation.workspace_id,
        contactId: String(operation.request.contact_id),
        name: payload.profile?.name,
        username: payload.profile?.username,
      });
    }

    if (parsed.data.status === 'failed') {
      await applyOperationFailure(config, operation, {
        errorCode: parsed.data.error_code || 'provider_operation_failed',
        errorMessage: parsed.data.error_message,
      }, Array.isArray(payload.outcomes) ? payload.outcomes as TelegramMediaOutcome[] : []);
      return res.json({ ok: true });
    }

    switch (operation.operation) {
      case 'connect': {
        const outcome = await applyConnectSuccess(config, operation, {
          botId: String(payload.bot_id ?? ''),
          username: payload.username ?? null,
          firstName: payload.first_name ?? null,
          webhookUrl: String(payload.webhook_url ?? ''),
        });
        if (outcome.ok === true) return res.json({ ok: true });
        return res.json({ ok: false, rollback: true, error: (outcome as { errorCode: string }).errorCode });
      }
      case 'disconnect': {
        await applyDisconnectResult(config, operation, {
          webhookRemoved: payload.webhook_removed === true,
          errorCode: payload.error_code ?? null,
          errorMessage: payload.error_message ?? null,
        });
        return res.json({ ok: true });
      }
      case 'webhook_repair': {
        await applyWebhookRepairResult(config, operation, {
          repaired: payload.repaired === true,
          webhookUrl: payload.webhook_url ?? null,
          errorCode: payload.error_code ?? null,
          errorMessage: payload.error_message ?? null,
        });
        return res.json({ ok: true });
      }
      case 'diagnostics': {
        await applyDiagnosticsResult(config, operation, {
          webhookUrl: payload.webhook_url ?? null,
          pendingUpdateCount: Number(payload.pending_update_count ?? 0),
          lastErrorMessage: payload.last_error_message ?? null,
          lastErrorAt: payload.last_error_at ?? null,
        });
        return res.json({ ok: true });
      }
      case 'profile_sync': {
        await applyProfileSyncResult(config, operation, {
          applied: Array.isArray(payload.applied) ? payload.applied.map(String) : [],
          name: payload.name ?? null,
        });
        return res.json({ ok: true });
      }
      case 'media_fetch': {
        const messageId = String(operation.request.message_id ?? '');
        if (messageId && Array.isArray(payload.outcomes)) {
          await recordMediaOutcomes(config, messageId, payload.outcomes as TelegramMediaOutcome[], operation.workspace_id);
        }
        await completeOperation(config, operation.id, { status: 'succeeded', result: {} });
        return res.json({ ok: true });
      }
      case 'avatar_fetch': {
        const contactId = String(operation.request.contact_id ?? '');
        if (contactId && payload.no_photo === true) await markAvatarChecked(config, contactId);
        await completeOperation(config, operation.id, { status: 'succeeded', result: {} });
        return res.json({ ok: true });
      }
      default: {
        await completeOperation(config, operation.id, { status: 'succeeded', result: payload });
        return res.json({ ok: true });
      }
    }
  } catch (err) {
    console.error('[internal-channels] operation-result failed:', err);
    res.status(500).json({ error: 'operation_result_failed' });
  }
});

/** Applies a provider failure to canonical state, per operation kind. */
async function applyOperationFailure(
  config: ServerConfig,
  operation: ProviderOperation,
  failure: { errorCode: string; errorMessage?: string },
  settledFiles: TelegramMediaOutcome[],
): Promise<void> {
  switch (operation.operation) {
    case 'connect':
      await applyConnectFailure(config, operation, failure);
      return;
    case 'disconnect':
      // The credential must not outlive a disconnect even if the provider
      // webhook could not be removed — report it honestly instead.
      await applyDisconnectResult(config, operation, {
        webhookRemoved: false,
        errorCode: failure.errorCode,
        errorMessage: failure.errorMessage ?? null,
      });
      return;
    case 'webhook_repair':
      await applyWebhookRepairResult(config, operation, {
        repaired: false,
        errorCode: failure.errorCode,
        errorMessage: failure.errorMessage ?? null,
      });
      return;
    case 'media_fetch': {
      // The message says how each file ended, not "on the way": the ones an
      // earlier attempt settled as they are, the others as never fetched.
      const messageId = String(operation.request.message_id ?? '');
      const attachments = Array.isArray(operation.request.attachments)
        ? (operation.request.attachments as Array<{ file_id?: unknown; kind?: unknown }>)
        : [];
      if (messageId && attachments.length) {
        const settled = new Map(settledFiles.map((outcome) => [outcome?.fileId, outcome]));
        await recordMediaOutcomes(config, messageId, attachments.map((attachment) => {
          const fileId = String(attachment.file_id ?? '');
          return settled.get(fileId) ?? {
            fileId,
            kind: String(attachment.kind ?? 'document'),
            status: 'failed' as const,
            error: failure.errorCode,
          };
        }), operation.workspace_id).catch((err: Error) => {
          // The job is over and says so once: its operation is closed anyway.
          console.error('[internal-channels]', err.message);
        });
      }
      break;
    }
    case 'avatar_fetch':
      if (operation.request.contact_id) await markAvatarLookupFailed(config, operation.workspace_id, String(operation.request.contact_id));
      break;
    default:
  }
  await completeOperation(config, operation.id, {
    status: 'failed',
    errorCode: failure.errorCode,
    errorMessage: failure.errorMessage,
  });
}

/**
 * POST /media-ingest — raw provider bytes crossing the network boundary.
 *
 * The Worker downloaded the file (Core cannot); Core validates size/mime,
 * enforces the storage entitlement and persists it. Metadata travels in the
 * query string so the body stays a pure binary stream. An `outcome` is final;
 * a file that could not be stored for the moment is a 500, and may be sent
 * again without being stored twice.
 */
internalChannelsRouter.post(
  '/media-ingest',
  raw({ type: '*/*', limit: '30mb' }),
  async (req: Request, res) => {
    try {
      const config = serverConfigOf(req);
      const operationId = String(req.query.operation_id || '');
      const operation = operationId ? await getOperation(config, operationId) : null;
      if (!operation) return res.status(404).json({ error: 'unknown_operation' });

      const bytes = Buffer.isBuffer(req.body) ? (req.body as Buffer) : Buffer.alloc(0);
      if (!bytes.byteLength) return res.status(400).json({ error: 'empty_body' });

      if (String(req.query.kind || '') === 'avatar') {
        const contactId = String(operation.request.contact_id ?? '');
        if (!contactId) return res.status(400).json({ error: 'unknown_contact' });
        const kept = await persistContactAvatar(config, {
          workspaceId: operation.workspace_id,
          contactId,
          fileKeyHint: String(req.query.file_key_hint || 'photo').replace(/[^\w.-]+/g, '_').slice(0, 120),
          bytes,
        });
        if (!kept) await markAvatarLookupFailed(config, operation.workspace_id, contactId);
        return res.json({ ok: true });
      }

      const request = operation.request;
      const outcome = await persistInboundAttachment(config, {
        workspaceId: operation.workspace_id,
        conversationId: String(request.conversation_id ?? ''),
        messageId: String(request.message_id ?? ''),
        fileId: String(req.query.file_id || ''),
        kind: String(req.query.kind || 'document'),
        fileName: req.query.file_name ? String(req.query.file_name) : null,
        mimeType: req.query.mime_type ? String(req.query.mime_type) : null,
        filePath: req.query.file_path ? String(req.query.file_path) : null,
        bytes,
      });
      res.json({ ok: true, outcome });
    } catch (err) {
      console.error('[internal-channels] media-ingest failed:', err);
      res.status(500).json({ error: 'media_ingest_failed', details: (err as Error).message?.slice(0, 200) });
    }
  },
);
