// @vitest-environment node
/**
 * The rating reminder's gates and passes
 * (server/services/visitorRatingReminder.ts), with the database stood in for:
 *
 *   - while the platform mails no visitors, as it ships: nothing is noted,
 *     no timer is started and a pass touches nothing;
 *   - a chat is noted only where the plan and the workspace have it now, and
 *     a failure there is nobody's: not the visitor's end, not the close;
 *   - one backend decides at a time, gives the turn back whatever happened,
 *     and leaves for later what could not be decided or written;
 *   - a stopping backend finishes the chat in its hand and takes no other;
 *   - the log says why, not who.
 *
 * What is decided, and of whom: src/test/integration/ratingReminder.pg.test.ts.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const h = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  platform: true,
  part: 'on' as 'on' | 'off' | 'unread',
  /** Holds a pass at the first thing it reads of its chat. */
  hold: null as null | Promise<void>,
  asked: 0,
  drains: new Map<string, () => Promise<unknown>>(),
}));
vi.mock('../../../shared/visitorEmail', () => ({
  get VISITOR_EMAIL_FEATURES_ENABLED() { return h.platform; },
  VISITOR_EMAIL_TEMPLATE_OPTIONS: ['transcriptEmail'],
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(h.db) }));
vi.mock('../../../server/services/widget/controls/controlParts.js', async (orig) => ({
  ...(await orig<object>()),
  controlPartNow: async () => { h.asked += 1; await h.hold; return h.part; },
}));
vi.mock('../../../server/services/jobs/processShutdown.js', () => ({ onProcessShutdown: (name: string, drain: () => Promise<unknown>) => { h.drains.set(name, drain); } }));

import {
  noteRatingReminder, runVisitorRatingReminderOnce, shutdownVisitorRatingReminderTicker, startVisitorRatingReminderTicker,
} from '../../../server/services/visitorRatingReminder';

const config = {} as never;
const CHAT = { workspaceId: '33333333-3333-4333-8333-333333333333', conversationId: '44444444-4444-4444-8444-444444444444', closedLineId: '66666666-6666-4666-8666-666666666666' };
const DAY = 24 * 60 * 60_000;
type Answer = { data: unknown; error: unknown };
let lease: () => Answer;
let schedule: () => Answer;
/** The chats that are due, in order. */
let due: Array<Record<string, unknown>>;
const dueRow = (closed_message_id = CHAT.closedLineId, over: Record<string, unknown> = {}) =>
  ({ closed_message_id, workspace_id: CHAT.workspaceId, conversation_id: CHAT.conversationId, due_at: new Date().toISOString(), ...over });
const called = (fn: string) => h.db.rpcs.filter((r) => r.fn === fn);
const noted = () => h.db.tables.visitor_rating_reminders;

