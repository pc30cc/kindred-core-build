/**
 * What a plan gives, as a short list: its countable limits first, then the
 * capabilities it grants — built from the same limits/entitlements the
 * platform enforces, so a card never promises what the plan does not grant.
 * Storage is in MB (`storage_mb`, migration 271). The monthly AI credit is
 * passed in already formatted (`aiCredit`): the server computes it with the
 * grant's own function and converts it as the billing page does.
 *
 * Only keys something enforces are listed. The reserved ones nothing reads
 * (advanced_ai_agent, custom_branding, white_label, sso, api_access; see
 * server/services/billing/capabilityRegistry.ts) are not, whatever a plan
 * stores. What a plan really changes about the platform's "Powered by"
 * credit (server/services/widget/poweredBy.ts) is listed instead: none in
 * the widget, or the owner's option to hide it.
 */
import { useState, type ReactNode } from 'react';
import { TLatin } from '@/features/aiModels/shared';
import { Check } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useEdition } from '@/hooks/useEdition';
import { formatMb } from '@/lib/storageUnits';
import { storageLimitMb } from '../../../../../shared/planLimits';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../../../../shared/visitorEmail';
import { VISITOR_MAIL_PLAN_KEYS } from '../../../../../shared/visitorWidgetPlanKeys';

const CAP_KEYS = [
  'max_agents',
  'max_conversations',
  'max_visitors',
  'max_contacts',
  'max_kb_articles',
  'storage_mb',
  'max_call_minutes_per_month',
  'max_widget_domains',
  'data_retention_days',
] as const;

// `yahoomail` is not named either, though plans still carry the key: set
// aside (owner, 2026-12-24) and offered to nobody.
const FEATURE_KEYS = [
  'chat_widget',
  'omnichannel',
  'telegram',
  'whatsapp',
  'instagram',
  'x',
  'email',
  'gmail',
  'sms',
  'bale',
  'ai_assistant',
  'ai_kb_builder',
  'ai_operator_assist',
  'ai_advanced_tools',
  'ai_model_choice',
  'ai_message_translation',
  'ai_multilingual_answers',
  'commerce',
  'commerce_orders',
  'commerce_customer_history',
  'knowledge_base',
  'help_center',
  'call_center',
  'call_recording',
  'call_queue',
  'voice_video',
  'team_calls',
  'call_screen_share',
  'widget_call_actions',
  'mobile_app',
  'visitor_tracking',
  'contacts',
  'widget_smart_engagement',
  'widget_home_cards',
  'widget_quick_topics',
  'widget_booking_page',
  'widget_help_search',
  'widget_reply_estimate',
  'widget_queue_place',
  'advanced_forms',
  'visitor_flows',
  'widget_product_cards',
  'widget_cart',
  'widget_coupons',
  'widget_tickets',
  'widget_chat_menu',
  'widget_chat_window',
  'widget_end_chat',
  'widget_chat_export',
  'widget_rating_styles',
  // The chat's two mails: named once the platform sends visitors any.
  ...(VISITOR_EMAIL_FEATURES_ENABLED ? VISITOR_MAIL_PLAN_KEYS : []),
  'widget_visitor_languages',
  'content_translation',
  'visitor_mail_languages',
  'automation',
  'analytics',
  'audit_logs',
  'priority_support',
] as const;

/** What a product card asks of the plan (server/services/widget/shop/cards.ts), beside the store's catalog, which only an explicit `false` takes away. */
const PRODUCT_CARD_NEEDS = ['commerce', 'ai_assistant'] as const;
const READS_CATALOG: readonly string[] = ['widget_product_cards', 'widget_cart'];

/** What gives nothing without its module: the mailboxes open in the Email Inbox, "Book a time" is a quick topic, a product card reads the store's catalog and is the AI's to send, the cart is a product card's, the AI's translations and answers are the assistant's, calls from the chat are the call center's, a screen is shown in a call, the rating reminder is about chats the AI solved, the rest reads a connected store. */
const NEEDS_MODULE: Partial<Record<(typeof FEATURE_KEYS)[number], string | readonly string[]>> = {
  gmail: 'email_inbox',
  commerce_orders: 'commerce',
  commerce_customer_history: 'commerce',
  widget_booking_page: 'widget_quick_topics',
  widget_product_cards: PRODUCT_CARD_NEEDS,
  widget_cart: [...PRODUCT_CARD_NEEDS, 'widget_product_cards'],
  ai_message_translation: 'ai_assistant',
  ai_multilingual_answers: 'ai_assistant',
  widget_rating_reminder: 'ai_assistant',
  widget_call_actions: 'call_center',
  call_screen_share: 'voice_video',
};

