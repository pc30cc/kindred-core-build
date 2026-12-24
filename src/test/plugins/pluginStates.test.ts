/**
 * The one word a plugin's state is (shared/plugins/state.ts), for every
 * combination it is decided from, and what counts as a problem of an account.
 */
import { describe, expect, it } from 'vitest';
import {
  channelProblemOf,
  channelWarningOf,
  isChannelLinked,
  isPluginConnected,
  latestTime,
  PLUGIN_BLOCK_REASONS,
  PLUGIN_STATES,
  pluginStateOf,
  storeProblemOf,
  type PluginAccount,
  type PluginBlockReason,
  type PluginState,
} from '../../../shared/plugins/state';

const account = (patch: Partial<PluginAccount> = {}): PluginAccount => ({
  connectionId: null, label: '@sample', name: 'Sample', connectedAt: null, lastActivityAt: null, paused: false, problem: null, ...patch,
});
const on = account();
const off = account({ paused: true });
const broken = account({ problem: 'invalid_token' });
const offAndBroken = account({ paused: true, problem: 'invalid_token' });

describe('the state of a plugin with nothing connected', () => {
  const NOTHING: Record<PluginBlockReason, PluginState> = {
    coming_soon: 'coming_soon',
    disabled_by_platform: 'unavailable',
    maintenance_mode: 'maintenance',
    not_installable: 'unavailable',
    not_configured: 'unavailable',
    plan_locked: 'locked',
    plan_unreadable: 'unavailable',
  };

  it.each(PLUGIN_BLOCK_REASONS.map((reason) => [reason, NOTHING[reason]] as const))('%s is %s, begun or not', (blocked, state) => {
    for (const started of [true, false]) {
      for (const planStopped of [true, false]) {
        expect(pluginStateOf({ accounts: [], blocked, planStopped, started })).toBe(state);
      }
    }
  });

  it('is offered, or half set up, when nothing stops it', () => {
    expect(pluginStateOf({ accounts: [], blocked: null, planStopped: false, started: false })).toBe('available');
    expect(pluginStateOf({ accounts: [], blocked: null, planStopped: false, started: true })).toBe('setup');
  });
});

describe('the state of a plugin with something connected', () => {
  it.each<[string, PluginAccount[], PluginState]>([
    ['it works', [on], 'active'],
    ['something needs the owner', [broken], 'attention'],
    ['switched off', [off], 'paused'],
    ['switched off says so before its old problem', [offAndBroken], 'paused'],
    ['one store of two is off', [on, off], 'active'],
    ['the store that is off has a problem, the other works', [on, offAndBroken], 'active'],
    ['the store that is on has the problem', [off, broken], 'attention'],
    ['every store is off', [off, off], 'paused'],
  ])('%s', (_case, accounts, state) => {
    // What stops a NEW set-up changes nothing about what is connected.
    for (const blocked of [null, ...PLUGIN_BLOCK_REASONS]) {
      for (const started of [true, false]) {
        expect(pluginStateOf({ accounts, blocked, planStopped: false, started })).toBe(state);
        expect(pluginStateOf({ accounts, blocked, planStopped: true, started })).toBe('stopped');
      }
    }
  });

  it('counts as connected in exactly these states', () => {
    expect(PLUGIN_STATES.filter(isPluginConnected)).toEqual(['active', 'attention', 'paused', 'stopped']);
  });
});

