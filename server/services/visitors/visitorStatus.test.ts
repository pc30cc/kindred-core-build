import { describe, it, expect } from 'vitest';
import { mergeStatus, visitorStatus } from './intelligence.js';
import {
  VISITOR_LIVENESS_ONLINE_MS,
  VISITOR_LIVENESS_OFFLINE_MS,
} from '../widget/visitorLiveness.js';

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe('mergeStatus — liveness boundaries', () => {
  it('239s old with stored status online => online', () => {
    expect(mergeStatus('online', ago(239_000), ago(239_000))).toBe('online');
  });

  it('just under the idle threshold => online', () => {
    expect(mergeStatus('online', ago(VISITOR_LIVENESS_ONLINE_MS - 1_000), ago(0))).toBe('online');
  });

  it('past the idle threshold but under offline => idle', () => {
    expect(mergeStatus('online', ago(VISITOR_LIVENESS_ONLINE_MS + 1_000), ago(0))).toBe('idle');
    expect(mergeStatus('online', ago(5 * 60_000), ago(0))).toBe('idle');
  });

  it('past the offline threshold => offline even if the DB still says online', () => {
    expect(mergeStatus('online', ago(VISITOR_LIVENESS_OFFLINE_MS + 1_000), ago(0))).toBe('offline');
    expect(mergeStatus('online', ago(60 * 60_000), ago(0))).toBe('offline');
  });

  it('falls back to session last_seen_at when presence has no timestamp', () => {
    expect(mergeStatus('online', null, ago(VISITOR_LIVENESS_OFFLINE_MS + 1_000))).toBe('offline');
    expect(mergeStatus('online', null, ago(1_000))).toBe('online');
  });

  it('keeps the stored status when fresh, and unknown when absent', () => {
    expect(mergeStatus('idle', ago(1_000), ago(1_000))).toBe('idle');
    expect(mergeStatus(null, ago(1_000), ago(1_000))).toBe('unknown');
  });
});

describe('visitorStatus — realtime first, then the stored status', () => {
  const HANDOFF_MS = 45_000;
  const live = (online: string[], over: Record<string, unknown> = {}) =>
    ({ mode: 'realtime' as const, online: new Set(online), authoritative: true, handoffMs: HANDOFF_MS, ...over });
  const stored = (status: string, ageMs: number) => ({ status, updated_at: ago(ageMs) });

  it('a visitor who left is offline from the handoff on, and never idle again', () => {
    expect(visitorStatus(live([]), 's', stored('online', 10_000), null)).toBe('unknown');
    for (const age of [HANDOFF_MS + 1_000, 200_000, 5 * 60_000, 60 * 60_000]) {
      expect(visitorStatus(live([]), 's', stored('online', age), null)).toBe('offline');
    }
  });

  it('a connected visitor is online, however old the row is', () => {
    expect(visitorStatus(live(['s']), 's', stored('online', 60 * 60_000), null)).toBe('online');
  });

  it('a stored "idle" stays idle until it ages out', () => {
    expect(visitorStatus(live([]), 's', stored('idle', 60_000), null)).toBe('idle');
    expect(visitorStatus(live([]), 's', stored('idle', 9 * 60_000), null)).toBe('offline');
  });

  it('where realtime cannot tell, the stored status ages', () => {
    for (const blind of [live([], { authoritative: false }), live([], { mode: 'database' })]) {
      expect(visitorStatus(blind, 's', stored('online', 200_000), null)).toBe('online');
      expect(visitorStatus(blind, 's', stored('online', 5 * 60_000), null)).toBe('idle');
      expect(visitorStatus(blind, 's', stored('online', 9 * 60_000), null)).toBe('offline');
    }
  });
});
