// @vitest-environment node
/**
 * The demonstration shops' recommended configurations (docs/visitor-widget/
 * demo/webyar.json, respok.json): every part is what the panel may save, by
 * the rules the server saves with, nothing in it is dropped or rewritten on
 * the way, every way through a guided flow ends somewhere, and what a visitor
 * reads says nothing that is not there. The same files go through the real
 * routes in src/test/integration/widgetDemoShops.pg.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { CAPABILITY_REGISTRY } from '../../../server/services/billing/capabilityRegistry';
import { sanitizeKbArticleHtml } from '../../../server/services/knowledge-base/articleHtml';
import { parseAnswerLanguages } from '../../../shared/aiAnswerLanguages';
import { CHAT_TEMPLATE_TOPIC_CONTACT, chatTemplateOptionKeys, cleanTemplateOptionsInput, visitorTopics } from '../../../shared/chatTemplateCatalog';
import { kbArticleSlug } from '../../../shared/kbArticleSlug';
import { BUILT_IN_VISITOR_LANGUAGES, parseVisitorLanguagePolicy } from '../../../shared/visitorLanguages';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../../shared/visitorEmail';
import { cleanTicketForm, readTicketForm, ticketMode } from '../../../shared/visitorTickets';
import { VISITOR_WIDGET_PLAN_KEYS } from '../../../shared/visitorWidgetPlanKeys';
import { parseBookingUrl } from '../../../shared/widgetBooking';
import { applyFlowAct, cleanFlowDocument, flowArticleSlugs, flowChoices, flowStart, flowStep, validateFlow, type FlowAct, type FlowDocument, type FlowPlace, type FlowWorld } from '../../../shared/widgetFlows';
import { CONTROL_COLUMNS, CONTROL_MAIL_COLUMNS, controlParts, publicRatingStyle } from '../../../shared/widgetControls';
import { cleanFormDocument, publicForm } from '../../../shared/widgetForms';
import { cleanHomeCardsInput, homeCardSlugs, publicHomeCards } from '../../../shared/widgetHomeCards';
import { cleanCouponInput, couponState, shopParts } from '../../../shared/widgetShop';
import { EDITION_CHAT_WIDGET_TEMPLATES } from '../../../shared/widgetTemplates';
import { draftProblems } from '../../features/widgetForms/formDraft';
import { callParts } from '../../../shared/callScreenShare';
import { AI_NAMES, DEMO_SHOPS, demoShop, demoShopSource, withIds, type DemoIds } from './demoShops';

const WS = '11111111-1111-4111-8111-111111111111';

describe.each(DEMO_SHOPS)('the demonstration shop of %s', (name) => {
  const shop = demoShop(name);
  const ids: DemoIds = {
    department: Object.fromEntries(Object.keys(shop.departments).map((key) => [key, randomUUID()])),
    form: Object.fromEntries(Object.keys(shop.forms).map((key) => [key, randomUUID()])),
    flow: Object.fromEntries(Object.keys(shop.flows).map((key) => [key, randomUUID()])),
  };
  const settings = withIds(shop.settings, ids);
  const flows = Object.entries(withIds(shop.flows, ids));
  const slugs = new Set(shop.articles.map((a) => a.slug));
  const startable = new Set(Object.values(ids.flow));

  it('says it is a recommendation, and asks a plan for every new switch and what they lean on', () => {
    expect(shop.about).toMatch(/never a customer's default/);
    const known = new Set<string>(CAPABILITY_REGISTRY.map((f) => f.key));
    expect(shop.super_admin.plan_switches.filter((key) => !known.has(key))).toEqual([]);
    expect(new Set(shop.super_admin.plan_switches)).toEqual(new Set([...VISITOR_WIDGET_PLAN_KEYS, 'widget_attachments', 'ai_assistant', 'commerce', 'commerce_catalog', 'voice_video', 'voice', 'video', 'call_center', 'call_callbacks']));
  });

  it('publishes hand-written languages only, and the rest stays a preview', () => {
    const { visitor_languages: policy } = shop.super_admin;
    expect(parseVisitorLanguagePolicy(policy)).toEqual({ ok: true, policy });
    expect(policy.enabled.filter((id) => !BUILT_IN_VISITOR_LANGUAGES.includes(id))).toEqual([]);
    expect(policy.enabled[0]).toBe(shop.locale);
    expect(parseAnswerLanguages(shop.ai_answer_languages.languages)).toEqual({ ok: true, languages: shop.ai_answer_languages.languages });
  });

  it('wears a template of its edition, with options the server takes as they are', () => {
    const id = settings.widget_template_id;
    expect(id).toBe(shop.super_admin.template);
    expect(EDITION_CHAT_WIDGET_TEMPLATES[shop.edition].offered).toContain(id);
    expect(cleanTemplateOptionsInput(settings.widget_template_options, chatTemplateOptionKeys(id))).toEqual({ ok: true, value: settings.widget_template_options });
    expect(parseBookingUrl(settings.booking_url)).toEqual({ ok: true, url: null });
    expect(shopParts(Object.fromEntries(VISITOR_WIDGET_PLAN_KEYS.map((key) => [key, true])), settings)).toEqual({ products: true, cart: true, coupons: true });
  });

  it('offers tickets beside the chat, with a form the server takes as it is', () => {
    const planned = Object.fromEntries(VISITOR_WIDGET_PLAN_KEYS.map((key) => [key, true]));
    expect(cleanTicketForm(settings.ticket_form)).toEqual({ ok: true, value: settings.ticket_form });
    expect(readTicketForm(settings.ticket_form)).toEqual(settings.ticket_form);
    expect(ticketMode(planned, settings)).toBe('both');
    expect(ticketMode({ ...planned, widget_tickets: false }, settings)).toBe('off');
    // The form asks for a file and a department, and both are there to give.
    expect(settings.attachments_enabled).toBe(true);
    expect(Object.keys(shop.departments).length).toBeGreaterThanOrEqual(2);
  });

  it('has every chat tool a visitor can use today, a rating look that is not the template\'s own, and no mail', () => {
    const planned = Object.fromEntries(VISITOR_WIDGET_PLAN_KEYS.map((key) => [key, true]));
    const parts = controlParts(planned, settings, VISITOR_EMAIL_FEATURES_ENABLED);
    expect(parts).toEqual({ menu: true, window: true, end: true, export: true, transcript: false, reminder: false, rating: 'stars' });
    expect(publicRatingStyle(parts, settings.widget_template_id)).toBe('stars');
    expect(settings.widget_template_options.csat).toBe(true);
    // A save that turns a mail on is refused while the platform sends visitors none: the file names neither.
    expect(CONTROL_COLUMNS.filter((column) => !(column in settings))).toEqual(CONTROL_MAIL_COLUMNS);
  });

  it('offers calls in the chat and a shown screen, the second only with the Super Admin\'s own switch', () => {
    const planned = Object.fromEntries(VISITOR_WIDGET_PLAN_KEYS.map((key) => [key, true]));
    expect(callParts(planned, settings, true)).toEqual({ actions: true, share: true });
    expect(callParts(planned, settings, false)).toEqual({ actions: true, share: false });
    expect(callParts({}, settings, true)).toEqual({ actions: false, share: false });
  });

  it('every topic keeps its promise, or says something else that is true', () => {
    const { topics } = settings.widget_template_options;
    const see = (aiAnswers: boolean, live: ReadonlySet<string>) => visitorTopics(topics, { aiAnswers, locale: shop.locale, booking: null, flows: live });
    const all = see(true, startable);
    expect(all.map((t) => t.label)).toEqual([topics[0].label, topics[1].label, topics[2].label, topics[3].fallback]);
    expect(all[1].flowId).toBe(ids.flow.returns);
    expect(all[2].flowId).toBe(ids.flow.size);
    expect(all[3]).toMatchObject({ departmentId: ids.department.sales });
    // Nothing behind them: four ways to the team, each in its own words.
    const none = see(false, new Set());
    expect(none.map((t) => t.label)).toEqual(topics.map((t) => t.fallback));
    expect(none.map((t) => t.label)).not.toContain(CHAT_TEMPLATE_TOPIC_CONTACT[shop.locale]);
  });

  it('its home cards are kept as they are, and each opens something', () => {
    expect(cleanHomeCardsInput(settings.home_cards, WS)).toEqual({ ok: true, value: settings.home_cards });
    expect(homeCardSlugs(settings.home_cards).filter((slug) => !slugs.has(slug))).toEqual([]);
    const cards = publicHomeCards({ cards: settings.home_cards, locales: [shop.locale], imageUrl: () => null, chatEnabled: true, kbEnabled: true, flows: startable });
    expect(cards).toHaveLength(settings.home_cards.length);
    expect(cards.at(-1)).toMatchObject({ type: 'contact', title: expect.stringMatching(/\S/), flowId: ids.flow.team });
  });

  it('its articles come out of the help center as they went in', () => {
    for (const article of shop.articles) {
      expect(sanitizeKbArticleHtml(article.content)).toBe(article.content);
      expect(article.content).not.toMatch(/<(?:table|img|a)\b/);
      expect(kbArticleSlug(article.slug)).toBe(article.slug);
      expect(article.locale).toBe(shop.locale);
      expect([...article.excerpt].length, article.slug).toBeGreaterThanOrEqual(100);
      expect([...article.excerpt].length, article.slug).toBeLessThanOrEqual(170);
    }
  });

  it.each(Object.keys(shop.forms))('the form "%s" is saved as it is written, and asks every field', (key) => {
    const { placement, document, enabled } = shop.forms[key];
    expect(draftProblems(document, placement)).toEqual([]);
    expect(cleanFormDocument(document, placement)).toEqual({ ok: true, value: document });
    const seen = publicForm({ id: ids.form[key], revision: 1, document }, { attachments: settings.attachments_enabled === true, departments: [] });
    expect([enabled, seen.fields.length]).toEqual([true, document.fields.length]);
    // The two on the page have a title of their own there; one sent into a chat needs it.
    expect(!!document.title).toBe(placement === 'chat');
  });

  it('has one pre-chat form, one for a left message, and a chat form behind every form step', () => {
    const placements = Object.values(shop.forms).map((f) => f.placement);
    expect(placements.filter((p) => p !== 'chat').sort()).toEqual(['offline', 'prechat']);
    const asked = flows.flatMap(([, { draft }]) => draft.steps.flatMap((s) => (s.type === 'form' ? [s.form_id] : [])));
    expect(asked).toEqual([ids.form.returns]);
  });

  describe.each(flows)('the guided flow "%s"', (_key, { draft }) => {
    const refs = { formsPlanned: true, forms: Object.entries(ids.form).map(([key, id]) => ({ id, enabled: shop.forms[key].enabled })), articles: slugs, departments: new Set(Object.values(ids.department)), tickets: 'on' as const };

    it('is saved as it is written and may be published without a word of warning', () => {
      expect(cleanFlowDocument(draft, WS)).toEqual({ ok: true, value: draft });
      expect(validateFlow(draft, { ...refs, ai: 'on' })).toEqual({ problems: [], warnings: [] });
      // An AI that is off is said, and stops nothing: the team takes over there.
      expect(validateFlow(draft, { ...refs, ai: 'off' }).problems).toEqual([]);
      expect(flowArticleSlugs(draft).filter((slug) => !slugs.has(slug))).toEqual([]);
    });

    it.each([['the AI answering', true], ['the AI off', false]])('every way through it ends, with %s', (_case, aiAnswers) => {
      const world: FlowWorld = {
        departments: () => Object.entries(shop.departments).map(([key, d]) => ({ id: ids.department[key], label: d.name })),
        formAsks: (id) => Object.values(ids.form).includes(id),
        aiAnswers,
        tickets: true,
      };
      const ends = everyEnd(draft, world);
      expect(ends.length).toBeGreaterThan(0);
      expect(ends.filter((end) => end === 'stuck')).toEqual([]);
      // Whoever asks for a person gets one from anywhere.
      expect(applyFlowAct(draft, flowStart(draft, world), { do: 'human' }, world)?.leads).toBe('human');
    });
  });

  it('its discount codes are kept as they are, are on, and are named by nothing the AI may say', () => {
    for (const coupon of shop.coupons) {
      expect(cleanCouponInput(coupon)).toEqual({ ok: true, value: coupon });
      expect(couponState(coupon, Date.now())).toBe('on');
      expect(`${coupon.title} ${coupon.terms}`).not.toContain(coupon.code);
    }
    expect(new Set(shop.coupons.map((c) => c.code)).size).toBe(shop.coupons.length);
  });

  it('is written in its language, about nobody', () => {
    const { super_admin: _platform, about: _about, ...rest } = shop;
    const words = visitorWords(rest);
    expect(words.length).toBeGreaterThan(60);
    // Clothes sizes are Latin letters in both languages.
    const foreign = shop.locale === 'fa' ? /[A-Za-z]/ : /[\u0600-\u06ff]/;
    expect(words.map((w) => w.replace(/<[^>]+>/g, ' ').replace(/(?<![A-Za-z])(?:S|M|L|XL)(?![A-Za-z])/g, '')).filter((w) => foreign.test(w))).toEqual([]);
    const source = demoShopSource(name);
    expect(source).not.toMatch(/@|https?:|\+\d|\d{7,}|[$€£₺]|تومان|ریال|دلار/);
    // No question of permission (owner, 2026-12-26), no agreement to tick.
    expect(source).not.toMatch(/consent|"agreement"|privacy/);
    expect(source).not.toMatch(AI_NAMES);
  });
});

it('both shops show the same things', () => {
  const [a, b] = DEMO_SHOPS.map(demoShop);
  const shape = (value: unknown): unknown => (Array.isArray(value) ? value.map(shape) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, shape(v)])) : typeof value);
  for (const part of ['departments', 'articles', 'prechat', 'forms', 'flows', 'coupons', 'ai_answer_languages'] as const) expect(shape(a[part]), part).toEqual(shape(b[part]));
  expect(Object.keys(a.settings)).toEqual(Object.keys(b.settings));
  expect(a.super_admin.plan_switches).toEqual(b.super_admin.plan_switches);
});

/** Every end a visitor can reach by pressing what is there: 'human', 'finished', 'ai', or 'stuck' where nothing leads on. */
function everyEnd(doc: FlowDocument, world: FlowWorld): string[] {
  const ends: string[] = [];
  const seen = new Set<string>();
  const walk = (at: FlowPlace) => {
    if (at.leads !== 'stay') { ends.push(at.leads); return; }
    if (seen.has(at.step)) return;
    seen.add(at.step);
    const step = flowStep(doc, at.step)!;
    if (step.type === 'ai') { ends.push('ai'); return; }
    const acts: FlowAct[] = step.type === 'form' ? [{ do: 'form', submission: randomUUID() }]
      : step.type === 'department' ? world.departments(step).map((d) => ({ do: 'department', department_id: d.id }))
        : flowChoices(step).filter((c) => c.action.type !== 'open_article').map((c) => ({ do: 'choose', choice: c.id }));
    const next = acts.map((act) => applyFlowAct(doc, at, act, world));
    if (!next.length || next.includes(null)) { ends.push('stuck'); return; }
    for (const place of next) walk(place!);
  };
  walk(flowStart(doc, world));
  return ends;
}

/** The texts of a file a person reads: every string but ids, codes and what only the code reads. */
function visitorWords(value: unknown, key = ''): string[] {
  if (typeof value === 'string') return /^(?:label|help|placeholder|title|intro|text|body|name|excerpt|content|terms|success|done|fallback|brand_name|welcome_message|askExamples|fa|en)$/.test(key) && value ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((v) => visitorWords(v, key));
  // The ticket form's `fields` is a map of states (`name: 'optional'`), not of words.
  return value && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => (k === 'fields' && !Array.isArray(v) ? [] : visitorWords(v, k))) : [];
}
