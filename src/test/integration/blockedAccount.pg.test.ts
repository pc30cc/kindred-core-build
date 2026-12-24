// @vitest-environment node
/**
 * An account the platform blocked (Super Admin → Users → Block) works for no
 * workspace while it is blocked, against a database built by the whole chain,
 * through the real data layer and the real admin route:
 *
 *   - its open and pending chats go back to routing at once, in every
 *     workspace, and its call center status reads offline;
 *   - it is given no chat and no call, keeps no chat it still holds, and is
 *     not what makes the widget say somebody is there;
 *   - it hears nothing of its workspaces by push or by e-mail, a mail queued
 *     before the block included, and no colleague can ring it;
 *   - its colleagues are as they were, and an unblock ends all of it.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('a blocked account works for no workspace', () => {
  let chain: FullChainDatabase;
  let config: never;
  let app: express.Express;
  let adminToken = '';
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];

  async function person(name: string): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)`, [id, `${name}-${id.slice(0, 6)}@test.local`, name]);
    await q(`INSERT INTO public.user_credentials (user_id, password_hash) VALUES ($1, 'x')`, [id]);
    return id;
  }
  /** A workspace of `owner` with these agents, all of them available for calls. */
  async function workspace(owner: string, agents: string[]): Promise<string> {
    const ws = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', $2, $3)`, [ws, `w-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    for (const agent of agents) {
      await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'agent')`, [ws, agent]);
      await q(`INSERT INTO public.call_center_agent_presence (workspace_id, user_id, status) VALUES ($1, $2, 'available')`, [ws, agent]);
    }
    return ws;
  }
  const chat = async (ws: string, holder: string, status = 'open') => String((await one(
    `INSERT INTO public.conversations (workspace_id, status, assigned_to, metadata) VALUES ($1, $2, $3, '{}') RETURNING id`, [ws, status, holder])).id);
  const holder = async (id: string) => (await one(`SELECT assigned_to FROM public.conversations WHERE id = $1`, [id])).assigned_to;
  const block = (userId: string, blocked: boolean) =>
    request(app).post('/api/admin/block-user').set({ Authorization: `Bearer ${adminToken}` }).send({ userId, blocked });
  async function eventually(ok: () => Promise<boolean>): Promise<boolean> {
    for (let i = 0; i < 100; i += 1) {
      if (await ok()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  }

  /** Who each part of the platform would give work or news to, of `ids`. */
  async function reached(ws: string, ids: string[]): Promise<Record<string, string[]>> {
    const { resolveRoutingCandidates, resolveChatRoutingPool, resolveChatRoutingMember } = await import('../../../server/services/calls/departments.js');
    const { loadWorkspaceAvailabilityPrefs } = await import('../../../server/services/widget/customerAvailability.js');
    const { answeringOperators } = await import('../../../server/services/callCenter/operators.js');
    const { assertAssignableAgent } = await import('../../../server/services/callCenter/departments.js');
    const { checkAssignmentTarget } = await import('../../../server/services/conversationAssignment.js');
    const { resolveRecipients } = await import('../../../server/services/push/recipients.js');
    const { audienceFor } = await import('../../../server/services/notificationEmail/producers.js');
    const { isActiveMember } = await import('../../../server/services/calls/teamCallPeople.js');
    const each = async (ok: (id: string) => Promise<boolean>) => {
      const out: string[] = [];
      for (const id of ids) if (await ok(id)) out.push(id);
      return out;
    };
    const of = (list: string[]) => ids.filter((id) => list.includes(id));
    return {
      calls: of((await resolveRoutingCandidates(config, ws, 'audio')).user_ids),
      chats: of((await resolveChatRoutingPool(config, ws)).team),
      keepsChat: await each(async (id) => (await resolveChatRoutingMember(config, ws, id))?.suspended === false),
      widget: of((await loadWorkspaceAvailabilityPrefs(config, ws)).chatMemberIds),
      desk: of((await answeringOperators(config, ws)).map((m) => m.user_id)),
      assignable: await each((id) => assertAssignableAgent(config, { workspaceId: ws, agentId: id }).then(() => true, () => false)),
      byHand: await each(async (id) => (await checkAssignmentTarget(config, ws, randomUUID(), id)).ok),
      push: of((await resolveRecipients(config, { workspaceId: ws, assignedTo: null, eventType: 'mention', mentionedUserIds: ids })).map((r) => r.userId)),
      mail: of(await audienceFor(config, ws, 'unread_messages')),
      colleague: await each((id) => isActiveMember(config, ws, id)),
    };
  }
  const everywhere = (ids: string[]) => Object.fromEntries(
    ['calls', 'chats', 'keepsChat', 'widget', 'desk', 'assignable', 'byHand', 'push', 'mail', 'colleague'].map((k) => [k, ids]));

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `blockedaccount_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    await q(`UPDATE public.platform_settings SET region_mode = 'multi'`);
    await q(`INSERT INTO public.notification_email_settings (id, enabled, unread_messages_enabled) VALUES (true, true, true)
             ON CONFLICT (id) DO UPDATE SET enabled = true, unread_messages_enabled = true`);
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
    const { adminRouter } = await import('../../../server/routes/admin.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/admin', adminRouter);
    const admin = await person('admin');
    await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [admin]);
    adminToken = (await createSession(config, { userId: admin, email: 'admin@test.local' })).token;
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('is given nothing, holds nothing and hears nothing until it is unblocked', { timeout: 30_000 }, async () => {
    const [owner, blocked, colleague] = [await person('owner'), await person('blocked'), await person('colleague')];
    const ws = await workspace(owner, [blocked, colleague]);
    const second = await workspace(colleague, [blocked]);
    expect(await reached(ws, [blocked, colleague])).toEqual(everywhere([blocked, colleague]));

    const [open, pending, elsewhere] = [await chat(ws, blocked), await chat(ws, blocked, 'pending'), await chat(second, blocked)];
    const [resolved, theirs] = [await chat(ws, blocked, 'resolved'), await chat(ws, colleague)];
    const job = String((await one(
      `INSERT INTO public.notification_email_jobs (user_id, workspace_id, type, dedupe_key) VALUES ($1, $2, 'unread_messages', $3) RETURNING id`,
      [blocked, ws, randomUUID()])).id);

    expect((await block(blocked, true)).status).toBe(200);
    expect(await reached(ws, [blocked, colleague])).toEqual(everywhere([colleague]));

    expect(await eventually(async () => (await holder(open)) !== blocked && (await holder(pending)) !== blocked && (await holder(elsewhere)) !== blocked)).toBe(true);
    expect(await holder(resolved)).toBe(blocked);
    expect(await holder(theirs)).toBe(colleague);
    expect(await q(`SELECT DISTINCT status FROM public.call_center_agent_presence WHERE user_id = $1`, [blocked])).toEqual([{ status: 'offline' }]);
    expect((await one(`SELECT status FROM public.call_center_agent_presence WHERE user_id = $1`, [colleague])).status).toBe('available');

    const { dispatchNotificationEmails } = await import('../../../server/services/notificationEmail/dispatcher.js');
    await dispatchNotificationEmails(config);
    expect(await one(`SELECT status, last_error FROM public.notification_email_jobs WHERE id = $1`, [job]))
      .toEqual({ status: 'skipped', last_error: 'account blocked' });

    expect((await block(blocked, false)).status).toBe(200);
    expect(await reached(ws, [blocked, colleague])).toEqual(everywhere([blocked, colleague]));
  });
});
