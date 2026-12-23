// @vitest-environment node
/**
 * A recording whose plan could not be read when it started: no number of
 * days is known, so none is stamped (docs/CALL_RECORDING_RETENTION.md). It
 * has no expiry, so it is never deleted, until the janitor can read the plan
 * and stamps the plan's own days, counted from its creation. The Super
 * Admin's restore and adopt change nothing meanwhile.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';
import { startTestServer } from '../callWidget/callWidgetHttp';

const ent = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));
vi.mock('../../../server/middleware/featureGating.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/middleware/featureGating.js')>()),
  checkEntitlementFromDB: async () => ent.value,
}));
vi.mock('../../../server/services/calls/controlPlane.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/calls/controlPlane.js')>()),
  loadCallControlPlane: async () => ({ retention_default_days: 30 }),
}));
vi.mock('../../../server/services/storage/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/storage/index.js')>()),
  resolveStorageConfig: async () => ({ provider: 'local' }),
}));

const UNREADABLE = { allowed: false, plan: 'error', reason: 'rpc_error' };
const YEAR = { allowed: true, limit: 365, plan: 'business' };
const WS = '11111111-1111-4111-8111-111111111111';
const CALL = '55555555-5555-4555-8555-555555555555';
const REC = '66666666-6666-4666-8666-666666666666';
const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'k' };

const { applyEvent } = await import('../../../server/routes/livekitWebhook.js');
const { stampPendingRetention } = await import('../../../server/services/recordings/retentionJanitor.js');
const { adminCallsRouter } = await import('../../../server/routes/adminCalls.js');
const admin = startTestServer('/api/admin/calls', adminCallsRouter, CONFIG, { origin: 'https://panel.example' });
afterAll(() => admin.close());

const started = () => applyEvent(CONFIG as never, { event: 'egress_started', room: { name: 'room-1' }, egressInfo: { egressId: 'EG_1' } } as never);
const row = () => db.call_recordings[0];

beforeEach(() => {
  db.call_sessions = [{ id: CALL, workspace_id: WS, provider: 'livekit', provider_room_id: 'room-1', recording_state: 'pending', state: 'active' }];
  db.call_recordings = [];
  db.audit_logs = [];
});

describe('a recording made while the plan cannot be read', () => {
  it('gets no expiry, and the plan\'s own once it answers, from its creation', async () => {
    ent.value = UNREADABLE;
    await started();
    expect(row()).toMatchObject({ workspace_id: WS, retention_policy: 'pending', retention_expires_at: null, metadata: { retention_source: 'pending' } });
    Object.assign(row(), { id: REC, created_at: '2026-11-01T10:00:00.000Z' });

    expect(await stampPendingRetention(CONFIG as never)).toBe(0); // still unread
    expect(row()).toMatchObject({ retention_policy: 'pending', retention_expires_at: null });

    ent.value = YEAR;
    expect(await stampPendingRetention(CONFIG as never)).toBe(1);
    expect(row()).toMatchObject({ retention_policy: '365d', retention_expires_at: '2027-11-01T10:00:00.000Z' });
    // Once: a later change of the plan never moves it.
    ent.value = { ...YEAR, limit: 7 };
    expect(await stampPendingRetention(CONFIG as never)).toBe(0);
    expect(row()).toMatchObject({ retention_policy: '365d' });
  });

  it('a plan that answers is stamped at once, as before', async () => {
    ent.value = YEAR;
    await started();
    expect(row()).toMatchObject({ retention_policy: '365d', metadata: { retention_source: 'workspace_or_plan' } });
    expect(row().retention_expires_at).toMatch(/^\d{4}-/);
  });

  it('restore and adopt say so and leave the row as it is', async () => {
    ent.value = UNREADABLE;
    const base = { id: REC, call_session_id: CALL, workspace_id: WS, legal_hold: false, created_at: '2026-11-01T10:00:00.000Z', call_sessions: { workspace_id: WS } };
    for (const [action, stored] of [
      ['retention-restore', { retention_policy: 'override:9d', retention_expires_at: '2026-11-10T10:00:00.000Z' }],
      ['retention-adopt', { retention_policy: 'default', retention_expires_at: null }],
    ] as const) {
      db.call_recordings = [{ ...base, ...stored }];
      const res = await admin.post(`/api/admin/calls/recordings/${REC}/${action}`, {});
      expect(res.status, `${action}: ${res.text}`).toBe(503);
      expect(res.body).toEqual({ error: 'plan_unavailable' });
      expect(row()).toMatchObject(stored);
      expect(db.audit_logs).toEqual([]);
    }
  });
});

describe('adopting a recording made before retention was stamped', () => {
  const adopt = async (stored: Record<string, unknown>) => {
    db.call_recordings = [{ id: REC, call_session_id: CALL, workspace_id: WS, legal_hold: false, created_at: '2026-01-01T10:00:00.000Z', call_sessions: { workspace_id: WS }, ...stored }];
    return admin.post(`/api/admin/calls/recordings/${REC}/retention-adopt`, {});
  };

  it("takes the workspace's own retention: such a row carries the column's default", async () => {
    ent.value = YEAR;
    const res = await adopt({ retention_policy: 'default', retention_expires_at: null });
    expect(res.status, res.text).toBe(200);
    expect(row()).toMatchObject({ retention_policy: '365d', retention_expires_at: '2027-01-01T10:00:00.000Z' });
    expect(db.audit_logs).toHaveLength(1);
    expect(db.audit_logs[0]).toMatchObject({ old_value: { retention_policy: 'default', retention_expires_at: null } });
  });

  it('refuses a row whose retention is already managed', async () => {
    ent.value = YEAR;
    for (const stored of [
      { retention_policy: 'unlimited', retention_expires_at: null },
      { retention_policy: 'override:unlimited', retention_expires_at: null },
      { retention_policy: 'pending', retention_expires_at: null },
      { retention_policy: '30d', retention_expires_at: '2026-01-31T10:00:00.000Z' },
      { retention_policy: 'default', retention_expires_at: '2026-01-31T10:00:00.000Z' },
    ]) {
      const res = await adopt(stored);
      expect(res.status, stored.retention_policy).toBe(409);
      expect(row()).toMatchObject(stored);
    }
  });
});

describe('changing a recording the janitor deleted a moment before', () => {
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['legal-hold', { enabled: true }, {}],
    ['retention-override', { mode: 'unlimited' }, {}],
    ['retention-restore', {}, { retention_policy: 'override:30d' }],
    ['retention-adopt', {}, { retention_policy: 'default', retention_expires_at: null }],
  ])('%s answers that it is gone, not that it is done', async (action, body, stored) => {
    ent.value = YEAR;
    const base = { id: REC, call_session_id: CALL, workspace_id: WS, legal_hold: false, retention_policy: '30d', retention_expires_at: '2026-01-31T10:00:00.000Z', created_at: '2026-01-01T10:00:00.000Z', call_sessions: { workspace_id: WS }, ...stored };
    db.call_recordings = [{ ...base }];
    const path = `/api/admin/calls/recordings/${REC}/${action}`;
    expect((await admin.post(path, body)).status).toBe(200);
    expect(db.audit_logs).toHaveLength(1);

    db.call_recordings = [{ ...base }];
    db.audit_logs = [];
    const from = fakeClient.from;
    const spy = vi.spyOn(fakeClient, 'from').mockImplementation((table: string) => {
      const b = from(table);
      const read = b.maybeSingle;
      b.maybeSingle = async () => { const r = await read(); db.call_recordings = []; return r; };
      return b;
    });
    try {
      const res = await admin.post(path, body);
      expect(res.status, res.text).toBe(404);
      expect(res.body).toEqual({ error: 'not_found' });
      expect(db.audit_logs).toEqual([]);
    } finally { spy.mockRestore(); }
  });
});
