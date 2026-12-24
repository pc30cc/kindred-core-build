// @vitest-environment node
/**
 * 415 — linking a visitor to a contact is not an activity of their
 * conversations, on a real database built by the whole chain, through the
 * real services over the real data layer:
 *
 *   · merge_visitor_into_contact() links the conversations that have no
 *     contact and leaves every updated_at as it was, the linked ones included;
 *     EXECUTE for service_role only;
 *   · a visitor moved from their own contact to the one they proved takes
 *     their conversations along, each with its last activity;
 *   · so does a WHMCS customer's sign-in.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
const LONG_AGO = '2026-01-15T10:20:30.123Z';
const FN = 'public.merge_visitor_into_contact(uuid, text, uuid, text, jsonb)';

suite('415 — a link to a contact keeps the last activity (real PostgreSQL, the whole chain)', () => {
  let chain: FullChainDatabase;
  let sb: SupabaseClient;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const owner = randomUUID();
  const ws = randomUUID();

  const contact = async (name: string) =>
    String((await one(`INSERT INTO public.contacts (workspace_id, name) VALUES ($1, $2) RETURNING id`, [ws, name])).id);
  const session = async (visitorId: string, contactId: string | null = null) =>
    String((await one(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id, contact_id) VALUES ($1, $2, $3) RETURNING id`, [ws, visitorId, contactId])).id);
  const conversation = async (sessionId: string, visitorId: string, contactId: string | null, status = 'closed') =>
    String((await one(
      `INSERT INTO public.conversations (workspace_id, visitor_session_id, contact_id, status, metadata, updated_at)
       VALUES ($1, $2, $3, $4::public.conversation_status, jsonb_build_object('visitor_id', $5::text), $6) RETURNING id`,
      [ws, sessionId, contactId, status, visitorId, LONG_AGO],
    )).id);
  const read = async (id: string) => {
    const row = await one(`SELECT contact_id, updated_at FROM public.conversations WHERE id = $1`, [id]);
    return { contact: row.contact_id, updatedAt: (row.updated_at as Date).toISOString() };
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `visitor_merge_415_${Date.now()}`);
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

  it('links what has no contact, and no conversation reads as just active', async () => {
    const [sara, reza] = [await contact('Sara'), await contact('Reza')];
    const s = await session('v1');
    const linked = await conversation(s, 'v1', sara);
    const unlinked = await conversation(s, 'v1', null, 'open');
    const ofAnother = await conversation(s, 'v1', reza, 'resolved');

    const { data, error } = await sb.rpc('merge_visitor_into_contact', {
      _workspace_id: ws, _visitor_id: 'v1', _contact_id: sara, _method: 'prechat', _metadata: {},
    });
    expect(error).toBeNull();
    expect(data).toEqual({ success: true, contact_id: sara, visitor_id: 'v1', conversations_merged: 1 });
    expect(await read(linked)).toEqual({ contact: sara, updatedAt: LONG_AGO });
    expect(await read(unlinked)).toEqual({ contact: sara, updatedAt: LONG_AGO });
    expect(await read(ofAnother)).toEqual({ contact: reza, updatedAt: LONG_AGO });
    expect(await one(`SELECT contact_id, identity_state FROM public.visitor_sessions WHERE id = $1`, [s]))
      .toEqual({ contact_id: sara, identity_state: 'identified' });
    expect(await one(`SELECT contact_id, conversations_merged FROM public.identity_merges WHERE workspace_id = $1`, [ws]))
      .toEqual({ contact_id: sara, conversations_merged: 1 });
  });

  it('a visitor moved to the contact they proved takes the thread along as it is', async () => {
    const [placeholder, sara] = [await contact('Visitor'), await contact('Sara')];
    const s = await session('v2', placeholder);
    const thread = await conversation(s, 'v2', placeholder, 'resolved');
    const { attachVisitorToContact } = await import('../../../server/services/widget/identityMerge.js');
    await attachVisitorToContact(sb, { workspaceId: ws, visitorId: 'v2', contactId: sara });
    expect(await read(thread)).toEqual({ contact: sara, updatedAt: LONG_AGO });
  });

  it('so does a WHMCS sign-in', async () => {
    const s = await session('v3');
    const thread = await conversation(s, 'v3', null, 'resolved');
    const { syncWhmcsContact } = await import('../../../server/services/commerce/whmcs/contact.js');
    const result = await syncWhmcsContact(sb, { workspaceId: ws, visitorId: 'v3', installationId: randomUUID(), userId: '7', name: 'Sara', email: 'sara@example.com' });
    expect(result?.conversationIds).toEqual([thread]);
    expect(await read(thread)).toEqual({ contact: result?.contactId, updatedAt: LONG_AGO });
  });

  it('is for service_role only, and the file runs again', async () => {
    const may = async (role: string) => (await one(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, FN])).ok;
    expect([await may('service_role'), await may('anon'), await may('authenticated')]).toEqual([true, false, false]);
    const before = (await one(`SELECT pg_get_functiondef($1::regprocedure) AS def`, [FN])).def;
    await applyMigrationSql(chain.db, readFileSync(resolve(process.cwd(), 'database/migrations/415_visitor_merge_keeps_last_activity.sql'), 'utf8'));
    expect((await one(`SELECT pg_get_functiondef($1::regprocedure) AS def`, [FN])).def).toBe(before);
  });
});
