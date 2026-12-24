/* eslint-disable @typescript-eslint/no-explicit-any -- the Supabase double is intentionally loose. */
/**
 * Where a locked-data export is stored, and how it leaves (locks/exportWorker.ts,
 * privacy/storageResolver.ts, privacy/expirySweep.ts):
 *  - it is a system file: the storage's max_file_size, the limit of what people
 *    upload, never refuses it;
 *  - a workspace's own export storage that may not be used right now fails the
 *    job; the export never lands in another storage instead;
 *  - the hourly sweep looks at every expired file, however many of them cannot
 *    be deleted, and records a failure once.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-export-'));
type Row = Record<string, any>;
let tables: Record<string, Row[]> = {};
let unreadable = new Set<string>();

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  const orders: string[] = [];
  let range: [number, number] = [0, 999];
  let patch: Row | null = null;
  const run = () => {
    if (unreadable.has(table)) return { data: null, error: { message: `${table} read failed` } };
    const hits = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    if (patch) {
      for (const r of hits) Object.assign(r, patch);
      return { data: hits, error: null };
    }
    for (const c of [...orders].reverse()) hits.sort((a, b) => (String(a[c]) < String(b[c]) ? -1 : String(a[c]) > String(b[c]) ? 1 : 0));
    return { data: hits.slice(range[0], range[1] + 1), error: null };
  };
  const one = async () => {
    const { data, error } = run();
    return { data: data?.[0] ?? null, error };
  };
  const q: any = {
    select: () => q,
    order: (c: string) => { orders.push(c); return q; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
    in: (c: string, v: unknown[]) => { const s = new Set(v); filters.push((r) => s.has(r[c])); return q; },
    gt: (c: string, v: string) => { filters.push((r) => r[c] != null && String(r[c]) > v); return q; },
    gte: (c: string, v: string) => { filters.push((r) => r[c] != null && String(r[c]) >= v); return q; },
    lt: (c: string, v: string) => { filters.push((r) => r[c] != null && String(r[c]) < v); return q; },
    not: (c: string) => { filters.push((r) => r[c] != null); return q; },
    limit: (n: number) => { range = [0, Math.min(n, 1000) - 1]; return q; },
    range: (a: number, b: number) => { range = [a, b]; return q; },
    update: (p: Row) => { patch = p; return q; },
    insert: async (p: Row | Row[]) => {
      (tables[table] ??= []).push(...(Array.isArray(p) ? p : [p]).map((r) => ({ created_at: new Date().toISOString(), ...r })));
      return { data: null, error: null };
    },
    maybeSingle: one,
    single: one,
    then: (ok: any, bad: any) => Promise.resolve(run()).then(ok, bad),
  };
  return q;
}
vi.mock('../../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: query,
    rpc: () => ({ range: async (a: number, b: number) => ({ data: (tables.conversations ?? []).map((c) => c.id).slice(a, b + 1), error: null }) }),
  }),
}));

const h = vi.hoisted(() => ({ own: null as any, del: null as any, deleted: [] as string[], uploads: [] as any[] }));
vi.mock('../../../../server/services/storage/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../../server/services/storage/index.js')>();
  return {
    ...real,
    resolveStorageConfig: async () => h.own,
    // Without the owner's write lease (its own suite), the real upload with its size check.
    uploadWithConfigForOwner: async (_c: unknown, _o: unknown, storage: any, req: any) => {
      h.uploads.push(storage);
      return real.uploadWithConfig(storage, req);
    },
    downloadFile: async (_c: unknown, _w: string, key: string) => ({ success: true, data: Buffer.alloc(Number(key.split('/').pop())) }),
    deleteWithConfig: async (storage: any, key: string) => {
      const r = await h.del(storage, key);
      if (r.success) h.deleted.push(key);
      return r;
    },
    logWorkspaceStorageUsage: async () => undefined,
  };
});

const exporter = await import('../../../../server/services/billing/locks/exportWorker.js');
const { resolvePrivacyStoragePolicy } = await import('../../../../server/services/privacy/storageResolver.js');
const { runExpirySweepTick } = await import('../../../../server/services/privacy/expirySweep.js');
const { billingLockExportRouter } = await import('../../../../server/routes/billingLockExport.js');

const config = {} as any;
const MB = 1024 * 1024;
const HOUR = 3_600_000;
const LOCAL = { provider: 'local', localPath: DIR, publicUrl: 'https://files.test' };
/** An address of our own network: the resolver refuses it, as it does a name that does not resolve. */
const refusedOverride = { workspace_id: WS, provider_type: 'privacy_export_storage', is_active: true, provider_name: 's3', config: { endpoint: 'https://10.1.2.3', bucket: 'b', access_key_id: 'k', secret_access_key: 'dummy' } };

