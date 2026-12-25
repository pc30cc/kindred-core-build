/**
 * READING A YAHOO MAILBOX, Core's side of it.
 *
 * Yahoo tells nobody about new mail, so the Channels Worker looks over IMAP
 * about once a minute (job `yahoo_poll_inbox`) and Core queues each next look
 * and keeps what went wrong where the panel sees it. How far the reading got,
 * a UID in the inbox and one in the spam folder, travels with the job and is
 * kept on the integration (/internal/channels/yahoo/poll-checkpoint), so a
 * mailbox that was switched off goes on from there.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { channelStopReason } from '../../plugins/pause.js';
import { getIntegrationById, updateIntegrationIfStill, type ChannelIntegration } from '../integrations.js';
import { enqueueNextPoll, seedPollLoop } from '../jobs.js';
import type { YahooErrorCode } from './types.js';

const JOB_TYPE = 'yahoo_poll_inbox';
/** While the plan does not have the mailbox its mail is not kept, so it is looked at less often. */
const PLAN_STOPPED_DELAY_MS = 10 * 60_000;
/** An outage passes by itself; only one that lasts is the owner's to know. */
const LASTING_FAILURES = 4;

/** Yahoo took the access back: a new password, or our app removed there. Only signing in again puts it right. */
export const YAHOO_ACCESS_WITHDRAWN: YahooErrorCode = 'yahoo_token_revoked';
const LOOKS_FAIL = 'yahoo_poll_failed';

export async function markYahooAccessWithdrawn(config: ServerConfig, integration: ChannelIntegration | null): Promise<void> {
  if (integration?.status !== 'connected') return;
  await updateIntegrationIfStill(config, integration, {
    status: 'error',
    last_error_code: YAHOO_ACCESS_WITHDRAWN,
    last_error_at: new Date().toISOString(),
  });
}

/** Starts the reading afresh: from where it stopped, or with the newest mail where nothing was read yet. */
export async function startYahooPolling(config: ServerConfig, integration: ChannelIntegration): Promise<void> {
  const uid = (value: unknown) => (typeof value === 'number' ? value : null);
  await seedPollLoop(getServiceClient(config), {
    provider: integration.provider,
    jobType: JOB_TYPE,
    workspaceId: integration.workspace_id,
    integrationId: integration.id,
    payload: {
      email_address: integration.external_account_id,
      since_uid: uid(integration.metadata?.yahoo_last_uid),
      uid_validity: uid(integration.metadata?.yahoo_uid_validity),
      spam_since_uid: uid(integration.metadata?.yahoo_last_spam_uid),
      spam_uid_validity: uid(integration.metadata?.yahoo_spam_uid_validity),
    } satisfies { email_address: string | null } & YahooReadingMarks,
  });
}

/** A mail that holds a checkpoint back, with how often it was tried (worker/channels/yahooMail.ts). */
export type HeldMail = { uid: number; uid_validity: number | null; tries: number };

/** Where the reading is, as it travels with the job: per folder a UID and the numbering it was read under. */
export interface YahooReadingMarks {
  since_uid: number | null;
  uid_validity: number | null;
  spam_since_uid: number | null;
  spam_uid_validity: number | null;
  held?: HeldMail[];
  spam_held?: HeldMail[];
}

/** What the Worker says after a look. */
export interface YahooPollReport {
  integrationId: string;
  workspaceId: string;
  emailAddress: string;
  marks: YahooReadingMarks;
  delayMs: number;
  /** Why the look failed, and how many in a row did. */
  errorCode: string | null;
  failures: number;
}

/**
 * Keeps what a look found out about the mailbox and queues the next one.
 * There is none once it is disconnected, switched off in Plugins, or Yahoo
 * has taken the access back: signing in again and switching on start anew.
 */
export async function continueYahooPolling(
  config: ServerConfig,
  report: YahooPollReport,
): Promise<'scheduled' | 'already_scheduled' | 'ended'> {
  const integration = await getIntegrationById(config, report.integrationId);
  if (!integration || integration.workspace_id !== report.workspaceId || integration.status === 'disconnected') return 'ended';
  // Another mailbox since this look began: its own loop is under way.
  if (report.emailAddress !== integration.external_account_id) return 'ended';
  const stopped = await channelStopReason(config, report.workspaceId, integration.provider);
  if (stopped === 'plugin_paused') return 'ended';

  if (report.errorCode === YAHOO_ACCESS_WITHDRAWN) {
    await markYahooAccessWithdrawn(config, integration);
    return 'ended';
  }
  const known = integration.last_error_code;
  if (report.errorCode && report.failures >= LASTING_FAILURES && known !== LOOKS_FAIL) {
    await updateIntegrationIfStill(config, integration, { last_error_code: LOOKS_FAIL, last_error_at: new Date().toISOString() });
  } else if (!report.errorCode && (known === LOOKS_FAIL || known === YAHOO_ACCESS_WITHDRAWN)) {
    await updateIntegrationIfStill(config, integration, { status: 'connected', last_error_code: null, last_error_at: null });
  }

  const { enqueued } = await enqueueNextPoll(getServiceClient(config), {
    provider: integration.provider,
    jobType: JOB_TYPE,
    workspaceId: report.workspaceId,
    integrationId: integration.id,
    payload: {
      email_address: report.emailAddress,
      ...report.marks,
      ...(report.failures ? { failures: report.failures } : {}),
    },
    availableAt: new Date(Date.now() + (stopped ? Math.max(report.delayMs, PLAN_STOPPED_DELAY_MS) : report.delayMs)),
  });
  return enqueued ? 'scheduled' : 'already_scheduled';
}
