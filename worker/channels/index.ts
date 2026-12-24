/**
 * CHANNELS WORKER (WORKER_KIND=channels).
 *
 * Claims `channel_jobs` with an expiring lease and executes them:
 *   inbound  → hands the raw update to Core's internal processing endpoint
 *   outbound → decrypts the integration credential, calls the provider, then
 *              reports the outcome BACK TO CORE
 *
 * LOCKED BOUNDARY — the worker MUST NOT write canonical business tables
 * (contacts, conversations, conversation_messages, inbox/AI state). Core owns
 * every canonical write; the worker only touches dedicated channel runtime
 * tables (channel_jobs, channel_delivery_attempts, channel_worker_heartbeats),
 * and reads credentials and whether their plugin is switched off.
 *
 * Crash-safe: a lost lease expires and the job is re-claimed. Every attempt is
 * recorded in `channel_delivery_attempts`. Bot tokens are never logged and
 * never placed in job payloads. A mailbox reply is the exception to "run it
 * again": it is handed to Gmail or Yahoo at most once (sendMailAtMostOnce).
 */

import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { dataClientFor, workerDatabaseConfig } from '../../server/db/index.js';
import {
  claimChannelJobs,
  completeChannelJob,
  failChannelJob,
  markChannelJob,
  releaseChannelJob,
  isChannelJobType,
  recordAttempt,
  MAIL_SEND_ACCEPTED,
  MAIL_SEND_STARTED,
  OUTBOUND_SENT,
  type ChannelJob,
} from '../../server/services/channels/jobs.js';
import { IdleBackoff } from '../../server/services/jobs/idleBackoff.js';
import { onProcessShutdown } from '../../server/services/jobs/processShutdown.js';
import { envFlagEnabled } from '../../server/config.js';
import { decryptPluginSecret, type SecretEnvelope } from '../../server/lib/pluginCrypto.js';
import {
  TelegramApiError,
  redactToken,
} from '../../channels/providers/telegram/client.js';
import { pollDmEvents, xAccountId } from '../../channels/providers/x/client.js';
import { parseXCredential } from '../../shared/channels/xCredential.js';
import { isNewerXEvent, xEventIdAt } from '../../shared/channels/xDmEvent.js';
import { xDmEventsToBotUpdates } from '../../server/services/channels/x/toBotUpdate.js';
import {
  createGmailAdapter,
  type GmailOutboundMessage,
} from '../../channels/mail/gmail/client.js';
import { GMAIL_REFRESH_TOKEN_KEY } from '../../shared/channels/gmailKeys.js';
import { GmailError } from '../../server/services/channels/gmail/types.js';
import { YahooError } from '../../server/services/channels/yahoo/types.js';
import {
  createYahooAdapter,
  pollYahooInbox,
  sendViaYahooSmtp,
  YahooSmtpSendError,
  type YahooOutboundMessage,
  type YahooAttachmentRef,
  type YahooParsedMessage,
} from '../../channels/mail/yahoo/client.js';
import { heldMails, withDistinctNames, YAHOO_MAIL_MAX_TRIES, type HeldMail } from './yahooMail.js';
import { YAHOO_REFRESH_TOKEN_KEY } from '../../shared/channels/yahooKeys.js';
import { cutText } from '../../shared/cutText.js';
import { botApiFor, providerErrorCode } from './botApi.js';
import { freshXCredential } from './xAccessToken.js';
import { HAND_OVER_MS, HOLD_BACK_MS, nextLookAfter, xPollTrouble, type XPollTrouble } from './xPoll.js';
import {
  OUTBOUND_MEDIA_MAX_BYTES,
  fetchOutboundMediaCandidate,
  internalBaseList,
  outboundMediaCandidates,
  trustedCoreOrigins,
} from './outboundMedia.js';
import {
  CORE_INTERNAL_SERVICE_NAME,
  evaluateCoreReadiness,
  type CoreReadinessPayload,
} from '../../shared/channels/internalRoutes.js';
import { botProvider, findBotProvider } from '../../shared/channels/botProviders.js';
import { pluginErrorKeyOf } from '../../shared/plugins/errorCodes.js';
import {
  PermanentOperationError,
  executeOutboundActions,
  executeProviderOperation,
  reportOperationFailure,
  type CredentialPurpose,
  type OperationContext,
} from './providerOperations.js';


const WORKER_ID = `channels-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const POLL_INTERVAL_MS = parseInt(process.env.CHANNELS_POLL_INTERVAL_MS || '1500', 10);
// Ceiling for the idle backoff below. POLL_INTERVAL_MS stays the cadence for
// a queue that is working and for the first empty poll after it drains; this
// is only how far the interval is allowed to stretch once the queue has been
// empty for several cycles in a row. People wait on this queue at both ends
// (a customer's message, the team's reply, a bot being connected), and a new
// job does not wake the worker, so the ceiling is what they wait at worst.
// An empty poll is one indexed look of about a millisecond, some 21,600 a day.
export const MAX_IDLE_POLL_MS = parseInt(process.env.CHANNELS_MAX_IDLE_POLL_MS || '4000', 10);
// X does not call us with new messages, so the Worker asks `GET /2/dm_events`
// on this cadence. X answers 15 times in 15 minutes per account: never below a
// minute against X itself, and a little above it leaves room for a second page.
const X_POLL_INTERVAL_MS = parseInt(process.env.CHANNELS_X_POLL_INTERVAL_MS || '65000', 10);
// Yahoo Mail has no push webhook for third-party IMAP apps either, so the
// Worker polls IMAP on this cadence — the user chose 60-90s for this
// feature; 75s splits the difference.
const YAHOO_POLL_INTERVAL_MS = parseInt(process.env.CHANNELS_YAHOO_POLL_INTERVAL_MS || '75000', 10);
// A poll that left newer mail waiting (one reads a bounded number) is
// followed sooner, so a backlog is worked off in turns with other jobs.
const YAHOO_BACKLOG_INTERVAL_MS = 5_000;
/** A mailbox that cannot be read is looked at less and less often: every look holds the queue up. Core takes no longer wait. */
const YAHOO_LONGEST_WAIT_MS = 10 * 60_000;
const BATCH_SIZE = parseInt(process.env.CHANNELS_BATCH_SIZE || '10', 10);
const LEASE_SECONDS = parseInt(process.env.CHANNELS_LEASE_SECONDS || '120', 10);
// 45s (was 15s): the heartbeat row is a single UPSERT per worker, so a 15s
// cadence burned ~5.7k writes/day for liveness that is only read against a
// 120s / 150s staleness window. 45s keeps three beats inside every window.
const HEARTBEAT_INTERVAL_MS = parseInt(process.env.CHANNELS_HEARTBEAT_MS || '45000', 10);
// CHANNELS_WORKER_HEARTBEAT=off stops the beacon entirely. Read straight from
// the environment because this entrypoint never builds a ServerConfig (same
// reason CHANNELS_HEARTBEAT_MS is read here), via the one shared parsing rule
// so only the literal `off` disables. Core relaxes channelsWorkerOffline() on
// the same flag, so no request path starts refusing work on a silenced signal
// — see server/config.ts. CHEAPER LEVER FIRST: raising CHANNELS_HEARTBEAT_MS
// (up to ~100s, below Core's 120s staleness window) drops ~85% of the writes
// and keeps the gate working.
const HEARTBEAT_ENABLED = envFlagEnabled('CHANNELS_WORKER_HEARTBEAT');
const CORE_AUTH_RECHECK_MS = parseInt(process.env.CHANNELS_CORE_AUTH_RECHECK_MS || '15000', 10);
const CODE_VERSION = process.env.APP_VERSION || process.env.GIT_SHA || null;

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`[channels-worker] missing required env var: ${name}`);
    process.exit(1);
  }
  return value;
}

/**
 * Gmail reuses the SAME platform Google OAuth Client Core uses for GSC/the
 * connect flow (`GOOGLE_OAUTH_CLIENT_ID`/`GOOGLE_OAUTH_CLIENT_SECRET`) — the
 * Worker never sees a refresh token without also being able to turn it into
 * an access token, so it needs these two values configured too. Unlike
 * `requireEnv`, a missing value here only fails Gmail jobs (a permanent
 * error, so they don't retry-loop), not the whole worker process — Gmail is
 * an optional plugin, most self-hosted deployments won't have it enabled.
 */
function gmailOAuthConfigOrThrow(): { clientId: string; clientSecret: string; redirectUri: string } {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw Object.assign(
      new Error('GOOGLE_OAUTH_CLIENT_ID/GOOGLE_OAUTH_CLIENT_SECRET are not configured on the Channels Worker'),
      { permanent: true },
    );
  }
  // redirectUri is unused by refreshAccessToken/sendMessage/etc. (only the
  // Core-side authorization-code exchange needs it) — a placeholder keeps
  // the adapter's config shape satisfied without duplicating the real value.
  return { clientId, clientSecret, redirectUri: 'urn:gmail-worker:not-used' };
}

/**
 * Yahoo's token refresh call includes `redirect_uri` in the request body
 * (per Yahoo's documented OAuth contract — see channels/mail/yahoo/
 * client.ts's header), so unlike Gmail's helper above the Worker needs the
 * REAL YAHOO_OAUTH_REDIRECT_URI, not a placeholder.
 */
function yahooOAuthConfigOrThrow(): { clientId: string; clientSecret: string; redirectUri: string } {
  const clientId = process.env.YAHOO_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.YAHOO_OAUTH_CLIENT_SECRET?.trim();
  const redirectUri = process.env.YAHOO_OAUTH_REDIRECT_URI?.trim();
  if (!clientId || !clientSecret || !redirectUri) {
    throw Object.assign(
      new Error('YAHOO_OAUTH_CLIENT_ID/YAHOO_OAUTH_CLIENT_SECRET/YAHOO_OAUTH_REDIRECT_URI are not configured on the Channels Worker'),
      { permanent: true },
    );
  }
  return { clientId, clientSecret, redirectUri };
}

let sb: SupabaseClient;
let coreBaseUrl: string;
let coreSecret: string;
let masterKey: string;
let coreAuthReady = false;
let lastCoreAuthCheckAt = 0;

/** Non-reversible fingerprint — mirrors server/lib/internalAuth.ts exactly. */
function secretFingerprint(secret: string): string {
  return createHash('sha256').update(`core-internal-secret:${secret}`).digest('hex').slice(0, 12);
}

/**
 * Credential headers for every Core call.
 *
 * The SAME value is sent twice on purpose: reverse proxies in front of Core
 * (Traefik/Coolify and friends) frequently consume or rewrite `Authorization`,
 * which made a perfectly matching secret look like a mismatch. The dedicated
 * header survives those hops.
 */
function coreAuthHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${coreSecret}`,
    'X-Core-Internal-Secret': coreSecret,
  };
}

