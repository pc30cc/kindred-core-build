// @vitest-environment node
/**
 * 461e — the reply e-mail in the visitor's language, against a database built
 * by the whole migration chain, from the noted reply through the real email
 * outbox (sealed row, claim, retry) and the email core to the provider's
 * door, and back through the "stop" page (docs/visitor-widget/P2E.md §8):
 *
 *   - off: the visitor of a Published language gets today's mail;
 *   - on: theirs, whole, one per run of replies, with nothing anybody typed;
 *   - a mail that failed once keeps its language, and a switch turned off in
 *     between does not mix two languages in one mail;
 *   - the page behind its link is in the same language and direction; a link
 *     of a mail sent before still works.
 *
 * Only the provider's adapter is a stand-in: nothing leaves the process.
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import type { VisitorMailWords } from '../../../shared/visitorMailWords';
import { VISITOR_MAIL_WORDS } from '../../../shared/visitorMailWords';
import { visitorPackWords } from '../../../server/services/widget/visitorLanguages';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;
const SECRET = 'signing-secret-for-this-test-only-0123456789';
const TYPED = 'متن محرمانه 4471';

const door = vi.hoisted(() => ({ mails: [] as Array<{ to: string; subject: string; html: string; text: string }>, fail: 0 }));
vi.mock('../../../server/services/email/providers/resend.js', () => ({
  resendAdapter: {
    name: 'resend',
    send: async (_cfg: unknown, message: { to: string; subject: string; html: string; text: string }) => {
      if (door.fail > 0) {
        door.fail -= 1;
        return { success: false, provider: 'resend', errorCode: 'connection', error: 'connection' };
      }
      door.mails.push({ to: message.to, subject: message.subject, html: message.html, text: message.text });
      return { success: true, provider: 'resend', id: `m-${door.mails.length}` };
    },
  },
}));
vi.mock('../../../server/services/calls/rtcResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/calls/rtcResolver.js')>()),
  resolveApiBaseUrl: async () => 'https://api.test',
}));

suite('461e — the reply e-mail in the visitor\'s language (real PostgreSQL)', () => {
  let chain: FullChainDatabase;
  let config: ReturnType<typeof import('../../../server/config.js')['loadConfig']>;
  let svc: typeof import('../../../server/services/visitorReplyEmail.js');
  let drain: () => Promise<number>;
  let forgetRegion: () => void;
  let app: express.Express;
  const [owner, ws] = [randomUUID(), randomUUID()];
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const wordsOf = (id: string) => (id in VISITOR_MAIL_WORDS ? VISITOR_MAIL_WORDS[id as 'en'] : visitorPackWords(id, 'mail') as unknown as VisitorMailWords);
  const plain = (text: string) => text.replace(/[\u2068\u2069]/g, '');

  const setMail = (on: boolean) => q('UPDATE public.widget_edition_settings SET visitor_mail_languages = $1', [on]);
  const visitorChat = async (spoken: string, browser = 'en-US') => {
    const [contact, session, cid] = [randomUUID(), randomUUID(), randomUUID()];
    await q(`INSERT INTO public.contacts (id, workspace_id, name, email) VALUES ($1, $2, 'Secret Name', $3)`, [contact, ws, `v-${contact.slice(0, 8)}@mail.io`]);
    await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id, current_page, language) VALUES ($1, $2, $3, 'https://www.acme.io/cart?token=secret', $4)`,
      [session, ws, `v-${contact}`, browser]);
    await q(`INSERT INTO public.conversations (id, workspace_id, status, contact_id, visitor_session_id) VALUES ($1, $2, 'open', $3, $4)`, [cid, ws, contact, session]);
    await say(cid, 'contact', '20 minutes', { ui_language: spoken });
    return cid;
  };
  const say = (cid: string, sender: string, ago: string, meta: Row = {}) => q(
    `INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, metadata, created_at)
     VALUES ($1, $2::sender_type, $3, $4, $5::jsonb, now() - $6::interval)`,
    [cid, sender, sender === 'agent' ? owner : null, TYPED, JSON.stringify(meta), ago]);
  const replied = async (cid: string, ago = '6 minutes') => {
    await say(cid, 'agent', ago);
    await svc.noteReplyForVisitor(config, { workspaceId: ws, conversationId: cid });
    await q(`UPDATE public.visitor_reply_notices SET due_at = due_at - interval '301 seconds', claimed_until = claimed_until - interval '301 seconds'`);
    return svc.runVisitorReplyEmailOnce(config);
  };
  const stopPath = (html: string) => new URL(html.match(/href="(https:\/\/api\.test\/[^"]+)"/)![1]).pathname;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `visitor_mail_461e_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: SECRET,
      PLUGIN_SECRETS_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('default_email_provider', $1::jsonb)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify({ provider_name: 'resend', config: { api_key: 're_test', from_email: 'no-reply@example.test', from_name: 'Sender' } })]);
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'o@mail.io') ON CONFLICT DO NOTHING`, [owner]);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'o@mail.io', 'Owner') ON CONFLICT DO NOTHING`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', 'acme-461e', $2)`, [ws, owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true) ON CONFLICT DO NOTHING`, [ws]);
    await q(`INSERT INTO public.workspace_domains (workspace_id, domain, verified, is_primary) VALUES ($1, 'acme.io', true, true)`, [ws]);
    const list = JSON.stringify({ enabled: ['en', 'fa', 'tr', 'de', 'ar', 'pt-BR'], fallback: null });
    await q(`INSERT INTO public.widget_edition_settings (edition, chat_templates, visitor_languages)
             VALUES ('international', '{}'::jsonb, $1::jsonb), ('iran', '{}'::jsonb, $1::jsonb)
             ON CONFLICT (edition) DO UPDATE SET visitor_languages = EXCLUDED.visitor_languages`, [list]);

    config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    svc = await import('../../../server/services/visitorReplyEmail.js');
    const outbox = await import('../../../server/services/email/outbox.js');
    drain = () => outbox.drainEmailOutbox(config, { runMaintenance: false });
    forgetRegion = (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache;
    const { visitorEmailUnsubscribeRouter } = await import('../../../server/routes/visitorEmailUnsubscribe.js');
    app = express();
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/visitor-email/unsubscribe', visitorEmailUnsubscribeRouter);
  }, 600_000);

  afterAll(async () => {
    await (await import('../../../server/db/index.js')).closeDataLayer();
    await chain?.drop();
  });

  beforeEach(async () => {
    door.mails.length = 0;
    door.fail = 0;
    await q('DELETE FROM public.visitor_reply_notices');
    await q('DELETE FROM public.email_send_quota');
    await q('DELETE FROM public.email_outbox');
    await q('DELETE FROM public.visitor_email_optouts');
    await q(`UPDATE public.platform_settings SET region_mode = 'multi', active_locales = '{en,fa,tr}'`);
    forgetRegion();
    await setMail(true);
  });

  it('off: a visitor of a Published language gets the platform\'s mail, as before', async () => {
    await setMail(false);
    expect(await replied(await visitorChat('de'))).toEqual({ queued: 1 });
    await drain();
    expect(door.mails).toHaveLength(1);
    expect(door.mails[0].subject).toBe(wordsOf('en').subject.replace('{site}', 'acme.io'));
    expect(door.mails[0].html).toMatch(/<html[^>]*lang="en"/);
  });

  it.each([['de', 'ltr'], ['ar', 'rtl'], ['pt-BR', 'ltr']])('on: %s goes out in its own words, once per run of replies, with nothing anybody typed', async (id, dir) => {
    const cid = await visitorChat(id);
    expect(await replied(cid)).toEqual({ queued: 1 });
    expect(await replied(cid, '5 minutes')).not.toHaveProperty('queued');
    await drain();
    expect(door.mails).toHaveLength(1);
    const [mail] = door.mails;
    const words = wordsOf(id);
    expect(plain(mail.subject)).toBe(words.subject.replace('{site}', 'acme.io'));
    expect(mail.html).toMatch(new RegExp(`<html[^>]*lang="${id}"`));
    expect(mail.html).toMatch(new RegExp(`<html[^>]*dir="${dir}"`));
    expect(mail.text).toContain(words.stop);
    for (const secret of [TYPED, 'Secret Name', 'token=secret']) expect(`${mail.subject}${mail.html}${mail.text}`).not.toContain(secret);

    const page = await request(app).get(stopPath(mail.html));
    expect(page.status).toBe(200);
    expect(page.text).toMatch(new RegExp(`<html[^>]*lang="${id}"`));
    expect(page.text).toMatch(new RegExp(`<html[^>]*dir="${dir}"`));
    expect(page.text).toContain('<form method="post">');
    expect(await q('SELECT 1 FROM public.visitor_email_optouts')).toHaveLength(0);
    const stopped = await request(app).post(stopPath(mail.html));
    expect(stopped.status).toBe(200);
    expect(stopped.text).toContain(words.pageDone.replace(/'/g, '&#39;'));
    expect(await q('SELECT workspace_id FROM public.visitor_email_optouts')).toEqual([{ workspace_id: ws }]);
  });

  it('a mail that failed keeps its language, whole, though it was turned off meanwhile', async () => {
    door.fail = 1;
    await replied(await visitorChat('de'));
    await drain();
    expect(door.mails).toEqual([]);
    expect(await q('SELECT status FROM public.email_outbox')).toHaveLength(1);
    await setMail(false);
    await q(`UPDATE public.email_outbox SET next_attempt_at = now() - interval '1 second'`);
    await drain();
    expect(door.mails).toHaveLength(1);
    expect(door.mails[0].subject).toBe(wordsOf('de').subject.replace('{site}', 'acme.io'));
    expect(door.mails[0].text).toContain(wordsOf('de').stop);
  });

  it('what nobody chose stays the region\'s: not Published, or a language the platform writes', async () => {
    await replied(await visitorChat('fr'));
    await replied(await visitorChat('fa', 'de-DE'));
    await drain();
    expect(door.mails.map((m) => m.html.match(/<html[^>]*lang="([^"]+)"/)![1]).sort()).toEqual(['en', 'fa']);
  });

  it('in Iran the visitor who reads the widget in German gets German, the rest Persian', async () => {
    await q(`UPDATE public.platform_settings SET region_mode = 'iran'`);
    forgetRegion();
    await replied(await visitorChat('de'));
    await replied(await visitorChat('fr', 'fr-FR'));
    await drain();
    expect(door.mails.map((m) => m.html.match(/<html[^>]*lang="([^"]+)"/)![1]).sort()).toEqual(['de', 'fa']);
  });

  it('the Super Admin\'s own wording is what goes out', async () => {
    await q(`UPDATE public.email_templates SET subject = 'Neu: {site}' WHERE slug = 'visitor_reply_notice' AND locale = 'de'`);
    try {
      await replied(await visitorChat('de'));
      await drain();
      expect(door.mails[0].subject).toBe('Neu: acme.io');
    } finally {
      await q(`UPDATE public.email_templates SET subject = $1 WHERE slug = 'visitor_reply_notice' AND locale = 'de'`, [wordsOf('de').subject]);
    }
  });

  it('a link of a mail sent before this still opens, in its language, and stops', async () => {
    // Signed as the version before signed it, field by field.
    const body = Buffer.from(JSON.stringify({
      v: 1, w: ws, h: svc.visitorAddressHash('old@mail.io'), l: 'tr', x: Math.floor(Date.now() / 1000) + 3600,
    })).toString('base64url');
    const key = createHash('sha256').update(`visitor-reply-email-unsubscribe:${SECRET}`).digest();
    const old = `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
    const page = await request(app).get(`/api/visitor-email/unsubscribe/${old}`);
    expect(page.text).toMatch(/<html[^>]*lang="tr"/);
    expect(page.text).toContain(wordsOf('tr').pageQuestion);
    expect((await request(app).post(`/api/visitor-email/unsubscribe/${old}`)).status).toBe(200);
    expect(await q('SELECT 1 FROM public.visitor_email_optouts')).toHaveLength(1);
  });
});
