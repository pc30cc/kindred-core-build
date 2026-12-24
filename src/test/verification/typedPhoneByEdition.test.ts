// @vitest-environment node
/**
 * A number typed for someone else is read by the platform's edition: by the
 * Super Admin (PUT /api/admin/users/:id/phone) and for a shop's guest (the
 * SMS code of an order). International takes a whole number of any country
 * and never guesses a country code; the Iranian edition keeps its own rule.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const USER = '33333333-3333-4333-8333-333333333333';
const state = vi.hoisted(() => ({
  edition: 'international' as 'iran' | 'international',
  saved: [] as Array<Record<string, unknown>>,
  sentTo: [] as string[],
  startError: null as Error | null,
}));

vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformEdition: async () => state.edition,
  getPlatformEditionOrNull: async () => state.edition,
}));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'has_role') return { data: true, error: null };
      if (fn === 'gv_prepare_verification_delivery') state.sentTo.push(JSON.stringify(args));
      return { data: null, error: null };
    },
    from: (table: string) => {
      const q: Record<string, unknown> = {
        maybeSingle: async () => ({ data: null, error: null }),
        insert: async () => ({ error: null }),
        upsert: async (row: Record<string, unknown>) => {
          if (table === 'user_phone_verifications') state.saved.push(row);
          return { error: null };
        },
      };
      for (const m of ['select', 'eq', 'is', 'order', 'limit']) q[m] = () => q;
      return q;
    },
  }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async () => ({ sessionId: 's', userId: 'admin', email: 'admin@example.com' }),
}));
vi.mock('../../../server/services/commerce/guestVerification.js', () => ({
  startGuestOrderVerification: async () => { throw state.startError; },
  confirmGuestOrderVerification: vi.fn(),
}));

const { adminRouter } = await import('../../../server/routes/admin.js');
const { commerceGuestVerificationRouter } = await import('../../../server/routes/commerce/guestVerification.js');
const verification = await import('../../../server/services/verification/service.js');

const config = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: [] } as never;
const app = express();
app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); });
app.use(express.json());
app.use('/api/admin', adminRouter);
app.use('/guest', commerceGuestVerificationRouter);

const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
afterAll(() => logged.mockRestore());
beforeEach(() => {
  Object.assign(state, { edition: 'international', saved: [], sentTo: [], startError: null });
});

describe('the number a Super Admin saves for a user', () => {
  const save = (phone: string, country?: string) => request(app)
    .put(`/api/admin/users/${USER}/phone`).set('authorization', 'Bearer t').send({ phone, country });

  it.each([
    ['+1 (202) 555-0143', 'ZZ', '+12025550143', 'ZZ'],
    ['0033612345678', 'ZZ', '+33612345678', 'ZZ'],
    ['+44 7700 900123', 'ZZ', '+447700900123', 'GB'],
    // A panel opened before this one names a country beside the whole number.
    ['+1 (202) 555-0143', 'IR', '+12025550143', 'ZZ'],
    ['0532 123 45 67', 'TR', '+905321234567', 'TR'],
  ])('International: %s (%s) is saved as %s', async (phone, country, e164, stored) => {
    const res = await save(phone, country);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ phone: e164, country: stored });
    expect(state.saved).toMatchObject([{ phone_e164: e164, country_code: stored, phone_verified_at: null }]);
  });

  it('International: a number without its country code is refused', async () => {
    const res = await save('2025550143', 'ZZ');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'phone_invalid' });
    expect(state.saved).toEqual([]);
  });

  it('the Iranian edition keeps its own rule', async () => {
    state.edition = 'iran';
    expect((await save('09121234567', 'IR')).body).toMatchObject({ phone: '+989121234567', country: 'IR' });
    expect((await save('+12025550143', 'IR')).status).toBe(400);
    expect((await save('+12025550143', 'ZZ')).body).toEqual({ error: 'phone_country_not_supported' });
  });
});

describe('the number a guest types for an order code', () => {
  const ask = (destination: string) => verification.requestVerificationChallenge(config, {
    purpose: 'commerce_order_lookup', channel: 'sms', destination, subjectKind: 'commerce_order',
    subjectRef: 'c:1', workspaceId: USER, idempotencyKey: destination, requester: { ipAddress: null },
  } as never).catch((e: Error) => e);

  beforeEach(() => { process.env.GENERIC_VERIFICATION_PEPPER = 'test-pepper-value-at-least-32-bytes-long!!'; });

  it.each([
    ['international', '+90 532 123 45 67', '+905321234567'],
    ['international', '+1 914 123 4567', '+19141234567'],
    ['iran', '0912 123 4567', '+989121234567'],
  ] as const)('%s: %s is %s', async (edition, typed, e164) => {
    state.edition = edition;
    expect(await ask(typed)).not.toBeInstanceOf(verification.VerificationInvalidDestinationError);
    expect(state.sentTo.join()).toContain(e164);
  });

  it.each([
    ['international', '(914) 123-4567'],
    ['international', '9141234567'],
    ['iran', '+1 914 123 4567'],
  ] as const)('%s: %s is nobody\'s number, and no code is made', async (edition, typed) => {
    state.edition = edition;
    expect(await ask(typed)).toBeInstanceOf(verification.VerificationInvalidDestinationError);
    expect(state.sentTo).toEqual([]);
  });

  it('the widget is told which it was', async () => {
    const start = () => request(app).post('/guest/start').send({
      workspaceId: USER, connectionId: USER, orderNumber: '1001', channel: 'sms', destination: '9141234567',
    });
    state.startError = new verification.VerificationInvalidDestinationError('phone_invalid');
    expect(await start()).toMatchObject({ status: 400, body: { error: 'invalid_destination' } });
    state.startError = new verification.VerificationRateLimitedError();
    expect(await start()).toMatchObject({ status: 429, body: { error: 'rate_limited' } });
    state.startError = new Error('anything else');
    expect(await start()).toMatchObject({ status: 500, body: { error: 'internal_error' } });
  });
});
