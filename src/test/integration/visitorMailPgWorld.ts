/**
 * A workspace that mails its visitors, for the suites of those mails on a
 * real PostgreSQL (docs/visitor-widget/P6.md §9): a database of the whole
 * migration chain, its registered website, visitors with an address, the real
 * email core, outbox, plan and widget routes. Two things stand in, by each
 * suite's vi.mock of them with what is exported here: the provider's door
 * (`sink`: nothing leaves the process) and the platform's own switch of
 * visitor mail (`platform`), which ships off.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import type { ServerConfig } from '../../../server/config';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

export type Row = Record<string, unknown>;
export type Answer = { status: number; body: Row; text: string; headers: Record<string, string> };
export const SITE = 'https://acme.io';
/** Typed or written in every chat of this world; no mail but a transcript may hold it. */
export const TYPED = 'SECRET-4471';

export interface SentMail { to: string; subject: string; html: string; text: string; headers: Record<string, string> }
export const sink = {
  /** What the provider answers next; 'ok' when nothing is queued. */
  answers: [] as Array<'ok' | 'timeout' | 'rejected'>,
  mails: [] as SentMail[],
};
/** For vi.mock('…/server/services/email/providers/resend.js'). */
export const sinkModule = {
  resendAdapter: {
    name: 'resend',
    send: async (_config: unknown, mail: SentMail) => {
      const answer = sink.answers.shift() ?? 'ok';
      if (answer === 'timeout') return { success: false, provider: 'resend', errorCode: 'timeout', permanent: false, error: 'timeout: the provider did not answer' };
      if (answer === 'rejected') return { success: false, provider: 'resend', errorCode: 'rejected', permanent: true, error: 'rejected: the provider refused the message' };
      sink.mails.push({ to: mail.to, subject: mail.subject, html: mail.html, text: mail.text, headers: mail.headers });
      return { success: true, provider: 'resend', id: `m-${sink.mails.length}` };
    },
  },
};

export const platform = { on: true };
/** For vi.mock('…/shared/visitorEmail'): its two exports, the switch as `platform` says. */
export const visitorEmailModule = {
  get VISITOR_EMAIL_FEATURES_ENABLED() { return platform.on; },
  VISITOR_EMAIL_TEMPLATE_OPTIONS: ['transcriptEmail'],
};

export interface MailChat { id: string; contact: string; visitor: string; session: string; ws: string; email: string | null }
export interface ChatOver {
  /** Theirs and confirmed; null: none. */
  email?: string | null;
  /** The address is only what they typed. */
  claimed?: boolean;
  ws?: string;
  /** What the widget spoke when they wrote. */
  said?: string;
  browser?: string;
  page?: string;
  metadata?: Row;
}

export interface VisitorMailPgWorld {
  base: FullChainDatabase;
  config: ServerConfig;
  ws: string;
  owner: string;
  q(sql: string, params?: unknown[]): Promise<Row[]>;
  /** A signed visitor's conversation, in which they wrote. */
  chat(over?: ChatOver): Promise<MailChat>;
  says(chat: Pick<MailChat, 'id'>, who: 'contact' | 'agent' | 'ai' | 'system', ago: string, metadata?: Row, body?: string): Promise<string>;
  visit(method: 'get' | 'post', path: string, by: { visitor?: string | null; ws?: string; body?: Row }): Promise<Answer>;
  /** What the queue holds of one template, oldest first. */
  queue(slug: string): Promise<Row[]>;
  /** Sends what the queue has now. */
  drain(): Promise<number>;
  /** Uses counted per limit of these scopes. */
  uses(scope: string): Promise<number>;
  /** Drops what the process remembers of plans, settings and sites, and of who asked how often. */
  forget(): void;
  /** With a plan of only what is named, for one block. */
  onPlan(entitlements: Row, run: () => Promise<void>): Promise<void>;
  close(): Promise<void>;
}

