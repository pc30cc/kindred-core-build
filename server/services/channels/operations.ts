/**
 * PROVIDER OPERATIONS — Core side.
 *
 * Core never talks to a channel provider. When a provider-side action is
 * needed (connect a bot, remove a webhook, push branding, read diagnostics,
 * download media), Core writes an OPERATION row plus one `channel_jobs` entry
 * and returns. The Channels Worker — the only process on the unrestricted
 * network — executes it and reports the result back through
 * `/internal/channels/operation-result`, which Core applies to canonical data.
 *
 * INVARIANTS
 *  - `request` NEVER contains a credential. The worker resolves credentials
 *    itself, server-side, by integration id.
 *  - Core applies every canonical write; the worker only reports facts.
 *  - Operations are durable and idempotent: a crashed worker re-claims the
 *    job, and a duplicate completion is ignored (status is only advanced
 *    from pending/running).
 *  - Every operation ends. One of a kind may be open per integration (a
 *    contact's photo: per contact; a message's files: any number, 401), so an
 *    open one that nothing can finish would refuse all later ones: the worker
 *    reports a job that failed for good, an operation whose job could not be
 *    queued is closed at once, and one whose job is over or gone makes way
 *    for the next request
 *    (releaseAbandonedOperation), or is settled by the timer of
 *    operationFailure.ts.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { enqueueChannelJob } from './jobs.js';
import { redactToken } from '../../../shared/channels/redact.js';

export const PROVIDER_OPERATIONS = [
  'connect',
  'disconnect',
  'webhook_repair',
  'diagnostics',
  'profile_sync',
  'media_fetch',
  'avatar_fetch',
  'outbound_action',
] as const;

export type ProviderOperationKind = (typeof PROVIDER_OPERATIONS)[number];

export type ProviderOperationStatus = 'pending' | 'running' | 'succeeded' | 'failed';

export type ProviderOperation = {
  id: string;
  provider: string;
  operation: ProviderOperationKind;
  workspace_id: string;
  integration_id: string | null;
  installation_id: string | null;
  status: ProviderOperationStatus;
  request: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error_code: string | null;
  error_message: string | null;
  requested_by?: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export class InFlightOperationError extends Error {
  constructor(readonly operation: ProviderOperationKind) {
    super(`a ${operation} operation is already in flight for this integration`);
    this.name = 'InFlightOperationError';
  }
}

type ProviderOperationRequest = {
  provider: string;
  operation: ProviderOperationKind;
  workspaceId: string;
  integrationId: string | null;
  installationId: string | null;
  request?: Record<string, unknown>;
  requestedBy?: string | null;
  maxAttempts?: number;
  /**
   * What the job needs beside the operation (a staged credential). It is
   * written once the operation is ours and before any worker can claim the
   * job, so a request that is refused never touches the open one's.
   */
  staging?: { stage: () => Promise<void>; discard: () => Promise<void> };
};

/**
 * How long an open operation without a live job is left alone: its request may
 * still be queueing the job, or the worker's last report may be on its way.
 */
const ABANDONED_AFTER_MS = 30_000;

/** The row with its account; a file's or a photo's from December 2026 names it in the request. */
function withAccount(operation: ProviderOperation): ProviderOperation {
  if (operation.integration_id) return operation;
  const account = operation.request.integration_id;
  return { ...operation, integration_id: typeof account === 'string' ? account : null };
}

/**
 * Whether nobody is going to finish this open operation: its job ended
 * without reporting back, or never existed. Such a row keeps the
 * integration's one slot for its kind for good, so every later connect would
 * be refused as "already in flight".
 */
export async function isOperationAbandoned(
  config: ServerConfig,
  operation: Pick<ProviderOperation, 'id' | 'integration_id' | 'created_at'>,
): Promise<boolean> {
  if (Date.now() - Date.parse(operation.created_at) < ABANDONED_AFTER_MS) return false;
  const jobs = getServiceClient(config)
    .from('channel_jobs')
    .select('status, updated_at')
    .eq('job_type', 'provider_operation')
    .filter('payload->>operation_id', 'eq', operation.id);
  const { data, error } = await (operation.integration_id
    ? jobs.eq('integration_id', operation.integration_id)
    : jobs.is('integration_id', null));
  if (error) return false;
  // One whose job still waits or runs keeps its place, however old it is; of
  // one that has just ended, the worker's last report may be on its way.
  return ((data ?? []) as Array<{ status: string; updated_at?: string }>).every((job) =>
    job.status !== 'pending' && job.status !== 'running' &&
    !(Date.now() - Date.parse(job.updated_at ?? '') < ABANDONED_AFTER_MS));
}

