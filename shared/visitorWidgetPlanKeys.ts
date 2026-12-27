/**
 * The plan switches of the visitor-widget work (docs/visitor-widget/
 * PLAN_SWITCHES.md): every capability a workspace or its visitors got since
 * 1608381a that the owner may sell or withhold, one boolean key each.
 *
 * All of them are off by default and on no plan: the Super Admin turns each
 * on per plan in one section of the plan editor (Super Admin → Plans → "New
 * widget and chat features"). Off is what a widget did before the work.
 * A later phase adds its keys here, in the registry and in
 * src/lib/capability-i18n.ts; src/test/plans/visitorWidgetPlanKeys.test.ts
 * holds the list, the registry and the three languages together.
 */
import { chatTemplateOptionKeys, type ChatTemplateOptions, type ChatTemplateTopic } from './chatTemplateCatalog.js';

/** The registry's group, and the plan editor's section. */
export const VISITOR_WIDGET_PLAN_GROUP = 'visitor_widget';

/** The topics of the templates that had none, t1's on its home, and what a topic does besides starting a chat. */
export const WIDGET_QUICK_TOPICS_KEY = 'widget_quick_topics';
/** "Book a time": something a topic does, so it shows only with WIDGET_QUICK_TOPICS_KEY too. */
export const WIDGET_BOOKING_KEY = 'widget_booking_page';
/** The measured reply time, said while the owner wrote none. */
export const WIDGET_REPLY_ESTIMATE_KEY = 'widget_reply_estimate';
/** The visitor's place in the queue, in the templates that did not say it (t1 always has). */
export const WIDGET_QUEUE_PLACE_KEY = 'widget_queue_place';
/** The search field of the help list in the templates that had none (t1 and t2 always have). */
export const WIDGET_HELP_SEARCH_KEY = 'widget_help_search';
/** The workspace's guided flows (shared/widgetFlows.ts), and what starts one: a topic, a home card, a smart rule. */
export const VISITOR_FLOWS_KEY = 'visitor_flows';
/** Product cards in the chat, of the store the workspace connected (shared/widgetShop.ts). */
export const WIDGET_PRODUCT_CARDS_KEY = 'widget_product_cards';
/** "Add to cart" on such a card, so it shows only with WIDGET_PRODUCT_CARDS_KEY too. */
export const WIDGET_CART_KEY = 'widget_cart';
/** The workspace's own coupons, shown as a card in the chat. */
export const WIDGET_COUPONS_KEY = 'widget_coupons';
/** Tickets a visitor opens in the widget, with the list of their own (shared/visitorTickets.ts). */
export const WIDGET_TICKETS_KEY = 'widget_tickets';
/** The Super Admin's visitor languages: the widget's packs, the visitor's selector, the call widget's packs. */
export const WIDGET_VISITOR_LANGUAGES_KEY = 'widget_visitor_languages';
/** The reply e-mail beyond the region's languages; the Super Admin's own switch for the edition is needed too. */
export const VISITOR_MAIL_LANGUAGES_KEY = 'visitor_mail_languages';
/** Voice, video and callback of the workspace's own call center, offered inside the chat (shared/callScreenShare.ts). */
export const WIDGET_CALL_ACTIONS_KEY = 'widget_call_actions';
/** Showing a screen in a live call, of the chat and of the call center; the Super Admin's own switch is needed too. */
export const CALL_SCREEN_SHARE_KEY = 'call_screen_share';

/** The menu of the chat's bar where a template had none (sound, past chats), and the language in every template's (shared/widgetControls.ts). */
export const WIDGET_CHAT_MENU_KEY = 'widget_chat_menu';
/** The chat in a window of its own, and the visitor's tabs in step with each other. */
export const WIDGET_CHAT_WINDOW_KEY = 'widget_chat_window';
/** "End chat": the visitor closes their own conversation. */
export const WIDGET_END_CHAT_KEY = 'widget_end_chat';
/** The visitor's own conversation in the browser's print window. */
export const WIDGET_CHAT_EXPORT_KEY = 'widget_chat_export';
/** Stars, faces or numbers instead of the template's own look of a rating. */
export const WIDGET_RATING_STYLES_KEY = 'widget_rating_styles';
/** The transcript by e-mail; nothing without the platform's visitor mail (shared/visitorEmail.ts), and not in the plan editor until it is on. */
export const WIDGET_TRANSCRIPT_EMAIL_KEY = 'widget_transcript_email';
/** The one reminder of a rating, a day after a chat the AI solved; as the transcript, only with the platform's visitor mail. */
export const WIDGET_RATING_REMINDER_KEY = 'widget_rating_reminder';

