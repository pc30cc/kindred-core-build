/**
 * WORKSPACE INVITATIONS v5.1 — durable outbox worker (Express, self-hosted).
 *
 * Lifecycle per job (v5.1 §9):
 *   claim (short tx, FOR UPDATE SKIP LOCKED, lease + claim_token)
 *     -> prepare (ws -> invitation -> job locks; persists the derived email
 *        token hash; COMMITS before any provider call)
 *     -> read-only preflight
 *     -> provider submission OUTSIDE any transaction/lock
 *     -> completion (claim-token guarded, append-only delivery row)
 *
 * Provider acceptance is never labelled "delivered". A stub/unconfigured
 * provider is never success. Delivery failure never revokes the invitation.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { sendEmail, type SendResult } from '../email/index.js';
import { localNumbers } from '../email/layout.js';
import { emailRetryDelayMs } from '../email/outbox.js';
import { sendSms } from '../sms/index.js';
import { toProviderFormat } from '../phoneVerification/phone.js';
import {
  renderOtpEmail,
  renderInviteEmail,
  renderInviteSms,
  renderDeliveryFailure,
  renderInviterFallback,
  renderInviteExpiry,
  renderRoleLabel,
  normalizeNotificationLocale,
  INVITE_OTP_MINUTES,
  SUPPORTED_NOTIFICATION_LOCALES,
} from './notificationTemplates.js';
import {
  deriveEmailToken,
  currentKeyVersion,
  hasDerivationKey,
  sha256Hex,
  tokenPrefix,
  resolveAppBaseUrl,
  buildInviteUrl,
  EMAIL_TOKEN_TTL_MS,
  DerivationKeyUnavailable,
  deriveOtpCode,
  hasOtpKey,
} from './tokens.js';
import { IdleBackoff, IntervalGate } from '../jobs/idleBackoff.js';
import { onProcessShutdown } from '../jobs/processShutdown.js';
import { clampLocaleToPlatformRegion, getPlatformEditionOrNull } from '../platformRegion.js';
import { EDITION_PROFILE, editionDefaultTimeZone } from '../../../shared/edition.js';

const WORKER_ID = `invitations-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const POLL_MS = 5_000;
/**
 * How far the 5s poll may stretch once the queue has been empty for several
 * consecutive cycles. A fixed 5s tick cost ~17,280 claim round trips per
 * replica per day against a queue that is empty essentially always; the first
 * empty poll still waits POLL_MS, so a busy queue is unaffected.
 */
const MAX_IDLE_POLL_MS = 60_000;
/**
 * Cadence for the lease reaper and the invitation TTL sweep. These ran on
 * EVERY 5s tick — 34,439 reclaim_expired_invitation_jobs and 34,413
 * expire_invitations_v2 calls a day, both of them writes, almost all of them
 * finding nothing. They are recovery and expiry sweeps, not latency-critical
 * work: a lease abandoned by a crashed worker is now reclaimed within a
 * minute rather than within five seconds, and an invitation expires within a
 * minute of its deadline rather than within five seconds.
 */
const MAINTENANCE_SWEEP_MS = 60_000;
const LEASE_SECONDS = 120;
const BATCH = 5;
const MAX_BATCHES_PER_TICK = 20;
const TICK_BUDGET_MS = 20_000;

const SHUTDOWN_TIMEOUT_MS = Number(process.env.INVITATION_WORKER_SHUTDOWN_MS || 25_000);

/**
 * Section G — production lifecycle state machine.
 *
 *   stopped  → no timer, no claims, no in-flight drain
 *   running  → timer armed, claims accepted
 *   draining → timer cleared, NEW claims refused, the active drain is awaited
 *              (bounded); anything still in flight when the bound elapses is
 *              SAFELY ABANDONED — its lease expires and another worker
 *              recovers it through `reclaim_expired_invitation_jobs`.
 */
export type InvitationWorkerPhase = 'stopped' | 'running' | 'draining';

let timer: NodeJS.Timeout | null = null;
let running = false;
let phase: InvitationWorkerPhase = 'stopped';
let activeDrain: Promise<unknown> | null = null;
let shuttingDown = false;
/** Slow cadence for the reaper/TTL sweeps; see MAINTENANCE_SWEEP_MS. */
let maintenanceGate = new IntervalGate(MAINTENANCE_SWEEP_MS);
/** Poll cadence: POLL_MS while there is work, stretching while there is not. */
let pollBackoff = new IdleBackoff({ busyMs: POLL_MS, idleMs: POLL_MS, maxIdleMs: MAX_IDLE_POLL_MS });

