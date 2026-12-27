// @vitest-environment node
/**
 * "How was your chat?" (server/services/visitorRatingReminder.ts; migration
 * 465; docs/visitor-widget/P6.md §9.2): from a chat's real end to the
 * provider's door and back through the way out, on a database built by the
 * whole chain, with the platform's switch of visitor mail turned on (it
 * ships off, which is the third block here):
 *
 *   - one mail, a day after a chat the AI solved, with the site and the way
 *     out and nothing of the chat; by a visitor's end and by the inactivity
 *     close; never for a chat a person answered or nobody solved;
 *   - none for each thing that is off, missing or refused by itself, and
 *     none when it becomes so while the mail waits in the queue;
 *   - one across two backends, a crash between the queue and the record, and
 *     an outage; one a day for an address; once for a chat, also reopened.
 *
 * Only the provider's call is a sink. Driven by TEST_DATABASE_URL; skipped
 * without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RATING_MAIL_WORDS } from '../../../shared/ratingMailWords';
import { VISITOR_MAIL_WORDS } from '../../../shared/visitorMailWords';
import { SITE, TYPED, createVisitorMailPgWorld, platform, sink, until, type ChatOver, type MailChat, type VisitorMailPgWorld } from './visitorMailPgWorld';

vi.mock('../../../server/services/email/providers/resend.js', async () => (await import('./visitorMailPgWorld')).sinkModule);
vi.mock('../../../shared/visitorEmail', async () => (await import('./visitorMailPgWorld')).visitorEmailModule);
vi.mock('../../../server/services/realtime/publish.js', async (original) => ({
  ...(await original<object>()), publishOperatorEvent: async () => undefined, publishConversationEvent: async () => ({ ok: true }),
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SLUG = 'visitor_rating_reminder';

suite('the one reminder of a rating (real PostgreSQL)', () => {
  let world: VisitorMailPgWorld;
  let svc: typeof import('../../../server/services/visitorRatingReminder.js');
  let endVisitorChat: typeof import('../../../server/services/widget/controls/endChat.js')['endVisitorChat'];
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);

  const noted = (chat: MailChat) => q(
    `SELECT closed_message_id AS line, outcome, settled_at IS NOT NULL AS settled, claimed_until IS NOT NULL AS held,
            round(extract(epoch FROM due_at - now()) / 3600)::int AS in_hours
       FROM public.visitor_rating_reminders WHERE conversation_id = $1 ORDER BY created_at`, [chat.id]);
  const outcomeOf = async (chat: MailChat) => (await noted(chat)).map((r) => r.outcome);

  /** A chat the AI answered and, as its memory says, solved. */
  async function solved(over: ChatOver = {}, issueStatus = 'resolved'): Promise<MailChat> {
    const chat = await world.chat({ ...over, metadata: { ai_state: 'ai_managed', ai_memory: { issueStatus }, ...over.metadata } });
    await world.says(chat, 'ai', '19 minutes');
    return chat;
  }
  /** Ended by its visitor; what is noted of it is there when this returns. */
  async function ended(chat: MailChat, notes = 1): Promise<string> {
    const out = await endVisitorChat(world.config, { workspaceId: chat.ws, conversationId: chat.id });
    expect(out).toMatchObject({ outcome: 'ended', answer: { status: 'closed' } });
    await until(() => noted(chat), (rows) => rows.length >= notes);
    return String((out as { answer: { closed_id: string } }).answer.closed_id);
  }
  const askable = async (over: ChatOver = {}) => { const chat = await solved(over); await ended(chat); return chat; };

  /** So many hours pass, for what is noted, held and leased. */
  const later = async (hours = 24.1) => {
    await q(`UPDATE public.visitor_rating_reminders SET due_at = due_at - make_interval(secs => $1), claimed_until = claimed_until - make_interval(secs => $1) WHERE outcome IS NULL`, [hours * 3600]);
    await q(`UPDATE public.observability_ticker_lease SET expires_at = expires_at - make_interval(secs => $1)`, [hours * 3600]);
  };
  const pass = () => svc.runVisitorRatingReminderOnce(world.config);
  const settings = (set: string) => q(`UPDATE public.widget_settings SET ${set} WHERE workspace_id = $1`, [world.ws]);
  const stop = async (chat: MailChat) => {
    const { visitorAddressHash } = await import('../../../server/services/visitorReplyEmail.js');
    await q(`INSERT INTO public.visitor_email_optouts (workspace_id, address_hash) VALUES ($1, $2)`, [chat.ws, visitorAddressHash(chat.email!)]);
  };
  const bounced = (chat: MailChat) => q(`INSERT INTO public.email_suppressions (address, reason, source) VALUES (lower($1), 'hard_bounce', 'test')`, [chat.email]);
  const rate = async (chat: MailChat) => {
    const { rateClosedConversation } = await import('../../../server/services/conversationRatings.js');
    const [row] = await noted(chat);
    await rateClosedConversation(world.config, { workspaceId: chat.ws, conversationId: chat.id, closedId: row.line, score: 5, comment: null });
  };
  const reopen = (chat: MailChat) => q(`UPDATE public.conversations SET status = 'open' WHERE id = $1`, [chat.id]);

  beforeAll(async () => {
    world = await createVisitorMailPgWorld(DSN!, 'p6_rating_reminder');
    svc = await import('../../../server/services/visitorRatingReminder.js');
    ({ endVisitorChat } = await import('../../../server/services/widget/controls/endChat.js'));
  }, 600_000);
  afterAll(async () => { await world?.close(); });
  beforeEach(async () => {
    platform.on = true;
    sink.mails.length = sink.answers.length = 0;
    for (const table of ['visitor_rating_reminders', 'email_outbox', 'email_send_quota', 'visitor_email_optouts', 'email_suppressions', 'platform_domains', 'observability_ticker_lease']) await q(`DELETE FROM public.${table}`);
    await q(`INSERT INTO public.platform_domains (api_base_url) VALUES ('https://api.acme.test')`);
    await settings(`chat_enabled = true, rating_reminder_enabled = true, transcript_email_enabled = false, brand_name = NULL, widget_language = 'auto', locale = 'en', widget_template_options = '{}'`);
    world.forget();
  });

  describe('one mail', () => {
    it('a day after a chat the AI solved: the site, the way out and nothing of the chat', async () => {
      const chat = await solved({ email: 'Ali@Mail.io', said: 'fa' });
      const line = await ended(chat);
      expect(await noted(chat)).toEqual([{ line, outcome: null, settled: false, held: false, in_hours: 24 }]);
      expect(await pass()).toEqual({});

      await later();
      expect(await pass()).toEqual({ queued: 1 });
      expect(await noted(chat)).toEqual([expect.objectContaining({ outcome: 'queued', settled: true, held: false })]);
      expect(sink.mails).toEqual([]); // (in the queue, which is not "sent")
      expect(await world.drain()).toBe(1);

      expect(sink.mails).toHaveLength(1);
      const [mail] = sink.mails;
      expect([mail.to, mail.subject]).toEqual(['Ali@Mail.io', RATING_MAIL_WORDS.fa.subject.replace('{site}', 'acme.io')]);
      expect(mail.html).toContain('https://www.acme.io/');
      expect(mail.text).toContain(RATING_MAIL_WORDS.fa.note);
      expect(mail.headers['List-Unsubscribe']).toMatch(/^<https:\/\/api\.acme\.test\/api\/visitor-email\/unsubscribe\/[^>]+>/);
      expect(JSON.stringify(mail)).not.toContain(TYPED);
      for (const id of [chat.id, chat.contact, chat.visitor, line]) expect(JSON.stringify(mail)).not.toContain(id);

      // Nobody is asked twice, and the day's counters have it once.
      await later();
      expect(await pass()).toEqual({});
      expect(await world.drain()).toBe(0);
      expect([await world.uses('visitor_rating_address'), await world.uses('visitor_rating_workspace')]).toEqual([1, 1]);
    });

    it('for a chat the quiet period ended as for one its visitor ended', async () => {
      const { runConversationIdleCloseOnce, __setIdleCloseLineDelayForTests } = await import('../../../server/services/conversationIdleCloseTicker.js');
      const { __resetInactivityCloseSettingsCache } = await import('../../../server/services/widget/platformSettings.js');
      __setIdleCloseLineDelayForTests(0);
      const chat = await solved();
      await q(`UPDATE public.conversation_messages SET created_at = created_at - interval '30 hours' WHERE conversation_id = $1`, [chat.id]);
      await q(`UPDATE public.conversations SET created_at = created_at - interval '31 hours', updated_at = updated_at - interval '30 hours' WHERE id = $1`, [chat.id]);
      await q(`UPDATE public.widget_platform_settings SET inactivity_close_enabled = true, inactivity_close_default_hours = 24`);
      __resetInactivityCloseSettingsCache();
      try {
        expect(await runConversationIdleCloseOnce(world.config)).toMatchObject({ closed: 1 });
      } finally {
        await q(`UPDATE public.widget_platform_settings SET inactivity_close_enabled = false`);
        __resetInactivityCloseSettingsCache();
      }
      expect(await until(() => noted(chat), (rows) => rows.length > 0)).toHaveLength(1);
      await later();
      expect(await pass()).toEqual({ queued: 1 });
      await world.drain();
      expect(sink.mails.map((m) => m.to)).toEqual([chat.email]);
    });

    it('only for what the AI solved: not where a person answered, it was not solved, or nobody answered', async () => {
      const human = await solved();
      await world.says(human, 'agent', '18 minutes');
      const unsolved = await solved({}, 'open');
      const unanswered = await world.chat({ metadata: { ai_memory: { issueStatus: 'resolved' } } });
      for (const chat of [human, unsolved, unanswered]) await ended(chat, 0);
      await new Promise((r) => setTimeout(r, 200));
      for (const chat of [human, unsolved, unanswered]) expect(await noted(chat)).toEqual([]);
    });

    it('in what the visitor spoke, else the widget\'s one language, their browser\'s, the workspace\'s, as far as the platform has it', async () => {
      const mailedIn = async (over: ChatOver) => {
        await q('DELETE FROM public.email_send_quota');
        await askable(over);
        await later();
        expect(await pass()).toEqual({ queued: 1 });
        await world.drain();
        const subject = sink.mails[sink.mails.length - 1].subject;
        return Object.entries(RATING_MAIL_WORDS).find(([, words]) => words.subject.replace('{site}', 'acme.io') === subject)?.[0];
      };
      expect(await mailedIn({ said: 'tr', browser: 'fa-IR' })).toBe('tr');
      expect(await mailedIn({ said: 'de', browser: 'fa-IR' })).toBe('fa');
      await settings(`locale = 'tr'`);
      expect(await mailedIn({ browser: 'de-DE' })).toBe('tr');
      await settings(`widget_language = 'fa'`);
      expect(await mailedIn({ browser: 'en-US' })).toBe('fa');
      await q(`UPDATE public.platform_settings SET active_locales = ARRAY['tr']`);
      world.forget();
      try { expect(await mailedIn({ said: 'fa' })).toBe('tr'); } finally { await q(`UPDATE public.platform_settings SET active_locales = ARRAY['en', 'fa', 'tr']`); }
    });

    it('signed with the workspace\'s own name, in one line that is no link', async () => {
      const names = [];
      for (const brand of ['Acme\nShop', 'win at evil.test']) {
        await settings(`brand_name = '${brand}'`);
        await q('DELETE FROM public.email_send_quota');
        await askable();
        await later();
        await pass();
        await world.drain();
        names.push(sink.mails[sink.mails.length - 1].text.includes(brand.replace('\n', ' ')));
      }
      expect(names).toEqual([true, false]);
      expect(sink.mails[1].text).toContain('Acme');
    });
  });

  describe('the way out', () => {
    it('asks in the mail\'s words and stops that address\'s next ones, the reply mail\'s too', async () => {
      const chat = await askable({ email: 'stop@mail.io', said: 'tr' });
      await later();
      await pass();
      await world.drain();
      const link = new URL(sink.mails[0].headers['List-Unsubscribe'].match(/<(https:[^>]+)>/)![1]).pathname;
      expect(Buffer.from(link.split('/').pop()!.split('.')[0], 'base64url').toString()).not.toContain('stop@');
      const asked = await world.visit('get', link, {});
      expect([asked.status, asked.text.includes(RATING_MAIL_WORDS.tr.pageQuestion)]).toEqual([200, true]);
      expect(await q('SELECT 1 FROM public.visitor_email_optouts')).toEqual([]); // (a scanner that opens it stops nothing)
      const done = await world.visit('post', link, {});
      expect([done.status, done.text.includes(RATING_MAIL_WORDS.tr.pageDone)]).toEqual([200, true]);

      // The next one: the address of the same contact, in another chat.
      const { signVisitorOptOut, readVisitorOptOut, visitorAddressHash } = await import('../../../server/services/visitorReplyEmail.js');
      const again = await askable({ email: null });
      await q(`UPDATE public.contacts SET email = NULL WHERE id = $1`, [chat.contact]);
      await q(`UPDATE public.contacts SET email = 'Stop@Mail.io' WHERE id = $1`, [again.contact]);
      await q('DELETE FROM public.email_send_quota');
      await later();
      expect(await pass()).toEqual({ opted_out: 1 });
      expect(await world.drain()).toBe(0);
      // The reply mail's link keeps its own words, and a token without the claim is what it always was.
      const claim = { workspaceId: world.ws, addressHash: visitorAddressHash('x@mail.io'), locale: 'tr' };
      const reply = await world.visit('get', `/api/visitor-email/unsubscribe/${signVisitorOptOut(claim)}`, {});
      expect([reply.text.includes(VISITOR_MAIL_WORDS.tr.pageQuestion), reply.text.includes(RATING_MAIL_WORDS.tr.pageQuestion)]).toEqual([true, false]);
      expect(readVisitorOptOut(signVisitorOptOut(claim))).toEqual(claim);
    });
  });

  describe('no mail', () => {
    it('while the platform\'s switch is off, as it ships: nothing is noted, looked at, queued or sent', async () => {
      const waiting = await askable();
      platform.on = false;
      const chat = await solved();
      await ended(chat, 0);
      await new Promise((r) => setTimeout(r, 200));
      expect(await noted(chat)).toEqual([]);
      await later();
      expect(await pass()).toEqual({});
      expect(await noted(waiting)).toEqual([expect.objectContaining({ outcome: null, held: false })]);
      expect(await q('SELECT 1 FROM public.observability_ticker_lease')).toEqual([]); // (not even the lease)
      expect(await svc.queueRatingReminder(world.config, {
        workspaceId: world.ws, closedLineId: 'line', to: 'v@mail.io', workspace: 'Acme', site: 'acme.io', url: `${SITE}/`, locale: 'en', stopUrl: `${SITE}/stop`, until: new Date(Date.now() + 1000),
      })).toBe('off');
      expect(await world.queue(SLUG)).toEqual([]);
    });

    const cases: Array<[name: string, outcome: string, change: (chat: MailChat) => unknown, over?: ChatOver]> = [
      ['the workspace switched it off', 'off', () => settings('rating_reminder_enabled = false')],
      ['the chat is off', 'off', () => settings('chat_enabled = false')],
      ['the workspace asks for no rating', 'off', () => settings(`widget_template_options = '{"csat": false}'`)],
      ['it was rated', 'rated', rate],
      ['it was brought back', 'reopened', reopen],
      ['something was said after the end', 'reopened', (chat) => world.says(chat, 'ai', '0 seconds')],
      ['it is another channel\'s', 'not_widget', (chat) => q(`UPDATE public.conversations SET metadata = metadata || '{"channel": "telegram"}' WHERE id = $1`, [chat.id])],
      ['nobody left an address', 'no_email', () => undefined, { email: null }],
      ['the address is one nobody reads', 'no_email', () => undefined, { email: 'someone@example.com' }],
      ['the address was typed, never confirmed', 'unverified', () => undefined, { claimed: true }],
      ['only an address another contact holds was typed', 'no_email', (chat) => q(`UPDATE public.contacts SET email = NULL, metadata = metadata - 'unverified_email' WHERE id = $1`, [chat.contact]), { claimed: true }],
      ['its reader pressed "stop"', 'opted_out', stop],
      ['the address bounced', 'suppressed', bounced],
      ['the platform has no address for the way out', 'no_way_out', () => q('DELETE FROM public.platform_domains')],
    ];
    it.each(cases)('when %s: %s', async (_name, outcome, change, over) => {
      const chat = await askable(over);
      await later();
      await change(chat);
      world.forget();
      expect(await pass()).toEqual({ [outcome]: 1 });
      expect(await noted(chat)).toEqual([expect.objectContaining({ outcome, settled: true, held: false })]);
      expect(await pass()).toEqual({});
      expect([await world.queue(SLUG), await world.uses('visitor_rating_address')]).toEqual([[], 0]);
    });

    it('when the plan has no such feature, or the workspace names no site', async () => {
      const chat = await askable();
      await later();
      await world.onPlan({}, async () => { expect(await pass()).toEqual({ off: 1 }); });
      expect(await outcomeOf(chat)).toEqual(['off']);

      const homeless = await askable({ page: 'https://elsewhere.test/' });
      await later();
      await q(`UPDATE public.workspace_domains SET domain = 'gone.io', verified = false, is_primary = false WHERE workspace_id = $1`, [world.ws]);
      world.forget();
      try { expect(await pass()).toEqual({ no_site: 1 }); } finally {
        await q(`UPDATE public.workspace_domains SET domain = 'acme.io', verified = true, is_primary = true WHERE workspace_id = $1`, [world.ws]);
      }
      expect(await outcomeOf(homeless)).toEqual(['no_site']);
      expect(await world.queue(SLUG)).toEqual([]);
    });

    it('three days after the chat, and not a second later than that from the queue', async () => {
      const [late, waiting] = [await askable(), await askable()];
      await later(71.5);
      await q(`UPDATE public.visitor_rating_reminders SET due_at = due_at - interval '1 hour' WHERE conversation_id = $1`, [late.id]);
      expect(await pass()).toEqual({ expired: 1, queued: 1 });
      expect([await outcomeOf(late), await outcomeOf(waiting)]).toEqual([['expired'], ['queued']]);
      const [mail] = await world.queue(SLUG);
      const hours = (new Date(String(mail.give_up_at)).getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(0);
      expect(hours).toBeLessThan(1);
    });

    it.each([
      ['rated', rate], ['reopened', reopen], ['opted_out', stop], ['suppressed', bounced],
      ['off', () => settings('rating_reminder_enabled = false')], ['off', () => { platform.on = false; }],
      ['address_changed', (chat: MailChat) => q(`UPDATE public.contacts SET email = 'other-' || $1 || '@mail.io' WHERE id = $1::uuid`, [chat.contact])],
      ['unverified', (chat: MailChat) => q(`UPDATE public.contacts SET metadata = metadata || '{"unverified_email": "x@mail.io"}' WHERE id = $1`, [chat.contact])],
      ['gone', (chat: MailChat) => q(`DELETE FROM public.conversations WHERE id = $1`, [chat.id])],
    ] as Array<[string, (chat: MailChat) => unknown]>)('when it becomes "%s" while the mail waits: the queue lets it go', async (reason, change) => {
      const chat = await askable();
      await later();
      expect(await pass()).toEqual({ queued: 1 });
      // The provider is away at first, and it changes before the second try.
      sink.answers.push('timeout');
      await world.drain();
      await change(chat);
      world.forget();
      await q(`UPDATE public.email_outbox SET next_attempt_at = now()`);
      await world.drain();
      expect(await world.queue(SLUG)).toEqual([expect.objectContaining({ status: 'cancelled', last_error_code: 'withdrawn', last_error: `withdrawn: ${reason}`, emptied: true })]);
      expect(sink.mails).toEqual([]);
    });
  });

  describe('once', () => {
    it('a day for an address, whatever it chatted about, and so many a day for a workspace', async () => {
      const first = await askable({ email: 'twice@mail.io' });
      const second = await solved({ email: null });
      await q(`UPDATE public.conversations SET contact_id = $2 WHERE id = $1`, [second.id, first.contact]);
      await ended(second);
      await later();
      expect(await pass()).toEqual({ queued: 1, capped: 1 });

      const { takeEmailQuota } = await import('../../../server/services/email/sendQuota.js');
      const quota = { scope: 'visitor_rating_workspace', key: world.ws, windowSeconds: 86_400, max: svc.RATING_REMINDERS_PER_WORKSPACE_DAY };
      await takeEmailQuota(world.config, quota);
      await q(`UPDATE public.email_send_quota SET hits = $1 WHERE scope = 'visitor_rating_workspace'`, [svc.RATING_REMINDERS_PER_WORKSPACE_DAY]);
      await askable();
      await later();
      expect(await pass()).toEqual({ capped: 1 });
      expect(await world.queue(SLUG)).toHaveLength(1);
    });

    it('for a chat, also when it was brought back and ended again', async () => {
      const chat = await solved();
      const line = await ended(chat);
      // Nothing said in between: the same end, noted once.
      await reopen(chat);
      expect(await ended(chat)).toBe(line);
      expect(await noted(chat)).toHaveLength(1);
      await later();
      expect(await pass()).toEqual({ queued: 1 });

      await reopen(chat);
      await world.says(chat, 'contact', '0 seconds');
      await world.says(chat, 'ai', '0 seconds');
      expect(await ended(chat, 2)).not.toBe(line);
      await q('DELETE FROM public.email_send_quota');
      await later();
      expect(await pass()).toEqual({ already_asked: 1 });
      expect(await outcomeOf(chat)).toEqual(['queued', 'already_asked']);
      expect(await world.queue(SLUG)).toHaveLength(1);
    });

    it('by one of two backends: one decides at a time, so the address\'s day is counted right', async () => {
      const first = await askable({ email: 'pair@mail.io' });
      const second = await solved({ email: null });
      await q(`UPDATE public.conversations SET contact_id = $2 WHERE id = $1`, [second.id, first.contact]);
      await ended(second);
      await later();
      const passes = await Promise.all([pass(), pass(), pass()]);
      expect(passes.filter((p) => Object.keys(p).length)).toEqual([{ queued: 1, capped: 1 }]);
      await world.drain();
      expect(sink.mails).toHaveLength(1);
    });

    it('after a backend that died with the lease or with the chat in its hand', async () => {
      const chat = await askable();
      await later();
      const { acquireTickerLease } = await import('../../../server/services/observability/tickerLease.js');
      expect(await acquireTickerLease(world.config, SLUG, 'a backend that died')).toBe(true);
      await q('SELECT * FROM public.visitor_rating_reminder_take(1, 300)');
      expect(await pass()).toEqual({});
      await q(`UPDATE public.observability_ticker_lease SET expires_at = now() - interval '1 second'`);
      expect(await pass()).toEqual({}); // (the chat is still held)
      await q(`UPDATE public.visitor_rating_reminders SET claimed_until = now() - interval '1 second'`);
      expect(await pass()).toEqual({ queued: 1 });
      expect(await outcomeOf(chat)).toEqual(['queued']);
      expect(await q('SELECT owner FROM public.observability_ticker_lease')).toEqual([{ owner: null }]);
    });

    it('when the mail was queued and the record of it could not be written: one mail, counted once', async () => {
      const chat = await askable();
      await later();
      await q(`CREATE FUNCTION public.p6_no_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.outcome IS NOT NULL THEN RAISE EXCEPTION 'the disk is full'; END IF; RETURN NEW; END $$`);
      await q(`CREATE TRIGGER p6_no_record BEFORE UPDATE ON public.visitor_rating_reminders FOR EACH ROW EXECUTE FUNCTION public.p6_no_record()`);
      try { expect(await pass()).toEqual({ error: 1 }); } finally { await q(`DROP FUNCTION public.p6_no_record() CASCADE`); }
      expect(await noted(chat)).toEqual([expect.objectContaining({ outcome: null, held: true })]);
      expect(await world.uses('visitor_rating_address')).toBe(0);
      expect(await world.drain()).toBe(1); // (it is out before anybody looks again)

      expect(await pass()).toEqual({});
      await q(`UPDATE public.visitor_rating_reminders SET claimed_until = now() - interval '1 second'`);
      expect(await pass()).toEqual({ queued: 1 });
      await world.drain();
      expect([sink.mails.length, (await world.queue(SLUG)).length, await world.uses('visitor_rating_address')]).toEqual([1, 1, 1]);
    });

    it('after an outage of the queue or the plan, which counts nothing', async () => {
      const chat = await askable();
      await later();
      const again = () => q(`UPDATE public.visitor_rating_reminders SET claimed_until = now() - interval '1 second'`);
      await q('ALTER TABLE public.email_outbox RENAME TO email_outbox_away');
      try { expect(await pass()).toEqual({ error: 1 }); } finally { await q('ALTER TABLE public.email_outbox_away RENAME TO email_outbox'); }
      await again();
      await world.onPlan({ widget_rating_reminder: true }, async () => {
        await q('ALTER FUNCTION public.check_workspace_entitlement(uuid, text) RENAME TO check_workspace_entitlement_away');
        world.forget();
        try { expect(await pass()).toEqual({ error: 1 }); } finally {
          await q('ALTER FUNCTION public.check_workspace_entitlement_away(uuid, text) RENAME TO check_workspace_entitlement');
          world.forget();
        }
        expect([await outcomeOf(chat), await world.uses('visitor_rating_address')]).toEqual([[null], 0]);
        await again();
        // (The data layer looks for a name it misses again once its list is a second old.)
        await new Promise((r) => setTimeout(r, 1_100));
        expect(await pass()).toEqual({ queued: 1 });
      });
      await world.drain();
      expect(sink.mails).toHaveLength(1);
    });
  });
});
