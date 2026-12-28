// @vitest-environment node
/**
 * The visitor's reply e-mail in the visitor languages
 * (docs/visitor-widget/P2E.md §8, server/services/visitorMailLanguage.ts),
 * through the real choice, the real request, and the email core's own render
 * and send, with the rows migrations 310 and 461e write:
 *
 *   - switched off, or with nothing Published, the choice and the request are
 *     today's in every language;
 *   - switched on, each of the 20 goes out whole in its own words, language
 *     and direction, with the closing line and its link; a language of the
 *     region's stops the search; one not Published, without a row or a pack,
 *     or anything unreadable falls back to today's;
 *   - no other template can be asked for in one, and the mail says nothing
 *     the visitor typed.
 *
 * The database is an in-memory stand-in; the Resend adapter is the real one,
 * over a stubbed fetch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { VISITOR_LANGUAGES, isPackLanguage } from '../../../shared/visitorLanguages';
import { VISITOR_MAIL_WORDS, visitorReplyTemplateRow, type VisitorMailWordLocale, type VisitorMailWords } from '../../../shared/visitorMailWords';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  edition: 'international' as string | null,
  region: ['en', 'fa', 'tr'] as string[],
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  reads: [] as string[],
  plan: true,
  broken: '' as string,
}));
const client = vi.hoisted(() => () => ({
  from(table: string) {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    const answer = () => {
      db.reads.push(table);
      return db.broken === table
        ? { data: null, error: { message: 'statement timeout' } }
        : { data: (db.tables[table] ?? []).filter((row) => filters.every((f) => f(row))), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, limit: () => b, insert: () => b, update: () => b,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b; },
      maybeSingle: async () => { const { data, error } = answer(); return { data: data?.[0] ?? null, error }; },
      then: (resolve: (v: unknown) => unknown) => resolve(answer()),
    };
    return b;
  },
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: client }));
vi.mock('../../../server/lib/serviceClient.js', () => ({ serviceClientFor: client }));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformEditionOrNull: async () => db.edition,
  getPlatformAllowedLocales: async () => db.region,
}));

vi.mock('../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<object>()),
  resolveWidgetCapability: async (_c: unknown, _ws: string, key: string) => db.plan && key === 'visitor_mail_languages',
}));

const { sendEmail } = await import('../../../server/services/email/index.js');
const { previewPlatformTemplate, refusedTemplateContent } = await import('../../../server/services/email/templateAdmin.js');
const { visitorMailFooter, visitorMailLanguage, visitorMailWords } = await import('../../../server/services/visitorMailLanguage.js');
const { visitorPackWords } = await import('../../../server/services/widget/visitorLanguages.js');
const { signVisitorOptOut, readVisitorOptOut, visitorAddressHash } = await import('../../../server/services/visitorReplyEmail.js');

const CONFIG = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: ['*'] } as never;
const SLUG = 'visitor_reply_notice';
const IDS = VISITOR_LANGUAGES.map((l) => l.id);
const PACKS = VISITOR_LANGUAGES.filter((l) => isPackLanguage(l.id));
const wordsOf = (id: string) => VISITOR_MAIL_WORDS[id as VisitorMailWordLocale] ?? visitorPackWords(id, 'mail') as unknown as VisitorMailWords;
const choose = (...candidates: unknown[]) => visitorMailLanguage(CONFIG, { workspaceId: 'ws-1', slug: SLUG, candidates });
const policy = (enabled: string[], on = true) => {
  db.tables.widget_edition_settings = ['iran', 'international'].map((edition) => ({ edition, visitor_languages: { enabled, fallback: null }, visitor_mail_languages: on }));
};

let fetchMock: ReturnType<typeof vi.fn>;
const sent = () => JSON.parse(fetchMock.mock.calls.at(-1)![1].body as string) as { html: string; text: string; subject: string };
const send = (visitorLanguage: string | undefined, over: Row = {}) => sendEmail(CONFIG, {
  workspaceId: null, to: 'visitor@mail.io', templateSlug: SLUG, locale: 'en', category: 'visitor',
  templateData: { workspace: 'Acme', site: 'acme.io', action_url: 'https://acme.io/' },
  subject: 'Own text', html: '<h1>Own text</h1>', text: 'Own text',
  footer: visitorMailFooter(visitorLanguage ?? 'en', 'acme.io', 'https://api.test/stop'),
  ...(visitorLanguage ? { visitorLanguage } : {}),
  ...over,
} as never);

beforeEach(() => {
  db.edition = 'international';
  db.region = ['en', 'fa', 'tr'];
  db.reads = [];
  db.broken = '';
  db.tables = {
    app_runtime_config: [{ key: 'default_email_provider', value: { provider_name: 'resend', config: { api_key: 're_test', from_email: 'noreply@example.com' } } }],
    platform_domains: [{ app_base_url: 'https://app.example.com', canonical_base_url: 'https://example.com' }],
    platform_branding_localized: [{ locale: 'en', platform_name: 'Platform One' }],
    email_templates: ['iran', 'international'].flatMap((edition) => VISITOR_LANGUAGES.map((l) => {
      const row = visitorReplyTemplateRow(wordsOf(l.id), isPackLanguage(l.id) && l.dir === 'rtl');
      return { edition, slug: SLUG, locale: l.id, workspace_id: null, is_active: true, subject: row.subject, html_body: row.html, text_body: row.text };
    })),
  };
  policy(IDS);
  fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'm' }), text: async () => '' });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  delete process.env.RESEND_API_KEY;
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('which language', () => {
  it.each(IDS)('%s: chosen when switched on and Published, never while off, unpublished or without an active row', async (id) => {
    db.region = ['xx'];
    expect(await choose(id)).toBe(id);
    policy(IDS, false);
    expect(await choose(id)).toBeNull();
    policy(IDS.filter((other) => other !== id));
    expect(await choose(id)).toBeNull();
    policy(IDS);
    db.tables.email_templates.forEach((row) => { if (row.locale === id) row.is_active = false; });
    expect(await choose(id)).toBeNull();
  });

  it('a language of the region\'s stops the search, and costs no read', async () => {
    expect(await choose('fa', 'de')).toBeNull();
    expect(await choose('tr-TR', 'de')).toBeNull();
    expect(await choose(undefined, null, '')).toBeNull();
    expect(db.reads).toEqual([]);
    // In Iran English is one beyond the region's own.
    db.region = ['fa'];
    db.edition = 'iran';
    expect(await choose('en-US', 'fa')).toBe('en');
    expect(await choose('fa', 'en')).toBeNull();
  });

  it('the first of the candidates that can be: what the widget spoke, before the browser\'s', async () => {
    policy(['en', 'fr', 'de']);
    expect(await choose('fr', null, 'de-AT')).toBe('fr');
    expect(await choose('es', null, 'de-AT')).toBe('de');
    expect(await choose('es', null, 'en-GB', 'de')).toBeNull();
    expect(await choose('klingon', 'zh-TW')).toBeNull();
  });

  it('anything that cannot be read is today\'s language, and the mail still goes', async () => {
    for (const table of ['widget_edition_settings', 'email_templates']) {
      db.broken = table;
      expect(await choose('de')).toBeNull();
    }
    db.broken = '';
    db.edition = null;
    expect(await choose('de')).toBeNull();
  });

  it('a plan without it: the mail is as before, in every language', async () => {
    db.plan = false;
    try { for (const id of IDS) expect(await choose(id), id).toBeNull(); } finally { db.plan = true; }
    expect(await choose('de')).toBe('de');
  });

  it('no mail but a visitor\'s is ever asked about', async () => {
    db.tables.email_templates.push({ edition: 'international', slug: 'operator_new_message', locale: 'de', workspace_id: null, is_active: true });
    expect(await visitorMailLanguage(CONFIG, { workspaceId: 'ws-1', slug: 'operator_new_message', candidates: ['de'] })).toBeNull();
    expect(db.reads).toEqual([]);
  });
});

describe('what is sent', () => {
  it.each(VISITOR_LANGUAGES.map((l) => [l.id, l.dir] as const))('%s goes out whole in its own words, %s', async (id, dir) => {
    expect((await send(id)).success).toBe(true);
    const mail = sent();
    const words = wordsOf(id);
    expect(mail.subject.replace(/[\u2068\u2069]/g, '')).toBe(words.subject.replace('{site}', 'acme.io'));
    expect(mail.html).toMatch(new RegExp(`<html[^>]*lang="${id}"`));
    expect(mail.html).toMatch(new RegExp(`<html[^>]*dir="${dir}"`));
    const said = mail.html.replace(/<[^>]*>/g, '').replace(/[\u2068\u2069]/g, '').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    for (const text of [words.heading, words.action, words.note, words.why.replace('{site}', 'acme.io'), words.stop]) {
      expect(said, text).toContain(text);
    }
    expect(mail.html).toContain('href="https://acme.io/"');
    expect(mail.html).toContain('href="https://api.test/stop"');
    expect(mail.text).toContain(words.stop);
    expect(`${mail.subject}${mail.html}${mail.text}`).not.toMatch(/\{\w+\}/);
    expect(mail.html).not.toContain('Own text');
  });

  it('without one, or with one that does not exist, the mail is the platform\'s', async () => {
    await send(undefined);
    const today = sent();
    expect(today.html).toContain('lang="en"');
    for (const notALanguage of ['klingon', '']) {
      await send(undefined, { visitorLanguage: notALanguage });
      expect(sent()).toEqual(today);
    }
  });

  it('a row taken away after the mail was queued falls back to the platform\'s row', async () => {
    db.tables.email_templates = db.tables.email_templates.filter((row) => row.locale !== 'de');
    await send('de');
    expect(sent().subject).toBe(VISITOR_MAIL_WORDS.en.subject.replace('{site}', 'acme.io'));
    expect(sent().html).toMatch(/<html[^>]*lang="en"/);
  });

  it('operator and account mails do not take a visitor language, whoever asks', async () => {
    for (const slug of ['password_reset', 'operator_new_message']) {
      db.tables.email_templates.push(...['en', 'de'].map((locale) => ({
        edition: 'international', slug, locale, workspace_id: null, is_active: true, subject: `${slug} ${locale}`, html_body: `<h1>${locale}</h1>`, text_body: null,
      })));
      await send('de', { templateSlug: slug, templateData: {} });
      expect(sent().subject).toBe(`${slug} en`);
    }
  });
});

describe('the words around it', () => {
  it.each(PACKS.map((l) => [l.id, l.dir] as const))('%s: the closing line keeps the address in one piece where the text runs right to left', (id, dir) => {
    const footer = visitorMailFooter(id, 'acme.io', 'https://api.test/s?a=1&b=2');
    expect(footer.text.includes('\u2068acme.io\u2069')).toBe(dir === 'rtl');
    expect(footer.html).toContain('href="https://api.test/s?a=1&amp;b=2"');
    expect(visitorMailFooter(id, '<b>x</b>', null).html).not.toContain('<b>');
  });

  it('the "stop" link carries the page\'s language and nothing of the visitor', () => {
    vi.stubEnv('PLATFORM_SIGNING_SECRET', 'signing-secret-for-this-test-only-0123456789');
    const [workspaceId, addressHash] = [randomUUID(), visitorAddressHash('Visitor@Mail.io')!];
    for (const id of IDS) {
      const token = signVisitorOptOut({ workspaceId, addressHash, locale: id })!;
      expect(readVisitorOptOut(token), id).toEqual({ workspaceId, addressHash, locale: id });
      expect(Buffer.from(token.split('.')[0], 'base64url').toString().toLowerCase()).not.toContain('mail.io');
    }
    // One in no language of ours opens in English, as it always did.
    expect(readVisitorOptOut(signVisitorOptOut({ workspaceId, addressHash, locale: 'klingon' }))!.locale).toBe('en');
    expect(visitorMailWords('klingon')).toBeNull();
  });

  it('the Super Admin\'s preview is the mail in that language, closing line included', async () => {
    const preview = await previewPlatformTemplate(CONFIG, {
      edition: 'international', slug: SLUG, locale: 'ar', scheme: 'light',
      content: { subject: 'S {site}', html_body: '<h1>H</h1><p>{workspace}</p><p class="action"><a href="{action_url}">A</a></p>', text_body: null },
    });
    expect(preview.html).toMatch(/<html[^>]*lang="ar"/);
    expect(preview.html).toMatch(/<html[^>]*dir="rtl"/);
    expect(preview.html).toContain(wordsOf('ar').stop);
    expect(preview.problems).toEqual([]);
  });

  it('a text without the link to the site is refused, in any language', async () => {
    const input = { edition: 'international' as const, slug: SLUG, locale: 'de', subject: 'S', html_body: '<h1>H</h1>' };
    expect(await refusedTemplateContent(CONFIG, input)).toContain('missing_variable:{action_url}');
    const row = visitorReplyTemplateRow(wordsOf('de'), false);
    expect(await refusedTemplateContent(CONFIG, { ...input, subject: row.subject, html_body: row.html })).toEqual([]);
  });
});
