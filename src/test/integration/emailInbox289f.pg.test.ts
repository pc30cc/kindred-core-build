// @vitest-environment node
/**
 * 289f — the Email Inbox's queued (Yahoo) replies, on a database built by the
 * whole chain, with Core's real compose and internal routes:
 *
 *   - email_messages.client_request_id is unique per workspace where set, and
 *     a second run of 289f changes nothing;
 *   - composeReply queues a reply once per client request id, sends it with
 *     the From name and by attachment id, accepts only files this workspace
 *     staged (or files of the same thread), and takes back what it wrote when
 *     the job cannot be queued: no 'queued' row is left that nothing sends;
 *   - /yahoo/outbound-result never turns a 'sent' reply into 'failed';
 *   - /yahoo/upsert-thread-message keeps two messages of one new thread that
 *     arrive at the same moment;
 *   - /yahoo/upsert-thread-message keeps a spam-folder message only when it
 *     answers one of the mailbox's threads;
 *   - a mail whose message ids are longer than an index entry is stored once
 *     and answered like any other; one the database refuses for what it holds
 *     is told apart (422) from a database that cannot answer just now (500);
 *   - a stored mail keeps where it asks to be answered (383), and a database
 *     without that column still stores and shows the mail;
 *   - /mail/outbound-attachment serves only a file of that very message;
 *   - a received mail is cleaned before it is stored, one that can never be
 *     stored answers 422 and leaves no empty thread, its files are kept once
 *     each, and what is missing is said in the thread (414).
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const MIGRATION = resolve(process.cwd(), 'database/migrations/289f_email_inbox_request_ids.sql');
const SECRET = 'internal-secret-for-this-test-only';

suite('289f — Email Inbox replies queued once, with their files checked (real PostgreSQL)', () => {
  let chain: FullChainDatabase;
  let config: import('../../../server/config.js').ServerConfig;
  let inbox: typeof import('../../../server/services/email/inbox.js');
  let core: { url: string; close: () => Promise<void> };
  const owner = randomUUID();
  const ws = randomUUID();
  const other = randomUUID();
  let integration: string;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Array<Record<string, unknown>>;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${core.url}/internal/channels${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}`, 'X-Core-Internal-Secret': SECRET },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text); } catch { /* bytes */ }
    return { status: res.status, json };
  };
  const reply = (extra: Partial<import('../../../server/services/email/inbox.js').ComposeReplyInput> = {}) => ({
    threadId: null,
    to: ['customer@example.test'],
    subject: 'Your order',
    textBody: 'It ships today.',
    htmlBody: '<p>It ships today.</p>',
    ...extra,
  });
  const stagedKey = (workspaceId: string) => `workspace/${workspaceId}/attachments/email/2026/10/${randomUUID()}-invoice.pdf`;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `email289f_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      PLUGIN_SECRETS_MASTER_KEY: 'f'.repeat(64),
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
      CORE_INTERNAL_SECRET: SECRET,
    });
    delete process.env.DATABASE_MODE;
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    for (const [id, name] of [[ws, 'Acme Shop'], [other, 'Other']]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, $2, $3, $4)`, [id, name, `ws-${id.slice(0, 8)}`, owner]);
    }
    // Without the Email Inbox in the plan a mailbox is closed (billing/planStops.ts).
    const [plan] = await q(
      `INSERT INTO public.billing_plans (name, slug, prices, limits, entitlements, is_active, is_free, is_hidden)
       VALUES ('Mail', 'mail-289f', '{}', '{}', '{"yahoomail": true, "email_inbox": true}', true, false, true) RETURNING id`,
    );
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, billing_interval, provider_name, current_period_start, current_period_end)
       VALUES ($1, $2, 'active', 'monthly', 'account', now(), now() + interval '20 days')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active', current_period_end = EXCLUDED.current_period_end`,
      [ws, plan.id],
    );
    const installation = (await q(
      `INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id, status) VALUES ($1, 'yahoomail', 'installed') RETURNING id`, [ws],
    ))[0].id as string;
    integration = (await q(
      `INSERT INTO public.channel_integrations (workspace_id, installation_id, provider, public_integration_id, status, external_account_id, display_name)
       VALUES ($1, $2, 'yahoo', $3, 'connected', 'support@acme.test', 'support@acme.test') RETURNING id`,
      [ws, installation, `yh-${randomUUID().slice(0, 8)}`],
    ))[0].id as string;

    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig();
    inbox = await import('../../../server/services/email/inbox.js');
    const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { serverConfig: unknown }).serverConfig = { ...config, coreInternalSecret: SECRET };
      next();
    });
    app.use('/internal/channels', internalChannelsRouter);
    core = await new Promise((done) => {
      const server = app.listen(0, () => {
        const { port } = server.address() as AddressInfo;
        done({ url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((ok) => server.close(() => ok())) });
      });
    });
  }, 600_000);

  afterAll(async () => {
    await core?.close();
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer();
    await chain?.drop();
  });

  it('adds the column and its index, and a second run changes nothing', async () => {
    const [col] = await q(`SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'email_messages' AND column_name = 'client_request_id'`);
    expect(col.data_type).toBe('text');
    const [idx] = await q(`SELECT indexdef FROM pg_indexes WHERE indexname = 'email_messages_client_request_uidx'`);
    expect(idx.indexdef).toMatch(/UNIQUE.*\(workspace_id, client_request_id\).*WHERE \(client_request_id IS NOT NULL\)/);
    await applyMigrationSql(chain.db, readFileSync(MIGRATION, 'utf8'));
    expect(await q(`SELECT 1 FROM pg_indexes WHERE indexname = 'email_messages_client_request_uidx'`)).toHaveLength(1);
    const [rls] = await q(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.email_messages'::regclass`);
    expect(rls.relrowsecurity).toBe(true);
  });

  it('queues a reply once per client request id, with its Message-ID, From name and files by id', async () => {
    const key = stagedKey(ws);
    const input = reply({
      clientRequestId: 'req-once-0001',
      attachments: [{ storageKey: key, filename: 'invoice.pdf', contentType: 'application/pdf', sizeBytes: 12 }],
    });
    const first = await inbox.composeReply(config, ws, owner, input, 'yahoo');
    const again = await inbox.composeReply(config, ws, owner, input, 'yahoo');
    expect(again.messageId).toBe(first.messageId);

    const messages = await q(`SELECT id, external_message_id, delivery_status, thread_id FROM public.email_messages WHERE client_request_id LIKE 'req-once-0001%'`);
    expect(messages).toHaveLength(1);
    expect(messages[0].delivery_status).toBe('queued');
    const jobs = await q(`SELECT payload FROM public.channel_jobs WHERE job_type = 'yahoo_outbound_message' AND payload->>'email_message_id' = $1`, [first.messageId]);
    expect(jobs).toHaveLength(1);
    const payload = jobs[0].payload as { message_id: string; from_name: string; attachments: unknown[] };
    expect(payload.message_id).toBe(messages[0].external_message_id);
    // A new thread's id is that same Message-ID: the customer's answer cites it.
    const [thread] = await q(`SELECT external_thread_id FROM public.email_threads WHERE id = $1`, [messages[0].thread_id]);
    expect(thread.external_thread_id).toBe(messages[0].external_message_id);
    // The connected address doubles as its display name, so the workspace's name is used.
    expect(payload.from_name).toBe('Acme Shop');
    const [att] = await q(`SELECT id FROM public.email_attachments WHERE message_id = $1`, [first.messageId]);
    expect(payload.attachments).toEqual([expect.objectContaining({ attachment_id: att.id, filename: 'invoice.pdf' })]);
  });

  it('sends a reply changed since the first try as a mail of its own, once', async () => {
    const files = [{ storageKey: stagedKey(ws), filename: 'offer.pdf', contentType: 'application/pdf', sizeBytes: 12 }];
    const input = reply({ subject: 'Offer', clientRequestId: 'req-edited-0001', attachments: files });
    const first = await inbox.composeReply(config, ws, owner, input, 'yahoo');

    const edited = { ...input, textBody: 'The corrected price' };
    const [second, twin] = await Promise.all([
      inbox.composeReply(config, ws, owner, edited, 'yahoo'),
      inbox.composeReply(config, ws, owner, edited, 'yahoo'),
    ]);
    expect(second.messageId).not.toBe(first.messageId);
    expect(twin.messageId).toBe(second.messageId);
    expect((await inbox.composeReply(config, ws, owner, edited, 'yahoo')).messageId).toBe(second.messageId);
    // Every part of the mail counts: who gets it, its subject, its files.
    const others = [];
    for (const change of [{ to: ['other@example.test'] }, { bcc: ['boss@example.test'] }, { subject: 'Offer 2' }, { attachments: [] }]) {
      others.push((await inbox.composeReply(config, ws, owner, { ...input, ...change }, 'yahoo')).messageId);
    }
    expect(new Set([first.messageId, second.messageId, ...others]).size).toBe(6);
    // And the first try again is still the first mail.
    expect((await inbox.composeReply(config, ws, owner, input, 'yahoo')).messageId).toBe(first.messageId);

    const jobs = await q(`SELECT payload->>'text_body' AS text FROM public.channel_jobs WHERE job_type = 'yahoo_outbound_message' AND payload->>'email_message_id' = ANY($1::text[])`, [[first.messageId, second.messageId]]);
    expect(jobs.map((j) => j.text).sort()).toEqual([input.textBody, 'The corrected price'].sort());
  });

  it('a retry finds the reply queued under the bare request id', async () => {
    const input = reply({ subject: 'Queued before', clientRequestId: 'req-before-0001' });
    const { messageId } = await inbox.composeReply(config, ws, owner, input, 'yahoo');
    await q(`UPDATE public.email_messages SET client_request_id = 'req-before-0001' WHERE id = $1`, [messageId]);
    expect((await inbox.composeReply(config, ws, owner, input, 'yahoo')).messageId).toBe(messageId);
  });

  it('refuses a file this workspace did not stage, and one from another thread', async () => {
    const foreign = reply({ attachments: [{ storageKey: stagedKey(other), filename: 'x.pdf', contentType: 'application/pdf', sizeBytes: 1 }] });
    await expect(inbox.composeReply(config, ws, owner, foreign, 'yahoo')).rejects.toMatchObject({ code: 'invalid_attachment' });
    const traversal = reply({ attachments: [{ storageKey: `workspace/${ws}/attachments/email/../../../${other}/a`, filename: 'a', contentType: 'text/plain', sizeBytes: 1 }] });
    await expect(inbox.composeReply(config, ws, owner, traversal, 'yahoo')).rejects.toMatchObject({ code: 'invalid_attachment' });

    // A file already sent in one thread may go out again in that thread only.
    const key = stagedKey(ws);
    const files = [{ storageKey: key, filename: 'a.pdf', contentType: 'application/pdf', sizeBytes: 1 }];
    const sent = await inbox.composeReply(config, ws, owner, reply({ attachments: files }), 'yahoo');
    const [row] = await q(`SELECT thread_id FROM public.email_messages WHERE id = $1`, [sent.messageId]);
    await expect(inbox.composeReply(config, ws, owner, reply({ attachments: files }), 'yahoo')).rejects.toMatchObject({ code: 'invalid_attachment' });
    await expect(inbox.composeReply(config, ws, owner, reply({ threadId: row.thread_id as string, attachments: files }), 'yahoo')).resolves.toBeTruthy();
    expect(await q(`SELECT 1 FROM public.email_messages WHERE workspace_id = $1 AND delivery_status = 'queued' AND id NOT IN (SELECT (payload->>'email_message_id')::uuid FROM public.channel_jobs WHERE job_type = 'yahoo_outbound_message')`, [ws])).toHaveLength(0);
  });

  it('takes back the thread and the row when the job cannot be queued, so a retry starts clean', async () => {
    await q(`ALTER TABLE public.channel_jobs ADD CONSTRAINT test_no_yahoo_send CHECK (job_type <> 'yahoo_outbound_message') NOT VALID`);
    try {
      await expect(inbox.composeReply(config, ws, owner, reply({ subject: 'Unqueued', clientRequestId: 'req-unqueued-01' }), 'yahoo'))
        .rejects.toMatchObject({ code: 'email_provider_error' });
    } finally {
      await q(`ALTER TABLE public.channel_jobs DROP CONSTRAINT test_no_yahoo_send`);
    }
    expect(await q(`SELECT 1 FROM public.email_messages WHERE client_request_id LIKE 'req-unqueued-01%'`)).toHaveLength(0);
    expect(await q(`SELECT 1 FROM public.email_threads WHERE workspace_id = $1 AND subject = 'Unqueued'`, [ws])).toHaveLength(0);
    const retried = await inbox.composeReply(config, ws, owner, reply({ subject: 'Unqueued', clientRequestId: 'req-unqueued-01' }), 'yahoo');
    expect(await q(`SELECT 1 FROM public.channel_jobs WHERE payload->>'email_message_id' = $1`, [retried.messageId])).toHaveLength(1);
  });

  it('a late failure report never overwrites a sent reply', async () => {
    const { messageId } = await inbox.composeReply(config, ws, owner, reply({ subject: 'Report order' }), 'yahoo');
    expect((await post('/yahoo/outbound-result', { email_message_id: messageId, integration_id: integration, outcome: 'sent' })).status).toBe(200);
    expect((await post('/yahoo/outbound-result', {
      email_message_id: messageId, integration_id: integration, outcome: 'failed', error_message: 'send_outcome_unknown: …',
    })).status).toBe(200);
    const [row] = await q(`SELECT delivery_status, delivery_error FROM public.email_messages WHERE id = $1`, [messageId]);
    expect(row).toEqual({ delivery_status: 'sent', delivery_error: null });

    // A reply that never went still fails visibly.
    const failed = await inbox.composeReply(config, ws, owner, reply({ subject: 'Will fail' }), 'yahoo');
    await post('/yahoo/outbound-result', { email_message_id: failed.messageId, integration_id: integration, outcome: 'failed', error_message: 'attachment_unreadable: a.pdf' });
    const [failedRow] = await q(`SELECT delivery_status, delivery_error FROM public.email_messages WHERE id = $1`, [failed.messageId]);
    expect(failedRow).toEqual({ delivery_status: 'failed', delivery_error: 'attachment_unreadable: a.pdf' });
  });

  it('keeps a spam-folder message only when it answers one of the mailbox\'s threads', async () => {
    const { messageId } = await inbox.composeReply(config, ws, owner, reply({ subject: 'Spam reply' }), 'yahoo');
    const [ours] = await q(`SELECT external_message_id, thread_id FROM public.email_messages WHERE id = $1`, [messageId]);
    const message = (id: string, extra: Record<string, unknown>) => ({
      external_message_id: id, from_address: 'customer@example.test', text_body: 'thanks', sent_at: new Date().toISOString(), ...extra,
    });

    const stray = await post('/yahoo/upsert-thread-message', {
      integration_id: integration, workspace_id: ws, subject: 'You won', reply_only: true,
      message: message('<spam-1@spam.test>', { in_reply_to: '<unknown@elsewhere.test>' }),
    });
    expect(stray.json).toMatchObject({ accepted: false, reason: 'not_a_reply', is_new_message: false });

    // A client that cites only the message it answers (no References) still lands in the thread.
    const answer = await post('/yahoo/upsert-thread-message', {
      integration_id: integration, workspace_id: ws, subject: 'Re: Spam reply', reply_only: true,
      message: message('<answer-1@example.test>', { in_reply_to: ours.external_message_id }),
    });
    expect(answer.json).toMatchObject({ thread_id: ours.thread_id, is_new_message: true });
    expect(await q(`SELECT 1 FROM public.email_messages WHERE external_message_id = '<spam-1@spam.test>'`)).toHaveLength(0);

    // Whether it answers one of ours could not be read: the poll asks again, it does not pass the reply.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await q('ALTER TABLE public.email_threads RENAME TO email_threads_away');
    try {
      expect((await post('/yahoo/upsert-thread-message', {
        integration_id: integration, workspace_id: ws, subject: 'Re: Spam reply', reply_only: true,
        message: message('<answer-2@example.test>', { in_reply_to: ours.external_message_id }),
      })).status).toBe(500);
    } finally {
      await q('ALTER TABLE public.email_threads_away RENAME TO email_threads');
      logged.mockRestore();
    }
  });

  it('two messages of one new thread at the same moment are both kept, in that thread', async () => {
    const root = `<root-${randomUUID()}@example.test>`;
    const twin = randomUUID();
    // The other message's thread, stored but not yet visible when this one looks for it.
    await q('BEGIN');
    let answer: ReturnType<typeof post>;
    try {
      await q(
        `INSERT INTO public.email_threads (id, workspace_id, integration_id, provider, external_thread_id, subject, last_message_at, is_read)
         VALUES ($1, $2, $3, 'yahoo', $4, 'Two at once', '2026-10-01T10:00:00Z', true)`,
        [twin, ws, integration, root],
      );
      answer = post('/yahoo/upsert-thread-message', {
        integration_id: integration, workspace_id: ws, subject: 'Re: Two at once',
        message: {
          external_message_id: `<second-${randomUUID()}@example.test>`, in_reply_to: root, references: [root],
          from_address: 'customer@example.test', text_body: 'and one more thing', sent_at: '2026-10-01T10:00:05Z',
        },
      });
      await vi.waitFor(async () => {
        // Inside a transaction the activity is read once, unless told otherwise.
        await q('SELECT pg_stat_clear_snapshot()');
        expect(await q(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%email_threads%'`)).toHaveLength(1);
      }, { timeout: 15_000, interval: 50 });
    } finally {
      await q('COMMIT');
    }
    const { status, json } = await answer!;
    expect(status).toBe(200);
    expect(json).toMatchObject({ thread_id: twin, is_new_message: true });
    const [thread] = await q(`SELECT is_read, last_message_at FROM public.email_threads WHERE id = $1`, [twin]);
    expect(thread.is_read).toBe(false);
    expect(new Date(thread.last_message_at as string).toISOString()).toBe('2026-10-01T10:00:05.000Z');
  }, 30_000);

  it('stores a mail whose message ids no index entry can hold, once, and its answers with it', async () => {
    const longId = () => `<${randomBytes(2_000).toString('hex')}@example.test>`;
    const [root, own] = [longId(), longId()];
    const receive = (id: string, extra: Record<string, unknown>, body: Record<string, unknown> = {}) => post('/yahoo/upsert-thread-message', {
      integration_id: integration, workspace_id: ws, subject: 'Long ids', participants: [{ email: 'customer@example.test' }], ...body,
      message: { external_message_id: id, from_address: 'customer@example.test', text_body: 'hello', sent_at: new Date().toISOString(), ...extra },
    });

    const first = await receive(root, {});
    expect(first).toMatchObject({ status: 200, json: { is_new_message: true } });
    expect((await receive(root, {})).json).toEqual({ ...first.json, is_new_message: false, stored_attachments: [] });
    // An answer that cites the long id, by either header, is in the same thread.
    expect((await receive(own, { in_reply_to: root, references: [root] })).json).toMatchObject({ thread_id: first.json!.thread_id, is_new_message: true });
    expect((await receive('<short@example.test>', { in_reply_to: own }, { reply_only: true })).json).toMatchObject({ thread_id: first.json!.thread_id });
  });

  it('answers 422 to a mail refused for what it holds, and 500 when the database cannot answer', async () => {
    const receive = async () => {
      const { status, json } = await post('/yahoo/upsert-thread-message', {
        integration_id: integration, workspace_id: ws, subject: 'Refused',
        message: { external_message_id: `<${randomUUID()}@example.test>`, from_address: 'customer@example.test', text_body: 'private words' },
      });
      return [status, json?.error];
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const [table, code, answer] of [
        ['email_threads', '22021', [422, 'mail_not_storable']],
        ['email_messages', '54000', [422, 'mail_not_storable']],
        ['email_messages', '53100', [500, 'yahoo_upsert_failed']],
      ] as const) {
        await q(`CREATE FUNCTION public.z_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused: private words' USING ERRCODE = '${code}'; END $$`);
        await q(`CREATE TRIGGER z_refuse BEFORE INSERT ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.z_refuse()`);
        try {
          logged.mockClear();
          expect(await receive()).toEqual(answer);
          if (answer[0] === 422) expect(JSON.stringify(logged.mock.calls)).not.toContain('private words');
        } finally {
          await q('DROP FUNCTION public.z_refuse() CASCADE');
        }
      }
    } finally {
      logged.mockRestore();
    }
  });

  it('keeps where a mail asks to be answered, and works without the column (383)', async () => {
    const receive = async (id: string) => {
      const res = await post('/yahoo/upsert-thread-message', {
        integration_id: integration, workspace_id: ws, subject: 'Contact form',
        message: { external_message_id: id, from_address: 'forms@site.test', reply_to_addresses: ['sara@example.test'], text_body: 'hi', sent_at: new Date().toISOString() },
      });
      expect(res.json).toMatchObject({ is_new_message: true });
      const { messages } = await inbox.getThread(config, ws, String(res.json!.thread_id), 'yahoo');
      expect(messages).toHaveLength(1);
      return messages[0];
    };
    expect(await receive('<form-1@site.test>')).toMatchObject({ fromAddress: 'forms@site.test', replyToAddresses: [{ email: 'sara@example.test' }] });

    await q(`ALTER TABLE public.email_messages DROP COLUMN reply_to_addresses`);
    try {
      expect(await receive('<form-2@site.test>')).toMatchObject({ fromAddress: 'forms@site.test', replyToAddresses: [] });
    } finally {
      const sql = readFileSync(resolve(process.cwd(), 'database/migrations/383_email_message_reply_to.sql'), 'utf8');
      await applyMigrationSql(chain.db, sql);
      await applyMigrationSql(chain.db, sql);
    }
    expect(await receive('<form-3@site.test>')).toMatchObject({ replyToAddresses: [{ email: 'sara@example.test' }] });
  });

  const receive = (id: string, message: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    post('/yahoo/upsert-thread-message', {
      integration_id: integration, workspace_id: ws, subject: 'Received', ...extra,
      message: { external_message_id: id, from_address: 'customer@example.test', text_body: 'hi', sent_at: new Date().toISOString(), ...message },
    });

  it('stores a mail whose text, date or ids are out of the ordinary, and finds its thread again by such an id', async () => {
    const longId = `<${'long'.repeat(3000)}@mailer.test>`;
    const odd = await receive(longId, {
      text_body: 'a\u0000b', sent_at: '+012000-12-31T00:00:00.000Z', references: [],
    }, { subject: 'odd\u0000subject' });
    expect(odd).toMatchObject({ status: 200, json: { is_new_message: true } });
    const [row] = await q(`SELECT external_message_id, sent_at <= now() AS sane FROM public.email_messages WHERE id = $1`, [odd.json!.message_id]);
    expect((row.external_message_id as string).length).toBeLessThan(500);
    expect(row.sane).toBe(true);

    expect((await receive(longId)).json).toMatchObject({ message_id: odd.json!.message_id, is_new_message: false });
    const answer = await receive('<answer-long@example.test>', { in_reply_to: longId, references: [longId, ...Array.from({ length: 500 }, (_, i) => `<${i}@x.test>`)] });
    expect(answer.json).toMatchObject({ thread_id: odd.json!.thread_id, is_new_message: true });
    const [{ cited }] = await q(`SELECT cardinality(message_references) AS cited FROM public.email_messages WHERE id = $1`, [answer.json!.message_id]);
    expect(cited).toBe(100);
  });

  it('answers 422 for a mail the database can never take, and leaves no trace of it', async () => {
    const thread = (await receive('<before@example.test>')).json!.thread_id as string;
    await q(`UPDATE public.email_threads SET is_read = true WHERE id = $1`, [thread]);
    await q(`CREATE FUNCTION public.test_refuse_mail() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'refused' USING ERRCODE = TG_ARGV[0]; END $f$`);
    const refuseWith = (code: string) => q(`CREATE TRIGGER test_refuse BEFORE INSERT ON public.email_messages FOR EACH ROW WHEN (NEW.text_body = 'refuse me') EXECUTE FUNCTION public.test_refuse_mail('${code}')`);
    try {
      await refuseWith('22021');
      const threads = await q(`SELECT id FROM public.email_threads WHERE workspace_id = $1`, [ws]);
      expect(await receive('<never@example.test>', { text_body: 'refuse me' })).toMatchObject({ status: 422 });
      expect(await receive('<never-2@example.test>', { text_body: 'refuse me', in_reply_to: '<before@example.test>' })).toMatchObject({ status: 422 });
      expect(await q(`SELECT id FROM public.email_threads WHERE workspace_id = $1`, [ws])).toHaveLength(threads.length);
      expect((await q(`SELECT is_read FROM public.email_threads WHERE id = $1`, [thread]))[0].is_read).toBe(true);
      // The same refusal for a reason that passes is another matter.
      await q(`DROP TRIGGER test_refuse ON public.email_messages`);
      await refuseWith('53300');
      expect(await receive('<never@example.test>', { text_body: 'refuse me' })).toMatchObject({ status: 500 });
    } finally {
      await q(`DROP FUNCTION public.test_refuse_mail() CASCADE`);
    }

    // The row that stands for it, in the reader's language.
    const note = await receive('<never@example.test>', { text_body: null }, { content_missing: true });
    const { messages } = await inbox.getThread(config, ws, String(note.json!.thread_id), 'yahoo');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ fromAddress: 'customer@example.test', deliveryStatus: 'sent', deliveryError: null });
    expect(messages[0].textBody).toMatch(/could not be saved here|ذخیره نشد|kaydedilemedi/);
  });

  it('keeps each file of a mail once, and says in the thread which one is missing (414)', async () => {
    const { thread_id: thread, message_id: message } = (await receive('<files@example.test>')).json as { thread_id: string; message_id: string };
    const upload = async (query: Record<string, string>, body = 'bytes') => {
      const res = await fetch(`${core.url}/internal/channels/yahoo/attachment-ingest?${new URLSearchParams({ message_id: message, content_type: 'application/pdf', ...query })}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Core-Internal-Secret': SECRET }, body,
      });
      return { status: res.status, json: await res.json() as Record<string, unknown> };
    };
    const files = async () => (await inbox.getThread(config, ws, thread, 'yahoo')).messages[0].attachments
      .map((a) => [a.filename, a.contentId, !!a.missing, a.sizeBytes]).sort();
    const dir = mkdtempSync(join(tmpdir(), 'mail-files-'));
    await q(`INSERT INTO public.provider_configs (workspace_id, provider_type, provider_name, is_active, config) VALUES ($1, 'storage', 'local', true, $2)`,
      [ws, JSON.stringify({ local_path: dir, public_url: 'http://files.test' })]);
    try {
      expect(await upload({ filename: 'فاکتور.pdf' })).toEqual({ status: 200, json: { ok: true } });
      expect(await upload({ filename: 'فاکتور.pdf' })).toEqual({ status: 200, json: { ok: true, already_stored: true } });
      expect(await upload({ filename: 'فاکتور.pdf', content_id: 'cid-1' })).toEqual({ status: 200, json: { ok: true } });
      expect(await upload({ filename: 'scan.pdf', failed: '1', size_bytes: '900' }, '')).toEqual({ status: 200, json: { ok: true } });
      expect(await upload({ filename: 'scan.pdf', failed: '1', size_bytes: '900' }, '')).toEqual({ status: 200, json: { ok: true } });
      const shown = await files();
      expect(shown.filter(([, , missing]) => !missing)).toEqual([['فاکتور.pdf', null, false, 5], ['فاکتور.pdf', 'cid-1', false, 5]]);
      expect(shown.filter(([, , missing]) => missing)).toEqual([[expect.stringMatching(/^scan\.pdf \(.+\)$/), null, true, 900]]);
      const missing = (await inbox.getThread(config, ws, thread, 'yahoo')).messages[0].attachments.find((a) => a.missing)!;
      expect(missing.url).toBeNull();
      expect(await inbox.getAttachmentFile(config, ws, missing.id, 'yahoo')).toBeNull();

      // Known to the poller as what it is, and filled by a later upload.
      expect((await receive('<files@example.test>')).json!.stored_attachments).toEqual(expect.arrayContaining([
        { filename: 'فاکتور.pdf', content_id: null }, { filename: 'فاکتور.pdf', content_id: 'cid-1' },
      ]));
      expect((await receive('<files@example.test>')).json!.stored_attachments).toHaveLength(2);
      expect(await upload({ filename: 'scan.pdf' })).toEqual({ status: 200, json: { ok: true } });
      expect((await files()).filter(([name]) => name === 'scan.pdf')).toEqual([['scan.pdf', null, false, 5]]);

      // Past the plan's storage the mail stays and its file is noted. A usage
      // that cannot be read is no answer: the poller tries again.
      const { clearLockStateCache } = await import('../../../server/services/billing/locks/state.js');
      await q(`INSERT INTO public.billing_settings (edition, locks_enabled) VALUES ('international', true)
               ON CONFLICT (edition) DO UPDATE SET locks_enabled = true`);
      await q(`INSERT INTO public.workspace_usage_counters (workspace_id, period, storage_bytes)
               VALUES ($1, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), $2)
               ON CONFLICT (workspace_id, period) DO UPDATE SET storage_bytes = EXCLUDED.storage_bytes`, [ws, 1024 ** 5]);
      clearLockStateCache();
      try {
        await q(`ALTER TABLE public.workspace_usage_counters RENAME TO workspace_usage_counters_away`);
        expect((await upload({ filename: 'late.pdf' })).status).toBe(502);
        await q(`ALTER TABLE public.workspace_usage_counters_away RENAME TO workspace_usage_counters`);
        expect(await upload({ filename: 'late.pdf' })).toEqual({ status: 200, json: { ok: false, skipped: 'storage_limit', status: 403 } });
        expect((await files()).filter(([, , missing]) => missing)).toEqual([[expect.stringMatching(/^late\.pdf \(.+\)$/), null, true, 5]]);
      } finally {
        await q(`ALTER TABLE IF EXISTS public.workspace_usage_counters_away RENAME TO workspace_usage_counters`);
        await q(`UPDATE public.billing_settings SET locks_enabled = false WHERE edition = 'international'`);
        await q(`DELETE FROM public.workspace_usage_counters WHERE workspace_id = $1`, [ws]);
        clearLockStateCache();
      }
    } finally {
      await q(`DELETE FROM public.provider_configs WHERE workspace_id = $1`, [ws]);
      rmSync(dir, { recursive: true, force: true });
    }
    const sql = readFileSync(resolve(process.cwd(), 'database/migrations/414_email_attachments_missing_file.sql'), 'utf8');
    await applyMigrationSql(chain.db, sql);
    await expect(q(`INSERT INTO public.email_attachments (message_id, workspace_id, filename, storage_key) VALUES ($1, $2, 'x', 'elsewhere/x')`, [message, ws])).rejects.toThrow(/path_scope_check/);
  });

  it('carries the mails that hold a checkpoint back from poll to poll', async () => {
    const held = [{ uid: 9, uid_validity: 200, tries: 3 }];
    await q(`DELETE FROM public.channel_jobs WHERE job_type = 'yahoo_poll_inbox' AND integration_id = $1`, [integration]);
    expect((await post('/yahoo/reschedule-poll', {
      integration_id: integration, workspace_id: ws, email_address: 'support@acme.test', since_uid: 8, uid_validity: 200, held, spam_held: [],
    })).status).toBe(200);
    const [job] = await q(`SELECT payload FROM public.channel_jobs WHERE job_type = 'yahoo_poll_inbox' AND integration_id = $1 AND status = 'pending'`, [integration]);
    expect(job.payload).toMatchObject({ since_uid: 8, held });
    await q(`DELETE FROM public.channel_jobs WHERE job_type = 'yahoo_poll_inbox' AND integration_id = $1`, [integration]);
  });

  it('the spam folder has a watermark of its own on the poll loop', async () => {
    expect((await post('/yahoo/poll-checkpoint', { integration_id: integration, last_spam_uid: 42 })).status).toBe(200);
    expect((await post('/yahoo/poll-checkpoint', { integration_id: integration })).status).toBe(400);
    const [row] = await q(`SELECT metadata FROM public.channel_integrations WHERE id = $1`, [integration]);
    expect((row.metadata as Record<string, unknown>).yahoo_last_spam_uid).toBe(42);
    await post('/yahoo/reschedule-poll', { integration_id: integration, workspace_id: ws, email_address: 'support@acme.test', since_uid: 7, spam_since_uid: 42 });
    const [job] = await q(`SELECT payload FROM public.channel_jobs WHERE job_type = 'yahoo_poll_inbox' AND integration_id = $1 AND status = 'pending'`, [integration]);
    expect(job.payload).toMatchObject({ since_uid: 7, spam_since_uid: 42 });
  });

  it('keeps each watermark with the numbering it was read under', async () => {
    expect((await post('/yahoo/poll-checkpoint', { integration_id: integration, last_uid: 7, uid_validity: 200, last_spam_uid: 43, spam_uid_validity: 300 })).status).toBe(200);
    // A worker from before the numbering was reported still moves its checkpoint.
    expect((await post('/yahoo/poll-checkpoint', { integration_id: integration, last_uid: 8 })).status).toBe(200);
    const [row] = await q(`SELECT metadata FROM public.channel_integrations WHERE id = $1`, [integration]);
    expect(row.metadata).toMatchObject({ yahoo_last_uid: 8, yahoo_uid_validity: 200, yahoo_last_spam_uid: 43, yahoo_spam_uid_validity: 300 });
    await q(`DELETE FROM public.channel_jobs WHERE job_type = 'yahoo_poll_inbox' AND integration_id = $1`, [integration]);
    await post('/yahoo/reschedule-poll', {
      integration_id: integration, workspace_id: ws, email_address: 'support@acme.test',
      since_uid: 8, uid_validity: 200, spam_since_uid: 43, spam_uid_validity: 300,
    });
    const [job] = await q(`SELECT payload FROM public.channel_jobs WHERE job_type = 'yahoo_poll_inbox' AND integration_id = $1 AND status = 'pending'`, [integration]);
    expect(job.payload).toMatchObject({ since_uid: 8, uid_validity: 200, spam_since_uid: 43, spam_uid_validity: 300 });
  });

  it('serves a queued reply\'s file only for that message, and says when it is gone', async () => {
    const key = stagedKey(ws);
    const { messageId } = await inbox.composeReply(config, ws, owner, reply({
      subject: 'With a file', attachments: [{ storageKey: key, filename: 'f.pdf', contentType: 'application/pdf', sizeBytes: 3 }],
    }), 'yahoo');
    const [att] = await q(`SELECT id FROM public.email_attachments WHERE message_id = $1`, [messageId]);
    const elsewhere = await inbox.composeReply(config, ws, owner, reply({ subject: 'Another' }), 'yahoo');
    expect((await post('/mail/outbound-attachment', { email_message_id: elsewhere.messageId, attachment_id: att.id })).status).toBe(410);
    // The key was never written to storage (this test stages nothing): gone, which no retry fixes.
    expect((await post('/mail/outbound-attachment', { email_message_id: messageId, attachment_id: att.id })).status).toBe(410);

    // Once stored (local storage, this database's default), its bytes come back.
    const file = join('/tmp/storage', key);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'PDF');
    try {
      const res = await fetch(`${core.url}/internal/channels/mail/outbound-attachment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}`, 'X-Core-Internal-Secret': SECRET },
        body: JSON.stringify({ email_message_id: messageId, attachment_id: att.id }),
      });
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('PDF');
    } finally {
      rmSync(file, { force: true });
    }
  });

  it('an address connected later and let go of keeps its row and its mail apart', async () => {
    const [{ installation_id: installation }] = await q(`SELECT installation_id FROM public.channel_integrations WHERE id = $1`, [integration]);
    const [{ id: later }] = await q(
      `INSERT INTO public.channel_integrations (workspace_id, installation_id, provider, public_integration_id, status, username, created_at)
       VALUES ($1, $2, 'yahoo', $3, 'disconnected', 'later@acme.test', now() + interval '1 hour') RETURNING id`,
      [ws, installation, `yh-${randomUUID().slice(0, 8)}`],
    );
    const [{ id: theirs }] = await q(
      `INSERT INTO public.email_threads (workspace_id, integration_id, provider, external_thread_id, subject, is_read, last_message_at)
       VALUES ($1, $2, 'yahoo', '<later@acme.test>', 'Of the later address', false, now()) RETURNING id`, [ws, later],
    );
    // The row that holds an account is the mailbox, whatever row is newest.
    expect((await inbox.listMailboxes(config, ws)).map((m) => [m.provider, m.address])).toEqual([['yahoo', 'support@acme.test']]);
    const { threads } = await inbox.listThreads(config, ws);
    expect(threads.length).toBeGreaterThan(0);
    expect(threads.map((t) => t.id)).not.toContain(theirs);
    await expect(inbox.getThread(config, ws, theirs as string)).rejects.toMatchObject({ code: 'email_thread_not_found' });
    await inbox.setThreadRead(config, ws, theirs as string, true);
    expect((await q(`SELECT is_read FROM public.email_threads WHERE id = $1`, [theirs]))[0].is_read).toBe(false);
    await inbox.setThreadRead(config, ws, threads[0].id, true);
    expect((await q(`SELECT is_read FROM public.email_threads WHERE id = $1`, [threads[0].id]))[0].is_read).toBe(true);
  });
});
