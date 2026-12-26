/**
 * BUSINESS HOURS OFF ≠ "force the messenger online".
 *
 * Hours disabled means the WORKSPACE imposes no time restriction; operator
 * manual offline/invisible and personal schedules still decide reachability.
 * A member-less workspace keeps failing open. Only the members who receive
 * chats count (owner decision of 2026-10-21): the owner and the team roles,
 * not suspended, "Receive chats automatically" on — never staff.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = Record<string, unknown>;
const db: { widget: Row | null; members: Row[]; prefs: Row[]; fail?: 'members' | 'prefs' | 'thrown' | null } = {
  widget: null,
  members: [],
  prefs: [],
};

function builder(rows: Row[], failed = false) {
  const api: Record<string, unknown> = {
    select: () => api,
    eq: () => api,
    in: () => api,
    is: () => api,
    maybeSingle: async () => ({ data: rows[0] ?? null }),
    // The real client answers a failed read; it does not throw.
    then: (res: (v: { data: Row[] | null; error: unknown }) => unknown) =>
      Promise.resolve(failed ? { data: null, error: { code: '503', message: 'connection lost' } } : { data: rows, error: null }).then(res),
  };
  return api;
}

const fakeClient = {
  from(table: string) {
    if (table === 'widget_settings') return builder(db.widget ? [db.widget] : []);
    if (table === 'workspace_members') {
      if (db.fail === 'thrown') throw new Error('connection lost');
      return builder(db.members, db.fail === 'members');
    }
    if (table === 'user_availability_prefs') return builder(db.prefs, db.fail === 'prefs');
    return builder([]);
  },
};

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));
vi.mock('../../../server/supabase', () => ({ getServiceClient: () => fakeClient }));

const { resolveAvailability, snapshotToWirePayload } = await import('../../../server/services/widget/availability');

const hoursOff = { business_hours: { enabled: false, timezone: 'Europe/Istanbul' }, offline_mode: 'capture_message' };
const open = (user_id: string, over: Row = {}) => ({
  user_id,
  force_offline: false,
  available_when_using_app: true,
  schedule_enabled: false,
  timezone: 'Europe/Istanbul',
  weekly_schedule: {},
  ...over,
});

describe('business hours OFF', () => {
  beforeEach(() => {
    db.widget = { ...hoursOff };
    db.members = [];
    db.prefs = [];
    db.fail = null;
  });

  it('is offline when every operator is manually offline / invisible / out of schedule', async () => {
    db.members = [{ user_id: 'a', role: 'owner' }, { user_id: 'b', role: 'agent' }, { user_id: 'c', role: 'support_agent' }];
    db.prefs = [
      open('a', { force_offline: true }),
      open('b', { available_when_using_app: false }),
      open('c', {
        schedule_enabled: true,
        weekly_schedule: { wed: { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] } },
      }),
    ];
    const snap = await resolveAvailability(
      {} as never,
      { workspaceId: 'ws', now: new Date('2026-01-07T20:00:00+03:00') },
    );
    expect(snap.state).toBe('offline');
    expect(snap.reason).toBe('no_operators_online');
  });

  it('is online when at least one operator is customer-available', async () => {
    db.members = [{ user_id: 'a', role: 'agent' }, { user_id: 'b', role: 'sales_agent' }];
    db.prefs = [open('a', { force_offline: true }), open('b')];
    const snap = await resolveAvailability({} as never, { workspaceId: 'ws' });
    expect(snap.state).toBe('online');
  });

  it('staff, a suspended member and one not receiving chats never make it online', async () => {
    db.members = [
      { user_id: 'owner', role: 'owner', receives_chats: false },
      { user_id: 'admin', role: 'admin' },
      { user_id: 'seo', role: 'seo_manager' },
      { user_id: 'gone', role: 'agent', suspended_at: '2026-10-01T00:00:00Z' },
      { user_id: 'off', role: 'team_lead' },
    ];
    db.prefs = [open('owner'), open('admin'), open('seo'), open('gone'), open('off', { force_offline: true })];
    const snap = await resolveAvailability({} as never, { workspaceId: 'ws' });
    expect(snap.state).toBe('offline');
    expect(snap.reason).toBe('no_operators_online');
    // The team lead comes back: online.
    db.prefs = db.prefs.map((p) => (p.user_id === 'off' ? open('off') : p));
    expect((await resolveAvailability({} as never, { workspaceId: 'ws' })).state).toBe('online');
  });

  it('fails open for a brand-new workspace with zero members', async () => {
    const snap = await resolveAvailability({} as never, { workspaceId: 'ws' });
    expect(snap.state).toBe('online');
    expect(snap.reason).toBe('disabled');
  });
});

describe('who is there cannot be read', () => {
  const inHours = {
    business_hours: { enabled: true, timezone: 'UTC', weekly: { wed: [{ from: '09:00', to: '18:00' }] } },
    offline_mode: 'capture_message',
  };
  const now = new Date('2026-01-07T12:00:00Z');
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    db.members = [{ user_id: 'a', role: 'agent' }];
    db.prefs = [open('a')];
    db.fail = null;
  });

  const WHENS = [['hours off', hoursOff], ['within hours', inHours]] as const;
  const FAILURES = ['members', 'prefs', 'thrown'] as const;
  it.each(WHENS.flatMap(([when, row]) => FAILURES.map((fail) => [when, fail, row] as const)))('%s, %s not read: chats still go on (online), and the widget is told that nobody knows', async (_when, fail, row) => {
    db.widget = { ...row };
    const known = await resolveAvailability({} as never, { workspaceId: 'ws', now, businessHoursAllowed: true });
    expect(known.state).toBe('online');
    expect(snapshotToWirePayload(known)).not.toHaveProperty('unknown');
    db.fail = fail;
    const unknown = await resolveAvailability({} as never, { workspaceId: 'ws', now, businessHoursAllowed: true });
    expect(unknown).toEqual({ ...known, unknown: true });
    expect(snapshotToWirePayload(unknown)).toEqual({ ...snapshotToWirePayload(known), unknown: true });
  });

  it('the status not read of a team nobody of whom receives chats: away all the same', async () => {
    db.widget = { ...hoursOff };
    db.members = [{ user_id: 'a', role: 'seo_manager' }];
    db.fail = 'prefs';
    const snap = await resolveAvailability({} as never, { workspaceId: 'ws', now, businessHoursAllowed: true });
    expect(snap.state).toBe('offline');
    expect(snap).not.toHaveProperty('unknown');
  });

  it('a workspace without members is known, and so is a closed one', async () => {
    db.widget = { ...hoursOff };
    db.members = [];
    expect(await resolveAvailability({} as never, { workspaceId: 'ws', now, businessHoursAllowed: true })).not.toHaveProperty('unknown');
    db.widget = { ...inHours };
    db.fail = 'members';
    const night = await resolveAvailability({} as never, { workspaceId: 'ws', now: new Date('2026-01-07T22:00:00Z'), businessHoursAllowed: true });
    expect(night.state).toBe('offline');
    expect(night).not.toHaveProperty('unknown');
  });
});
