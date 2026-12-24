// @vitest-environment node
/**
 * Customer files on a messaging channel (migration 401), on a real database
 * built by the whole chain and through Core's own code:
 *
 *   C1  every photo of an album, and photos of two customers at once, gets a
 *       fetch of its own: none is recorded as failed because another file of
 *       the channel is on its way;
 *   C2  a photo is looked up once per contact at a time, for as many contacts
 *       as write, and a lookup nothing will finish makes way for that contact's
 *       next one alone;
 *   C3  the operations that change a bot are still one at a time per
 *       integration, and a second run of 401 changes nothing.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('several customer files at once on one channel (migration 401)', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  const owner = randomUUID();
  const ws = randomUUID();
  let integration = '';
  let config: ReturnType<typeof import('../../../server/config.js')['loadConfig']>;
  let media: typeof import('../../../server/services/channels/telegram/mediaIngest.js');
  let avatars: typeof import('../../../server/services/channels/telegram/avatarSync.js');
  let operations: typeof import('../../../server/services/channels/operations.js');

  const photo = (fileId: string) => media.requestTelegramMediaFetch(config, {
    provider: 'telegram',
    workspaceId: ws,
    integrationId: integration,
    conversationId: randomUUID(),
    messageId: randomUUID(),
    attachments: [{ fileId, kind: 'photo' }],
  });
  const contact = async (): Promise<string> => String((await q(
    `INSERT INTO public.contacts (workspace_id, name) VALUES ($1, 'Customer') RETURNING id`, [ws],
  ))[0].id);
  const open = (operation: string) => q(
    `SELECT o.request, j.status AS job FROM public.channel_provider_operations o
       LEFT JOIN public.channel_jobs j ON j.payload->>'operation_id' = o.id::text
      WHERE o.integration_id = $1 AND o.operation = $2 AND o.status = 'pending' ORDER BY o.created_at`,
    [integration, operation],
  );

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `file_fetches_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `p-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    const [installation] = await q(`INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id) VALUES ($1, 'telegram') RETURNING id`, [ws]);
    const [row] = await q(`INSERT INTO public.channel_integrations (workspace_id, installation_id, provider, public_integration_id, status)
                           VALUES ($1, $2, 'telegram', $3, 'connected') RETURNING id`, [ws, installation.id, randomUUID()]);
    integration = String(row.id);

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig();
    media = await import('../../../server/services/channels/telegram/mediaIngest.js');
    avatars = await import('../../../server/services/channels/telegram/avatarSync.js');
    operations = await import('../../../server/services/channels/operations.js');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    await q(`DELETE FROM public.channel_jobs WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.channel_provider_operations WHERE workspace_id = $1`, [ws]);
  });

  it('C1: every photo sent at once is fetched', async () => {
    const results = await Promise.all(['one', 'two', 'three', 'four'].map(photo));
    expect(results.map((result) => result.outcomes)).toEqual(
      ['one', 'two', 'three', 'four'].map((fileId) => [{ fileId, kind: 'photo', status: 'pending' }]),
    );
    const queued = await open('media_fetch');
    expect(queued.map((row) => (row.request as { attachments: Row[] }).attachments[0].file_id).sort())
      .toEqual(['four', 'one', 'three', 'two']);
    expect(queued.map((row) => row.job)).toEqual(['pending', 'pending', 'pending', 'pending']);
  });

  it('C2: a contact is looked up once at a time, and each contact is', async () => {
    const [first, second] = [await contact(), await contact()];
    for (const contactId of [first, first, second, first]) {
      await avatars.syncTelegramContactAvatar(config, {
        provider: 'telegram', workspaceId: ws, integrationId: integration, contactId, telegramUserId: '42',
      });
    }
    expect((await open('avatar_fetch')).map((row) => (row.request as Row).contact_id)).toEqual([first, second]);

    // The first one's job ended without a word of it, a while ago.
    await q(`UPDATE public.channel_provider_operations SET created_at = now() - interval '1 hour' WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.channel_jobs WHERE payload->>'operation_id' = (SELECT id::text FROM public.channel_provider_operations WHERE request->>'contact_id' = $1)`, [first]);
    for (const contactId of [first, second]) {
      await avatars.syncTelegramContactAvatar(config, {
        provider: 'telegram', workspaceId: ws, integrationId: integration, contactId, telegramUserId: '42',
      });
    }
    expect((await open('avatar_fetch')).map((row) => [(row.request as Row).contact_id, row.job])).toEqual([[second, 'pending'], [first, 'pending']]);
  });

  it('C3: a bot is changed by one operation at a time, also after a second run', async () => {
    const connect = () => operations.requestProviderOperation(config, {
      provider: 'telegram', operation: 'connect', workspaceId: ws, integrationId: integration, installationId: null,
    });
    await applyMigrationSql(chain.db, readFileSync(resolve(process.cwd(), 'database/migrations/401_channel_file_fetches_in_parallel.sql'), 'utf8'));
    await connect();
    await expect(connect()).rejects.toBeInstanceOf(operations.InFlightOperationError);
    // A file is fetched meanwhile, and a bot may be changed while one is.
    expect((await photo('five')).outcomes[0].status).toBe('pending');
    expect(await q(`SELECT indexname FROM pg_indexes WHERE tablename = 'channel_provider_operations' AND indexdef LIKE '%UNIQUE%' AND indexname LIKE '%inflight%' ORDER BY 1`))
      .toEqual([
        { indexname: 'channel_provider_operations_avatar_inflight_uq' },
        { indexname: 'channel_provider_operations_change_inflight_uq' },
      ]);
  });
});
