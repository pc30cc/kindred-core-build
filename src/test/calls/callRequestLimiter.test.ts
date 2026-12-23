/**
 * The call widget's limit per address (services/calls/callRequestLimiter.ts):
 * an address is a caller, and an IPv6 caller is a network, so new visitors
 * from any of its addresses share one count.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { IP_PER_10_MIN, clientAddressKey, giveBackCallRequest, resetCallRequestLimiter, takeCallRequest } from '../../../server/services/calls/callRequestLimiter';

const T0 = Date.parse('2026-11-04T10:00:00Z');
beforeEach(() => { resetCallRequestLimiter(); });

/** How many of `n` calls are let through, each from a new visitor and `ip(i)`. */
const made = (n: number, ip: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => takeCallRequest(`ws:v${i}`, ip(i), T0 + i).ok).filter(Boolean).length;

describe('new calls per address', () => {
  it('any address of one IPv6 network is the same caller', () => {
    expect(made(50, (i) => `2a01:1:2:3::${(i + 1).toString(16)}`)).toBe(IP_PER_10_MIN);
    // Another network is another caller.
    expect(takeCallRequest('ws:other', '2a01:1:9:3::1', T0 + 100).ok).toBe(true);
  });

  it('two IPv4 addresses are two callers', () => {
    expect(made(4, (i) => `203.0.113.${i + 1}`)).toBe(4);
    resetCallRequestLimiter();
    expect(made(50, () => '203.0.113.9')).toBe(IP_PER_10_MIN);
  });

  it('a share given back is given back to the network', () => {
    const last = Array.from({ length: IP_PER_10_MIN }, (_, i) => takeCallRequest(`ws:v${i}`, `2a01:1:2:3::${i + 1}`, T0 + i)).pop()!;
    expect(takeCallRequest('ws:next', '2a01:1:2:3::ff', T0 + 50).ok).toBe(false);
    if (!last.ok) throw new Error('expected a share');
    giveBackCallRequest(last.ticket);
    expect(takeCallRequest('ws:next', '2a01:1:2:3::ff', T0 + 60).ok).toBe(true);
  });

  it('no address, no count', () => {
    expect(clientAddressKey(null)).toBeNull();
    expect(made(20, () => null as unknown as string)).toBe(20);
  });
});
