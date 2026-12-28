// @vitest-environment node
/**
 * /api/widget-settings/:ws: a home card's uploaded picture (POST and DELETE
 * home-image), what the panel is told of the estimated reply time
 * (GET reply-estimate) and whether the ready-made examples are offered
 * (GET templates, `starterExamples`). The real router over a small fake of
 * the row, storage and the plan (docs/visitor-widget/P1.md §3 to §5).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { isHomeImageKey } from '../../../shared/widgetHomeCards';

const WS_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_WS = '77777777-7777-4777-8777-777777777777';
const state = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null, readError: null as null | { message: string }, writes: 0,
  features: {} as Record<string, boolean>, degraded: false, allowed: true, phone: true, room: true, uploadOk: true,
  uploads: [] as Array<{ fileKey: string; contentType: string; bytes: number }>, deleted: [] as string[],
  rows: null as null | unknown[], platform: null as string | null, snapshot: true,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const answer = async () => ({ data: state.readError ? null : state.row, error: state.readError });
      const write = () => { state.writes += 1; return b; };
      const b: Record<string, unknown> = { select: () => b, eq: () => b, update: write, upsert: write, insert: write, single: answer, maybeSingle: answer };
      return b;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async (_req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
    if (state.allowed) return { userId: 'u' };
    res.status(403).json({ error: 'forbidden' });
    return null;
  },
  requirePlatformAdmin: async () => null,
}));
vi.mock('../../../server/services/phoneVerification/index.js', async () => {
  const { PhoneVerificationError } = await import('../../../server/services/phoneVerification/types.js');
  return { assertPhoneVerificationSatisfied: async () => { if (!state.phone) throw new PhoneVerificationError('phone_verification_required', 403); } };
});
vi.mock('../../../server/services/widget/public.js', () => ({ invalidateWorkspaceOriginCache: () => {} }));
vi.mock('../../../server/services/storage/index.js', () => ({
  uploadForOwner: async (_c: unknown, o: { fileKey: string; contentType: string; data: Buffer }) => {
    state.uploads.push({ fileKey: o.fileKey, contentType: o.contentType, bytes: o.data.length });
    return state.uploadOk ? { success: true } : { success: false, error: 'provider down' };
  },
  deleteForOwner: async (_c: unknown, _o: unknown, key: string) => { state.deleted.push(key); return { success: true }; },
}));
vi.mock('../../../server/services/storage/urlResolver.js', () => ({
  createStorageUrlResolver: () => ({ workspace: async (_ws: string, key: string | null) => (key ? `https://files.test/${key}` : null) }),
}));
vi.mock('../../../server/services/billing/planStops.js', async (orig) => ({
  ...(await orig<object>()),
  storageUploadAllowed: async (_c: unknown, _w: string, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
    if (!state.room) res.status(402).json({ error: 'storage_limit_reached' });
    return state.room;
  },
}));
vi.mock('../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<object>()),
  resolveWidgetEntitlements: async () => ({ features: state.features, maxDomains: 10, ...(state.degraded ? { degraded: true } : {}) }),
  resolveWidgetCapability: async (_c: unknown, _ws: string, key: string) => state.features[key] === true,
}));
vi.mock('../../../server/services/widget/replyEstimate.js', async (orig) => ({
  ...(await orig<object>()),
  readReplyEstimate: async () => (state.rows ? { rows: state.rows } : null),
}));
vi.mock('../../../server/services/widget/configSnapshot.js', async (orig) => ({
  ...(await orig<object>()),
  getWorkspaceWidgetSnapshot: async () => { if (!state.snapshot) throw new Error('db'); return { settings: {} }; },
  getChatTemplateCatalog: async () => ({ catalog: { edition: 'iran', defaultId: 'default', entries: [] }, edition: 'iran', ready: true }),
  getWidgetPlatformSnapshot: async () => ({ bookingUrls: {}, bookingReady: true }),
}));
vi.mock('../../../server/services/platformHosts.js', () => ({
  isPlatformWorkspace: async (_c: unknown, ws: string) => {
    if (state.platform === 'error') throw new Error('db');
    return state.platform === ws;
  },
}));

const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');
const { widgetAssetKey } = await import('../../../server/services/storage/keys.js');
const app = express();
app.use(express.json({ limit: '10mb' }));
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/widget-settings', widgetSettingsRouter);
const url = `/api/widget-settings/${WS_ID}`;
const b64 = (...bytes: number[]) => Buffer.concat([Buffer.from(bytes), Buffer.alloc(64)]).toString('base64');
const PNG = b64(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const JPG = b64(0xff, 0xd8, 0xff, 0xe0);
const upload = (body: Record<string, unknown>) => request(app).post(`${url}/home-image`).send(body);
const remove = (key: unknown) => request(app).delete(`${url}/home-image`).send({ key });
const keyOf = (ws = WS_ID) => widgetAssetKey({ workspaceId: ws, category: 'home', fileName: 'card.png' });

beforeEach(() => {
  Object.assign(state, {
    row: { workspace_id: WS_ID, home_cards: [] }, readError: null, writes: 0, features: { widget_home_cards: true, widget_reply_estimate: true, widget_quick_topics: true }, degraded: false,
    allowed: true, phone: true, room: true, uploadOk: true, uploads: [], deleted: [], rows: null, platform: null, snapshot: true,
  });
});

describe('POST home-image', () => {
  it('stores the bytes under a key of its own, by their real type, and writes no row', async () => {
    const res = await upload({ contentType: 'image/png', data: JPG, fileName: '../../evil.svg' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ key: state.uploads[0].fileKey, url: `https://files.test/${state.uploads[0].fileKey}` });
    expect(isHomeImageKey(res.body.key, WS_ID)).toBe(true);
    expect(res.body.key).toMatch(/card\.jpg$/);
    expect(state.uploads[0].contentType).toBe('image/jpeg');
    expect(state.writes).toBe(0);
    expect((await upload({ contentType: 'image/png', data: PNG })).body.key).toMatch(/card\.png$/);
  });

  it.each([
    ['another kind of file', { contentType: 'image/svg+xml', data: PNG }, 415, 'unsupported_image_type'],
    ['bytes that are no picture', { contentType: 'image/png', data: Buffer.from('<svg onload=x>').toString('base64') }, 415, 'unsupported_image_type'],
    ['nothing in it', { contentType: 'image/png', data: '!' }, 400, 'empty_file'],
    ['over 2 MB', { contentType: 'image/png', data: Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.alloc(2 * 1024 * 1024)]).toString('base64') }, 413, 'file_too_large'],
    ['a field it does not know', { contentType: 'image/png', data: PNG, key: 'mine' }, 400, 'Invalid input'],
  ])('refuses %s', async (_name, body, status, error) => {
    const res = await upload(body);
    expect([res.status, res.body.error]).toEqual([status, error]);
    expect(state.uploads).toEqual([]);
  });

  it('the plan, the storage limit, the member, the phone and the storage itself each refuse it by name', async () => {
    const ask = async () => { const r = await upload({ contentType: 'image/png', data: PNG }); return [r.status, r.body.error]; };
    state.features = { widget_home_cards: false };
    const denied = await upload({ contentType: 'image/png', data: PNG });
    expect([denied.status, denied.body]).toEqual([403, { error: 'plan_upgrade_required', denied: ['widget_home_cards'] }]);
    state.degraded = true;
    expect(await ask()).toEqual([503, 'entitlements_unavailable']);
    Object.assign(state, { degraded: false, features: { widget_home_cards: true }, room: false });
    expect(await ask()).toEqual([402, 'storage_limit_reached']);
    Object.assign(state, { room: true, allowed: false });
    expect(await ask()).toEqual([403, 'forbidden']);
    Object.assign(state, { allowed: true, phone: false });
    expect(await ask()).toEqual([403, 'phone_verification_required']);
    expect(state.uploads).toEqual([]);
    Object.assign(state, { phone: true, uploadOk: false });
    expect(await ask()).toEqual([502, 'upload_failed']);
  });
});

describe('DELETE home-image', () => {
  it('gives up a picture no saved card names, on any plan', async () => {
    state.features = { widget_home_cards: false };
    const key = keyOf();
    const res = await remove(key);
    expect([res.status, res.body]).toEqual([200, { ok: true }]);
    expect(state.deleted).toEqual([key]);
  });

  it('keeps one a saved card names (its picture or a video’s poster), and one it cannot tell about', async () => {
    const [picture, poster] = [keyOf(), keyOf()];
    state.row = { home_cards: [
      { id: 'a', type: 'image', image_key: picture, alt: { en: 'A shelf' } },
      { id: 'b', type: 'video', video_url: 'https://example.com/v.mp4', title: { en: 'Tour' }, image_key: poster },
    ] };
    for (const key of [picture, poster]) {
      const res = await remove(key);
      expect([res.status, res.body.error]).toEqual([409, 'in_use']);
    }
    state.readError = { message: 'timeout' };
    expect((await remove(keyOf())).status).toBe(500);
    expect(state.deleted).toEqual([]);
  });

  it('takes nothing but a key of this workspace’s home cards', async () => {
    const mine = keyOf();
    for (const key of [
      undefined, null, 5, '', keyOf(OTHER_WS), mine.replace('/widget/home/', '/widget/launcher/'), `${mine}/../../x`, `https://files.test/${mine}`,
    ]) {
      const res = await remove(key);
      expect([res.status, res.body.error], String(key)).toEqual([400, 'invalid_key']);
    }
    state.allowed = false;
    expect((await remove(mine)).status).toBe(403);
    expect(state.deleted).toEqual([]);
  });
});

describe('GET reply-estimate', () => {
  const ask = async () => { const r = await request(app).get(`${url}/reply-estimate`); expect(r.status).toBe(200); return r.body; };
  const whole = (over: object) => ({ department_id: null, comparable: false, sample: 40, answered: 40, median_seconds: 200, ...over });
  it('says the number visitors read, or why there is none', async () => {
    const base = { minSample: 20, windowDays: 28 };
    state.rows = [whole({})];
    expect(await ask()).toEqual({ sample: 40, ...base, minutes: 5, reason: 'ok' });
    // Comparable hours, once enough, are the ones that count: slower here.
    state.rows = [whole({}), whole({ comparable: true, sample: 25, median_seconds: 9000 })];
    expect(await ask()).toEqual({ sample: 25, ...base, minutes: null, reason: 'too_slow' });
    state.rows = [whole({}), whole({ comparable: true, sample: 3, median_seconds: 9000 })];
    expect(await ask()).toEqual({ sample: 40, ...base, minutes: 5, reason: 'ok' });
    state.rows = [whole({ sample: 19 }), whole({ department_id: 'd1', sample: 500 })];
    expect(await ask()).toEqual({ sample: 19, ...base, minutes: null, reason: 'too_few' });
    state.rows = [];
    expect(await ask()).toEqual({ sample: 0, ...base, minutes: null, reason: 'too_few' });
    // Half unanswered: no median.
    state.rows = [whole({ median_seconds: null })];
    expect((await ask()).reason).toBe('too_slow');
  });
  it('figures or settings that cannot be read: unavailable, and the page works', async () => {
    expect(await ask()).toMatchObject({ minutes: null, reason: 'unavailable' });
    state.rows = [whole({})];
    state.snapshot = false;
    expect(await ask()).toMatchObject({ minutes: null, reason: 'unavailable' });
  });
  it('a plan without it is told no figure', async () => {
    state.features = {};
    const res = await request(app).get(`${url}/reply-estimate`);
    expect([res.status, res.body]).toEqual([403, { error: 'plan_upgrade_required', denied: ['widget_reply_estimate'] }]);
  });
  it('a manager’s only', async () => {
    state.allowed = false;
    expect((await request(app).get(`${url}/reply-estimate`)).status).toBe(403);
  });
});

describe('GET templates: starterExamples', () => {
  it('is for the platform’s own workspace; an unreadable platform offers none', async () => {
    const ask = async () => (await request(app).get(`${url}/templates`)).body.starterExamples;
    expect(await ask()).toBe(false);
    state.platform = WS_ID;
    expect(await ask()).toBe(true);
    // The examples are topics: a plan without them has nowhere to put them.
    state.features = { widget_home_cards: true };
    expect(await ask()).toBe(false);
    state.features = { widget_quick_topics: true };
    state.platform = 'error';
    expect(await ask()).toBe(false);
  });
});
