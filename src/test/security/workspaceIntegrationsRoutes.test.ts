/**
 * GoTrue-off closure (item 6) — email logs, contact channel badges/call
 * history, workspace provider settings, workspace privacy-export storage
 * override, and workspace email templates. These used to be direct
 * browser supabase.from() calls relying on auth.uid()-scoped RLS
 * (owner/admin for email_logs/workspace_provider_settings/provider_configs/
 * email_templates, plain membership for conversations/call_sessions/
 * call_recordings) — all silently broken under first-party auth. Now
 * routed through server/routes/workspaceIntegrations.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';

/** Response JSON. Assertions reach into arbitrary shapes, so this stays
 *  deliberately loose — but `unknown`-loose, not `any`-loose. */
type JsonBody = Record<string, unknown>;

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};

/** What a PostgREST call resolves to, and what a thenable here hands back. */
type Resolved = { data: unknown; error: { message: string } | null };
type Resolve = (value: Resolved) => unknown;

/**
 * The fake query builder. Written as a named self-referential interface rather
 * than `any` because that self-reference IS the thing being modelled: every
 * filter method returns the same builder so calls chain, and only a terminal
 * (`maybeSingle`, `then`) resolves.
 */
interface FakeBuilder {
  select: () => FakeBuilder;
  eq: (col: string, val: unknown) => FakeBuilder;
  not: (col: string, op: string, val: unknown) => FakeBuilder;
  in: (col: string, vals: unknown[]) => FakeBuilder;
  order: (col: string, opts?: { ascending?: boolean }) => FakeBuilder;
  limit: (n: number) => FakeBuilder;
  range: (from: number, to: number) => FakeBuilder;
  insert: (payload: Row) => {
    select: () => { single: () => Promise<Resolved> };
    then: (resolve: Resolve) => unknown;
  };
  upsert: (payload: Row, opts?: { onConflict?: string }) => {
    select: () => { single: () => Promise<Resolved> };
  };
  update: (patch: Row) => FakeTerminal;
  delete: () => FakeTerminal;
  maybeSingle: () => Promise<Resolved>;
  then: (resolve: Resolve) => unknown;
}

interface FakeTerminal {
  eq: (col: string, val: unknown) => FakeTerminal;
  in: (col: string, vals: unknown[]) => FakeTerminal;
  then: (resolve: Resolve) => unknown;
}

/** The table's unique key, as the database has it: a second insert is refused. */
const UNIQUE: Record<string, string[]> = { provider_configs: ['workspace_id', 'provider_type', 'provider_name'] };
/** The writes ("table.verb") the database refuses in a test. */
const refused = new Set<string>();

