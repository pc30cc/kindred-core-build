// @vitest-environment node
/**
 * 449b — message translations, against a database built by the whole
 * migration chain: one worker per translation (two connections at once), a
 * worker that went away judged by its billing run, a late or stale result
 * stored nowhere, an edited or erased message without translations, and the
 * file run twice more.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';
import { TRANSLATION_LIMITS, translationRunKey } from '../../../shared/messageTranslation';
import { VISITOR_LANGUAGE_IDS } from '../../../shared/visitorLanguages';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/449b_message_translation.sql'), 'utf8');
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

type Row = Record<string, unknown>;
interface Claim { outcome: string; translation: Row & { id: string; lease_token: string; attempt: number; status: string } }

suite('449b — message translation (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  let other: pg.Client;
  const ws = randomUUID();
  const owner = randomUUID();
  let conversation: string;
  let message: string;
  const BODY = 'Hallo, wo ist meine Bestellung?';

  const q = async (sql: string, p: unknown[] = [], on: pg.Client = base.db) => (await on.query(sql, p)).rows as Row[];
  const inbound = (over: Row = {}) => ({
    workspace_id: ws, conversation_id: conversation, direction: 'inbound', message_id: message, draft_id: null,
    operation_key: sha(`in:${message}`), source_hash: sha(BODY), source_text: null,
    requested_source_language: null, target_language: 'tr', actor_id: owner, ...over,
  });
  const outbound = (over: Row = {}) => ({
    ...inbound(), direction: 'outbound', message_id: null, draft_id: randomUUID(), operation_key: sha(randomUUID()),
    source_hash: sha('Merhaba'), source_text: 'Merhaba', target_language: 'de', ...over,
  });
  const claim = async (op: Row, retry = false, on?: pg.Client, lease: number = TRANSLATION_LIMITS.leaseSeconds, max: number = TRANSLATION_LIMITS.attempts) =>
    (await q('SELECT public.message_translation_claim($1, $2, $3, $4) AS r', [JSON.stringify(op), retry, lease, max], on))[0].r as Claim;
  const finish = async (c: Claim, result: Row, on?: pg.Client) =>
    (await q('SELECT public.message_translation_finish($1, $2, $3) AS r', [c.translation.id, c.translation.lease_token, JSON.stringify(result)], on))[0].r as Row | null;
  const expire = (id: string) => q(`UPDATE public.message_translations SET lease_expires_at = now() - interval '1 second' WHERE id = $1`, [id]);
  const run = async (key: string, usage: boolean) => {
    const [r] = await q(
      `INSERT INTO public.ai_runs (workspace_id, conversation_id, entry_point, mode, operation_idempotency_key, operation_request_hash)
       VALUES ($1, $2, 'message_translation', 'METER_ONLY', $3, 'h') RETURNING id`, [ws, conversation, key]);
    if (!usage) return;
    const [step] = await q(
      `INSERT INTO public.ai_run_steps (run_id, step_kind, provider, state) VALUES ($1, 'COMPLETION', 'fake', 'SUCCEEDED') RETURNING id`, [r.id]);
    await q(
      `INSERT INTO public.ai_usage_events (run_id, step_id, workspace_id, component_type, usage_event_key, payload_hash, provider, quantity)
       VALUES ($1, $2, $3, 'INPUT_TOKENS', 'u1', 'h', 'fake', 10)`, [r.id, step.id, ws]);
  };

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `message_translation_449b_${Date.now()}`);
    other = new pg.Client({ connectionString: base.url });
    await other.connect();
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner449b@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner449b@example.test') ON CONFLICT DO NOTHING`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', 'w-449b', $2)`, [ws, owner]);
  }, 600_000);
  afterAll(async () => { await other?.end().catch(() => undefined); await base?.drop(); });
  beforeEach(async () => {
    conversation = (await q(`INSERT INTO public.conversations (workspace_id) VALUES ($1) RETURNING id`, [ws]))[0].id as string;
    message = (await q(
      `INSERT INTO public.conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'contact', $2) RETURNING id`, [conversation, BODY]))[0].id as string;
  });

  it('gives one translation to one of two workers that ask at the same moment', async () => {
    const answers = await Promise.all([claim(inbound()), claim(inbound(), false, other)]);
    expect(answers.map((a) => a.outcome).sort()).toEqual(['claimed', 'existing']);
    expect(new Set(answers.map((a) => a.translation.id)).size).toBe(1);
    expect(answers[0].translation).toMatchObject({ status: 'pending', attempt: 1, source_text: null });
    // A retry while it runs is not a second try.
    expect((await claim(inbound(), true, other)).outcome).toBe('existing');
  });

  it('hands a stored translation to everyone who asks again', async () => {
    const c = await claim(inbound());
    expect(await finish(c, { status: 'ready', translated_text: 'Merhaba, siparişim nerede?', source_language: 'de' }))
      .toMatchObject({ status: 'ready', source_language: 'de', lease_token: null });
    for (const retry of [false, true]) {
      expect(await claim(inbound(), retry, other)).toMatchObject({
        outcome: 'existing', translation: { status: 'ready', translated_text: 'Merhaba, siparişim nerede?', attempt: 1 },
      });
    }
  });

  it('a failure waits for a person, whose retry is a new try, up to the limit', async () => {
    await finish(await claim(inbound()), { status: 'failed', error_code: 'ai_unavailable' });
    expect(await claim(inbound())).toMatchObject({ outcome: 'existing', translation: { status: 'failed', attempt: 1 } });
    const second = await claim(inbound(), true);
    expect(second).toMatchObject({ outcome: 'claimed', translation: { attempt: 2, error_code: null } });
    await finish(second, { status: 'failed', error_code: 'invalid_answer' });
    expect(await claim(inbound(), true, undefined, 120, 2)).toMatchObject({ outcome: 'attempts_used', translation: { status: 'failed' } });
  });

  it('a skipped message is translated when a person asks for it', async () => {
    await finish(await claim(inbound()), { status: 'skipped', skip_reason: 'same_language', source_language: 'tr' });
    expect((await claim(inbound())).outcome).toBe('existing');
    expect(await claim(inbound(), true)).toMatchObject({ outcome: 'claimed', translation: { attempt: 2, skip_reason: null } });
  });

  it('a worker that went away before any use was counted: the next one tries again, once', async () => {
    const c = await claim(inbound());
    await run(translationRunKey(c.translation.id, 1), false);
    await expire(c.translation.id);
    const next = await Promise.all([claim(inbound()), claim(inbound(), false, other)]);
    expect(next.map((a) => a.outcome).sort()).toEqual(['claimed', 'existing']);
    expect(next.every((a) => a.translation.attempt === 2)).toBe(true);
    // The first worker comes back late: its answer has no place any more.
    expect(await finish(c, { status: 'ready', translated_text: 'spät' })).toBeNull();
  });

  it('a worker that went away after the use was counted: no second charge by itself', async () => {
    const c = await claim(inbound());
    await run(translationRunKey(c.translation.id, 1), true);
    await expire(c.translation.id);
    const next = await Promise.all([claim(inbound()), claim(inbound(), false, other)]);
    for (const a of next) expect(a).toMatchObject({ outcome: 'existing', translation: { status: 'failed', error_code: 'answer_lost', attempt: 1 } });
    expect(await claim(inbound(), true)).toMatchObject({ outcome: 'claimed', translation: { attempt: 2 } });
  });

  it('an edited or erased message loses its translations, and a result on its way is dropped', async () => {
    const c = await claim(inbound());
    const reply = (await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'agent', 'Hallo') RETURNING id`, [conversation]))[0].id;
    await q(`UPDATE public.conversation_messages SET metadata = '{"a":1}' WHERE id = $1`, [message]);
    expect(await q('SELECT count(*)::int AS n FROM public.message_translations WHERE message_id = $1', [message])).toEqual([{ n: 1 }]);
    await q(`UPDATE public.conversation_messages SET body = '[deleted by user request]' WHERE id = $1`, [message]);
    expect(await q('SELECT 1 FROM public.message_translations WHERE message_id = $1', [message])).toEqual([]);
    expect(await finish(c, { status: 'ready', translated_text: 'x' })).toBeNull();
    // Asked for with the text read before the edit, or for a team's message: nothing is kept.
    await expect(claim(inbound())).rejects.toMatchObject({ code: 'P0002' });
    await expect(claim(inbound({ message_id: reply, source_hash: sha('Hallo'), operation_key: sha('r') }))).rejects.toMatchObject({ code: 'P0002' });
  });

  it('an erasure and a result at the same moment never leave a translation behind', async () => {
    for (let i = 0; i < 15; i++) {
      const text = `Hallo ${i}`;
      const id = (await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'contact', $2) RETURNING id`, [conversation, text]))[0].id as string;
      const c = await claim(inbound({ message_id: id, operation_key: sha(id), source_hash: sha(text) }));
      await Promise.all([
        finish(c, { status: 'ready', translated_text: 'x' }),
        q(`UPDATE public.conversation_messages SET body = 'gone' WHERE id = $1`, [id], other),
      ]);
      expect(await q('SELECT 1 FROM public.message_translations WHERE message_id = $1', [id])).toEqual([]);
    }
  });

  it('a result touches its message, a claim does not', async () => {
    const at = async () => ((await q('SELECT updated_at FROM public.conversation_messages WHERE id = $1', [message]))[0].updated_at as Date).getTime();
    const before = await at();
    const c = await claim(inbound());
    expect(await at()).toBe(before);
    await new Promise((r) => setTimeout(r, 5));
    await finish(c, { status: 'ready', translated_text: 'x' });
    expect(await at()).toBeGreaterThan(before);
  });

  it('refuses another workspace\'s conversation, and what the columns do not hold', async () => {
    await expect(claim(inbound({ workspace_id: randomUUID() }))).rejects.toMatchObject({ code: 'P0002' });
    await expect(claim(outbound({ source_text: null }))).rejects.toMatchObject({ code: '23514' });
    await expect(claim(outbound({ source_text: 'x'.repeat(TRANSLATION_LIMITS.textChars + 1) }))).rejects.toMatchObject({ code: '23514' });
    await expect(claim(outbound({ target_language: 'de; drop' }))).rejects.toMatchObject({ code: '23514' });
    for (const id of VISITOR_LANGUAGE_IDS) expect((await claim(outbound({ target_language: id }))).outcome).toBe('claimed');
    const c = await claim(outbound());
    await expect(finish(c, { status: 'ready' })).rejects.toMatchObject({ code: '23514' });
    await expect(finish(c, { status: 'ready', translated_text: 'x'.repeat(TRANSLATION_LIMITS.resultChars + 1) })).rejects.toMatchObject({ code: '23514' });
  });

  it('one reply has one original, and only a ready one is ever sent', async () => {
    const reply = (await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'agent', 'Hallo') RETURNING id`, [conversation]))[0].id;
    const [a, b] = [await claim(outbound()), await claim(outbound())];
    await expect(q('UPDATE public.message_translations SET message_id = $1 WHERE id = $2', [reply, a.translation.id])).rejects.toMatchObject({ code: '23514' });
    await finish(a, { status: 'ready', translated_text: 'Hallo' });
    await finish(b, { status: 'ready', translated_text: 'Hallo' });
    await q('UPDATE public.message_translations SET message_id = $1, send_key = $2 WHERE id = $3', [reply, 'client-1', a.translation.id]);
    await expect(q('UPDATE public.message_translations SET message_id = $1 WHERE id = $2', [reply, b.translation.id])).rejects.toMatchObject({ code: '23505' });
  });

  it('a reply never sent goes after a week, a sent one stays', async () => {
    const [draft, sent] = [await claim(outbound()), await claim(outbound())];
    const reply = (await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'agent', 'Hallo') RETURNING id`, [conversation]))[0].id;
    for (const c of [draft, sent]) await finish(c, { status: 'ready', translated_text: 'Hallo' });
    await q('UPDATE public.message_translations SET message_id = $1 WHERE id = $2', [reply, sent.translation.id]);
    await q(`UPDATE public.message_translations SET created_at = now() - make_interval(days => $1) - interval '1 hour' WHERE id = ANY($2)`,
      [TRANSLATION_LIMITS.unsentDays, [draft.translation.id, sent.translation.id]]);
    await claim(inbound());
    expect(await q('SELECT id FROM public.message_translations WHERE id = ANY($1)', [[draft.translation.id, sent.translation.id]])).toEqual([{ id: sent.translation.id }]);
  });

  it('a conversation goes with its setting and its translations', async () => {
    await q('INSERT INTO public.conversation_translation_settings (conversation_id, workspace_id, enabled, visitor_language) VALUES ($1, $2, true, $3)', [conversation, ws, 'de']);
    await expect(q(`UPDATE public.conversation_translation_settings SET visitor_language = 'German' WHERE conversation_id = $1`, [conversation])).rejects.toMatchObject({ code: '23514' });
    await finish(await claim(inbound()), { status: 'ready', translated_text: 'x' });
    await q('DELETE FROM public.conversations WHERE id = $1', [conversation]);
    expect(await q('SELECT 1 FROM public.message_translations WHERE conversation_id = $1 UNION ALL SELECT 1 FROM public.conversation_translation_settings WHERE conversation_id = $1', [conversation])).toEqual([]);
  });

  it('only the server reads and claims, and "Delete the data" names both tables', async () => {
    await base.db.query('SET ROLE service_role');
    try {
      const c = await claim(inbound());
      expect(c.outcome).toBe('claimed');
      await expire(c.translation.id);
      expect((await claim(inbound())).translation.attempt).toBe(2);
    } finally { await base.db.query('RESET ROLE'); }
    for (const role of ['anon', 'authenticated']) {
      expect(await q(
        `SELECT has_table_privilege($1, 'public.message_translations', 'SELECT') AS t,
                has_table_privilege($1, 'public.conversation_translation_settings', 'SELECT') AS s,
                has_function_privilege($1, 'public.message_translation_claim(jsonb, boolean, integer, integer)', 'EXECUTE') AS c,
                has_function_privilege($1, 'public.message_translation_finish(uuid, uuid, jsonb)', 'EXECUTE') AS f`, [role],
      )).toEqual([{ t: false, s: false, c: false, f: false }]);
    }
    const [{ tables }] = await q('SELECT public.admin_reset_operational_tables() AS tables') as Array<{ tables: string[] }>;
    for (const name of ['message_translations', 'conversation_translation_settings']) expect(tables.filter((t) => t === name)).toEqual([name]);
  });

  it('a reading language is a language tag or none', async () => {
    expect(await q('SELECT chat_reading_language FROM public.profiles WHERE id = $1', [owner])).toEqual([{ chat_reading_language: null }]);
    for (const id of VISITOR_LANGUAGE_IDS) await q('UPDATE public.profiles SET chat_reading_language = $1 WHERE id = $2', [id, owner]);
    await expect(q(`UPDATE public.profiles SET chat_reading_language = 'Deutsch!' WHERE id = $1`, [owner])).rejects.toMatchObject({ code: '23514' });
  });

  it('run twice more, it changes nothing', async () => {
    const shape = () => q(
      `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid IN ('public.message_translations'::regclass, 'public.conversation_translation_settings'::regclass, 'public.profiles'::regclass)
       UNION ALL SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('message_translations', 'conversation_translation_settings')
       UNION ALL SELECT tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname ~ 'translation'
       UNION ALL SELECT 'purge', public.admin_reset_operational_tables()::text
       ORDER BY 1, 2`);
    const rows = () => q('SELECT * FROM public.message_translations ORDER BY id');
    const before = [await shape(), await rows()];
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect([await shape(), await rows()]).toEqual(before);
  });
});