/**
 * New claims are refused as soon as shutdown starts. A direct
 * `drainInvitationJobs()` call (integration suites) is still allowed to claim
 * while no shutdown is in progress.
 */
function acceptingClaims(): boolean {
  return !shuttingDown;
}


function backoffSeconds(attempt: number): number {
  return Math.min(3600, Math.round(30 * Math.pow(2, Math.max(0, attempt - 1))));
}

/**
 * A name typed by a person (the invitee's, the workspace's, the inviter's) as
 * one short line: it is printed in the subject and the text part, where a
 * line break would start a line of its own.
 */
function oneLine(value: unknown, max = 120): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Whether a failed e-mail send can only fail again: no provider (the stub)
 * or one missing its settings is `unconfigured`; anything else the email
 * service marks permanent (a refused or suppressed address, a refused
 * sign-in) is a delivery that retrying the same message cannot fix. Both are
 * terminal at once instead of using up the attempts. A failure that can pass
 * (a timeout, a dropped connection) is neither.
 */
function terminalEmailOutcome(result: SendResult): 'unconfigured' | 'permanently_failed' | null {
  if (result.provider === 'stub' || result.errorCode === 'unconfigured') return 'unconfigured';
  if (result.permanent) return 'permanently_failed';
  return null;
}

/**
 * The inviter's own name for {inviter}, or null when it cannot be read (the
 * caller prints the localized "a team member" instead of leaving it blank).
 */
async function inviterName(config: ServerConfig, invitationId: string): Promise<string | null> {
  try {
    const sb = getServiceClient(config);
    const { data: invitation } = await sb
      .from('workspace_invitations')
      .select('created_by')
      .eq('id', invitationId)
      .maybeSingle();
    const createdBy = (invitation as { created_by?: string | null } | null)?.created_by;
    if (!createdBy) return null;
    const { data: profile } = await sb.from('profiles').select('full_name').eq('id', createdBy).maybeSingle();
    const name = oneLine((profile as { full_name?: string | null } | null)?.full_name, 80);
    return name || null;
  } catch {
    return null;
  }
}

/**
 * Claim tokens observed to be lost (heartbeat said so). Bounded: entries are
 * removed by the job that owned them once it finishes.
 */
const lostClaims = new Set<string>();

async function complete(
  config: ServerConfig,
  jobId: string,
  claimToken: string,
  outcome: 'provider_accepted' | 'retry' | 'permanently_failed' | 'unconfigured' | 'derivation_key_unavailable',
  extra: { provider?: string; messageId?: string; errorCode?: string; message?: string; retryIn?: number } = {},
): Promise<void> {
  if (lostClaims.has(claimToken)) throw new Error('JOB_CLAIM_LOST');
  const { data, error } = await getServiceClient(config).rpc('wi_complete_invitation_job', {

    _job_id: jobId,
    _claim_token: claimToken,
    _outcome: outcome,
    _provider_name: extra.provider ?? null,
    _provider_message_id: extra.messageId ?? null,
    _error_code: extra.errorCode ?? null,
    _safe_error_message: extra.message ? String(extra.message).slice(0, 300) : null,
    _retry_in_seconds: extra.retryIn ?? 60,
  });
  if (error || !applied(data)) {
    throw new Error(error?.message || 'JOB_CLAIM_LOST');
  }
}

/**
 * Phase 0.2 — terminal OTP failure in ONE transaction: the still-live OTP is
 * revoked, the delivery row written, the claim cleared and the job marked
 * terminal together, under a claim-token + worker-identity + lease guard.
 */
/** A claimed `invitation_jobs` row, as `claim_invitation_jobs` returns it. */
interface InvitationJobRow {
  id: string;
  claim_token: string;
  channel: 'email' | 'sms' | 'otp_email' | string;
  invitation_id: string;
  locale?: string | null;
  attempt_count: number;
  max_attempts?: number | null;
  derivation_key_version?: number | null;
  notification_generation: number;
  email_token_generation?: number | null;
}

