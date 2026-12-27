// @vitest-environment node
/**
 * "Your message has a reply" (server/services/visitorReplyEmail.ts;
 * migrations 310 and 436) when something fails half way, or the reply is
 * read while the mail waits; on a database built by the whole chain, from
 * the noted reply through the real outbox to the provider's door:
 *
 *   - a refusal that is for good is tried once; an outage is tried again;
 *   - a queue whose answer is lost, and a mail that was queued but not
 *     recorded, are one mail, counted once;
 *   - before each attempt the queue looks once more, and lets go of a mail
 *     whose reply was read, answered or deleted, or whose reader said stop;
 *     what cannot be read then changes nothing;
 *   - the visitor whose mail was let go is told of the next reply.
 *
 * What the mail says and when it is due: visitorReplyEmail310. Only the
 * provider's call is a sink. Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TYPED, createVisitorMailPgWorld, platform, sink, type MailChat, type VisitorMailPgWorld } from './visitorMailPgWorld';

type Queued = { queued: boolean; error?: string };
/** Stands between the service and the real queue, for one test. */
const between = vi.hoisted(() => ({ queue: null as null | ((real: () => Promise<Queued>) => Promise<Queued>) }));
vi.mock('../../../server/services/email/outbox.js', async (original) => {
  const real = await original<typeof import('../../../server/services/email/outbox.js')>();
  const enqueueEmail: typeof real.enqueueEmail = (...args) => (between.queue ? between.queue(() => real.enqueueEmail(...args)) : real.enqueueEmail(...args));
  return { ...real, enqueueEmail };
});
vi.mock('../../../server/services/email/providers/resend.js', async () => (await import('./visitorMailPgWorld')).sinkModule);
vi.mock('../../../shared/visitorEmail', async () => (await import('./visitorMailPgWorld')).visitorEmailModule);

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SLUG = 'visitor_reply_notice';

