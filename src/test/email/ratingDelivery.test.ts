// @vitest-environment node
/**
 * Two things the rating reminder shares with the reply mail
 * (docs/visitor-widget/P6.md §5.4, §9.2):
 *
 *   - the queue's last look (server/services/email/deliveryChecks.ts): a mail
 *     whose service registered one is asked about right before each attempt,
 *     and let go when nobody wants it any longer; a look that fails, a mail
 *     without one and every other mail are sent as ever;
 *   - the way out (routes/visitorEmailUnsubscribe.ts): one list for both
 *     mails; the reminder's link carries that it is the reminder's, for the
 *     page's words, and the reply mail's links are byte for byte what they
 *     were.
 *
 * The database is stood in for. With the real one: src/test/integration/
 * ratingReminder.pg.test.ts and visitorReplyRecovery.pg.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  /** The rows the next claims hand out, one each. */
  claim: [] as Row[],
  updates: [] as Array<{ table: string; values: Row }>,
  upserts: [] as Array<{ table: string; row: Row }>,
  upsertError: null as null | { code?: string; message: string },
}));
const sendEmail = vi.hoisted(() => vi.fn());
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string) {
      const b: Record<string, unknown> = {
        update: (values: Row) => { db.updates.push({ table, values }); return b; },
        upsert: (row: Row) => { db.upserts.push({ table, row }); return b; },
        maybeSingle: async () => ({ data: { id: 'row' }, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: table === 'visitor_email_optouts' ? db.upsertError : null }),
      };
      for (const step of ['select', 'eq', 'neq', 'lt', 'gt', 'is', 'in', 'limit', 'order', 'delete']) b[step] = () => b;
      return b;
    },
    rpc: async () => ({ data: db.claim.splice(0, 1), error: null }),
  }),
}));
vi.mock('../../../server/services/email/index.js', async (orig) => ({ ...(await orig<object>()), sendEmail }));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({ ...(await orig<object>()), getPlatformAllowedLocales: async () => ['en'] }));

const { registerDeliveryCheck } = await import('../../../server/services/email/deliveryChecks');
const { drainEmailOutbox } = await import('../../../server/services/email/outbox');
const { readVisitorOptOut, signVisitorOptOut } = await import('../../../server/services/visitorReplyEmail');
const { visitorEmailUnsubscribeRouter } = await import('../../../server/routes/visitorEmailUnsubscribe');
const { RATING_MAIL_WORDS } = await import('../../../shared/ratingMailWords');
const { VISITOR_MAIL_WORDS } = await import('../../../shared/visitorMailWords');

const CONFIG = { mark: 'the config' } as never;
const WS = '33333333-3333-4333-8333-333333333333';
const TO = 'person@mail.io';
const SECRET = 'rating-delivery-signing-secret-0123456789';

beforeAll(() => { vi.stubEnv('PLATFORM_SIGNING_SECRET', SECRET); });
afterAll(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
  db.claim.length = db.updates.length = db.upserts.length = 0;
  db.upsertError = null;
  sendEmail.mockReset();
  sendEmail.mockResolvedValue({ success: true, provider: 'resend', id: 'm-1' });
});

