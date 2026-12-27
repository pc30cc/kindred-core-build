// @vitest-environment node
/**
 * What a privacy export and an erasure cover, on a database built by the
 * whole chain and the real data layer (a read returns at most three rows
 * here, DATABASE_MAX_ROWS); storage answers what each test says:
 *
 *   S1  every message, note and event, past one read, in the export and in
 *       the erasure;
 *   S2  a browser two people used: only what is the subject's, both ways;
 *   S3  a visitor id is a value, whatever characters it holds;
 *   S4  a file goes before its row; one that storage keeps fails the job
 *       with every link in place, and the next run finishes it;
 *   S5  calls, callbacks, AI texts, the timeline's copies and the
 *       conversation's own keep nothing that names or quotes the person;
 *   S6  the export leaves the team's side out;
 *   S7  the job: the identity goes once the erasure is done, a silent job is
 *       failed, a finished export that cannot be saved leaves no file;
 *   S8  the downloaded export keeps its key until its file is gone;
 *   S9  migration 404 brings older rows in line and can run twice;
 *   S10 what only a shared browser's id leads to stays with the contact who
 *       has that browser now, and a visitor id of two contacts is refused;
 *   S11 the same address and visitor id in another workspace stay;
 *   S12 a run that broke off in the middle of the calls finishes the rest;
 *   S13 a recording put on hold while the job runs stays, and is due when the
 *       hold is lifted;
 *   S14 a job that is worked on says so;
 *   S15 an account's own erasure is the deletion of the account: the sign-in,
 *       the memberships, the phone and the devices go with the profile, and an
 *       owner is refused with nothing changed;
 *   S16 an address the person typed that is only noted on their contact is
 *       theirs, in the mail log too; one another contact has is that contact's;
 *   S17 a member's own export has their sessions and sign-ins, whole: when,
 *       from where, which browser, and nothing that proves a session;
 *   S18 the tickets of their conversations (migration 452): all of them in the
 *       export, without what only the request was told by; after the erasure
 *       the reference alone, and those of somebody else in the same browser as
 *       they were; both go on in a database without the table.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import type { PrivacyJobRow } from '../../../server/services/privacy/types';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;
// The first test loads the server's modules, slow on a busy machine.
vi.setConfig({ testTimeout: 60_000 });
type Answer = { success: boolean; error?: string; httpStatus?: number };

const storage = vi.hoisted(() => ({
  deleted: [] as string[],
  /** What happens in the database while a file is being deleted. */
  meanwhile: undefined as Promise<unknown> | undefined,
  uploadLimit: undefined as number | undefined,
  answer: (() => ({ success: true })) as (key: string) => { success: boolean; error?: string; httpStatus?: number },
}));
vi.mock('../../../server/services/storage/index.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/storage/index.js')>();
  const del = async (key: string): Promise<Answer> => {
    const result = storage.answer(key);
    await storage.meanwhile;
    if (result.success) storage.deleted.push(key);
    return result;
  };
  return {
    ...real,
    deleteFile: (_c: unknown, _w: string, key: string) => del(key),
    deleteWithConfig: (_c: unknown, key: string) => del(key),
    downloadFile: async (_c: unknown, _w: string, key: string) => ({ success: true, data: Buffer.from(`bytes of ${key}`) }),
    downloadWithConfig: async (_c: unknown, key: string) => ({ success: true, data: Buffer.from(`bytes of ${key}`) }),
    uploadWithConfigForOwner: async (_c: unknown, _o: unknown, store: { maxFileSizeMB?: number }, req: { fileKey: string }) => {
      storage.uploadLimit = store.maxFileSizeMB;
      return { success: true, fileKey: req.fileKey };
    },
  };
});
vi.mock('../../../server/services/calls/recordingStorageResolver.js', async (orig) => ({
  ...await orig<typeof import('../../../server/services/calls/recordingStorageResolver.js')>(),
  resolveRecordingStorageConfig: async () => ({ provider: 's3' }),
}));
vi.mock('../../../server/services/privacy/storageResolver.js', async (orig) => ({
  ...await orig<typeof import('../../../server/services/privacy/storageResolver.js')>(),
  resolvePrivacyStoragePolicy: async () => ({ provider: 'local', config: { provider: 'local', maxFileSizeMB: 1 }, source: 'platform_default', allowAttachmentFallback: false }),
}));

/** The files of a store-only zip, by name. */
function unzip(buffer: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  for (let at = 0; buffer.readUInt32LE(at) === 0x04034b50;) {
    const size = buffer.readUInt32LE(at + 18);
    const name = buffer.readUInt16LE(at + 26);
    out[buffer.toString('utf8', at + 30, at + 30 + name)] = buffer.toString('utf8', at + 30 + name, at + 30 + name + size);
    at += 30 + name + size;
  }
  return out;
}

