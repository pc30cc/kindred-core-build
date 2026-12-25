// @vitest-environment node
/**
 * 313 — which contact a signed-in WHMCS customer gets
 * (server/services/commerce/whmcs/contact.ts), over the real data layer on a
 * database built by the whole chain, with its real unique indexes:
 *
 *   · the WHMCS user id finds the customer on any device, through the index
 *     of 313;
 *   · an address WHMCS has not confirmed never selects the contact that holds
 *     it: that contact, its name, phone and conversation stay as they were;
 *   · a confirmed address does, and an earlier claim on it gives way.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
const EMAIL = 'sara@example.com';

suite('313 — the contact of a signed-in WHMCS customer (real PostgreSQL, the whole chain)', () => {
  let chain: FullChainDatabase;
  let sb: SupabaseClient;
  let sync: typeof import('../../../server/services/commerce/whmcs/contact.js')['syncWhmcsContact'];
  let continuable: typeof import('../../../server/services/widget/identityMerge.js')['findContinuableConversation'];
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const owner = randomUUID();
  const ws = randomUUID();
  const installation = randomUUID();

  const contact = (id: unknown) => one(`SELECT * FROM public.contacts WHERE id = $1`, [id]);
  const visitor = async () => {
    const visitorId = randomUUID();
    await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id) VALUES ($1, $2)`, [ws, visitorId]);
    return visitorId;
  };
  const linked = async (visitorId: string) =>
    (await one(`SELECT contact_id FROM public.visitor_sessions WHERE workspace_id = $1 AND visitor_id = $2`, [ws, visitorId])).contact_id;
  const signIn = async (visitorId: string, over: Partial<Parameters<typeof sync>[1]> = {}) => {
    const result = await sync(sb, { workspaceId: ws, visitorId, installationId: installation, userId: '7', name: 'Sara', email: EMAIL, ...over });
    expect(await linked(visitorId)).toBe(result?.contactId);
    return result!;
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `whmcs_contact_313_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    const config = (await import('../../../server/config.js')).loadConfig();
    sb = (await import('../../../server/supabase.js')).getServiceClient(config) as unknown as SupabaseClient;
    sync = (await import('../../../server/services/commerce/whmcs/contact.js')).syncWhmcsContact;
    continuable = (await import('../../../server/services/widget/identityMerge.js')).findContinuableConversation;
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    await q(`DELETE FROM public.conversations WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.visitor_sessions WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.contacts WHERE workspace_id = $1`, [ws]);
  });

  /** A person the team knows by this address, with a phone and an open conversation. */
  async function known(): Promise<{ id: string; conversation: string }> {
    const id = String((await one(
      `INSERT INTO public.contacts (workspace_id, name, email, phone) VALUES ($1, 'Known Person', $2, '+15550001111') RETURNING id`, [ws, EMAIL])).id);
    const conversation = String((await one(
      `INSERT INTO public.conversations (workspace_id, contact_id, status, metadata)
       VALUES ($1, $2, 'open', '{"visitor_id": "another-visitor"}') RETURNING id`, [ws, id])).id);
    return { id, conversation };
  }

  it('an unconfirmed address leaves the contact that holds it, and its conversation, alone', async () => {
    const { id, conversation } = await known();
    const before = await contact(id);
    const device = await visitor();
    const { contactId } = await signIn(device);
    expect(contactId).not.toBe(id);
    expect(await contact(id)).toEqual(before);
    expect(await contact(contactId)).toMatchObject({ name: 'Sara', email: null, phone: null, metadata: { whmcs_user_id: '7', unverified_email: EMAIL } });
    expect((await continuable(sb, ws, device, contactId))?.id).not.toBe(conversation);
    // The next page changes nothing.
    expect(await signIn(device)).toMatchObject({ contactId, changed: false });
  });

  it('a confirmed address joins the contact that holds it', async () => {
    const { id, conversation } = await known();
    const device = await visitor();
    expect((await signIn(device, { emailVerified: true })).contactId).toBe(id);
    expect(await contact(id)).toMatchObject({ name: 'Sara', email: EMAIL, phone: '+15550001111', metadata: { whmcs_user_id: '7' } });
    expect((await continuable(sb, ws, device, id))?.id).toBe(conversation);
  });

  it('the user id finds the customer on another device, and only for its own installation', async () => {
    const { contactId } = await signIn(await visitor());
    expect((await signIn(await visitor())).contactId).toBe(contactId);
    expect((await signIn(await visitor(), { userId: '8', email: 'other@example.com' })).contactId).not.toBe(contactId);
    expect((await signIn(await visitor(), { installationId: randomUUID() })).contactId).not.toBe(contactId);
  });

  it('a claim gives way to the user who confirmed the address, who is recognised', async () => {
    const claiming = (await signIn(await visitor(), { userId: '99', name: 'Somebody Else' })).contactId;
    expect(await contact(claiming)).toMatchObject({ email: EMAIL });
    const { contactId } = await signIn(await visitor(), { emailVerified: true });
    expect(contactId).not.toBe(claiming);
    expect(await contact(contactId)).toMatchObject({ name: 'Sara', email: EMAIL });
    expect(await contact(claiming)).toMatchObject({ name: 'Somebody Else', email: null, metadata: { unverified_email: EMAIL } });
  });

  it('an unconfirmed address the team took off the contact does not come back with the next page', async () => {
    const { metadataWithoutRemoved } = await import('../../../server/services/widget/claimedIdentity.js');
    const device = await visitor();
    const { contactId } = await signIn(device);
    const row = await contact(contactId) as { email: string; metadata: Row };
    await q(`UPDATE public.contacts SET email = NULL, metadata = $2::jsonb WHERE id = $1`, [contactId, JSON.stringify(metadataWithoutRemoved(row, row.metadata, 'email'))]);
    expect(await signIn(device)).toMatchObject({ contactId, changed: false });
    expect(JSON.stringify(await contact(contactId))).not.toContain(EMAIL);
    // The address the customer has now is news.
    await signIn(device, { email: 'new@example.com' });
    expect(await contact(contactId)).toMatchObject({ email: 'new@example.com' });
  });

  it('two first pages at once end on the same address without an error', async () => {
    const [a, b] = [await visitor(), await visitor()];
    await Promise.all([signIn(a), signIn(b)]);
    expect(await q(`SELECT id FROM public.contacts WHERE workspace_id = $1 AND email = $2`, [ws, EMAIL])).toHaveLength(1);
  });

  it('reads the user id through the index, and the migration may run again', async () => {
    await q(readFileSync(resolve(process.cwd(), 'database/migrations/313_contacts_whmcs_user_index.sql'), 'utf8'));
    await q(
      `INSERT INTO public.contacts (workspace_id, name, metadata)
       SELECT $1, 'Contact ' || g, CASE WHEN g % 10 = 0 THEN jsonb_build_object('whmcs_installation_id', $2::text, 'whmcs_user_id', g::text) ELSE '{}'::jsonb END
         FROM generate_series(1, 3000) g`, [ws, installation]);
    await q('ANALYZE public.contacts');
    const plan = await q(
      `EXPLAIN SELECT id, name, email, metadata FROM public.contacts
        WHERE workspace_id = '${ws}' AND metadata->>'whmcs_installation_id' = '${installation}' AND metadata->>'whmcs_user_id' = '500'
        ORDER BY created_at LIMIT 1`);
    expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain('contacts_whmcs_user_idx');
  });
});