function fakeClient() {
  return {
    from(table: string) {
      const rows: Row[] = db[table] || (db[table] = []);
      const filters: Array<(r: Row) => boolean> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitN: number | null = null;
      let offsetN = 0;
      const builder: FakeBuilder = {
        select: () => builder,
        eq(col: string, val: unknown) { filters.push((r: Row) => r[col] === val); return builder; },
        not(col: string, op: string, val: unknown) {
          if (op === 'is' && val === null) filters.push((r: Row) => r[col] !== null && r[col] !== undefined);
          return builder;
        },
        in(col: string, vals: unknown[]) { filters.push((r: Row) => vals.includes(r[col])); return builder; },
        order(col: string, opts?: { ascending?: boolean }) { orderCol = col; orderAsc = opts?.ascending ?? true; return builder; },
        limit(n: number) { limitN = n; return builder; },
        range(from: number, to: number) { offsetN = from; limitN = to - from + 1; return builder; },
        insert(payload: Row) {
          if (UNIQUE[table] && rows.some((r) => UNIQUE[table].every((k) => r[k] === payload[k]))) {
            const duplicate: Resolved = { data: null, error: { message: 'duplicate key value violates unique constraint' } };
            return { select: () => ({ single: async () => duplicate }), then: (resolve: Resolve) => resolve(duplicate) };
          }
          const inserted = { id: payload.id ?? crypto.randomUUID(), created_at: new Date().toISOString(), ...payload };
          rows.push(inserted);
          return {
            select: () => ({ single: async () => ({ data: inserted, error: null }) }),
            then: (resolve: Resolve) => resolve({ data: [inserted], error: null }),
          };
        },
        upsert(payload: Row, opts?: { onConflict?: string }) {
          if (refused.has(`${table}.upsert`)) {
            return { select: () => ({ single: async () => ({ data: null, error: { message: 'refused' } }) }) };
          }
          const keys = (opts?.onConflict || 'id').split(',');
          const idx = rows.findIndex((r) => keys.every((k) => r[k] === payload[k]));
          let row: Row;
          if (idx >= 0) { Object.assign(rows[idx], payload); row = rows[idx]; }
          else { row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...payload }; rows.push(row); }
          return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
        },
        update(patch: Row) {
          const scoped: Array<(r: Row) => boolean> = [...filters];
          const updateBuilder: FakeTerminal = {
            eq(col: string, val: unknown) { scoped.push((r: Row) => r[col] === val); return updateBuilder; },
            in(col: string, vals: unknown[]) { scoped.push((r: Row) => vals.includes(r[col])); return updateBuilder; },
            then(resolve: Resolve) {
              if (refused.has(`${table}.update`)) return resolve({ data: null, error: { message: 'refused' } });
              for (const r of rows) if (scoped.every((f) => f(r))) Object.assign(r, patch);
              return resolve({ data: null, error: null });
            },
          };
          return updateBuilder;
        },
        delete() {
          const scoped: Array<(r: Row) => boolean> = [...filters];
          const deleteBuilder: FakeTerminal = {
            eq(col: string, val: unknown) { scoped.push((r: Row) => r[col] === val); return deleteBuilder; },
            in(col: string, vals: unknown[]) { scoped.push((r: Row) => vals.includes(r[col])); return deleteBuilder; },
            then(resolve: Resolve) {
              db[table] = rows.filter((r) => !scoped.every((f) => f(r)));
              return resolve({ data: null, error: null });
            },
          };
          return deleteBuilder;
        },
        maybeSingle: async () => {
          let matched = rows.filter((r) => filters.every((f) => f(r)));
          if (orderCol) {
            const c = orderCol;
            matched = [...matched].sort((a, b) => (a[c] === b[c] ? 0 : (a[c] > b[c] ? 1 : -1) * (orderAsc ? 1 : -1)));
          }
          if (limitN != null) matched = matched.slice(offsetN, offsetN + limitN);
          return { data: matched[0] ?? null, error: null };
        },
        then(resolve: Resolve) {
          let matched = rows.filter((r) => filters.every((f) => f(r)));
          if (orderCol) {
            const c = orderCol;
            matched = [...matched].sort((a, b) => (a[c] === b[c] ? 0 : (a[c] > b[c] ? 1 : -1) * (orderAsc ? 1 : -1)));
          }
          if (limitN != null) matched = matched.slice(offsetN, offsetN + limitN);
          return resolve({ data: matched, error: null });
        },
      };
      return builder;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'is_workspace_member') {
        const member = (db.workspace_members || []).find(
          (m) => m.workspace_id === args._workspace_id && m.user_id === args._user_id,
        );
        return { data: !!member, error: null };
      }
      return { data: null, error: null };
    },
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));

vi.mock('../../../server/middleware/adminBypass.js', () => ({
  isGlobalAdmin: async () => false,
}));

vi.mock('../../../server/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'gs_session',
  validateSessionToken: async (_config: unknown, token: string | undefined) => {
    if (!token) return null;
    const user = db.__sessions?.find((s) => s.token === token);
    return user ? { sessionId: 's1', userId: user.userId, email: 'x@example.com' } : null;
  },
  verifyOriginForMutation: () => true,
}));

const { workspaceIntegrationsRouter } = await import('../../../server/routes/workspaceIntegrations.js');

