// @vitest-environment node
/**
 * One translation, two servers (docs/visitor-widget/P2B.md §3): real
 * processes of their own against one PostgreSQL. Two that are asked at the
 * same moment ask the model once; one that dies before the model's use was
 * counted is followed by another try; one that dies after it (the answer
 * came, the text was not stored yet) is not paid for a second time by
 * itself (its run is left to the billing recovery, as any crashed run is).
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

suite('one translation, two servers (real PostgreSQL, real processes)', () => {
  let world: TranslationPgWorld;
  let locker: pg.Client;
  const children: ChildProcess[] = [];

  const work = (conversation: string, message: string, text: string) => ({
    workspaceId: world.ws, conversationId: conversation, actorId: world.owner, of: { messageId: message }, text, sourceLanguage: null, targetLanguage: 'tr',
  });
  /** A server of its own; `result` is what it said before it went, null when it was killed. */
  const start = (of: ReturnType<typeof work>) => {
    const child = spawn(process.execPath, ['--import', 'tsx', resolve(__dirname, 'translationWorker.ts'), JSON.stringify(of)], {
      env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let out = '';
    child.stdout!.on('data', (chunk) => { out += chunk; });
    child.stderr!.on('data', (chunk) => { out += chunk; });
    const result = new Promise<Row | null>((done, fail) => child.on('exit', (code, signal) => {
      const said = /^RESULT (.*)$/m.exec(out)?.[1];
      if (said) done(JSON.parse(said));
      else if (signal) done(null);
      else fail(new Error(`the worker stopped with ${code}: ${out.slice(-2000)}`));
    }));
    return { child, result };
  };
  const rowOf = async (message: string) => (await world.q(`SELECT * FROM public.message_translations WHERE message_id = $1`, [message]))[0];
  const runs = (message: string) => world.count(
    `SELECT count(*)::int AS n FROM public.ai_runs r JOIN public.message_translations t ON r.operation_idempotency_key LIKE '%' || t.id || '%' WHERE t.message_id = $1`, [message]);
  const usage = (message: string) => world.count(
    `SELECT count(DISTINCT e.run_id)::int AS n FROM public.ai_usage_events e JOIN public.ai_runs r ON r.id = e.run_id
     JOIN public.message_translations t ON r.operation_idempotency_key LIKE '%' || t.id || '%' WHERE t.message_id = $1`, [message]);
  const expireLease = (message: string) => world.q(`UPDATE public.message_translations SET lease_expires_at = now() - interval '1 second' WHERE message_id = $1`, [message]);
  const ask = async (conversation: string, message: string, retry = false) =>
    (await world.post('/api/ai-agent/translation/messages', { workspace_id: world.ws, conversation_id: conversation, message_ids: [message], retry }).expect(200)).body.results[0].translation as Row;

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'translation_store');
    locker = new pg.Client({ connectionString: world.base.url });
    await locker.connect();
  }, 600_000);
  afterAll(async () => {
    for (const child of children) child.kill('SIGKILL');
    await locker?.end().catch(() => undefined);
    await world?.close();
  });
  beforeEach(async () => { world.ai.reset(); await world.forget(); });

  it('two that are asked at once: one asks the model, the other finds it being done', async () => {
    const text = 'Hallo, wo bleibt eigentlich mein Paket?';
    const chat = await world.chat();
    const message = await world.says(chat, text);
    // Slow enough that both are up while it is asked.
    world.ai.answer({ kind: 'ok', delayMs: 6_000 });
    const both = [start(work(chat, message, text)), start(work(chat, message, text))];
    const answers = await Promise.all(both.map((w) => w.result));
    expect(answers.filter((a) => a?.worked)).toEqual([{ worked: true, status: 'ready' }]);
    expect(world.ai.calls).toHaveLength(1);
    expect(await runs(message)).toBe(1);
    expect(await usage(message)).toBe(1);
    expect(await rowOf(message)).toMatchObject({ status: 'ready', attempt: 1, translated_text: `[tr] ${text}` });
    // And this server, asked later, asks nobody.
    expect(await ask(chat, message)).toMatchObject({ status: 'ready' });
    expect(world.ai.calls).toHaveLength(1);
  }, 60_000);

  it('one that dies before the use was counted: the next one tries again, and that is the only charge', async () => {
    const text = 'Guten Tag, wann öffnet Ihr Laden wieder?';
    const chat = await world.chat();
    const message = await world.says(chat, text);
    world.ai.answer([{ kind: 'ok', delayMs: 60_000 }, { kind: 'ok' }]);
    const worker = start(work(chat, message, text));
    await vi.waitFor(() => expect(world.ai.calls).toHaveLength(1), { timeout: 30_000, interval: 50 });
    worker.child.kill('SIGKILL');
    expect(await worker.result).toBeNull();
    // Still held: nobody takes it from a worker that may only be slow.
    expect(await ask(chat, message)).toMatchObject({ status: 'pending', attempt: 1 });
    await expireLease(message);
    expect(await ask(chat, message)).toMatchObject({ status: 'ready', attempt: 2 });
    expect(world.ai.calls).toHaveLength(2);
    expect(await usage(message)).toBe(1);
  }, 60_000);

  it('one that dies between the answer and the storing: no second charge by itself', async () => {
    const text = 'Können Sie mir bitte eine Rechnung schicken?';
    const chat = await world.chat();
    const message = await world.says(chat, text);
    world.ai.answer({ kind: 'ok', delayMs: 1_000 });
    const worker = start(work(chat, message, text));
    await vi.waitFor(() => expect(world.ai.calls).toHaveLength(1), { timeout: 30_000, interval: 20 });
    // The row is held here, so the worker's storing waits while its use is written.
    await locker.query('BEGIN');
    await locker.query(`SELECT 1 FROM public.message_translations WHERE message_id = $1 FOR UPDATE`, [message]);
    try {
      await vi.waitFor(async () => expect(await usage(message)).toBe(1), { timeout: 30_000, interval: 50 });
      worker.child.kill('SIGKILL');
      expect(await worker.result).toBeNull();
      // Its connection goes with it: what it had asked for is not carried out.
      await world.q(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
    } finally {
      await locker.query('ROLLBACK');
    }
    expect(await rowOf(message)).toMatchObject({ status: 'pending', translated_text: null });

    await expireLease(message);
    expect(await ask(chat, message)).toMatchObject({ status: 'failed', error: 'answer_lost', attempt: 1 });
    expect(world.ai.calls).toHaveLength(1);
    expect(await usage(message)).toBe(1);
    // A person's retry is a new use, and says so by its own run.
    world.ai.answer({ kind: 'ok' });
    expect(await ask(chat, message, true)).toMatchObject({ status: 'ready', attempt: 2 });
    expect(await runs(message)).toBe(2);
    expect(await usage(message)).toBe(2);
  }, 90_000);
});