/** Frees the slot of this kind when its open operation was abandoned. True when it is free. */
async function releaseAbandonedOperation(
  config: ServerConfig,
  integrationId: string,
  { operation, request }: Pick<ProviderOperationRequest, 'operation' | 'request'>,
): Promise<boolean> {
  let inTheWay = getServiceClient(config)
    .from('channel_provider_operations')
    .select('id, integration_id, created_at')
    .eq('integration_id', integrationId)
    .eq('operation', operation)
    .in('status', ['pending', 'running']);
  // Several photo lookups may be open; the one in the way is this contact's.
  if (operation === 'avatar_fetch') inTheWay = inTheWay.eq('request->>contact_id', String(request?.contact_id ?? ''));
  const { data, error } = await inTheWay.limit(1).maybeSingle();
  if (error) return false;
  const open = data as Pick<ProviderOperation, 'id' | 'integration_id' | 'created_at'> | null;
  if (!open) return true;
  if (!(await isOperationAbandoned(config, open))) return false;
  await completeOperation(config, open.id, { status: 'failed', errorCode: 'operation_abandoned', errorMessage: 'its job ended without a report' });
  return true;
}

/** The operations left open for at least `minAgeMs`, oldest first, that nobody is going to finish. */
export async function listAbandonedOperations(
  config: ServerConfig,
  options: { minAgeMs: number; limit: number },
): Promise<ProviderOperation[]> {
  const { data, error } = await getServiceClient(config)
    .from('channel_provider_operations')
    .select('*')
    .in('status', ['pending', 'running'])
    .lt('created_at', new Date(Date.now() - options.minAgeMs).toISOString())
    .order('created_at', { ascending: true })
    .limit(options.limit);
  if (error) throw new Error(`open operations read failed: ${error.message}`);
  const abandoned: ProviderOperation[] = [];
  for (const operation of ((data ?? []) as ProviderOperation[]).map(withAccount)) {
    if (await isOperationAbandoned(config, operation)) abandoned.push(operation);
  }
  return abandoned;
}

/**
 * Records intent and queues execution. Returns the operation id the caller
 * can poll (or await via `awaitOperation`).
 */
export async function requestProviderOperation(
  config: ServerConfig,
  input: ProviderOperationRequest,
): Promise<ProviderOperation> {
  const sb = getServiceClient(config);

  const insert = () => sb
    .from('channel_provider_operations')
    .insert({
      provider: input.provider,
      operation: input.operation,
      workspace_id: input.workspaceId,
      integration_id: input.integrationId,
      installation_id: input.installationId,
      request: assertCredentialFree(input.request ?? {}),
      requested_by: input.requestedBy ?? null,
    })
    .select('*')
    .single();

  let { data, error } = await insert();
  if (
    error && (error as { code?: string }).code === '23505' && input.integrationId &&
    (await releaseAbandonedOperation(config, input.integrationId, input).catch(() => false))
  ) {
    ({ data, error } = await insert());
  }

  if (error) {
    // A partial unique index guarantees a single in-flight operation of a
    // kind per integration — a double click is a no-op, never a double
    // provider mutation.
    if ((error as { code?: string }).code === '23505') throw new InFlightOperationError(input.operation);
    throw new Error(`provider operation create failed: ${error.message}`);
  }

  const operation = withAccount(data as ProviderOperation);

  try {
    await input.staging?.stage();
    await enqueueChannelJob(sb, {
      provider: input.provider,
      jobType: 'provider_operation',
      workspaceId: input.workspaceId,
      integrationId: input.integrationId,
      payload: { operation_id: operation.id, operation: input.operation },
      maxAttempts: input.maxAttempts ?? 5,
    });
  } catch (err) {
    // No job will ever finish it. Its staged input goes first: once the
    // operation is closed, the slot may be the next request's.
    await input.staging?.discard().catch(() => {});
    await completeOperation(config, operation.id, {
      status: 'failed',
      errorCode: 'operation_not_queued',
      errorMessage: err instanceof Error ? err.message : String(err),
    }).catch((closeErr) => {
      console.error(`[channels] operation ${operation.id} could not be closed:`, closeErr instanceof Error ? closeErr.message : closeErr);
    });
    throw err;
  }

  return operation;
}

/**
 * Defence in depth: a credential must never reach the operations table, not
 * even by accident from a future call site. What the messenger itself said of
 * a customer's files (`attachments`) is none of ours: an id of theirs that
 * happens to be written like a bot's token would have the file refused.
 */
