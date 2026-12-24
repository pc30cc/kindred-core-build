// @vitest-environment node
/**
 * A website source set to refresh daily, weekly or monthly is synced on its
 * own (server/services/ai-agent/sourceRefreshTicker.ts): once its last sync
 * is that old, through the queue every sync goes through, within the plan's
 * monthly sync jobs and only where the assistant may read websites.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeTables, type Row } from './helpers/knowledgeTables';

const NOW = Date.parse('2026-12-16T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

let db: KnowledgeTables;
let leased: boolean;
let jobsPerMonth: number;
let off: { platform?: string; websites?: boolean; plan?: string; unreadable?: string };

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client() }));
vi.mock('../../../server/services/observability/tickerLease.js', () => ({
  acquireTickerLease: async () => leased,
  releaseTickerLease: async () => {},
}));
vi.mock('../../../server/services/ai-agent/limits.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/limits.js')>()),
  resolveAiAgentDataLimits: async () => ({ limits: { ai_kb_jobs_per_month: jobsPerMonth } }),
}));
vi.mock('../../../server/services/ai-agent/platformGuards.js', () => ({
  assertAiAgentPlatformEnabledForWorkspace: async (_c: unknown, ws: string) => ({ ok: off.platform !== ws }),
  assertFeatureEnabled: async (_c: unknown, feature: string) => ({ ok: !(feature === 'websites' && off.websites) }),
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  checkModuleAccess: async (_u: string, _k: string, ws: string, module: string) => {
    if (off.unreadable === ws) throw new Error('connection reset');
    return { allowed: module === 'ai_assistant' && off.plan !== ws };
  },
}));

import { queueWebsiteCrawl } from '../../../server/services/ai-agent/sourceJobs';
import { runSourceRefreshOnce } from '../../../server/services/ai-agent/sourceRefreshTicker';

const source = (id: string, refresh_interval: string, syncedHoursAgo: number | null, more: Row = {}): Row => ({
  id, workspace_id: 'ws-1', source_type: 'website', status: 'active', refresh_interval,
  last_synced_at: syncedHoursAgo === null ? null : ago(syncedHoursAgo), ...more,
});
const job = (source_id: string, hoursAgo: number, status: string, more: Row = {}): Row => ({
  id: `job-${source_id}`, workspace_id: 'ws-1', source_id, job_type: 'website_sync', status, priority: 100, created_at: ago(hoursAgo), ...more,
});
const jobs = () => db.table('ai_source_sync_jobs');
const pass = () => runSourceRefreshOnce({} as never, NOW);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  db = new KnowledgeTables();
  leased = true;
  jobsPerMonth = -1;
  off = {};
});

describe('the refresh of website sources', () => {
  it('queues a sync for each source past its interval, and for no other', async () => {
    db.rows.ai_data_sources = [
      source('daily-due', 'daily', 24), source('daily-fresh', 'daily', 20),
      source('weekly-due', 'weekly', 7 * 24), source('weekly-fresh', 'weekly', 6 * 24),
      source('monthly-due', 'monthly', 30 * 24), source('monthly-fresh', 'monthly', 29 * 24),
      source('never-synced', 'daily', null), source('failed', 'daily', 48, { status: 'failed' }),
      source('manual', 'manual', 9999), source('paused', 'daily', 48, { status: 'paused' }),
      source('deleted', 'daily', 48, { status: 'deleted' }), source('file', 'daily', 48, { source_type: 'file' }),
    ];
    const due = ['daily-due', 'failed', 'monthly-due', 'never-synced', 'weekly-due'];
    expect(await pass()).toEqual(due);
    expect(jobs().map((j) => j.source_id)).toEqual(due);
    expect(jobs()[0]).toMatchObject({
      workspace_id: 'ws-1', job_type: 'website_sync', status: 'queued', created_by: null,
      metadata: { trigger: 'schedule', refresh_interval: 'daily' },
    });
    expect(db.table('ai_source_sync_logs')).toHaveLength(due.length);
    // The next pass finds their jobs.
    expect(await pass()).toEqual([]);
    expect(jobs()).toHaveLength(due.length);
  });

  it('a sync that failed or was cancelled is tried again after another interval', async () => {
    db.rows.ai_data_sources = ['a', 'b', 'c'].map((id) => source(id, 'daily', 72));
    db.rows.ai_source_sync_jobs = [job('a', 5, 'failed'), job('b', 5, 'cancelled'), job('c', 25, 'failed')];
    expect(await pass()).toEqual(['c']);
  });

  it('counts in the plan\'s monthly sync jobs, and waits when they are used up', async () => {
    jobsPerMonth = 3;
    db.rows.ai_data_sources = [source('a', 'daily', 48), source('b', 'daily', 48), source('c', 'daily', 48, { workspace_id: 'ws-2' })];
    db.rows.ai_source_sync_jobs = [job('x', 60, 'completed'), job('y', 60, 'completed')];
    expect(await pass()).toEqual(['a', 'c']);
  });

  it('only where the assistant may read websites', async () => {
    db.rows.ai_data_sources = ['ws-1', 'ws-2', 'ws-3'].map((ws) => source(ws, 'daily', 48, { workspace_id: ws }));
    off = { platform: 'ws-1', plan: 'ws-2' };
    expect(await pass()).toEqual(['ws-3']);
    off = { websites: true };
    db.rows.ai_source_sync_jobs = [];
    expect(await pass()).toEqual([]);
  });

  it('a source that cannot be asked about does not hold the others up', async () => {
    db.rows.ai_data_sources = ['ws-1', 'ws-2', 'ws-3'].map((ws) => source(ws, 'daily', 48, { workspace_id: ws }));
    off = { unreadable: 'ws-2' };
    expect(await pass()).toEqual(['ws-1', 'ws-3']);
    off = {};
    expect(await pass()).toEqual(['ws-2']);
  });

  it('stands behind the syncs people start, until someone asks for it', async () => {
    db.rows.ai_data_sources = [source('a', 'daily', 48)];
    await pass();
    expect(jobs()[0].priority).toBeGreaterThan(100);
    const asked = await queueWebsiteCrawl({} as never, { workspaceId: 'ws-1', sourceId: 'a', jobType: 'website_sync', createdBy: 'owner' });
    expect(asked).toMatchObject({ ok: true, reused: true });
    expect(jobs()).toHaveLength(1);
    expect(jobs()[0].priority).toBe(100);
  });

  it('runs on one replica, and a list it cannot read queues nothing', async () => {
    db.rows.ai_data_sources = [source('a', 'daily', 48)];
    leased = false;
    expect(await pass()).toEqual([]);
    leased = true;
    db.failOn.add('ai_source_sync_jobs:select');
    expect(await pass()).toEqual([]);
    db.failOn.clear();
    expect(await pass()).toEqual(['a']);
  });
});