/** What `wi_prepare_invitation_job` returns for a job that is still to be sent. */
interface PreparedInvitationJob {
  cancelled?: boolean;
  email: string;
  phone: string;
  first_name: string;
  workspace_name: string;
  workspace_id: string;
  role?: string | null;
  locale?: string | null;
  expires_at?: string | null;
}

/** What `wi_otp_job_sendable` returns. */
interface OtpJobState {
  sendable?: boolean;
  key_version?: number | string | null;
  invitation_id?: string;
  otp_id?: string;
  locale?: string | null;
  workspace_id?: string;
  email?: string;
}

const applied = (data: unknown): boolean => Boolean((data as { applied?: boolean } | null)?.applied);

async function failOtpAtomically(
  config: ServerConfig,
  job: InvitationJobRow,
  claimToken: string,
  outcome: 'permanently_failed' | 'unconfigured' | 'derivation_key_unavailable',
  extra: { provider?: string; errorCode?: string; message?: string } = {},
): Promise<void> {
  if (lostClaims.has(claimToken)) throw new Error('JOB_CLAIM_LOST');
  const { data, error } = await getServiceClient(config).rpc('wi_fail_otp_job_atomic', {
    _job_id: job.id,
    _claim_token: claimToken,
    _worker_id: WORKER_ID,
    _outcome: outcome,
    _provider_name: extra.provider ?? null,
    _error_code: extra.errorCode ?? null,
    _safe_error_message: extra.message ? String(extra.message).slice(0, 300) : null,
  });
  if (error || !applied(data)) {
    throw new Error(error?.message || 'JOB_CLAIM_LOST');
  }
}