const app = express();
app.use((req, _res, next) => {
  (req as express.Request & { serverConfig: unknown }).serverConfig = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: ['*'] };
  next();
});
app.use(cookieParser());
app.use(express.json());
app.use('/api/workspace-integrations', workspaceIntegrationsRouter);

const server = http.createServer(app).listen(0);
const port = () => (server.address() as AddressInfo).port;

function call(method: string, path: string, token: string | null, body?: unknown): Promise<{ status: number; json: JsonBody }> {
  const payload = body === undefined ? null : JSON.stringify(body);
  const headers: Record<string, string> = {};
  if (token) headers.cookie = `gs_session=${token}`;
  if (payload) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(payload));
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: port(), path, method, headers }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        let json: JsonBody = {};
        try { json = JSON.parse(d || '{}'); } catch { json = { raw: d }; }
        resolve({ status: res.statusCode || 0, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const WS_A = crypto.randomUUID();
const WS_B = crypto.randomUUID();
const OWNER_A = crypto.randomUUID();
const AGENT_A = crypto.randomUUID();
const OWNER_B = crypto.randomUUID();

beforeEach(() => {
  for (const key of Object.keys(db)) delete db[key];
  refused.clear();
  db.__sessions = [
    { token: 'owner-a-token', userId: OWNER_A },
    { token: 'agent-a-token', userId: AGENT_A },
    { token: 'owner-b-token', userId: OWNER_B },
  ];
  db.workspace_members = [
    { workspace_id: WS_A, user_id: OWNER_A, role: 'owner' },
    { workspace_id: WS_A, user_id: AGENT_A, role: 'agent' },
    { workspace_id: WS_B, user_id: OWNER_B, role: 'owner' },
  ];
});

describe('GET /:workspaceId/email-logs — owner/admin only', () => {
  beforeEach(() => {
    db.email_logs = [
      { id: 'l1', workspace_id: WS_A, status: 'sent', created_at: '2026-01-01', recipient_email: 'x@a.com', subject: 's', provider_name: 'p' },
      { id: 'l2', workspace_id: WS_B, status: 'sent', created_at: '2026-01-01', recipient_email: 'y@b.com', subject: 's', provider_name: 'p' },
    ];
  });

  it('owner can read their workspace email logs', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/email-logs`, 'owner-a-token');
    expect(res.status).toBe(200);
    expect((res.json.logs as Array<{ id: string }>).map((l: { id: string }) => l.id)).toEqual(['l1']);
  });

  it('plain member (non owner/admin) is denied', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/email-logs`, 'agent-a-token');
    expect(res.status).toBe(403);
  });

  it('cannot read another workspace\'s email logs even as its own owner', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_B}/email-logs`, 'owner-a-token');
    expect(res.status).toBe(403);
  });

  it('rejects unauthenticated', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/email-logs`, null);
    expect(res.status).toBe(401);
  });
});

describe('GET /:workspaceId/contact-channels — member level', () => {
  beforeEach(() => {
    db.conversations = [
      { id: 'c1', workspace_id: WS_A, contact_id: 'contact-1' },
      { id: 'c2', workspace_id: WS_A, contact_id: 'contact-2' },
      { id: 'c3', workspace_id: WS_B, contact_id: 'contact-3' },
    ];
    db.call_sessions = [
      { id: 'call1', workspace_id: WS_A, context_type: 'conversation', context_id: 'c2', created_at: '2026-01-02' },
      { id: 'call2', workspace_id: WS_B, context_type: 'conversation', context_id: 'c1', created_at: '2026-01-02' },
    ];
  });

  it('member can read channel badges for their own workspace', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/contact-channels`, 'agent-a-token');
    expect(res.status).toBe(200);
    expect(res.json.channels['contact-1']).toEqual({ chat: true, call: false, calls: 0, lastCallAt: null });
    expect(res.json.channels['contact-2'].call).toBe(true);
    expect(res.json.channels['contact-3']).toBeUndefined();
  });

  it('non-member of the workspace is denied', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/contact-channels`, 'owner-b-token');
    expect(res.status).toBe(403);
  });
});