function assertCredentialFree(request: Record<string, unknown>): Record<string, unknown> {
  const serialized = JSON.stringify({ ...request, attachments: undefined });
  if (serialized !== redactToken(serialized)) {
    throw new Error('provider operation request must never contain a credential');
  }
  return request;
}

export async function getOperation(
  config: ServerConfig,
  operationId: string,
): Promise<ProviderOperation | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('channel_provider_operations')
    .select('*')
    .eq('id', operationId)
    .maybeSingle();
  if (error) throw new Error(`provider operation read failed: ${error.message}`);
  return data ? withAccount(data as ProviderOperation) : null;
}

/**
 * Whether the same question about a contact is on its way already: a new
 * customer's ten pictures are ten messages, and one look at their photo.
 */
export async function isContactBeingFetched(config: ServerConfig, contactId: string): Promise<boolean> {
  const { data } = await getServiceClient(config)
    .from('channel_provider_operations')
    .select('id')
    .eq('operation', 'avatar_fetch')
    .in('status', ['pending', 'running'])
    .gte('created_at', new Date(Date.now() - ABANDONED_AFTER_MS * 4).toISOString())
    .contains('request', { contact_id: contactId })
    .limit(1);
  return !!data?.length;
}

/** The operation of this kind that is still to be finished for the integration, if any. */
export async function getOpenOperation(
  config: ServerConfig,
  integrationId: string,
  operation: ProviderOperationKind,
): Promise<ProviderOperation | null> {
  const { data, error } = await getServiceClient(config)
    .from('channel_provider_operations')
    .select('*')
    .eq('integration_id', integrationId)
    .eq('operation', operation)
    .in('status', ['pending', 'running'])
    .maybeSingle();
  if (error) throw new Error(`provider operation read failed: ${error.message}`);
  return (data as ProviderOperation | null) ?? null;
}

/** Marks the operation as picked up by a worker. Idempotent. */
export async function markOperationRunning(config: ServerConfig, operationId: string): Promise<void> {
  const sb = getServiceClient(config);
  await sb
    .from('channel_provider_operations')
    .update({ status: 'running', updated_at: new Date().toISOString() })
    .eq('id', operationId)
    .in('status', ['pending', 'running']);
}

/**
 * Terminal transition. Only advances an operation that is still open, so a
 * duplicate worker report (lease expiry + re-claim) cannot rewrite history.
 */
export async function completeOperation(
  config: ServerConfig,
  operationId: string,
  outcome:
    | { status: 'succeeded'; result?: Record<string, unknown> }
    | { status: 'failed'; errorCode: string; errorMessage?: string },
): Promise<void> {
  const sb = getServiceClient(config);
  const now = new Date().toISOString();
  const patch: Record<string, unknown> =
    outcome.status === 'succeeded'
      ? { status: 'succeeded', result: outcome.result ?? {}, error_code: null, error_message: null }
      : {
          status: 'failed',
          error_code: outcome.errorCode.slice(0, 120),
          error_message: outcome.errorMessage ? redactToken(outcome.errorMessage).slice(0, 500) : null,
        };

  const { error } = await sb
    .from('channel_provider_operations')
    .update({ ...patch, updated_at: now, completed_at: now })
    .eq('id', operationId)
    .in('status', ['pending', 'running']);
  if (error) throw new Error(`provider operation completion failed: ${error.message}`);
}

/**
 * Convenience for interactive HTTP routes: wait a bounded time for the worker
 * to finish, so the operator UI can stay synchronous when the worker is
 * healthy, and degrade to "in progress" when it is not.
 *
 * NOTE: this is a DB poll. It performs no provider network I/O.
 */
export async function awaitOperation(
  config: ServerConfig,
  operationId: string,
  timeoutMs = 20_000,
  intervalMs = 400,
): Promise<ProviderOperation | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const operation = await getOperation(config, operationId);
    if (!operation) return null;
    if (operation.status === 'succeeded' || operation.status === 'failed') return operation;
    if (Date.now() >= deadline) return operation;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** Most recent operation of a kind — used by status/diagnostics surfaces. */
export async function latestOperation(
  config: ServerConfig,
  integrationId: string,
  operation: ProviderOperationKind,
): Promise<ProviderOperation | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('channel_provider_operations')
    .select('*')
    .eq('integration_id', integrationId)
    .eq('operation', operation)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`provider operation read failed: ${error.message}`);
  return (data as ProviderOperation | null) ?? null;
}
