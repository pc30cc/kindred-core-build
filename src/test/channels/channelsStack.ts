/**
 * Core and the Channels Worker as they really are, for tests of a messenger's
 * connection: the plugins and the internal routes on a local port, the
 * Worker's own batch loop, and between them one in-memory database. Only the
 * provider is a double (`onProvider`): every request that does not go to the
 * local port is answered by it, and one it does not know fails the test.
 *
 * The database keeps what the connect flow leans on: one row per id, one
 * account per integration (`channel_integrations_account_unique` and its two
 * RPCs), one open operation of a kind per integration, and the claim of a job.
 * A claim does not wait for a retry's time to come.
 *
 * The test file mocks `server/supabase.js` with `stackDb.client`, and the
 * session with `workspaceAuth` as it needs it.
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type RequestHandler } from 'express';
import { vi } from 'vitest';

export type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { code?: string; message: string } | null; count?: number };

const OPEN = ['pending', 'running'];

/** `column`, or one text field of a JSON column: `payload->>operation_id`. */
function read(row: Row, path: string): unknown {
  const [column, key] = path.split('->>');
  if (!key) return row[column] ?? null;
  const value = (row[column] as Row | null | undefined)?.[key];
  return value === undefined || value === null ? null : String(value);
}

export class StackDb {
  tables: Record<string, Row[]> = {};
  /** Every row as it was written, so that nothing secret can pass unseen. */
  writes: Array<{ table: string; row: Row }> = [];
  /** Updates the database does not answer, once each; `written`: it took place all the same. */
  outages: Array<{ table: string; when: (patch: Row) => boolean; written?: boolean }> = [];

  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }

  reset(): void {
    this.tables = {};
    this.writes = [];
    this.outages = [];
  }

  private conflict(table: string, row: Row, self?: Row): boolean {
    const others = this.rows(table).filter((other) => other !== self);
    if (others.some((other) => other.id === row.id)) return true;
    if (table === 'channel_integrations' && row.external_account_id) {
      return others.some((other) => other.provider === row.provider && other.external_account_id === row.external_account_id);
    }
    if (table === 'channel_provider_operations' && row.integration_id && OPEN.includes(String(row.status))) {
      return others.some(
        (other) => other.integration_id === row.integration_id && other.operation === row.operation && OPEN.includes(String(other.status)),
      );
    }
    return false;
  }

  private insert(table: string, input: Row): Answer {
    const now = new Date().toISOString();
    const defaults: Record<string, Row> = {
      channel_integrations: {
        external_account_id: null, display_name: null, username: null, webhook_registered_at: null, webhook_verified_at: null,
        last_inbound_at: null, last_outbound_at: null, last_error_code: null, last_error_at: null, metadata: {},
      },
      channel_provider_operations: { status: 'pending', result: null, error_code: null, error_message: null },
      channel_jobs: { status: 'pending', attempt_count: 0, claim_token: null },
      workspace_plugin_installations: { settings: {} },
    };
    const row = { id: randomUUID(), created_at: now, updated_at: now, ...defaults[table], ...structuredClone(input) };
    if (this.conflict(table, row)) return { data: null, error: { code: '23505', message: 'duplicate key value' } };
    this.rows(table).push(row);
    this.writes.push({ table, row: structuredClone(row) });
    return { data: [row], error: null };
  }

  private from(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let columns: string[] | null = null;
    const sorts: Array<{ column: string; ascending: boolean }> = [];
    let max = Infinity;
    let returning = true;
    let work: () => Answer = () => {
      const found = this.rows(table).filter((row) => filters.every((filter) => filter(row))).map((row, index) => ({ row, index }));
      found.sort((a, b) => {
        for (const { column, ascending } of sorts) {
          const [left, right] = [a.row[column] ?? null, b.row[column] ?? null];
          // Nothing comes last, whichever way (`nullsFirst: false`).
          if ((left === null) !== (right === null)) return left === null ? 1 : -1;
          const order = left === null ? 0 : String(left).localeCompare(String(right));
          if (order) return ascending ? order : -order;
        }
        // Rows of one instant: the later one counts as the newer.
        return sorts.at(-1)?.ascending === false ? b.index - a.index : a.index - b.index;
      });
      return { data: found.slice(0, max).map(({ row }) => row), error: null };
    };
    const matching = () => this.rows(table).filter((row) => filters.every((filter) => filter(row)));

    const run = (): Answer => {
      const { data, error } = work();
      if (error || !returning) return { data: null, error, count: (data as Row[] | null)?.length };
      const project = (row: Row) => (columns ? Object.fromEntries(columns.map((column) => [column, row[column] ?? null])) : row);
      return { data: (data as Row[]).map((row) => structuredClone(project(row))), error: null };
    };
    const builder = {
      select: (list = '*') => {
        returning = true;
        columns = list.includes('*') ? null : list.split(',').map((column) => column.trim());
        return builder;
      },
      insert: (row: Row) => {
        returning = false;
        work = () => this.insert(table, row);
        return builder;
      },
      upsert: (row: Row, options?: { onConflict?: string }) => {
        returning = false;
        work = () => {
          const keys = (options?.onConflict ?? 'id').split(',');
          const existing = this.rows(table).find((other) => keys.every((key) => other[key] === row[key]));
          if (!existing) return this.insert(table, row);
          Object.assign(existing, structuredClone(row));
          this.writes.push({ table, row: structuredClone(existing) });
          return { data: [existing], error: null };
        };
        return builder;
      },
      update: (patch: Row) => {
        returning = false;
        work = () => {
          const outage = this.outages.find((one) => one.table === table && one.when(patch));
          if (outage) this.outages.splice(this.outages.indexOf(outage), 1);
          const unanswered: Answer = { data: null, error: { message: 'connection terminated' } };
          if (outage && !outage.written) return unanswered;
          const found = matching();
          for (const row of found) {
            if (this.conflict(table, { ...row, ...patch }, row)) return { data: null, error: { code: '23505', message: 'duplicate key value' } };
            Object.assign(row, structuredClone(patch));
            this.writes.push({ table, row: structuredClone(row) });
          }
          return outage ? unanswered : { data: found, error: null };
        };
        return builder;
      },
      delete: () => {
        returning = false;
        work = () => {
          const gone = matching();
          this.tables[table] = this.rows(table).filter((row) => !gone.includes(row));
          return { data: gone, error: null };
        };
        return builder;
      },
      eq: (path: string, value: unknown) => (filters.push((row) => read(row, path) === value), builder),
      neq: (path: string, value: unknown) => (filters.push((row) => read(row, path) !== value), builder),
      in: (path: string, values: unknown[]) => (filters.push((row) => values.includes(read(row, path))), builder),
      is: (path: string, value: unknown) => (filters.push((row) => read(row, path) === value), builder),
      gte: (path: string, value: string) => (filters.push((row) => String(read(row, path)) >= value), builder),
      lt: (path: string, value: string) => (filters.push((row) => String(read(row, path)) < value), builder),
      filter: (path: string, _operator: 'eq', value: unknown) => (filters.push((row) => read(row, path) === value), builder),
      order: (column: string, options?: { ascending?: boolean; nullsFirst?: false }) => (sorts.push({ column, ascending: options?.ascending !== false }), builder),
      limit: (count: number) => ((max = count), builder),
      maybeSingle: async () => {
        const { data, error } = run();
        return { data: (data as Row[] | null)?.[0] ?? null, error };
      },
      single: async () => {
        const { data, error } = run();
        const row = (data as Row[] | null)?.[0] ?? null;
        return { data: row, error: error ?? (row ? null : { code: 'PGRST116', message: 'no rows' }) };
      },
      then: <T>(resolve: (answer: Answer) => T, reject?: (reason: unknown) => T) => Promise.resolve().then(run).then(resolve, reject),
    };
    return builder;
  }

  private rpc(name: string, args: Row): Answer {
    if (name === 'claim_channel_jobs') {
      const claimed = this.rows('channel_jobs').filter((job) => job.status === 'pending');
      for (const job of claimed) Object.assign(job, { status: 'running', attempt_count: Number(job.attempt_count) + 1, claim_token: randomUUID() });
      return { data: structuredClone(claimed), error: null };
    }
    // There is one Core here, and it always gets the lease.
    if (/^observability_\w+_ticker_lease$/.test(name)) return { data: true, error: null };
    const row = this.rows('channel_integrations').find((integration) => integration.id === args._integration_id);
    if (name === 'claim_channel_provider_account') {
      if (!row) return { data: 'missing', error: null };
      if (row.external_account_id === args._external_account_id) return { data: 'owned', error: null };
      if (this.conflict('channel_integrations', { ...row, external_account_id: args._external_account_id }, row)) return { data: 'conflict', error: null };
      row.external_account_id = args._external_account_id;
      return { data: 'claimed', error: null };
    }
    if (name === 'release_channel_provider_account') {
      if (row) row.external_account_id = null;
      return { data: null, error: null };
    }
    throw new Error(`StackDb: unknown rpc ${name}`);
  }

  client = () => ({
    from: (table: string) => this.from(table),
    rpc: async (name: string, args: Row = {}) => this.rpc(name, args),
  });
}