describe('GET /:workspaceId/contacts/:contactId/calls — tenant isolation', () => {
  beforeEach(() => {
    db.contacts = [
      { id: 'contact-1', workspace_id: WS_A },
      { id: 'contact-x', workspace_id: WS_B },
    ];
    db.conversations = [{ id: 'c1', contact_id: 'contact-1' }];
    db.call_sessions = [
      { id: 'call1', workspace_id: WS_A, context_type: 'conversation', context_id: 'c1', created_at: '2026-01-02', assigned_agent_id: null },
      { id: 'call2', workspace_id: WS_B, context_type: 'conversation', context_id: 'c1', created_at: '2026-01-03', assigned_agent_id: null },
    ];
  });

  it('returns call history for a contact in the caller\'s own workspace, of that workspace\'s calls', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/contacts/contact-1/calls`, 'owner-a-token');
    expect(res.status).toBe(200);
    expect((res.json.calls as Row[]).map((c) => c.id)).toEqual(['call1']);
  });

  it('the wait is worked out from the call\'s own times: until the answer, else until its end, none while it waits', async () => {
    const made = '2026-01-02T10:00:00.000Z';
    const at = (seconds: number) => new Date(Date.parse(made) + seconds * 1000).toISOString();
    const row = (id: string, times: Row) => ({ id, workspace_id: WS_A, context_type: 'conversation', context_id: 'c1', assigned_agent_id: null, created_at: made, wait_seconds: 0, ...times });
    db.call_sessions = [
      row('answered', { state: 'ended', started_at: at(95), connected_at: at(97), ended_at: at(200) }),
      row('connected', { state: 'active', connected_at: at(12) }),
      // Its room was opened anew during the call.
      row('reopened', { state: 'active', started_at: at(600), connected_at: at(20) }),
      row('missed', { state: 'missed', ended_at: at(45) }),
      row('waiting', { state: 'ringing' }),
    ];
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/contacts/contact-1/calls`, 'owner-a-token');
    expect(Object.fromEntries((res.json.calls as Row[]).map((c) => [c.id, c.wait_seconds])))
      .toEqual({ answered: 95, connected: 12, reopened: 20, missed: 45, waiting: null });
  });

  it('a contact belonging to a DIFFERENT workspace 404s, even under a valid workspaceId the caller owns', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/contacts/contact-x/calls`, 'owner-a-token');
    expect(res.status).toBe(404);
  });

  it('cannot query another workspace\'s contact at all (denied at the workspace gate)', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_B}/contacts/contact-x/calls`, 'owner-a-token');
    expect(res.status).toBe(403);
  });
});