function job(over: Row = {}): any {
  const row = { id: randomUUID(), workspace_id: WS, status: 'running', kinds: ['conversation'], attempts: 1, created_at: new Date().toISOString(), ...over };
  (tables.billing_lock_exports ??= []).push(row);
  return row;
}
/** A stored export whose 7 days are over. */
const expired = (workspaceId: string, id: string, provider = 'local') => job({
  id, workspace_id: workspaceId, status: 'completed', artifact_storage_provider: provider,
  artifact_storage_key: `workspace/${workspaceId}/billing-exports/${id}.zip`,
  expires_at: new Date(Date.now() - HOUR).toISOString(),
});
const uuid = (prefix: string, n: number) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeEach(() => {
  tables = { workspaces: [{ id: WS, status: 'active' }, { id: OTHER, status: 'active' }] };
  unreadable = new Set();
  h.own = { ...LOCAL };
  h.del = async () => ({ success: true });
  h.deleted = [];
  h.uploads = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));

describe('storing an export', () => {
  it('is not refused by the limit of what people upload', async () => {
    h.own = { ...LOCAL, maxFileSizeMB: 1 };
    const chat = randomUUID();
    tables.conversations = [{ id: chat, workspace_id: WS }];
    // Three files a person may upload, together over the limit of one.
    tables.conversation_attachments = [1, 2, 3].map((n) => ({
      id: randomUUID(), conversation_id: chat, workspace_id: WS, status: 'attached', file_name: `f${n}`, size_bytes: 0.9 * MB, storage_path: `x/${Math.floor(0.9 * MB)}`,
    }));
    const row = job();
    await exporter.processLockExportJob(config, row);
    expect(row).toMatchObject({ status: 'completed', counts: { conversation: 1, attachments: 3, attachments_omitted: 0 } });
    expect(row.artifact_size_bytes).toBeGreaterThan(2 * MB);
    expect(fs.statSync(path.join(DIR, row.artifact_storage_key)).size).toBe(row.artifact_size_bytes);
    // The whole attachment budget fits, with the chats, contacts and articles on top.
    expect(h.uploads[0].maxFileSizeMB * MB).toBeGreaterThan(2 * exporter.LOCK_EXPORT_ATTACHMENT_BUDGET);
  });

  it('fails, and goes nowhere else, while the workspace\'s own export storage is refused', async () => {
    tables.provider_configs = [refusedOverride];
    await expect(exporter.processLockExportJob(config, job())).rejects.toThrow(/refused/);
    expect(h.uploads).toHaveLength(0);
  });

  it('fails while it cannot be read whether the workspace has an export storage of its own', async () => {
    unreadable.add('provider_configs');
    await expect(exporter.resolveLockExportStorage(config, WS)).rejects.toThrow(/provider_configs read failed/);
    await expect(resolvePrivacyStoragePolicy(config, WS)).rejects.toThrow(/provider_configs read failed/);
    unreadable = new Set(['app_runtime_config']);
    await expect(exporter.resolveLockExportStorage(config, WS)).rejects.toThrow(/app_runtime_config read failed/);
  });

  it('is tried again when the workspace could not be read', async () => {
    unreadable.add('workspaces');
    // 'workspace_not_active' would fail the job for good.
    await expect(exporter.processLockExportJob(config, job())).rejects.toThrow(/workspaces read failed/);
  });

  it('uses the workspace\'s storage when no export storage is set up', async () => {
    expect(await exporter.resolveLockExportStorage(config, WS)).toMatchObject({ provider: 'local' });
  });

  it('a download answers 503, not "gone", while the storage is refused', async () => {
    tables.provider_configs = [refusedOverride];
    job({
      status: 'completed', artifact_storage_provider: 's3', artifact_storage_key: 'k', updated_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + HOUR).toISOString(), download_token_hash: exporter.hashLockExportToken('tok'),
    });
    const app = express().use((req, _res, next) => { (req as any).serverConfig = config; next(); }).use('/a', billingLockExportRouter);
    const res = await request(app).get('/a/locked-export/download?token=tok');
    expect([res.status, res.body]).toEqual([503, { error: 'EXPORT_UNAVAILABLE' }]);
  });
});