export async function createVisitorMailPgWorld(dsn: string, name: string): Promise<VisitorMailPgWorld> {
  const base = await createFullChainDatabase(dsn, `${name}_${Date.now()}`);
  const q = async (sql: string, params: unknown[] = []) => (await base.db.query(sql, params)).rows as Row[];
  const [ws, owner] = [randomUUID(), randomUUID()];
  await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@acme.io', 'Sara')`, [owner]);
  await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `acme-${ws.slice(0, 8)}`, owner]);
  await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
  await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true) ON CONFLICT DO NOTHING`, [ws]);
  await q(`INSERT INTO public.workspace_domains (workspace_id, domain, verified, is_primary) VALUES ($1, 'acme.io', true, true)`, [ws]);
  await q(`UPDATE public.platform_settings SET region_mode = 'multi', active_locales = ARRAY['en', 'fa', 'tr']`);
  await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('default_email_provider', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    [JSON.stringify({ provider_name: 'resend', config: { api_key: 're_test', from_email: 'no-reply@example.test', from_name: 'Sender' } })]);

  Object.assign(process.env, {
    DATABASE_URL: base.url,
    PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
    PLUGIN_SECRETS_MASTER_KEY: 'e'.repeat(64),
    SUPABASE_URL: 'https://legacy-project.supabase.co',
    SUPABASE_ANON_KEY: 'legacy-anon-key-value',
    SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
    CORS_ORIGINS: 'http://127.0.0.1',
    // Every plan key on; onPlan() takes them away.
    SELF_HOST_BILLING_MODE: 'unlimited',
  });
  delete process.env.DATABASE_MODE;
  const config: ServerConfig = (await import('../../../server/config.js')).loadConfig();
  const { widgetRouter } = await import('../../../server/routes/widget.js');
  const { visitorEmailUnsubscribeRouter } = await import('../../../server/routes/visitorEmailUnsubscribe.js');
  const { createSessionToken } = await import('../../../server/services/widget/security.js');
  const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
  const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
  const { __resetWidgetOriginCaches } = await import('../../../server/services/widget/public.js');
  const { __resetWidgetRateLimitsForTests } = await import('../../../server/services/widget/security.js');
  const { invalidateRegisteredWebsiteCache } = await import('../../../server/services/callCenter/callWidgetDomains.js');
  const { invalidatePlatformRegionCache } = await import('../../../server/services/platformRegion.js');
  const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
  const { __resetEmailQuotaMemoryForTests } = await import('../../../server/services/email/sendQuota.js');
  const { drainEmailOutbox } = await import('../../../server/services/email/outbox.js');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
  app.use('/api/widget', widgetRouter);
  app.use('/api/visitor-email/unsubscribe', visitorEmailUnsubscribeRouter);
  const now = Math.floor(Date.now() / 1000);
  let visits = 0;

  const forget = () => {
    __resetWidgetConfigCachesForTests();
    __resetWidgetOriginCaches();
    __resetWidgetRateLimitsForTests();
    invalidateRegisteredWebsiteCache();
    invalidatePlatformRegionCache();
    clearEntitlementCache();
    __resetEmailQuotaMemoryForTests();
  };
  const says: VisitorMailPgWorld['says'] = async (chat, who, ago, metadata = {}, body = `${TYPED} ${who}`) => String((await q(
    `INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, metadata, created_at)
     VALUES ($1, $2::sender_type, $3, $4, $5::jsonb, now() - $6::interval) RETURNING id`,
    [chat.id, who, who === 'agent' ? owner : null, body, JSON.stringify(metadata), ago]))[0].id);

  return {
    base, config, ws, owner, q, says, forget,
    async chat(over = {}) {
      const at = over.ws ?? ws;
      const [visitor, contact, session, id] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      const email = over.email === undefined ? `v-${contact.slice(0, 8)}@mail.io` : over.email;
      await q(`INSERT INTO public.contacts (id, workspace_id, name, email, metadata) VALUES ($1, $2, $3, $4, $5)`,
        [contact, at, `${TYPED} name`, email, JSON.stringify({ visitor_id: visitor, ...(over.claimed ? { unverified_email: email } : {}) })]);
      await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id, contact_id, current_page, language) VALUES ($1, $2, $3, $4, $5, $6)`,
        [session, at, visitor, contact, over.page ?? `https://www.acme.io/${TYPED}?token=${TYPED}`, over.browser ?? 'en-US']);
      await q(`INSERT INTO public.conversations (id, workspace_id, status, contact_id, visitor_session_id, metadata) VALUES ($1, $2, 'open', $3, $4, $5)`,
        [id, at, contact, session, JSON.stringify({ visitor_id: visitor, ...over.metadata })]);
      await says({ id }, 'contact', '20 minutes', over.said ? { ui_language: over.said } : {});
      return { id, contact, visitor, session, ws: at, email };
    },
    visit(method, path, by) {
      const at = by.ws ?? ws;
      // A visitor's address of its own each time: the widget's limits count by it too.
      visits += 1;
      let r = request(app)[method](path).set('Origin', SITE).set('X-Widget-Token', createSessionToken(at, SITE)).set('X-Forwarded-For', `45.33.${41 + (visits >> 8)}.${visits & 255}`);
      if (by.visitor) r = r.set('x-widget-visitor', issueVisitorCredential({ v: by.visitor, w: at, iat: now, exp: now + 3600 }));
      return (by.body ? r.send(by.body) : r) as unknown as Promise<Answer>;
    },
    queue: (slug) => q(`SELECT id, status, attempts, dedupe_key, give_up_at, last_error_code, last_error, payload IS NULL AS emptied FROM public.email_outbox WHERE template_slug = $1 ORDER BY created_at, id`, [slug]),
    drain: () => drainEmailOutbox(config, { runMaintenance: false }),
    uses: async (scope) => Number((await q(`SELECT coalesce(sum(hits), 0)::int AS n FROM public.email_send_quota WHERE scope = $1`, [scope]))[0].n),
    async onPlan(entitlements, run) {
      const set = (unlimited: boolean) => {
        process.env.SELF_HOST_BILLING_MODE = unlimited ? 'unlimited' : 'plans';
        (config as { selfHostBillingUnlimited: boolean }).selfHostBillingUnlimited = unlimited;
        forget();
      };
      const [plan] = await q(`INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, entitlements) VALUES ('P', $1, '{}', '{}', true, $2) RETURNING id`,
        [`p-${randomUUID()}`, JSON.stringify(entitlements)]);
      await q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
        VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
        ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [ws, plan.id]);
      set(false);
      try { await run(); } finally { set(true); }
    },
    async close() {
      await (await import('../../../server/db/index.js')).closeDataLayer();
      await base.drop();
    },
  };
}

/** What `ok` waits for is written after the answer: up to about four seconds. */
export async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean): Promise<T> {
  let value = await read();
  for (let i = 0; i < 80 && !ok(value); i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    value = await read();
  }
  return value;
}
