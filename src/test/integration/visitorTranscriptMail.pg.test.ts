// @vitest-environment node
/**
 * The transcript by e-mail (server/services/visitorTranscript.ts; migrations
 * 276 and 465; docs/visitor-widget/P6.md §9.1), from the widget's real routes
 * to the provider's door, on a database built by the whole chain, with the
 * platform's switch of visitor mail turned on (it ships off):
 *
 *   - exactly one mail when everything is permitted, to the confirmed address
 *     of the conversation's own contact, after the visitor said yes to it;
 *   - none for each thing that is off, missing or refused by itself, and the
 *     widget is offered nothing then;
 *   - an address, a contact or a "yes" that is another one now: asked again,
 *     also when it changes between the claim and the send;
 *   - two at once are one, a crash counts as sent, a failure does not; and
 *     what the platform keeps of it has neither the text nor the address of
 *     a page.
 *
 * What the mail looks like is afterChat276's. Only the provider's call is a
 * sink. Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { TYPED, createVisitorMailPgWorld, platform, sink, until, type Answer, type ChatOver, type MailChat, type Row, type VisitorMailPgWorld } from './visitorMailPgWorld';

vi.mock('../../../server/services/email/providers/resend.js', async () => (await import('./visitorMailPgWorld')).sinkModule);
vi.mock('../../../shared/visitorEmail', async () => (await import('./visitorMailPgWorld')).visitorEmailModule);
vi.mock('../../../server/services/realtime/publish.js', async (original) => ({
  ...(await original<object>()), publishOperatorEvent: async () => undefined, publishConversationEvent: async () => ({ ok: true }),
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const DISABLED = [403, { error: 'transcript_disabled', code: 'TRANSCRIPT_DISABLED' }];
const AWAY = [503, { error: 'email_unavailable' }];
const NO_ADDRESS = [409, { error: 'no_email' }];

suite('the transcript by e-mail, by its routes (real PostgreSQL)', () => {
  let world: VisitorMailPgWorld;
  let transcript: typeof import('../../../server/services/visitorTranscript.js');
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);
  const settings = (set: string) => q(`UPDATE public.widget_settings SET ${set} WHERE workspace_id = $1`, [world.ws]);
  const provider = JSON.stringify({ provider_name: 'resend', config: { api_key: 're_test', from_email: 'no-reply@example.test', from_name: 'Sender' } });

  async function answered(over: ChatOver = {}): Promise<MailChat> {
    const chat = await world.chat(over);
    await world.says(chat, 'agent', '19 minutes');
    return chat;
  }
  const card = (chat: MailChat, visitor = chat.visitor) =>
    world.visit('get', `/api/widget/conversations/${chat.id}/csat?workspace_id=${chat.ws}`, { visitor, ws: chat.ws });
  const offer = async (chat: MailChat) => (await card(chat)).body.transcript as { available: boolean; to: string | null; confirm?: string };
  const send = (chat: MailChat, confirm: unknown, by: { visitor?: string; body?: Row } = {}): Promise<Answer> =>
    world.visit('post', `/api/widget/conversations/${chat.id}/transcript`, { visitor: by.visitor ?? chat.visitor, ws: chat.ws, body: { workspace_id: chat.ws, confirm, locale: 'en', tz: 'Europe/Berlin', ...by.body } });
  const ledger = async (chat: MailChat) => (await q(`SELECT status FROM public.conversation_transcript_emails WHERE conversation_id = $1 ORDER BY created_at, id`, [chat.id])).map((r) => r.status);
  const events = (chat: MailChat) => q(`SELECT actor_type, payload FROM public.conversation_events WHERE conversation_id = $1 AND event_type = 'transcript_emailed'`, [chat.id]);
  const moveTo = (chat: MailChat, email: string | null) => q(`UPDATE public.contacts SET email = $2 WHERE id = $1`, [chat.contact, email]);

  beforeAll(async () => {
    world = await createVisitorMailPgWorld(DSN!, 'p6_transcript_mail');
    transcript = await import('../../../server/services/visitorTranscript.js');
  }, 600_000);
  afterAll(async () => { await world?.close(); });
  beforeEach(async () => {
    platform.on = true;
    sink.mails.length = sink.answers.length = 0;
    for (const table of ['conversation_transcript_emails', 'visitor_email_optouts', 'email_suppressions', 'email_logs']) await q(`DELETE FROM public.${table}`);
    await settings(`chat_enabled = true, transcript_email_enabled = true, widget_template_id = NULL, widget_template_options = '{}'`);
    world.forget();
  });

  it('is one mail with everything on: to the confirmed address, shown masked, after the visitor\'s yes', async () => {
    const chat = await answered({ email: 'Ali.R@mail.io' });
    const asked = await card(chat);
    expect(asked.headers['cache-control']).toBe('no-store');
    expect(asked.body.transcript).toEqual({ available: true, to: 'A•••@mail.io', confirm: expect.any(String) });
    expect(JSON.stringify(asked.body)).not.toMatch(/Ali\.R/i);
    const { confirm } = asked.body.transcript as { confirm: string };
    expect(Buffer.from(confirm.split('.')[1], 'base64url').toString('latin1')).not.toContain('Ali');

    const out = await send(chat, confirm);
    expect([out.status, out.body]).toEqual([200, { ok: true, to: 'A•••@mail.io' }]);
    expect(sink.mails).toHaveLength(1);
    const [mail] = sink.mails;
    expect(mail.to).toBe('Ali.R@mail.io');
    expect(mail.text).toContain(`${TYPED} contact`);
    expect(mail.text).toContain(`${TYPED} agent`);
    for (const id of [chat.id, chat.contact, chat.visitor, `${TYPED}?token`, `${TYPED} name`]) expect(JSON.stringify(mail)).not.toContain(id);

    expect(await ledger(chat)).toEqual(['sent']);
    expect(await until(() => events(chat), (e) => e.length > 0)).toEqual([{ actor_type: 'visitor', payload: { status: 'sent', to: 'A•••@mail.io', messages: 2, source: 'widget' } }]);
    // What the workspace's admins may read of the send has no word of the chat.
    const [log] = await q(`SELECT status, template_slug, to_jsonb(l)::text AS kept FROM public.email_logs l`);
    expect([log.status, log.template_slug, String(log.kept).includes(TYPED)]).toEqual(['sent', 'visitor_conversation_transcript', false]);

    // Asked again at once: a pause, not a second mail.
    const again = await send(chat, confirm);
    expect([again.status, again.body.error, again.body.code]).toEqual([429, 'rate_limited', 'RATE_LIMITED']);
    expect(Number(again.headers['retry-after'])).toBeGreaterThan(500);
    expect(sink.mails).toHaveLength(1);
  });

  type Case = [name: string, answer: unknown[], change: (chat: MailChat) => unknown, back?: () => unknown];
  const off: Case[] = [
    ['the platform\'s switch', DISABLED, () => { platform.on = false; }],
    ['the workspace\'s switch', DISABLED, () => settings('transcript_email_enabled = false')],
    ['the chat', DISABLED, () => settings('chat_enabled = false')],
    ['the template\'s own option', DISABLED, async () => {
      await q(`INSERT INTO public.widget_edition_settings (edition, chat_templates) VALUES ('international', $1) ON CONFLICT (edition) DO UPDATE SET chat_templates = excluded.chat_templates`, [JSON.stringify({ items: { 't1-intl': { enabled: true } } })]);
      await settings(`widget_template_id = 't1-intl', widget_template_options = '{"transcriptEmail": false}'`);
    }],
    ['the platform\'s mail provider', AWAY, () => q(`DELETE FROM public.app_runtime_config WHERE key = 'default_email_provider'`),
      () => q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('default_email_provider', $1::jsonb)`, [provider])],
    ['an address', NO_ADDRESS, (chat) => moveTo(chat, null)],
    ['the visitor\'s confirmation of it', NO_ADDRESS, (chat) => q(`UPDATE public.contacts SET metadata = metadata || '{"unverified_email": "x@mail.io"}' WHERE id = $1`, [chat.contact])],
    ['an address that takes mail', NO_ADDRESS, (chat) => q(`INSERT INTO public.email_suppressions (address, reason, source) VALUES (lower($1), 'complaint', 'test')`, [chat.email])],
    ['its reader\'s wish to be mailed', NO_ADDRESS, async (chat) => {
      const { visitorAddressHash } = await import('../../../server/services/visitorReplyEmail.js');
      await q(`INSERT INTO public.visitor_email_optouts (workspace_id, address_hash) VALUES ($1, $2)`, [chat.ws, visitorAddressHash(chat.email!)]);
    }],
    ['a person\'s answer', [409, { error: 'nothing_to_send' }], (chat) => q(`UPDATE public.conversation_messages SET sender_type = 'ai', sender_id = NULL WHERE conversation_id = $1 AND sender_type = 'agent'`, [chat.id])],
    ['the ledger of migration 276', AWAY, () => q('ALTER TABLE public.conversation_transcript_emails RENAME TO transcript_emails_away'), () => q('ALTER TABLE public.transcript_emails_away RENAME TO conversation_transcript_emails')],
  ];
  it.each(off)('is no mail and no offer without %s, whatever the visitor said yes to before', async (_name, answer, change, back) => {
    const chat = await answered();
    const { confirm } = await offer(chat);
    expect(confirm).toEqual(expect.any(String));
    await change(chat);
    world.forget();
    try {
      const shown = await card(chat);
      expect([shown.status, shown.body.transcript]).toEqual([200, { available: false, to: null }]);
      const out = await send(chat, confirm);
      expect([out.status, out.body]).toEqual(answer);
    } finally { await back?.(); }
    expect([sink.mails, await ledger(chat), await events(chat)]).toEqual([[], [], []]);
  });

  it('is no mail without the plan\'s key, and "not now" while the plan cannot be read', async () => {
    const chat = await answered();
    const { confirm } = await offer(chat);
    await world.onPlan({ widget_end_chat: true }, async () => {
      expect(await offer(chat)).toEqual({ available: false, to: null });
      expect(await send(chat, confirm).then((r) => [r.status, r.body])).toEqual(DISABLED);
      await q('ALTER FUNCTION public.check_workspace_entitlement(uuid, text) RENAME TO check_workspace_entitlement_away');
      world.forget();
      try {
        expect(await send(chat, confirm).then((r) => [r.status, r.body])).toEqual(AWAY);
      } finally { await q('ALTER FUNCTION public.check_workspace_entitlement_away(uuid, text) RENAME TO check_workspace_entitlement'); }
    });
    expect([sink.mails, await ledger(chat)]).toEqual([[], []]);
  });

  it('a database before 465 has the offer refused, not mailed without a claim', async () => {
    const chat = await answered();
    const { confirm } = await offer(chat);
    const fn = 'public.visitor_transcript_claim';
    await q(`ALTER FUNCTION ${fn}(uuid, uuid, integer, integer, integer) RENAME TO visitor_transcript_claim_away`);
    try { expect(await send(chat, confirm).then((r) => [r.status, r.body])).toEqual(AWAY); } finally {
      await q(`ALTER FUNCTION ${fn}_away(uuid, uuid, integer, integer, integer) RENAME TO visitor_transcript_claim`);
    }
    expect([sink.mails, await ledger(chat)]).toEqual([[], []]);
    await new Promise((r) => setTimeout(r, 1_100)); // (the data layer looks for a missing name again after a second)
  });

  describe('asks again when the "yes" is of something else', () => {
    const askedAgain = async (chat: MailChat, confirm: unknown, to: string) => {
      const out = await send(chat, confirm);
      expect([out.status, out.body]).toEqual([409, { error: 'recipient_changed', code: 'RECIPIENT_CHANGED', to, confirm: expect.any(String) }]);
      return out.body.confirm as string;
    };

    it('a missing, broken, old or foreign one: nothing is mailed or counted, and the new one is good', async () => {
      const [chat, theirs] = [await answered({ email: 'a.first@mail.io' }), await answered()];
      const old = await transcript.transcriptAvailability(world.config, { workspaceId: world.ws, conversation: { id: chat.id, contact_id: chat.contact } }, Date.now() - 16 * 60_000);
      const good = (await offer(chat)).confirm!;
      const forged = `${Number(good.split('.')[0]) + 60}.${good.split('.')[1]}`;
      let last = '';
      for (const confirm of [undefined, '', 7, { a: 1 }, 'x'.repeat(300), `${good}x`, `${good}.x`, forged, old.confirm, (await offer(theirs)).confirm]) {
        world.forget(); // (their three requests in ten minutes, too)
        last = await askedAgain(chat, confirm, 'a•••@mail.io');
      }
      world.forget();
      expect([sink.mails, await ledger(chat)]).toEqual([[], []]);
      expect((await send(chat, last)).status).toBe(200);
      expect(sink.mails.map((m) => m.to)).toEqual(['a.first@mail.io']);
    });

    it('another address, or another contact, than the one that was shown', async () => {
      const chat = await answered({ email: 'before@mail.io' });
      const { confirm } = await offer(chat);
      await moveTo(chat, 'now@mail.io');
      const next = await askedAgain(chat, confirm, 'n•••@mail.io');
      const [someone] = await q(`INSERT INTO public.contacts (workspace_id, name, email) VALUES ($1, 'Other', 'other@mail.io') RETURNING id`, [chat.ws]);
      await q(`UPDATE public.conversations SET contact_id = $2 WHERE id = $1`, [chat.id, someone.id]);
      const third = await askedAgain(chat, next, 'o•••@mail.io');
      expect([sink.mails, await ledger(chat)]).toEqual([[], []]);
      expect((await send(chat, third)).status).toBe(200);
      expect(sink.mails.map((m) => m.to)).toEqual(['other@mail.io']);
    });

    it('an address that changes while the transcript is being written: not to the old one, and not to the new one either', async () => {
      const chat = await answered({ email: 'before2@mail.io' });
      const { confirm } = await offer(chat);
      await q(`CREATE FUNCTION public.p6_moves() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        UPDATE public.contacts SET email = 'moved@mail.io' WHERE id = (SELECT contact_id FROM public.conversations WHERE id = NEW.conversation_id); RETURN NEW; END $$`);
      await q(`CREATE TRIGGER p6_moves AFTER INSERT ON public.conversation_transcript_emails FOR EACH ROW EXECUTE FUNCTION public.p6_moves()`);
      let next = '';
      try { next = await askedAgain(chat, confirm, 'm•••@mail.io'); } finally { await q('DROP FUNCTION public.p6_moves() CASCADE'); }
      expect([sink.mails, await ledger(chat)]).toEqual([[], ['failed']]);
      expect((await send(chat, next)).status).toBe(200);
      expect(sink.mails.map((m) => m.to)).toEqual(['moved@mail.io']);
    });
  });

  describe('once', () => {
    it('two tabs at once are one mail', async () => {
      const chat = await answered();
      const { confirm } = await offer(chat);
      const both = await Promise.all([send(chat, confirm), send(chat, confirm)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 429]);
      expect([sink.mails.length, await ledger(chat)]).toEqual([1, ['sent']]);
    });

    it('one the provider did not take is told as such and may be asked for again at once', async () => {
      const chat = await answered();
      const { confirm } = await offer(chat);
      sink.answers.push('timeout', 'rejected');
      for (let i = 0; i < 2; i += 1) expect(await send(chat, confirm).then((r) => [r.status, r.body])).toEqual([502, { error: 'send_failed' }]);
      expect((await send(chat, confirm)).status).toBe(200);
      expect([sink.mails.length, await ledger(chat)]).toEqual([1, ['failed', 'failed', 'sent']]);
    });

    it('one a crash left on its way counts as sent, and three are all there are', async () => {
      const chat = await answered();
      const { confirm } = await offer(chat);
      await q(`INSERT INTO public.conversation_transcript_emails (workspace_id, conversation_id, status) VALUES ($1, $2, 'sending')`, [chat.ws, chat.id]);
      expect((await send(chat, confirm)).body).toMatchObject({ error: 'rate_limited' });
      await q(`UPDATE public.conversation_transcript_emails SET created_at = now() - interval '11 minutes'`);
      expect((await send(chat, confirm)).status).toBe(200);
      await q(`INSERT INTO public.conversation_transcript_emails (workspace_id, conversation_id, status) VALUES ($1, $2, 'sent')`, [chat.ws, chat.id]);
      expect(await offer(chat)).toEqual({ available: false, to: null });
      const { body, status } = await world.visit('post', `/api/widget/conversations/${chat.id}/transcript`, { visitor: chat.visitor, body: { workspace_id: chat.ws, confirm } });
      expect([status, body]).toEqual([429, { error: 'limit_reached' }]);
      expect(sink.mails).toHaveLength(1);
    });
  });

  it('only the visitor whose conversation it is, and only the widget\'s', async () => {
    const [chat, theirs, telegram] = [await answered(), await answered(), await answered({ metadata: { channel: 'telegram' } })];
    const { confirm } = await offer(chat);
    const refused = { error: 'Access denied to this conversation', code: 'CONVERSATION_ACCESS_DENIED' };
    expect(await send(chat, confirm, { visitor: theirs.visitor }).then((r) => [r.status, r.body])).toEqual([403, refused]);
    expect(await send(telegram, confirm).then((r) => [r.status, r.body])).toEqual([403, refused]);
    expect(await send({ ...chat, id: randomUUID() }, confirm).then((r) => [r.status, r.body])).toEqual([403, refused]);
    // An address in the request is nobody's business.
    expect((await send(chat, confirm, { body: { to: 'thief@mail.io', email: 'thief@mail.io' } })).status).toBe(200);
    expect(sink.mails.map((m) => m.to)).toEqual([chat.email]);
  });
});
