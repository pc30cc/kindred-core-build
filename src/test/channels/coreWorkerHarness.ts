/**
 * Core and the Channels Worker, for tests that drive both: the real internal
 * router on a local port, and the settings the two share. The database
 * (FakeChannelsDb) and the provider are the test's own mocks.
 */
import type { AddressInfo } from 'node:net';
import express, { type Router } from 'express';
import type { ServerConfig } from '../../../server/config.js';

export const CORE_SECRET = 'internal-secret-value';
export const MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
export const WORKSPACE_ID = '5b3c6f0e-8a4b-4c9d-9e1f-2a3b4c5d6e70';
export const INTEGRATION_ID = '0d2c6f0e-8a4b-4c9d-9e1f-2a3b4c5d6e7f';

export const coreConfig = {
  coreInternalSecret: CORE_SECRET,
  channelsWebhookSigningKey: 'a'.repeat(64),
  pluginSecretsMasterKey: MASTER_KEY,
  publicChannelsBaseUrl: 'https://channels.example.com',
} as unknown as ServerConfig;

export type RunningCore = { url: string; close: () => Promise<void> };

/** Mounts the internal router the way production does. */
export function startCore(router: Router): Promise<RunningCore> {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, _res, next) => {
    (req as unknown as { serverConfig: ServerConfig }).serverConfig = coreConfig;
    next();
  });
  app.use('/internal/channels', router);
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}