/** The "Powered by" credit's items, after the features (see creditItem). */
const CREDIT_KEYS = ['no_powered_by', 'widget_powered_by_toggle'] as const;

/**
 * What the plan changes about the credit, by the rule the widget follows
 * (isPoweredByAllowedForPlan): `widget_powered_by: false` shows none (the
 * legacy `remove_powered_by: true` too, while the plan does not name
 * widget_powered_by); else `widget_powered_by_toggle: true` lets the owner
 * hide it. Nothing to say for a plan that shows it, as every plan does by
 * default.
 */
function creditItem(entitlements: Record<string, unknown>): (typeof CREDIT_KEYS)[number] | null {
  const shown = 'widget_powered_by' in entitlements
    ? entitlements.widget_powered_by !== false
    : entitlements.remove_powered_by !== true;
  if (!shown) return 'no_powered_by';
  return entitlements.widget_powered_by_toggle === true ? 'widget_powered_by_toggle' : null;
}

const SHOWN = 6;

export default function PlanFeatures({
  limits,
  entitlements,
  aiCredit = null,
  aiConversations = null,
  aiConversationModel = null,
}: {
  limits: Record<string, unknown>;
  entitlements: Record<string, unknown>;
  /** The plan's monthly AI credit, formatted; null or omitted when it grants none. */
  aiCredit?: string | null;
  /** About how many AI conversations that credit pays for (the server's estimate); null to leave it out. */
  aiConversations?: number | null;
  /** The model that estimate follows (display name); null on the fixed basis. */
  aiConversationModel?: string | null;
}) {
  const { t, locale } = useTranslation();
  // Bale (an Iranian messenger) is a feature of the Iranian edition only.
  const { features: editionFeatures } = useEdition();
  const [expanded, setExpanded] = useState(false);
  const nf = new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : locale === 'tr' ? 'tr-TR' : 'en-US');

  // The monthly AI credit first: it is what plans differ by most, and the
  // list is cut after SHOWN items.
  // An item is its text, or (the model's line) a node whose model name stays
  // Latin: never turned into Persian digits ("GPT-6 Luna", not "GPT-۶ Luna").
  const items: Array<string | { id: string; node: ReactNode }> = aiCredit ? [t('billing.plans.aiCreditMonthly', { value: aiCredit })] : [];
  // "≈ N conversations" right after the credit, at the workspace's model.
  if (aiCredit && typeof aiConversations === 'number' && aiConversations > 0) {
    const count = nf.format(aiConversations);
    items.push(aiConversationModel
      ? {
        id: 'ai-conversations',
        node: <TLatin text={(v) => t('billing.plans.aiConversationsModel', { count, model: v.model })} values={{ model: aiConversationModel }} />,
      }
      : t('billing.plans.aiConversations', { count }));
  }
  for (const key of CAP_KEYS) {
    // Storage in MB (storage_mb).
    const raw = key === 'storage_mb' ? storageLimitMb(limits) ?? NaN : Number(limits[key]);
    if (!Number.isFinite(raw) || raw === 0) continue;
    const value = raw < 0
      ? t('billing.plans.unlimited')
      : key === 'storage_mb' ? formatMb(raw, locale) : nf.format(raw);
    items.push(t(`billing.plans.cap.${key}` as TranslationKey, { value }));
  }
  for (const key of FEATURE_KEYS) {
    if (entitlements[key] !== true) continue;
    if (key === 'bale' && !editionFeatures.bale) continue;
    if ([NEEDS_MODULE[key] ?? []].flat().some((module) => entitlements[module] !== true)) continue;
    if (READS_CATALOG.includes(key) && entitlements.commerce_catalog === false) continue;
    items.push(t(`billing.plans.feat.${key}` as TranslationKey));
  }
  const credit = creditItem(entitlements);
  if (credit) items.push(t(`billing.plans.feat.${credit}` as TranslationKey));
  if (items.length === 0) return null;
  const shown = expanded ? items : items.slice(0, SHOWN);

  return (
    <div className="space-y-1.5">
      <ul className="space-y-1 text-xs text-muted-foreground">
        {shown.map((label) => (
          <li key={typeof label === 'string' ? label : label.id} className="flex items-start gap-1.5">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
            <span>{typeof label === 'string' ? label : label.node}</span>
          </li>
        ))}
      </ul>
      {items.length > SHOWN && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
          className="text-xs font-medium text-primary hover:underline"
        >
          {expanded ? t('billing.plans.showLess') : `${t('billing.plans.showAll')} (${items.length - SHOWN}+)`}
        </button>
      )}
    </div>
  );
}
