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

/**
 * Kinds that run side by side on one account. The database keeps one open
 * operation of a kind per integration, so that a double click is not two
 * connects; but an album is several messages at once, each with a file of its
 * own to fetch, and every picture after the first was refused; and so was the
 * photo (on Instagram the name too) of whoever wrote while another customer's
 * was being fetched. Such a row names its account in the request, not in the
 * column that rule is on.
 */
const SIDE_BY_SIDE: ReadonlySet<ProviderOperationKind> =
  new Set<ProviderOperationKind>(['media_fetch', 'avatar_fetch']);

/** An open operation this old with no job behind it was never going to finish. */
const ABANDONED_AFTER_MS = 30_000;

/** The row with its account, wherever the row keeps it (SIDE_BY_SIDE). */
function withAccount(operation: ProviderOperation): ProviderOperation {
  if (operation.integration_id || !SIDE_BY_SIDE.has(operation.operation)) return operation;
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
  if (Date.now() - new Date(operation.created_at).getTime() < ABANDONED_AFTER_MS) return false;
  const jobs = getServiceClient(config)
    .from('channel_jobs')
    .select('status')
    .eq('job_type', 'provider_operation')
    .filter('payload->>operation_id', 'eq', operation.id)
    .in('status', ['pending', 'running']);
  const { data, error } = await (operation.integration_id
    ? jobs.eq('integration_id', operation.integration_id)
    : jobs.is('integration_id', null)
  ).limit(1);
  return !error && !(data ?? []).length;
}

/** Frees the slot of this kind when its open operation was abandoned. True when it is free. */
async function releaseAbandonedOperation(
  config: ServerConfig,
  integrationId: string,
  operation: ProviderOperationKind,
): Promise<boolean> {
  const { data, error } = await getServiceClient(config)
    .from('channel_provider_operations')
    .select('id, integration_id, created_at')
    .eq('integration_id', integrationId)
    .eq('operation', operation)
    .in('status', ['pending', 'running'])
    .limit(1)
    .maybeSingle();
  if (error) return false;
  const open = data as Pick<ProviderOperation, 'id' | 'integration_id' | 'created_at'> | null;
  if (!open) return true;
  if (!(await isOperationAbandoned(config, open))) return false;
  await completeOperation(config, open.id, { status: 'failed', errorCode: 'operation_abandoned' });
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
  input: {
    provider: string;
    operation: ProviderOperationKind;
    workspaceId: string;
    integrationId: string | null;
    installationId: string | null;
    request?: Record<string, unknown>;
    requestedBy?: string | null;
    maxAttempts?: number;
  },
): Promise<ProviderOperation> {
  const sb = getServiceClient(config);
  const sideBySide = SIDE_BY_SIDE.has(input.operation);

  const insert = () => sb
    .from('channel_provider_operations')
    .insert({
      provider: input.provider,
      operation: input.operation,
      workspace_id: input.workspaceId,
      integration_id: sideBySide ? null : input.integrationId,
      installation_id: input.installationId,
      request: assertCredentialFree({
        ...input.request,
        ...(sideBySide ? { integration_id: input.integrationId } : {}),
      }),
      requested_by: input.requestedBy ?? null,
    })
    .select('*')
    .single();

  let { data, error } = await insert();
  if (
    error && (error as { code?: string }).code === '23505' && input.integrationId &&
    (await releaseAbandonedOperation(config, input.integrationId, input.operation).catch(() => false))
  ) {
    ({ data, error } = await insert());
  }

  if (error) {
    // The partial unique index guarantees a single in-flight operation of a
    // kind per integration — a double click is a no-op, never a double
    // provider mutation.
    if ((error as { code?: string }).code === '23505') throw new InFlightOperationError(input.operation);
    throw new Error(`provider operation create failed: ${error.message}`);
  }

  const operation = data as ProviderOperation;

  await enqueueChannelJob(sb, {
    provider: input.provider,
    jobType: 'provider_operation',
    workspaceId: input.workspaceId,
    integrationId: input.integrationId,
    payload: { operation_id: operation.id, operation: input.operation },
    maxAttempts: input.maxAttempts ?? 5,
  });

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