/** In the plan editor's order. */
export const VISITOR_WIDGET_PLAN_KEYS = [
  'widget_home_cards',
  WIDGET_QUICK_TOPICS_KEY,
  WIDGET_BOOKING_KEY,
  WIDGET_HELP_SEARCH_KEY,
  WIDGET_REPLY_ESTIMATE_KEY,
  WIDGET_QUEUE_PLACE_KEY,
  'advanced_forms',
  VISITOR_FLOWS_KEY,
  WIDGET_PRODUCT_CARDS_KEY,
  WIDGET_CART_KEY,
  WIDGET_COUPONS_KEY,
  WIDGET_TICKETS_KEY,
  WIDGET_VISITOR_LANGUAGES_KEY,
  'content_translation',
  'ai_message_translation',
  'ai_multilingual_answers',
  VISITOR_MAIL_LANGUAGES_KEY,
  WIDGET_CALL_ACTIONS_KEY,
  CALL_SCREEN_SHARE_KEY,
  WIDGET_CHAT_MENU_KEY,
  WIDGET_CHAT_WINDOW_KEY,
  WIDGET_END_CHAT_KEY,
  WIDGET_CHAT_EXPORT_KEY,
  WIDGET_RATING_STYLES_KEY,
  WIDGET_TRANSCRIPT_EMAIL_KEY,
  WIDGET_RATING_REMINDER_KEY,
] as const;
export type VisitorWidgetPlanKey = (typeof VISITOR_WIDGET_PLAN_KEYS)[number];

/**
 * The keys of the two mails to a visitor. While the platform sends visitors
 * none (shared/visitorEmail.ts) the plan editor and the billing page leave
 * them out, and a plan that names one gives nothing.
 */
export const VISITOR_MAIL_PLAN_KEYS = [WIDGET_TRANSCRIPT_EMAIL_KEY, WIDGET_RATING_REMINDER_KEY] as const;
export type VisitorMailPlanKey = (typeof VISITOR_MAIL_PLAN_KEYS)[number];

/** The handoff templates had topics and a search over their help before the work: both stay theirs. */
const HANDOFF: readonly string[] = ['t1', 't2', 't1-intl', 't2-intl'];
export const templateHadTopics = (templateId: string): boolean => HANDOFF.includes(templateId);

/** Whether the worn template says the queue place by itself (t1), and so has no option for it. */
const saysQueuePlace = (templateId: string): boolean => !chatTemplateOptionKeys(templateId).includes('queuePlace');

/** Whether a key would change nothing in this template: it always did that. */
export const templateHasWithoutKey = (templateId: string, key: VisitorWidgetPlanKey): boolean =>
  (key === WIDGET_HELP_SEARCH_KEY && HANDOFF.includes(templateId)) || (key === WIDGET_QUEUE_PLACE_KEY && saysQueuePlace(templateId));

/** What a plan gives of a template's options. */
export interface TemplateOptionsPlan {
  quickTopics: boolean;
  booking: boolean;
  queuePlace: boolean;
  flows: boolean;
}

/** A topic whose AI, page, booking or flow the plan does not give: the way to the team, as when what it needs is not there (visitorTopics). */
const contactTopic = ({ label, icon, fallback }: ChatTemplateTopic): ChatTemplateTopic =>
  ({ label, icon, kind: 'link', ...(fallback ? { fallback } : {}) });

/**
 * The options a visitor's widget gets under the plan, whoever set them (the
 * workspace or the Super Admin's defaults). What the templates had before the
 * work is never touched: the plain topics of t1 and t2 stay.
 */
export function templateOptionsForPlan(templateId: string, options: ChatTemplateOptions, plan: TemplateOptionsPlan): ChatTemplateOptions {
  const out = { ...options };
  if (!plan.queuePlace) delete out.queuePlace;
  if (!plan.quickTopics) {
    delete out.homeTopics;
    if (!templateHadTopics(templateId)) delete out.topics;
  }
  if (out.topics?.some((topic) => topic.kind)) {
    out.topics = out.topics.map((topic) => (topic.kind && (!plan.quickTopics || (topic.booking && !plan.booking) || (topic.flowId && !plan.flows)) ? contactTopic(topic) : topic));
  }
  return out;
}

/** One topic as a key of what it asks of the plan: '' for a plain one. */
const topicMark = (topic: ChatTemplateTopic): string =>
  (topic.kind ? [topic.label, topic.kind, topic.booking ? 'booking' : '', topic.url ?? '', topic.departmentId ?? '', topic.flowId ?? ''].join('\u0000') : '');

/**
 * The keys a save of `next` needs and `plan` does not give, compared with
 * the options in effect before it (`before`: the workspace's over the Super
 * Admin's defaults): only something turned on, or changed while it is off, is
 * refused, so an owner can always save the rest, and turn it off.
 * `templateId` is the template the workspace wears.
 */
export function templateOptionsDenied(templateId: string, next: ChatTemplateOptions, before: ChatTemplateOptions, plan: TemplateOptionsPlan): string[] {
  const denied = new Set<string>();
  if (!plan.queuePlace && next.queuePlace === true && before.queuePlace !== true) denied.add(WIDGET_QUEUE_PLACE_KEY);
  const topics = before.topics ?? [];
  const known = new Set(topics.map(topicMark));
  const labels = new Set(topics.map((topic) => topic.label));
  if (!plan.quickTopics) {
    if (next.homeTopics === true && before.homeTopics !== true) denied.add(WIDGET_QUICK_TOPICS_KEY);
    for (const topic of next.topics ?? []) {
      if (topic.kind ? !known.has(topicMark(topic)) : !templateHadTopics(templateId) && !labels.has(topic.label)) denied.add(WIDGET_QUICK_TOPICS_KEY);
    }
  }
  if (!plan.booking && next.topics?.some((topic) => topic.booking && !known.has(topicMark(topic)))) denied.add(WIDGET_BOOKING_KEY);
  if (!plan.flows && next.topics?.some((topic) => topic.flowId && !known.has(topicMark(topic)))) denied.add(VISITOR_FLOWS_KEY);
  return [...denied];
}
