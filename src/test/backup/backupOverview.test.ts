// @vitest-environment node
/**
 * Super Admin → Backup & Recovery (server/services/backup/backupService.ts):
 * a healthy backup raises no alert of its own, and what a run recorded about
 * itself (its checksum, an off-site repository it could not reach) is read
 * from the run, since backup_health() returns neither.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
let runs: Row[] = [];
let runsError: { message: string } | null = null;

/** The columns of backup_health(), as the database returns them. */
const HEALTH = ['kind', 'backup_id', 'status', 'finished_at', 'age_seconds', 'bytes', 'encrypted', 'verification_status', 'verified_at', 'last_restore_tested_at', 'destination', 'lsn'];

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (name: string) => ({
      data: name === 'backup_health' ? runs.filter((r) => r.latest).map((r) => Object.fromEntries(HEALTH.map((c) => [c, r[c] ?? null]))) : [],
      error: null,
    }),
    from: (table: string) => {
      let rows = table === 'backup_runs' ? runs : [];
      const q: Row = {};
      for (const m of ['select', 'order', 'limit']) q[m] = () => q;
      q.eq = (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; };
      q.in = (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q; };
      q.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: runsError ? null : rows, error: runsError }).then(ok);
      return q;
    },
  }),
}));

const { getBackupOverview } = await import('../../../server/services/backup/backupService');
const config = {} as Parameters<typeof getBackupOverview>[0];

const run = (r: Row): Row => ({
  latest: true, backup_id: `${String(r.kind)}-1`, status: 'succeeded', finished_at: new Date().toISOString(), age_seconds: 60, encrypted: true,
  verification_status: 'verified', destination: 's3://b/backups/1', checksum: 'sha256:abc', metadata: {}, ...r,
});
const alertsOf = async (scope: string) => (await getBackupOverview(config)).alerts.filter((a) => a.scope === scope).map((a) => a.code);

beforeEach(() => { runs = []; runsError = null; });

describe('alerts of the latest runs', () => {
  it('a verified, encrypted, off-site backup with its checksum has none', async () => {
    runs = [run({ kind: 'logical' }), run({ kind: 'base' }), run({ kind: 'base', latest: false, backup_id: 'logical-1', checksum: null })];
    expect(await alertsOf('logical')).toEqual([]);
    expect(await alertsOf('base')).toEqual([]);
  });

  it('one without a checksum says so', async () => {
    runs = [run({ kind: 'logical', checksum: null })];
    expect(await alertsOf('logical')).toEqual(['checksum_missing']);
  });

  it('one that is still running has no checksum or destination to miss yet', async () => {
    runs = [run({ kind: 'logical', status: 'running', finished_at: null, checksum: null, destination: null, verification_status: 'unverified' })];
    expect(await alertsOf('logical')).toEqual([]);
  });

  it('an off-site repository that cannot be reached, or is nearly full, is reported', async () => {
    runs = [
      run({ kind: 'base', metadata: { repository_unreachable: true } }),
      run({ kind: 'logical', metadata: { repository_capacity_warning: true } }),
    ];
    const { alerts } = await getBackupOverview(config);
    expect(alerts).toContainEqual({ scope: 'base', severity: 'critical', code: 'remote_repository_unreachable' });
    expect(alerts).toContainEqual({ scope: 'logical', severity: 'warning', code: 'remote_capacity_warning' });
  });

  it('a run that cannot be read is an error, not a missing checksum', async () => {
    runs = [run({ kind: 'logical' })];
    runsError = { message: 'boom' };
    await expect(getBackupOverview(config)).rejects.toMatchObject({ code: 'backup_list_failed' });
  });
});