describe('what is wrong with a connected channel', () => {
  const row = {
    status: 'connected', external_account_id: '1',
    last_inbound_at: null, last_outbound_at: null, last_error_code: null, last_error_at: null,
    metadata: { webhook_confirmed_at: '2026-01-01T00:00:00Z' } as Record<string, unknown>,
  };
  const auto = { manualWebhook: false };
  const byHand = { manualWebhook: true };

  it('is nothing while it works', () => {
    expect(channelProblemOf(row, auto)).toBeNull();
    expect(channelProblemOf(row, byHand)).toBeNull();
  });

  it('is the error of a broken connection, never a silent one', () => {
    expect(channelProblemOf({ ...row, status: 'error', last_error_code: 'invalid_token' }, auto)).toBe('invalid_token');
    expect(channelProblemOf({ ...row, status: 'error' }, auto)).toBe('unexpected_error');
  });

  it('is a refused credential until a message goes out again', () => {
    const refused = { ...row, last_error_code: 'telegram_401', last_error_at: '2026-01-02T00:00:00Z' };
    expect(channelProblemOf(refused, auto)).not.toBeNull();
    expect(channelProblemOf({ ...refused, last_outbound_at: '2026-01-03T00:00:00Z' }, auto)).toBeNull();
    // One visitor who blocked the bot is not the owner's problem.
    expect(channelProblemOf({ ...refused, last_error_code: 'telegram_403' }, auto)).toBeNull();
  });

  it('is a callback address nobody has entered at the provider yet', () => {
    // Before 2026-12 a connect wrote `webhook_verified_at` although nobody had called us: it proves nothing.
    const waiting = { ...row, metadata: {}, webhook_verified_at: '2026-01-01T00:00:00Z' };
    expect(channelProblemOf(waiting, byHand)).toBe('webhook_not_confirmed');
    expect(channelProblemOf(waiting, auto)).toBeNull();
    expect(channelProblemOf({ ...waiting, last_inbound_at: '2026-01-02T00:00:00Z' }, byHand)).toBeNull();
  });

  it('is a step a connect left open, until a message arrives', () => {
    const open = { ...row, metadata: { ...row.metadata, setup_warning: 'number_not_registered', setup_warning_at: '2026-01-02T00:00:00Z' } };
    expect(channelProblemOf(open, byHand)).toBe('number_not_registered');
    expect(channelProblemOf({ ...open, last_inbound_at: '2026-01-03T00:00:00Z' }, byHand)).toBeNull();
  });
});

describe('what is worth knowing about a mailbox that works', () => {
  const mailbox = { status: 'connected', last_error_code: null as string | null, metadata: {} as Record<string, unknown> };

  it.each([
    ['nothing', {}, null],
    ['its emails come late', { last_error_code: 'yahoo_poll_failed' }, 'mail_poll_failed'],
    ['new ones are not announced', { last_error_code: 'gmail_watch_failed' }, 'mail_watch_failed'],
    ['a broken connection is a problem, not a remark', { status: 'error', last_error_code: 'yahoo_token_revoked' }, null],
  ])('%s', (_what, change, warning) => {
    expect(channelWarningOf({ ...mailbox, ...change })).toBe(warning);
  });
});

describe('what is wrong with a store', () => {
  it.each([
    ['connected', null, null],
    ['degraded', null, null],
    // Orders came late once, or the shop was slow: it works.
    ['degraded', 'commerce_timeout', null],
    ['degraded', 'schema_unsupported', 'store_schema_unsupported'],
    ['connected', 'schema_unsupported', null],
    ['offline', null, 'store_offline'],
    // "Unreachable" alone sends the owner to a site that may be up and answering.
    ['offline', 'commerce_timeout', 'store_timeout'],
    ['offline', 'store_plugin_inactive', 'store_plugin_inactive'],
    ['offline', 'commerce_not_connected', 'store_switched_off'],
    ['offline', 'commerce_invalid_response', 'store_invalid_response'],
    ['offline', 'something_nobody_words', 'store_offline'],
  ])('%s with the error %s', (health, lastError, problem) => {
    expect(storeProblemOf(health, lastError)).toBe(problem);
  });
});

describe('small readings', () => {
  it('a connect that failed holds no account; a connection that broke later keeps its own', () => {
    expect(isChannelLinked({ status: 'connected', external_account_id: '1' })).toBe(true);
    expect(isChannelLinked({ status: 'error', external_account_id: '1' })).toBe(true);
    expect(isChannelLinked({ status: 'error', external_account_id: null })).toBe(false);
    expect(isChannelLinked({ status: 'pending', external_account_id: null })).toBe(false);
    expect(isChannelLinked({ status: 'disconnected', external_account_id: '1' })).toBe(false);
  });

  it('a store under way or slow once is no problem; one that refuses our key is', () => {
    for (const quiet of [null, undefined, 'connected', 'reconnecting', 'degraded']) expect(storeProblemOf(quiet)).toBeNull();
    expect(storeProblemOf('authentication_error')).toBe('store_authentication_error');
  });

  it('the latest time wins, whatever is missing', () => {
    expect(latestTime(null, '2026-01-01T00:00:00Z', undefined, '2026-01-02T00:00:00Z')).toBe('2026-01-02T00:00:00Z');
    expect(latestTime(null, undefined)).toBeNull();
  });
});