const logged: string[] = [];
const spies = (['error', 'warn', 'info'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
afterAll(() => { for (const spy of spies) spy.mockRestore(); });

beforeEach(() => {
  Object.assign(h, { platform: true, part: 'on', hold: null, asked: 0 });
  h.drains.clear();
  logged.length = 0;
  h.db = createFakeServiceDb();
  lease = () => ({ data: true, error: null });
  schedule = () => ({ data: true, error: null });
  due = [];
  h.db.rpc = (fn) => {
    if (fn === 'observability_try_acquire_ticker_lease') return lease();
    if (fn === 'visitor_rating_reminder_schedule') return schedule();
    if (fn === 'visitor_rating_reminder_take') return { data: due.splice(0, 1), error: null };
    return { data: null, error: null };
  };
  h.db.tables.visitor_rating_reminders = ['a', 'b', CHAT.closedLineId].map((closed_message_id) => ({ closed_message_id, workspace_id: CHAT.workspaceId, conversation_id: CHAT.conversationId, outcome: null, settled_at: null, claimed_until: 'later' }));
});
afterEach(() => { vi.useRealTimers(); });

describe('while the platform mails no visitors (as it ships)', () => {
  it('nothing is noted, no timer is started and a pass touches nothing', async () => {
    h.platform = false;
    // (the gate itself says so for this mail: controlParts.ts)
    h.part = 'off';
    vi.useFakeTimers();
    startVisitorRatingReminderTicker(config);
    expect([vi.getTimerCount(), h.drains.size]).toEqual([0, 0]);
    await noteRatingReminder(config, CHAT);
    due = [dueRow()];
    expect(await runVisitorRatingReminderOnce(config)).toEqual({});
    expect([h.db.rpcs, h.db.reads, due.length]).toEqual([[], [], 1]);
  });

  it('the switch is off in what ships', async () => {
    const shipped = await vi.importActual<typeof import('../../../shared/visitorEmail')>('../../../shared/visitorEmail');
    expect(shipped.VISITOR_EMAIL_FEATURES_ENABLED).toBe(false);
  });
});

describe('noting a chat', () => {
  it('for a day after its line, where the plan and the workspace have it now', async () => {
    await noteRatingReminder(config, CHAT);
    expect(h.db.rpcs).toEqual([{ fn: 'visitor_rating_reminder_schedule', args: { p_workspace_id: CHAT.workspaceId, p_conversation_id: CHAT.conversationId, p_closed_message_id: CHAT.closedLineId, p_after_seconds: DAY / 1000 } }]);
    h.db.rpcs.length = 0;
    for (const part of ['off', 'unread'] as const) { h.part = part; await noteRatingReminder(config, CHAT); }
    expect(h.db.rpcs).toEqual([]);
  });

  it('never fails who called it, and says nothing before 453', async () => {
    schedule = () => ({ data: null, error: { code: '42883', message: 'function does not exist' } });
    await noteRatingReminder(config, CHAT);
    expect(logged).toEqual([]);
    schedule = () => ({ data: null, error: { code: '57014', message: 'canceling statement' } });
    await noteRatingReminder(config, CHAT);
    schedule = () => { throw new Error('socket hang up'); };
    await noteRatingReminder(config, CHAT);
    expect(logged).toEqual(['[visitor-rating-reminder] chat not noted: canceling statement', '[visitor-rating-reminder] chat not noted: socket hang up']);
  });
});

describe('a pass', () => {
  it('is one backend\'s at a time: without the turn it takes nothing', async () => {
    due = [dueRow()];
    lease = () => ({ data: false, error: null });
    expect(await runVisitorRatingReminderOnce(config)).toEqual({});
    lease = () => ({ data: null, error: { message: 'away' } });
    expect(await runVisitorRatingReminderOnce(config)).toEqual({});
    expect([called('visitor_rating_reminder_take'), called('observability_release_ticker_lease'), due.length]).toEqual([[], [], 1]);
    lease = () => ({ data: true, error: null });
    h.part = 'off';
    expect(await runVisitorRatingReminderOnce(config)).toEqual({ off: 1 });
    const [taken, given] = [called('observability_try_acquire_ticker_lease'), called('observability_release_ticker_lease')];
    expect(given.map((r) => [r.args._name, r.args._owner])).toEqual([['visitor_rating_reminder', taken[2].args._owner]]);
  });

  it('decides each and writes what came of it; one that cannot be read is left as it is, and the turn is given back', async () => {
    due = [dueRow('a', { due_at: new Date(Date.now() - 2 * DAY - 1).toISOString() }), dueRow('b')];
    h.part = 'unread';
    expect(await runVisitorRatingReminderOnce(config)).toEqual({ expired: 1, error: 1 });
    expect(noted().map((r) => [r.closed_message_id, r.outcome, r.claimed_until])).toEqual([['a', 'expired', null], ['b', null, 'later'], [CHAT.closedLineId, null, 'later']]);
    expect(called('visitor_rating_reminder_take').map((r) => r.args)).toEqual(Array(3).fill({ p_limit: 1, p_hold_seconds: 300 }));
    expect(called('observability_release_ticker_lease')).toHaveLength(1);
  });

  it('what came of one that cannot be written is left for later, and the next one is still decided', async () => {
    due = [dueRow('a'), dueRow('b')];
    h.part = 'off';
    h.db.failUpdates = { visitor_rating_reminders: 1 };
    expect(await runVisitorRatingReminderOnce(config)).toEqual({ error: 1, off: 1 });
    expect(noted().map((r) => r.outcome)).toEqual([null, 'off', null]);
  });

  it('before 453 there is nothing to take, and nothing is said of it', async () => {
    const rpc = h.db.rpc!;
    h.db.rpc = (fn, args) => (fn === 'visitor_rating_reminder_take' ? { data: null, error: { code: 'PGRST202', message: 'no such function' } } : rpc(fn, args));
    expect(await runVisitorRatingReminderOnce(config)).toEqual({});
    expect([logged, called('observability_release_ticker_lease').length]).toEqual([[], 1]);
  });

  it('the log says why, not who', async () => {
    due = [dueRow(), dueRow('a')];
    h.part = 'unread';
    await runVisitorRatingReminderOnce(config);
    expect(logged.length).toBeGreaterThan(0);
    for (const id of Object.values(CHAT)) expect(logged.join('\n')).not.toContain(id);
  });
});

describe('the timer', () => {
  afterEach(async () => { vi.useRealTimers(); await shutdownVisitorRatingReminderTicker(0); });

  it('starts once, looks every five minutes, and is over when the process stops', async () => {
    vi.useFakeTimers();
    startVisitorRatingReminderTicker(config);
    startVisitorRatingReminderTicker(config);
    expect([...h.drains.keys()]).toEqual(['visitor-rating-reminder']);
    await vi.advanceTimersByTimeAsync(89_000);
    expect(called('observability_try_acquire_ticker_lease')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(called('observability_try_acquire_ticker_lease')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(called('observability_try_acquire_ticker_lease')).toHaveLength(3);
    await h.drains.get('visitor-rating-reminder')!();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(called('observability_try_acquire_ticker_lease')).toHaveLength(3);
  });

  it('a stopping backend finishes the chat in its hand and takes no other', async () => {
    vi.useFakeTimers();
    let go = () => {};
    h.hold = new Promise<void>((resolve) => { go = resolve; });
    h.part = 'off';
    due = [dueRow('a'), dueRow('b')];
    startVisitorRatingReminderTicker(config);
    await vi.advanceTimersByTimeAsync(91_000);
    expect(h.asked).toBe(1);
    let over = false;
    const stopped = shutdownVisitorRatingReminderTicker().then(() => { over = true; });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(over).toBe(false);
    go();
    await stopped;
    expect([noted().map((r) => r.outcome), due.length, called('observability_release_ticker_lease').length]).toEqual([['off', null, null], 1, 1]);
  });

  it('but does not wait for ever', async () => {
    vi.useFakeTimers();
    h.hold = new Promise<void>(() => undefined);
    due = [dueRow('a')];
    startVisitorRatingReminderTicker(config);
    await vi.advanceTimersByTimeAsync(91_000);
    const stopped = shutdownVisitorRatingReminderTicker();
    await vi.advanceTimersByTimeAsync(20_001);
    await stopped;
    expect(logged).toEqual(['[visitor-rating-reminder] stopped with a chat still in hand']);
  });
});
