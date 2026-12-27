/**
 * What the translation suites share: the two functions of migration 461b on
 * the in-memory service client (src/test/conversations/fakeServiceDb.ts; the
 * real ones are pinned by src/test/integration/messageTranslation461b.pg.test.ts)
 * and one workspace with a website conversation.
 */
import { randomUUID } from 'node:crypto';
import type { FakeServiceDb, Row } from '../conversations/fakeServiceDb';

export const WS = '11111111-1111-4111-8111-111111111111';
export const SARA = '22222222-2222-4222-8222-222222222222';
export const ALI = '33333333-3333-4333-8333-333333333333';
export const MODEL = 'model-one';
export const NEXT_MODEL = 'model-two';

/** message_translation_claim() and message_translation_finish(), on the fake tables. */
export function translationRpc(db: FakeServiceDb) {
  return (fn: string, args: Record<string, unknown>): { data: unknown; error: unknown } => {
    const rows = (db.tables.message_translations ||= []);
    const now = new Date();
    if (fn === 'message_translation_claim') {
      const op = args._op as Row;
      if (op.message_id && !(db.tables.conversation_messages || []).some((m) => m.id === op.message_id)) {
        return { data: null, error: { code: 'P0002', message: 'translation_gone' } };
      }
      const lease = { status: 'pending', lease_token: randomUUID(), lease_expires_at: new Date(now.getTime() + 120_000).toISOString(), updated_at: now.toISOString() };
      const known = rows.find((r) => r.operation_key === op.operation_key);
      if (!known) {
        const { actor_id, ...fields } = op;
        const row: Row = {
          id: randomUUID(), ...fields, ...lease, attempt: 1, source_language: null, translated_text: null, corrected_text: null, skip_reason: null,
          error_code: null, send_key: null, send_key_at: null, created_by: actor_id, updated_by: actor_id, created_at: now.toISOString(),
        };
        rows.push(row);
        return { data: { outcome: 'claimed', translation: { ...row } }, error: null };
      }
      const open = args._retry === true && (known.status === 'failed' || known.status === 'skipped');
      if (!open) return { data: { outcome: 'existing', translation: { ...known } }, error: null };
      if ((known.attempt as number) >= (args._max_attempts as number)) return { data: { outcome: 'attempts_used', translation: { ...known } }, error: null };
      Object.assign(known, lease, { attempt: (known.attempt as number) + 1, error_code: null, skip_reason: null });
      return { data: { outcome: 'claimed', translation: { ...known } }, error: null };
    }
    if (fn === 'message_translation_finish') {
      const row = rows.find((r) => r.id === args._id && r.lease_token === args._lease_token && r.status === 'pending');
      if (!row) return { data: null, error: null };
      Object.assign(row, args._result, { lease_token: null, lease_expires_at: null, updated_at: now.toISOString() });
      return { data: { ...row }, error: null };
    }
    return { data: null, error: null };
  };
}

/** One workspace, its two members, and the platform's model with its fallback. */
export function seedWorld(db: FakeServiceDb): void {
  db.tables.profiles = [
    { id: SARA, full_name: 'Sara', chat_reading_language: null },
    { id: ALI, full_name: 'Ali', chat_reading_language: null },
  ];
  db.tables.app_runtime_config = [
    { key: 'default_ai_provider', value: { provider_name: 'openai', config: { api_key: 'fake-key', model: MODEL, fallback_models: [NEXT_MODEL] } } },
  ];
  db.rpc = translationRpc(db);
}

export function addConversation(db: FakeServiceDb, over: { metadata?: Row; workspace?: string } = {}): string {
  const id = randomUUID();
  const at = new Date().toISOString();
  (db.tables.conversations ||= []).push({
    id, workspace_id: over.workspace ?? WS, status: 'open', contact_id: null, metadata: over.metadata ?? {}, created_at: at, updated_at: at,
  });
  return id;
}

let seq = 0;
export function addMessage(db: FakeServiceDb, conversationId: string, sender: string, body: string, over: Row = {}): string {
  const id = randomUUID();
  (db.tables.conversation_messages ||= []).push({
    id, conversation_id: conversationId, sender_type: sender, sender_id: sender === 'agent' ? SARA : null, body, metadata: {},
    created_at: new Date(Date.parse('2026-12-01T08:00:00Z') + seq++ * 1000).toISOString(), ...over,
  });
  return id;
}
