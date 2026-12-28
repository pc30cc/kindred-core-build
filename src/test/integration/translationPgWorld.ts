/**
 * A workspace with a website conversation in two languages, for the
 * translation suites on a real PostgreSQL: a database of the whole migration
 * chain, the real AI Agent and conversation routes behind real sessions, the
 * real billing, and a fake AI Runtime as the only provider.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { startFakeAiRuntime, type FakeAiRuntime } from '../../../e2e/harness/fakeAiRuntime';
import type { ServerConfig } from '../../../server/config';
import { listCapabilities } from '../../../server/services/billing/capabilityRegistry';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

export type Row = Record<string, unknown>;
export const PROVIDER = 'openai';
export const MODEL = 'model-one';
export const NEXT_MODEL = 'model-two';
/** The entitlements of a plan that has everything but this one key. */
export const everyPlanKeyBut = (key: string): Row =>
  Object.fromEntries(listCapabilities().filter((cap) => cap.type !== 'limit' && cap.key !== key).map((cap) => [cap.key, true]));

export interface TranslationPgWorld {
  base: FullChainDatabase;
  ai: FakeAiRuntime;
  config: ServerConfig;
  app: express.Express;
  ws: string;
  owner: string;
  q(sql: string, params?: unknown[]): Promise<Row[]>;
  count(sql: string, params?: unknown[]): Promise<number>;
  /** A website conversation with translation on, its visitor (who left an address) writing German. */
  chat(over?: { on?: boolean }): Promise<string>;
  says(conversation: string, body: string, sender?: 'contact' | 'agent'): Promise<string>;
  /** A price per million tokens, in and out. */
  price(model: string, input: string, output: string): Promise<void>;
  /** Drops what the billing and routing caches hold. */
  forget(): Promise<void>;
  get(path: string): request.Test;
  post(path: string, body: Row): request.Test;
  send(method: 'put' | 'patch' | 'delete', path: string, body: Row): request.Test;
  close(): Promise<void>;
}

export async function createTranslationPgWorld(dsn: string, name: string): Promise<TranslationPgWorld> {
  const base = await createFullChainDatabase(dsn, `${name}_${Date.now()}`);
  const ai = await startFakeAiRuntime();
  const [ws, owner] = [randomUUID(), randomUUID()];
  const q = async (sql: string, params: unknown[] = []) => (await base.db.query(sql, params)).rows as Row[];
  await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner@example.test')`, [owner]);
  await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@example.test', 'Owner') ON CONFLICT (id) DO UPDATE SET full_name = 'Owner'`, [owner]);
  await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, `shop-${ws.slice(0, 8)}`, owner]);
  await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
  await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true) ON CONFLICT DO NOTHING`, [ws]);
  await q(`UPDATE public.profiles SET chat_reading_language = 'tr' WHERE id = $1`, [owner]);
  await q(
    `INSERT INTO public.app_runtime_config (key, value) VALUES ('default_ai_provider', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    [JSON.stringify({ provider_name: PROVIDER, config: { api_key: 'fake-key', model: MODEL, fallback_models: [NEXT_MODEL] } })],
  );

  Object.assign(process.env, {
    DATABASE_URL: base.url,
    PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
    SUPABASE_URL: 'https://legacy-project.supabase.co',
    SUPABASE_ANON_KEY: 'legacy-anon-key-value',
    SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
    CORS_ORIGINS: 'http://127.0.0.1',
    AI_RUNTIME_URL: ai.url,
    AI_RUNTIME_INTERNAL_SECRET: ai.secret,
    // Every plan key on; a suite about the plan turns it off for itself.
    SELF_HOST_BILLING_MODE: 'unlimited',
  });
  delete process.env.DATABASE_MODE;
  const config: ServerConfig = (await import('../../../server/config.js')).loadConfig();
  const { aiAgentRouter } = await import('../../../server/routes/ai-agent/index.js');
  const { conversationsRouter } = await import('../../../server/routes/conversations.js');
  const { createSession } = await import('../../../server/services/auth/sessions.js');
  const { invalidateLocal } = await import('../../../server/lib/cacheBus.js');
  const { resetAiHealth, resetAiIdempotency } = await import('../../../server/services/ai/index.js');
  const { __resetTranslationLimits } = await import('../../../server/services/translation/translate.js');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
  app.use('/api/ai-agent', aiAgentRouter);
  app.use('/api/conversations', conversationsRouter);
  const token = (await createSession(config as never, { userId: owner, email: 'owner@example.test' })).token;
  const auth = { Authorization: `Bearer ${token}` };

  return {
    base, ai, config, app, ws, owner, q,
    count: async (sql, params = []) => Number((await q(sql, params))[0].n),
    async chat({ on = true } = {}) {
      const [contact, session, id] = [randomUUID(), randomUUID(), randomUUID()];
      await q(`INSERT INTO public.contacts (id, workspace_id, name, email) VALUES ($1, $2, 'Visitor', $3)`, [contact, ws, `v-${contact.slice(0, 8)}@mail.example`]);
      await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id, current_page, language) VALUES ($1, $2, $3, 'https://shop.example/', 'de')`, [session, ws, `v-${contact}`]);
      await q(`INSERT INTO public.conversations (id, workspace_id, status, contact_id, visitor_session_id) VALUES ($1, $2, 'open', $3, $4)`, [id, ws, contact, session]);
      if (on) await q(`INSERT INTO public.conversation_translation_settings (conversation_id, workspace_id, enabled, visitor_language, created_by, updated_by) VALUES ($1, $2, true, 'de', $3, $3)`, [id, ws, owner]);
      return id;
    },
    async says(conversation, body, sender = 'contact') {
      return (await q(
        `INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body) VALUES ($1, $2::sender_type, $3, $4) RETURNING id`,
        [conversation, sender, sender === 'agent' ? owner : null, body]))[0].id as string;
    },
    async price(model, input, output) {
      const [card] = await q(`INSERT INTO public.ai_rate_cards (provider, model_key) VALUES ($1, $2) RETURNING id`, [PROVIDER, model]);
      for (const [type, amount] of [['INPUT_TOKENS', input], ['OUTPUT_TOKENS', output]]) {
        await q(`INSERT INTO public.ai_rate_card_components (rate_card_id, component_type, unit_amount) VALUES ($1, $2, $3)`, [card.id, type, amount]);
      }
    },
    async forget() {
      invalidateLocal(['all']);
      resetAiHealth();
      resetAiIdempotency();
      __resetTranslationLimits();
    },
    get: (path) => request(app).get(path).set(auth),
    post: (path, body) => request(app).post(path).set(auth).send(body),
    send: (method, path, body) => request(app)[method](path).set(auth).send(body),
    async close() {
      await ai.close();
      await base.drop();
    },
  };
}
