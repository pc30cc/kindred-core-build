/**
 * Operator → channel media delivery.
 *
 * The DB trigger enqueues text replies (and a pre-built
 * `metadata.attachments` array). An operator reply that names a file
 * (`metadata.attachment_id`), with a caption or without one, is this module's
 * alone (migration 324): the message has ONE delivery job, the file with the
 * text as its caption.
 *
 * On the request path:
 *   1. resolve the channel routing metadata of the conversation,
 *   2. mint a short-lived, signed, PUBLIC download URL for the attachment
 *      (providers fetch media by URL — they cannot present our session
 *      cookie), and
 *   3. enqueue the durable `<provider>_outbound_media` job the Channels
 *      Worker already knows how to execute.
 *
 * The signed URL is scoped to a single attachment id and expires: in hours
 * where the provider fetches it, in a week where the message carries the link.
 */

import crypto from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { botJobType, enqueueChannelJob } from './jobs.js';
import { findBotProvider, isBotProvider } from '../../../shared/channels/botProviders.js';
import { resolveSelfApiBaseUrl } from '../calls/rtcResolver.js';
import { platformSigningSecret } from '../../lib/platformSecret.js';

const URL_TTL_SECONDS = 60 * 60 * 6; // 6h — plenty for retries, short enough to be safe.
// Where the link itself is what the customer gets, they open it when they read
// the message, which may be days later.
const WRITTEN_LINK_TTL_SECONDS = 60 * 60 * 24 * 7;

function secret(): Buffer {
  const base = platformSigningSecret() || process.env.WIDGET_SIGNING_SECRET || '';
  return crypto.createHash('sha256').update('attachment-public:' + base).digest();
}

export function signAttachmentAccess(attachmentId: string, expiresAt: number): string {
  return crypto
    .createHmac('sha256', secret())
    .update(`${attachmentId}.${expiresAt}`)
    .digest('base64url');
}

export function verifyAttachmentAccess(
  attachmentId: string,
  expiresAt: number,
  signature: string,
): boolean {
  if (!Number.isFinite(expiresAt) || expiresAt * 1000 < Date.now()) return false;
  const expected = signAttachmentAccess(attachmentId, expiresAt);
  const a = Buffer.from(signature || '');
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function attachmentKindFromMime(mime: string): 'image' | 'audio' | 'video' | 'document' {
  const m = String(mime || '').toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  return 'document';
}

export type MediaIntentResult =
  | 'not_a_channel_conversation'
  | 'attachment_unavailable'
  | 'base_url_unresolved'
  | 'already_enqueued'
  | 'enqueued';

export async function enqueueOutboundMediaIfChannelConversation(
  config: ServerConfig,
  input: {
    workspaceId: string;
    conversationId: string;
    messageId: string;
    attachmentId: string;
    caption?: string;
    req?: { headers?: Record<string, unknown>; protocol?: string };
  },
): Promise<MediaIntentResult> {
  const sb = getServiceClient(config);

  const { data: conversation } = await sb
    .from('conversations')
    .select('metadata')
    .eq('id', input.conversationId)
    .maybeSingle();

  const metadata = ((conversation as { metadata?: unknown } | null)?.metadata ?? {}) as Record<string, unknown>;
  const provider = String(metadata.channel ?? '');
  if (!isBotProvider(provider)) return 'not_a_channel_conversation';

  const integrationId = metadata.channel_integration_id as string | undefined;
  const chatId = metadata.channel_chat_id as string | undefined;
  if (!integrationId || !chatId) return 'not_a_channel_conversation';

  // First: a repeated request must not call a file that is on its way unable to leave.
  const { data: existing } = await sb
    .from('channel_jobs')
    .select('id')
    .in('job_type', [botJobType(provider, 'outbound_message'), botJobType(provider, 'outbound_media')])
    .filter('payload->>message_id', 'eq', input.messageId)
    .limit(1)
    .maybeSingle();
  if (existing) return 'already_enqueued';

  const { data: att } = await sb
    .from('conversation_attachments')
    .select('id, workspace_id, mime_type, file_name, status')
    .eq('id', input.attachmentId)
    .maybeSingle();
  if (!att || att.workspace_id !== input.workspaceId) return 'attachment_unavailable';
  if (att.status !== 'uploaded' && att.status !== 'attached') return 'attachment_unavailable';

  // Prefer the live request origin so a stale `platform_domains.api_base_url`
  // (e.g. right after a domain change) can never break media delivery.
  const apiBase = await resolveSelfApiBaseUrl(config, input.req);
  if (!apiBase || !/^https?:\/\//i.test(apiBase)) return 'base_url_unresolved';

  const exp = Math.floor(Date.now() / 1000)
    + (findBotProvider(provider)?.writesFileLinks ? WRITTEN_LINK_TTL_SECONDS : URL_TTL_SECONDS);
  const sig = signAttachmentAccess(att.id as string, exp);
  // Relative path is stored too: the worker can rebuild the URL against its
  // own internal base if the absolute host becomes unreachable later.
  const path = `/api/conversation-attachments/${att.id}/public?exp=${exp}&sig=${sig}`;
  const url = `${apiBase.replace(/\/+$/, '')}${path}`;

  try {
    await enqueueChannelJob(sb, {
      provider,
      jobType: botJobType(provider, 'outbound_media'),
      workspaceId: input.workspaceId,
      integrationId,
      payload: {
        chat_id: chatId,
        text: input.caption ?? '',
        message_id: input.messageId,
        conversation_id: input.conversationId,
        attachments: [
          {
            url,
            path,
            kind: attachmentKindFromMime(att.mime_type as string),
            file_name: att.file_name ?? null,
            mime_type: att.mime_type ?? null,
          },
        ],
      },
    });
    return 'enqueued';
  } catch (err) {
    if ((err as { message?: string } | null)?.message?.includes('duplicate key')) return 'already_enqueued';
    throw err;
  }
}
