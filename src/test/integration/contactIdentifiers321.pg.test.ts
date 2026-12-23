// @vitest-environment node
/**
 * 321 — a contact is found by its address however it was typed, and a claimed
 * address stays marked as one, on a real database built by the whole chain.
 *
 *   · contact_identifier_holders() answers what the two unique indexes on
 *     contacts compare: an e-mail in any case or with spaces around it, a
 *     phone with any separators; one workspace only; EXECUTE for service_role
 *     only.
 *   · a store sign-in, a WHMCS sign-in and a pre-chat run through the real
 *     services over the real data layer: a customer whose contact was
 *     imported as 'Sara@Example.com' is that contact once the store or WHMCS
 *     has confirmed the address (before, the insert was refused by the index
 *     and the sign-in failed); a profile's address it has not confirmed, and
 *     its phone, are noted on the customer's own contact.
 *   · a store customer is found by the store's customer id: through the same
 *     metadata index, or through their earlier links.
 *   · a metadata write that does not name the claim marker keeps it while the
 *     column is unchanged; an explicit null clears it.
 *   · 321b: a contact looked up by an id in its metadata (a visitor's, a
 *     messenger account's) is found through contacts_metadata_lookup_idx.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../../../server/config';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

vi.mock('../../../server/services/geo/index.js', () => ({
  resolveVisitorGeo: async () => ({ country: null, country_code: null, region: null, city: null, source: 'none' }),
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
const FN = 'public.contact_identifier_holders(uuid, text, text)';

suite('321 — contacts are found by the address the unique indexes compare (real PostgreSQL, the whole chain)', () => {
  let chain: FullChainDatabase;
  let sb: SupabaseClient;
  let config: ServerConfig;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const owner = randomUUID();
  const ws = randomUUID();
  const other = randomUUID();

  const contact = async (f: { email?: string; phone?: string; name?: string; metadata?: Row; workspace?: string }) => String((await one(
    `INSERT INTO public.contacts (workspace_id, name, email, phone, metadata) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [f.workspace ?? ws, f.name ?? null, f.email ?? null, f.phone ?? null, f.metadata ?? {}],
  )).id);
  const session = async (visitorId: string) => {
    await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id) VALUES ($1, $2)`, [ws, visitorId]);
  };
  const linked = async (visitorId: string) => (await one(
    `SELECT contact_id FROM public.visitor_sessions WHERE workspace_id = $1 AND visitor_id = $2`, [ws, visitorId])).contact_id;
  const read = (id: string) => one(`SELECT * FROM public.contacts WHERE id = $1`, [id]);
  const holders = (email: string | null, phone: string | null, workspace = ws) => q(
    `SELECT matched, id FROM public.contact_identifier_holders($1, $2, $3)`, [workspace, email, phone]);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `contact_identifiers_321_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    for (const id of [ws, other]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    }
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
    sb = (await import('../../../server/supabase.js')).getServiceClient(config) as unknown as SupabaseClient;
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    await q(`DELETE FROM public.visitor_sessions WHERE workspace_id IN ($1, $2)`, [ws, other]);
    await q(`DELETE FROM public.contacts WHERE workspace_id IN ($1, $2)`, [ws, other]);
  });

  it('finds the holder of an e-mail and of a phone in any spelling, in its own workspace only', async () => {
    const byEmail = await contact({ email: ' Sara@Example.com ' });
    const byPhone = await contact({ phone: '+98 (912) 345-6789' });
    await contact({ email: 'sara@example.com', phone: '+989123456789', workspace: other });
    await contact({ email: '', phone: '--' });

    expect(await holders('sara@example.com', '+989123456789')).toEqual([{ matched: 'email', id: byEmail }, { matched: 'phone', id: byPhone }]);
    expect(await holders('SARA@example.com', null)).toEqual([{ matched: 'email', id: byEmail }]);
    expect(await holders(null, '+98 912 345 6789')).toEqual([{ matched: 'phone', id: byPhone }]);
    // Nothing given, or nothing left of it, finds nobody.
    expect(await holders(null, null)).toEqual([]);
    expect(await holders('  ', ' - ')).toEqual([]);
    expect(await holders('nobody@example.com', '+1')).toEqual([]);
  });

  it('is the backend\'s only, and the migration can run again', async () => {
    for (const role of ['anon', 'authenticated']) {
      expect((await one(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, FN])).ok, role).toBe(false);
    }
    expect((await one(`SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS ok`, [FN])).ok).toBe(true);
    const id = await contact({ email: 'kept@example.com', metadata: { unverified_email: 'kept@example.com' } });
    const before = await read(id);
    await chain.db.query(readFileSync(resolve(process.cwd(), 'database/migrations/321_contact_identifier_holders.sql'), 'utf8'));
    expect(await read(id)).toEqual(before);
    expect((await one(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'trg_contacts_keep_claim_marker'`)).n).toBe(1);
  });

  /** A verified store sign-in of customer `customerId` on the connection this test made. */
  const connection = randomUUID();
  const installation = randomUUID();
  const KEY = `store_customer:${installation}`;
  async function storeSignIn(visitorId: string, customerId: string, profile: Row, linkedCustomerId: string | null = null): Promise<void> {
    const { syncStoreContact } = await import('../../../server/services/commerce/storeContact.js');
    await syncStoreContact(config, sb, ws, visitorId, profile, {
      connectionId: connection, installationId: installation, customerId, linkedCustomerId, freshVisitorOnSwitch: false,
    });
  }
  const contactsNow = async () => JSON.stringify([
    await q(`SELECT * FROM public.contacts WHERE workspace_id = $1 ORDER BY id`, [ws]),
    await q(`SELECT count(*) FROM public.identity_merges WHERE workspace_id = $1`, [ws]),
  ]);

  it('a store sign-in joins the contact the team imported by an e-mail the store confirmed; otherwise the profile is noted', async () => {
    const byEmail = await contact({ name: 'Sara', email: 'Sara@Example.com' });
    const byPhone = await contact({ name: 'Reza', phone: '0912 345 6789' });
    await session('v-email');
    await session('v-phone');
    await storeSignIn('v-email', '1', { name: 'Sara', email: 'sara@example.com' });
    await storeSignIn('v-phone', '2', { name: 'Reza', phone: '۰۹۱۲۳۴۵۶۷۸۹' });
    expect(await linked('v-email')).not.toBe(byEmail);
    expect(await linked('v-phone')).not.toBe(byPhone);
    expect(await read(String(await linked('v-email')))).toMatchObject({ name: 'Sara', email: null, metadata: { [KEY]: '1', unverified_email: 'sara@example.com' } });
    expect(await read(String(await linked('v-phone')))).toMatchObject({ name: 'Reza', phone: null, metadata: { [KEY]: '2', unverified_phone: '09123456789' } });
    expect(await read(byEmail)).toMatchObject({ email: 'Sara@Example.com', metadata: {} });

    // The next page of the same shopper writes nothing.
    const before = await contactsNow();
    await storeSignIn('v-email', '1', { name: 'Sara', email: 'sara@example.com' });
    await storeSignIn('v-phone', '2', { name: 'Reza', phone: '۰۹۱۲۳۴۵۶۷۸۹' });
    expect(await contactsNow()).toBe(before);

    await storeSignIn('v-email', '1', { name: 'Sara', email: 'sara@example.com', emailVerified: true });
    expect(await linked('v-email')).toBe(byEmail);
    expect((await read(byEmail)).metadata).toMatchObject({ [KEY]: '1' });
  });

  it('a store customer is found by the store\'s id on another device, or through their earlier link', async () => {
    const [phone, laptop, tablet] = [randomUUID(), randomUUID(), randomUUID()];
    for (const v of [phone, laptop, tablet, 'not-a-uuid']) await session(v);
    await q(`INSERT INTO public.workspace_plugin_installations (id, workspace_id, plugin_id, instance_key) VALUES ($1, $2, 'woocommerce', 'shop')`, [installation, ws]);
    await q(`INSERT INTO public.commerce_connections (id, workspace_id, installation_id, store_id, approved_origin) VALUES ($1, $2, $3, 'shop', 'https://shop.example')`,
      [connection, ws, installation]);
    const link = (visitor: string, customer: string, at: string) => q(
      `INSERT INTO public.commerce_customer_links (workspace_id, connection_id, visitor_id, external_customer_id, verified_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $5)`, [ws, connection, visitor, customer, at]);
    await link(phone, '10', '2026-01-01T00:00:00Z');
    // Filed by the sign-in before contacts carried the customer id.
    const known = await contact({ name: 'Ten', email: 'ten@example.com', metadata: { visitor_id: phone } });

    await storeSignIn(laptop, '10', { name: 'Ten', email: 'ten@example.com' });
    expect(await linked(laptop)).toBe(known);
    expect((await read(known)).metadata).toEqual({ visitor_id: laptop, [KEY]: '10', anonymous: false });
    await storeSignIn(tablet, '10', { name: 'Ten', email: 'ten-new@example.com' });
    expect(await linked(tablet)).toBe(known);

    // Another customer on it later: the browser's earlier contact is not theirs.
    await link(phone, '11', '2026-02-01T00:00:00Z');
    await q(`UPDATE public.contacts SET metadata = jsonb_build_object('visitor_id', $2::text) WHERE id = $1`, [known, phone]);
    await storeSignIn('not-a-uuid', '10', { name: 'Ten', email: 'ten@example.com' });
    expect(await linked('not-a-uuid')).not.toBe(known);
  });

  it('a WHMCS sign-in joins it too', async () => {
    const { syncWhmcsContact } = await import('../../../server/services/commerce/whmcs/contact.js');
    const id = await contact({ name: 'Sara', email: 'Sara@Example.com' });
    await session('v-whmcs');
    const bound = await syncWhmcsContact(sb, { workspaceId: ws, visitorId: 'v-whmcs', installationId: 'abcdef0123456789', userId: '7', name: 'Sara', email: 'sara@example.com', emailVerified: true });
    expect(bound?.contactId).toBe(id);
    expect(await linked('v-whmcs')).toBe(id);
  });

  it('an address typed twice in pre-chat is a claim, and its owner\'s sign-in gets a contact of their own', async () => {
    const { mergeVisitorIdentity } = await import('../../../server/services/widget/identityMerge.js');
    const typed = (email: string) => mergeVisitorIdentity(config, sb, { workspaceId: ws, visitorId: 'typist', identity: { name: 'T', email }, method: 'prechat' });
    await contact({ email: 'taken@example.com' });
    await session('typist');
    const own = (await typed('new@example.com')).contactId;
    await typed('Taken@example.com');
    expect(await read(own)).toMatchObject({ email: 'new@example.com', metadata: { unverified_email: 'new@example.com', other_email: 'taken@example.com' } });

    await session('the-owner');
    await storeSignIn('the-owner', '3', { name: 'Owner', email: 'new@example.com', emailVerified: true });
    expect(await linked('the-owner')).not.toBe(own);
    expect(await read(String(await linked('the-owner')))).toMatchObject({ email: 'new@example.com', name: 'Owner' });
    expect(await read(own)).toMatchObject({ email: null, metadata: { unverified_email: 'new@example.com', other_email: 'taken@example.com' } });
  });

  it('a metadata write that does not name the marker keeps it while the column stays', async () => {
    const id = await contact({ email: 'a@example.com', phone: '+10001112222', metadata: { unverified_email: 'a@example.com', unverified_phone: '+10001112222' } });
    const write = (sql: string, params: unknown[] = []) => q(`UPDATE public.contacts SET ${sql} WHERE id = '${id}'`, params);
    // A writer that read the row before the claim was written.
    await write(`metadata = '{"consent": true}'`);
    expect((await read(id)).metadata).toEqual({ consent: true, unverified_email: 'a@example.com', unverified_phone: '+10001112222' });
    await write(`metadata = NULL`);
    expect((await read(id)).metadata).toEqual({ unverified_email: 'a@example.com', unverified_phone: '+10001112222' });
    // A proof clears it, explicitly.
    await write(`metadata = '{"unverified_email": null}'`);
    expect((await read(id)).metadata).toEqual({ unverified_email: null, unverified_phone: '+10001112222' });
    // The team replaced or emptied the column: its writer decides.
    await write(`phone = '+13334445555', metadata = '{}'`);
    expect((await read(id)).metadata).toEqual({});
    // A contact without a marker, and one being erased, are written as given.
    await write(`metadata = '{"x": 1}'`);
    expect((await read(id)).metadata).toEqual({ x: 1 });
    await write(`email = 'b@example.com', metadata = '{"unverified_email": "b@example.com"}'`);
    await write(`email = NULL, phone = NULL, metadata = '{"anonymized": true}'`);
    expect((await read(id)).metadata).toEqual({ anonymized: true });
  });

  it('321b: the contact made for a visitor or a messenger account is read through an index, not among all the workspace\'s', async () => {
    const { findVisitorContact } = await import('../../../server/services/widget/visitorContact.js');
    const { findContactForVisitor } = await import('../../../server/services/widget/crossWidgetIdentity.js');
    const { resolveVisitorConversationScope } = await import('../../../server/services/widget/visitorConversations.js');
    await q(`INSERT INTO public.contacts (workspace_id, name, metadata)
             SELECT $1, 'c' || g, CASE WHEN g % 2 = 0 THEN jsonb_build_object('visitor_id', gen_random_uuid(), 'source', 'widget')
                                       ELSE jsonb_build_object('channel_identity', 'telegram:' || g, 'channel', 'telegram') END
               FROM generate_series(1, 6000) g`, [ws]);
    const mine = await contact({ name: 'Mine', metadata: { visitor_id: 'visitor-1', source: 'widget' } });
    await contact({ name: 'Elsewhere', metadata: { visitor_id: 'visitor-1', source: 'widget' }, workspace: other });
    await q(`ANALYZE public.contacts`);

    for (const metadata of ['{"visitor_id":"visitor-1"}', '{"visitor_id":"nobody"}', '{"channel_identity":"telegram:nobody"}']) {
      const plan = (await q(`EXPLAIN SELECT id FROM public.contacts WHERE workspace_id = '${ws}' AND metadata @> '${metadata}' LIMIT 1`))
        .map((r) => String(r['QUERY PLAN'])).join('\n');
      expect(plan, metadata).toContain('contacts_metadata_lookup_idx');
      expect(plan, metadata).not.toContain('Seq Scan');
    }

    // The widget's lookups ask in that form, and keep to their workspace.
    expect((await findVisitorContact(sb, ws, 'visitor-1'))?.id).toBe(mine);
    expect((await findContactForVisitor(sb, ws, 'visitor-1'))?.id).toBe(mine);
    expect((await resolveVisitorConversationScope(sb as never, ws, 'visitor-1')).contactId).toBe(mine);
    expect(await findContactForVisitor(sb, ws, 'nobody')).toBeNull();

    // A second run finds the index built.
    await chain.db.query(readFileSync(resolve(process.cwd(), 'database/migrations/321b_contacts_metadata_lookup_index.sql'), 'utf8'));
  });
});
