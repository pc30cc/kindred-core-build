// @vitest-environment node
/**
 * A workspace's own storage for its privacy exports, saved through the real
 * route and read by the real resolver over the real data layer, on a database
 * built by the whole chain (provider_configs keeps one row per workspace, type
 * and provider):
 *
 *   E1 the same provider saved again is the storage in use, with what changed;
 *   E2 a provider used before is taken up again;
 *   E3 whatever is saved, the exports never go to the platform's storage;
 *   E4 a key left blank is the stored one.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

vi.mock('../../../server/lib/workspaceAuth.js', () => ({ authorizeWorkspaceAccess: async () => ({ userId: 'u' }) }));

suite('a workspace\'s own export storage', () => {
  let chain: FullChainDatabase;
  let config: never;
  let server: Server;
  let resolver: typeof import('../../../server/services/privacy/storageResolver.js');
  const ws = randomUUID();
  const owner = randomUUID();

  async function save(provider_name: string, cfg: Record<string, unknown>): Promise<number> {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${ws}/privacy-storage`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider_name, config: cfg }),
    });
    return res.status;
  }
  const used = async () => {
    const { source, provider, config: c } = await resolver.resolvePrivacyStoragePolicy(config, ws);
    return { source, provider, bucket: c.bucket, secret: c.secretAccessKey };
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `export_storage_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    await chain.db.query(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    await chain.db.query(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await chain.db.query(
      `INSERT INTO public.app_runtime_config (key, value) VALUES ('privacy_export_storage', $1)`,
      [JSON.stringify({ provider: 's3', config: { bucket: 'platform' } })],
    );
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
    resolver = await import('../../../server/services/privacy/storageResolver.js');
    const { workspaceIntegrationsRouter } = await import('../../../server/routes/workspaceIntegrations.js');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); });
    app.use(workspaceIntegrationsRouter);
    server = app.listen(0);
  }, 600_000);

  afterAll(async () => {
    server?.close();
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('E1 to E4: every save is the storage the exports use', async () => {
    expect(await used()).toMatchObject({ source: 'platform_default', bucket: 'platform' });

    expect(await save('s3', { access_key_id: 'k', bucket: 'one', secret_access_key: 'dummy-1' })).toBe(200);
    expect(await used()).toEqual({ source: 'workspace_override', provider: 's3', bucket: 'one', secret: 'dummy-1' });
    expect(await save('s3', { access_key_id: 'k', bucket: 'two', secret_access_key: 'dummy-2' })).toBe(200);
    expect(await used()).toEqual({ source: 'workspace_override', provider: 's3', bucket: 'two', secret: 'dummy-2' });

    expect(await save('minio', { access_key_id: 'k', endpoint: 'https://93.184.216.34', bucket: 'three', secret_access_key: 'dummy-3' })).toBe(200);
    expect(await used()).toEqual({ source: 'workspace_override', provider: 'minio', bucket: 'three', secret: 'dummy-3' });
    expect(await save('s3', { access_key_id: 'k', bucket: 'four', secret_access_key: 'dummy-4' })).toBe(200);
    expect(await used()).toEqual({ source: 'workspace_override', provider: 's3', bucket: 'four', secret: 'dummy-4' });

    expect(await save('s3', { access_key_id: 'k', bucket: 'five', secret_access_key: '' })).toBe(200);
    expect(await used()).toEqual({ source: 'workspace_override', provider: 's3', bucket: 'five', secret: 'dummy-4' });
  });
});