suite('the reply mail when something fails half way (real PostgreSQL)', () => {
  let world: VisitorMailPgWorld;
  let svc: typeof import('../../../server/services/visitorReplyEmail.js');
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);

  const noticeOf = async (chat: MailChat) => (await q(`SELECT due_at IS NOT NULL AS due, last_sent_at IS NOT NULL AS told FROM public.visitor_reply_notices WHERE conversation_id = $1`, [chat.id]))[0];
  /** The five minutes are over, of what is noted and of what a backend holds. */
  const later = () => q(`UPDATE public.visitor_reply_notices SET due_at = due_at - interval '301 seconds', claimed_until = claimed_until - interval '301 seconds'`);
  const pass = () => svc.runVisitorReplyEmailOnce(world.config);
  /** A person's reply that is due. */
  async function replied(chat: MailChat, ago = '6 minutes'): Promise<string> {
    const id = await world.says(chat, 'agent', ago);
    await svc.noteReplyForVisitor(world.config, { workspaceId: chat.ws, conversationId: chat.id });
    await later();
    return id;
  }
  const waiting = async () => { const chat = await world.chat(); await replied(chat); return chat; };
  const counted = async () => [await world.uses('visitor_reply_address'), await world.uses('visitor_reply_workspace')];
  const readUpTo = (chat: MailChat, ago = '0 seconds') => q(
    `INSERT INTO public.widget_conversation_reads (workspace_id, conversation_id, visitor_id, last_read_at, updated_at) VALUES ($1, $2, $3, now() - $4::interval, now() - $4::interval)`,
    [chat.ws, chat.id, chat.visitor, ago]);
  const stop = (chat: MailChat) => q(`INSERT INTO public.visitor_email_optouts (workspace_id, address_hash) VALUES ($1, $2)`, [chat.ws, svc.visitorAddressHash(chat.email!)]);

  beforeAll(async () => {
    world = await createVisitorMailPgWorld(DSN!, 'p6_reply_recovery');
    svc = await import('../../../server/services/visitorReplyEmail.js');
    await q(`INSERT INTO public.platform_domains (api_base_url) VALUES ('https://api.acme.test')`);
  }, 600_000);
  afterAll(async () => { await world?.close(); });
  beforeEach(async () => {
    // This mail does not stand behind the platform's switch of the other two.
    platform.on = false;
    between.queue = null;
    sink.mails.length = sink.answers.length = 0;
    for (const table of ['visitor_reply_notices', 'email_outbox', 'email_send_quota', 'visitor_email_optouts']) await q(`DELETE FROM public.${table}`);
    world.forget();
  });

  it('when nothing fails: one mail, counted once, with nothing anybody typed', async () => {
    const chat = await waiting();
    expect(await pass()).toEqual({ queued: 1 });
    expect(await world.drain()).toBe(1);
    expect(sink.mails.map((m) => m.to)).toEqual([chat.email]);
    expect(JSON.stringify(sink.mails)).not.toContain(TYPED);
    expect([await noticeOf(chat), await counted()]).toEqual([{ due: false, told: true }, [1, 1]]);
  });

  it.each(['invalid_request', 'invalid_recipient', 'expired'])('a refusal that is for good (%s) is tried once, and the next reply is looked at again', async (error) => {
    const chat = await waiting();
    let asked = 0;
    between.queue = async () => { asked += 1; return { queued: false, error }; };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await pass()).toEqual({ not_queued: 1 });
    expect(warn.mock.calls.flat().join(' ')).not.toContain(chat.email);
    warn.mockRestore();
    await later();
    expect(await pass()).toEqual({});
    expect([asked, await noticeOf(chat), await counted()]).toEqual([1, { due: false, told: false }, [0, 0]]);

    between.queue = null;
    await replied(chat, '5 minutes');
    expect(await pass()).toEqual({ queued: 1 });
  });

  it('a queue that is away before it took the mail is asked again five minutes later', async () => {
    const chat = await waiting();
    await q('ALTER TABLE public.email_outbox RENAME TO email_outbox_away');
    try { expect(await pass()).toEqual({ error: 1 }); } finally { await q('ALTER TABLE public.email_outbox_away RENAME TO email_outbox'); }
    expect([await noticeOf(chat), await counted()]).toEqual([{ due: true, told: false }, [0, 0]]);
    expect(await pass()).toEqual({}); // (not before)
    await later();
    await new Promise((r) => setTimeout(r, 1_100)); // (the data layer looks for a missing name again after a second)
    expect(await pass()).toEqual({ queued: 1 });
    await world.drain();
    expect([sink.mails.length, await counted()]).toEqual([1, [1, 1]]);
  });

  it.each([
    ['is lost on the way', async (real: () => Promise<Queued>): Promise<Queued> => { await real(); throw new Error('socket hang up'); }],
    ['says it is away', async (real: () => Promise<Queued>): Promise<Queued> => { await real(); return { queued: false, error: 'outbox_unavailable' }; }],
  ])('a queue that took the mail, whose answer %s: one mail all the same, counted once', async (_how, answer) => {
    for (const sentMeanwhile of [false, true]) {
      sink.mails.length = 0;
      await q('DELETE FROM public.email_send_quota');
      await q('DELETE FROM public.email_outbox');
      const chat = await waiting();
      between.queue = answer;
      expect(await pass()).toEqual({ error: 1 });
      expect([(await world.queue(SLUG)).length, await noticeOf(chat), await counted()]).toEqual([1, { due: true, told: false }, [0, 0]]);
      between.queue = null;
      if (sentMeanwhile) expect(await world.drain()).toBe(1);
      await later();
      expect(await pass()).toEqual({ queued: 1 });
      await world.drain();
      await later();
      expect(await pass()).toEqual({});
      expect([sentMeanwhile, sink.mails.length, (await world.queue(SLUG)).length, await noticeOf(chat), await counted()])
        .toEqual([sentMeanwhile, 1, 1, { due: false, told: true }, [1, 1]]);
    }
  });

  it('a mail that was queued but could not be recorded: looked at again, one mail, counted once', async () => {
    const chat = await waiting();
    await q(`CREATE FUNCTION public.p6_no_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.last_sent_at IS NOT NULL THEN RAISE EXCEPTION 'the disk is full'; END IF; RETURN NEW; END $$`);
    await q(`CREATE TRIGGER p6_no_record BEFORE UPDATE ON public.visitor_reply_notices FOR EACH ROW EXECUTE FUNCTION public.p6_no_record()`);
    try { expect(await pass()).toEqual({ error: 1 }); } finally { await q('DROP FUNCTION public.p6_no_record() CASCADE'); }
    expect([(await world.queue(SLUG)).length, await noticeOf(chat), await counted()]).toEqual([1, { due: true, told: false }, [0, 0]]);
    expect(await world.drain()).toBe(1);
    await later();
    expect(await pass()).toEqual({ queued: 1 });
    await world.drain();
    expect([sink.mails.length, (await world.queue(SLUG)).length, await noticeOf(chat), await counted()]).toEqual([1, 1, { due: false, told: true }, [1, 1]]);
  });

  describe('the queue\'s last look', () => {
    const replyOf = (chat: MailChat) => q(`SELECT id FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'agent'`, [chat.id]);
    const cases: Array<[string, string, (chat: MailChat) => unknown]> = [
      ['they read the reply', 'seen', (chat) => readUpTo(chat)],
      ['they wrote after it', 'seen', (chat) => world.says(chat, 'contact', '0 seconds')],
      ['they said stop', 'opted_out', stop],
      ['the reply was deleted', 'gone', async (chat) => q(`DELETE FROM public.conversation_messages WHERE id = $1`, [(await replyOf(chat))[0].id])],
      ['the reply is a note of the team now', 'gone', async (chat) => q(`UPDATE public.conversation_messages SET metadata = '{"internal": true}' WHERE id = $1`, [(await replyOf(chat))[0].id])],
    ];
    it.each(cases)('lets go of a mail that waited, when %s: %s', async (_when, reason, change) => {
      // At once, and after a first try the provider did not answer.
      for (const triedBefore of [false, true]) {
        await q('DELETE FROM public.email_outbox');
        const chat = await waiting();
        expect(await pass()).toEqual({ queued: 1 });
        if (triedBefore) { sink.answers.push('timeout'); await world.drain(); }
        await change(chat);
        await q('UPDATE public.email_outbox SET next_attempt_at = now()');
        await world.drain();
        expect([triedBefore, await world.queue(SLUG)]).toEqual([triedBefore, [expect.objectContaining({
          status: 'cancelled', attempts: triedBefore ? 2 : 1, last_error_code: 'withdrawn', last_error: `withdrawn: ${reason}`, emptied: true,
        })]]);
        expect(sink.mails).toEqual([]);
      }
    });

    it('sends what is still news: they read only what stood before it, or something else was written since', async () => {
      const before = await waiting();
      await readUpTo(before, '10 minutes');
      const more = await waiting();
      expect(await pass()).toEqual({ queued: 2 });
      await world.says(more, 'agent', '0 seconds');
      await world.says(more, 'ai', '0 seconds');
      await world.drain();
      expect(sink.mails.map((m) => m.to).sort()).toEqual([before.email, more.email].sort());
    });

    it('that fails says nothing: the mail goes, as it always did; and no other mail is looked at', async () => {
      const chat = await waiting();
      await pass();
      const { enqueueEmail } = await import('../../../server/services/email/outbox.js');
      await enqueueEmail(world.config, { workspaceId: world.ws, to: 'someone@mail.io', subject: 'A receipt', html: '<p>A receipt</p>' });
      await stop(chat);
      await q('ALTER TABLE public.visitor_email_optouts RENAME TO optouts_away');
      try { expect(await world.drain()).toBe(2); } finally { await q('ALTER TABLE public.optouts_away RENAME TO visitor_email_optouts'); }
      expect(sink.mails.map((m) => m.to).sort()).toEqual([chat.email, 'someone@mail.io'].sort());
    });

    it('leaves the visitor to be told of the next reply', async () => {
      const chat = await waiting();
      expect(await pass()).toEqual({ queued: 1 });
      await readUpTo(chat);
      await world.drain();
      expect(sink.mails).toEqual([]);
      // Ten minutes later they are gone again, and somebody answers.
      await q(`UPDATE public.visitor_reply_notices SET last_sent_at = last_sent_at - interval '10 minutes'`);
      await q(`UPDATE public.widget_conversation_reads SET last_read_at = last_read_at - interval '9 minutes', updated_at = updated_at - interval '9 minutes' WHERE conversation_id = $1`, [chat.id]);
      await replied(chat);
      expect(await pass()).toEqual({ queued: 1 });
      await world.drain();
      expect(sink.mails.map((m) => m.to)).toEqual([chat.email]);
    });
  });
});
