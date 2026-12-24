// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the database double and Meta's webhook bodies are intentionally untyped. */
/**
 * What /ingest takes from a Meta webhook body.
 *
 * A Meta app has one callback URL, so every WhatsApp number (or Instagram
 * account) subscribed to it posts to the URL of the one connected here. Only
 * what is addressed to the connected one belongs to this channel.
 *
 * Delivery receipts: a body's receipts are looked up together, only among
 * this workspace's messages, and one the database did not take makes Meta
 * send the body again instead of being lost.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, INTEGRATION_ID, WORKSPACE_ID, startCore, type RunningCore } from './coreWorkerHarness.js';
import { FakeChannelsDb } from './fakeChannelsDb.js';

const db = new FakeChannelsDb();
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => db.client(),
  getAnonClient: () => db.client(),
}));
vi.mock('../../../server/services/billing/planStops.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isProviderStopped: async () => false,
}));
const realtime = vi.hoisted(() => ({ events: [] as any[] }));
vi.mock('../../../server/services/realtime/publish.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  publishOperatorEvent: async (_config: unknown, event: unknown) => { realtime.events.push(event); },
}));

const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { INTERNAL_SECRET_HEADER } = await import('../../../server/lib/internalAuth.js');

const PUBLIC_ID = 'pub_0123456789';
const NUMBER = '106540352242922';
const IG_ACCOUNT = '17841405822304915';

let core: RunningCore;
beforeAll(async () => {
  vi.stubEnv('META_APP_SECRET', '');
  core = await startCore(internalChannelsRouter);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await core.close();
});
beforeEach(() => {
  db.reset();
  realtime.events = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

function connected(provider: string, externalAccountId: string | null) {
  return db.newIntegration({
    id: INTEGRATION_ID, workspace_id: WORKSPACE_ID, installation_id: 'inst-1', public_integration_id: PUBLIC_ID,
    provider, status: 'connected', external_account_id: externalAccountId,
  });
}
async function ingest(provider: string, update: unknown): Promise<number> {
  const response = await fetch(`${core.url}/internal/channels/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [INTERNAL_SECRET_HEADER]: CORE_SECRET },
    body: JSON.stringify({ provider, public_integration_id: PUBLIC_ID, update }),
  });
  return response.status;
}
const queuedTexts = () => db.jobs.map((job) => job.payload.update.message.text);

const change = (phoneNumberId: string | null, value: Record<string, unknown>) => ({
  field: 'messages',
  value: { messaging_product: 'whatsapp', ...(phoneNumberId ? { metadata: { phone_number_id: phoneNumberId } } : {}), ...value },
});
const whatsapp = (...changes: unknown[]) => ({ object: 'whatsapp_business_account', entry: [{ id: '1', changes }] });
const text = (body: string) => ({ messages: [{ from: '15550001111', id: `wamid.${body}`, timestamp: '1700000000', type: 'text', text: { body } }] });
const receipts = (...list: Array<[string, string]>) => ({
  statuses: list.map(([id, status]) => ({ id, status, timestamp: '1700000000', recipient_id: '15550001111' })),
});

describe('a message addressed to another number of the same Meta app', () => {
  it('WhatsApp: only what the connected number got is taken in', async () => {
    connected('whatsapp', NUMBER);
    db.messages.push(sentMessage('m-1', 'wamid.A'));
    expect(await ingest('whatsapp', whatsapp(
      change('999999999999999', text('for the other number')),
      change(NUMBER, text('for us')),
      change('999999999999999', receipts(['wamid.A', 'failed'])),
    ))).toBe(202);
    expect(queuedTexts()).toEqual(['for us']);
    expect(db.messages[0].metadata.channel_delivery).toBe('sent');
  });

  it('WhatsApp: a body that names no number, or a channel that knows none, is taken in as before', async () => {
    connected('whatsapp', NUMBER);
    await ingest('whatsapp', whatsapp(change(null, text('no number named'))));
    db.integration(INTEGRATION_ID)!.external_account_id = null;
    await ingest('whatsapp', whatsapp(change('999999999999999', text('no number stored'))));
    expect(queuedTexts()).toEqual(['no number named', 'no number stored']);
  });

  const instagram = (entryId: string, body: string) => ({
    object: 'instagram',
    entry: [{ id: entryId, messaging: [{ sender: { id: '777' }, recipient: { id: entryId }, timestamp: 1700000000000, message: { mid: `m_${body}`, text: body } }] }],
  });

  it('Instagram: only what the connected account got is taken in', async () => {
    connected('instagram', IG_ACCOUNT);
    await ingest('instagram', instagram('17841400000000001', 'for the other account'));
    await ingest('instagram', instagram(IG_ACCOUNT, 'for us'));
    expect(queuedTexts()).toEqual(['for us']);
  });

  it('Instagram: an id stored rounded, or of another kind (a Page), still takes its messages in', async () => {
    connected('instagram', String(Number(IG_ACCOUNT)));
    await ingest('instagram', instagram(IG_ACCOUNT, 'rounded'));
    db.integration(INTEGRATION_ID)!.external_account_id = '104871234567890';
    await ingest('instagram', instagram(IG_ACCOUNT, 'a Page id'));
    expect(queuedTexts()).toEqual(['rounded', 'a Page id']);
  });
});

function sentMessage(id: string, wamid: string, workspaceId = WORKSPACE_ID) {
  return {
    id, conversation_id: `c-${id}`, conversations: { workspace_id: workspaceId },
    metadata: { channel_message_id: wamid, channel_delivery: 'sent', source: 'panel' },
  };
}
const deliveries = () => Object.fromEntries(db.messages.map((message) => [message.id, message.metadata.channel_delivery]));

describe('the receipts of a WhatsApp body', () => {
  beforeEach(() => { connected('whatsapp', NUMBER); });

  it('several receipts of one message are applied in order', async () => {
    db.messages.push(sentMessage('m-1', 'wamid.A'), sentMessage('m-2', 'wamid.B'));
    await ingest('whatsapp', whatsapp(change(NUMBER, receipts(
      ['wamid.A', 'delivered'], ['wamid.B', 'failed'], ['wamid.A', 'read'], ['wamid.A', 'delivered'], ['wamid.B', 'read'],
    ))));
    expect(deliveries()).toEqual({ 'm-1': 'read', 'm-2': 'failed' });
    expect(db.messages[0].metadata.source).toBe('panel');
    expect(realtime.events).toEqual([expect.objectContaining({ message_id: 'm-2', reason: 'outbound_delivery_failed' })]);
  });

  it('another workspace\'s message is never touched', async () => {
    db.messages.push(sentMessage('m-1', 'wamid.A', 'another-workspace'), sentMessage('m-2', 'wamid.A'));
    await ingest('whatsapp', whatsapp(change(NUMBER, receipts(['wamid.A', 'delivered']))));
    expect(deliveries()).toEqual({ 'm-1': 'sent', 'm-2': 'delivered' });
  });

  it('are looked up together, not one read each', async () => {
    for (let i = 0; i < 100; i += 1) db.messages.push(sentMessage(`m-${i}`, `wamid.${i}`));
    await ingest('whatsapp', whatsapp(change(NUMBER, receipts(...db.messages.map((_, i): [string, string] => [`wamid.${i}`, 'delivered'])))));
    expect(new Set(Object.values(deliveries()))).toEqual(new Set(['delivered']));
    expect(db.reads.conversation_messages).toBeLessThanOrEqual(2);
  });

  it('a body with more receipts than Meta sends in one is read up to that many', async () => {
    db.messages.push(sentMessage('m-1', 'wamid.0'), sentMessage('m-2', 'wamid.1500'));
    const many = Array.from({ length: 5000 }, (_, i): [string, string] => [`wamid.${i}`, 'delivered']);
    expect(await ingest('whatsapp', whatsapp(change(NUMBER, receipts(...many))))).toBe(202);
    expect(deliveries()).toEqual({ 'm-1': 'delivered', 'm-2': 'sent' });
    expect(db.reads.conversation_messages).toBeLessThanOrEqual(20);
  });

  it.each(['read', 'write'])('a receipt whose %s fails makes Meta send the body again; the rest of it is kept', async (which) => {
    db.messages.push(sentMessage('m-1', 'wamid.A'), sentMessage('m-2', 'wamid.B'));
    const body = whatsapp(change(NUMBER, { ...text('a customer question'), ...receipts(['wamid.A', 'failed'], ['wamid.B', 'delivered']) }));
    if (which === 'read') db.failNextSelect = 'conversation_messages';
    else db.failNextUpdate = 'conversation_messages';
    expect(await ingest('whatsapp', body)).toBe(500);
    expect(queuedTexts()).toEqual(['a customer question']);
    if (which === 'write') expect(deliveries()).toEqual({ 'm-1': 'sent', 'm-2': 'delivered' });

    // Meta's second delivery of the same body.
    expect(await ingest('whatsapp', body)).toBe(202);
    expect(deliveries()).toEqual({ 'm-1': 'failed', 'm-2': 'delivered' });
  });
});
