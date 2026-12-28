// @vitest-environment node
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGACY_PLATFORM_PROVIDER } from './providerIds.js';
import { adminWidgetBridgeRouter } from '../../routes/adminWidgetBridge.js';

const mock = vi.hoisted(() => ({ appId: 'respok', query: vi.fn(), batch: vi.fn(), check: vi.fn() }));
vi.mock('../../lib/workspaceAuth.js', () => ({ requirePlatformAdmin: async () => 'owner' }));
vi.mock('../../db/index.js', () => ({ directPool: () => ({ query: async () => ({ rows: [{ id: 'workspace' }] }) }) }));
vi.mock('./config.js', () => ({
  bridgePool: () => ({ query: mock.query }), bridgeConfig: () => ({ appId: mock.appId }),
  BridgeError: class extends Error {},
}));
vi.mock('./batches.js', () => ({ createBridgeBatch: mock.batch, MAX_BATCH_SITES: 500 }));
vi.mock('../../../shared/net/hostGuard.js', () => ({ isSafeOutboundUrl: () => true, checkOutboundUrl: mock.check }));

const app = express().use(express.json()).use('/bridge', adminWidgetBridgeRouter);
const id = '11111111-1111-4111-8111-111111111111';
const api = (path: string) => `/bridge/${path}?workspaceId=${id}`;
const settings = { enabled: false, identity: { name: 'Admin', email: '', phone: '' } };
const visible = ['crisp', 'chatwoot', 'tawk-to', 'smartsupp', 'livechat', 'tidio', 'jivochat'];
const blocked = ['goftino', 'raychat', 'gapify', 'muchat', 'custom', 'platform', LEGACY_PLATFORM_PROVIDER, 'respok'];

beforeEach(() => {
  mock.appId = 'respok';
  mock.query.mockReset().mockResolvedValue({ rows: [] });
  mock.check.mockReset();
  mock.batch.mockReset();
});

describe('international bridge provider boundaries', () => {
  it('uses international defaults, including when an older client omits providers', async () => {
    const result = await request(app).get(api('settings')).expect(200);
    expect(result.body.settings.allowedProviders).toEqual(visible);
    await request(app).put(api('settings')).send(settings).expect(200);
    expect(JSON.parse(mock.query.mock.calls[1][1][5])).toEqual(visible);
    mock.query.mockResolvedValueOnce({ rows: [{ allowedProviders: ['crisp', 'goftino'] }] });
    expect((await request(app).get(api('settings'))).body.settings.allowedProviders).toEqual(['crisp']);
  });

  it.each(blocked)('blocks %s before starting any connection or database write', async provider => {
    const urls = ['https://example.org/'];
    await request(app).put(api('settings')).send({ ...settings, allowedProviders: [provider] }).expect(400);
    await request(app).post(api('contacts')).send({ provider, url: urls[0] }).expect(400);
    await request(app).put(api('site-lists/' + provider)).send({ urls }).expect(400);
    await request(app).post(api('batches')).send({ provider, urls, body: 'test', clientBatchId: id }).expect(400);
    await request(app).get(api('directory/' + provider)).expect(400);
    await request(app).get(api('directory/' + provider + '/next') + '&limit=1').expect(400);
    await request(app).post(api('directory/' + provider + '/send')).send({ mode: 'new', clientBatchId: id }).expect(400);
    await request(app).put(api('directory/' + provider + '/message')).send({ body: 'test' }).expect(400);
    expect(mock.query).not.toHaveBeenCalled();
    expect(mock.check).not.toHaveBeenCalled();
    expect(mock.batch).not.toHaveBeenCalled();
  });

  it('does not accept arbitrary selectors through auto detection', async () => {
    await request(app).post(api('contacts')).send({ provider: 'auto', url: 'https://example.org/', selectors: { root: 'main' } }).expect(400);
    expect(mock.check).not.toHaveBeenCalled();
  });

  it('keeps international directories without adapters and filters legacy site lists', async () => {
    mock.query.mockResolvedValueOnce({ rows: [...blocked, 'crisp', 'tidio', 'livechat', 'jivochat', 'zendesk'].map(key => ({ key })) });
    const directory = await request(app).get(api('directory')).expect(200);
    expect(directory.body.lists).toEqual([{ key: 'crisp', provider: 'crisp' }, { key: 'tidio', provider: 'tidio' },
      { key: 'livechat', provider: 'livechat' }, { key: 'jivochat', provider: 'jivochat' }, { key: 'zendesk', provider: null }]);
    mock.query.mockResolvedValueOnce({ rows: [{ site_lists: { goftino: {}, crisp: {}, shared: {} } }] });
    expect((await request(app).get(api('site-lists'))).body.lists).toEqual({ crisp: {}, shared: {} });
  });

  it.each(['livechat','tidio','jivochat'])('keeps %s discovery-only for WebYar', async provider => {
    mock.appId = 'webyar';
    const urls = ['https://example.org/'];
    await request(app).put(api('settings')).send({ ...settings, allowedProviders: [provider] }).expect(400);
    await request(app).post(api('contacts')).send({ provider, url: urls[0] }).expect(400);
    await request(app).post(api('batches')).send({ provider, urls, body: 'test', clientBatchId: id }).expect(400);
    await request(app).put(api('site-lists/' + provider)).send({ urls }).expect(400);
    await request(app).get(api('directory/' + provider + '/next') + '&limit=1').expect(409);
    await request(app).post(api('directory/' + provider + '/send')).send({ mode: 'new', clientBatchId: id }).expect(409);
    expect(mock.batch).not.toHaveBeenCalled();
    expect(mock.query).not.toHaveBeenCalled();
  });

  it('keeps the original settings and manual lists of the other app', async () => {
    mock.appId = 'iran';
    const response = await request(app).get(api('settings')).expect(200);
    expect(response.body.settings.allowedProviders).toEqual(expect.arrayContaining(['platform', 'custom', 'goftino', 'muchat']));
    mock.query.mockResolvedValueOnce({ rows: [{ app_id: 'iran' }] });
    await request(app).put(api('site-lists/goftino')).send({ urls: [] }).expect(200);
  });
});
