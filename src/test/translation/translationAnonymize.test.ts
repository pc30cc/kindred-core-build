// @vitest-environment node
/**
 * Erasing a contact (server/services/privacy/anonymizer.ts) takes the
 * translations of their conversations with it, the operators' own words
 * behind the sent ones included, and what language they write in; nobody
 * else's, and nothing fails before migration 461b.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';
import type { PrivacyJobRow } from '../../../server/services/privacy/types';
import { WS, addConversation, addMessage } from './translationWorld';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
// The mail queue's own erasure: src/test/integration/notificationEmail289c.pg.test.ts.
vi.mock('../../../server/services/notificationEmail/erasure.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/notificationEmail/erasure.js')>()),
  deleteNotificationJobsAboutConversations: async () => ({ count: 0, error: null }),
}));
const { runAnonymize } = await import('../../../server/services/privacy/anonymizer.js');

const CONTACT = randomUUID();
const OTHER = randomUUID();
let mine: string;
let theirs: string;

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.contacts = [{ id: CONTACT, workspace_id: WS, name: 'Hans', email: null, metadata: {} }, { id: OTHER, workspace_id: WS, name: 'Marie', email: null, metadata: {} }];
  [mine, theirs] = [CONTACT, OTHER].map((contact) => {
    const id = addConversation(state.db);
    state.db.tables.conversations.find((c) => c.id === id)!.contact_id = contact;
    const message = addMessage(state.db, id, 'contact', 'Wo ist mein Paket?');
    const row = (over: Row) => ({ id: randomUUID(), workspace_id: WS, conversation_id: id, status: 'ready', ...over });
    (state.db.tables.message_translations ||= []).push(
      row({ direction: 'inbound', message_id: message, translated_text: 'Paketim nerede?' }),
      row({ direction: 'outbound', message_id: null, source_text: 'Paketiniz yolda.', translated_text: 'Ihr Paket ist unterwegs.' }),
    );
    (state.db.tables.conversation_translation_settings ||= []).push({ conversation_id: id, workspace_id: WS, enabled: true, detected_visitor_language: 'de' });
    return id;
  });
});

const erase = () => {
  const identity = { contact_ids: [CONTACT], visitor_ids: [], emails: [] };
  return runAnonymize({} as never, {
    id: randomUUID(), workspace_id: WS, subject_type: 'contact', subject_id: CONTACT, resolved_identity: identity, action: 'anonymize', scope: {},
  } as unknown as PrivacyJobRow);
};

describe('erasing a contact', () => {
  it('deletes their translations and language, and nobody else\'s', async () => {
    const summary = await erase();
    expect(state.db.tables.message_translations.map((r) => r.conversation_id)).toEqual([theirs, theirs]);
    expect(state.db.tables.conversation_translation_settings.map((r) => r.conversation_id)).toEqual([theirs]);
    expect(summary.ai_texts_deleted).toBe(2);
    expect(mine).not.toBe(theirs);
  });

  it('a database before 461b has nothing of them to delete', async () => {
    state.db.missing.add('message_translations').add('conversation_translation_settings');
    await expect(erase()).resolves.toMatchObject({ ai_texts_deleted: 0 });
  });

  it('a table that cannot be emptied fails the job, never a summary that says it was', async () => {
    state.db.failing.add('conversation_translation_settings');
    await expect(erase()).rejects.toThrow(/conversation_translation_settings/);
  });
});
