// @vitest-environment node
/**
 * The files of a mail the Yahoo poll reads reach Core as they are, whatever
 * type the mail names: Core's JSON parser runs before the route that takes
 * them, and a header cannot carry every type, so the bytes travel as bytes and
 * the file's own type beside them.
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CORE_INTERNAL_SERVICE_NAME, INTERNAL_CHANNEL_ROUTES } from '../../../shared/channels/internalRoutes.js';
import { createFakeServiceDb, fakeServiceClient } from '../conversations/fakeServiceDb';

vi.mock('../../../server/lib/pluginCrypto.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  decryptPluginSecret: () => 'refresh-token',
}));

const files = [
  { filename: 'letter.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', content: Buffer.from('docx') },
  { filename: 'data.json', contentType: 'application/json', content: Buffer.from('{"a": 1}') },
  { filename: 'broken.json', contentType: 'application/json', content: Buffer.from('not json') },
  { filename: 'x.dat', contentType: 'application/نامه', content: Buffer.from('x') },
];
vi.mock('../../../channels/mail/yahoo/client.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createYahooAdapter: () => ({ refreshAccessToken: async () => ({ accessToken: 'access' }) }),
  pollYahooInbox: async () => ({
    messages: [{ uid: 7, fromAddress: 'ali@example.test', toAddresses: [], ccAddresses: [], bccAddresses: [], references: [], attachments: files.map((f) => ({ ...f, contentId: null })) }],
    lastUid: 7, uidValidity: 1, more: false, unreadable: [], spam: null,
  }),
}));

const { __channelsWorkerTesting } = await import('../../../worker/channels/index.js');
const { jsonBodyParser } = await import('../../../server/middleware/bodyParsers.js');

const received: Array<{ filename: unknown; contentType: unknown; content: string }> = [];
let server: Server;

beforeAll(async () => {
  Object.assign(process.env, {
    YAHOO_OAUTH_CLIENT_ID: 'client', YAHOO_OAUTH_CLIENT_SECRET: 'secret', YAHOO_OAUTH_REDIRECT_URI: 'https://app.test/cb',
  });
  // Core, up to the route: its body parser, then the route's own raw one.
  const core = express();
  core.use(jsonBodyParser());
  core.get('/internal/channels/ready', (_req, res) => {
    res.json({ ok: true, service: CORE_INTERNAL_SERVICE_NAME, build: 'test', routes: INTERNAL_CHANNEL_ROUTES });
  });
  core.post('/internal/channels/yahoo/attachment-ingest', express.raw({ type: '*/*', limit: '25mb' }), (req, res) => {
    received.push({ filename: req.query.filename, contentType: req.query.content_type, content: String(req.body) });
    res.json({ ok: true });
  });
  core.post(/.*/, (_req, res) => { res.json({ ok: true, is_new_message: true, message_id: 'm-1' }); });
  await new Promise<void>((resolve) => { server = core.listen(0, () => resolve()); });
});
afterAll(() => { server.close(); });

it('every file of the mail arrives, byte for byte, with its own type', async () => {
  const db = createFakeServiceDb();
  const job = { id: 'job-1', provider: 'yahoo', job_type: 'yahoo_poll_inbox', workspace_id: randomUUID(), integration_id: 'int-1', status: 'running', attempt_count: 1, max_attempts: 8, claim_token: 't', payload: { email_address: 'support@acme.test', since_uid: 6, uid_validity: 1 } };
  db.tables.channel_jobs = [job];
  db.tables.channel_integrations = [{ id: 'int-1', installation_id: 'inst', status: 'connected' }];
  db.tables.plugin_secrets = [{ installation_id: 'inst', secret_key: 'yahoo_refresh_token', algorithm: 'aes', nonce: 'n', ciphertext: 'c', auth_tag: 't' }];
  db.rpc = (fn) => ({ data: fn === 'claim_channel_jobs' ? [structuredClone(job)] : [], error: null });
  __channelsWorkerTesting.configure({
    sb: fakeServiceClient(db), coreBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, coreSecret: 'internal-secret-value',
  });

  await __channelsWorkerTesting.processBatch();
  expect(received).toEqual(files.map((f) => ({ filename: f.filename, contentType: f.contentType, content: f.content.toString() })));
});
