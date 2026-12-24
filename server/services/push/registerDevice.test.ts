import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../config.js';

/**
 * A phone that registers under another id than before: one row per phone, and
 * the new id is taken, although `push_token` and `voip_token` are unique
 * (migrations 136 and 204).
 */
type Row = Record<string, string | boolean | null | undefined>;
let rows: Row[] = [];

vi.mock('../../supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      expect(table).toBe('mobile_push_devices');
      const filtered = (apply: (matched: Row[]) => void) => {
        const filters: Array<(r: Row) => boolean> = [];
        const builder = {
          eq: (column: string, value: unknown) => {
            filters.push((r) => r[column] === value);
            return builder;
          },
          neq: (column: string, value: unknown) => {
            filters.push((r) => r[column] !== value);
            return builder;
          },
          then: (done: (v: { error: null }) => unknown) => {
            apply(rows.filter((r) => filters.every((f) => f(r))));
            return Promise.resolve({ error: null }).then(done);
          },
        };
        return builder;
      };
      return {
        delete: () => filtered((matched) => { rows = rows.filter((r) => !matched.includes(r)); }),
        update: (patch: Row) => filtered((matched) => matched.forEach((r) => Object.assign(r, patch))),
        upsert: (row: Row) => ({
          select: () => ({
            maybeSingle: async () => {
              const own = rows.find((r) => r.user_id === row.user_id && r.device_id === row.device_id);
              const taken = rows.some((r) => r !== own && (['push_token', 'voip_token'] as const)
                .some((c) => row[c] && r[c] === row[c]));
              if (taken) return { data: null, error: { code: '23505', message: 'duplicate key' } };
              if (own) Object.assign(own, row);
              else rows.push({ id: `row-${row.device_id}`, ...row });
              return { data: { id: own?.id ?? `row-${row.device_id}` }, error: null };
            },
          }),
        }),
      };
    },
  }),
}));

const { registerDevice } = await import('./devices.js');
const config = {} as ServerConfig;
const register = (deviceId: string, pushToken: string | null, voipToken: string | null = null) =>
  registerDevice(config, { userId: 'sara', platform: 'ios', transport: 'apns', deviceId, pushToken, voipToken });

describe('registerDevice under another device id', () => {
  beforeEach(() => {
    rows = [
      { id: 'p1', user_id: 'sara', device_id: 'old-id', push_token: 'aa', voip_token: 'ff', enabled: true },
      { id: 'p2', user_id: 'sara', device_id: 'tablet', push_token: 'bb', voip_token: 'ee', enabled: true },
    ];
  });

  it('takes the new id and leaves one row for the phone', async () => {
    expect(await register('new-id', 'aa', 'ff')).toEqual({ id: 'row-new-id' });
    expect(rows.map((r) => r.device_id).sort()).toEqual(['new-id', 'tablet']);
  });

  it('takes it with either address alone', async () => {
    expect(await register('new-id', null, 'ff')).toEqual({ id: 'row-new-id' });
    expect(await register('new-id', 'aa')).toEqual({ id: 'row-new-id' });
    expect(rows.find((r) => r.device_id === 'new-id')).toMatchObject({ push_token: 'aa', voip_token: 'ff' });
    expect(rows).toHaveLength(2);
  });

  it('keeps the row of a phone that registers as before', async () => {
    expect(await register('old-id', 'aa2', 'ff')).toEqual({ id: 'p1' });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ push_token: 'aa2', voip_token: 'ff' });
  });
});