describe('workspace provider settings — manage:true (owner/admin only)', () => {
  it('owner can read, upsert, and delete a provider setting', async () => {
    const put = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
      provider_type: 'ai', provider_name: 'openai', enabled: true, config: {}, secrets: {},
    });
    expect(put.status).toBe(200);
    expect((put.json.setting as Row).workspace_id).toBe(WS_A);

    const get = await call('GET', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token');
    expect(get.json.settings as unknown[]).toHaveLength(1);

    const del = await call('DELETE', `/api/workspace-integrations/${WS_A}/providers/ai`, 'owner-a-token');
    expect(del.status).toBe(200);
    const after = await call('GET', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token');
    expect(after.json.settings).toHaveLength(0);
  });

  it('a plain member cannot read or write provider settings', async () => {
    expect((await call('GET', `/api/workspace-integrations/${WS_A}/providers`, 'agent-a-token')).status).toBe(403);
    expect((await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'agent-a-token', {
      provider_type: 'ai', provider_name: 'x', enabled: true, config: {}, secrets: {},
    })).status).toBe(403);
  });

  // ── Email is platform infrastructure, not a workspace setting ──────────
  //
  // Removing the card from Settings → Providers is not a control: this route
  // is reachable directly with a workspace owner's own session. A workspace
  // email provider would have let that owner put their own Resend key and
  // From address in front of the platform's password resets, verification
  // codes and invitations.

  it('a workspace owner cannot save an email provider', async () => {
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
      provider_type: 'email', provider_name: 'resend', enabled: true,
      config: { from_email: 'attacker@evil.example' }, secrets: { api_key: 'nope' },
    });
    expect(res.status).toBe(400);
    const after = await call('GET', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token');
    expect(after.json.settings).toHaveLength(0);
  });

  it('rejects it outright rather than silently stripping the type', async () => {
    // A zod object strips unknown KEYS, but provider_type is a declared field
    // with an enum: a bad value fails the parse instead of being dropped and
    // written as something else.
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
      provider_type: 'email', provider_name: 'smtp', enabled: true, config: {}, secrets: {},
    });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe('Invalid input');
  });

  it('still lets a workspace delete a legacy email provider row', async () => {
    // DELETE stays open on purpose — it can only remove, and clearing a row
    // left over from before this rule is exactly what it is for.
    const del = await call('DELETE', `/api/workspace-integrations/${WS_A}/providers/email`, 'owner-a-token');
    expect(del.status).toBe(200);
  });

  // ── SSRF: a workspace AI base_url is validated on write ─────────────────
  it.each([
    'http://93.184.216.34/v1',
    'https://169.254.169.254/latest/meta-data',
    'https://[::ffff:169.254.169.254]/v1',
    'https://127.0.0.1:11434/v1',
    'https://10.1.2.3/v1',
    'https://metadata.google.internal/v1',
    'not-a-url',
  ])('rejects an AI base_url of %s with 400 and writes nothing', async (baseUrl) => {
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
      provider_type: 'ai', provider_name: 'openai', enabled: true, config: { base_url: baseUrl }, secrets: {},
    });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe('invalid_base_url');
    const after = await call('GET', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token');
    expect(after.json.settings).toHaveLength(0);
  });

  it('validates the legacy `endpoint` key too', async () => {
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
      provider_type: 'ai', provider_name: 'azure_openai', enabled: true, config: { endpoint: 'https://192.168.0.10/' }, secrets: {},
    });
    expect(res.status).toBe(400);
  });

  it('accepts a public https base_url and an empty one', async () => {
    for (const base_url of ['https://93.184.216.34/v1', '']) {
      const res = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
        provider_type: 'ai', provider_name: 'openai', enabled: true, config: { base_url }, secrets: {},
      });
      expect(res.status).toBe(200);
    }
  });

  it('accepts an operator allow-listed private host (AI_PROVIDER_PRIVATE_HOSTS)', async () => {
    process.env.AI_PROVIDER_PRIVATE_HOSTS = 'ollama.internal';
    try {
      const res = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
        provider_type: 'ai', provider_name: 'ollama', enabled: true,
        config: { base_url: 'http://ollama.internal:11434/v1' }, secrets: {},
      });
      expect(res.status).toBe(200);
    } finally {
      delete process.env.AI_PROVIDER_PRIVATE_HOSTS;
    }
  });

  it('refuses webhook settings: no event is ever sent from them', async () => {
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
      provider_type: 'webhook', provider_name: 'webhook', enabled: true,
      config: { webhook_url: 'https://example.com/hook' }, secrets: { signing_key: 'k' },
    });
    expect(res.status).toBe(400);
    expect(db.workspace_provider_settings ?? []).toHaveLength(0);
  });

  // ── The stored secrets never go back to the browser (2026-12-16) ──────
  it('GET and PUT answer secretSet (names only), never the secrets', async () => {
    const put = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
      provider_type: 'ai', provider_name: 'openai', enabled: true,
      config: { model: 'm-1' }, secrets: { api_key: 'sk-TOPSECRET' },
    });
    expect(put.status).toBe(200);
    expect(JSON.stringify(put.json)).not.toContain('sk-TOPSECRET');
    expect((put.json.setting as Row).secrets).toBeUndefined();
    expect((put.json.setting as Row).secretSet).toEqual({ api_key: true });

    const get = await call('GET', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token');
    expect(JSON.stringify(get.json)).not.toContain('sk-TOPSECRET');
    const row = (get.json.settings as Row[])[0];
    expect(row.secrets).toBeUndefined();
    expect(row.secretSet).toEqual({ api_key: true });
    expect(row.config).toEqual({ model: 'm-1' });
    // Still stored on the server.
    expect((db.workspace_provider_settings[0].secrets as Row).api_key).toBe('sk-TOPSECRET');
  });

  it('GET hides a legacy AI row\'s plaintext key too', async () => {
    db.workspace_provider_settings = [{
      id: 'legacy-ai', workspace_id: WS_A, provider_type: 'ai', provider_name: 'openai', enabled: true,
      config: { model: 'x' }, secrets: { api_key: 'sk-LEGACYKEY', empty: '' },
    }];
    const get = await call('GET', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token');
    expect(JSON.stringify(get.json)).not.toContain('sk-LEGACYKEY');
    expect((get.json.settings as Row[])[0].secretSet).toEqual({ api_key: true });
  });

  it('a PUT keeps a stored secret sent blank or left out, and null removes it', async () => {
    const body = (secrets: Row) => ({ provider_type: 'ai', provider_name: 'openai', enabled: true, config: {}, secrets });
    await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', body({ api_key: 'sk-ONE' }));
    await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', body({}));
    expect((db.workspace_provider_settings[0].secrets as Row).api_key).toBe('sk-ONE');
    await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', body({ api_key: '' }));
    expect((db.workspace_provider_settings[0].secrets as Row).api_key).toBe('sk-ONE');
    await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', body({ api_key: 'sk-TWO' }));
    expect((db.workspace_provider_settings[0].secrets as Row).api_key).toBe('sk-TWO');
    await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', body({ api_key: null }));
    expect((db.workspace_provider_settings[0].secrets as Row).api_key).toBeUndefined();
  });

  it('rejects an invalid provider_type', async () => {
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/providers`, 'owner-a-token', {
      provider_type: 'not-a-real-type', provider_name: 'x', enabled: true, config: {}, secrets: {},
    });
    expect(res.status).toBe(400);
  });
});

describe('workspace privacy-export storage override — manage:true', () => {
  // What an S3 storage needs beside its bucket; the look-alikes need an address too.
  const KEYS = { access_key_id: 'AKIA-DUMMY', secret_access_key: 'dummy-secret' };
  const AT = { ...KEYS, endpoint: 'https://93.184.216.34' };

  it('owner can set and read the storage override; a previous override is deactivated, not left dangling active', async () => {
    const first = await call('PUT', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token', {
      provider_name: 's3', config: { ...KEYS, bucket: 'one' },
    });
    expect(first.status).toBe(200);

    const second = await call('PUT', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token', {
      provider_name: 'minio', config: { ...AT, bucket: 'two' },
    });
    expect(second.status).toBe(200);

    const activeRows = db.provider_configs.filter((r) => r.workspace_id === WS_A && r.is_active);
    expect(activeRows).toHaveLength(1);
    expect(activeRows[0].provider_name).toBe('minio');

    const get = await call('GET', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token');
    expect((get.json.storage as Row).provider_name).toBe('minio');
  });

  const PATH = `/api/workspace-integrations/${WS_A}/privacy-storage`;
  const save = (provider_name: string, config: Row) => call('PUT', PATH, 'owner-a-token', { provider_name, config });
  const active = () => (db.provider_configs ?? []).filter((r) => r.workspace_id === WS_A && r.is_active);

  it('the same storage is saved again, and an earlier one is taken up again', async () => {
    expect((await save('s3', { ...KEYS, bucket: 'one' })).status).toBe(200);
    expect((await save('s3', { ...KEYS, bucket: 'two' })).status).toBe(200);
    expect(active().map((r) => (r.config as Row).bucket)).toEqual(['two']);

    expect((await save('minio', { ...AT, bucket: 'three' })).status).toBe(200);
    expect((await save('s3', { ...KEYS, bucket: 'four' })).status).toBe(200);
    expect(active().map((r) => [r.provider_name, (r.config as Row).bucket])).toEqual([['s3', 'four']]);
  });

  it('a save that fails leaves the storage in use as it was, never the platform\'s', async () => {
    await save('s3', { ...KEYS, bucket: 'one' });
    refused.add('provider_configs.upsert');
    expect((await save('minio', { ...AT, bucket: 'two' })).status).toBe(500);
    expect((await save('s3', { ...KEYS, bucket: 'two' })).status).toBe(500);
    expect(active().map((r) => (r.config as Row).bucket)).toEqual(['one']);
  });

  it('a former storage that could not be turned off is told as a failure', async () => {
    await save('s3', { ...KEYS, bucket: 'one' });
    refused.add('provider_configs.update');
    expect((await save('minio', { ...AT, bucket: 'two' })).status).toBe(500);
    refused.clear();
    expect((await save('minio', { ...AT, bucket: 'two' })).status).toBe(200);
    expect(active().map((r) => r.provider_name)).toEqual(['minio']);
  });

  it('the stored keys stay on the server: the answers say which are saved', async () => {
    const put = await save('s3', { bucket: 'one', access_key_id: 'AKIA-DUMMY', secret_access_key: 'dummy-secret' });
    const get = await call('GET', PATH, 'owner-a-token');
    for (const { json } of [put, get]) {
      expect(JSON.stringify(json)).not.toContain('AKIA-DUMMY');
      expect(JSON.stringify(json)).not.toContain('dummy-secret');
      expect(json.storage).toMatchObject({
        provider_name: 's3', config: { bucket: 'one' }, missing: [], secretSet: { access_key_id: true, secret_access_key: true },
      });
    }
    // An alias an older row may carry, and Bunny's own key.
    db.provider_configs = [
      { id: 'old', workspace_id: WS_A, provider_type: 'privacy_export_storage', provider_name: 'minio', is_active: true, config: { bucket: 'b', secret_key: 'dummy-alias' } },
    ];
    expect(JSON.stringify((await call('GET', PATH, 'owner-a-token')).json)).not.toContain('dummy-alias');
    expect(JSON.stringify((await save('bunny_storage', { storage_zone: 'z', api_key: 'dummy-api-key' })).json)).not.toContain('dummy-api-key');
  });

  it('a key sent blank or left out keeps the stored one, for the same provider only', async () => {
    await save('s3', { bucket: 'one', access_key_id: 'AKIA-DUMMY', secret_access_key: 'dummy-secret' });
    await save('s3', { bucket: 'two' });
    await save('s3', { bucket: 'two', region: 'eu-west-1', secret_access_key: '' });
    expect(active()[0].config).toEqual({ bucket: 'two', region: 'eu-west-1', access_key_id: 'AKIA-DUMMY', secret_access_key: 'dummy-secret' });
    await save('s3', { bucket: 'two', secret_access_key: 'dummy-secret-2' });
    expect((active()[0].config as Row).secret_access_key).toBe('dummy-secret-2');

    const minio = { bucket: 'three', endpoint: 'https://93.184.216.34', access_key_id: 'm', secret_access_key: 'dummy-m' };
    await save('minio', minio);
    expect(active()[0].config).toEqual(minio);
    // The form was told of no saved key when the provider changed.
    expect((await save('s3', { bucket: 'four' })).json).toMatchObject({ missing: ['access_key_id', 'secret_access_key'] });
    expect(active()[0].config).toEqual(minio);
  });

  it('a plain member cannot set the storage override', async () => {
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'agent-a-token', {
      provider_name: 's3', config: {},
    });
    expect(res.status).toBe(403);
  });

  it('rejects an invalid provider_name', async () => {
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token', {
      provider_name: 'not-a-real-provider', config: {},
    });
    expect(res.status).toBe(400);
  });

  it('refuses the local disk: a workspace cannot pick a directory on the server', async () => {
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token', {
      provider_name: 'local', config: { local_path: '/app' },
    });
    expect(res.status).toBe(400);
  });

  it('refuses an endpoint inside the network, over http, or one that rewrites the URL (SSRF)', async () => {
    const before = (db.provider_configs || []).length;
    for (const cfg of [
      { endpoint: 'http://172.17.0.1:8000', bucket: 'b' },
      { endpoint: 'https://10.0.0.5', bucket: 'b' },
      { endpoint: 'https://127.0.0.1:9000', bucket: 'b' },
      { endpoint: 'https://93.184.216.34?x=', bucket: 'b' },
      { endpoint: 'https://93.184.216.34', bucket: 'x?y' },
      { region: 'x.evil.example/' },
    ]) {
      const res = await call('PUT', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token', {
        provider_name: 'minio', config: cfg,
      });
      expect(res.status, JSON.stringify(cfg)).toBe(400);
      expect(res.json.error).toBe('invalid_storage_config');
    }
    expect((db.provider_configs || []).length).toBe(before);
  });

  it('accepts a public https endpoint', async () => {
    const res = await call('PUT', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token', {
      provider_name: 'minio', config: { ...AT, bucket: 'exports' },
    });
    expect(res.status).toBe(200);
  });

  it('owner can clear the override', async () => {
    await call('PUT', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token', { provider_name: 's3', config: { ...KEYS, bucket: 'one' } });
    const del = await call('DELETE', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token');
    expect(del.status).toBe(200);
    const get = await call('GET', `/api/workspace-integrations/${WS_A}/privacy-storage`, 'owner-a-token');
    expect(get.json.storage).toBeNull();
  });

  it('a storage without what its provider needs is not put in use, and one stored so says what it lacks', async () => {
    await save('s3', { ...KEYS, bucket: 'one' });
    for (const [provider, config, missing] of [
      ['s3', { bucket: '' }, ['bucket']],
      ['minio', { bucket: 'b' }, ['access_key_id', 'secret_access_key', 'endpoint']],
      ['bunny_storage', {}, ['storage_zone', 'api_key']],
    ] as Array<[string, Row, string[]]>) {
      const res = await save(provider, config);
      expect([res.status, res.json]).toEqual([400, { error: 'incomplete_storage_config', missing }]);
    }
    expect(active().map((r) => [r.provider_name, (r.config as Row).bucket])).toEqual([['s3', 'one']]);
    expect(((await call('GET', PATH, 'owner-a-token')).json.storage as Row).missing).toEqual([]);

    db.provider_configs = [
      { id: 'old', workspace_id: WS_A, provider_type: 'privacy_export_storage', provider_name: 's3', is_active: true, config: {} },
    ];
    expect(((await call('GET', PATH, 'owner-a-token')).json.storage as Row).missing).toEqual(['bucket', 'access_key_id', 'secret_access_key']);
  });
});

describe('workspace email templates — manage:true', () => {
  beforeEach(() => {
    db.email_templates = [
      { id: 't1', workspace_id: WS_A, slug: 'welcome', locale: 'en' },
      { id: 't2', workspace_id: WS_B, slug: 'welcome', locale: 'en' },
    ];
  });

  it('owner reads only their own workspace templates', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/email-templates`, 'owner-a-token');
    expect(res.status).toBe(200);
    expect((res.json.templates as Array<{ id: string }>).map((t: { id: string }) => t.id)).toEqual(['t1']);
  });

  it('a plain member is denied', async () => {
    const res = await call('GET', `/api/workspace-integrations/${WS_A}/email-templates`, 'agent-a-token');
    expect(res.status).toBe(403);
  });
});
