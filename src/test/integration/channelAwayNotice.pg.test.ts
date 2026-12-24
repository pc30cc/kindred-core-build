// @vitest-environment node
/**
 * A customer writes to a bot channel while nobody of the team is there, on a
 * real database built by the whole chain and through Core's own code:
 *
 *   A1  the away screen is queued for the chat, once per window, however many
 *       messages arrive, and only for the workspace's own conversation;
 *   A2  the claim changes nothing else on the conversation, and two paths at
 *       once (the message and the hand-over) send one screen;
 *   A3  the chat still waits for the team: the routing ticker's list has it;
 *   A4  a screen that could not be queued leaves the window open.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async () => ({ ok: true }),
  publishOperatorEvent: async () => undefined,
}));
vi.mock('../../../server/services/push/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/push/index.js')>()),
  notifyInboundMessage: async () => undefined,
  notifyHandoff: async () => undefined,
  notifyAssignment: async () => undefined,
}));
vi.mock('../../../server/services/plugins/secrets.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/plugins/secrets.js')>()),
  hasPluginSecret: async () => true,
}));

suite('nobody is there when a customer writes to a bot', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  const owner = randomUUID();
  const ws = randomUUID();
  let integration = '';
  let config: ReturnType<typeof import('../../../server/config.js')['loadConfig']>;
  let inbound: typeof import('../../../server/services/channels/inboundProcessing.js');
  let away: typeof import('../../../server/services/channels/telegram/offlineDelivery.js');

  let event = 0;
  const writes = (chat: string, text = 'سلام، سفارش من کجاست؟') => inbound.processInboundMessage(config, {
    provider: 'telegram',
    workspaceId: ws,
    integrationId: integration,
    providerEventId: String(++event),
    externalChatId: chat,
    externalUserId: chat,
    senderName: 'Customer',
    senderUsername: null,
    senderLanguage: 'en',
    text,
    attachments: [],
  } as never);
  const screens = () => q(
    `SELECT payload->'actions'->0->>'chat_id' AS chat, payload->'actions'->0->>'text' AS text
       FROM public.channel_jobs WHERE workspace_id = $1 AND job_type = 'provider_outbound_action'`,
    [ws],
  );
  const conversation = async (id: unknown) => (await q(
    `SELECT metadata, assigned_to FROM public.conversations WHERE id = $1`, [id],
  ))[0] as { metadata: Row; assigned_to: string | null };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `away_notice_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `p-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    // The one person of the team is away from the desk.
    await q(`INSERT INTO public.user_availability_prefs (user_id, workspace_id, manual_away) VALUES ($1, NULL, true)`, [owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled, assignment_mode) VALUES ($1, true, 'auto')`, [ws]);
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
    config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    inbound = await import('../../../server/services/channels/inboundProcessing.js');
    away = await import('../../../server/services/channels/telegram/offlineDelivery.js');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    await q(`DELETE FROM public.conversations WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.channel_jobs WHERE workspace_id = $1`, [ws]);
  });

  it('A1, A3: the customer reads it once, and the chat waits for the team', async () => {
    const first = await writes('4242');
    expect(first.status).toBe('processed');
    expect(await screens()).toEqual([{ chat: '4242', text: expect.stringMatching(/\S/) }]);
    // Routing runs on its own, after the message is stored.
    await vi.waitFor(async () => {
      expect(await q(`SELECT conversation_id FROM public.chat_routing_state WHERE conversation_id = $1 AND waiting_since IS NOT NULL`, [first.conversationId]))
        .toHaveLength(1);
    }, { timeout: 10_000, interval: 100 });
    await vi.waitFor(async () => {
      expect((await conversation(first.conversationId)).metadata.routing_outcome).toBe('no_eligible_agent');
    }, { timeout: 10_000, interval: 100 });

    await writes('4242', 'Anyone?');
    expect(await screens()).toHaveLength(1);
    // Another customer gets their own.
    await writes('5151');
    expect((await screens()).map((s) => s.chat).sort()).toEqual(['4242', '5151']);
  }, 30_000);

  it('A2: the claim keeps what else is on the conversation, and one of two paths sends', async () => {
    const id = randomUUID();
    const metadata = {
      channel: 'telegram', channel_chat_id: '4242', channel_integration_id: integration,
      note: 'یک "یادداشت", (با ویرگول)', nested: { list: [1, 2.5, null], at: '2026-01-01T00:00:00Z' }, department_id: null,
    };
    await q(`INSERT INTO public.conversations (id, workspace_id, status, metadata) VALUES ($1, $2, 'open', $3::jsonb)`, [id, ws, JSON.stringify(metadata)]);
    const ask = (workspaceId = ws) => away.maybeQueueTelegramOfflineScreen(config, {
      workspaceId, conversationId: id, provider: 'telegram', locale: 'en', fallbackLocale: 'en', requireUnreachable: false,
    });
    expect(await ask(randomUUID())).toBe(false);
    expect(await Promise.all([ask(), ask(), ask()])).toEqual([true, true, true]);
    expect(await screens()).toHaveLength(1);
    const saved = (await conversation(id)).metadata;
    expect(saved).toMatchObject(metadata);
    expect(Date.now() - Date.parse(String(saved.telegram_offline_notice_at))).toBeLessThan(60_000);

    // The window is over: the next message gets it again.
    await q(`UPDATE public.conversations SET metadata = metadata || jsonb_build_object('telegram_offline_notice_at', now() - interval '11 minutes') WHERE id = $1`, [id]);
    expect(await ask()).toBe(true);
    expect(await screens()).toHaveLength(2);
  });

  it('A4: a chat that has no address, or a queue that refused it, keeps the window open', async () => {
    const id = randomUUID();
    await q(`INSERT INTO public.conversations (id, workspace_id, status, metadata) VALUES ($1, $2, 'open', '{"channel":"telegram"}')`, [id, ws]);
    const ask = () => away.maybeQueueTelegramOfflineScreen(config, {
      workspaceId: ws, conversationId: id, provider: 'telegram', locale: 'en', fallbackLocale: 'en', requireUnreachable: false,
    });
    expect(await ask()).toBe(false);
    await q(`UPDATE public.conversations SET metadata = metadata || '{"channel_chat_id":"77"}' WHERE id = $1`, [id]);

    await q(`ALTER TABLE public.channel_jobs ADD CONSTRAINT refused_for_this_test CHECK (job_type <> 'provider_outbound_action') NOT VALID`);
    try {
      expect(await ask()).toBe(false);
    } finally {
      await q(`ALTER TABLE public.channel_jobs DROP CONSTRAINT refused_for_this_test`);
    }
    expect((await conversation(id)).metadata).toMatchObject({ channel: 'telegram', channel_chat_id: '77' });
    expect(await ask()).toBe(true);
    expect((await screens()).map((s) => s.chat)).toEqual(['77']);
  });
});
