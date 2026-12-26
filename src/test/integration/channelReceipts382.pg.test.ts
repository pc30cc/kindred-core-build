// @vitest-environment node
/**
 * Migration 382 and the receipts that read by it, on a real database built by
 * the whole chain, through the server's own data layer:
 *   · a receipt finds its message by the provider's id through the index, not
 *     by reading every workspace's messages;
 *   · only this workspace's message is changed;
 *   · receipts of one message in one body are applied in order;
 *   · the file runs twice without a change.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import type { ServerConfig } from '../../../server/config.js';
import type { WhatsAppDeliveryStatus } from '../../../server/services/channels/whatsapp/deliveryStatus.js';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const INDEX = 'conversation_messages_channel_message_id_idx';

vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishOperatorEvent: async () => undefined,
}));

suite('WhatsApp receipts and their index (382)', () => {
  let chain: FullChainDatabase;
  let config: ServerConfig;
  let apply: (statuses: WhatsAppDeliveryStatus[], workspaceId?: string) => Promise<string[]>;
  const q = async (sql: string, params: unknown[] = []) => (await chain.db.query(sql, params)).rows as Array<Record<string, unknown>>;

  const owner = randomUUID();
  const ws = randomUUID();
  const otherWs = randomUUID();
  const conversation = { [ws]: randomUUID(), [otherWs]: randomUUID() };

  const sent = async (workspaceId: string, wamid: string): Promise<string> => {
    const [row] = await q(
      `INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata)
       VALUES ($1, 'agent', 'reply', jsonb_build_object('channel_message_id', $2::text, 'channel_delivery', 'sent')) RETURNING id`,
      [conversation[workspaceId], wamid],
    );
    return String(row.id);
  };
  const delivery = async (id: string) =>
    (await q(`SELECT metadata->>'channel_delivery' AS state FROM public.conversation_messages WHERE id = $1`, [id]))[0].state;
  const receipt = (providerMessageId: string, status: WhatsAppDeliveryStatus['status']): WhatsAppDeliveryStatus => ({
    providerMessageId, status, occurredAt: null, errorCode: status === 'failed' ? '131047' : null, recipientId: null,
  });

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `channel_receipts_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `p-${owner.slice(0, 8)}@test.local`]);
    for (const id of [ws, otherWs]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
      await q(`INSERT INTO public.conversations (id, workspace_id, status) VALUES ($1, $2, 'open')`, [conversation[id], id]);
    }
    // Autovacuum, woken by the rows below, summarizes the table's BRIN index
    // (222) and counts that as one whole read of the table (seq_scan).
    await q('ALTER TABLE public.conversation_messages SET (autovacuum_enabled = false)');
    // Messages without a provider's id (a widget chat's), and many sent ones.
    await q(
      `INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata)
       SELECT $1, 'contact', 'm', CASE WHEN g % 4 = 0 THEN jsonb_build_object('channel_message_id', 'wamid.bulk.' || g) ELSE '{}'::jsonb END
         FROM generate_series(1, 20000) g`,
      [conversation[otherWs]],
    );
    await q('ANALYZE public.conversation_messages');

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
    const { applyProviderDeliveryStatuses } = await import('../../../server/services/channels/deliveryStatus.js');
    apply = (statuses, workspaceId = ws) =>
      applyProviderDeliveryStatuses(config, { provider: 'whatsapp', workspaceId, integrationId: randomUUID(), statuses });
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('the lookup reads by the index', async () => {
    const plan = await q(
      `EXPLAIN (FORMAT TEXT) SELECT m.id, m.metadata, c.workspace_id FROM public.conversation_messages m
         JOIN public.conversations c ON c.id = m.conversation_id
        WHERE m.metadata->>'channel_message_id' = ANY ('{wamid.bulk.4,wamid.bulk.8}'::text[]) AND c.workspace_id = '${ws}'`,
    );
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');
    expect(text).toContain(INDEX);
    expect(text).not.toMatch(/Seq Scan on conversation_messages/);
  });

  it('the server\'s own reads use it too', async () => {
    const scans = async () => {
      await q('SELECT pg_stat_force_next_flush()');
      await q('SELECT pg_stat_clear_snapshot()');
      const [row] = await q(
        `SELECT (SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname = $1)::int AS by_index,
                (SELECT seq_scan FROM pg_stat_user_tables WHERE relname = 'conversation_messages')::int AS whole`, [INDEX]);
      return row as { by_index: number; whole: number };
    };
    const before = await scans();
    await apply([receipt('wamid.nobody', 'delivered'), receipt('wamid.bulk.4', 'delivered')]);
    await vi.waitFor(async () => expect((await scans()).by_index).toBeGreaterThan(before.by_index), { timeout: 20_000, interval: 500 });
    expect((await scans()).whole).toBe(before.whole);
  }, 30_000);

  it('applies a body\'s receipts in order, to this workspace\'s messages only', async () => {
    const [a, b, theirs] = [await sent(ws, 'wamid.HBgLA=='), await sent(ws, 'wamid.HBg/L+C='), await sent(otherWs, 'wamid.HBgLB==')];
    const outcomes = await apply([
      receipt('wamid.HBgLA==', 'delivered'), receipt('wamid.HBg/L+C=', 'failed'), receipt('wamid.HBgLB==', 'failed'),
      receipt('wamid.HBgLA==', 'read'), receipt('wamid.HBgLA==', 'delivered'),
      // Not an id of any provider: it names no message, and spoils nothing.
      receipt('x","y),(z', 'delivered'),
    ]);
    expect(outcomes).toEqual(['applied', 'terminal_failure', 'unknown_message', 'applied', 'ignored_out_of_order', 'unknown_message']);
    expect([await delivery(a), await delivery(b), await delivery(theirs)]).toEqual(['read', 'failed', 'sent']);
    expect(await apply([receipt('wamid.HBgLB==', 'delivered')], otherWs)).toEqual(['applied']);
  });

  it('runs again without a change', async () => {
    const definition = () => q(`SELECT indexdef FROM pg_indexes WHERE indexname = $1`, [INDEX]);
    const before = await definition();
    expect(before).toHaveLength(1);
    await chain.db.query(readFileSync(resolve(process.cwd(), 'database/migrations/382_channel_message_id_idx.sql'), 'utf8'));
    expect(await definition()).toEqual(before);
  });
});