/**
 * Ask Core's unauthenticated diagnostic endpoint WHY authentication failed,
 * so the operator is told the actual cause instead of a guess.
 */
async function explainAuthFailure(reason: string | null): Promise<string> {
  if (reason === 'not_configured') {
    return 'Core has no CORE_INTERNAL_SECRET configured — set it on the Core service and redeploy it';
  }

  try {
    const url = `${coreBaseUrl}/internal/channels/auth-diagnostic?fingerprint=${secretFingerprint(coreSecret)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      return `Core rejected the internal credential (diagnostic unavailable, HTTP ${response.status})`;
    }
    const info = (await response.json()) as {
      configured?: boolean;
      saw_authorization_header?: boolean;
      saw_internal_secret_header?: boolean;
      fingerprint_matches?: boolean | null;
    };

    if (info.configured === false) {
      return 'Core has no CORE_INTERNAL_SECRET configured — set it on the Core service and redeploy it';
    }
    if (info.fingerprint_matches === true) {
      // Values are identical, so the credential is being lost in transit.
      return info.saw_authorization_header === false && info.saw_internal_secret_header === false
        ? 'CORE_INTERNAL_SECRET matches Core, but the proxy in front of Core strips BOTH credential headers — allow Authorization and X-Core-Internal-Secret through, or point CORE_INTERNAL_BASE_URL at Core directly'
        : 'CORE_INTERNAL_SECRET matches Core, but the request is still rejected — check that CORE_INTERNAL_BASE_URL points at Core itself and not another service';
    }
    if (info.fingerprint_matches === false) {
      return 'CORE_INTERNAL_SECRET differs from the value configured on Core — copy Core\'s exact value into the Worker and redeploy';
    }
    return 'Core rejected the internal credential and returned no fingerprint verdict';
  } catch {
    return 'Core rejected the internal credential and its diagnostic endpoint is unreachable';
  }
}

/**
 * Validate the Worker → Core trust boundary before claiming queue jobs.
 * This prevents a mismatched deployment secret from exhausting retries and
 * permanently failing otherwise healthy inbound messages.
 */
async function ensureCoreAuthReady(): Promise<boolean> {
  const now = Date.now();
  if (coreAuthReady && now - lastCoreAuthCheckAt < CORE_AUTH_RECHECK_MS) return true;
  if (!coreAuthReady && now - lastCoreAuthCheckAt < CORE_AUTH_RECHECK_MS) return false;
  lastCoreAuthCheckAt = now;

  try {
    const response = await fetch(`${coreBaseUrl}/internal/channels/ready`, {
      headers: coreAuthHeaders(),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      coreAuthReady = false;
      let reason: string;
      if (response.status === 401 || response.status === 503) {
        const body = (await response.json().catch(() => ({}))) as { reason?: string };
        reason = await explainAuthFailure(body?.reason ?? null);
      } else if (response.status === 404) {
        reason = `Core at ${coreBaseUrl} has no /internal/channels/ready route — it is a stale deployment or not Core (${await describeCore()})`;
      } else {
        reason = `Core readiness returned HTTP ${response.status}`;
      }
      console.error(`[channels-worker] paused before claiming jobs: ${reason}`);
      return false;
    }
    const info = (await response.json().catch(() => ({}))) as CoreReadinessPayload;

    // Authentication alone is not readiness. An older Core can expose
    // /ready while lacking the handlers this worker needs. Fail closed before
    // claiming anything so valid jobs never consume retries against a stale
    // or incorrectly routed Core deployment. The required set is the SHARED
    // contract, so Core and Worker can never drift again.
    const verdict = evaluateCoreReadiness(info);
    if (!verdict.ready) {
      coreAuthReady = false;
      console.error(
        `[channels-worker] paused before claiming jobs: ${verdict.reason} (build=${verdict.build ?? 'unknown'})`,
      );
      return false;
    }

    if (!coreAuthReady) {
      console.log(
        `[channels-worker] Core authentication and route contract verified; queue processing enabled (build=${verdict.build ?? 'unknown'})`,
      );
    }
    coreAuthReady = true;
    return true;


  } catch (err: unknown) {
    coreAuthReady = false;
    // Name the ACTUAL transport failure. "unreachable" alone sent operators
    // hunting for secrets when the real cause is DNS (wrong container name /
    // different Docker network), a refused port, or a timeout.
    const failure = err as
      | { cause?: { code?: unknown }; code?: unknown; name?: unknown; message?: unknown }
      | null
      | undefined;
    const code = failure?.cause?.code || failure?.code || failure?.name || 'unknown';
    const hint =
      code === 'ENOTFOUND' || code === 'EAI_AGAIN'
        ? 'DNS could not resolve the host — the Worker is not on the same Docker network as Core, or the container name is wrong'
        : code === 'ECONNREFUSED'
          ? 'the host resolved but nothing is listening on that port — check Core\'s internal port (usually 3001)'
          : code === 'TimeoutError'
            ? 'the connection timed out after 5s — a firewall/proxy is dropping traffic to Core'
            : (failure?.message || String(err));
    console.error(
      `[channels-worker] paused before claiming jobs: Core is unreachable at ${coreBaseUrl} [${code}] — ${hint}`,
    );
    return false;
  }

}

/**
 * Marks failures that are the DEPLOYMENT's fault, not the job's: Core missing
 * the route (stale build / wrong service) or rejecting the credential. These
 * must never consume a job's retry budget.
 */
type InfrastructureError = Error & { infrastructure: true };

function isInfrastructureError(err: unknown): err is InfrastructureError {
  return !!err && (err as { infrastructure?: unknown }).infrastructure === true;
}

/** Asks Core which build answered and which internal routes it serves. */
async function describeCore(): Promise<string> {
  try {
    const response = await fetch(`${coreBaseUrl}/internal/channels/auth-diagnostic`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return `diagnostic HTTP ${response.status}`;
    const info = (await response.json()) as { service?: string; build?: string | null; routes?: string[] };
    if (info?.service !== CORE_INTERNAL_SERVICE_NAME) {
      return 'the URL does not point at Core — another service answered';
    }
    return `Core build=${info.build ?? 'unknown'} serves ${Array.isArray(info.routes) ? info.routes.length : 0} internal routes`;
  } catch {
    return 'diagnostic endpoint unreachable';
  }
}

/**
 * How long one call to Core may take. The worker runs its jobs one at a time,
 * so a call that never answers would hold every tenant's queue, past the
 * job's lease (LEASE_SECONDS) and into a second run of the same job.
 */
const CORE_CALL_TIMEOUT_MS = parseInt(process.env.CHANNELS_CORE_CALL_TIMEOUT_MS || '30000', 10);
// A media upload carries up to ~30 MB over the internal network.
const CORE_UPLOAD_TIMEOUT_MS = parseInt(process.env.CHANNELS_CORE_UPLOAD_TIMEOUT_MS || '90000', 10);

/**
 * Core's 404 answers that name a ROW that is gone (a deleted message, an
 * operation removed), not a route. No deployment fix brings the row back, so
 * the job must not wait for one: these end the job instead of requeueing it
 * for free, which used to loop forever. A missing route answers
 * `{ error: 'Not found' }` (server/index.ts) and stays an infrastructure error.
 */
export const CORE_GONE_ERRORS: ReadonlySet<string> = new Set(['unknown_message', 'unknown_operation']);

export type CoreGoneError = Error & { permanent: true; coreGone: string };

export function isCoreGone(err: unknown, code?: string): err is CoreGoneError {
  const gone = (err as { coreGone?: unknown } | null | undefined)?.coreGone;
  return typeof gone === 'string' && (code === undefined || gone === code);
}

/** The `error` of a JSON body, if the body is one. */
function jsonErrorCode(detail: string): string | null {
  try {
    const parsed = JSON.parse(detail) as { error?: unknown } | null;
    return typeof parsed?.error === 'string' ? parsed.error : null;
  } catch {
    return null;
  }
}

/** The failure of a non-2xx Core answer: gone, infrastructure, or plain. */
async function coreFailure(path: string, response: Response, detail: string, label: string): Promise<Error> {
  if (response.status === 404) {
    const code = jsonErrorCode(detail);
    if (code && CORE_GONE_ERRORS.has(code)) {
      return Object.assign(new Error(`core ${path}: ${code}`), { permanent: true, coreGone: code } as const);
    }
  }
  // 404 on a route this worker knows exists in the codebase means the Core
  // it is talking to is an OLDER deployment (or not Core at all). 401/503
  // mean the trust boundary broke mid-flight. Both are deployment problems.
  if (response.status === 404 || response.status === 401 || response.status === 503) {
    coreAuthReady = false;
    const explanation =
      label === 'post' && response.status === 404
        ? `Core at ${coreBaseUrl} does not expose ${path} — redeploy Core with the current build, or point CORE_INTERNAL_BASE_URL at the Core service (${await describeCore()})`
        : label === 'post'
          ? `Core rejected the internal credential on ${path} (HTTP ${response.status})`
          : `core ${path} unavailable [${response.status}] (${await describeCore()})`;
    return Object.assign(new Error(explanation), { infrastructure: true } as const);
  }
  return Object.assign(new Error(`core ${path} failed [${response.status}]: ${detail}`), { status: response.status });
}

/**
 * Whether a failed call to Core may succeed if made again: a transport error
 * (no status), a 5xx, a 429, or a deployment problem. A 4xx refusal of the
 * request itself will not.
 */
export function isTransientCoreFailure(err: unknown): boolean {
  if (isInfrastructureError(err)) return true;
  const status = (err as { status?: unknown } | null | undefined)?.status;
  return typeof status !== 'number' || status >= 500 || status === 429 || status === 408;
}

/**
 * For the report that queues a loop's next look: where Core cannot take it
 * now, nobody would start the loop again, so the job waits for Core instead
 * of using its retries up. Reading the same once more does no harm.
 */
function waitForCore(err: unknown): never {
  throw isTransientCoreFailure(err) ? Object.assign(err as Error, { infrastructure: true }) : err;
}

/**
 * The checkpoint a poll may move to: past every message it read, except that
 * it stops just before the first one Core could not store for a reason that
 * may pass (and that has tries left, yahooMail.ts). The poll used to move past
 * those too, and the mail was never read again. Re-reading the ones after it
 * is harmless: Core's upsert is idempotent on the message id.
 */
export function pollCheckpoint(lastUid: number | null, heldBackUids: number[]): number | null {
  if (!heldBackUids.length) return lastUid;
  const before = Math.min(...heldBackUids) - 1;
  // UIDs start at 1: nothing before the first one, so no checkpoint at all.
  return before >= 1 ? before : null;
}

async function coreCall<T = unknown>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${coreBaseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...coreAuthHeaders() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(CORE_CALL_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw await coreFailure(path, response, detail, 'post');
  }
  return (await response.json()) as T;
}


/** Authenticated GET against Core's internal boundary. */
async function coreGet<T = unknown>(path: string): Promise<T> {
  const response = await fetch(`${coreBaseUrl}${path}`, {
    headers: coreAuthHeaders(),
    signal: AbortSignal.timeout(CORE_CALL_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw await coreFailure(path, response, detail, 'get');
  }
  return (await response.json()) as T;
}

/**
 * Streams raw provider bytes to Core. This is the ONLY path by which provider
 * media crosses the network boundary; Core validates and persists it. A
 * failure is classified like any other call's (coreFailure).
 */
async function coreUpload<T = unknown>(path: string, bytes: Uint8Array, contentType: string): Promise<T> {
  const response = await fetch(`${coreBaseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': contentType, ...coreAuthHeaders() },
    body: Buffer.from(bytes),
    signal: AbortSignal.timeout(CORE_UPLOAD_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw await coreFailure(path.split('?')[0], response, detail, 'post');
  }
  return (await response.json()) as T;
}

/** Everything the provider executor is allowed to reach. */
function operationContext(): OperationContext {
  return {
    corePost: coreCall,
    coreGet,
    coreUpload,
    resolveToken: resolveIntegrationToken,
  };
}

/** Why the platform itself did not send a reply, as Core records it on the message. */
function notSentBecause(err: unknown): string | null {
  const reason = (err as { notSentBecause?: unknown } | null | undefined)?.notSentBecause;
  return typeof reason === 'string' ? reason : null;
}

/**
 * Switched off in Plugins since the reply or screen was queued. Core cancels
 * what still waits then (cancelStoppedDeliveries, server/services/channels/
 * outbound.ts); this is the last look, for a job already claimed or queued by
 * a process that had not heard of the switch. What cannot be read stops nothing.
 */
async function isSwitchedOff(installationId: string): Promise<boolean> {
  const { data, error } = await sb
    .from('workspace_plugin_installations')
    .select('status')
    .eq('id', installationId)
    .maybeSingle<{ status: string | null }>();
  if (error) console.warn('[channels-worker] plugin switch unreadable, sending anyway:', error.message);
  return !error && data?.status === 'disabled';
}

/** There is no account to send from any more: said as it is, not as an attempt that failed. */
const NOT_CONNECTED = { permanent: true, notSentBecause: 'not_connected' } as const;

/**
 * Resolves a provider credential for an integration. Read-only, server-side.
 * `send` is for what goes out to a customer: refused while the plugin is
 * switched off, where connecting, repairing and checking it still work.
 * `refused` is a credential the provider would not take: X's tokens end, and
 * the next one is answered then (./xAccessToken.ts).
 */
async function resolveIntegrationToken(
  integrationId: string,
  secretKey: string,
  purpose: CredentialPurpose | 'send' = 'use',
  refused?: string,
): Promise<string> {
  const { data: integration, error } = await sb
    .from('channel_integrations')
    .select('installation_id,status')
    .eq('id', integrationId)
    .maybeSingle<{ installation_id: string; status: string | null }>();
  if (error) throw new Error(`integration lookup failed: ${error.message}`);
  if (!integration) throw Object.assign(new Error('integration not found'), NOT_CONNECTED);
  if (purpose !== 'disconnect' && integration.status === 'disconnected') {
    throw Object.assign(new Error('integration disconnected'), NOT_CONNECTED);
  }
  if (purpose === 'disconnect' && integration.status === 'connected') {
    throw Object.assign(new Error('integration connected again'), { permanent: true });
  }
  if (purpose === 'send' && (await isSwitchedOff(integration.installation_id))) {
    throw Object.assign(new Error('plugin_paused'), { permanent: true, notSentBecause: 'plugin_paused' });
  }

  if (secretKey === botProvider('x').secretKeys.live && purpose !== 'disconnect') {
    return freshXCredential({ sb, masterKey, installationId: integration.installation_id, secretKey }, refused);
  }

  const { data: secret, error: secretError } = await sb
    .from('plugin_secrets')
    .select('algorithm,nonce,ciphertext,auth_tag')
    .eq('installation_id', integration.installation_id)
    .eq('secret_key', secretKey)
    .maybeSingle<Pick<SecretEnvelope, 'algorithm' | 'nonce' | 'ciphertext' | 'auth_tag'>>();
  if (secretError) throw new Error(`credential lookup failed: ${secretError.message}`);
  if (!secret) throw Object.assign(new Error('credential missing'), NOT_CONNECTED);

  return decryptPluginSecret(secret, masterKey);
}

/** Jobs that carry out a provider operation Core is waiting for. */
function operationIdOf(job: ChannelJob): string | null {
  if (job.job_type !== 'provider_operation' && !/_(profile_sync|webhook_repair)$/.test(job.job_type)) return null;
  const id = (job.payload as { operation_id?: unknown } | null)?.operation_id;
  return typeof id === 'string' && id ? id : null;
}

/** Outbound jobs that carry a canonical `conversation_messages` row. */
function isOutboundMessageJob(jobType: string): boolean {
  return /_outbound_(message|media)$/.test(jobType);
}

/**
 * The code a reply that did not go out carries on its message
 * (`channel_delivery_error`). `shared/channels/deliveryFailure.ts` turns it
 * into what the operator reads, so a new ending belongs there too.
 */
function outboundFailureCode(job: ChannelJob, err: unknown): string {
  const code = (kind: string | number) => `${job.provider}_${kind}`;
  if ((err as { channelDisconnected?: unknown } | null)?.channelDisconnected === true) return code('disconnected');
  const refusal = err instanceof TelegramApiError ? err : null;
  if (refusal) {
    // 190: Meta's own code for an access token it no longer takes.
    if (refusal.httpStatus === 401 || refusal.errorCode === 190) return code(401);
    if (refusal.errorCode === 131047 || /outside (of )?(the )?allowed window/i.test(refusal.message)) return code('window_closed');
    // Telegram and Bale say it with a bare 403, Meta with 551, X in words.
    if (refusal.errorCode === 551 || /permission to DM|cannot send messages to this user/i.test(refusal.message)) return code('blocked');
    if (refusal.httpStatus === 403) return code(403);
  }
  // A reply with files that ended before the last of them was out.
  const files = (job.payload as ChannelJobPayload | null)?.attachments;
  if (/_outbound_media$/.test(job.job_type) && Array.isArray(files)
    && (Number(job.payload?.[OUTBOUND_MEDIA_NEXT]) || 0) < files.length) return code('file');
  return refusal ? code(refusal.httpStatus) : code('retries_exhausted');
}

/**
 * The code a reply that did not go out carries on its message
 * (`channel_delivery_error`): what `shared/channels/deliveryFailure.ts` turns
 * into what the operator reads, so a new ending belongs there too.
 */
function deliveryFailureCode(job: ChannelJob, err: unknown): string {
  const refusal = err instanceof TelegramApiError ? err : null;
  const code = notSentBecause(err) ?? (refusal && providerErrorCode(job.provider, refusal));
  if (code && pluginErrorKeyOf(code)) return code;
  // Nothing more was said, and the reply ended before the last of its files was out.
  const { attachments, outbound_media_next } = (job.payload ?? {}) as ChannelJobPayload;
  if (/_outbound_media$/.test(job.job_type) && Array.isArray(attachments)
    && (Number(outbound_media_next) || 0) < attachments.length) return `${job.provider}_file`;
  return code ?? `${job.provider}_retries_exhausted`;
}

/** Reports a delivery outcome to Core, which owns the canonical message row. */
async function reportOutbound(
  job: ChannelJob,
  messageId: string | null,
  outcome: 'sent' | 'failed',
  externalMessageId: number | string | null,
  errorCode: string | null,
): Promise<void> {
  if (!messageId || !job.integration_id) return;
  try {
    await coreCall('/internal/channels/outbound-result', {
      provider: job.provider,
      integration_id: job.integration_id,
      workspace_id: job.workspace_id,
      message_id: messageId,
      outcome,
      external_message_id: externalMessageId,
      error_code: errorCode,
    });
  } catch (err) {
    // The message row is gone (its conversation was deleted): there is
    // nothing left to record the outcome on, and no retry changes that.
    if (isCoreGone(err, 'unknown_message')) {
      console.warn(`[channels-worker] job ${job.id}: message ${messageId} no longer exists; its ${outcome} outcome is not recorded`);
      return;
    }
    throw err;
  }
}

/** Tells Core why a screen or a button could not be sent. */
async function reportRefusedAction(job: ChannelJob, err: TelegramApiError): Promise<void> {
  if (!job.integration_id) return;
  await coreCall('/internal/channels/outbound-result', {
    provider: job.provider,
    integration_id: job.integration_id,
    workspace_id: job.workspace_id,
    outcome: 'failed',
    error_code: providerErrorCode(job.provider, err),
  });
}

/**
 * Job payload markers of a chat reply (text or media) that reached the
 * provider. Also read by tests.
 *
 * Sending and reporting to Core used to be one retried unit, so a report Core
 * did not take (a deploy's 503, a timeout) sent the customer the same message
 * again on every retry. The job's own row now says how far its delivery got
 * (markChannelJob, fenced by the claim), and a later run of the same job goes
 * on from there:
 *   - OUTBOUND_SENT: the whole reply went out; OUTBOUND_EXTERNAL_ID is the
 *     provider's id of it. Only the report is left.
 *   - OUTBOUND_REFUSED: the provider said no, for good; this is the code that
 *     is reported. Only the report is left.
 *   - OUTBOUND_TEXT_LEFT: a text of several messages (channels/providers/
 *     replyParts.ts) went out up to here, and this is the rest.
 *   - OUTBOUND_MEDIA_NEXT: for a media reply, how many of its attachments
 *     went out, so a retry after the second one failed starts at the second.
 *   - OUTBOUND_ACTION_NEXT: for the bot's own screens, how many of them did.
 * A crash in the instant between the provider's answer and the mark can still
 * repeat one message; nothing short of the provider's own idempotency closes
 * that, and none of these providers offers one.
 */
export { OUTBOUND_SENT };
export const OUTBOUND_EXTERNAL_ID = 'outbound_external_message_id';
export const OUTBOUND_REFUSED = 'outbound_refused';
export const OUTBOUND_TEXT_LEFT = 'outbound_text_left';
export const OUTBOUND_MEDIA_NEXT = 'outbound_media_next';
export const OUTBOUND_ACTION_NEXT = 'outbound_action_next';
/** What earlier attempts of a provider operation's job got done (OperationJob). */
const OPERATION_PROGRESS = 'operation_progress';

/** Renews the claim on a job whose work takes long; it must still be ours. */
async function keepClaim(job: ChannelJob): Promise<void> {
  await markOutboundProgress(job, {});
}

/** Records progress on the job; the claim must still be ours. */
async function markOutboundProgress(job: ChannelJob, patch: Record<string, unknown>): Promise<void> {
  let held: boolean;
  try {
    held = await markChannelJob(sb, job, patch, LEASE_SECONDS);
  } catch {
    // One more try for a database hiccup; failing that, the retry may repeat
    // what was just sent, which is no worse than before.
    held = await markChannelJob(sb, job, patch, LEASE_SECONDS).catch((markErr) => {
      console.error(`[channels-worker] job ${job.id}: could not record the send:`, (markErr as Error)?.message || markErr);
      return true;
    });
  }
  if (!held) throw leaseLostError(job);
}

/**
 * Carries one chat reply out and tells Core what came of it. `send` answers
 * the provider's id of the message. What the provider said is written on the
 * job before Core hears it: where Core cannot take the report, the next run
 * makes the report and nothing else.
 */
async function deliverReply(job: ChannelJob, send: () => Promise<number | string | null>): Promise<void> {
  const outcome = () => (job.payload ?? {}) as ChannelJobPayload;
  const messageId = outcome().message_id ?? null;

  if (!outcome().outbound_sent_at && !outcome().outbound_refused) {
    try {
      const externalId = await send();
      await markOutboundProgress(job, { [OUTBOUND_SENT]: new Date().toISOString(), [OUTBOUND_EXTERNAL_ID]: externalId });
    } catch (err) {
      if (!(err instanceof TelegramApiError) || err.retryable) throw err;
      const code = deliveryFailureCode(job, err);
      await markOutboundProgress(job, { [OUTBOUND_REFUSED]: code });
      await reportOutbound(job, messageId, 'failed', null, code);
      throw err;
    }
  }

  const refused = outcome().outbound_refused;
  if (refused) {
    const code = String(refused);
    await reportOutbound(job, messageId, 'failed', null, code);
    throw new TelegramApiError(`refused on an earlier run: ${code}`, 0, null, null, false, code);
  }
  await reportOutbound(job, messageId, 'sent', externalIdOf(outcome().outbound_external_message_id), null);
}

/**
 * Mailbox replies (Gmail, Yahoo) report to their own route, keyed by the
 * `email_messages` row, not to the chat route above: their `message_id` is
 * the RFC Message-ID header, which that route would refuse.
 */
const MAIL_RESULT_ROUTES: Partial<Record<string, string>> = {
  gmail_outbound_message: '/internal/channels/gmail/outbound-result',
  yahoo_outbound_message: '/internal/channels/yahoo/outbound-result',
};

async function reportMailOutbound(
  job: ChannelJob,
  outcome: 'sent' | 'failed',
  extra: Record<string, unknown> = {},
): Promise<void> {
  const route = MAIL_RESULT_ROUTES[job.job_type];
  const emailMessageId = String((job.payload as ChannelJobPayload | null)?.email_message_id || '');
  if (!route || !emailMessageId) return;
  await coreCall(route, {
    email_message_id: emailMessageId,
    integration_id: job.integration_id,
    outcome,
    ...extra,
  });
}

/** Also read by tests: the job payload markers sendMailAtMostOnce writes. */
export { MAIL_SEND_ACCEPTED, MAIL_SEND_STARTED };

/**
 * The claim on this job is gone (its lease ran out and another run may hold
 * it). Nothing more is done with it here: not failed, not reported.
 */
function leaseLostError(job: ChannelJob): Error {
  return Object.assign(new Error(`lost the claim on job ${job.id}`), { leaseLost: true } as const);
}

function isLeaseLost(err: unknown): boolean {
  return !!err && (err as { leaseLost?: unknown }).leaseLost === true;
}

/**
 * Hands one mailbox reply to its provider at most once.
 *
 * A job runs again after a failed report to Core, a worker restart or an
 * expired lease, and each run used to send the mail again. The job's own row
 * now says how far an earlier run got (markChannelJob, fenced by the claim):
 *   - accepted: the provider took the mail. Only the report is retried.
 *   - started, not accepted: a run handed the mail over and never learnt the
 *     answer. It may have gone out, so it is not sent again; the reply fails
 *     with `send_outcome_unknown` and the operator decides.
 *   - neither: everything that can fail before the send (token, attachments)
 *     runs first and may be retried freely.
 * A send the provider definitely refused clears the start mark, so the retry
 * sends for real.
 */
async function sendMailAtMostOnce(
  job: ChannelJob,
  prepare: () => Promise<() => Promise<{ threadId?: string | null } | void>>,
): Promise<void> {
  const payload = (job.payload ?? {}) as ChannelJobPayload;
  if (payload.mail_send_accepted_at) {
    await reportMailOutbound(job, 'sent');
    return;
  }
  if (payload.mail_send_started_at) {
    throw Object.assign(
      new Error('send_outcome_unknown: an earlier attempt handed this mail to the provider without learning the result; it may have been sent, check the Sent folder'),
      { permanent: true },
    );
  }

  const send = await prepare();
  if (!(await markChannelJob(sb, job, { [MAIL_SEND_STARTED]: new Date().toISOString() }, LEASE_SECONDS))) {
    throw leaseLostError(job);
  }
  let sent: { threadId?: string | null } | void;
  try {
    sent = await send();
  } catch (err) {
    // No answer is not a refusal: Yahoo's connection ending after the whole
    // message was written, or Gmail's call timing out or dropping, may have
    // delivered it.
    const unanswered = err instanceof YahooSmtpSendError
      ? err.maybeDelivered
      : err instanceof GmailError && (err.code === 'gmail_timeout' || err.code === 'gmail_network_error');
    if (unanswered) {
      throw Object.assign(
        new Error(`send_outcome_unknown: the provider did not answer after the mail was handed over (${(err as Error & { detail?: string }).detail || (err as Error).message})`),
        { permanent: true },
      );
    }
    await markChannelJob(sb, job, { [MAIL_SEND_STARTED]: null }, LEASE_SECONDS).catch(() => false);
    throw err;
  }
  // Best effort: the start mark alone already keeps it from going out twice.
  const accepted = { [MAIL_SEND_ACCEPTED]: new Date().toISOString() };
  await markChannelJob(sb, job, accepted, LEASE_SECONDS)
    .catch(() => markChannelJob(sb, job, accepted, LEASE_SECONDS))
    .catch((markErr) => console.error(`[channels-worker] job ${job.id}: could not record the accepted send:`, (markErr as Error)?.message || markErr));
  await reportMailOutbound(job, 'sent', sent && sent.threadId !== undefined ? {
    // Only meaningful (and only accepted by Core) for a brand-new Gmail
    // thread that started with a `pending-` placeholder id.
    local_thread_id: payload.local_thread_id ? String(payload.local_thread_id) : null,
    gmail_thread_id: sent.threadId || null,
  } : {});
}

// An attachment Core serves for a queued reply: a few MB over the internal
// network, so a minute is generous; a stalled read must not hold the job.
const MAIL_ATTACHMENT_TIMEOUT_MS = 60_000;

/**
 * The files of a queued mailbox reply, read in full before anything is sent.
 * A file that cannot be read fails the job (and, once out of retries, the
 * reply, visibly) instead of the mail going out without it. Core serves each
 * one by id from the storage provider that is primary now
 * (/mail/outbound-attachment), so neither a private bucket nor a provider
 * with no public URL is a problem. Jobs queued before that carry a URL only.
 */
async function readMailAttachments(
  job: ChannelJob,
  raw: unknown,
): Promise<Array<{ filename: string; contentType: string; bytes: Buffer }>> {
  const list: OutboundAttachmentPayload[] = Array.isArray(raw) ? raw : [];
  const files: Array<{ filename: string; contentType: string; bytes: Buffer }> = [];
  for (const att of list) {
    const filename = String(att?.filename || 'attachment');
    const contentType = String(att?.content_type || 'application/octet-stream');
    const attachmentId = att?.attachment_id ? String(att.attachment_id) : '';
    let bytes: Buffer;
    if (attachmentId) {
      bytes = await coreDownload('/internal/channels/mail/outbound-attachment', {
        email_message_id: String((job.payload as ChannelJobPayload | null)?.email_message_id || ''),
        attachment_id: attachmentId,
      });
    } else {
      const url = String(att?.url ?? '');
      if (!/^https?:\/\//i.test(url)) {
        throw Object.assign(new Error(`attachment_unreadable: ${filename} has no address to read it from`), { permanent: true });
      }
      const res = await fetch(url, { signal: AbortSignal.timeout(MAIL_ATTACHMENT_TIMEOUT_MS) }).catch((err: unknown) => {
        throw new Error(`attachment_unreadable: ${filename} (${(err as Error)?.name === 'TimeoutError' ? 'timed out' : (err as Error)?.message || err})`);
      });
      if (!res.ok) throw new Error(`attachment_unreadable: ${filename} (HTTP ${res.status})`);
      bytes = Buffer.from(await res.arrayBuffer());
    }
    files.push({ filename, contentType, bytes });
  }
  return files;
}

/**
 * The /mail/outbound-attachment answer: the file's bytes. 410 means the file
 * or its row is gone, which no retry fixes.
 */
async function coreDownload(path: string, body: unknown): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetch(`${coreBaseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...coreAuthHeaders() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(MAIL_ATTACHMENT_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`attachment_unreadable: ${(err as Error)?.name === 'TimeoutError' ? 'Core did not send the file in time' : (err as Error)?.message || err}`);
  }
  if (response.status === 401 || response.status === 404 || response.status === 503) {
    coreAuthReady = false;
    throw Object.assign(new Error(`core ${path} unavailable [${response.status}]`), { infrastructure: true } as const);
  }
  if (response.status === 410) {
    throw Object.assign(new Error('attachment_unreadable: the file is no longer stored'), { permanent: true });
  }
  if (!response.ok) throw new Error(`attachment_unreadable: core ${path} failed [${response.status}]`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * The `channel_jobs.payload` fields the handlers below read. Payloads are
 * written by Core per job type, so every field is optional and anything not
 * already narrowed by its consumer stays `unknown`.
 */
type ChannelJobPayload = {
  update?: unknown;
  self_user_id?: unknown;
  since?: unknown;
  failures?: unknown;
  start_history_id?: unknown;
  email_message_id?: unknown;
  email_address?: unknown;
  since_uid?: unknown;
  uid_validity?: unknown;
  spam_since_uid?: unknown;
  held?: unknown;
  spam_held?: unknown;
  spam_uid_validity?: unknown;
  from_email?: unknown;
  from_name?: unknown;
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  subject?: unknown;
  text_body?: unknown;
  html_body?: unknown;
  in_reply_to?: unknown;
  references?: unknown;
  gmail_thread_id?: unknown;
  local_thread_id?: unknown;
  chat_id?: number | string;
  text?: unknown;
  message_id?: string | null;
  attachments?: unknown;
  operation_id?: unknown;
  actions?: unknown;
  mail_send_started_at?: unknown;
  mail_send_accepted_at?: unknown;
  outbound_sent_at?: unknown;
  outbound_external_message_id?: unknown;
  outbound_refused?: unknown;
  outbound_text_left?: unknown;
  outbound_media_next?: unknown;
  outbound_action_next?: unknown;
};

/** The provider's id of a message; none for 0, which stands for an id nobody told us. */
function externalIdOf(value: unknown): number | string | null {
  return (typeof value === 'number' || typeof value === 'string') && value ? value : null;
}

/** One entry of an outbound job's `attachments` array (untrusted JSON). */
type OutboundAttachmentPayload = {
  attachment_id?: unknown;
  url?: unknown;
  public_url?: unknown;
  path?: unknown;
  kind?: unknown;
  filename?: unknown;
  content_type?: unknown;
  file_name?: unknown;
  mime_type?: unknown;
} | null | undefined;

/**
 * Fetches the file of a reply from Core.
 *
 * Core is always reachable from the worker (that is how jobs are claimed), so
 * its base is the most reliable candidate of all. Domain-change resilience:
 * the relative signed path is also tried against these bases in case the
 * absolute host stored at enqueue time is no longer reachable — but ONLY when
 * it is exactly the signed media route Core mints (see ./outboundMedia.ts).
 */
async function downloadAttachment(attachment: OutboundAttachmentPayload): Promise<Uint8Array> {
  const coreBases = [coreBaseUrl, process.env.INTERNAL_API_BASE_URL, process.env.API_BASE_URL];
  const trustedOrigins = trustedCoreOrigins(coreBases);
  const fetchErrors: string[] = [];
  for (const candidate of outboundMediaCandidates(attachment, internalBaseList(coreBases))) {
    try {
      // SSRF-guarded, redirect-validated, byte-capped download.
      return await fetchOutboundMediaCandidate(candidate, { trustedOrigins, maxBytes: OUTBOUND_MEDIA_MAX_BYTES });
    } catch (e: unknown) {
      // Never echo the signed query string into logs/job errors.
      const reason = (e as { message?: unknown } | null | undefined)?.message || e;
      fetchErrors.push(`${candidate.replace(/\?.*$/, '')} → ${reason}`);
    }
  }
  // Falling back to URL delivery here is pointless: the provider would fetch
  // the very host we just failed to reach and answer "failed to get HTTP URL
  // content". Fail loudly and retry.
  throw new Error(`attachment_fetch_failed: ${fetchErrors.join(' | ')}`);
}

/** What Core's `upsert-thread-message` endpoints answer with. */
type UpsertThreadMessageResult = {
  is_new_message?: boolean;
  message_id?: unknown;
  /** Of a message Core knew already: the files it has of it. An older Core does not say. */
  stored_attachments?: Array<{ filename: string; content_id: string | null }>;
  /** Why nothing was stored: `plugin_paused` once the mailbox is switched off in Plugins. */
  reason?: string;
} | null;

async function handleJob(job: ChannelJob): Promise<void> {
  const payload = (job.payload ?? {}) as ChannelJobPayload;

  // Every Telegram-compatible bot channel shares these handlers; the API root
  // and capability flags come from the provider descriptor, never from a
  // branch in the handler body. Gmail and Yahoo are not bot-dialect
  // providers at all — `botProvider()` throws for them — so this whole
  // setup is skipped for their job types and resolved lazily inside their
  // own case blocks below instead.
  const isBotDialectJob = job.provider !== 'gmail' && job.provider !== 'yahoo';
  const bot = isBotDialectJob ? findBotProvider(job.provider) : null;
  // Protocol translation lives behind this dispatcher; handlers below stay
  // dialect-agnostic (Telegram Bot API and WhatsApp Cloud alike).
  const api = isBotDialectJob ? botApiFor(job.provider) : (null as unknown as ReturnType<typeof botApiFor>);
  const credential = async (integrationId: string, purpose: 'use' | 'send' = 'use') => {
    const { secretKeys, apiRoot } = botProvider(job.provider);
    const resolve = (refused?: string) => resolveIntegrationToken(integrationId, secretKeys.live, purpose, refused);
    return { token: await resolve(), apiRoot, renew: resolve };
  };

  switch (job.job_type) {
    // ── Inbound ───────────────────────────────────────────────────────
    case 'telegram_inbound_event':
    case 'telegram_inbound_media':
    case 'bale_inbound_event':
    case 'bale_inbound_media':
    case 'whatsapp_inbound_event':
    case 'instagram_inbound_event':
    case 'instagram_inbound_media':
    case 'whatsapp_inbound_media': {
      // Media arrives inside the same update envelope; Core normalizes both
      // and owns attachment persistence, so the worker only forwards.
      await coreCall('/internal/channels/process-inbound', {
        provider: job.provider,
        integration_id: job.integration_id,
        workspace_id: job.workspace_id,
        update: payload.update ?? {},
      });
      return;
    }

    // ── X inbound (self-rescheduling poll, X does not call us) ─────────
    case 'x_poll_dm_events': {
      if (!job.integration_id) throw Object.assign(new Error('poll job without integration'), { permanent: true });
      let selfUserId = String(payload.self_user_id ?? '');
      let since = typeof payload.since === 'string' ? payload.since : null;
      let delayMs = X_POLL_INTERVAL_MS;
      let received = false;
      let oldKeys = false;
      let failures = 0;
      let trouble: XPollTrouble | null = null;

      try {
        // Disconnected, or removed: a permanent error, and the loop ends here.
        const account = await credential(job.integration_id);
        // Keys name their own account. The id in the job comes second: a loop
        // seeded by an earlier build carries it rounded, and would take the
        // account's own messages for a customer's.
        selfUserId = xAccountId(account.token) ?? selfUserId;
        oldKeys = parseXCredential(account.token).kind === 'oauth1';
        const { events, pages, complete } = await pollDmEvents(account, since);
        delayMs = nextLookAfter(pages, X_POLL_INTERVAL_MS);
        if (!complete) console.warn(`[channels-worker] x: more came since ${since} than one look can fetch; the oldest are left out`);
        // A long reading used the lease up: it starts anew before the messages are handed over.
        if (pages > 1) await keepClaim(job);

        let heldBack = false;
        const enough = Date.now() + HAND_OVER_MS;
        for (const event of events) {
          if (Date.now() > enough) break;
          const [update] = xDmEventsToBotUpdates([event], selfUserId);
          try {
            if (update) {
              const answer = await coreCall<{ accepted?: boolean } | null>('/internal/channels/process-inbound', {
                provider: job.provider,
                integration_id: job.integration_id,
                workspace_id: job.workspace_id,
                update,
              });
              received ||= answer?.accepted !== false;
            }
          } catch (err) {
            console.error('[channels-worker] x message not taken over:', redactToken(String((err as Error).message)));
            // Core is not there: the rest waits with this one.
            if (typeof (err as { status?: unknown }).status !== 'number') break;
            // This one is read again, while the ones after it go on (Core
            // takes each only once); but not for ever.
            heldBack ||= isTransientCoreFailure(err) && isNewerXEvent(event.id, xEventIdAt(Date.now() - HOLD_BACK_MS));
          }
          if (!heldBack) since = event.id;
        }
      } catch (err) {
        if ((err as { permanent?: unknown }).permanent === true || isLeaseLost(err)) throw err;
        failures = (Number(payload.failures) || 0) + 1;
        trouble = xPollTrouble(err, failures, X_POLL_INTERVAL_MS);
        console.error(`[channels-worker] x poll failed (${failures} in a row):`, redactToken(String((err as Error).message)));
      }

      // CORE OWNS EVERY CANONICAL WRITE, `channel_jobs` included: it keeps
      // what this look came to and queues the next one.
      await coreCall('/internal/channels/x/reschedule-poll', {
        integration_id: job.integration_id,
        workspace_id: job.workspace_id,
        self_user_id: selfUserId,
        delay_ms: trouble?.delayMs ?? delayMs,
        since,
        received,
        error_code: trouble?.errorCode ?? null,
        failures,
        old_keys: oldKeys,
      }).catch(waitForCore);
      return;
    }

    // ── Gmail (Email Inbox) — retired. The inbox is read live from Gmail
    // and no email content is imported (docs/EMAIL_INBOX_ARCHITECTURE.md);
    // Core turns Pub/Sub pushes into content-free change signals itself.
    // Jobs queued before that change are drained here without fetching mail.
    case 'gmail_sync_inbox': {
      return;
    }

    // ── Gmail outbound — legacy queued replies only. New replies are sent
    // by Core in the request that composes them; this drains jobs enqueued
    // before that change. ───────────────────────────────────────────────
    case 'gmail_outbound_message': {
      if (!job.integration_id) throw Object.assign(new Error('gmail outbound without integration'), { permanent: true });
      const integrationId = job.integration_id;
      if (!payload.email_message_id) return;

      await sendMailAtMostOnce(job, async () => {
        const ga = createGmailAdapter(gmailOAuthConfigOrThrow());
        const refreshToken = await resolveIntegrationToken(integrationId, GMAIL_REFRESH_TOKEN_KEY, 'send');
        const { accessToken } = await ga.refreshAccessToken(refreshToken);
        const attachments: GmailOutboundMessage['attachments'] = await readMailAttachments(job, payload.attachments);

        const outbound: GmailOutboundMessage = {
          from: { email: String(payload.from_email || ''), name: payload.from_name ? String(payload.from_name) : null },
          to: (Array.isArray(payload.to) ? payload.to : []).map((email: string) => ({ email })),
          cc: (Array.isArray(payload.cc) ? payload.cc : []).map((email: string) => ({ email })),
          bcc: (Array.isArray(payload.bcc) ? payload.bcc : []).map((email: string) => ({ email })),
          subject: String(payload.subject || ''),
          textBody: String(payload.text_body || ''),
          htmlBody: payload.html_body ? String(payload.html_body) : null,
          inReplyTo: payload.in_reply_to ? String(payload.in_reply_to) : null,
          references: Array.isArray(payload.references) ? payload.references.map(String) : [],
          attachments,
          messageId: payload.message_id ? String(payload.message_id) : undefined,
        };
        const gmailThreadId = payload.gmail_thread_id ? String(payload.gmail_thread_id) : undefined;
        return async () => {
          const result = await ga.sendMessage(accessToken, outbound, gmailThreadId);
          return { threadId: result.threadId || null };
        };
      });
      return;
    }

    // ── Yahoo Mail — self-rescheduling IMAP poll, no push webhook
    // available for third-party apps (mirrors x_poll_dm_events exactly). ──
    case 'yahoo_poll_inbox': {
      if (!job.integration_id) throw Object.assign(new Error('yahoo poll without integration'), { permanent: true });
      const emailAddress = String(payload.email_address || '');
      if (!emailAddress) throw Object.assign(new Error('yahoo poll job without email_address'), { permanent: true });

      // Each folder's checkpoint is its last UID with the numbering
      // (UIDVALIDITY) it was read under: the two only ever move together.
      const numberOr = (value: unknown) => (typeof value === 'number' ? value : null);
      let sinceUid = numberOr(payload.since_uid);
      let uidValidity = numberOr(payload.uid_validity);
      let spamSinceUid = numberOr(payload.spam_since_uid);
      let spamUidValidity = numberOr(payload.spam_uid_validity);
      // The mails that hold a checkpoint back, and how often each was tried.
      const held: Record<'inbox' | 'spam', HeldMail[]> = { inbox: heldMails(payload.held), spam: heldMails(payload.spam_held) };
      let nextPollMs = YAHOO_POLL_INTERVAL_MS;
      let failures = 0;
      let errorCode: string | null = null;
      const yahooCfg = yahooOAuthConfigOrThrow();
      const ya = createYahooAdapter(yahooCfg);
      // Disconnected, or removed: a permanent error, and the loop ends here.
      const refreshToken = await resolveIntegrationToken(job.integration_id, YAHOO_REFRESH_TOKEN_KEY);

      // `replyOnly`: a message from the spam folder, which Core keeps only
      // when it answers one of this mailbox's threads. `contentMissing`: the
      // row that stands for a mail Core could not store.
      const storeMessage = (msg: YahooParsedMessage, replyOnly: boolean, contentMissing = false) => {
        const participants = Array.from(
          new Set([msg.fromAddress, ...msg.toAddresses, ...msg.ccAddresses].filter(Boolean) as string[]),
        ).map((email) => ({ email }));

        return coreCall<UpsertThreadMessageResult>('/internal/channels/yahoo/upsert-thread-message', {
          integration_id: job.integration_id,
          workspace_id: job.workspace_id,
          subject: contentMissing && msg.subject ? cutText(msg.subject, 500) : msg.subject,
          participants: contentMissing ? participants.slice(0, 100) : participants,
          ...(replyOnly ? { reply_only: true } : {}),
          ...(contentMissing ? { content_missing: true } : {}),
          message: {
            external_message_id: msg.messageIdHeader || `yahoo-uid-${msg.uid}`,
            in_reply_to: msg.inReplyTo,
            references: msg.references,
            from_address: msg.fromAddress || 'unknown@unknown',
            reply_to_addresses: msg.replyToAddresses,
            to_addresses: contentMissing ? msg.toAddresses.slice(0, 100) : msg.toAddresses,
            cc_addresses: contentMissing ? [] : msg.ccAddresses,
            bcc_addresses: contentMissing ? [] : msg.bccAddresses,
            text_body: contentMissing ? null : msg.textBody,
            html_body: contentMissing ? null : msg.htmlBody,
            snippet: contentMissing ? null : msg.snippet,
            sent_at: msg.date || new Date().toISOString(),
          },
        });
      };

      // The bytes travel as bytes, the file's own type in the query: Core
      // would parse a body labelled JSON, and a header cannot carry every
      // type a mail names.
      const sendFile = (messageId: string, att: YahooAttachmentRef, bytes: Uint8Array, extra: Record<string, string> = {}) => {
        const qs = new URLSearchParams({
          message_id: messageId,
          filename: att.filename,
          content_type: att.contentType.slice(0, 200),
          ...(att.contentId ? { content_id: att.contentId } : {}),
          ...extra,
        });
        return coreUpload(`/internal/channels/yahoo/attachment-ingest?${qs.toString()}`, bytes, 'application/octet-stream');
      };

      // Throws while something of the mail may still be stored by another
      // try. On the last one, a file that cannot be sent is noted as missing.
      // False when Yahoo was switched off in Plugins while this poll ran:
      // nothing was stored, so the checkpoint stays before this mail.
      const syncMessage = async (msg: YahooParsedMessage, replyOnly: boolean, lastTry: boolean): Promise<boolean> => {
        if (msg.unreadable) throw Object.assign(new Error('the mail could not be read'), { status: 422 });
        const upsertResult = await storeMessage(msg, replyOnly);
        if (upsertResult?.reason === 'plugin_paused') return false;
        if (!upsertResult?.message_id || !msg.attachments.length) return true;
        const messageId = String(upsertResult.message_id);
        const stored = upsertResult.is_new_message ? [] : upsertResult.stored_attachments;
        if (!stored || stored.length >= msg.attachments.length) return true;

        let waiting: unknown = null;
        for (const att of withDistinctNames(msg.attachments)) {
          if (stored.some((s) => s.filename === att.filename && s.content_id === att.contentId)) continue;
          try {
            await sendFile(messageId, att, att.content);
          } catch (attErr) {
            console.error('[channels-worker] yahoo attachment ingest failed:', (attErr as Error)?.message || attErr);
            if (isTransientCoreFailure(attErr) && !lastTry) {
              waiting = attErr;
              continue;
            }
            await sendFile(messageId, att, new Uint8Array(), { failed: '1', size_bytes: String(att.sizeBytes) }).catch((noteErr) => {
              console.error('[channels-worker] yahoo missing attachment not noted:', (noteErr as Error)?.message || noteErr);
            });
          }
        }
        if (waiting) throw waiting;
        return true;
      };

      // A mail that can never be stored, or ran out of tries: the poll goes on
      // past it, and a row in its place tells the team that it is missing.
      const passOver = async (msg: YahooParsedMessage, replyOnly: boolean, reason: unknown) => {
        const which = `mailbox ${job.integration_id}${replyOnly ? ' (spam folder)' : ''}, uid ${msg.uid}`;
        console.error(`[channels-worker] yahoo mail passed over, not stored: ${which}:`, (reason as Error)?.message || reason);
        await storeMessage(msg, replyOnly, true).catch((err) => {
          console.error(`[channels-worker] yahoo missing mail not noted: ${which}:`, (err as Error)?.message || err);
        });
      };

      try {
        const { accessToken } = await ya.refreshAccessToken(refreshToken);
        const inbox = await pollYahooInbox(emailAddress, accessToken, {
          sinceUid,
          uidValidity,
          maxMessages: 25,
          spam: { sinceUid: spamSinceUid, uidValidity: spamUidValidity },
        });
        const { spam } = inbox;

        const heldBack: { inbox: number[]; spam: number[] } = { inbox: [], spam: [] };
        for (const [folder, read] of [['inbox', inbox], ['spam', spam]] as const) {
          if (!read) continue;
          const replyOnly = folder === 'spam';
          const known = held[folder].filter((h) => h.uid_validity === read.uidValidity);
          const again: HeldMail[] = [];
          const paused: number[] = [];
          for (const msg of read.messages) {
            const tries = (known.find((h) => h.uid === msg.uid)?.tries ?? 0) + 1;
            try {
              if (!(await syncMessage(msg, replyOnly, tries >= YAHOO_MAIL_MAX_TRIES))) {
                // Not a try: read again once the plugin is on.
                paused.push(msg.uid);
                again.push(...known.filter((h) => h.uid === msg.uid));
              }
            } catch (msgErr) {
              if (!isTransientCoreFailure(msgErr) || tries >= YAHOO_MAIL_MAX_TRIES) {
                await passOver(msg, replyOnly, msgErr);
                continue;
              }
              console.error('[channels-worker] yahoo message sync failed:', (msgErr as Error)?.message || msgErr);
              again.push({ uid: msg.uid, uid_validity: read.uidValidity, tries });
            }
          }
          heldBack[folder] = [...again.map((h) => h.uid), ...paused];
          // Those this poll did not get to keep their count.
          held[folder] = [...again, ...known.filter((h) => read.lastUid === null || h.uid > read.lastUid)];
        }

        const lastUid = pollCheckpoint(inbox.lastUid, heldBack.inbox);
        const spamLastUid = pollCheckpoint(spam?.lastUid ?? null, heldBack.spam);
        // Sooner only while it gets on: a mail held back, in either folder,
        // waits the usual time, or its tries would be gone in a minute.
        const waiting = heldBack.inbox.length + heldBack.spam.length > 0;
        if (!waiting && ((inbox.more && lastUid !== null && lastUid !== sinceUid) || (spam?.more && spamLastUid !== null && spamLastUid !== spamSinceUid))) {
          nextPollMs = YAHOO_BACKLOG_INTERVAL_MS;
        }
        const moved: Record<string, number | null> = {};
        const validity = inbox.uidValidity ?? uidValidity;
        if (lastUid !== null && (lastUid !== sinceUid || validity !== uidValidity)) {
          sinceUid = moved.last_uid = lastUid;
          uidValidity = moved.uid_validity = validity;
        }
        const spamValidity = spam?.uidValidity ?? spamUidValidity;
        if (spamLastUid !== null && (spamLastUid !== spamSinceUid || spamValidity !== spamUidValidity)) {
          spamSinceUid = moved.last_spam_uid = spamLastUid;
          spamUidValidity = moved.spam_uid_validity = spamValidity;
        }
        if (Object.keys(moved).length) {
          await coreCall('/internal/channels/yahoo/poll-checkpoint', { integration_id: job.integration_id, ...moved }).catch(() => {});
        }
      } catch (err) {
        // The next look goes on from the same mark. What is the owner's to
        // know, and whether there is a next look at all, Core decides.
        failures = (Number(payload.failures) || 0) + 1;
        errorCode = err instanceof YahooError ? err.code : 'yahoo_poll_failed';
        console.error(`[channels-worker] yahoo poll failed (${failures} in a row):`, (err as Error)?.message || err);
        // A newer credential than the refused one: the mailbox was connected
        // again meanwhile, and the refusal is not about it.
        if (errorCode === 'yahoo_token_revoked'
          && (await resolveIntegrationToken(job.integration_id, YAHOO_REFRESH_TOKEN_KEY)) !== refreshToken) {
          failures = 0;
          errorCode = null;
        }
        nextPollMs = Math.min(YAHOO_POLL_INTERVAL_MS * 2 ** Math.max(0, failures - 1), YAHOO_LONGEST_WAIT_MS);
      }

      await coreCall('/internal/channels/yahoo/reschedule-poll', {
        integration_id: job.integration_id,
        workspace_id: job.workspace_id,
        email_address: emailAddress,
        since_uid: sinceUid,
        uid_validity: uidValidity,
        spam_since_uid: spamSinceUid,
        spam_uid_validity: spamUidValidity,
        held: held.inbox,
        spam_held: held.spam,
        delay_ms: nextPollMs,
        error_code: errorCode,
        failures,
      }).catch(waitForCore);
      return;
    }

    // ── Yahoo outbound — a reply composed in the Email Inbox UI. ───────
    case 'yahoo_outbound_message': {
      if (!job.integration_id) throw Object.assign(new Error('yahoo outbound without integration'), { permanent: true });
      const integrationId = job.integration_id;
      if (!payload.email_message_id) return;

      await sendMailAtMostOnce(job, async () => {
        const ya = createYahooAdapter(yahooOAuthConfigOrThrow());
        const refreshToken = await resolveIntegrationToken(integrationId, YAHOO_REFRESH_TOKEN_KEY, 'send');
        const { accessToken } = await ya.refreshAccessToken(refreshToken);
        const attachments: YahooOutboundMessage['attachments'] = (await readMailAttachments(job, payload.attachments))
          .map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.bytes }));

        const outbound: YahooOutboundMessage = {
          fromEmail: String(payload.from_email || ''),
          fromName: payload.from_name ? String(payload.from_name) : null,
          to: Array.isArray(payload.to) ? payload.to : [],
          cc: Array.isArray(payload.cc) ? payload.cc : [],
          bcc: Array.isArray(payload.bcc) ? payload.bcc : [],
          subject: String(payload.subject || ''),
          text: String(payload.text_body || ''),
          html: payload.html_body ? String(payload.html_body) : null,
          inReplyTo: payload.in_reply_to ? String(payload.in_reply_to) : null,
          references: Array.isArray(payload.references) ? payload.references.map(String) : [],
          attachments,
          // The id Core stored as external_message_id (and, for a new
          // thread, as its external_thread_id): the customer's answer cites
          // it, and that is how it finds this thread again.
          messageId: payload.message_id ? String(payload.message_id) : undefined,
        };
        return async () => {
          await sendViaYahooSmtp(accessToken, outbound);
        };
      });
      return;
    }

    // ── Outbound text ─────────────────────────────────────────────────
    case 'telegram_outbound_message':
    case 'bale_outbound_message':
    case 'instagram_outbound_message':
    case 'x_outbound_message':
    case 'whatsapp_outbound_message': {
      if (!job.integration_id) throw Object.assign(new Error('outbound job without integration'), { permanent: true });
      const chatId = payload.chat_id;
      const text = String(payload.outbound_text_left ?? payload.text ?? '');
      if (!chatId || !text.trim()) return; // nothing deliverable

      await deliverReply(job, async () => {
        const token = await credential(job.integration_id, 'send');
        // Native "typing…" bubble right before the reply lands. Best-effort:
        // a failure here must never block or retry the actual delivery.
        if (bot?.supportsChatAction) {
          await api.sendChatAction(token, chatId, 'typing').catch(() => undefined);
        }
        const { message_id } = await api.sendMessage(token, {
          chatId,
          text,
          onPart: (left) => markOutboundProgress(job, { [OUTBOUND_TEXT_LEFT]: left }),
        });
        return externalIdOf(message_id);
      });
      return;
    }

    // ── Outbound media ────────────────────────────────────────────────
    case 'telegram_outbound_media':
    case 'bale_outbound_media':
    case 'instagram_outbound_media':
    case 'x_outbound_media':
    case 'whatsapp_outbound_media': {
      if (!job.integration_id) throw Object.assign(new Error('outbound job without integration'), { permanent: true });
      const chatId = payload.chat_id;
      const attachments: OutboundAttachmentPayload[] = Array.isArray(payload.attachments) ? payload.attachments : [];
      if (!chatId || attachments.length === 0) return;

      await deliverReply(job, async () => {
        const token = await credential(job.integration_id, 'send');
        // Attachments an earlier run already sent are not sent again, and of
        // the text that belongs to them only what it had not sent yet.
        const firstUnsent = Math.max(0, Math.min(attachments.length, Number(payload.outbound_media_next) || 0));
        let last = externalIdOf(payload.outbound_external_message_id);
        if (payload.outbound_text_left) {
          await api.sendMessage(token, {
            chatId,
            text: String(payload.outbound_text_left),
            onPart: (left) => markOutboundProgress(job, { [OUTBOUND_TEXT_LEFT]: left }),
          });
          await markOutboundProgress(job, { [OUTBOUND_TEXT_LEFT]: null });
        }

        for (const [index, attachment] of attachments.entries()) {
          if (index < firstUnsent) continue;
          const url = String(attachment?.url ?? attachment?.public_url ?? '');
          if (!/^https?:\/\//i.test(url)) continue; // never send an unsafe URL
          // The file is out as soon as anything of its text is still to come.
          let file: number | string | null = null;
          const fileOut = (id: number | string, left: string | null) => {
            file ??= externalIdOf(id);
            return markOutboundProgress(job, {
              [OUTBOUND_MEDIA_NEXT]: index + 1,
              [OUTBOUND_EXTERNAL_ID]: file,
              [OUTBOUND_TEXT_LEFT]: left,
            });
          };
          const message = {
            chatId,
            kind: String(attachment?.kind ?? 'document'),
            caption: index === 0 ? String(payload.text ?? '') || null : null,
            fileName: attachment?.file_name ? String(attachment.file_name) : null,
            onPart: (left: string, sent: { message_id: number | string }) => fileOut(sent.message_id, left),
          };

          // Preferred path (Telegram / Bale): WE fetch the signed URL and
          // upload the bytes. Providers that fetch the URL themselves fail on
          // self-hosted hosts they cannot reach ("failed to get HTTP URL
          // content"), so uploading removes that dependency entirely.
          const sent = api.sendMediaBytes
            ? await api.sendMediaBytes(token, {
                ...message,
                bytes: await downloadAttachment(attachment),
                mimeType: attachment?.mime_type ? String(attachment.mime_type) : null,
              })
            : await api.sendMedia(token, { ...message, url });
          await fileOut(sent.message_id, null);
          last = file;
        }
        return last;
      });
      return;
    }

    // ── Provider lifecycle (connect / disconnect / repair / media) ────
    // Core is network-isolated from the provider, so ALL of this runs here
    // and the outcome is reported back for Core to commit.
    case 'provider_operation': {
      const operationId = String(payload.operation_id ?? '');
      if (!operationId) {
        throw Object.assign(new Error('provider operation job without operation_id'), { permanent: true });
      }
      await executeProviderOperation(operationContext(), operationId, {
        integrationId: job.integration_id,
        mayRunAgain: job.attempt_count < job.max_attempts,
        progress: {
          read: () => job.payload?.[OPERATION_PROGRESS],
          save: (done) => markOutboundProgress(job, { [OPERATION_PROGRESS]: done }),
        },
      });
      return;
    }

    // ── Bot UI: menus, inline edits, callback acknowledgements ────────
    case 'provider_outbound_action': {
      if (!job.integration_id) throw Object.assign(new Error('action job without integration'), { permanent: true });
      const actions = Array.isArray(payload.actions) ? payload.actions : [];
      if (!actions.length) return;
      const sending: OperationContext = {
        ...operationContext(),
        resolveToken: (integrationId, secretKey, _purpose, refused) => resolveIntegrationToken(integrationId, secretKey, 'send', refused),
      };
      // Screens an earlier run already showed are not shown again.
      const next = Math.max(0, Number(payload.outbound_action_next) || 0);
      const left = payload.outbound_text_left ? String(payload.outbound_text_left) : null;
      await executeOutboundActions(sending, job.integration_id, actions, job.provider, {
        next,
        textLeft: left,
        onProgress: (progress) => markOutboundProgress(job, { [OUTBOUND_ACTION_NEXT]: progress.next, [OUTBOUND_TEXT_LEFT]: progress.textLeft }),
      });
      return;
    }

    // ── Legacy maintenance job types (pre-isolation deployments) ──────
    case 'telegram_profile_sync':
    case 'telegram_webhook_repair':
    case 'bale_profile_sync':
    case 'bale_webhook_repair':
    case 'whatsapp_profile_sync':
    case 'instagram_profile_sync':
    case 'instagram_webhook_repair':
    case 'whatsapp_webhook_repair': {
      const operationId = String(payload.operation_id ?? '');
      if (!operationId) {
        throw Object.assign(
          new Error(`${job.job_type} requires an operation_id on this build`),
          { permanent: true },
        );
      }
      await executeProviderOperation(operationContext(), operationId);
      return;
    }

    default: {
      // Never silently drop an APPROVED job type; only truly unknown types
      // fail permanently on the first attempt.
      const jobType = job.job_type as string;
      throw Object.assign(
        new Error(
          isChannelJobType(jobType)
            ? `approved job type has no handler: ${jobType}`
            : `unsupported job type: ${jobType}`,
        ),
        { permanent: true },
      );
    }
  }
}

/** Told to stop (stopChannelsWorker): nothing more is claimed or started. */
let stopping = false;
/** Jobs of the current batch that are claimed and not started. */
let untouched: ChannelJob[] = [];
/** Ends the loop's wait for work, when it is in one. */
let wake: (() => void) | null = null;

/**
 * Gives the jobs of the batch that were not started back to the queue, without
 * spending an attempt, instead of letting them sit out the lease (other
 * workspaces' replies among them).
 */
async function handBackUntouched(reason: string, delaySeconds?: number): Promise<void> {
  for (const job of untouched.splice(0)) {
    await releaseChannelJob(sb, job, `not started: ${reason}`, delaySeconds).catch((releaseErr) => {
      console.error(`[channels-worker] job ${job.id} could not be handed back:`, (releaseErr as Error)?.message || releaseErr);
    });
  }
}

/** The batch's rest goes to the worker that takes over; the job under way ends in the loop. */
async function stopChannelsWorker(): Promise<void> {
  stopping = true;
  wake?.();
  await handBackUntouched('the worker is stopping', 0);
}

async function processBatch(): Promise<number> {
  if (!(await ensureCoreAuthReady()) || stopping) return 0;
  const jobs = await claimChannelJobs(sb, WORKER_ID, BATCH_SIZE, LEASE_SECONDS, null);
  untouched = [...jobs];
  // Told while it was claiming.
  if (stopping) await handBackUntouched('the worker is stopping', 0);

  let isFirst = true;
  for (let job = untouched.shift(); job; job = untouched.shift()) {
    const startedAt = Date.now();
    try {
      // Those before it may have taken longer than the claim lasts, and a
      // second worker (there are two during a deploy) has this one by now.
      if (!isFirst) await keepClaim(job);
      isFirst = false;
      await handleJob(job);
      await completeChannelJob(sb, job);
      await recordAttempt(sb, job.id, job.attempt_count, 'succeeded', { latencyMs: Date.now() - startedAt });
    } catch (err) {
      const message = redactToken(err instanceof Error ? err.message : String(err));

      // Another run holds this job now; its outcome is that run's to record.
      if (isLeaseLost(err)) {
        console.error(`[channels-worker] job ${job.id} (${job.job_type}) left to the run that holds it: ${message}`);
        continue;
      }

      // Deployment-level failure: requeue without spending a retry and stop
      // draining the batch, so a stale Core cannot destroy the whole queue.
      if (isInfrastructureError(err)) {
        await releaseChannelJob(sb, job, message);
        await recordAttempt(sb, job.id, job.attempt_count, 'retrying', {
          errorMessage: message,
          latencyMs: Date.now() - startedAt,
        });
        console.error(`[channels-worker] job ${job.id} (${job.job_type}) requeued without penalty: ${message}`);
        await handBackUntouched(message);
        break;
      }

      const telegramError = err instanceof TelegramApiError ? err : null;
      const mailError = err instanceof YahooError || err instanceof GmailError ? err : null;
      const permanent =
        (err as { permanent?: unknown } | null | undefined)?.permanent === true ||
        (telegramError ? !telegramError.retryable : false) ||
        // Only the owner can give the access back.
        !!mailError?.code.endsWith('_token_revoked');

      const outcome = permanent
        ? await failChannelJob(sb, { ...job, attempt_count: job.max_attempts }, message, null)
        : await failChannelJob(sb, job, message, telegramError?.retryAfterSeconds ?? null);

      await recordAttempt(sb, job.id, job.attempt_count, outcome === 'failed' ? 'failed' : 'retrying', {
        errorCode: telegramError ? String(telegramError.httpStatus) : null,
        errorMessage: message,
        latencyMs: Date.now() - startedAt,
      });

      // RETRY EXHAUSTION = permanent delivery failure. Until now only an
      // immediately non-retryable provider error told Core the customer never
      // got the message; a job that died after N retries left the message row
      // looking delivered forever (and the Inbox showing it as answered).
      // Core owns the canonical write — we only report the terminal outcome.
      if (outcome === 'failed' && MAIL_RESULT_ROUTES[job.job_type]) {
        // A mailbox reply that will not be sent: its row says so, with why,
        // the code first (the panel has words for it), then what was said.
        const why = mailError ? `${mailError.code}: ${redactToken(mailError.detail || mailError.message)}` : message;
        await reportMailOutbound(job, 'failed', { error_message: why.slice(0, 500) }).catch((reportErr) => {
          console.error(`[channels-worker] mail failure report failed for job ${job.id}:`, reportErr);
        });
      } else if (outcome === 'failed' && isOutboundMessageJob(job.job_type)) {
        // Where the provider's answer is known, it was Core that did not take
        // the report: said once more as it is, not as an attempt that failed.
        const { message_id, outbound_sent_at, outbound_refused, outbound_external_message_id } = (job.payload ?? {}) as ChannelJobPayload;
        const code = outbound_refused ? String(outbound_refused) : deliveryFailureCode(job, err);
        await (outbound_sent_at
          ? reportOutbound(job, message_id ?? null, 'sent', externalIdOf(outbound_external_message_id), null)
          : reportOutbound(job, message_id ?? null, 'failed', null, code)
        ).catch((reportErr) => {
          console.error(`[channels-worker] outbound report failed for job ${job.id}:`, reportErr);
        });
      } else if (telegramError && job.job_type === 'provider_outbound_action') {
        // A menu or an away screen has no message row, but a withdrawn token
        // or a missing permission must show on the plugin's page all the same.
        await reportRefusedAction(job, telegramError).catch((reportErr) => {
          console.error(`[channels-worker] action failure report failed for job ${job.id}:`, (reportErr as Error)?.message || reportErr);
        });
      } else if (outcome === 'failed' && operationIdOf(job) && !isCoreGone(err, 'unknown_operation')) {
        // Core would wait for this operation for ever, and refuse the next
        // one of its kind as already running (a connect that died here could
        // never be tried again). One that Core no longer has waits for
        // nothing, and one it has already closed stays as it is.
        const code = telegramError
          ? providerErrorCode(job.provider, telegramError)
          : err instanceof PermanentOperationError ? err.code : notSentBecause(err);
        await reportOperationFailure(operationContext(), operationIdOf(job)!, message, code, job.payload?.[OPERATION_PROGRESS]).catch((reportErr) => {
          console.error(`[channels-worker] operation failure report failed for job ${job.id}:`, (reportErr as Error)?.message || reportErr);
        });
      }
      console.error(`[channels-worker] job ${job.id} (${job.job_type}) ${outcome}: ${message}`);
    }

  }

  return jobs.length;
}

/**
 * TEST SEAM — lets the readiness contract be exercised against a real Core
 * router without booting the poll loop or a Supabase connection. Never called
 * in production code paths.
 */
export const __channelsWorkerTesting = {
  configure(input: { sb: unknown; coreBaseUrl: string; coreSecret: string; masterKey?: string }) {
    sb = input.sb as SupabaseClient;
    coreBaseUrl = input.coreBaseUrl.replace(/\/+$/, '');
    coreSecret = input.coreSecret;
    masterKey = input.masterKey ?? 'test-master-key';
    coreAuthReady = false;
    lastCoreAuthCheckAt = 0;
    stopping = false;
  },
  processBatch,
  stop: stopChannelsWorker,
  ensureCoreAuthReady,
  isCoreAuthReady: () => coreAuthReady,
};


/** Liveness for the Super Admin runtime health panel. */
async function writeHeartbeat(): Promise<void> {
  const { error } = await sb.from('channel_worker_heartbeats').upsert(
    {
      worker_id: WORKER_ID,
      worker_kind: 'channels',
      last_seen_at: new Date().toISOString(),
      code_version: CODE_VERSION,
      metadata: { batch: BATCH_SIZE, poll_ms: POLL_INTERVAL_MS },
    },
    { onConflict: 'worker_id' },
  );
  if (error) console.warn('[channels-worker] heartbeat failed:', error.message);
}

export function startChannelsWorker(): void {
  const { supabaseUrl, supabaseServiceRoleKey: serviceRoleKey } = workerDatabaseConfig('[channels-worker]');
  coreBaseUrl = requireEnv('CORE_INTERNAL_BASE_URL').replace(/\/+$/, '');
  coreSecret = requireEnv('CORE_INTERNAL_SECRET');
  masterKey = requireEnv('PLUGIN_SECRETS_MASTER_KEY');

  sb = dataClientFor(supabaseUrl, serviceRoleKey);

  console.log('[channels-worker] started', { workerId: WORKER_ID, batch: BATCH_SIZE });

  stopping = false;

  let heartbeat: ReturnType<typeof setInterval> | null = null;
  if (HEARTBEAT_ENABLED) {
    void writeHeartbeat();
    heartbeat = setInterval(() => {
      if (!stopping) void writeHeartbeat();
    }, Math.max(HEARTBEAT_INTERVAL_MS, 5000));
  } else {
    console.warn(
      '[channels-worker] liveness heartbeat NOT started (CHANNELS_WORKER_HEARTBEAT=off): ' +
        'no channel_worker_heartbeats rows, so the Super Admin channels-health panel ' +
        'reports this worker offline/unknown forever even while it drains channel_jobs ' +
        'normally. Set the SAME value on Core so channelsWorkerOffline() fails open and ' +
        'Telegram diagnostics / webhook repair do not 503 on a signal you silenced. ' +
        'Claiming, delivery and retry are unaffected. To restore: unset ' +
        'CHANNELS_WORKER_HEARTBEAT (or set any value other than "off") and restart.',
    );
  }

  // A fixed 1.5s idle poll cost ~57,600 claim_channel_jobs round trips a day,
  // essentially all of them against an empty queue. Busy behaviour is
  // unchanged: work found -> 50ms, first empty poll -> POLL_INTERVAL_MS. At
  // the ceiling an idle worker asks ~17,000 times a day, each one a probe of
  // channel_jobs_claim_idx that finds nothing and so writes nothing; the
  // jitter keeps several workers from asking together.
  const backoff = new IdleBackoff({
    busyMs: 50,
    idleMs: POLL_INTERVAL_MS,
    maxIdleMs: Math.max(POLL_INTERVAL_MS, MAX_IDLE_POLL_MS),
  });

  const loop = async () => {
    while (!stopping) {
      let processed = 0;
      let failed = false;
      try {
        processed = await processBatch();
      } catch (err) {
        failed = true;
        console.error('[channels-worker] poll failed:', redactToken(String((err as Error).message)));
      }
      // A throwing poll counts as idle on purpose: if the database or a
      // provider is down, hammering it every 1.5s makes the outage worse.
      // Recovery is still prompt — the first successful batch resets to 50ms.
      if (stopping) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, backoff.next(!failed && processed > 0));
        wake = () => { clearTimeout(timer); resolve(); };
      });
      wake = null;
    }
  };

  const running = loop();
  // SIGTERM/SIGINT: the job under way finishes, then the process exits.
  onProcessShutdown('channels', async () => {
    if (heartbeat) clearInterval(heartbeat);
    await stopChannelsWorker();
    await running;
  });
}