suite('privacy jobs cover the subject, whole and alone (real PostgreSQL)', () => {
  let chain: FullChainDatabase;
  let config: never;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const insert = async (table: string, row: Row): Promise<string> => {
    const full = { id: randomUUID(), ...row } as Row;
    const keys = Object.keys(full);
    await q(`INSERT INTO public.${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`,
      keys.map((k) => (full[k] !== null && typeof full[k] === 'object' && !Array.isArray(full[k]) ? JSON.stringify(full[k]) : full[k])));
    return String(full.id);
  };
  const one = async (table: string, id: string) => (await q(`SELECT * FROM public.${table} WHERE id = $1`, [id]))[0];

  const ws = randomUUID();
  const owner = randomUUID();
  const contact = (name: string, more: Row = {}) => insert('contacts', { workspace_id: ws, name, ...more });
  const session = (visitor: string, contactId: string | null) =>
    insert('visitor_sessions', { workspace_id: ws, visitor_id: visitor, contact_id: contactId, ip_raw: '203.0.113.7' });
  const conversation = (contactId: string | null, sessionId: string | null, more: Row = {}) =>
    insert('conversations', { workspace_id: ws, contact_id: contactId, visitor_session_id: sessionId, ...more });
  const message = (conversationId: string, body: string, sender = 'contact', more: Row = {}) =>
    insert('conversation_messages', { conversation_id: conversationId, sender_type: sender, body, ...more });
  const attachment = (conversationId: string, by: string, path: string) => insert('conversation_attachments', {
    workspace_id: ws, conversation_id: conversationId, storage_provider: 'local', storage_path: path, file_name: path.split('/').pop(),
    mime_type: 'image/jpeg', size_bytes: 10, uploaded_by_type: by, status: 'attached',
  });

  const jobFor = async (type: 'contact' | 'visitor', id: string, action: 'export' | 'delete', more: Row = {}): Promise<PrivacyJobRow> => {
    const { resolveSubject } = await import('../../../server/services/privacy/identity.js');
    return {
      id: randomUUID(), workspace_id: ws, actor_user_id: owner, subject_type: type, subject_id: id, subject_email_hash: null,
      resolved_identity: await resolveSubject(config, ws, type, id), action, status: 'running', scope: {},
      artifact_path: null, artifact_hash: null, artifact_size_bytes: null, download_count: 0, download_token_hash: null,
      expires_at: null, error_message: null, requested_at: new Date().toISOString(), started_at: null, completed_at: null, cancelled_at: null,
      ...more,
    } as PrivacyJobRow;
  };
  const exportOf = async (type: 'contact' | 'visitor', id: string, scope: Row = {}) => {
    const { buildExportZip } = await import('../../../server/services/privacy/exporter.js');
    const { buffer, manifestSummary } = await buildExportZip(config, await jobFor(type, id, 'export', { scope }));
    const files = unzip(buffer);
    return { files, all: Object.values(files).join('\n'), counts: manifestSummary, json: (name: string) => JSON.parse(files[name]) as Row[] };
  };
  const erase = async (type: 'contact' | 'visitor', id: string) => {
    const { runAnonymize } = await import('../../../server/services/privacy/anonymizer.js');
    return runAnonymize(config, await jobFor(type, id, 'delete'));
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `privacy_subject_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
      DATABASE_MAX_ROWS: '3',
    });
    delete process.env.DATABASE_MODE;
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, `shop-${ws.slice(0, 8)}`, owner]);
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(() => {
    storage.deleted = [];
    storage.answer = () => ({ success: true });
  });

  it('S1 reads every message, note, event and conversation to the end', async () => {
    const sara = await contact('Sara', { email: 'sara@example.com' });
    const chats: string[] = [];
    for (let i = 0; i < 5; i++) chats.push(await conversation(sara, null));
    for (let i = 0; i < 8; i++) {
      await message(chats[0], `secret ${i}`);
      await message(chats[0], `write to sara@example.com ${i}`, 'agent');
      await insert('conversation_notes', { workspace_id: ws, conversation_id: chats[0], author_id: owner, body: `call 09121234567 ${i}` });
      await insert('conversation_events', { workspace_id: ws, conversation_id: chats[0], event_type: 'rated', actor_type: 'visitor', payload: { score: 5, comment: `nice ${i}` } });
    }
    const { counts } = await exportOf('contact', sara, { include_notes: true });
    expect(counts).toMatchObject({ conversations: 5, messages: 16, notes: 8, events: 8 });

    expect(await erase('contact', sara)).toMatchObject({
      conversations_anonymized: 5, contact_messages_redacted: 8, operator_messages_scrubbed: 8, notes_scrubbed: 8, rating_comments_cleared: 8,
    });
    expect(await q(`SELECT DISTINCT body FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'contact'`, [chats[0]]))
      .toEqual([{ body: '[deleted by user request]' }]);
    expect(await q(`SELECT id FROM public.conversation_messages WHERE conversation_id = $1 AND body LIKE '%sara@%'`, [chats[0]])).toEqual([]);
    expect(await q(`SELECT id FROM public.conversation_notes WHERE conversation_id = $1 AND body LIKE '%0912%'`, [chats[0]])).toEqual([]);
  });

  it('S2 a shared browser: the other person keeps theirs, in the export and in the erasure', async () => {
    const ali = await contact('Ali', { phone: '+989120000001' });
    const bob = await contact('Bob', { email: 'bob@example.com' });
    for (const id of [ali, bob]) await insert('identity_merges', { workspace_id: ws, visitor_id: 'v-shared', contact_id: id, method: 'token' });
    const bobs = await session('v-shared', bob);
    const bobChat = await conversation(bob, bobs);
    const bobMessage = await message(bobChat, 'BOB-PRIVATE-MESSAGE');
    const bobCall = await insert('call_sessions', {
      workspace_id: ws, provider: 'livekit', call_type: 'audio', context_type: 'internal', state: 'ended', initiated_by_type: 'visitor',
      visitor_name: 'Bob', visitor_session_id: bobs, metadata: { visitor_id: 'v-shared', contact_id: bob },
    });
    await insert('widget_conversation_reads', { workspace_id: ws, conversation_id: bobChat, visitor_id: 'v-shared' });
    const aliChat = await conversation(ali, null);
    await message(aliChat, 'ALI-MESSAGE');

    const exported = await exportOf('contact', ali);
    expect(exported.all).toContain('ALI-MESSAGE');
    expect(exported.all).not.toContain('BOB-PRIVATE-MESSAGE');
    expect(exported.json('visitor_sessions.json')).toEqual([]);
    expect(exported.json('calls.json')).toEqual([]);

    expect(await erase('contact', ali)).toMatchObject({ contact_messages_redacted: 1, visitor_sessions_anonymized: 0, calls_anonymized: 0, visitor_links_deleted: 0 });
    expect(await one('conversation_messages', bobMessage)).toMatchObject({ body: 'BOB-PRIVATE-MESSAGE' });
    expect(await one('conversations', bobChat)).toMatchObject({ contact_id: bob });
    expect(await one('visitor_sessions', bobs)).toMatchObject({ visitor_id: 'v-shared', contact_id: bob });
    expect(await one('call_sessions', bobCall)).toMatchObject({ visitor_name: 'Bob' });
    expect(await q(`SELECT contact_id FROM public.identity_merges WHERE visitor_id = 'v-shared'`)).toEqual([{ contact_id: bob }]);
  });

  it('S3 a visitor id is only ever a value', async () => {
    const other = await session('v-bystander', null);
    const otherChat = await conversation(null, other);
    const otherMessage = await message(otherChat, 'BYSTANDER');
    for (const id of ['x"),id.not.is.null,visitor_id.in.("x', 'a","v-bystander', 'back\\slash"']) {
      const own = await session(id, null);
      expect((await exportOf('visitor', id)).counts).toMatchObject({ visitor_sessions: 1, conversations: 0 });
      expect(await erase('visitor', id)).toMatchObject({ visitor_sessions_anonymized: 1, contact_messages_redacted: 0 });
      expect(await one('visitor_sessions', own)).toMatchObject({ ip_raw: null });
    }
    expect(await one('conversation_messages', otherMessage)).toMatchObject({ body: 'BYSTANDER' });
    expect(await one('visitor_sessions', other)).toMatchObject({ visitor_id: 'v-bystander', ip_raw: '203.0.113.7' });
  });

  it('S4 files: widget and channel uploads, the photo and the recordings, each before its record', async () => {
    const mona = await contact('Mona', { avatar_storage_key: `workspace/${ws}/avatars/telegram/mona.jpg`, avatar_url: 'https://cdn.example/mona.jpg' });
    const twin = await contact('Twin', { avatar_storage_key: `workspace/${ws}/avatars/telegram/shared.jpg` });
    const chat = await conversation(mona, null);
    const files = [await attachment(chat, 'visitor', `workspace/${ws}/attachments/widget.jpg`), await attachment(chat, 'contact', `workspace/${ws}/attachments/telegram.jpg`)];
    const reply = await attachment(chat, 'agent', `workspace/${ws}/attachments/agent.jpg`);
    const call = await insert('call_sessions', {
      workspace_id: ws, provider: 'livekit', call_type: 'audio', context_type: 'internal', state: 'ended', initiated_by_type: 'visitor', metadata: { contact_id: mona },
    });
    const recording = (path: string, hold: boolean) => insert('call_recordings', {
      workspace_id: ws, call_session_id: call, provider: 'livekit', recording_type: 'audio', storage_provider: 'livekit', storage_path: path && `workspace/${ws}/calls/recordings/${call}/${path}`,
      retention_policy: 'default', legal_hold: hold, metadata: path ? {} : { status: 'recording' },
    });
    const recordings = [await recording('1.ogg', false), await recording('held.ogg', true)];

    const exported = await exportOf('contact', mona);
    expect(exported.json('attachments_index.json').map((a) => a.file_name).sort()).toEqual(['telegram.jpg', 'widget.jpg']);
    expect(exported.counts).toMatchObject({ attachments_downloaded: 2, calls: 1, call_recordings: 2 });

    // Storage is down: nothing is forgotten, nothing is counted.
    storage.answer = () => ({ success: false, error: 'Delete failed: 500', httpStatus: 500 });
    await expect(erase('contact', mona)).rejects.toThrow(/4 file\(s\) could not be deleted/);
    for (const id of files) expect(await one('conversation_attachments', id)).toBeTruthy();
    expect(await one('contacts', mona)).toMatchObject({ name: 'Mona', avatar_storage_key: `workspace/${ws}/avatars/telegram/mona.jpg` });
    expect(await one('conversations', chat)).toMatchObject({ contact_id: mona });
    expect(await one('call_recordings', recordings[0])).toBeTruthy();

    // A recording whose file is yet to come is waited for.
    storage.answer = (key) => (key.includes('/calls/') ? { success: true } : { success: false, error: 'Delete failed: 500', httpStatus: 500 });
    const running = await recording('', false);
    await expect(erase('contact', mona)).rejects.toThrow(/still being recorded/);
    expect(await one('call_recordings', running)).toBeTruthy();
    await q('DELETE FROM public.call_recordings WHERE id = $1', [running]);
    expect(storage.deleted.splice(0)).toEqual([`workspace/${ws}/calls/recordings/${call}/1.ogg`]);
    expect(await one('call_recordings', recordings[0])).toBeUndefined();

    // Back again; one file is gone already.
    storage.answer = (key) => (key.endsWith('widget.jpg') ? { success: false, error: 'Delete failed: Not Found', httpStatus: 404 } : { success: true });
    expect(await erase('contact', mona)).toMatchObject({ attachments_deleted: 2, avatars_deleted: 1, recordings_deleted: 0, recordings_on_legal_hold: 1, contacts_anonymized: 1 });
    expect(storage.deleted.sort()).toEqual([
      `workspace/${ws}/attachments/telegram.jpg`, `workspace/${ws}/avatars/telegram/mona.jpg`,
    ]);
    for (const id of files) expect(await one('conversation_attachments', id)).toBeUndefined();
    expect(await one('conversation_attachments', reply)).toBeTruthy();
    expect(await one('call_recordings', recordings[1])).toBeTruthy();

    // A photo another contact shows stays.
    const sharer = await contact('Sharer', { avatar_storage_key: `workspace/${ws}/avatars/telegram/shared.jpg` });
    storage.deleted = [];
    await erase('contact', sharer);
    expect(storage.deleted).toEqual([]);
    expect(await one('contacts', twin)).toMatchObject({ avatar_storage_key: `workspace/${ws}/avatars/telegram/shared.jpg` });
  });

  it('S5 calls, callbacks, AI texts, events and the conversation itself', async () => {
    const lena = await contact('Lena', { email: 'lena@example.com', phone: '+989121112233' });
    const visit = await session('v-lena', lena);
    const chat = await conversation(lena, visit, {
      subject: 'About Lena', metadata: { channel: 'telegram', channel_chat_id: '555', channel_thread_key: 'telegram:i:555', visitor_id: 'v-lena', ai_memory: { summary: 'LENA-MEMORY' }, ai_state: 'handoff' },
    });
    await message(chat, 'LENA-WORDS');
    const person = { visitor_name: 'Lena', visitor_email: 'lena@example.com', visitor_phone: '+989121112233', subject: 'LENA-SUBJECT', page_url: '/me?u=lena' };
    const callRow = { workspace_id: ws, provider: 'livekit', call_type: 'audio', context_type: 'internal', state: 'ended', initiated_by_type: 'visitor', duration_seconds: 60 };
    const calls = [
      await insert('call_sessions', { ...callRow, ...person, visitor_session_id: visit, metadata: { form_data: { x: 'LENA-FORM' }, contact_id: lena, operator_notes: [{ id: 'n', note: 'her number is ۰۹۱۲۱۱۱۲۲۳۳' }], recording: { state: 'disabled' } } }),
      await insert('call_sessions', { ...callRow, ...person, metadata: { visitor_id: 'v-lena' } }),
      await insert('call_sessions', { ...callRow, ...person, metadata: {} }),
    ];
    await insert('call_events', { call_session_id: calls[0], event_type: 'call_requested', payload: { page_url: '/me?u=lena', call_type: 'audio' } });
    await insert('call_ratings', { workspace_id: ws, call_session_id: calls[1], rating: 4, comment: 'LENA-CALL-COMMENT' });
    const callbacks = [
      await insert('callback_requests', { workspace_id: ws, contact_id: lena, contact_phone: '+989121112233', contact_email: 'lena@example.com', notes: 'LENA-NOTE', metadata: { name: 'Lena', message: 'LENA-NOTE', urgency: 'normal' } }),
      await insert('callback_requests', { workspace_id: ws, visitor_session_id: visit, status: 'completed', contact_phone: '+989121112233', metadata: { name: 'Lena' } }),
    ];
    const run = await insert('ai_agent_runs', { workspace_id: ws, conversation_id: chat, run_type: 'auto_reply', status: 'replied', input_text: 'LENA-WORDS', output_text: 'Dear Lena', credits_used: 3, metadata: { query: 'LENA-WORDS' } });
    await insert('ai_agent_debug_events', { workspace_id: ws, run_id: run, event_type: 'x', metadata: { q: 'LENA-WORDS' } });
    await insert('ai_agent_suggestions', { workspace_id: ws, conversation_id: chat, suggested_reply: 'Dear Lena' });
    await insert('ai_agent_learning_candidates', { workspace_id: ws, conversation_id: chat, question_text: 'LENA-WORDS', answer_text: 'a', normalized_question: 'lena' });
    await insert('ai_operator_assist_runs', { workspace_id: ws, conversation_id: chat, status: 'suggested', input_message: 'LENA-WORDS', suggestion: 'Dear Lena' });
    const offline = await insert('conversation_events', { workspace_id: ws, conversation_id: chat, event_type: 'captured_offline', actor_type: 'system', payload: { contact_email: 'lena@example.com', contact_phone: '+989121112233', availability_state: 'offline' } });
    const noted = await insert('conversation_events', { workspace_id: ws, conversation_id: chat, event_type: 'note_added', actor_type: 'agent', actor_id: owner, payload: { note_id: 'n1', preview: 'Lena is late' } });

    const exported = await exportOf('contact', lena);
    expect(exported.counts).toMatchObject({ calls: 3, callback_requests: 2 });
    expect(exported.files['calls.json']).toContain('LENA-FORM');
    expect(exported.files['callback_requests.json']).toContain('LENA-NOTE');

    expect(await erase('contact', lena)).toMatchObject({ calls_anonymized: 3, callbacks_anonymized: 2, ai_runs_anonymized: 1, ai_texts_deleted: 3, rating_comments_cleared: 1 });
    for (const id of calls) {
      expect(await one('call_sessions', id)).toMatchObject({ visitor_name: null, visitor_email: null, visitor_phone: null, subject: null, page_url: null, duration_seconds: 60 });
    }
    expect((await one('call_sessions', calls[0])).metadata).toMatchObject({ form_data: null, contact_id: null, operator_notes: [{ id: 'n', note: 'her number is [phone-redacted]' }], recording: { state: 'disabled' } });
    // Nobody can be called back any more: the open request is cancelled.
    expect(await one('callback_requests', callbacks[0])).toMatchObject({ contact_phone: null, contact_email: null, notes: null, status: 'cancelled', metadata: { name: null, message: null, urgency: 'normal' } });
    expect(await one('callback_requests', callbacks[1])).toMatchObject({ contact_phone: null, status: 'completed' });
    expect(await one('ai_agent_runs', run)).toMatchObject({ input_text: null, output_text: null, credits_used: 3, metadata: { anonymized: true } });
    expect(await one('conversation_events', offline)).toMatchObject({ payload: { contact_email: null, contact_phone: null, availability_state: 'offline' } });
    expect(await one('conversation_events', noted)).toMatchObject({ payload: { note_id: 'n1', preview: null } });
    expect(await one('conversations', chat)).toMatchObject({ subject: null, contact_id: null, metadata: { channel: 'telegram', channel_chat_id: null, channel_thread_key: null, visitor_id: null, ai_memory: null, ai_state: 'handoff' } });
    const left: string[] = [];
    for (const table of ['call_sessions', 'call_events', 'call_ratings', 'callback_requests', 'ai_agent_runs', 'ai_agent_debug_events', 'ai_agent_suggestions', 'ai_agent_learning_candidates',
      'ai_operator_assist_runs', 'conversation_events', 'conversations', 'conversation_messages', 'contacts', 'visitor_sessions', 'identity_merges']) {
      if ((await q(`SELECT 1 FROM public.${table} t WHERE t::text ILIKE '%lena%' OR t::text LIKE '%9121112233%' LIMIT 1`)).length) left.push(table);
    }
    expect(left).toEqual([]);
    expect(await erase('contact', lena)).toMatchObject({ calls_anonymized: 0, callbacks_anonymized: 0 });
  });

  it('S6 the export leaves the team\'s notes and account ids out', async () => {
    const nora = await contact('Nora', { notes: 'TEAM-CARD-NOTE' });
    const chat = await conversation(nora, null, { assigned_to: owner, metadata: { channel: 'telegram', ai_memory: { x: 'TEAM-MEMORY' } } });
    await message(chat, 'hello');
    await message(chat, 'TEAM-LINE', 'system', { metadata: { internal: true, actor_id: owner } });
    await message(chat, 'TEAM-RESOLVED', 'system', { metadata: { kind: 'conversation_closed', status: 'resolved' } });
    await insert('conversation_notes', { workspace_id: ws, conversation_id: chat, author_id: owner, body: 'TEAM-CHAT-NOTE' });
    const event = (event_type: string, payload: Row) => insert('conversation_events', { workspace_id: ws, conversation_id: chat, event_type, actor_type: 'agent', actor_id: owner, payload });
    await event('note_added', { note_id: 'n', preview: 'TEAM-CHAT-NOTE' });
    await event('assigned', { from: null, to: owner, method: 'manual' });
    await event('rated', { score: 5, operator_id: owner });

    const plain = await exportOf('contact', nora);
    expect(plain.all).not.toContain('TEAM-');
    expect(plain.all).not.toContain(owner);
    expect(plain.json('conversations.json')[0]).toMatchObject({ channel: 'telegram', assigned_to: expect.stringMatching(/^operator_/) });
    expect(plain.json('messages.json').map((m) => m.body)).toEqual(['hello']);
    expect(plain.json('events.json').map((e) => e.event_type).sort()).toEqual(['assigned', 'rated']);

    const withNotes = await exportOf('contact', nora, { include_notes: true });
    expect(withNotes.files['notes.json']).toContain('TEAM-CHAT-NOTE');
    expect(withNotes.files['contacts.json']).toContain('TEAM-CARD-NOTE');
    expect(withNotes.all).not.toContain(owner);
  });

  it('S6b files past the budget are listed, not packed', async () => {
    const vida = await contact('Vida');
    const chat = await conversation(vida, null);
    for (const [name, megabytes] of [['small', 1], ['large', 101]] as const) {
      await q('UPDATE public.conversation_attachments SET size_bytes = $2 WHERE id = $1', [await attachment(chat, 'visitor', `workspace/${ws}/attachments/${name}.bin`), megabytes * 1024 * 1024]);
    }
    const { files, json, counts } = await exportOf('contact', vida);
    expect(counts).toMatchObject({ attachments_downloaded: 1 });
    expect(Object.keys(files).filter((name) => name.endsWith('.bin'))).toHaveLength(1);
    const index = json('attachments_index.json');
    expect(index).toHaveLength(2);
    expect(index.find((a) => a.exported_as === null)).toMatchObject({ file_name: 'large.bin', left_out: 'size_budget' });
  });

  const jobRow = (row: Row) => insert('privacy_jobs', { workspace_id: ws, actor_user_id: owner, subject_type: 'contact', ...row });
  const NOBODY = { contact_ids: [], visitor_ids: [], emails: [] };

  it('S7 the job: identity, silence, a result that cannot be saved', async () => {
    const { processJob, recoverStuckJobs } = await import('../../../server/services/privacy/worker.js');
    const omid = await contact('Omid', { email: 'omid@example.com' });
    const known = { contact_ids: [omid], visitor_ids: [], emails: ['omid@example.com'] };
    const earlier = await jobRow({ subject_id: omid, action: 'export', status: 'completed', resolved_identity: known });
    const now = await jobRow({ subject_id: omid, action: 'delete', status: 'running', resolved_identity: known });
    await processJob(config, await one('privacy_jobs', now) as unknown as PrivacyJobRow);
    expect(await one('privacy_jobs', now)).toMatchObject({ status: 'completed', resolved_identity: NOBODY });
    expect(await one('privacy_jobs', earlier)).toMatchObject({ resolved_identity: NOBODY });

    const silent = await jobRow({ subject_id: omid, action: 'export', status: 'running', started_at: new Date(Date.now() - 11 * 60_000).toISOString() });
    const alive = await jobRow({ subject_id: omid, action: 'export', status: 'running', started_at: new Date(Date.now() - 3 * 60_000).toISOString() });
    await recoverStuckJobs(config);
    expect(await one('privacy_jobs', silent)).toMatchObject({ status: 'failed' });
    expect(await one('privacy_jobs', alive)).toMatchObject({ status: 'running' });

    const pari = await contact('Pari');
    const lost = await jobRow({ subject_id: pari, action: 'export', status: 'running' });
    await q(`ALTER TABLE public.privacy_jobs ADD CONSTRAINT no_artifact CHECK (artifact_hash IS NULL) NOT VALID`);
    try {
      await expect(processJob(config, await one('privacy_jobs', lost) as unknown as PrivacyJobRow)).rejects.toThrow(/saving the finished export failed/);
    } finally {
      await q('ALTER TABLE public.privacy_jobs DROP CONSTRAINT no_artifact');
    }
    expect(storage.deleted).toEqual([expect.stringContaining(lost)]);
    // The limit of one uploaded file is not the archive's.
    expect(storage.uploadLimit).toBeGreaterThan(200);

    // A recovery took a working job for lost: its end says how it went.
    const late = await jobRow({ subject_id: pari, action: 'export', status: 'failed', error_message: 'Worker restarted while running' });
    await processJob(config, await one('privacy_jobs', late) as unknown as PrivacyJobRow);
    expect(await one('privacy_jobs', late)).toMatchObject({ status: 'completed', error_message: null });
  });

  it('S8 a downloaded export keeps its key until its file is gone', async () => {
    const { privacyRouter } = await import('../../../server/routes/privacy.js');
    const app = express();
    app.use((req, _res, next) => { (req as unknown as Row).serverConfig = config; next(); });
    app.use('/api/privacy', privacyRouter);
    const download = async (answer: Answer) => {
      storage.answer = () => answer;
      const key = `workspace/${ws}/exports/privacy/${randomUUID()}.zip`;
      const id = await jobRow({
        subject_id: randomUUID(), action: 'export', status: 'completed', artifact_path: key, artifact_storage_key: key, artifact_storage_provider: 'local',
        download_token_hash: createHash('sha256').update('token').digest('hex'), expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      });
      expect((await request(app).get(`/api/privacy/exports/${id}/download?token=token`)).status).toBe(200);
      return { key, row: await one('privacy_jobs', id) };
    };
    const failed = await download({ success: false, error: 'Delete failed: 500', httpStatus: 500 });
    expect(failed.row).toMatchObject({ artifact_path: failed.key, artifact_storage_key: failed.key, download_token_hash: null });
    expect(Date.parse(String(failed.row.expires_at))).toBeLessThanOrEqual(Date.now());
    expect((await download({ success: true })).row).toMatchObject({ artifact_path: null, artifact_storage_key: null });

    // The sweep finishes what the download could not.
    storage.answer = () => ({ success: true });
    const { runExpirySweepTick } = await import('../../../server/services/privacy/expirySweep.js');
    await runExpirySweepTick(config);
    expect(await one('privacy_jobs', String(failed.row.id))).toMatchObject({ artifact_storage_key: null });
  });

  it('S9 migration 404 clears what older jobs kept, twice alike', async () => {
    const known = { contact_ids: ['c'], visitor_ids: ['v', 'w'], emails: ['reza@example.com'] };
    const erased = await jobRow({ subject_id: 'c-erased', action: 'delete', status: 'completed', resolved_identity: known });
    const before = await jobRow({ subject_id: 'c-erased', action: 'export', status: 'completed', resolved_identity: known });
    const kept = await jobRow({ subject_id: 'c-kept', action: 'export', status: 'completed', resolved_identity: known });
    const log = await insert('audit_logs', { workspace_id: ws, user_id: owner, action: 'privacy.delete.requested', entity_type: 'privacy_job', entity_id: erased, new_value: { subject_id: 'c-erased', resolved: known } });
    const sql = readFileSync('database/migrations/404_privacy_job_identity_cleared.sql', 'utf8');
    for (let i = 0; i < 2; i++) {
      await q(sql);
      expect(await one('privacy_jobs', erased)).toMatchObject({ resolved_identity: NOBODY });
      expect(await one('privacy_jobs', before)).toMatchObject({ resolved_identity: NOBODY });
      expect(await one('privacy_jobs', kept)).toMatchObject({ resolved_identity: known });
      expect(await one('audit_logs', log)).toMatchObject({ new_value: { subject_id: 'c-erased', resolved: { contacts: 1, visitors: 2, emails: 1 } } });
    }
  });

  const callOf = (more: Row) => insert('call_sessions', {
    workspace_id: ws, provider: 'livekit', call_type: 'audio', context_type: 'internal', state: 'ended', initiated_by_type: 'visitor', ...more,
  });

  it('S10 a shared browser: what names nobody stays with the contact who has it now', async () => {
    const [first, second] = [await contact('First'), await contact('Second')];
    const link = (visitor: string, id: string, days: number) =>
      insert('identity_merges', { workspace_id: ws, visitor_id: visitor, contact_id: id, method: 'token', merged_at: new Date(Date.now() - days * 86_400_000).toISOString() });
    // One browser with a session that names Second, one whose newest link does.
    for (const visitor of ['v-ten', 'v-old']) {
      await link(visitor, second, 1);
      await link(visitor, first, 2);
    }
    await session('v-ten', second);
    const loose = await session('v-ten', null);
    const looseChat = await conversation(null, loose);
    const said = await message(looseChat, 'SECOND-WORDS');
    const read = await insert('widget_conversation_reads', { workspace_id: ws, conversation_id: looseChat, visitor_id: 'v-old' });
    // A chat with no session or contact, by the id it carries: First's own browser, and the shared one.
    await link('v-first', first, 1);
    const ownChat = await conversation(null, null, { metadata: { visitor_id: 'v-first', extra: { email: 'first@example.com', kept: 1 } } });
    const ownWords = await message(ownChat, 'FIRST-WORDS');
    const sharedChat = await conversation(null, null, { metadata: { visitor_id: 'v-ten' } });
    const code = (visitor: string, identifier: string) => insert('contact_verifications', {
      workspace_id: ws, visitor_id: visitor, channel: 'email', identifier, token_hash: randomUUID(), nonce: 'n', expires_at: new Date().toISOString(),
    });
    await q(`UPDATE public.contacts SET email = 'second@example.com' WHERE id = $1`, [second]);
    await code('v-first', 'second@example.com');
    await code('v-first', 'first@example.com');
    const token = await insert('user_continuity_tokens', { workspace_id: ws, contact_id: first, token_hash: randomUUID(), expires_at: new Date().toISOString() });
    const secondToken = await insert('user_continuity_tokens', { workspace_id: ws, contact_id: second, token_hash: randomUUID(), expires_at: new Date().toISOString() });

    const exported = await exportOf('contact', first);
    expect(exported.all).not.toContain('SECOND-WORDS');
    expect(exported.all).toContain('FIRST-WORDS');
    expect(exported.all).not.toContain('second@example.com');
    expect(exported.all).not.toContain(second);
    expect(exported.counts).toMatchObject({ visitor_sessions: 0, conversations: 1, verifications: 1, shared_visitor_ids_left_out: 2 });

    expect(await erase('contact', first)).toMatchObject({ contact_messages_redacted: 1, visitor_sessions_anonymized: 0, shared_visitor_ids_kept: 2, identity_merges_deleted: 3 });
    expect(await one('conversation_messages', said)).toMatchObject({ body: 'SECOND-WORDS' });
    expect(await one('visitor_sessions', loose)).toMatchObject({ visitor_id: 'v-ten', ip_raw: '203.0.113.7' });
    expect(await one('widget_conversation_reads', read)).toBeTruthy();
    expect(await one('conversations', sharedChat)).toMatchObject({ metadata: { visitor_id: 'v-ten' } });
    expect(await one('conversation_messages', ownWords)).toMatchObject({ body: '[deleted by user request]' });
    expect(await one('conversations', ownChat)).toMatchObject({ metadata: { visitor_id: null, extra: { email: null, kept: 1 } } });
    expect(await one('user_continuity_tokens', token)).toBeUndefined();
    expect(await one('user_continuity_tokens', secondToken)).toBeTruthy();
    expect(await q(`SELECT contact_id FROM public.identity_merges WHERE visitor_id IN ('v-ten', 'v-old')`)).toEqual([{ contact_id: second }, { contact_id: second }]);

    // Nothing of First is left on the browser: now it is Second's alone.
    expect(await erase('contact', second)).toMatchObject({ visitor_sessions_anonymized: 2, contact_messages_redacted: 1, shared_visitor_ids_kept: 0 });

    const { processJob } = await import('../../../server/services/privacy/worker.js');
    const [one1, two] = [await contact('One'), await contact('Two')];
    await link('v-both', one1, 2);
    await link('v-both', two, 1);
    for (const action of ['export', 'delete']) {
      const id = await jobRow({ subject_type: 'visitor', subject_id: 'v-both', action, status: 'running' });
      await expect(processJob(config, await one('privacy_jobs', id) as unknown as PrivacyJobRow)).rejects.toThrow(/more than one contact/);
    }
    expect(await one('contacts', one1)).toMatchObject({ name: 'One' });
  });

  it('S11 the same person in another workspace is that workspace\'s', async () => {
    const there = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Other', $2, $3)`, [there, `other-${there.slice(0, 8)}`, owner]);
    const email = 'zoe@example.com';
    const zoe = await contact('Zoe', { email });
    await insert('identity_merges', { workspace_id: ws, visitor_id: 'v-zoe', contact_id: zoe, method: 'token' });
    const away = { workspace_id: there };
    const kept: Array<[string, string]> = [];
    const keep = async (table: string, row: Row) => { const id = await insert(table, { ...away, ...row }); kept.push([table, id]); return id; };
    const twin = await keep('contacts', { name: 'Zoe', email });
    const visit = await keep('visitor_sessions', { visitor_id: 'v-zoe', contact_id: null, ip_raw: '203.0.113.7' });
    const chat = await keep('conversations', { contact_id: twin, visitor_session_id: visit, metadata: { visitor_id: 'v-zoe' } });
    await keep('identity_merges', { visitor_id: 'v-zoe', contact_id: twin, method: 'token' });
    await keep('email_logs', { recipient_email: email, template_slug: 'x', status: 'sent' });
    await keep('callback_requests', { contact_email: email });
    await keep('contact_verifications', { visitor_id: 'v-zoe', channel: 'email', identifier: email, token_hash: randomUUID(), nonce: 'n', expires_at: new Date().toISOString() });
    await keep('call_sessions', { provider: 'livekit', call_type: 'audio', context_type: 'internal', state: 'ended', initiated_by_type: 'visitor', visitor_email: email, metadata: { visitor_id: 'v-zoe' } });
    const words = await message(chat, 'ELSEWHERE');
    const before = await Promise.all(kept.map(([table, id]) => one(table, id)));
    expect((await exportOf('contact', zoe)).all).not.toContain('ELSEWHERE');
    await erase('contact', zoe);
    // A contact of the other workspace named in this one leads nowhere.
    await erase('contact', twin);
    expect(await Promise.all(kept.map(([table, id]) => one(table, id)))).toEqual(before);
    expect(await one('conversation_messages', words)).toMatchObject({ body: 'ELSEWHERE' });
  });

  it('S12 a run that broke off among the calls is finished by the next', async () => {
    const email = 'tara@example.com';
    const tara = await contact('Tara', { email });
    // Found by its address only.
    const call = await callOf({ visitor_name: 'Tara', visitor_email: email });
    const event = await insert('call_events', { call_session_id: call, event_type: 'call_requested', payload: { page_url: '/tara' } });
    await q(`CREATE FUNCTION public.test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
    await q('CREATE TRIGGER test_refuse BEFORE UPDATE ON public.call_events FOR EACH ROW EXECUTE FUNCTION public.test_refuse()');
    try {
      await expect(erase('contact', tara)).rejects.toThrow(/refused/);
    } finally {
      await q('DROP TRIGGER test_refuse ON public.call_events');
    }
    await erase('contact', tara);
    expect(await one('call_events', event)).toMatchObject({ payload: { page_url: null } });
    expect(await one('call_sessions', call)).toMatchObject({ visitor_name: null, visitor_email: null });
  });

  it('S13 a recording put on hold while the job runs stays', async () => {
    const nika = await contact('Nika');
    const call = await callOf({ metadata: { contact_id: nika } });
    const chat = await conversation(nika, null);
    await attachment(chat, 'visitor', `workspace/${ws}/attachments/nika.jpg`);
    const held = await insert('call_recordings', {
      workspace_id: ws, call_session_id: call, provider: 'livekit', recording_type: 'audio', storage_provider: 'livekit',
      storage_path: `workspace/${ws}/calls/recordings/${call}/n.ogg`, retention_policy: 'default',
    });
    const other = await insert('call_recordings', {
      workspace_id: ws, call_session_id: call, provider: 'livekit', recording_type: 'audio', storage_provider: 'livekit',
      storage_path: `workspace/${ws}/calls/recordings/${call}/m.ogg`, retention_policy: 'default',
    });
    // The hold comes when the first of the two recordings goes.
    let second = '';
    storage.answer = (key) => {
      if (key.includes('/calls/') && !second) {
        second = key.endsWith('n.ogg') ? other : held;
        storage.meanwhile = q('UPDATE public.call_recordings SET legal_hold = true WHERE id = $1', [second]);
      }
      return { success: true };
    };
    expect(await erase('contact', nika)).toMatchObject({ recordings_deleted: 1, recordings_on_legal_hold: 1 });
    expect(storage.deleted.filter((key) => key.includes('/calls/'))).toHaveLength(1);
    const row = await one('call_recordings', second);
    expect(row).toMatchObject({ legal_hold: true });
    expect(Date.parse(String(row.retention_expires_at))).toBeLessThanOrEqual(Date.now());
  });

  it('S14 a job that is worked on says so, until it ends', async () => {
    const { keepAlive, recoverStuckJobs } = await import('../../../server/services/privacy/worker.js');
    const old = new Date(Date.now() - 11 * 60_000).toISOString();
    const long = await jobRow({ subject_id: 'c-long', action: 'export', status: 'running', started_at: old });
    const silence = () => q('UPDATE public.privacy_jobs SET started_at = $2 WHERE id = $1', [long, old]);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const stop = keepAlive(config, long);
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      await vi.waitFor(async () => expect(Date.parse(String((await one('privacy_jobs', long)).started_at))).toBeGreaterThan(Date.now() - 60_000), { timeout: 20_000 });
      await recoverStuckJobs(config);
      expect(await one('privacy_jobs', long)).toMatchObject({ status: 'running' });
      // Ended: no more word of it.
      stop();
      expect(vi.getTimerCount()).toBe(0);
      // One that hangs stops saying it as well.
      keepAlive(config, long);
      await vi.advanceTimersByTimeAsync(7 * 60 * 60_000);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(async () => {
      await silence();
      await recoverStuckJobs(config);
      expect(await one('privacy_jobs', long)).toMatchObject({ status: 'failed' });
    }, { timeout: 20_000 });
  });

  it('S18 a ticket: its subject and its reference are theirs, then only the reference is left', async () => {
    const [nima, other] = [await contact('Nima'), await contact('Other')];
    const ticket = async (contactId: string, reference: string, more: Row = {}) => {
      const chat = await conversation(contactId, null, { subject: `Chat ${reference}`, metadata: { visitor_id: 'v-nima' } });
      await message(chat, `NIMA-WORDS ${reference}`);
      return insert('visitor_tickets', {
        workspace_id: ws, conversation_id: chat, visitor_id: 'v-nima', reference, subject: `NIMA-SUBJECT ${reference}`, source: 'chat',
        client_ticket_id: randomUUID(), request_hash: 'a'.repeat(64), delivered_at: new Date().toISOString(), ...more,
      });
    };
    const references = ['ABCD-EFGH-JKM2', 'ABCD-EFGH-JKM3', 'ABCD-EFGH-JKM4', 'ABCD-EFGH-JKM5'];
    const own: string[] = [];
    for (const [i, reference] of references.entries()) own.push(await ticket(nima, reference, { created_at: `2026-12-2${i}T08:00:00Z`, ...(i ? { follow_up_of: own[i - 1], source: 'list' } : {}) }));
    const theirs = await ticket(other, 'ZZZZ-ZZZZ-ZZZ2');
    const before = await Promise.all([...own, theirs].map((id) => one('visitor_tickets', id)));

    const exported = await exportOf('contact', nima);
    expect(exported.counts).toMatchObject({ tickets: 4 });
    expect(exported.json('tickets.json')).toEqual(references.map((reference, i) => ({
      reference, subject: `NIMA-SUBJECT ${reference}`, source: i ? 'list' : 'chat', created_at: expect.stringContaining(`2026-12-2${i}`), conversation_id: before[i].conversation_id,
    })));
    expect(exported.all).not.toContain('ZZZZ-ZZZZ-ZZZ2');

    // Without the table (a database before 452) both do the rest.
    await q('ALTER TABLE public.visitor_tickets RENAME TO visitor_tickets_away');
    try {
      expect((await exportOf('contact', nima)).counts).toMatchObject({ tickets: 0, conversations: 4 });
      expect(await erase('contact', await contact('Nobody'))).toMatchObject({ contacts_anonymized: 1, tickets_anonymized: 0 });
    } finally {
      await q('ALTER TABLE public.visitor_tickets_away RENAME TO visitor_tickets');
    }

    // A run that breaks off after the first of them is finished by the next.
    await q(`CREATE FUNCTION public.test_refuse_ticket() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF EXISTS (SELECT 1 FROM public.visitor_tickets WHERE subject = '[deleted by user request]') THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`);
    await q('CREATE TRIGGER test_refuse_ticket BEFORE UPDATE ON public.visitor_tickets FOR EACH ROW EXECUTE FUNCTION public.test_refuse_ticket()');
    try {
      await expect(erase('contact', nima)).rejects.toThrow(/refused/);
    } finally {
      await q('DROP TRIGGER test_refuse_ticket ON public.visitor_tickets');
    }
    expect(await erase('contact', nima)).toMatchObject({ tickets_anonymized: 3, contacts_anonymized: 1 });

    const after = await Promise.all(own.map((id) => one('visitor_tickets', id)));
    expect(after.map((row) => row.reference)).toEqual(references);
    for (const [i, row] of after.entries()) {
      expect(row).toMatchObject({ subject: '[deleted by user request]', visitor_id: expect.stringMatching(/^anon_[0-9a-f]{24}$/), source: before[i].source, created_at: before[i].created_at, follow_up_of: before[i].follow_up_of });
      for (const key of ['client_ticket_id', 'request_hash']) expect(row[key], key).not.toBe(before[i][key]);
      expect(await one('conversations', String(row.conversation_id))).toMatchObject({ subject: null, metadata: { visitor_id: null } });
    }
    expect(new Set(after.map((row) => row.visitor_id)).size).toBe(4);
    expect(await one('visitor_tickets', theirs)).toEqual(before[4]);
    expect(await q(`SELECT 1 FROM public.conversation_messages WHERE body LIKE 'NIMA-WORDS ABCD%'`)).toEqual([]);
    expect(await erase('contact', nima)).toMatchObject({ tickets_anonymized: 0 });
  });

  const ownErasure = async (user: string) => {
    const { runAnonymize } = await import('../../../server/services/privacy/anonymizer.js');
    return runAnonymize(config, { ...await jobFor('contact', randomUUID(), 'delete'), workspace_id: null, subject_type: 'user', subject_id: user } as PrivacyJobRow);
  };

  it('S17 a member\'s own export has their sessions and sign-ins, and nothing that proves one', async () => {
    const user = randomUUID();
    const other = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name, created_at) VALUES ($1, 'mina@example.com', 'Mina', '2026-02-01'), ($2, 'other@example.com', 'Other', '2026-02-01')`, [user, other]);
    const signedIn = (who: string, hash: string, more: Row = {}) => insert('auth_sessions', {
      user_id: who, email: 'mina@example.com', token_hash: hash, ip_address: '203.0.113.9', user_agent: 'Mina browser', expires_at: '2027-01-01', ...more,
    });
    const ids = [];
    for (const n of [1, 2, 3, 4, 5]) ids.push(await signedIn(user, `proof-${n}`, { created_at: `2026-03-0${n}` }));
    await signedIn(other, 'proof-other', { ip_address: '198.51.100.1' });
    await signedIn(user, 'proof-support', { ip_address: '198.51.100.2', impersonator_session_id: randomUUID() });
    const attempt = (email: string, at: string, ip: string) => insert('login_attempts', { email, ip_address: ip, success: true, created_at: at });
    for (const n of [1, 2, 3, 4]) await attempt('mina@example.com', `2026-03-0${n}`, '203.0.113.9');
    await attempt('mina@example.com', '2026-01-15', '198.51.100.3');
    await attempt('other@example.com', '2026-03-01', '198.51.100.4');

    const { buildExportZip } = await import('../../../server/services/privacy/exporter.js');
    const { buffer, manifestSummary } = await buildExportZip(config, {
      ...await jobFor('contact', randomUUID(), 'export'), workspace_id: null, subject_type: 'user', subject_id: user, resolved_identity: null,
    } as unknown as PrivacyJobRow);
    const files = unzip(buffer);
    expect(manifestSummary).toMatchObject({ sessions: 5, sign_ins: 4 });
    const sessions = JSON.parse(files['sessions.json']) as Row[];
    expect(sessions[0]).toMatchObject({ client_type: 'web', ip_address: '203.0.113.9', user_agent: 'Mina browser' });
    expect(new Date(String(sessions[0].created_at)).toISOString()).toContain('2026-03-05');
    expect(JSON.parse(files['sign_ins.json'])[0]).toMatchObject({ success: true, ip_address: '203.0.113.9' });
    const all = Object.values(files).join('\n');
    for (const left of ['proof-', '198.51.100', ...ids]) expect(all).not.toContain(left);
  });

  it('S16 the addresses only noted on the contact, but not those another contact has', async () => {
    const held = await contact('Held', { email: ' Held@example.com ' });
    const typist = await contact('Typist', { metadata: { unverified_email: 'typed@example.com', other_email: 'second@example.com' } });
    const guest = await contact('Guest', { email: 'guest@example.com', metadata: { unverified_email: 'Guest@example.com', other_email: 'held@example.com' } });
    const log = (to: string) => insert('email_logs', { workspace_id: ws, recipient_email: to, template_slug: 'visitor_reply_notice', status: 'sent' });
    const typed = [await log('typed@example.com'), await log('second@example.com')];
    const others = [await log('held@example.com'), await log('guest@example.com')];

    const { resolveSubject } = await import('../../../server/services/privacy/identity.js');
    expect((await resolveSubject(config, ws, 'contact', guest)).emails).toEqual(['guest@example.com', 'Guest@example.com']);
    expect((await resolveSubject(config, ws, 'contact', held)).emails).toEqual([' Held@example.com ']);
    const exported = await exportOf('contact', typist);
    expect(exported.json('email_logs.json').map((r) => r.id).sort()).toEqual([...typed].sort());

    expect(await erase('contact', typist)).toMatchObject({ email_logs_anonymized: 2 });
    for (const id of typed) expect((await one('email_logs', id)).recipient_email).toMatch(/^anon_[0-9a-f]+@anonymized\.local$/);
    for (const id of others) expect((await one('email_logs', id)).recipient_email).toMatch(/^(held|guest)@example\.com$/);
  });

  it('S15 erasing one\'s own account deletes the account, and a second run finds it done', async () => {
    const user = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name, phone) VALUES ($1, 'user@test.local', 'User', '+989120000009')`, [user]);
    await q(`INSERT INTO public.user_phone_verifications (user_id, phone_e164) VALUES ($1, '+989120000009')`, [user]);
    await q(`INSERT INTO public.user_credentials (user_id) VALUES ($1)`, [user]);
    await q(`INSERT INTO public.auth_sessions (token_hash, user_id, email, ip_address, expires_at) VALUES ($1, $2, 'user@test.local', '192.0.2.7', now() + interval '1 day')`, [`h-${user}`, user]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'agent')`, [ws, user]);
    await q(`INSERT INTO public.mobile_push_devices (user_id, platform, device_id, workspace_id, push_token) VALUES ($1, 'ios', 'dev-s15', $2, 'tok-s15')`, [user, ws]);
    const [chat] = await q(`INSERT INTO public.conversations (workspace_id, assigned_to, status) VALUES ($1, $2, 'open') RETURNING id`, [ws, user]);

    expect(await ownErasure(user)).toMatchObject({ accounts_deleted: 1 });

    expect(await q('SELECT 1 FROM public.profiles WHERE id = $1', [user])).toEqual([]);
    for (const table of ['user_phone_verifications', 'user_credentials', 'auth_sessions', 'workspace_members', 'mobile_push_devices']) {
      expect(await q(`SELECT 1 FROM public.${table} WHERE user_id = $1`, [user]), table).toEqual([]);
    }
    expect(await one('conversations', String(chat.id))).toMatchObject({ status: 'open' });
    expect(await q('SELECT 1 FROM public.conversations WHERE assigned_to = $1', [user])).toEqual([]);
    // Their files: the deletion worker's.
    expect(await q('SELECT status FROM public.user_deletion_jobs WHERE user_id = $1', [user])).toEqual([{ status: 'purging_user' }]);

    expect(await ownErasure(user)).toMatchObject({ accounts_deleted: 1 });
  });

  it('S15 someone who owns a workspace is refused, and nothing of theirs changes', async () => {
    const user = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner15@test.local', 'Owner')`, [user]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Theirs', $2, $3)`, [randomUUID(), `s15-${user.slice(0, 8)}`, user]);
    await expect(ownErasure(user)).rejects.toThrow(/owns_workspaces/);
    expect(await q('SELECT full_name, email FROM public.profiles WHERE id = $1', [user])).toEqual([{ full_name: 'Owner', email: 'owner15@test.local' }]);
  });
});