describe('the queue\'s last look', () => {
  const waiting = (over: Row = {}, mail: Row = {}): Row => ({
    id: 'row', claim_token: '99999999-9999-4999-8999-999999999999', dedupe_key: 'looked:1', attempts: 1, max_attempts: 12, give_up_at: new Date(Date.now() + 3_600_000).toISOString(),
    payload: { v: 1, plain: { workspaceId: WS, to: TO, subject: 'S', html: '<p>S</p>', templateSlug: 'looked_at', ...mail } },
    supersede_key: null, after_sent: null, created_at: '2026-12-27T10:00:00Z', last_error_code: null, last_error: null, ...over,
  });
  const run = async (row: Row) => {
    db.claim.push(row);
    expect(await drainEmailOutbox(CONFIG, { runMaintenance: false })).toBe(1);
    return db.updates.filter((u) => u.table === 'email_outbox').map((u) => u.values);
  };

  it('is asked with the mail and its key, and a mail that is still wanted goes', async () => {
    const look = vi.fn(async () => null);
    registerDeliveryCheck('looked_at', look);
    expect((await run(waiting())).map((u) => u.status)).toEqual(['sent']);
    expect(look.mock.calls).toEqual([[CONFIG, expect.objectContaining({ to: TO, workspaceId: WS, templateSlug: 'looked_at' }), { dedupeKey: 'looked:1' }]]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('a mail nobody wants any longer is let go: the provider never sees it, and nothing of it stays', async () => {
    registerDeliveryCheck('looked_at', async () => 'seen');
    expect(await run(waiting())).toEqual([expect.objectContaining({ status: 'cancelled', payload: null, last_error_code: 'withdrawn', last_error: 'withdrawn: seen' })]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a look that fails says nothing: the mail goes, and the log has no address', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    registerDeliveryCheck('looked_at', async () => { throw new Error('statement timeout'); });
    expect((await run(waiting())).map((u) => u.status)).toEqual(['sent']);
    expect(warn.mock.calls.flat().join(' ')).toContain('statement timeout');
    expect(warn.mock.calls.flat().join(' ')).not.toContain(TO);
    warn.mockRestore();
  });

  it('nobody else\'s mail is looked at, nor one whose time is over', async () => {
    const look = vi.fn(async () => 'never');
    registerDeliveryCheck('looked_at', look);
    expect((await run(waiting({}, { templateSlug: 'payment_receipt' }))).map((u) => u.status)).toEqual(['sent']);
    db.updates.length = 0;
    expect((await run(waiting({}, { templateSlug: undefined }))).map((u) => u.status)).toEqual(['sent']);
    db.updates.length = 0;
    expect((await run(waiting({ give_up_at: new Date(Date.now() - 1000).toISOString() }))).map((u) => u.status)).toEqual(['expired']);
    expect(look).not.toHaveBeenCalled();
  });
});

describe('the way out', () => {
  const NOW = Date.parse('2026-12-27T10:00:00Z');
  const HASH = crypto.createHash('sha256').update(TO).digest('hex');
  const reply = { workspaceId: WS, addressHash: HASH, locale: 'tr' };
  const bodyOf = (token: string | null) => Buffer.from(token!.split('.')[0], 'base64url').toString('utf8');
  const app = express();
  app.use((req, _res, next) => { Object.assign(req, { serverConfig: CONFIG }); next(); });
  app.use('/stop', visitorEmailUnsubscribeRouter);
  const link = (about?: 'rating', locale = 'tr') => `/stop/${signVisitorOptOut({ ...reply, locale, ...(about ? { about } : {}) })}`;

  it('the reply mail\'s link is what it was, letter for letter; the reminder\'s says whose it is', () => {
    const plain = signVisitorOptOut(reply, NOW)!;
    const until = Number(JSON.parse(bodyOf(plain)).x);
    expect(bodyOf(plain)).toBe(`{"v":1,"w":"${WS}","h":"${HASH}","l":"tr","x":${until}}`);
    expect(readVisitorOptOut(plain, NOW)).toEqual(reply);
    const rating = signVisitorOptOut({ ...reply, about: 'rating' }, NOW)!;
    expect(bodyOf(rating)).toBe(`{"v":1,"w":"${WS}","h":"${HASH}","l":"tr","x":${until},"a":"rating"}`);
    expect(readVisitorOptOut(rating, NOW)).toEqual({ ...reply, about: 'rating' });
    // What another release may put there is no claim of this one's; and nobody turns one into the other.
    expect(readVisitorOptOut(signVisitorOptOut({ ...reply, about: 'other' as never }, NOW), NOW)).toEqual(reply);
    expect(readVisitorOptOut(`${rating.split('.')[0]}.${plain.split('.')[1]}`, NOW)).toBeNull();
    expect(rating + plain).not.toContain(TO);
  });

  it.each(['en', 'fa', 'tr'] as const)('%s: the page has the words of the mail its link came in, and both stop the same list', async (locale) => {
    for (const [about, words] of [['rating', RATING_MAIL_WORDS[locale]], [undefined, VISITOR_MAIL_WORDS[locale]]] as const) {
      db.upserts.length = 0;
      const asked = await request(app).get(link(about, locale));
      expect([asked.status, asked.text.includes(words.pageQuestion), asked.text.includes(words.pageTitle), asked.text.includes(VISITOR_MAIL_WORDS[locale].stop)]).toEqual([200, true, true, true]);
      expect(db.upserts).toEqual([]);
      const done = await request(app).post(link(about, locale));
      expect([done.status, done.text.includes(words.pageDone)]).toEqual([200, true]);
      expect(db.upserts).toEqual([{ table: 'visitor_email_optouts', row: expect.objectContaining({ workspace_id: WS, address_hash: HASH }) }]);
      expect(asked.text + done.text).not.toContain(HASH);
    }
  });

  it('one that could not be saved says so, and does not claim to be done', async () => {
    db.upsertError = { code: '57014', message: 'canceling statement' };
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await request(app).post(link('rating', 'en'));
    expect([res.status, res.text.includes(VISITOR_MAIL_WORDS.en.pageFailed), res.text.includes(RATING_MAIL_WORDS.en.pageDone)]).toEqual([503, true, false]);
    log.mockRestore();
  });

  it('the two mails\' words are not the same, so the page tells them apart', () => {
    for (const locale of ['en', 'fa', 'tr'] as const) expect(RATING_MAIL_WORDS[locale].pageQuestion).not.toBe(VISITOR_MAIL_WORDS[locale].pageQuestion);
  });
});
