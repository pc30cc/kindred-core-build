/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * Domain changes must be a settings edit, not a redeploy: CORS origins come
 * from `platform_domains` first, with CORS_ORIGINS as a static fallback.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

const maybeSingle = vi.fn();

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => ({
      select: () => ({ limit: () => ({ maybeSingle }) }),
    }),
  }),
}));

import {
  allowedOrigins,
  isAllowedOrigin,
  mutationOrigins,
  primePlatformOrigins,
  __resetPlatformOriginsCache,
} from '../../../server/services/platformOrigins.js';

const config = { corsOrigins: ['*'] } as any;

async function flush() {
  await new Promise((r) => setTimeout(r, 0));
}

describe('platformOrigins', () => {
  beforeEach(() => {
    __resetPlatformOriginsCache();
    maybeSingle.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    __resetPlatformOriginsCache();
  });

  it('allows the origins configured in Super Admin → Domains', async () => {
    maybeSingle.mockResolvedValue({
      data: {
        app_base_url: 'https://app.new-domain.tr/',
        api_base_url: 'https://api.new-domain.tr',
        public_base_url: null,
      },
    });
    primePlatformOrigins(config);
    await flush();

    expect(allowedOrigins(config)).toEqual([
      'https://app.new-domain.tr',
      'https://api.new-domain.tr',
    ]);
    expect(isAllowedOrigin(config, 'https://app.new-domain.tr')).toBe(true);
    expect(isAllowedOrigin(config, 'https://evil.example.com')).toBe(false);
  });

  it('keeps CORS_ORIGINS as a fallback and ignores the wildcard', async () => {
    maybeSingle.mockResolvedValue({ data: null });
    primePlatformOrigins({ corsOrigins: ['*', 'https://legacy.example.com'] } as any);
    await flush();

    const cfg = { corsOrigins: ['*', 'https://legacy.example.com'] } as any;
    expect(allowedOrigins(cfg)).toEqual(['https://legacy.example.com']);
    expect(isAllowedOrigin(cfg, '*')).toBe(false);
  });

  // The client answers a failed query with `{ data: null, error }`; it only
  // rejects when the request could not be made at all. Both keep the list.
  it.each([
    ['answers with an error', () => maybeSingle.mockResolvedValue({ data: null, error: { message: 'terminating connection' } })],
    ['rejects', () => maybeSingle.mockRejectedValue(new Error('db down'))],
  ])('keeps the last known origins when the lookup %s, and reads again after 5 seconds', async (_how, fail) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    maybeSingle.mockResolvedValue({
      data: { app_base_url: 'https://app.new-domain.tr', api_base_url: 'https://api.new-domain.tr', public_base_url: null },
      error: null,
    });
    primePlatformOrigins(config);
    await flush();
    const known = ['https://app.new-domain.tr', 'https://api.new-domain.tr'];

    fail();
    clock.mockReturnValue(start + 61_000);
    allowedOrigins(config); // expired: starts the read that fails
    await flush();
    expect(maybeSingle).toHaveBeenCalledTimes(2);
    expect(allowedOrigins(config)).toEqual(known);
    expect(mutationOrigins(config)).toEqual(known);
    expect(isAllowedOrigin(config, 'https://app.new-domain.tr')).toBe(true);
    // Not one read per request while the database is away.
    expect(maybeSingle).toHaveBeenCalledTimes(2);

    // Back: the next read is due 5 seconds later, not a whole period.
    maybeSingle.mockResolvedValue({
      data: { app_base_url: 'https://panel.new-domain.tr', api_base_url: null, public_base_url: null },
      error: null,
    });
    clock.mockReturnValue(start + 61_000 + 5_001);
    allowedOrigins(config);
    await flush();
    expect(allowedOrigins(config)).toEqual(['https://panel.new-domain.tr']);
  });

  it('a row whose addresses were cleared does empty the list', async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    maybeSingle.mockResolvedValue({ data: { app_base_url: 'https://app.new-domain.tr' }, error: null });
    primePlatformOrigins(config);
    await flush();
    maybeSingle.mockResolvedValue({ data: { app_base_url: null }, error: null });
    clock.mockReturnValue(start + 61_000);
    allowedOrigins(config);
    await flush();
    expect(allowedOrigins(config)).toEqual([]);
  });
});
