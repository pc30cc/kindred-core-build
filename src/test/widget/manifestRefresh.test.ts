// @vitest-environment node
/**
 * The widget's asset manifest is one copy for every workspace of the process
 * (server/services/widget/manifest.ts). A refresh only marks it old: until the
 * new one is there, every widget keeps the hashed files, the skin and the
 * fonts of the last good one, never the unhashed fallback. And refreshing it
 * is the server's own business (at start, and by its age): no visitor's
 * request does it.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-manifest-refresh';

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));

const manifest = await import('../../../server/services/widget/manifest.js');
const { widgetRouter } = await import('../../../server/routes/widget.js');
const { createSessionToken } = await import('../../../server/services/widget/security.js');

const build = (hash: string) => ({
  'runtime.js': `runtime.${hash}.js`,
  'runtime-fa.js': `runtime-fa.${hash}.js`,
  'presentation-intl.css': `presentation-intl.${hash}.css`,
  'presentation-default-fonts.css': `presentation-default-fonts.${hash}.css`,
  loaderVersion: hash,
});
const served = () => ({
  runtime: manifest.getRuntimeAssetName('fa'),
  skin: manifest.getOptionalWidgetAssetName('presentation-intl.css'),
  fonts: manifest.getOptionalWidgetAssetName('presentation-default-fonts.css'),
  version: manifest.getLoaderVersion(),
});
const names = (hash: string) => ({
  runtime: `runtime-fa.${hash}.js`, skin: `presentation-intl.${hash}.css`, fonts: `presentation-default-fonts.${hash}.css`, version: hash,
});

let server: http.Server;
let live = 'aaaaaaaa';
/** Answers wait for this while it is set. */
let hold: Promise<void> | null = null;

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  server = http.createServer(async (rq, rs) => {
    const body = live;
    const etag = `"${body}"`;
    if (hold) await hold;
    rs.setHeader('ETag', etag);
    if (rq.headers['if-none-match'] === etag) { rs.statusCode = 304; rs.end(); return; }
    rs.setHeader('Content-Type', 'application/json');
    rs.end(JSON.stringify(build(body)));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  process.env.WIDGET_MANIFEST_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/widget-manifest.json`;
  served();
  await vi.waitFor(() => expect(served()).toEqual(names('aaaaaaaa')));
});

afterAll(() => {
  delete process.env.WIDGET_MANIFEST_URL;
  vi.restoreAllMocks();
  server.close();
});

describe('invalidateManifestCache', () => {
  it('serves the last good manifest until the new one is there, then the new one', async () => {
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    live = 'bbbbbbbb';
    for (let i = 0; i < 5; i++) {
      manifest.invalidateManifestCache();
      expect(served()).toEqual(names('aaaaaaaa'));
      await new Promise((r) => setTimeout(r, 10));
      expect(served()).toEqual(names('aaaaaaaa'));
    }
    expect(manifest.getManifestDiagnostics().isFallback).toBe(false);
    release();
    hold = null;
    await vi.waitFor(() => expect(served()).toEqual(names('bbbbbbbb')));
  });
});

describe('the widget API', () => {
  it('has no route that refreshes it', async () => {
    const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
    const ORIGIN = 'https://shop.example';
    const app = express();
    app.use((req, _res, next) => {
      (req as unknown as { serverConfig: unknown }).serverConfig = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' };
      next();
    });
    app.use(express.json());
    app.use('/api/widget', widgetRouter);
    const res = await request(app).post('/api/widget/manifest-invalidate')
      .set('Origin', ORIGIN).set('X-Widget-Token', createSessionToken(WS, ORIGIN)).send({ workspace_id: WS });
    expect(res.status).toBe(404);
  });
});
