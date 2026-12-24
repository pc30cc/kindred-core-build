/**
 * Channels runtime guardrails.
 *
 * These assertions encode the delivery contract we must not regress:
 *  - the Gateway acknowledges only PERMANENT failures (everything else must
 *    be retried by the provider, otherwise messages are silently lost);
 *  - the Channels Worker never writes canonical business tables.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { classifyCoreResponse } from '../../../channels/delivery.js';

describe('gateway delivery classification', () => {
  it('acknowledges successful ingest', () => {
    expect(classifyCoreResponse(202, null)).toBe('ack');
    expect(classifyCoreResponse(200, null)).toBe('ack');
  });

  it('retries every server-side failure', () => {
    for (const status of [500, 502, 503, 504]) {
      expect(classifyCoreResponse(status, null)).toBe('retry');
    }
  });

  it('retries our own auth/config breakage instead of dropping the update', () => {
    expect(classifyCoreResponse(401, null)).toBe('retry');
    expect(classifyCoreResponse(403, null)).toBe('retry');
    expect(classifyCoreResponse(404, null)).toBe('retry');
    expect(classifyCoreResponse(400, 'some_new_unclassified_error')).toBe('retry');
  });

  it('acknowledges only explicitly permanent conditions', () => {
    expect(classifyCoreResponse(404, 'unknown_integration')).toBe('ack');
    expect(classifyCoreResponse(410, 'integration_disconnected')).toBe('ack');
    expect(classifyCoreResponse(400, 'invalid_payload')).toBe('ack');
  });
});

describe('worker boundary', () => {
  const workerSource = readFileSync(resolve(process.cwd(), 'worker/channels/index.ts'), 'utf8');
  const inboundSource = readFileSync(
    resolve(process.cwd(), 'server/services/channels/inboundProcessing.ts'),
    'utf8',
  );
  const outboundSource = readFileSync(
    resolve(process.cwd(), 'server/services/channels/outbound.ts'),
    'utf8',
  );
  const aiResponderSource = readFileSync(
    resolve(process.cwd(), 'server/services/ai-agent/responder.ts'),
    'utf8',
  );
  const outboundMigrationSource = readFileSync(
    resolve(process.cwd(), 'database/migrations/051_fix_channel_ai_outbox.sql'),
    'utf8',
  );
  const telegramRuntimeSource = readFileSync(
    resolve(process.cwd(), 'server/services/channels/telegram/runtime.ts'),
    'utf8',
  );
  const chatRoutingSource = readFileSync(
    resolve(process.cwd(), 'server/services/chatRouting.ts'),
    'utf8',
  );
  const providerOperationsSource = readFileSync(
    resolve(process.cwd(), 'worker/channels/providerOperations.ts'),
    'utf8',
  );
  const ensureConversationMigrationSource = readFileSync(
    resolve(process.cwd(), 'database/migrations/071_atomic_inbound_conversation_getorcreate.sql'),
    'utf8',
  );
  const telegramOfflineDeliverySource = readFileSync(
    resolve(process.cwd(), 'server/services/channels/telegram/offlineDelivery.ts'),
    'utf8',
  );
  const aiResponderSourceForOffline = readFileSync(
    resolve(process.cwd(), 'server/services/ai-agent/responder.ts'),
    'utf8',
  );

  it('never writes canonical business tables', () => {
    const canonicalTables = ['contacts', 'conversations', 'conversation_messages', 'contact_channels'];
    for (const table of canonicalTables) {
      expect(workerSource).not.toContain(`.from('${table}')`);
    }
  });

  it('only touches channel runtime tables directly', () => {
    const allowed = new Set([
      'channel_integrations', 'plugin_secrets', 'channel_worker_heartbeats', 'workspace_plugin_installations',
    ]);
    const used = [...workerSource.matchAll(/\.from\('([a-z_]+)'\)/g)].map((m) => m[1]);
    for (const table of used) expect(allowed).toContain(table);
    // The plugin's switch is Core's to write: the worker only looks at it.
    const switchUses = [...workerSource.matchAll(/\.from\('workspace_plugin_installations'\)\s*\.(\w+)/g)].map((m) => m[1]);
    expect(switchUses).toEqual(['select']);
  });

  it('a first message, reply or connect after a quiet spell waits seconds, not half a minute', () => {
    const ceiling = /CHANNELS_MAX_IDLE_POLL_MS \|\| '(\d+)'/.exec(workerSource)?.[1];
    expect(Number(ceiling)).toBeGreaterThan(0);
    expect(Number(ceiling)).toBeLessThanOrEqual(5_000);
  });

  it('reports delivery outcomes through Core, not by direct message updates', () => {
    expect(workerSource).toContain('/internal/channels/outbound-result');
  });

  it('keeps channel conversation creation aligned with the deployed schema', () => {
    // Creation moved into the atomic public.ensure_active_conversation RPC
    // (migration 071). The schema contract is unchanged: channel identity
    // lives in `metadata`, there is no `conversations.channel` column.
    expect(inboundSource).toContain("sb.rpc('ensure_active_conversation'");
    const rpcArgs = inboundSource.match(
      /sb\.rpc\('ensure_active_conversation',\s*\{([\s\S]*?)\n\s*\}\);/,
    )?.[1] ?? '';
    expect(rpcArgs).toContain('p_metadata:');
    expect(rpcArgs).toContain('channel: input.provider,');
    const sqlInsert = ensureConversationMigrationSource.match(
      /INSERT INTO public\.conversations\s*\(([\s\S]*?)\)/,
    )?.[1] ?? '';
    expect(sqlInsert).toContain('metadata');
    expect(sqlInsert).not.toMatch(/(^|,)\s*channel\s*(,|$)/);
  });


  it('does not acknowledge conversation creation failures as ignored', () => {
    expect(inboundSource).not.toContain("last_error: 'conversation_creation_failed'");
    expect(inboundSource).toContain('throw new Error(`conversation creation failed:');
  });

  it('does not query the removed conversations.channel column', () => {
    expect(outboundSource).not.toContain(".select('metadata, channel')");
    expect(outboundSource).toContain(".select('metadata')");
  });

  it('reconciles AI replies with the channel outbox', () => {
    expect(aiResponderSource).toContain('await ensureOutboundIntent(config, {');
    expect(aiResponderSource).toContain('messageId: row.id');
  });

  it('enqueues agent, bot, and AI replies from conversation metadata', () => {
    expect(outboundMigrationSource).toContain("NOT IN ('agent', 'bot', 'ai')");
    expect(outboundMigrationSource).toContain("COALESCE(c_metadata->>'channel', '') <> 'telegram'");
    expect(outboundMigrationSource).not.toMatch(/SELECT\s+workspace_id,\s*channel,/);
  });

  it('delivers routing notices explicitly except through Telegram generic routing', () => {
    expect(chatRoutingSource).toContain('await dispatchOutboundIfChannelConversation(config, {');
    expect(chatRoutingSource).toContain("kind: 'routing_no_agent_available'");
    // Bot channels (telegram | bale) share the provider-agnostic guard.
    expect(chatRoutingSource).toContain("!isBotProvider(String(metadata.channel || ''))");
  });

  it('never sends the offline notice twice to a Telegram visitor', () => {
    expect(chatRoutingSource).toContain('maybeQueueTelegramOfflineScreen');
    // Bot channels (telegram | bale) share the provider-agnostic guard.
    expect(chatRoutingSource).toContain("!isBotProvider(String(metadata.channel || ''))");
    expect(chatRoutingSource).toContain("channel_delivery_skip: 'true'");
    expect(chatRoutingSource).not.toContain('telegramOfflineScreenJustSent');
    expect(telegramOfflineDeliverySource).toContain('if (Date.now() - lastAt < cooldown) return true;');
  });

  // The behavioral proof that routing cannot erase a concurrent
  // offline-screen claim lives in src/test/channels/chatRoutingMetadata.test.ts.
  it('never writes a whole conversations.metadata document from routing', () => {
    expect(chatRoutingSource).toContain('patchConversationMetadata(config, conversationId, {');
    expect(chatRoutingSource).not.toMatch(/\.from\('conversations'\)[\s\S]{0,120}\.update\(\{\s*metadata/);
  });

  it('claims the Telegram offline screen before enqueueing it', () => {
    expect(telegramOfflineDeliverySource).toContain(".eq('metadata', JSON.stringify(metadata))");
    expect(telegramOfflineDeliverySource).toContain('telegram_offline_notice_claim: claimId');
    expect(telegramOfflineDeliverySource.indexOf(".update({ metadata: nextMetadata })"))
      .toBeLessThan(telegramOfflineDeliverySource.indexOf('await enqueueProviderActions'));
  });

  it('applies the offline keyboard immediately without a typing delay', () => {
    expect(telegramOfflineDeliverySource).toContain('replyMarkup: screen.replyMarkup');
    expect(telegramOfflineDeliverySource).toContain('typing: false');
  });

  it('suppresses the plain AI handoff delivery after the Telegram screen wins', () => {
    expect(aiResponderSourceForOffline).toContain('offlineScreenQueued');
    expect(aiResponderSourceForOffline).toContain("channel_delivery_skip: 'true'");
    expect(aiResponderSourceForOffline).toContain('if (!offlineScreenQueued && !stopped)');
    expect(aiResponderSourceForOffline).toContain('resolvedVisitorBody: input.body');
    expect(telegramOfflineDeliverySource).toContain('bodyConfirmsOffline');
  });

  it('treats a handed-off Telegram conversation as having no AI responder', () => {
    expect(telegramRuntimeSource).toContain("aiState === 'needs_human'");
    expect(telegramRuntimeSource).toContain("const aiAllowed = mode === 'ai_first' && !waitingForHuman;");
  });

  it('retries failed Telegram screen delivery instead of acknowledging it', () => {
    expect(providerOperationsSource).toContain("if (kind === 'answer_callback')");
    expect(providerOperationsSource).toContain('throw err;');
  });
});
