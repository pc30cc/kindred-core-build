// @vitest-environment node
/**
 * PATCH /api/widget-settings/:ws with `home_cards` and
 * `reply_time_estimate_enabled` (migration 448): what is stored, what is
 * refused by name, the plan, a database from before 448, and the uploaded
 * pictures a save no longer names. (The upload route: with its own tests.)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const WS_ID = '66666666-6666-4666-8666-666666666666';
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  row: {} as Record<string, unknown>, features: {} as Record<string, boolean>, deleted: [] as string[], log: [] as Array<{ key: string; operation: string }>,
  hold: null as null | Promise<void>, onUpdate: null as null | (() => void),
  updateError: null as null | { code: string; message: string }, degraded: false,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      let patch: Row | null = null;
      const where: Row = {};
      const answer = async () => {
        if (table === 'storage_usage_logs') return { data: state.log.filter((l) => l.key === where.file_key).at(-1) ?? null, error: null };
        if (patch && state.hold) await state.hold;
        if (patch && state.updateError) return { data: null, error: state.updateError };
        if (patch) { Object.assign(state.row, patch); state.onUpdate?.(); }
        return { data: { ...state.row }, error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b, eq: (k: string, v: unknown) => { where[k] = v; return b; }, in: () => b, order: () => b, limit: () => b, update: (p: Row) => { patch = p; return b; }, single: answer, maybeSingle: answer,
      };
      return b;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({ authorizeWorkspaceAccess: async () => ({ userId: 'u' }), requirePlatformAdmin: async () => null }));
vi.mock('../../../server/services/phoneVerification/index.js', () => ({ assertPhoneVerificationSatisfied: async () => {} }));
vi.mock('../../../server/services/widget/public.js', () => ({ invalidateWorkspaceOriginCache: () => {} }));
vi.mock('../../../server/lib/cacheBus.js', async (orig) => ({ ...(await orig<object>()), publishCacheInvalidation: () => {} }));
vi.mock('../../../server/services/storage/index.js', () => ({
  uploadForOwner: async () => ({ success: true }),
  deleteForOwner: async (_c: unknown, _o: unknown, key: string) => { state.deleted.push(key); state.log.push({ key, operation: 'delete' }); return { success: true }; },
}));
vi.mock('../../../server/services/storage/urlResolver.js', () => ({
  createStorageUrlResolver: () => ({ workspace: async (_ws: string, key: string | null) => (key ? `https://files.test/${key}` : null) }),
}));
vi.mock('../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<object>()),
  resolveWidgetEntitlements: async () => ({ features: state.features, maxDomains: 10, ...(state.degraded ? { degraded: true } : {}) }),
}));

const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');
const { widgetAssetKey } = await import('../../../server/services/storage/keys.js');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/widget-settings', widgetSettingsRouter);
const save = (body: Row) => request(app).patch(`/api/widget-settings/${WS_ID}`).send(body);

const key = (n: number) => widgetAssetKey({ workspaceId: WS_ID, category: 'home', fileName: `${n}.png` });
const picture = (id: string, image_key: string) => ({ id, type: 'image', image_key, alt: { en: 'A shelf' } });

beforeEach(() => {
  Object.assign(state, { row: { workspace_id: WS_ID, home_cards: [] }, features: { widget_home_cards: true, widget_reply_estimate: true }, deleted: [], log: [], hold: null, onUpdate: null, updateError: null, degraded: false });
});

describe('PATCH home_cards', () => {
  it('stores clean cards by their key, answers their address, and deletes a picture no card names any more', async () => {
    const [one, two] = [key(1), key(2)];
    const first = await save({ home_cards: [picture('a', one), picture('b', two)] });
    expect(first.status).toBe(200);
    expect(state.row.home_cards).toEqual([picture('a', one), picture('b', two)]);
    expect(first.body.settings.home_cards[0]).toEqual({ ...picture('a', one), image_src: `https://files.test/${one}` });
    expect(state.deleted).toEqual([]);
    // The panel sends back what it was given; the address is not stored.
    const second = await save({ home_cards: [first.body.settings.home_cards[1]] });
    expect(second.status).toBe(200);
    expect(state.row.home_cards).toEqual([picture('b', two)]);
    expect(state.deleted).toEqual([one]);
    // Another setting's save leaves them alone.
    expect((await save({ emoji_enabled: false })).status).toBe(200);
    expect(state.deleted).toEqual([one]);
  });

  it('refuses a card by its place and field; nothing is stored or deleted', async () => {
    state.row.home_cards = [picture('a', key(1))];
    const res = await save({ home_cards: [{ id: 'c', type: 'contact', title: { en: 'Hi' } }, { ...picture('b', key(2)), href: 'javascript:alert(1)' }] });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_home_cards', issues: [{ path: 'home_cards.1.href', message: 'invalid_url' }] });
    expect((await save({ home_cards: Array.from({ length: 5 }, (_, i) => ({ id: `c${i}` })) })).status).toBe(400);
    expect(state.row.home_cards).toHaveLength(1);
    expect(state.deleted).toEqual([]);
  });

  it('a list from a window opened before the picture was deleted is refused by that card, and nothing changes', async () => {
    const [one, two] = [key(1), key(2)];
    state.log.push({ key: one, operation: 'upload' }, { key: two, operation: 'upload' });
    expect((await save({ home_cards: [picture('a', one), picture('b', two)] })).status).toBe(200);
    expect((await save({ home_cards: [picture('b', two)] })).status).toBe(200);
    expect(state.deleted).toEqual([one]);
    const stale = await save({ home_cards: [picture('b', two), { ...picture('a', one), title: { en: 'Edited' } }] });
    expect([stale.status, stale.body]).toEqual([400, { error: 'invalid_home_cards', issues: [{ path: 'home_cards.1.image_key', message: 'image_deleted' }] }]);
    expect(state.row.home_cards).toEqual([picture('b', two)]);
    expect(state.deleted).toEqual([one]);
  });

  it('two saves at once: the second waits, so no picture it names is deleted under it', async () => {
    const one = key(1);
    state.row.home_cards = [picture('a', one)];
    let go: () => void = () => {};
    state.hold = new Promise((r) => { go = r; });
    const removes = save({ home_cards: [] }).then((r) => r);
    await new Promise((r) => setTimeout(r, 50));
    const keeps = save({ home_cards: [{ ...picture('a', one), title: { en: 'Edited' } }] }).then((r) => r);
    await new Promise((r) => setTimeout(r, 50));
    go();
    expect((await removes).status).toBe(200);
    expect((await keeps).status).toBe(400);
    expect(state.deleted).toEqual([one]);
    expect(state.row.home_cards).toEqual([]);
  });

  it('a picture another process named again meanwhile is not deleted', async () => {
    const one = key(1);
    state.row.home_cards = [picture('a', one)];
    state.onUpdate = () => { state.row.home_cards = [picture('z', one)]; };
    expect((await save({ home_cards: [] })).status).toBe(200);
    expect(state.deleted).toEqual([]);
  });

  it('a plan without them refuses cards and takes the empty list; an unreadable plan refuses nothing for good', async () => {
    state.features = { widget_home_cards: false };
    state.row.home_cards = [picture('a', key(1))];
    const res = await save({ home_cards: [picture('b', key(2))] });
    expect([res.status, res.body.error, res.body.denied]).toEqual([403, 'plan_upgrade_required', ['widget_home_cards']]);
    state.degraded = true;
    expect((await save({ home_cards: [picture('b', key(2))] })).status).toBe(503);
    state.degraded = false;
    expect((await save({ home_cards: [] })).status).toBe(200);
    expect(state.row.home_cards).toEqual([]);
    expect(state.deleted).toHaveLength(1);
  });

  it('before migration 448: 409 by name, no picture deleted', async () => {
    state.row = { workspace_id: WS_ID };
    state.updateError = { code: 'PGRST204', message: "Could not find the 'home_cards' column of 'widget_settings' in the schema cache" };
    const cards = await save({ home_cards: [picture('a', key(1))] });
    expect([cards.status, cards.body.error]).toEqual([409, 'home_cards_migration_required']);
    state.updateError = { code: '42703', message: 'column "reply_time_estimate_enabled" of relation "widget_settings" does not exist' };
    const estimate = await save({ reply_time_estimate_enabled: true });
    expect([estimate.status, estimate.body.error]).toEqual([409, 'reply_estimate_migration_required']);
    expect(state.deleted).toEqual([]);
  });
});

describe('PATCH reply_time_estimate_enabled', () => {
  it('has a plan switch of its own: off is always taken', async () => {
    expect((await save({ reply_time_estimate_enabled: true })).status).toBe(200);
    // The owner's own reply-time text is another switch.
    state.features = { widget_reply_time_text: false, widget_reply_estimate: true };
    expect((await save({ reply_time_estimate_enabled: true })).status).toBe(200);
    state.features = { widget_reply_estimate: false };
    // On already: sent back as it is, nothing is turned on.
    expect((await save({ reply_time_estimate_enabled: true })).status).toBe(200);
    state.row.reply_time_estimate_enabled = false;
    const res = await save({ reply_time_estimate_enabled: true });
    expect([res.status, res.body.denied]).toEqual([403, ['widget_reply_estimate']]);
    expect((await save({ reply_time_estimate_enabled: false })).status).toBe(200);
    expect(state.row.reply_time_estimate_enabled).toBe(false);
  });
});
