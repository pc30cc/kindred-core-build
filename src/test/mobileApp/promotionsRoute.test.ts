// @vitest-environment node
/**
 * GET /api/mobile-app/promotions (server/routes/mobilePromotions.ts): which
 * language of a promotion an app is given. Super Admin's form keeps a
 * language's fields once they were typed in, blank ones included, so a
 * language has a text only when its title or its body says something; one
 * without gets the English text, as a language never touched does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

let row: Record<string, unknown> = {};

vi.mock('../../../server/supabase.js', () => {
  const query: Record<string, unknown> = { maybeSingle: async () => ({ data: row, error: null }) };
  for (const step of ['select', 'eq', 'order', 'limit']) query[step] = () => query;
  return { getServiceClient: () => ({ from: () => query }) };
});
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformEditionOrNull: async () => 'iran',
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  requireUser: async () => 'user-1',
  authorizeWorkspaceAccess: async () => ({ userId: 'user-1' }),
}));

const { mobilePromotionsRouter } = await import('../../../server/routes/mobilePromotions.js');
const { invalidateMobileAppSettingsCache } = await import('../../../server/services/mobileApp/settings.js');

const app = express();
app.use('/api/mobile-app', mobilePromotionsRouter);

const EN = { title: 'Hello', body: 'New plans are here', cta_label: 'See' };

async function promotion(text: Record<string, unknown>, locale: string) {
  row = {
    edition: 'iran', ads_enabled: true, ads_external_link_acknowledged: true,
    ads_banner: { cta_url: 'https://example.com/plans', text },
    ads_fullscreen: { cta_url: 'https://example.com/plans', text },
  };
  invalidateMobileAppSettingsCache();
  const res = await request(app).get(`/api/mobile-app/promotions?workspace_id=w-1&locale=${locale}`);
  expect(res.body.enabled).toBe(true);
  expect(res.body.fullscreen).toEqual(res.body.banner);
  return res.body.banner as { title: string; body: string; ctaLabel: string | null } | null;
}

beforeEach(() => { row = {}; });

describe('the language a promotion is shown in', () => {
  it('is the app\'s own when it has a title or a body', async () => {
    expect(await promotion({ en: EN, tr: { title: 'Merhaba', body: '', cta_label: 'Bak' } }, 'tr'))
      .toMatchObject({ title: 'Merhaba', body: '', ctaLabel: 'Bak' });
    expect(await promotion({ en: EN, fa: { body: 'پلن‌های تازه' } }, 'fa')).toMatchObject({ title: '', body: 'پلن‌های تازه' });
  });

  it.each([
    ['was never written', undefined],
    ['was typed and erased', { title: '', body: '' }],
    ['holds only spaces', { title: '  ' }],
    ['has only a button label', { cta_label: 'Bak' }],
    ['is null', null],
  ])('is English when the app\'s own %s', async (_how, tr) => {
    expect(await promotion({ en: EN, tr }, 'tr')).toMatchObject({ title: 'Hello', body: 'New plans are here', ctaLabel: 'See' });
  });

  it('is none when neither says anything', async () => {
    expect(await promotion({ en: { title: '' }, tr: { cta_label: 'Bak' } }, 'tr')).toBeNull();
    expect(await promotion({}, 'fa')).toBeNull();
  });
});
