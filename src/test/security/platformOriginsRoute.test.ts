// @vitest-environment node
/**
 * GET /api/platform/origins (server/routes/platformOriginsPublic.ts): the
 * addresses every app asks for at launch, from `platform_domains`.
 *
 * A failed read is no answer: it never replaces the addresses already known
 * and is never kept, so the first request after the database is back reads
 * them again. The help centre is a page of the panel (`/help` in
 * src/App.tsx), so without an address of its own it is under the app's host.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const maybeSingle = vi.hoisted(() => vi.fn());
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({ from: () => ({ select: () => ({ limit: () => ({ maybeSingle }) }) }) }),
}));

const DOMAINS = {
  api_base_url: 'https://api.example.com/',
  app_base_url: 'https://app.example.com/',
  public_base_url: 'https://example.com',
  canonical_base_url: 'https://example.com',
  help_center_base_url: null as string | null,
};
const NOTHING = {
  apiBaseUrl: null, appBaseUrl: null, publicBaseUrl: null, helpCenterUrl: null, supportUrl: null, canonicalBaseUrl: null,
};
const FAILED = { data: null, error: { message: 'terminating connection due to administrator command' } };

let app: express.Express;
let now: number;

beforeEach(async () => {
  vi.resetModules(); // the route keeps its answer in the module
  maybeSingle.mockReset();
  now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const { platformOriginsPublicRouter } = await import('../../../server/routes/platformOriginsPublic.js');
  app = express();
  app.use('/api/platform', platformOriginsPublicRouter);
});
afterEach(() => vi.restoreAllMocks());

const origins = async () => {
  const res = await request(app).get('/api/platform/origins');
  expect(res.status).toBe(200);
  return res.body as Record<string, string | null>;
};

describe('a failed read of the platform\'s addresses', () => {
  it('answers the addresses already known, and reads again on the next request', async () => {
    maybeSingle.mockResolvedValue({ data: DOMAINS, error: null });
    const known = await origins();
    expect(known).toMatchObject({ apiBaseUrl: 'https://api.example.com', appBaseUrl: 'https://app.example.com' });

    now += 61_000;
    maybeSingle.mockResolvedValue(FAILED);
    expect(await origins()).toEqual(known);

    maybeSingle.mockResolvedValue({ data: { ...DOMAINS, api_base_url: 'https://api2.example.com' }, error: null });
    now += 1_000;
    expect(await origins()).toMatchObject({ apiBaseUrl: 'https://api2.example.com' });
  });

  it('answers no address when none was ever read, and does not keep that answer', async () => {
    maybeSingle.mockResolvedValue(FAILED);
    expect(await origins()).toEqual(NOTHING);
    maybeSingle.mockRejectedValue(new Error('fetch failed'));
    expect(await origins()).toEqual(NOTHING);

    maybeSingle.mockResolvedValue({ data: DOMAINS, error: null });
    expect(await origins()).toMatchObject({ apiBaseUrl: 'https://api.example.com' });
    // A good answer is kept for its period.
    maybeSingle.mockClear();
    await origins();
    expect(maybeSingle).not.toHaveBeenCalled();
  });
});

describe('where "Contact support" goes', () => {
  it('is the panel\'s help centre when no address of its own is set', async () => {
    maybeSingle.mockResolvedValue({ data: DOMAINS, error: null });
    expect(await origins()).toMatchObject({
      publicBaseUrl: 'https://example.com',
      helpCenterUrl: null,
      supportUrl: 'https://app.example.com/help',
    });
  });

  it('is the help centre\'s own address when one is set, path and all', async () => {
    maybeSingle.mockResolvedValue({ data: { ...DOMAINS, help_center_base_url: 'https://help.example.com/center/' }, error: null });
    expect((await origins()).supportUrl).toBe('https://help.example.com/center');
  });

  it('is not guessed while the panel\'s address is unknown', async () => {
    maybeSingle.mockResolvedValue({ data: { ...DOMAINS, app_base_url: null }, error: null });
    expect(await origins()).toMatchObject({ publicBaseUrl: 'https://example.com', supportUrl: null });
  });
});