describe('the hourly sweep', () => {
  it('reaches every expired export, however many cannot be deleted', async () => {
    // The storage of 130 exports was changed since; another workspace's comes last.
    for (let i = 0; i < 130; i += 1) expired(WS, uuid('a', i), 's3');
    const last = expired(OTHER, uuid('f', 1));
    const fresh = job({ ...expired(OTHER, uuid('f', 2)), id: uuid('f', 3), expires_at: new Date(Date.now() + HOUR).toISOString() });
    tables.billing_lock_exports = tables.billing_lock_exports.filter((r) => r.id !== uuid('f', 2));

    expect(await exporter.purgeExpiredLockExports(config)).toEqual({ purged: 1, skipped: 130 });
    expect(last).toMatchObject({ status: 'expired', artifact_storage_key: null });
    expect(fresh.status).toBe('completed');
    expect(h.deleted).toEqual([`workspace/${OTHER}/billing-exports/${last.id}.zip`]);
  });

  it('asks a storage that does not answer once per run, not once per file', async () => {
    let asked = 0;
    const now = Date.now;
    h.del = async (_s: unknown, key: string) => {
      if (!key.includes(WS)) return { success: true };
      asked += 1;
      const waited = asked * 60_000;
      vi.spyOn(Date, 'now').mockImplementation(() => now() + waited);
      throw new Error('provider request timed out');
    };
    for (let i = 0; i < 5; i += 1) expired(WS, uuid('a', i));
    expired(OTHER, uuid('f', 1));
    expect(await exporter.purgeExpiredLockExports(config)).toEqual({ purged: 1, skipped: 5 });
    expect(asked).toBe(1);
  });

  describe('of the privacy exports', () => {
    const privacyJob = (workspaceId: string, id: string, provider: string) => {
      const row = {
        id, workspace_id: workspaceId, actor_user_id: 'u', action: 'export', status: 'completed', artifact_storage_provider: provider,
        artifact_storage_key: `workspace/${workspaceId}/exports/privacy/${id}.zip`, artifact_path: 'p', artifact_size_bytes: 1,
        expires_at: new Date(Date.now() - HOUR).toISOString(),
      };
      (tables.privacy_jobs ??= []).push(row);
      return row as Row;
    };
    const audits = (action: string) => (tables.audit_logs ?? []).filter((r) => r.action === action);

    beforeEach(() => {
      tables.app_runtime_config = [{ key: 'privacy_export_storage', value: { provider: 'local', config: { local_path: DIR } } }];
    });

    it('reaches every expired one, however many cannot be deleted', async () => {
      for (let i = 0; i < 130; i += 1) privacyJob(WS, uuid('a', i), 's3');
      const last = privacyJob(OTHER, uuid('f', 1), 'local');
      await runExpirySweepTick(config);
      expect(last).toMatchObject({ artifact_path: null, artifact_storage_key: null });
      expect(audits('privacy.export.expired_purged').map((r) => r.entity_id)).toEqual([last.id]);
    });

    it('records a file it cannot delete once, and deletes it when it can', async () => {
      const row = privacyJob(WS, uuid('a', 1), 's3');
      for (let hour = 0; hour < 3; hour += 1) await runExpirySweepTick(config);
      expect(audits('privacy.export.expired_purge_failed')).toHaveLength(1);
      expect(row.artifact_path).toBe('p');
      row.artifact_storage_provider = 'local';
      await runExpirySweepTick(config);
      expect(row.artifact_path).toBeNull();
      expect(audits('privacy.export.expired_purge_failed')).toHaveLength(1);
    });
  });
});
