// @vitest-environment node
/**
 * PATCH /api/account/me: the phone number follows the phone verification's
 * rule for the platform's edition and is stored as E.164; empty clears it. A
 * number stored before that rule comes back with the form and changes
 * nothing, so it never keeps a person from saving their name.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown, edition: 'international' as string }));
const db = () => state.db as FakeServiceDb;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db as FakeServiceDb) }));
vi.mock('../../../server/services/platformRegion.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformEditionOrNull: async () => state.edition,
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (original) => ({
  ...(await original<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requireUser: async () => 'u1',
}));
vi.mock('../../../server/services/auth/identity.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/auth/identity.js')>()),
  findIdentityById: async () => ({ id: 'u1', email: 'a@example.test', status: 'active' }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async () => ({ id: 's1', userId: 'u1', email: 'a@example.test' }),
}));
vi.mock('../../../server/lib/cacheBus.js', async (original) => ({
  ...(await original<typeof import('../../../server/lib/cacheBus.js')>()),
  publishCacheInvalidation: () => undefined,
}));

const { accountRouter } = await import('../../../server/routes/account.js');
const app = express();
app.use((req, _res, next) => { (req as unknown as { serverConfig: object }).serverConfig = {}; next(); });
app.use(express.json());
app.use('/api/account', accountRouter);

const save = (body: Record<string, unknown>) => request(app).patch('/api/account/me').send(body);
const profile = () => db().tables.profiles[0];

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.edition = 'international';
  db().tables.profiles = [{ id: 'u1', email: 'a@example.test', full_name: 'Sara', phone: null }];
});

describe('the phone number of an account', () => {
  it.each([
    ['international', '+49 (170) 123-4567', '+491701234567'],
    ['international', '0044 7700 900123', '+447700900123'],
    ['iran', '۰۹۱۲ ۱۲۳ ۴۵۶۷', '+989121234567'],
    ['iran', '+98 912 123 4567', '+989121234567'],
    ['iran', '+49 170 1234567', '+491701234567'],
  ])('%s: %s is stored as %s', async (edition, typed, stored) => {
    state.edition = edition;
    const res = await save({ phone: typed });
    expect(res.status).toBe(200);
    expect(res.body.profile.phone).toBe(stored);
    expect(profile().phone).toBe(stored);
  });

  it.each([['international', 'abc'], ['international', '0170 1234567'], ['iran', '0170 1234567'], ['iran', '12']])(
    '%s: %s is refused, and nothing of the request is saved', async (edition, typed) => {
      state.edition = edition;
      profile().phone = '+491701234567';
      const res = await save({ phone: typed, full_name: 'Other' });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'phone_invalid', code: 'phone_invalid' });
      expect(profile()).toMatchObject({ phone: '+491701234567', full_name: 'Sara' });
    },
  );

  it('empty clears it', async () => {
    for (const empty of ['', '  ', null]) {
      profile().phone = '+491701234567';
      expect((await save({ phone: empty })).status).toBe(200);
      expect(profile().phone).toBeNull();
    }
  });

  it('one stored before the rule stays, and the rest of the form is saved', async () => {
    profile().phone = '0170 1234567';
    expect((await save({ full_name: 'Sara K', phone: '0170 1234567' })).status).toBe(200);
    expect(profile()).toMatchObject({ phone: '0170 1234567', full_name: 'Sara K' });
  });
});
