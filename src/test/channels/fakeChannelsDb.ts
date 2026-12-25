/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * Minimal in-memory stand-in for the service-role Supabase client used by the
 * channels services.
 *
 * It is deliberately behavioural rather than a mock: it re-implements the
 * exact database invariants the production schema enforces —
 *
 *   * `channel_integrations_account_unique`
 *     UNIQUE (provider, external_account_id) WHERE external_account_id IS NOT NULL
 *   * `claim_channel_provider_account()` / `release_channel_provider_account()`
 *   * `plugin_secrets` upsert on (installation_id, secret_key)
 *   * `channel_provider_operations_{change,avatar}_inflight_uq`: one open
 *     operation of a kind per integration, a contact's photo per contact, a
 *     message's files any number
 *   * `claim_channel_jobs()` and the claim-fenced job updates
 *
 * so the lifecycle tests exercise real ownership/rollback behaviour instead of
 * grepping source files.
 */

export type FakeIntegration = {
  id: string;
  public_integration_id: string;
  workspace_id: string;
  installation_id: string;
  provider: string;
  status: string;
  external_account_id: string | null;
  display_name: string | null;
  username: string | null;
  webhook_registered_at: string | null;
  webhook_verified_at: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  last_error_code: string | null;
  last_error_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

export type FakeSecret = {
  id: string;
  installation_id: string;
  secret_key: string;
  algorithm: string;
  nonce: string;
  ciphertext: string;
  auth_tag: string;
  fingerprint: string;
};

const UNIQUE_VIOLATION = '23505';

/** A row of any table: the client this replaces is untyped too. */
type Row = Record<string, any>;

/** A column, one key of a JSON column (`payload->>operation_id`), or a column of an embedded row (`conversations.workspace_id`). */
function valueOf(row: Row, column: string): unknown {
  if (column.includes('.')) return column.split('.').reduce<unknown>((value, key) => (value as Row | undefined)?.[key], row);
  const [name, key] = column.split('->>');
  if (key === undefined) return row[name];
  const value = row[name]?.[key];
  return value === undefined || value === null ? null : String(value);
}

export class FakeChannelsDb {
  integrations: FakeIntegration[] = [];
  secrets: FakeSecret[] = [];
  operations: Row[] = [];
  jobs: Row[] = [];
  /** `conversation_messages`, each with its conversation embedded: `{ id, conversation_id, metadata, conversations: { workspace_id } }`. */
  messages: Row[] = [];
  /** `conversation_attachments`. */
  attachments: Row[] = [];
  /** `workspace_plugin_installations`; one that is not here is not switched off. */
  installations: Row[] = [];
  /** How often each table was read. */
  reads: Record<string, number> = {};
  /** Forces the next update of a table to fail (DB transition failure tests). */
  failNextUpdate: string | null = null;
  /** Forces the next insert into a table to fail. */
  failNextInsert: string | null = null;
  /** Forces the next read of a table to fail. */
  failNextSelect: string | null = null;

  reset() {
    this.integrations = [];
    this.secrets = [];
    this.operations = [];
    this.jobs = [];
    this.messages = [];
    this.attachments = [];
    this.installations = [];
    this.reads = {};
    this.failNextUpdate = null;
    this.failNextInsert = null;
    this.failNextSelect = null;
  }

  newIntegration(input: Partial<FakeIntegration> & { workspace_id: string; installation_id: string }): FakeIntegration {
    const now = new Date().toISOString();
    const row: FakeIntegration = {
      id: input.id ?? `int_${this.integrations.length + 1}`,
      public_integration_id: input.public_integration_id ?? `pub_${this.integrations.length + 1}`,
      workspace_id: input.workspace_id,
      installation_id: input.installation_id,
      provider: input.provider ?? 'telegram',
      status: input.status ?? 'pending',
      external_account_id: input.external_account_id ?? null,
      display_name: null,
      username: null,
      webhook_registered_at: null,
      webhook_verified_at: null,
      last_inbound_at: null,
      last_outbound_at: null,
      last_error_code: null,
      last_error_at: null,
      metadata: {},
      created_at: now,
      updated_at: now,
      ...input,
    } as FakeIntegration;
    this.integrations.push(row);
    return row;
  }

  integration(id: string): FakeIntegration | undefined {
    return this.integrations.find((r) => r.id === id);
  }

  secret(installationId: string, key: string): FakeSecret | undefined {
    return this.secrets.find((s) => s.installation_id === installationId && s.secret_key === key);
  }

  /** Mirrors the partial unique index. */
  private ownershipConflict(row: FakeIntegration, provider: string, accountId: string): boolean {
    return this.integrations.some(
      (other) => other.id !== row.id && other.provider === provider && other.external_account_id === accountId,
    );
  }

  private rowsFor(table: string): any[] {
    if (table === 'channel_integrations') return this.integrations;
    if (table === 'plugin_secrets') return this.secrets;
    if (table === 'channel_provider_operations') return this.operations;
    if (table === 'channel_jobs') return this.jobs;
    if (table === 'conversation_messages') return this.messages;
    if (table === 'conversation_attachments') return this.attachments;
    if (table === 'workspace_plugin_installations') return this.installations;
    if (table === 'channel_delivery_attempts') return [];
    throw new Error(`FakeChannelsDb: unsupported table ${table}`);
  }

  /** Column defaults and unique indexes of the runtime tables. */
  private insertRow(table: string, row: Row): { data: Row | null; error: { code?: string; message: string } | null } {
    if (this.failNextInsert === table) {
      this.failNextInsert = null;
      return { data: null, error: { message: 'simulated insert failure' } };
    }
    const rows = this.rowsFor(table);
    const now = new Date().toISOString();
    if (table === 'channel_provider_operations') {
      const open = (r: Row) => r.status === 'pending' || r.status === 'running';
      const inTheWay = (r: Row) => open(r) && r.integration_id === row.integration_id && r.operation === row.operation
        && (row.operation !== 'avatar_fetch' || valueOf(r, 'request->>contact_id') === valueOf(row, 'request->>contact_id'));
      if (row.integration_id && row.operation !== 'media_fetch' && rows.some(inTheWay)) {
        return { data: null, error: { code: UNIQUE_VIOLATION, message: 'duplicate key' } };
      }
      const created = {
        id: crypto.randomUUID(), status: 'pending', request: {}, result: null, error_code: null, error_message: null,
        created_at: now, updated_at: now, completed_at: null, ...structuredClone(row),
      };
      rows.push(created);
      return { data: created, error: null };
    }
    if (table === 'channel_jobs') {
      const created = {
        id: crypto.randomUUID(), status: 'pending', attempt_count: 0, max_attempts: 8, payload: {}, available_at: now,
        claim_token: null, claim_expires_at: null, last_error: null, created_at: now, updated_at: now, ...structuredClone(row),
      };
      rows.push(created);
      return { data: created, error: null };
    }
    const created = { id: `row_${rows.length + 1}`, ...row };
    rows.push(created);
    return { data: created, error: null };
  }

  client(): any {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the builders below are plain functions.
    const db = this;

    const selectBuilder = (table: string, columns?: string) => {
      const filters: Array<(row: Row) => boolean> = [];
      // PostgREST returns ONLY the selected columns. Projecting here matters:
      // code that re-inserts a selected row (credential copy) must not carry
      // hidden identity columns along with it.
      const projected =
        columns && !columns.includes('*') && !columns.includes('(')
          ? columns.split(',').map((c) => c.trim()).filter(Boolean)
          : null;
      const project = (row: Row) =>
        row && projected ? Object.fromEntries(projected.map((c) => [c, row[c]])) : row;
      const api: any = {
        neq(col: string, value: unknown) {
          filters.push((row) => valueOf(row, col) !== value);
          return api;
        },
        eq(col: string, value: unknown) {
          filters.push((row) => valueOf(row, col) === value);
          return api;
        },
        filter(col: string, operator: string, value: unknown) {
          if (operator !== 'eq') throw new Error(`FakeChannelsDb: unsupported filter ${operator}`);
          return api.eq(col, value);
        },
        in(col: string, values: unknown[]) {
          filters.push((row) => values.includes(valueOf(row, col)));
          return api;
        },
        contains(col: string, value: Record<string, unknown>) {
          filters.push((row) =>
            Object.entries(value).every(([k, v]) => (row[col] ?? {})[k] === v),
          );
          return api;
        },
        order() {
          return api;
        },
        limit() {
          return api;
        },
        rows() {
          return db.rowsFor(table).filter((row) => filters.every((f) => f(row))).map(project);
        },
        /** A failed read, once, when the test asked for one. */
        failure() {
          db.reads[table] = (db.reads[table] ?? 0) + 1;
          if (db.failNextSelect !== table) return null;
          db.failNextSelect = null;
          return { data: null, error: { message: 'simulated read failure' } };
        },
        async maybeSingle() {
          return api.failure() ?? { data: api.rows()[0] ?? null, error: null };
        },
        async single() {
          const failure = api.failure();
          if (failure) return failure;
          const row = api.rows()[0];
          return row ? { data: row, error: null } : { data: null, error: { message: 'not found' } };
        },
        then(resolve: (v: unknown) => void) {
          resolve(api.failure() ?? { data: api.rows(), error: null });
        },
      };
      return api;
    };

    return {
      from(table: string) {
        return {
          select: (columns?: string) => selectBuilder(table, columns),

          insert(row: Row) {
            const result = db.insertRow(table, row);
            return {
              select: () => ({ single: async () => structuredClone(result) }),
              then(resolve: (v: unknown) => void) {
                resolve({ data: null, error: result.error });
              },
            };
          },
          upsert(row: Row) {
            const rows = db.rowsFor(table);
            const existing = rows.find(
              (r) => r.installation_id === row.installation_id && r.secret_key === row.secret_key,
            );
            if (existing) Object.assign(existing, row);
            else rows.push({ id: `row_${rows.length + 1}`, ...row });
            return Promise.resolve({ data: null, error: null });
          },
          update(patch: Row) {
            const filters: Array<(row: Row) => boolean> = [];
            let returning = false;
            const runner: any = {
              eq(col: string, value: unknown) {
                filters.push((row) => valueOf(row, col) === value);
                return runner;
              },
              in(col: string, values: unknown[]) {
                filters.push((row) => values.includes(valueOf(row, col)));
                return runner;
              },
              select() {
                returning = true;
                return runner;
              },
              then(resolve: (v: unknown) => void) {
                if (db.failNextUpdate === table) {
                  db.failNextUpdate = null;
                  resolve({ data: null, error: { message: 'simulated transition failure' } });
                  return;
                }
                const targets = db.rowsFor(table).filter((row) => filters.every((f) => f(row)));
                for (const row of targets) {
                  if (
                    table === 'channel_integrations' &&
                    patch.external_account_id != null &&
                    db.ownershipConflict(row, row.provider, patch.external_account_id)
                  ) {
                    resolve({ data: null, error: { code: UNIQUE_VIOLATION, message: 'duplicate key' } });
                    return;
                  }
                  Object.assign(row, structuredClone(patch));
                }
                resolve({ data: returning ? targets.map((row) => structuredClone(row)) : null, error: null });
              },
            };
            return runner;
          },
          delete() {
            const filters: Array<(row: Row) => boolean> = [];
            const runner: any = {
              select() {
                return runner;
              },
              eq(col: string, value: unknown) {
                filters.push((row) => row[col] === value);
                return runner;
              },
              then(resolve: (v: unknown) => void) {
                const rows = db.rowsFor(table);
                for (let i = rows.length - 1; i >= 0; i -= 1) {
                  if (filters.every((f) => f(rows[i]))) rows.splice(i, 1);
                }
                resolve({ data: null, error: null });
              },
            };
            return runner;
          },
        };
      },

      async rpc(fn: string, args: any) {
        if (fn === 'claim_channel_provider_account') {
          if (!String(args._external_account_id ?? '').trim()) {
            return { data: null, error: { message: 'external account id is required' } };
          }
          const row = db.integration(args._integration_id);
          if (!row) return { data: 'missing', error: null };
          if (row.external_account_id === args._external_account_id) return { data: 'owned', error: null };
          if (db.ownershipConflict(row, args._provider, args._external_account_id)) {
            return { data: 'conflict', error: null };
          }
          row.external_account_id = args._external_account_id;
          row.updated_at = new Date().toISOString();
          return { data: 'claimed', error: null };
        }
        if (fn === 'release_channel_provider_account') {
          const row = db.integration(args._integration_id);
          if (row) row.external_account_id = null;
          return { data: null, error: null };
        }
        if (fn === 'claim_channel_jobs') {
          const now = Date.now();
          const claimable = db.jobs.filter(
            (job) =>
              (job.status === 'pending' || job.status === 'running') &&
              Date.parse(job.available_at) <= now &&
              (!job.claim_expires_at || Date.parse(job.claim_expires_at) <= now),
          );
          for (const job of claimable) {
            Object.assign(job, {
              status: 'running',
              attempt_count: job.attempt_count + 1,
              claim_token: crypto.randomUUID(),
              claim_expires_at: new Date(now + 120_000).toISOString(),
            });
          }
          return { data: structuredClone(claimable), error: null };
        }
        throw new Error(`FakeChannelsDb: unsupported rpc ${fn}`);
      },
    };
  }
}