async function processJob(config: ServerConfig, job: InvitationJobRow): Promise<void> {
  const sb = getServiceClient(config);
  const claimToken = job.claim_token as string;

  /**
   * Heartbeat. `wi_heartbeat_invitation_job` returns FALSE once the claim is
   * gone (lease reclaimed by another worker, job cancelled, claim token
   * rotated). Losing the claim disarms the heartbeat and marks the token so
   * every later completion attempt is refused locally as well as in the
   * database — a worker that lost its claim must never write an outcome.
   * The RPC promise is always settled here: no unhandled rejection.
   */
  const heartbeat = setInterval(() => {
    void (async () => {
      try {
        const { data, error } = await getServiceClient(config).rpc('wi_heartbeat_invitation_job', {
          _job_id: job.id, _claim_token: claimToken, _lease_seconds: LEASE_SECONDS,
        });
        if (error || data === false) {
          lostClaims.add(claimToken);
          clearInterval(heartbeat);
        }
      } catch {
        // Transient heartbeat failure: keep the lease-reaper as the backstop.
      }
    })();
  }, 40_000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();


  try {

  let emailToken: string | null = null;
  let keyVersion: number | null = null;

  if (job.channel === 'email') {
    try {
      keyVersion = job.derivation_key_version ?? currentKeyVersion();
      if (!hasDerivationKey(keyVersion)) throw new DerivationKeyUnavailable(keyVersion);
      emailToken = deriveEmailToken({
        invitationId: job.invitation_id,
        jobId: job.id,
        notificationGeneration: job.notification_generation,
        emailTokenGeneration: job.email_token_generation ?? 1,
        keyVersion,
      });
    } catch {
      // Fail closed: never send a link derived from a different key.
      await complete(config, job.id, claimToken, 'derivation_key_unavailable', {
        errorCode: 'DERIVATION_KEY_UNAVAILABLE',
        message: renderDeliveryFailure(job.locale, 'DERIVATION_KEY_UNAVAILABLE'),
      });
      return;
    }
  }

  const { data: prepared, error: prepareError } = await sb.rpc('wi_prepare_invitation_job', {
    _job_id: job.id,
    _claim_token: claimToken,
    _token_hash: emailToken ? sha256Hex(emailToken) : null,
    _token_prefix: emailToken ? tokenPrefix(emailToken) : null,
    _token_expires_at: emailToken ? new Date(Date.now() + EMAIL_TOKEN_TTL_MS).toISOString() : null,
    _derivation_key_version: keyVersion,
  });

  if (prepareError) {
    await complete(config, job.id, claimToken, 'retry', {
      errorCode: 'PREPARE_FAILED',
      message: prepareError.message,
      retryIn: backoffSeconds(job.attempt_count),
    });
    return;
  }
  if (!prepared || (prepared as { cancelled?: boolean }).cancelled) return;

  const payload = prepared as PreparedInvitationJob;

  // Read-only preflight immediately before submission.
  const { data: sendable } = await sb.rpc('wi_job_still_sendable', {
    _job_id: job.id,
    _claim_token: claimToken,
  });
  if (!sendable) return;

  if (job.channel === 'otp_email') {
    // v5.1 B.5: the code was never stored — re-derive it from the OTP id and
    // the pepper of the RECORDED key version, so a crash before delivery is
    // recoverable and a pepper rotation can never e-mail an invalid code.
    const { data: state } = await sb.rpc('wi_otp_job_sendable', {
      _job_id: job.id,
      _claim_token: claimToken,
    });
    const otpState = (state || {}) as OtpJobState;
    if (!otpState.sendable) {
      await failOtpAtomically(config, job, claimToken, 'permanently_failed', {
        errorCode: 'OTP_NO_LONGER_LIVE',
        message: 'otp consumed, revoked or expired',
      }).catch(() => undefined);
      return;
    }

    const otpVersion = Number(otpState.key_version ?? 1);
    if (!hasOtpKey(otpVersion)) {
      // Fail closed and atomically: revoke the OTP nobody can ever verify.
      await failOtpAtomically(config, job, claimToken, 'derivation_key_unavailable', {
        errorCode: 'DERIVATION_KEY_UNAVAILABLE',
        message: renderDeliveryFailure(otpState.locale, 'DERIVATION_KEY_UNAVAILABLE'),
      });
      return;
    }

    const code = deriveOtpCode(String(otpState.invitation_id), String(otpState.otp_id), otpVersion);
    // Localized OTP mail (fa/tr/en) — the locale resolved and persisted at
    // invitation creation time; Accept-Language is never consulted.
    const otpLocale = normalizeNotificationLocale(otpState.locale);
    const otpMail = renderOtpEmail(otpLocale, code);
    const result = await sendEmail(config, {
      workspaceId: String(otpState.workspace_id),
      to: String(otpState.email),
      locale: otpLocale,
      templateSlug: 'invite_otp',
      templateData: {
        code,
        expiry_minutes: String(INVITE_OTP_MINUTES),
      },
      // In the digits of the language the template is sent in.
      localizedData: localNumbers({ expiry_minutes: INVITE_OTP_MINUTES }),
      subject: otpMail.subject,
      text: otpMail.text,
      html: otpMail.html,
    });

    if (result.success && result.provider !== 'stub') {
      await complete(config, job.id, claimToken, 'provider_accepted', {
        provider: result.provider, messageId: result.id,
      });
      return;
    }

    const terminalOutcome = terminalEmailOutcome(result);
    // attempt_count includes this attempt (claim_invitation_jobs counts it).
    const terminal = terminalOutcome !== null || job.attempt_count >= (job.max_attempts ?? 3);
    if (terminal) {
      // No human can receive this code: revoking it and recording the terminal
      // delivery state happen in ONE claim-guarded transaction, so a crash can
      // never leave a revoked OTP behind a still-claimed job.
      const unconfigured = terminalOutcome === 'unconfigured';
      await failOtpAtomically(
        config, job, claimToken,
        unconfigured ? 'unconfigured' : 'permanently_failed',
        {
          provider: result.provider,
          errorCode: unconfigured ? 'EMAIL_PROVIDER_UNCONFIGURED' : 'OTP_SEND_FAILED',
          message: renderDeliveryFailure(otpLocale, unconfigured ? 'EMAIL_PROVIDER_UNCONFIGURED' : 'OTP_SEND_FAILED'),
        },
      );
      return;
    }

    await complete(config, job.id, claimToken, 'retry', {
      provider: result.provider,
      errorCode: 'OTP_SEND_FAILED',
      message: renderDeliveryFailure(otpLocale, 'OTP_SEND_FAILED'),
      retryIn: backoffSeconds(job.attempt_count),
    });
    return;
  }


  // What the invitee reads (the mail's values, the SMS) is in the language
  // the mail template is chosen in: the platform's visitor languages
  // (resolveEmailScope; Persian only in Iran), not the inviter's dashboard
  // language, which can be English or Turkish there (shared/panelLanguages.ts).
  // The delivery failures below are the inviter's to read and keep theirs.
  const inviterLocale = normalizeNotificationLocale(payload.locale);
  const inviteeLocale = normalizeNotificationLocale(
    await clampLocaleToPlatformRegion(config, inviterLocale).catch(() => inviterLocale),
  );

  if (job.channel === 'email') {
    const appBase = await resolveAppBaseUrl(config);
    const link = buildInviteUrl(appBase, emailToken as string, 'email_claim');
    const mailLocale = inviteeLocale;
    // The Iranian edition (and while unknown, as before) tells the end in the
    // Jalali calendar on Tehran's clock, the International one in the
    // Gregorian calendar in UTC, which the text names.
    const edition = (await getPlatformEditionOrNull(config)) ?? 'iran';
    const calendar = EDITION_PROFILE[edition].calendar;
    const timeZone = editionDefaultTimeZone(edition);
    const mail = renderInviteEmail(mailLocale, {
      firstName: payload.first_name,
      workspaceName: payload.workspace_name,
      link,
      expiresAt: payload.expires_at ?? null,
      timeZone,
      calendar,
    });
    // Each value as typed: the email core gives the subject and the text part
    // the value and the HTML part its escaped copy (escaping it here printed
    // "A&amp;B" in the subject and "&amp;p=e" in the text part's link).
    // {brand} is left to the email service, which fills in the platform's own
    // name: the mail is From the platform, so it says whose it is ("Acme on
    // Webyar"), never a workspace name standing in for the brand.
    //
    // The words that depend on the language — the role's name, the end date,
    // "a team member" for an inviter with no name — go in every language
    // (localizedData): the core picks the template's language at send time,
    // which need not be the one the invitation was made in.
    const ownInviter = await inviterName(config, job.invitation_id);
    const role = oneLine(payload.role, 40);
    const inLocale = (lc: string) => ({
      role: renderRoleLabel(lc, role),
      expiry: renderInviteExpiry(lc, payload.expires_at ?? null, timeZone, calendar),
      ...(ownInviter ? {} : { inviter: renderInviterFallback(lc) }),
    });
    const result = await sendEmail(config, {
      workspaceId: payload.workspace_id,
      to: payload.email,
      templateSlug: 'invite_member',
      locale: mailLocale,
      templateData: {
        name: oneLine(payload.first_name),
        workspace: oneLine(payload.workspace_name),
        inviter: ownInviter ?? renderInviterFallback(mailLocale),
        action_url: link,
        ...inLocale(mailLocale),
      },
      localizedData: Object.fromEntries(SUPPORTED_NOTIFICATION_LOCALES.map((lc) => [lc, inLocale(lc)])),
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });

    const terminal = result.success ? null : terminalEmailOutcome(result);
    if (result.success && result.provider !== 'stub') {
      await complete(config, job.id, claimToken, 'provider_accepted', {
        provider: result.provider,
        messageId: result.id,
      });
    } else if (terminal === 'unconfigured') {
      await complete(config, job.id, claimToken, 'unconfigured', {
        provider: result.provider,
        errorCode: 'EMAIL_PROVIDER_UNCONFIGURED',
        message: renderDeliveryFailure(inviterLocale, 'EMAIL_PROVIDER_UNCONFIGURED'),
      });
    } else if (terminal === 'permanently_failed') {
      await complete(config, job.id, claimToken, 'permanently_failed', {
        provider: result.provider,
        errorCode: 'EMAIL_SEND_FAILED',
        message: renderDeliveryFailure(inviterLocale, 'EMAIL_SEND_FAILED'),
      });
    } else {
      // The same schedule as the email outbox (1, 5, 15, 60 minutes, then
      // every 3 hours): seconds apart, the eight attempts were spent within
      // the hour a relay restart or a provider's outage can last.
      await complete(config, job.id, claimToken, 'retry', {
        provider: result.provider,
        errorCode: 'EMAIL_SEND_FAILED',
        message: renderDeliveryFailure(inviterLocale, 'EMAIL_SEND_FAILED'),
        retryIn: Math.round(emailRetryDelayMs(job.attempt_count) / 1000),
      });
    }
    return;
  }

  // SMS notification carries NO token — only the fact of an invitation.
  const smsBody = renderInviteSms(inviteeLocale, payload.workspace_name, payload.email);
  const smsResult = await sendSms(config, {
    // Stored as E.164; the vendors want the local form (see toProviderFormat).
    to: toProviderFormat(payload.phone),
    body: smsBody,
  });

  if (smsResult.success) {
    await complete(config, job.id, claimToken, 'provider_accepted', {
      provider: smsResult.provider,
      messageId: smsResult.messageId,
    });
  } else {
    await complete(config, job.id, claimToken, 'retry', {
      provider: smsResult.provider,
      errorCode: smsResult.errorCode || 'SMS_SEND_FAILED',
      message: renderDeliveryFailure(inviterLocale, 'SMS_SEND_FAILED'),
      retryIn: backoffSeconds(job.attempt_count),
    });
  }
  } finally {
    clearInterval(heartbeat);
    lostClaims.delete(claimToken);
  }
}

/**
 * One full outbox pass. Exported so the integration suites can drain the queue
 * deterministically instead of waiting on the interval timer; production still
 * drives it from `tick`.
 *
 * A drain that is already in flight when shutdown begins finishes the jobs it
 * already claimed (their provider submission and completion write are never
 * aborted) but claims NOTHING new.
 */
export async function drainInvitationJobs(
  config: ServerConfig,
  opts: { runMaintenance?: boolean } = {},
): Promise<boolean> {
  const sb = getServiceClient(config);

  // Defaults to true so every direct caller — the integration suites in
  // particular, which drive a full pass by hand and depend on the sweeps
  // having run — keeps the exact behaviour it had. Only the periodic timer
  // loop below opts out, and only between its own slower sweep cadence.
  if (opts.runMaintenance !== false) {
    await sb.rpc('reclaim_expired_invitation_jobs');
    await sb.rpc('expire_invitations_v2', { _limit: 200 });
    // Results older than their day are not replayed any more (migration 318).
    await sb.rpc('wi_purge_expired_idempotency', { _limit: 1000 });
  }

  const deadline = Date.now() + TICK_BUDGET_MS;
  let batches = 0;
  let claimed = 0;

  async function claimAndRun(channels: string[]): Promise<number> {
    if (!acceptingClaims()) return 0; // draining: never claim new work
    const { data: jobs, error } = await sb.rpc('claim_invitation_jobs', {
      _worker_id: WORKER_ID,
      _limit: BATCH,
      _lease_seconds: LEASE_SECONDS,
      _channels: channels,
    });
    if (error) {
      console.warn('[invitationWorker] claim failed:', error.message);
      return 0;
    }
    if (!Array.isArray(jobs) || jobs.length === 0) return 0;

    for (const job of jobs as InvitationJobRow[]) {
      try {
        await processJob(config, job);
      } catch (err: unknown) {
        try {
          await complete(config, job.id, job.claim_token, 'retry', {
            errorCode: 'WORKER_ERROR',
            message: (err instanceof Error ? err.message : '') || 'worker error',
            retryIn: backoffSeconds(job.attempt_count),
          });
        } catch { /* the lease reaper will requeue */ }
      }
    }
    return jobs.length;
  }

  // Phase 0.1 — bounded priority with fairness. OTP codes live for ten
  // minutes, so they are claimed FIRST in every round; invitation email/SMS
  // is then always given its own round, so an OTP flood cannot starve it
  // either. The loop is bounded by both a batch count and a time budget:
  // never unbounded.
  while (batches < MAX_BATCHES_PER_TICK && Date.now() < deadline) {
    const otp = await claimAndRun(['otp_email']);
    claimed += otp;
    if (otp > 0) batches += 1;

    if (batches >= MAX_BATCHES_PER_TICK || Date.now() >= deadline) break;

    const normal = await claimAndRun(['email', 'sms']);
    claimed += normal;
    if (normal > 0) batches += 1;

    if (otp === 0 && normal === 0) break; // nothing due: stop this tick
  }

  return claimed > 0;
}

async function tick(config: ServerConfig): Promise<boolean> {
  if (running || !acceptingClaims() || phase !== 'running') return false;
  running = true;
  const pass = (async () => {
    try {
      return await drainInvitationJobs(config, { runMaintenance: maintenanceGate.due() });
    } catch (err: unknown) {
      console.warn('[invitationWorker] tick failed:', (err instanceof Error ? err.message : '') || err);
      // Treated as idle by the caller, so a database that is down is polled
      // progressively less often instead of every 5s for the whole outage.
      return false;
    }
  })();
  activeDrain = pass;
  try {
    return await pass;
  } finally {
    running = false;
    if (activeDrain === pass) activeDrain = null;
  }
}

/** Health/readiness surface: running vs draining vs stopped. */
export function getInvitationWorkerStatus(): {
  workerId: string;
  phase: InvitationWorkerPhase;
  acceptingClaims: boolean;
  draining: boolean;
  healthy: boolean;
} {
  return {
    workerId: WORKER_ID,
    phase,
    acceptingClaims: acceptingClaims(),
    draining: phase === 'draining',
    healthy: phase !== 'stopped',
  };
}

/**
 * Self-rescheduling poll loop.
 *
 * setInterval cannot express "wait longer when there is nothing to do", since
 * its period is fixed at arm time. A setTimeout that re-arms itself after
 * each pass can, and it also removes a second hazard setInterval has here:
 * setInterval keeps firing while a pass is still running, so a slow drain
 * would queue up ticks behind itself. Re-arming only once a pass has finished
 * makes overlap structurally impossible.
 */
function scheduleNextPoll(config: ServerConfig, delayMs: number): void {
  // stopInvitationWorker() flips the phase and nulls the timer; anything
  // already in flight must not resurrect the loop behind it.
  if (phase !== 'running') return;
  timer = setTimeout(() => { void pump(config); }, delayMs);
  if (typeof timer.unref === 'function') timer.unref();
}

async function pump(config: ServerConfig): Promise<void> {
  let worked = false;
  try {
    worked = await tick(config);
  } finally {
    scheduleNextPoll(config, pollBackoff.next(worked));
  }
}

/** Idempotent. A second call while running is a no-op. */
export function startInvitationWorker(config: ServerConfig): void {
  if (timer) return;
  shuttingDown = false;
  phase = 'running';
  // Fresh cadence on every start: a restarted worker must not inherit the
  // backed-off interval of the run before it, and must sweep once up front.
  pollBackoff = new IdleBackoff({ busyMs: POLL_MS, idleMs: POLL_MS, maxIdleMs: MAX_IDLE_POLL_MS });
  maintenanceGate = new IntervalGate(MAINTENANCE_SWEEP_MS);
  scheduleNextPoll(config, POLL_MS);
  // SIGTERM/SIGINT drain this worker, then the process exits
  // (processShutdown.ts). Never logs job payloads or secrets.
  onProcessShutdown('invitations', () => shutdownInvitationWorker());
  console.log(`[invitationWorker] started (${WORKER_ID})`);
}

/**
 * Synchronous stop: disarm the timer and refuse every new claim immediately.
 * Idempotent. An in-flight drain is NOT aborted — use
 * `shutdownInvitationWorker()` when you need to await it.
 */
export function stopInvitationWorker(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  shuttingDown = true;
  phase = activeDrain ? 'draining' : 'stopped';
  if (activeDrain) {
    void activeDrain.finally(() => {
      if (!timer) phase = 'stopped';
    });
  }
}

/**
 * Graceful shutdown with a bounded wait. Anything still in flight when the
 * bound elapses is safely abandoned: its lease expires and
 * `reclaim_expired_invitation_jobs` lets another worker recover it. External
 * provider submission therefore remains AT-LEAST-ONCE by contract — database
 * state stays idempotent and success is `provider_accepted`, never
 * `delivered`.
 */
export async function shutdownInvitationWorker(
  timeoutMs: number = SHUTDOWN_TIMEOUT_MS,
): Promise<{ drained: boolean }> {
  stopInvitationWorker();
  const pending = activeDrain;
  if (!pending) {
    phase = 'stopped';
    return { drained: true };
  }

  let timeoutHandle: NodeJS.Timeout | undefined;
  const bounded = new Promise<false>((resolve) => {
    timeoutHandle = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
    if (typeof timeoutHandle.unref === 'function') timeoutHandle.unref();
  });

  const drained = await Promise.race([
    pending.then(() => true).catch(() => true),
    bounded,
  ]);
  if (timeoutHandle) clearTimeout(timeoutHandle);
  phase = 'stopped';
  if (!drained) {
    console.warn('[invitationWorker] shutdown timeout — active drain abandoned; leases will be reclaimed');
  } else {
    console.log('[invitationWorker] stopped cleanly');
  }
  return { drained };
}