export const stackDb = new StackDb();

export type ProviderCall = { method: string; url: URL; body: Row; token: string | null };
/** What the provider answers: a JSON body with 200, `[status, body]`, or an answer of any other kind. */
export type ProviderAnswer = Row | [number, Row] | Response;

/** A request's body, however it was sent: JSON, a form, or none. */
function bodyOf(body: RequestInit['body']): Row {
  if (body instanceof FormData || body instanceof URLSearchParams) return Object.fromEntries(body.entries());
  if (typeof body !== 'string') return {};
  return body.startsWith('{') ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
}

/**
 * The provider's side of every request that leaves this machine. The handler
 * throws for a call the test did not foresee; `calls` keeps them all.
 */
export function onProvider(handler: (call: ProviderCall) => ProviderAnswer | Promise<ProviderAnswer>): ProviderCall[] {
  const calls: ProviderCall[] = [];
  const local = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.hostname === '127.0.0.1') return local(input, init);
    const headers = new Headers(init.headers);
    const call: ProviderCall = {
      method: init.method ?? 'GET',
      url,
      body: bodyOf(init.body),
      token: headers.get('authorization')?.replace(/^Bearer /, '') ?? null,
    };
    calls.push(call);
    const answer = await handler(call);
    if (answer instanceof Response) return answer;
    const [status, body] = Array.isArray(answer) ? answer : [200, answer];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}

export const CORE_SECRET = 'core-secret-for-tests';

export const stackConfig = {
  coreInternalSecret: CORE_SECRET,
  channelsWebhookSigningKey: 's'.repeat(64),
  pluginSecretsMasterKey: Buffer.alloc(32, 7).toString('base64'),
  publicChannelsBaseUrl: 'https://channels.example.com',
  channelsWorkerHeartbeatEnabled: false,
};

/** Core on a local port, with the given routers. */
export async function startCore(routers: Record<string, RequestHandler>) {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { serverConfig: unknown }).serverConfig = stackConfig;
    next();
  });
  app.use(express.json());
  for (const [path, router] of Object.entries(routers)) app.use(path, router);
  const server = http.createServer(app).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function call(method: string, path: string, body?: Row): Promise<{ status: number; body: Row }> {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: (await response.json()) as Row };
  }
  return { url, call, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
