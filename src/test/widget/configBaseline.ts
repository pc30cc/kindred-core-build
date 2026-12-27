/**
 * GET /api/widget/config with every option added since the visitor widget
 * brief (docs/visitor-widget/) off, for all six chat templates: the recorded
 * answers of the brief's base commit (1608381a) in
 * `fixtures/widgetConfigBaseline.json`, and the reading that makes two answers
 * comparable.
 *
 * A phase that adds a widget_settings column puts it, at its default, in
 * COLUMNS_AT_DEFAULT; the answer must stay the recorded one. The recording is
 * never made again to make a change pass: it is what "off changes nothing"
 * means. (An owner-approved change of a DEFAULT behaviour edits the JSON by
 * hand, with its reason in the commit.)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VISITOR_WIDGET_PLAN_KEYS } from '../../../shared/visitorWidgetPlanKeys';

export const BASELINE_FILE = resolve(process.cwd(), 'src/test/widget/fixtures/widgetConfigBaseline.json');

export const BASELINE_CASES = [
  { id: 'default', edition: 'iran' },
  { id: 't1', edition: 'iran' },
  { id: 't2', edition: 'iran' },
  { id: 'intl', edition: 'international' },
  { id: 't1-intl', edition: 'international' },
  { id: 't2-intl', edition: 'international' },
] as const;

/** Every widget_settings column added since the base commit, at its database default. */
export const COLUMNS_AT_DEFAULT: Record<string, unknown> = {
  // P1 (migration 448).
  home_cards: [],
  reply_time_estimate_enabled: false,
  // P2A (migration 449).
  widget_languages: null,
  // P2C (migration 449c).
  booking_url: null,
  // P4 (migration 451).
  shop_cards_enabled: false,
  shop_cart_enabled: false,
  shop_coupons_enabled: false,
  // P5 (migration 452).
  ticket_mode: 'off',
  ticket_form: {},
  // P6 (migration 453).
  chat_menu_enabled: false,
  chat_window_enabled: false,
  end_chat_enabled: false,
  chat_export_enabled: false,
  transcript_email_enabled: false,
  rating_reminder_enabled: false,
  rating_style: 'auto',
  // P7 (migration 454).
  call_actions_enabled: false,
  call_screen_share_enabled: false,
};

/** The guided flow of tablesInUse(), and what starts it. */
export const FLOW_IN_USE = '33333333-3333-4333-8333-333333333333';

/**
 * Every plan capability added since the base commit, and a row that uses
 * them: refused, the answer is the recorded one too (a downgrade).
 */
export const NEW_CAPABILITIES: readonly string[] = VISITOR_WIDGET_PLAN_KEYS;
export const ROW_IN_USE: Record<string, unknown> = {
  home_cards: [{ id: 'c1', type: 'contact', title: { en: 'Talk to us', fa: 'با ما گفتگو کنید' }, flow_id: FLOW_IN_USE }],
  reply_time_estimate_enabled: true,
  widget_language: 'de',
  widget_languages: ['de', 'en'],
  booking_url: 'https://book.example.com/visit',
  shop_cards_enabled: true,
  shop_cart_enabled: true,
  shop_coupons_enabled: true,
  ticket_mode: 'prefer',
  ticket_form: { title: 'Tell us', fields: { phone: 'required' } },
  chat_menu_enabled: true,
  chat_window_enabled: true,
  end_chat_enabled: true,
  chat_export_enabled: true,
  transcript_email_enabled: true,
  rating_reminder_enabled: true,
  rating_style: 'numbers',
  call_actions_enabled: true,
  call_screen_share_enabled: true,
};
/** Topics of the templates that had none, and every option that came later. */
export const optionsInUse = (templateId: string): Record<string, unknown> => ({
  queuePlace: true,
  homeTopics: true,
  ...(['default', 'intl'].includes(templateId) ? {
    topics: [{ label: 'Orders', icon: 'box' }, { label: 'Ask', icon: 'help', kind: 'ai' }, { label: 'Visit', icon: 'clock', kind: 'link', booking: true }],
  } : {}),
});

/**
 * What the workspace made with them in tables of their own: a form for each
 * place, a live flow, a coupon and published translations, one of them in the
 * edition's own languages too, which a plan without translations answers in.
 * A phase that adds such a table puts it here.
 */
export function tablesInUse(workspaceId: string): Record<string, Array<Record<string, unknown>>> {
  const made = { workspace_id: workspaceId, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z' };
  const text = (language: string, kind: string, item_id: string, field: string, published_text: string) => ({
    ...made, id: `${language}-${kind}-${item_id}-${field}`, kind, item_id, field, language, published_text, published_source_hash: 'a'.repeat(64), draft_text: null,
  });
  return {
    widget_forms: ['prechat', 'offline', 'chat'].map((placement) => ({
      ...made, id: `form-${placement}`, placement, name: 'Order', enabled: true, revision: 1,
      document: { title: '', intro: '', fields: [{ id: 'orderno1', type: 'short_text', label: 'Order number', state: 'required' }] },
    })),
    widget_flows: [{ ...made, id: FLOW_IN_USE, name: 'Returns', status: 'live', draft: { v: 1, start: '', steps: [] }, draft_version: 1, live_revision: 1 }],
    workspace_coupons: [{ ...made, id: '11111111-1111-4111-8111-111111111111', title: 'Ten', terms: '', code: 'TEN', success_message: '', enabled: true, version: 1, starts_at: null, ends_at: null, connection_id: null }],
    workspace_content_translations: [
      ...['de', 'fa', 'tr'].map((language) => text(language, 'widget_text', '', 'label_online', `Online (${language})`)),
      text('de', 'home_card', 'c1', 'title', 'Schreiben Sie uns'), text('de', 'widget_form', 'form-prechat.orderno1', 'label', 'Bestellnummer'),
    ],
  };
}

export type ConfigBody = Record<string, unknown>;

/**
 * The body as sent (its keys in their order), with what differs per build
 * taken out: the loader's version and the `?v=` / content hash of asset names.
 */
export function comparableConfig(body: ConfigBody): ConfigBody {
  const text = JSON.stringify(body)
    .replace(/\?v=[^"&]+/g, '')
    .replace(/\.[0-9a-f]{8}\.(js|css|woff2)/g, '.$1');
  return { ...(JSON.parse(text) as ConfigBody), loaderVersion: '<build>' };
}

export function readBaseline(): Record<string, ConfigBody> {
  return JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as Record<string, ConfigBody>;
}
