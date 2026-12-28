// @vitest-environment node
/**
 * A translated reply from its preview to the visitor, on a real PostgreSQL
 * through the real routes (docs/visitor-widget/P2B.md §6.3): exactly one
 * message, one use of the AI and one "your message has a reply" notice,
 * however many requests send it at once, by hand twice, or again after a
 * connection was lost; and nothing of the operator's own words in the message.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const TEXT = 'Siparişiniz yolda, yarın sizde.';

suite('sending a translated reply (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let chat: string;

  const thread = { get workspace_id() { return world.ws; }, get conversation_id() { return chat; } };
  const preview = async (text = TEXT) => (await world.post('/api/ai-agent/translation/preview', { ...thread, draft_id: randomUUID(), text }).expect(200)).body.translation as Row & { id: string; text: string };
  const correct = (id: string, text: string) => import('../../../server/services/translation/send.js')
    .then(({ correctTranslation }) => correctTranslation(world.config, { id, workspaceId: world.ws, userId: world.owner, text }));
  const send = (id: string, body: string, key: string = randomUUID()) =>
    world.post('/api/conversations/send-message', { ...thread, body, client_message_id: key, translation: { id } });
  const replies = () => world.q(`SELECT id, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'agent'`, [chat]);
  const uses = () => world.count(
    `SELECT count(*)::int AS n FROM public.ai_usage_events e JOIN public.ai_runs r ON r.id = e.run_id WHERE r.conversation_id = $1 AND e.component_type = 'OUTPUT_TOKENS'`, [chat]);
  const notices = () => world.count(`SELECT count(*)::int AS n FROM public.visitor_reply_notices WHERE conversation_id = $1`, [chat]);
  const row = async (id: string) => (await world.q(`SELECT * FROM public.message_translations WHERE id = $1`, [id]))[0];

  beforeAll(async () => { world = await createTranslationPgWorld(DSN!, 'send_translated'); }, 600_000);
  afterAll(() => world?.close());
  beforeEach(async () => {
    world.ai.reset();
    await world.forget();
    chat = await world.chat();
    await world.says(chat, 'Hallo, wo bleibt mein Paket?');
  });

  it('two sends at once, with the same key or with two, are one message, one use and one notice', async () => {
    for (const keys of [[randomUUID()], [randomUUID(), randomUUID()]]) {
      chat = await world.chat();
      await world.says(chat, 'Hallo, wo bleibt mein Paket?');
      const { id, text } = await preview();
      const asked = Array.from({ length: 6 }, (_, i) => send(id, text, keys[i % keys.length]));
      const answers = await Promise.all(asked);
      const sent = answers.filter((a) => a.status === 200);
      const refused = answers.filter((a) => a.status !== 200);
      expect(sent.length).toBeGreaterThanOrEqual(1);
      expect(new Set(sent.map((a) => a.body.message.id)).size).toBe(1);
      expect(refused.every((a) => a.status === 409 && a.body.code === 'translation_already_sent')).toBe(true);
      // One key: every one of them is told of the one message.
      if (keys.length === 1) expect(refused).toEqual([]);

      const stored = await replies();
      expect(stored).toMatchObject([{ body: text }]);
      expect(await row(id)).toMatchObject({ message_id: stored[0].id, send_key: (stored[0].metadata as Row).client_message_id });
      await vi.waitFor(async () => expect(await notices()).toBe(1));
      expect(await uses()).toBe(1);
      expect(world.ai.calls.length).toBe(keys.length);
      expect(JSON.stringify(stored[0].metadata)).not.toMatch(/Siparişiniz|translation/);
    }
  });

  it('a send after it was sent, a replay, and the thread that shows both texts', async () => {
    const { id, text } = await preview();
    const key = randomUUID();
    const first = await send(id, text, key).expect(200);
    expect((await send(id, text)).body.code).toBe('translation_already_sent');
    expect((await send(id, text, key).expect(200)).body).toMatchObject({ duplicate: true, message: { id: first.body.message.id } });
    expect(await replies()).toHaveLength(1);
    expect(world.ai.calls).toHaveLength(1);
    const read = await world.get(`/api/conversations/${chat}/messages`).expect(200);
    const message = (read.body.messages as Row[]).find((m) => m.id === first.body.message.id)!;
    expect(message).toMatchObject({ body: text, translation: { original: TEXT, text, corrected: false } });
    expect(JSON.stringify(message.metadata)).not.toMatch(/Siparişiniz|translation/);
  });

  it('a correction that races a send: what goes out is what is stored, or nothing does', async () => {
    for (let i = 0; i < 6; i++) {
      chat = await world.chat();
      const { id, text } = await preview();
      const [sent, corrected] = await Promise.all([send(id, text), correct(id, 'Ihr Paket kommt morgen.')]);
      const stored = await replies();
      const kept = await row(id);
      if (sent.status === 200) {
        // The send had it first (the correction was refused), and the row still says what went out.
        expect(corrected).toMatchObject({ ok: false, code: 'translation_already_sent' });
        expect(stored).toMatchObject([{ body: text }]);
        expect(kept.corrected_text).toBeNull();
      } else {
        expect([sent.status, sent.body.code, corrected.ok]).toEqual([409, 'translation_changed', true]);
        expect(stored).toEqual([]);
        await send(id, 'Ihr Paket kommt morgen.').expect(200);
        expect(await replies()).toMatchObject([{ body: 'Ihr Paket kommt morgen.' }]);
      }
    }
  });

  it('a server that stopped before the tie was written: the reply is one, and shows its original', async () => {
    const { id, text } = await preview();
    const key = randomUUID();
    await send(id, text, key).expect(200);
    await world.q(`UPDATE public.message_translations SET message_id = NULL, send_key_at = now() - interval '2 minutes' WHERE id = $1`, [id]);
    const [message] = (await world.get(`/api/conversations/${chat}/messages`)).body.messages.filter((m: Row) => m.sender_type === 'agent');
    expect(message.translation).toMatchObject({ original: TEXT });
    // Neither another send nor a correction takes it, and looking ties it.
    expect((await send(id, text)).body.code).toBe('translation_already_sent');
    expect((await row(id)).message_id).toBe(message.id);
    expect(await replies()).toHaveLength(1);
  });

  it('a send that reserved it and never wrote a message gives it up after a minute', async () => {
    const { id, text } = await preview();
    await world.q(`UPDATE public.message_translations SET send_key = 'lost-send-1', send_key_at = now() WHERE id = $1`, [id]);
    expect((await send(id, text)).body.code).toBe('translation_already_sent');
    await world.q(`UPDATE public.message_translations SET send_key_at = now() - interval '61 seconds' WHERE id = $1`, [id]);
    const answers = await Promise.all([send(id, text), send(id, text)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(await replies()).toHaveLength(1);
  });

  it('an ordinary reply beside it is as ever: one message, no translation, no use', async () => {
    const res = await world.post('/api/conversations/send-message', { ...thread, body: 'Hallo!', client_message_id: randomUUID() }).expect(200);
    expect(res.body.message).not.toHaveProperty('translation');
    expect(await uses()).toBe(0);
    expect(await world.count('SELECT count(*)::int AS n FROM public.message_translations WHERE conversation_id = $1', [chat])).toBe(0);
  });
});
