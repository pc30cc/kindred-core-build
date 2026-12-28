/**
 * ============================================================
 * CENTRAL CAPABILITY REGISTRY
 * ------------------------------------------------------------
 * Single source of truth for entitlement/module/channel/limit
 * keys consumed by:
 *   - Admin plan editor (rendering)
 *   - App-side billing UI (display)
 *   - Backend validation & diagnostics (plan payload sanity)
 *   - Effective-state aggregation
 *
 * Design rules:
 *  1. Additive only. Existing keys MUST NOT be renamed.
 *  2. Keys here mirror what is already stored in
 *     `billing_plans.entitlements` / `billing_plans.limits`
 *     and what `requireFeature/requireModule/requireChannel`
 *     middleware consumes. Adding to this registry does NOT
 *     change any contract — it only documents and centralises.
 *  3. The registry is metadata. Plan JSON values, workspace
 *     overrides, usage counters, and middleware enforcement
 *     remain authoritative — see docs/ENTITLEMENT_ARCHITECTURE.md.
 * ============================================================
 */
import { VISITOR_WIDGET_PLAN_GROUP } from '../../../shared/visitorWidgetPlanKeys.js';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../../shared/visitorEmail.js';
import { AI_CREDIT_LIMIT_KEY, AI_CREDIT_NOT_UNLIMITED } from '../../../shared/planLimits.js';

export type CapabilityType = 'feature' | 'module' | 'channel' | 'limit';
export type CapabilityUnit =
  | 'count' | 'bytes' | 'mb' | 'gb' | 'seconds' | 'minutes' | 'hours'
  | 'per_month' | 'per_day' | 'percent' | 'boolean' | 'days';

export interface CapabilityDefinition {
  /** Stable key. MUST match existing plan JSON / middleware key. */
  key: string;
  type: CapabilityType;
  /** Short, user-facing label (English; localisation handled in UI). */
  label: string;
  description?: string;
  /** Logical grouping for admin/app UI. */
  group: string;
  /** Default value applied when neither plan nor override defines it. */
  defaultValue: boolean | number | null;
  /** Whether Super Admin can configure this on a plan. */
  planConfigurable: boolean;
  /** Whether Super Admin can override this per workspace. */
  workspaceOverridable: boolean;
  /** Whether this should appear in customer-facing billing UI. */
  userVisible: boolean;
  /** Internal/admin-only — never shown to end users. */
  internalOnly?: boolean;
  /** Legacy key kept only for backward compatibility — never offered in UI. */
  deprecated?: boolean;
  /** Unit hint for `limit` types. */
  unit?: CapabilityUnit;
  /** Sort order within group (ascending). */
  sortOrder?: number;
}

/**
 * The registry. Keep this list aligned with the keys actually
 * read by `featureGating.ts`, `aiAgent`, `aiKb`, plan defaults,
 * and the admin/app billing UI.
 */
export const CAPABILITY_REGISTRY: CapabilityDefinition[] = [
  // ─── Modules (boolean access at module level) ───
  { key: 'chat',              type: 'module', label: 'Live Chat',          group: 'modules', defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 10 },
  { key: 'knowledge_base',    type: 'module', label: 'Knowledge Base',     group: 'modules', description: 'The help section of the chat widget. The Knowledge Base page and the public help center belong to every plan and stay open.', defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 20 },
  { key: 'ai_assistant',      type: 'module', label: 'AI Assistant',       group: 'modules', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 30 },
  { key: 'visitor_tracking',  type: 'module', label: 'Visitor Tracking',   group: 'modules', defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 40 },
  { key: 'email_campaigns',   type: 'module', label: 'Email Campaigns',    group: 'modules', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 50 },
  { key: 'automation',        type: 'module', label: 'Automation',         group: 'modules', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 60 },
  { key: 'analytics',         type: 'module', label: 'Analytics',          group: 'modules', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 70 },
  { key: 'omnichannel',       type: 'module', label: 'Omnichannel',        group: 'modules', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 80 },
  // RESERVED, like advanced_ai_agent below: nothing reads custom_branding or
  // api_access (there is no workspace API and no branding module; a
  // workspace's own brand is the widget_* capabilities), so neither is
  // offered on a plan, overridden per workspace or listed on a plan card.
  // Kept because existing plans may carry the keys.
  { key: 'custom_branding',   type: 'module', label: 'Custom Branding',    group: 'modules', description: 'Reserved: nothing reads this key, so it grants nothing. Kept because existing plans may set it.', defaultValue: false, planConfigurable: false, workspaceOverridable: false, userVisible: false, sortOrder: 90 },
  { key: 'api_access',        type: 'module', label: 'API Access',         group: 'modules', description: 'Reserved: nothing reads this key, so it grants nothing. Kept because existing plans may set it.', defaultValue: false, planConfigurable: false, workspaceOverridable: false, userVisible: false, sortOrder: 100 },
  { key: 'voice_video',       type: 'module', label: 'Voice & Video',      group: 'modules', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 110 },
  { key: 'help_center',       type: 'module', label: 'Help Center',        group: 'modules', defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 120 },
  { key: 'call_center',       type: 'module', label: 'Call Center',        group: 'modules', description: 'Call queue, routing, invitations and callbacks suite. Bounded by Voice & Video and the global call control plane.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 115 },
  { key: 'contacts',          type: 'module', label: 'Contacts',           group: 'modules', description: 'Contacts directory: saved contact records, search, tagging, notes and detail view. Sub-features (import/export/bulk/tags/notes) live under the "contacts" feature group.', defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 125 },
  // Not yet enforced by a requireModule('seo') check in server/routes/seo.ts —
  // defaultValue: true means registering it here changes no workspace's
  // existing access; it only makes the module visible/toggleable in the
  // admin Plans editor. Wiring real enforcement is a separate follow-up.
  { key: 'seo', type: 'module', label: 'SEO / Website Audit', group: 'modules', description: 'Crawl and analyze the technical SEO health of a website registered in the workspace (Settings → Domains).', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 130 },
  // Commerce Integration Platform (docs/commerce/ARCHITECTURE.md). 'commerce'
  // gates the module (connect a store, see the Commerce settings page at
  // all); the finer-grained keys below gate specific AI tool families so a
  // plan can offer product Q&A without order/customer-history access.
  { key: 'commerce', type: 'module', label: 'Commerce Integrations', group: 'modules', description: 'Connect a store (WooCommerce, WHMCS or OpenCart) so the AI Assistant can answer product, price, and order questions from real store data.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 135 },
  { key: 'commerce_catalog', type: 'feature', label: 'Commerce — Product Catalog', group: 'commerce', description: 'AI can search products, prices, and stock from the connected store.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 10 },
  { key: 'commerce_orders', type: 'feature', label: 'Commerce — Orders & Tracking', group: 'commerce', description: 'AI can answer order status and tracking questions after identity verification.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 20 },
  { key: 'commerce_customer_history', type: 'feature', label: 'Commerce — Customer History', group: 'commerce', description: 'AI can answer questions about a verified customer\'s latest order and, in WHMCS, about their services, domains, invoices and tickets.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 30 },
  { key: 'commerce_max_connected_stores', type: 'limit', label: 'Commerce — Connected Stores', group: 'commerce', unit: 'count', defaultValue: 1, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 40 },

  // ─── Channels ───
  { key: 'chat_widget', type: 'channel', label: 'Chat Widget', group: 'channels', defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 10 },
  { key: 'email',       type: 'channel', label: 'Email',       group: 'channels', defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 20 },
  { key: 'whatsapp',    type: 'channel', label: 'WhatsApp',    group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 30 },
  { key: 'sms',         type: 'channel', label: 'SMS',         group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 40 },
  { key: 'instagram',   type: 'channel', label: 'Instagram',   group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 50 },
  { key: 'telegram',    type: 'channel', label: 'Telegram',    group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 60 },
  { key: 'bale',        type: 'channel', label: 'Bale',        group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 65 },
  // Gmail (server/plugins/registry.ts's `gmail` plugin) — distinct from the
  // pre-existing `email` channel key above, which is outbound-only
  // transactional/SMTP sending (server/routes/email.ts) and unrelated to
  // this real inbound+outbound Gmail mailbox.
  { key: 'gmail',       type: 'channel', label: 'Gmail',       group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 66 },
  { key: 'yahoomail',   type: 'channel', label: 'Yahoo Mail',  group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 67 },
  // The `x` plugin's planChannelKey (server/plugins/registry.ts). Off unless a
  // plan turns it on — what an unknown key already resolved to — but now a
  // plan can name it, and a downgrade report can list it as stopped.
  { key: 'x',           type: 'channel', label: 'X',           group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 68 },
  { key: 'voice',       type: 'channel', label: 'Voice Calls', group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 70 },
  { key: 'video',       type: 'channel', label: 'Video Calls', group: 'channels', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 80 },

  // ─── Boolean feature flags ───
  // RESERVED: no server route or app surface reads this flag. The AI Agent
  // is gated by the `ai_assistant` module; its advanced QA/debug tools by
  // `ai_advanced_tools` below, never by this key. Kept because production
  // plans may carry the key (design rule 1: never remove), but neither
  // offered on a plan nor listed on a plan card.
  { key: 'advanced_ai_agent',     type: 'feature', label: 'Advanced AI Agent',      group: 'ai',       description: 'Reserved: no feature reads this flag yet, so enabling it grants nothing today. Kept because existing plans may set it.', defaultValue: false, planConfigurable: false, workspaceOverridable: false, userVisible: false, sortOrder: 10 },
  { key: 'ai_operator_assist',    type: 'feature', label: 'AI Operator Assist',     group: 'ai',       defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 20 },
  { key: 'ai_kb_builder',         type: 'feature', label: 'AI KB Builder',          group: 'ai',       defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 30 },
  // The AI section's Advanced tools (owner, 2026-11-03;
  // docs/operations/AI_ADVANCED_TOOLS.md): test cases and runs, suggested
  // tests, regression runs, source health, the knowledge-search debugger and
  // the answer inspector. Off by default, so off on every plan until the
  // Super Admin turns it on in one (no migration: no plan carries the key).
  // With it on, the workspace's owner and admins get the section
  // (shared/aiAdvancedTools.ts; the Super Admin always has it). Plan-only,
  // like team_calls. It replaced the platform's advanced_tools_enabled /
  // *_visible_to_customers switches for customer visibility.
  { key: 'ai_advanced_tools',     type: 'feature', label: 'AI Advanced Tools',      group: 'ai',       description: 'The AI section\'s Advanced tools for the workspace\'s owner and admins: test cases and test runs, suggested tests, regression runs, source health and knowledge-search debugging of the AI assistant. Bounded by the AI Assistant module.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 40 },
  // Workspaces choose their AI model (owner, 2026-12-16;
  // docs/operations/AI_MODELS.md, "Workspace model choice"). Off by default,
  // so off on every plan until the Super Admin turns it on in one (no
  // migration names it). With it on, the workspace's owner and admins pick
  // among the models the Super Admin offers to workspaces
  // (shared/aiModelChoice.ts); without it a saved choice is kept but never
  // used. Plan-only, never overridden per workspace.
  { key: 'ai_model_choice',       type: 'feature', label: 'Choose the AI model',    group: 'ai',       description: 'The workspace\'s owner and admins choose which AI model answers, among the models the platform offers to workspaces; the platform falls back automatically when it does not answer. Bounded by the AI Assistant module.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 50 },
  { key: 'priority_support',      type: 'feature', label: 'Priority Support',       group: 'support',  defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 10 },
  // RESERVED: there is no single sign-on; nothing reads the key.
  { key: 'sso',                   type: 'feature', label: 'SSO / SAML',             group: 'security', description: 'Reserved: there is no single sign-on yet, so this grants nothing. Kept because existing plans may set it.', defaultValue: false, planConfigurable: false, workspaceOverridable: false, userVisible: false, sortOrder: 10 },
  { key: 'audit_logs',            type: 'feature', label: 'Audit Logs',             group: 'security', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 20 },
  // RESERVED: nothing reads it. What a plan really changes about the
  // platform's credit is widget_powered_by / widget_powered_by_toggle below.
  { key: 'white_label',           type: 'feature', label: 'White-label Branding',   group: 'branding', description: 'Reserved: nothing reads this flag, so it grants nothing; the platform credit is "Show Widget Powered by Credit". Kept because existing plans may set it.', defaultValue: false, planConfigurable: false, workspaceOverridable: false, userVisible: false, sortOrder: 10 },
  // DEPRECATED legacy inverse of `widget_powered_by`. Kept in the registry so
  // historical plan JSON stays known (no "unknown key" warnings) but never
  // shown as a second toggle in the admin plan editor or customer billing UI,
  // and never overridable per workspace.
  { key: 'remove_powered_by',     type: 'feature', label: 'Remove "Powered by" (legacy)', description: 'Deprecated — superseded by `widget_powered_by`. Read only as a fallback for plans that were never migrated.', group: 'branding', defaultValue: false, planConfigurable: false, workspaceOverridable: false, userVisible: false, internalOnly: true, deprecated: true, sortOrder: 20 },
  { key: 'widget_powered_by',     type: 'feature', label: 'Show the Widget "Powered by" Credit', group: 'branding', description: 'Whether the chat widget shows the platform\'s "Powered by" credit at its foot. Wording, brand label and link are the Super Admin\'s (Super Admin → Widget settings → Powered by); the credit shows only while its master switch there is on. Turn OFF for a plan to hide the footer entirely — the widget content then extends to the bottom edge.', defaultValue: true, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 25 },
  { key: 'widget_powered_by_toggle', type: 'feature', label: 'Workspace May Hide the "Powered by" Credit', group: 'branding', description: 'Lets the workspace owner switch the "Powered by" credit off in Widget → Appearance → Logo & branding. The workspace switch defaults to ON, so the credit keeps showing until the owner turns it off. Requires the credit to be allowed by "Show the Widget \'Powered by\' Credit".', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 26 },

  // ─── Chat widget surface features (bounded by the `chat_widget` channel) ───
  // Live chat / Knowledge base / Visitor tracking intentionally REUSE the
  // `chat`, `knowledge_base` and `visitor_tracking` modules — no duplicates.
  { key: 'widget_attachments',       type: 'feature', label: 'Widget File Attachments', group: 'widget', description: 'Visitors may attach files in the chat widget composer.',                                   defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 10 },
  { key: 'widget_voice_notes',       type: 'feature', label: 'Widget Voice Notes',      group: 'widget', description: 'Visitors may record and send voice notes from the chat widget.',                            defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 20 },
  { key: 'widget_emoji',             type: 'feature', label: 'Widget Emoji Picker',     group: 'widget', description: 'Emoji picker in the chat widget composer.',                                                  defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 30 },
  { key: 'widget_smart_engagement',  type: 'feature', label: 'Widget Smart Engagement', group: 'widget', description: 'Behaviour-triggered nudges, announcements and proactive messages (Widget → Smart Engagement).', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 40 },
  { key: 'ai_proactive_nudge',       type: 'feature', label: 'AI Proactive Nudge',       group: 'widget', description: 'AI-generated contextual launcher nudges based on visitor journey (Widget → Smart Engagement → AI Proactive Assistant). Requires Widget Smart Engagement and the AI Assistant.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 45 },
  { key: 'widget_business_hours',    type: 'feature', label: 'Widget Business Hours',   group: 'widget', description: 'Per-workspace answering hours / offline behaviour for the chat widget.',                    defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 50 },
  { key: 'widget_domain_allowlist',  type: 'feature', label: 'Widget Domain Allowlist', group: 'widget', description: 'Restrict where the widget may be embedded via an allowed-domains list. Bounded by max_widget_domains.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 60 },
  { key: 'max_widget_domains',       type: 'limit',   label: 'Max Widget Domains',      group: 'widget', description: 'Maximum number of allowed embed domains per workspace. Enforced when saving the allowlist. -1 = unlimited.', defaultValue: 1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 70 },
  { key: 'widget_assignment_routing', type: 'feature', label: 'Automatic Chat Assignment', group: 'widget', description: 'Automatic / round-robin routing of handed-off conversations to operators. When OFF the workspace is limited to manual assignment.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 80 },
  { key: 'widget_raw_ip_storage',     type: 'feature', label: 'Store Raw Visitor IP',     group: 'widget', description: 'Allow the workspace to store the full (unmasked) visitor IP address. Privacy-sensitive — off by default.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 90 },

  // ─── Appearance customisation (Widget → Appearance tab fields) ───
  // Each key controls whether the workspace may author that field at all. When
  // a plan denies it, the field is locked in the panel AND reset to the
  // platform/locale default in the widget bootstrap payload.
  { key: 'widget_reply_time_text',    type: 'feature', label: 'Custom Reply-Time Note',        group: 'widget', description: 'Workspace may author the "typically replies in…" line under the widget brand name.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 100 },
  { key: 'widget_welcome_message',    type: 'feature', label: 'Custom Welcome Message',        group: 'widget', description: 'Workspace may author the widget welcome message. Otherwise the locale default is used.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 110 },
  { key: 'widget_launcher_label',     type: 'feature', label: 'Custom Launcher Bubble Text',   group: 'widget', description: 'Workspace may author the text bubble shown beside the floating launcher button.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 120 },
  { key: 'widget_launcher_size',      type: 'feature', label: 'Custom Launcher Size',          group: 'widget', description: 'Workspace may resize the floating launcher button. Otherwise the default 56px size is used.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 130 },
  { key: 'widget_launcher_icon',      type: 'feature', label: 'Custom Launcher Icon',          group: 'widget', description: 'Workspace may pick the floating launcher icon. Otherwise the default chat icon is used.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 140 },
  { key: 'widget_composer_placeholder', type: 'feature', label: 'Custom Composer Placeholder', group: 'widget', description: 'Workspace may author the "write your message" placeholder in the widget composer.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 150 },
  { key: 'widget_team_avatars',       type: 'feature', label: 'Online Operator Avatars',       group: 'widget', description: 'Show the avatars of online operators inside the widget "start chat" button.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 160 },
  { key: 'widget_workspace_logo',     type: 'feature', label: 'Workspace Logo in Widget',      group: 'widget', description: 'Show the workspace logo in the widget header. When denied the widget falls back to the brand name only.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 170 },
  // Tab-level surfaces of Widget → configuration. When a plan denies one of
  // these the tab opens read-only with the upgrade notice (the panel's
  // PlanReadOnlySection), so the owner still sees what is stored.
  { key: 'widget_appearance',         type: 'feature', label: 'Widget Appearance Editor',      group: 'widget', description: 'Workspace may customise the widget look & feel (Widget → Appearance). When denied the platform defaults are used.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 180 },
  { key: 'widget_behavior',           type: 'feature', label: 'Widget Behaviour Settings',     group: 'widget', description: 'Workspace may configure widget behaviour (Widget → Behaviour).', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 190 },
  { key: 'widget_prechat_form',       type: 'feature', label: 'Widget Pre-chat Form',          group: 'widget', description: 'Collect visitor details before the chat starts (Widget → Pre-chat form).', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 200 },

  // ─── The visitor-widget work's switches (shared/visitorWidgetPlanKeys.ts) ───
  // One key per thing the owner sells or withholds, together in the plan
  // editor's own section (docs/visitor-widget/PLAN_SWITCHES.md). Off by
  // default, so off on every plan until the Super Admin turns one on there (no
  // migration names any). Off is the widget as it was before the work; what a
  // workspace saved is kept. The descriptions are what that section shows:
  // one plain line each, naming the switch a key needs beside it.
  { key: 'widget_home_cards', type: 'feature', label: 'Widget Home Cards', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Cards on the widget\'s home screen: help articles, pictures with a link, videos and a contact card. The workspace makes them under Widget → Appearance.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 10 },
  { key: 'widget_quick_topics', type: 'feature', label: 'Quick Topics in the Widget', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Buttons on which visitors pick what they want to talk about. Each one starts a chat, asks the AI or opens a page. The workspace writes their texts under Widget → Appearance.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 20 },
  { key: 'widget_booking_page', type: 'feature', label: '"Book a Time" Button', group: VISITOR_WIDGET_PLAN_GROUP, description: 'One of the topic buttons opens the workspace\'s booking page. Works only together with "Quick Topics in the Widget", and once the workspace enters its booking link.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 30 },
  { key: 'widget_help_search', type: 'feature', label: 'Search in the Widget\'s Help', group: VISITOR_WIDGET_PLAN_GROUP, description: 'A search field above the help articles once there are more than six. It is for the "Familiar" template; the others always have their own.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 40 },
  { key: 'widget_reply_estimate', type: 'feature', label: 'Estimated Reply Time', group: VISITOR_WIDGET_PLAN_GROUP, description: 'The widget says in about how many minutes the team usually answers. The time is measured from the workspace\'s recent chats. Each workspace must also turn it on under Widget → Appearance.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 50 },
  { key: 'widget_queue_place', type: 'feature', label: 'Place in the Queue', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Waiting visitors see their place in the queue and about how long it takes. Each workspace must also turn it on under Widget → Appearance. The "Turquoise" template ("Classic" on the international edition) always shows it, with or without this switch.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 60 },
  { key: 'advanced_forms', type: 'feature', label: 'Widget Forms', group: VISITOR_WIDGET_PLAN_GROUP, description: 'The workspace adds its own fields to the pre-chat and leave-a-message forms, and operators can send a form into a chat. The workspace makes the forms under Widget → Pre-chat.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 70 },
  { key: 'visitor_flows', type: 'feature', label: 'Guided Conversation Flows', group: VISITOR_WIDGET_PLAN_GROUP, description: 'The workspace builds step-by-step paths with choices, cards and links that lead a visitor to an answer or to the right department. A topic button, a home card or a Smart Engagement message starts one, and each of those needs its own switch. A form inside a flow also needs "Widget Forms"; an AI step needs the AI Assistant module.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 75 },
  { key: 'widget_product_cards', type: 'feature', label: 'Product Cards in the Chat', group: VISITOR_WIDGET_PLAN_GROUP, description: 'The AI agent shows products of the workspace\'s WooCommerce or OpenCart store as cards with a picture, the price and the stock. Needs "Commerce Integrations" with "Commerce — Product Catalog" and the AI Assistant module. Each workspace must also turn it on under Widget → Shopping.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 76 },
  { key: 'widget_cart', type: 'feature', label: 'Add to Cart from the Chat', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Visitors choose the options of a product and add it to their own cart in the store, without leaving the chat. Works only together with "Product Cards in the Chat". Each workspace must also turn it on under Widget → Shopping and in the settings of its store\'s plugin.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 77 },
  { key: 'widget_coupons', type: 'feature', label: 'Discount Codes in the Chat', group: VISITOR_WIDGET_PLAN_GROUP, description: 'The workspace writes its discount codes under Widget → Shopping. An operator sends one into a chat, and the AI agent shows one to a visitor who asks for a discount. Without the AI Assistant module only operators send them.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 78 },
  { key: 'widget_tickets', type: 'feature', label: 'Visitor Tickets', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Visitors open a ticket with a subject and a reference in the chat widget and follow it there. A ticket is a conversation in the workspace\'s Inbox and counts as one. Needs the Chat module. Each workspace must also turn it on under Widget → Tickets.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 79 },
  { key: 'widget_visitor_languages', type: 'feature', label: 'Widget in Several Languages', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Visitors read the chat and call widgets in the languages you published under Widget settings → Visitor languages, and may switch between them.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 80 },
  { key: 'content_translation', type: 'feature', label: 'Content in Several Languages', group: VISITOR_WIDGET_PLAN_GROUP, description: 'The workspace\'s own texts and help articles in several languages. Any language besides the platform\'s own (Persian on the Iranian edition; English, Persian and Turkish on the international one) also needs "Widget in Several Languages". Translating with AI needs the AI Assistant module.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 90 },
  { key: 'ai_message_translation', type: 'feature', label: 'AI Message Translation', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Operators and visitors each read the chat in their own language. The operator turns it on in each chat. Needs the AI Assistant module and uses the AI credit.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 100 },
  { key: 'ai_multilingual_answers', type: 'feature', label: 'AI Answers in Every Visitor Language', group: VISITOR_WIDGET_PLAN_GROUP, description: 'The AI agent answers in every language you published for visitors. Each workspace must also turn it on in its AI settings, under Personality & behavior. Needs the AI Assistant module and uses the AI credit.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 110 },
  { key: 'visitor_mail_languages', type: 'feature', label: 'Reply E-mail in the Visitor\'s Language', group: VISITOR_WIDGET_PLAN_GROUP, description: 'The "you have a reply" e-mail in the visitor\'s own language. Works only while the same switch is on under Widget settings → Visitor languages.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 120 },
  { key: 'widget_call_actions', type: 'feature', label: 'Calls from the Chat', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Visitors start a voice or video call, or ask for a callback, from inside the chat. It uses the workspace\'s own call widget, which must be on the same page, and follows that widget\'s plan features, hours and allowed sites. Needs the "Call Center" module. Each workspace must also turn it on under Widget → Behavior.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 130 },
  { key: 'call_screen_share', type: 'feature', label: 'Screen Sharing in Calls', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Visitors and operators show each other their screen during a call, from the chat and from the call center. A call that is being recorded cannot share a screen. Needs the "Voice & Video" module, and works only while "Screen share" is on under Call Center → Features in Super Admin. Each workspace must also turn it on under Widget → Behavior.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 140 },
  { key: 'widget_chat_menu', type: 'feature', label: 'Chat Menu', group: VISITOR_WIDGET_PLAN_GROUP, description: 'A menu at the top of the chat with the notification sound and the visitor\'s previous conversations. It is for the "Familiar" template; the others already have it. In every template the language joins that menu while "Widget in Several Languages" is on. Each workspace must also turn it on under Widget → Chat tools.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 150 },
  { key: 'widget_chat_window', type: 'feature', label: 'Chat in a Separate Window', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Visitors open the chat in a small window of its own and keep it beside the site. Each workspace must also turn it on under Widget → Chat tools.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 151 },
  { key: 'widget_end_chat', type: 'feature', label: '"End Chat" Button', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Visitors end their own chat from its menu, after a question, and can rate it right away. Each workspace must also turn it on under Widget → Chat tools.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 152 },
  { key: 'widget_chat_export', type: 'feature', label: 'Print or Save the Chat', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Visitors print their own chat, or save it as a PDF, with their browser. Notes of the team are never in it. Each workspace must also turn it on under Widget → Chat tools.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 153 },
  { key: 'widget_rating_styles', type: 'feature', label: 'Look of the Rating', group: VISITOR_WIDGET_PLAN_GROUP, description: 'The workspace picks stars, faces or numbers for the rating after a chat, instead of its template\'s own look. The choice is under Widget → Chat tools.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 154 },
  // The two mails to a visitor: in no plan editor and on no billing page while the
  // platform sends visitors none (shared/visitorEmail.ts); a plan that names one gives nothing then.
  { key: 'widget_transcript_email', type: 'feature', label: 'Chat Transcript by E-mail', group: VISITOR_WIDGET_PLAN_GROUP, description: 'Visitors have the transcript of their chat sent to their own confirmed address. Each workspace must also turn it on under Widget → Chat tools.', defaultValue: false, planConfigurable: VISITOR_EMAIL_FEATURES_ENABLED, workspaceOverridable: false, userVisible: VISITOR_EMAIL_FEATURES_ENABLED, sortOrder: 155 },
  { key: 'widget_rating_reminder', type: 'feature', label: 'Rating Reminder by E-mail', group: VISITOR_WIDGET_PLAN_GROUP, description: 'A visitor who has not rated a chat the AI solved gets one e-mail a day later. Needs the AI Assistant module. Each workspace must also turn it on under Widget → Chat tools.', defaultValue: false, planConfigurable: VISITOR_EMAIL_FEATURES_ENABLED, workspaceOverridable: false, userVisible: VISITOR_EMAIL_FEATURES_ENABLED, sortOrder: 156 },

  // ─── Inbox surface tabs (operator Inbox tab strip) ───
  // When a plan denies one of these the tab is removed from the operator Inbox.
  { key: 'inbox_ai_queue',      type: 'feature', label: 'Inbox AI Queue Tab',      group: 'inbox', description: 'Automated / AI-managed conversations tab in the operator Inbox.', defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 10 },
  { key: 'inbox_needs_human',   type: 'feature', label: 'Inbox "Needs Human" Tab', group: 'inbox', description: 'Conversations handed off from AI that need an operator.',            defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 20 },
  { key: 'inbox_team_chat',     type: 'feature', label: 'Inbox Colleagues Chat',   group: 'inbox', description: 'Internal operator-to-operator chat tab inside the Inbox.',            defaultValue: true, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 30 },


  // ─── Native app promotions (iOS) ───
  //
  // These read the opposite way round from every other key here, and that is
  // deliberate rather than an accident of naming: granting them shows the
  // operator a promotion instead of granting them a capability. A Free plan
  // turns them on; a paid plan leaves them off. Both default to off, so no
  // existing plan starts showing anything.
  //
  // The creative itself — the words, the picture, the button — lives on the
  // `mobile_app_settings` row (Super Admin → Mobile App → Promotions), and the
  // platform master switch there can turn the whole thing off whatever the
  // plans say. First-party content only: no ad network, no SDK, no device
  // identifier, which is what keeps this clear of App Tracking Transparency.
  //
  // The apps themselves are a plan feature too (owner, 2026-11-02;
  // docs/operations/MOBILE_APP_PLAN.md). On by default, so every plan without
  // the key, and a workspace without a plan, keeps its apps: only a plan the
  // Super Admin turns it off in locks them. Off: both apps show the workspace
  // locked, and its members' phones get no alert push and no ring
  // (server/services/mobileApp/planGate.ts). The web panel and the desktop
  // apps never read it. Plan-only, like team_calls.
  { key: 'mobile_app',              type: 'feature', label: 'Mobile App',               group: 'mobile', description: 'The iPhone and Android apps for this workspace\'s members. Off: the apps show the workspace locked, and its members\' phones get no notifications and no call rings. The web panel and the desktop apps are not affected.', defaultValue: true, planConfigurable: true, workspaceOverridable: false, userVisible: true, sortOrder: 5 },
  { key: 'mobile_promo_banner',     type: 'feature', label: 'Mobile Promo Banner',      group: 'mobile', description: 'Show a first-party promotional banner at the top of the iOS inbox for workspaces on this plan.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: false, sortOrder: 10 },
  { key: 'mobile_promo_fullscreen', type: 'feature', label: 'Mobile Full-screen Promo', group: 'mobile', description: 'Show an occasional full-screen promotion in the iOS app for workspaces on this plan. Paced by the limits below and always dismissible.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: false, sortOrder: 20 },
  { key: 'mobile_promo_interval_minutes', type: 'limit', label: 'Minutes Between Full-screen Promos', group: 'mobile', description: 'Floor on how often the iOS app may show a full-screen promotion. The platform setting applies when it is stricter.', defaultValue: 360, planConfigurable: true, workspaceOverridable: true, userVisible: false, sortOrder: 30 },

  // ─── Call surface features (plan-level toggles bounded by call control plane) ───
  { key: 'call_recording',        type: 'feature', label: 'Call Recording',         group: 'calls',    description: 'Allow operators to record voice/video calls. Bounded by global call_recording_enabled_global runtime gate.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 10 },
  { key: 'call_queue',            type: 'feature', label: 'Call Queue',             group: 'calls',    description: 'Plan-level access to the call queue / routing surface. Bounded by global call_queue_enabled_global runtime gate.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 20 },
  { key: 'call_callbacks',        type: 'feature', label: 'Call Callbacks',         group: 'calls',    description: 'Allow visitors to request a callback when SLA is breached. Bounded by global callback_offer_after_timeout runtime gate.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 30 },
  // Colleague calls (owner, 2026-11-01; docs/operations/TEAM_CALLS.md): a
  // member calls a colleague from the team chat and their phones ring like a
  // phone call. Checked on create by POST /api/team-calls together with the
  // call composer (voice_video, the voice/video channel, the runtime
  // switches) and the call limits; never on continuity. Plan-only: the Super
  // Admin turns it on per plan, not per workspace.
  { key: 'team_calls',            type: 'feature', label: 'Colleague Calls',        group: 'calls',    description: 'Voice and video calls between two members of a workspace, placed from the team chat and ringing on their phones (iOS and Android apps). Bounded by the voice_video module, the voice/video channel and the platform and workspace call switches; their minutes and concurrency count in max_call_minutes_per_month and max_concurrent_calls.', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true,  sortOrder: 40 },

  // ─── Contacts surface features (bounded by the `contacts` module) ───
  { key: 'contact_import',        type: 'feature', label: 'Contact Import',         group: 'contacts', description: 'CSV import wizard for bulk-creating contact records. Bounded by the Contacts module.',                                  defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 10 },
  { key: 'contact_create',        type: 'feature', label: 'Contact Create',         group: 'contacts', description: 'Manually create new contact records from the contacts directory. Bounded by the Contacts module.',                       defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 12 },
  { key: 'contact_edit',          type: 'feature', label: 'Contact Edit',           group: 'contacts', description: 'Edit existing contact records (name, email, phone, notes, tags). Bounded by the Contacts module.',                       defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 14 },
  { key: 'contact_export',        type: 'feature', label: 'Contact Export',         group: 'contacts', description: 'Export the contacts directory to CSV. Bounded by the Contacts module.',                                                defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 20 },
  { key: 'contact_tags',          type: 'feature', label: 'Contact Tags',           group: 'contacts', description: 'Tagging, tag filtering and tag-based grouping on contact records. Bounded by the Contacts module.',                       defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 30 },
  { key: 'contact_notes',         type: 'feature', label: 'Contact Notes',          group: 'contacts', description: 'Free-form notes attached to a contact record. Bounded by the Contacts module.',                                          defaultValue: true,  planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 40 },
  { key: 'bulk_contact_actions',  type: 'feature', label: 'Bulk Contact Actions',   group: 'contacts', description: 'Multi-select bulk operations (e.g. bulk delete) on the contacts directory. Bounded by the Contacts module.',               defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 50 },
  { key: 'contact_ip_visibility', type: 'feature', label: 'Contact IP Visibility',  group: 'contacts', description: 'Reveal the visitor IP address on the contact detail page. When disabled the IP is never sent to the client (server-side redaction). Bounded by the Contacts module.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true,  sortOrder: 60 },

  // ─── Numeric limits ───
  { key: 'max_agents',            type: 'limit', label: 'Max Agents',                 group: 'team',  defaultValue: 1,    planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 10 },
  { key: 'max_kb_articles',       type: 'limit', label: 'Knowledge Base Articles',    group: 'usage', description: 'Maximum number of Knowledge Base articles (rows in public.knowledge_base_articles) per workspace at any one time. Occupancy semantics: deleting an article frees capacity. Enforced at create-time by POST /api/knowledge-base/articles via a live count(*). Legacy fallbacks (read only when this key is absent): ai_kb_max_articles, kb_articles. -1 = unlimited.', defaultValue: -1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 50 },
  { key: 'max_workspaces',        type: 'limit', label: 'Max Workspaces',             group: 'team',  defaultValue: 1,    planConfigurable: true, workspaceOverridable: false, userVisible: true, unit: 'count', sortOrder: 20 },
  { key: 'max_conversations',     type: 'limit', label: 'Conversations / month',      group: 'usage', defaultValue: 100,  planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'per_month', sortOrder: 10 },
  { key: 'max_visitors',          type: 'limit', label: 'Tracked Visitors / month',   group: 'usage', defaultValue: 1000, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'per_month', sortOrder: 20 },
  // DEPRECATED (migration 271): the monthly AI credit is the plan's
  // `ai_allowance.IRR` (billing_plan_ai_allowance), edited as "Monthly AI
  // credit". This count was a second number for the same thing that the
  // grant reads only as its last fallback; it is kept known so an old plan
  // row is not reported as drift, but no longer edited or shown.
  { key: 'ai_credits_per_month',  type: 'limit', label: 'AI Credits / month (legacy)', description: 'Deprecated — the monthly AI credit is the plan\'s ai_allowance (AI wallet unit). Read only as the last fallback of billing_plan_ai_allowance for a plan that has none.', group: 'ai',    defaultValue: 0,    planConfigurable: false, workspaceOverridable: false, userVisible: false, internalOnly: true, deprecated: true, unit: 'per_month', sortOrder: 100 },
  // AI KB Builder — historical/canonical owner of these three keys. Also
  // read (as a legacy fallback only) by AI Agent's own Web Pages ingestion
  // when the ai_agent_web_source_* keys below are absent from a plan — see
  // server/services/ai-agent/limits.ts and docs/PLAN_DATA_RECONCILIATION.md.
  { key: 'ai_kb_max_pages',       type: 'limit', label: 'AI KB Builder — Max pages per crawl', group: 'ai', description: 'AI KB Builder website-crawl page cap. Historical key: also used as the legacy fallback for AI Agent Web Pages ingestion when ai_agent_web_source_max_pages is unset.', defaultValue: 50,   planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 110 },
  { key: 'ai_kb_max_depth',       type: 'limit', label: 'AI KB Builder — Crawl depth',          group: 'ai', description: 'AI KB Builder website-crawl depth cap. Historical key: also used as the legacy fallback for AI Agent Web Pages ingestion when ai_agent_web_source_max_depth is unset.', defaultValue: 2,    planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 120 },
  { key: 'ai_kb_jobs_per_month',  type: 'limit', label: 'AI KB Builder — Jobs / month',         group: 'ai', description: 'AI KB Builder crawl jobs per month. Historical key: also used as the legacy fallback for AI Agent Web Pages ingestion when ai_agent_web_source_jobs_per_month is unset.', defaultValue: 5,    planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'per_month', sortOrder: 130 },
  // AI Agent — Web Pages (Data Hub) source ingestion. New, AI-Agent-only
  // keys; absent on any plan created before this key-separation fix, in
  // which case the resolver falls back to the ai_kb_* keys above.
  { key: 'ai_agent_web_source_max_pages',      type: 'limit', label: 'AI Agent — Web Pages: Max pages per source', group: 'ai', description: 'Overrides ai_kb_max_pages for AI Agent Web Pages (Data Hub) source ingestion only. Leave unset to keep using the shared/legacy ai_kb_max_pages value.', defaultValue: 50,   planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 111 },
  { key: 'ai_agent_web_source_max_depth',      type: 'limit', label: 'AI Agent — Web Pages: Crawl depth',          group: 'ai', description: 'Overrides ai_kb_max_depth for AI Agent Web Pages (Data Hub) source ingestion only. Leave unset to keep using the shared/legacy ai_kb_max_depth value.', defaultValue: 2,    planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 121 },
  { key: 'ai_agent_web_source_jobs_per_month', type: 'limit', label: 'AI Agent — Web Pages: Sync jobs / month',    group: 'ai', description: 'Overrides ai_kb_jobs_per_month for AI Agent Web Pages (Data Hub) source ingestion only. Leave unset to keep using the shared/legacy ai_kb_jobs_per_month value.', defaultValue: 5,    planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'per_month', sortOrder: 131 },
  { key: 'ai_kb_file_size_mb',    type: 'limit', label: 'AI Agent — Max file size',   group: 'ai',    defaultValue: 10,   planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'mb', sortOrder: 140 },
  { key: 'ai_kb_file_count',      type: 'limit', label: 'AI Agent — Max files',       group: 'ai',    defaultValue: 20,   planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 150 },
  // Storage is counted in megabytes (migration 272 removed the older GB
  // key). Enforced by requireLimit('storage_mb') on every upload path.
  { key: 'storage_mb',            type: 'limit', label: 'Storage',                    group: 'usage', description: 'File storage per workspace in megabytes (uploads, attachments, AI files). Over it nothing is deleted; new uploads are refused. -1 = unlimited, 0 = no file storage.', defaultValue: 1024, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'mb', sortOrder: 30 },
  { key: 'data_retention_days',   type: 'limit', label: 'Data Retention',             group: 'usage', defaultValue: 30,   planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'days', sortOrder: 40 },
  { key: 'max_contacts',          type: 'limit', label: 'Max Contacts',               group: 'contacts', description: 'Maximum number of contact records (rows in public.contacts) per workspace at any one time. Occupancy semantics: deletes free capacity; edits/tags/notes do not consume. Enforced by POST /api/contacts and POST /api/contacts/bulk via requireLimit + live count(*).', defaultValue: 100, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 60 },
  { key: 'max_concurrent_calls',  type: 'limit', label: 'Max Concurrent Calls',       group: 'calls',    description: 'Workspace-wide ceiling on simultaneously-active call_sessions (canonical active set: pending, ringing, connecting, active, all entry_source values). Enforced at create-time on POST /api/calls/create (operator) and POST /api/widget/calls/request (visitor) via canonical derived count. Composes additively with the widget-scoped platform-admin knob platform_call_center_settings.max_concurrent_calls_per_workspace — both ceilings may deny new work; first denial wins. -1 = unlimited.', defaultValue: -1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 70 },
  { key: 'max_call_minutes_per_month', type: 'limit', label: 'Call Minutes / Month', group: 'calls', description: 'Monthly cap on billable call minutes per workspace (UTC month). Billable = connected calls only: CEIL((ended_at - connected_at) / 60) per finalized call. Pre-connect, queue, hold, and recording-only time do not count. Usage is aggregated by the DB trigger tg_call_sessions_bill_minutes into workspace_usage_counters.call_minutes_used (sole writer). Enforced where a call starts (POST /api/calls/create, POST /api/call-invitations, POST /api/team-calls and POST /api/widget/calls/request) via checkPlanMonthlyMinutesCeiling. -1 = unlimited.', defaultValue: -1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'minutes', sortOrder: 80 },
  { key: 'recording_retention_days', type: 'limit', label: 'Call Recording Retention', group: 'calls', description: 'Maximum number of days a call recording is retained before the recording janitor hard-deletes it. Subject set: rows in public.call_recordings with legal_hold = false. Clock: stamped once on insert as retention_expires_at = created_at + effective_days; the value is locked at creation time, so plan changes only affect future recordings. -1 = unlimited (retention_expires_at left NULL; janitor never selects the row). Enforced exclusively by server/services/recordings/retentionJanitor.ts — there is no other deletion path. See docs/CALL_RECORDING_RETENTION.md.', defaultValue: -1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'days', sortOrder: 90 },
  { key: 'max_call_recordings',       type: 'limit', label: 'Max Call Recordings',     group: 'calls', description: 'Lifetime cap on the number of stored call recordings for the workspace. Subject set: rows in public.call_recordings joined to call_sessions where workspace_id = $1. Live derived count(*). Enforced at recording-start time by server/services/callCenter/recordingControl.ts#startCallCenterRecording before invoking the provider. Deleting a recording frees capacity (occupancy semantics). -1 = unlimited.', defaultValue: -1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 100 },
  { key: 'max_call_recording_storage_mb', type: 'limit', label: 'Recording Storage', group: 'calls', description: 'Lifetime cap on aggregate stored size (MiB) of call recordings for the workspace. Source: SUM(call_recordings.size_bytes) joined to call_sessions where workspace_id = $1, converted to MiB. Enforced at recording-start time by server/services/callCenter/recordingControl.ts#startCallCenterRecording before invoking the provider. Deleting a recording frees capacity. -1 = unlimited.', defaultValue: -1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'mb', sortOrder: 110 },
  { key: 'max_call_widget_domains', type: 'limit', label: 'Max Call Widget Domains', group: 'calls', description: 'How many sites the call widget runs on, the website the account registered at signup included (owner, 2026-11-28). The call widget runs only on the registered website and the call center\'s own list (Call Center → Install → Allowed domains); a save that would add a domain past this number is refused, a stored list is never cut. -1 = unlimited.', defaultValue: 1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 120 },
  { key: 'included_ai_allowance_irr', type: 'limit', label: 'AI Allowance / Month', group: 'ai', description: 'Monetary AI allowance granted to the workspace at the start of every billing cycle by the AI Usage Billing domain. Granted exactly once per (workspace, cycle) as a PLAN_ALLOWANCE balance lot that expires at cycle end; unused allowance never rolls over and never becomes purchased credit. Consumption is the customer charge computed from actual provider usage (see docs/AI_BILLING_ARCHITECTURE.md). Enforcement only applies in ENFORCED billing mode; in METER_ONLY usage is measured but never denied. 0 = no allowance; -1 is refused (an amount of money is never unlimited).', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 160 },

  // ─── SEO / Website Audit (server/services/seo/limits.ts is the actual
  // enforcement point — resolveSeoLimits() already reads these exact key
  // names from billing_plans.limits via getWorkspacePlanInfo; registering
  // them here only makes them visible/editable in the admin Plans editor,
  // it does not change any runtime behavior). Only the values worth
  // differentiating per plan are exposed; per-fetch tuning knobs
  // (seo_request_timeout_ms, byte caps, crawl delay/concurrency) stay as
  // fixed fallbacks in limits.ts. ───
  { key: 'seo_max_pages_per_crawl',     type: 'limit', label: 'SEO — Max pages per audit',        group: 'seo', description: 'Maximum number of pages the SEO crawler will visit in a single audit run.', defaultValue: 100, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 10 },
  { key: 'seo_max_depth',               type: 'limit', label: 'SEO — Max crawl depth',            group: 'seo', description: 'Maximum link depth (clicks from the homepage) the SEO crawler will follow in a single audit run.', defaultValue: 3, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 20 },
  { key: 'seo_workspace_concurrent_jobs', type: 'limit', label: 'SEO — Concurrent audits',        group: 'seo', description: 'Maximum number of SEO audits that may be queued or running at once for the whole workspace, across all its registered websites.', defaultValue: 1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 30 },
  { key: 'seo_crawl_frequency_hours',   type: 'limit', label: 'SEO — Re-audit cooldown (hours)',  group: 'seo', description: 'Minimum number of hours that must pass since a website\'s last audit before another one may be started for it.', defaultValue: 24, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'hours', sortOrder: 40 },

  // ─── SEO Backlinks (server/services/seo/backlinksLimits.ts is the actual
  // enforcement point, mirroring server/services/seo/limits.ts exactly).
  // A vendor call costs the platform real money (see
  // server/services/seo/backlinks/), so 0 on Free is a deliberate default —
  // this module is opt-in per plan, unlike the always-on 'seo' crawl module. ───
  { key: 'seo_backlinks', type: 'module', label: 'SEO — Backlink Analysis', group: 'modules', description: 'Fetch and browse the backlink profile of a website registered in the workspace, via a platform-configured backlinks data provider.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 131 },
  { key: 'seo_backlinks_max_per_scan',            type: 'limit', label: 'SEO — Max backlinks per scan',       group: 'seo', description: 'Maximum number of backlink rows fetched and stored in a single backlink scan.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 50 },
  { key: 'seo_backlinks_workspace_concurrent_scans', type: 'limit', label: 'SEO — Concurrent backlink scans', group: 'seo', description: 'Maximum number of backlink scans that may be queued or running at once for the whole workspace.', defaultValue: 1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 60 },
  { key: 'seo_backlinks_scan_frequency_hours',    type: 'limit', label: 'SEO — Backlink re-scan cooldown (hours)', group: 'seo', description: 'Minimum number of hours that must pass since a website\'s last backlink scan before another one may be started for it.', defaultValue: 168, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'hours', sortOrder: 70 },

  // ─── SEO Keyword Research (server/services/seo/keywordsLimits.ts).
  // Same "opt-in, 0 on Free" reasoning as Backlinks — a vendor lookup costs
  // the platform real money. ───
  { key: 'seo_keywords', type: 'module', label: 'SEO — Keyword Research', group: 'modules', description: 'Look up search volume, CPC and competition for a list of seed keywords, via a platform-configured keyword data provider.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 132 },
  { key: 'seo_keywords_max_per_lookup',              type: 'limit', label: 'SEO — Max keywords per lookup',      group: 'seo', description: 'Maximum number of seed keywords accepted in a single keyword research lookup.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 80 },
  { key: 'seo_keywords_workspace_concurrent_runs',   type: 'limit', label: 'SEO — Concurrent keyword lookups',   group: 'seo', description: 'Maximum number of keyword research lookups that may be queued or running at once for the whole workspace.', defaultValue: 1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 90 },
  { key: 'seo_keywords_lookup_frequency_hours',      type: 'limit', label: 'SEO — Keyword lookup cooldown (hours)', group: 'seo', description: 'Minimum number of hours that must pass since a website\'s last keyword research lookup before another one may be started for it.', defaultValue: 24, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'hours', sortOrder: 100 },

  // ─── SEO Rank Tracking (server/services/seo/rankTrackingLimits.ts).
  // Same "opt-in, 0 on Free" reasoning — every recurring check costs the
  // platform real money via server/services/seo/rankTrackingTicker.ts. ───
  { key: 'seo_rank_tracking', type: 'module', label: 'SEO — Rank Tracking', group: 'modules', description: 'Track a watchlist of keywords and periodically record their Google ranking position for a website registered in the workspace.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 133 },
  { key: 'seo_rank_tracking_max_keywords',           type: 'limit', label: 'SEO — Max tracked keywords per site', group: 'seo', description: 'Maximum number of keywords a single website may have on its rank-tracking watchlist at once.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 110 },
  { key: 'seo_rank_tracking_check_frequency_hours',  type: 'limit', label: 'SEO — Rank re-check interval (hours)', group: 'seo', description: 'How often (in hours) each tracked keyword\'s position is re-checked. 24 = daily, 168 = weekly.', defaultValue: 168, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'hours', sortOrder: 120 },

  // ─── SEO Performance Auditing (server/services/seo/performanceLimits.ts).
  // Same "opt-in, 0 on Free" reasoning — each audited page costs the
  // platform a real PageSpeed Insights API call. ───
  { key: 'seo_performance', type: 'module', label: 'SEO — Performance Auditing', group: 'modules', description: 'Fetch Core Web Vitals and Lighthouse category scores for a website\'s pages, via a platform-configured performance data provider.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 134 },
  { key: 'seo_performance_max_pages_per_audit',      type: 'limit', label: 'SEO — Max pages per performance audit', group: 'seo', description: 'Maximum number of pages audited for Core Web Vitals in a single performance audit run.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 130 },
  { key: 'seo_performance_audit_frequency_hours',    type: 'limit', label: 'SEO — Performance re-audit cooldown (hours)', group: 'seo', description: 'Minimum number of hours that must pass since a crawl\'s last performance audit before another one may be started for it.', defaultValue: 168, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'hours', sortOrder: 140 },

  // ─── SEO GSC Insights (server/services/seo/gsc). Unlike the other four
  // SEO modules there is no platform-level vendor credential — each
  // workspace authorizes its OWN Google account via OAuth, so the only
  // platform-configurable knobs are how many properties may be linked and
  // how often cached Search Console data may be refreshed. ───
  { key: 'seo_gsc_insights', type: 'module', label: 'SEO — GSC Insights', group: 'modules', description: 'Connect a Google Search Console property and browse its search performance data (clicks, impressions, CTR, position) directly inside the workspace.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 135 },
  { key: 'seo_gsc_max_properties',      type: 'limit', label: 'SEO — Max connected GSC properties', group: 'seo', description: 'Maximum number of Google Search Console properties a workspace may link at once.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 150 },
  { key: 'seo_gsc_sync_frequency_hours', type: 'limit', label: 'SEO — GSC data refresh cooldown (hours)', group: 'seo', description: 'Minimum number of hours between refreshes of cached Search Console data for a linked property.', defaultValue: 6, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'hours', sortOrder: 160 },

  // ─── SEO Site Explorer (server/services/seo/siteExplorerService.ts).
  // Deliberately separate from seo_backlinks/seo_keywords: those analyze a
  // website THIS workspace registered, Site Explorer looks up ANY domain
  // (including competitors') on demand — a materially different cost/abuse
  // profile, so it gets its own module flag and its own limits rather than
  // reusing the registered-site ones. ───
  { key: 'seo_site_explorer', type: 'module', label: 'SEO — Site Explorer', group: 'modules', description: 'Look up the backlink profile and organic keywords of any domain — including competitors — without registering it as a workspace website.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 136 },
  { key: 'seo_explorer_max_backlinks_per_scan',      type: 'limit', label: 'SEO — Max backlinks per Explorer scan', group: 'seo', description: 'Maximum number of backlink rows fetched and stored in a single Site Explorer backlink lookup.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 170 },
  { key: 'seo_explorer_max_keywords_per_scan',       type: 'limit', label: 'SEO — Max keywords per Explorer scan', group: 'seo', description: 'Maximum number of organic-keyword rows fetched and stored in a single Site Explorer keyword lookup.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 180 },
  { key: 'seo_explorer_workspace_concurrent_scans',  type: 'limit', label: 'SEO — Concurrent Explorer lookups', group: 'seo', description: 'Maximum number of Site Explorer lookups (backlinks + keywords combined) that may be queued or running at once for the whole workspace.', defaultValue: 1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 190 },
  { key: 'seo_explorer_scan_frequency_hours',        type: 'limit', label: 'SEO — Explorer re-lookup cooldown (hours)', group: 'seo', description: 'Minimum number of hours that must pass since the same domain\'s last Site Explorer lookup of a given kind before another one may be started for it.', defaultValue: 168, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'hours', sortOrder: 200 },

  // ─── SEO Web Analytics (server/services/webAnalytics). Reads the SAME
  // visitor_sessions/visitor_page_views data already collected by the chat
  // widget's tracking snippet (gated by the existing `visitor_tracking`
  // module) — this module only gates the REPORTING UI and the two things
  // that add real new data: custom event tracking and saved funnels. ───
  { key: 'web_analytics', type: 'module', label: 'SEO — Web Analytics', group: 'modules', description: 'Traffic, audience and behavior reporting (sources, pages, geography, devices, custom events and funnels) built on the workspace\'s visitor-tracking data.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 137 },
  { key: 'web_analytics_max_funnels', type: 'limit', label: 'SEO — Max saved funnels', group: 'seo', description: 'Maximum number of saved Web Analytics funnels a workspace may define.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 210 },

  // Email Inbox (src/pages/app/email/) — gates the dedicated Gmail/Yahoo
  // mailbox UI/route, same shape as the web_analytics module above. Separate
  // from the `gmail`/`email` CHANNEL keys: this module gates the feature
  // existing at all, the channel key gates connecting a specific provider.
  { key: 'email_inbox', type: 'module', label: 'Email Inbox', group: 'modules', description: 'A dedicated, real email client inside the platform (Gmail and Yahoo Mail) — separate from the unified chat Inbox.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 138 },

  // Bot Analytics (Phase 5) — a log-file analyzer, not a JS beacon: most
  // search/AI crawlers never execute the widget's JS, so there is no
  // existing pipeline to reuse. The workspace uploads its own server/CDN
  // access log; this module gates both the reporting UI and log uploads. ───
  { key: 'bot_analytics', type: 'module', label: 'SEO — Bot Analytics', group: 'modules', description: 'Upload web-server/CDN access logs to see which search-engine and AI/LLM crawlers (Googlebot, GPTBot, ClaudeBot, PerplexityBot, ...) visited the site, and which pages they hit.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 138 },
  { key: 'bot_analytics_max_log_lines', type: 'limit', label: 'SEO — Max log lines per import', group: 'seo', description: 'Maximum number of lines from one uploaded access log a workspace may process per import.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 211 },

  // Brand Radar (Phase 6) — reuses the workspace's existing AI provider
  // (billed through the existing AI credit/wallet system, not a new billing
  // path), the existing rank-tracking provider (called directly, not through
  // seo_tracked_keywords, so it never competes with the Rank Tracker quota),
  // and the existing GSC connection. No new vendor. ───
  { key: 'brand_radar', type: 'module', label: 'SEO — Brand Radar', group: 'modules', description: 'Tracks brand visibility across AI assistants (does ChatGPT mention you?), organic search rankings, and real Search Console demand for your brand name vs. tracked competitors.', defaultValue: false, planConfigurable: true, workspaceOverridable: true, userVisible: true, sortOrder: 139 },
  { key: 'brand_radar_max_topics', type: 'limit', label: 'SEO — Max Brand Radar AI topics', group: 'seo', description: 'Maximum number of tracked AI-visibility topics/prompts a workspace may define.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 212 },
  { key: 'brand_radar_max_competitors', type: 'limit', label: 'SEO — Max Brand Radar competitors', group: 'seo', description: 'Maximum number of competitor brand names a workspace may track in Brand Radar.', defaultValue: 0, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'count', sortOrder: 213 },
  { key: 'brand_radar_check_frequency_hours', type: 'limit', label: 'SEO — Brand Radar check frequency (hours)', group: 'seo', description: 'Minimum hours a workspace must wait between triggering a full Brand Radar check run (bounds AI-credit and rank-tracking-provider spend).', defaultValue: -1, planConfigurable: true, workspaceOverridable: true, userVisible: true, unit: 'hours', sortOrder: 214 },
];


// ─── Helpers ───

const BY_KEY: Map<string, CapabilityDefinition> = new Map(
  CAPABILITY_REGISTRY.map((c) => [c.key, c]),
);

export function getCapability(key: string): CapabilityDefinition | undefined {
  return BY_KEY.get(key);
}

export function listCapabilities(filter?: { type?: CapabilityType; group?: string }): CapabilityDefinition[] {
  return CAPABILITY_REGISTRY.filter((c) =>
    (!filter?.type || c.type === filter.type) &&
    (!filter?.group || c.group === filter.group),
  );
}

/**
 * Subset of registry limit keys that have a working usage resolver in
 * `server/services/billing/usageResolvers.ts`. Listed here (rather than
 * imported) to avoid pulling backend-only resolver code into this module.
 * Keep in sync with the `RESOLVERS` map there.
 */
export const USAGE_BACKED_LIMIT_KEYS: readonly string[] = [
  'max_conversations',
  'max_visitors',
  'storage_mb',
  'ai_kb_jobs_per_month',
  'max_contacts',
  'max_agents',
  'max_kb_articles',
  'max_concurrent_calls',
  'max_call_minutes_per_month',
  'max_call_recordings',
  'max_call_recording_storage_mb',
];

/**
 * Additive normalizer used when CREATING a new plan. Ensures resolver-ready
 * limit keys are present so future `requireLimit(...)` enforcement does not
 * fail-closed on the new plan.
 *
 * Rules:
 *   - Never overwrites a value the caller supplied.
 *   - Only fills missing keys with the registry `defaultValue`.
 *   - Only touches keys in `USAGE_BACKED_LIMIT_KEYS`; legacy/unknown keys
 *     are passed through untouched.
 *
 * Returns a new object — does not mutate the input.
 */
export function normalizePlanLimitsForCreate(
  limits: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(limits || {}) };
  for (const key of USAGE_BACKED_LIMIT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(out, key)) continue;
    const def = BY_KEY.get(key);
    if (def && typeof def.defaultValue === 'number') {
      out[key] = def.defaultValue;
    }
  }
  return out;
}

/**
 * Validate a plan payload's `entitlements` + `limits` against
 * the registry. Returns issues; never throws.
 *
 * Backward-compatible: unknown keys are reported as warnings,
 * not errors — they remain accepted by the existing CRUD API.
 */
export interface PlanValidationIssue {
  level: 'error' | 'warning';
  key: string;
  /** Stable reason, for clients that show the issue in the admin's language. */
  code:
    | 'unknown_entitlement'
    | 'entitlement_not_boolean'
    | 'limit_in_entitlements'
    | 'unknown_limit'
    | 'limit_not_number'
    | 'credit_not_unlimited'
    | 'not_a_limit';
  message: string;
}

/**
 * Legacy plan keys that predate the capability registry. They are still
 * stored on plan rows (external billing/reporting may read them) but no
 * code path resolves them through the registry, so they must NOT be
 * reported as drift every time an admin saves a plan.
 */
export const LEGACY_PLAN_KEYS = new Set<string>([
  // entitlements
  'advanced_analytics',
  'ai_enabled',
  // limits
  'ai_kb_max_articles',
  'ai_kb_max_chars',
  'ai_kb_monthly_credits',
  'ai_requests_monthly',
  'conversations_monthly',
  'kb_articles',
  'team_members',
  'contacts',
  'agents',
  'ai_credits',
  'conversations',
  'file_storage_mb',
]);

export function validatePlanPayload(payload: {
  entitlements?: Record<string, unknown>;
  limits?: Record<string, unknown>;
}): { valid: boolean; issues: PlanValidationIssue[] } {
  const issues: PlanValidationIssue[] = [];
  const ent = payload.entitlements || {};
  const lim = payload.limits || {};


  for (const [key, value] of Object.entries(ent)) {
    const def = BY_KEY.get(key);
    const legacy = LEGACY_PLAN_KEYS.has(key);
    if (!def) {
      if (!legacy) {
        issues.push({ level: 'warning', key, code: 'unknown_entitlement', message: `Unknown entitlement key '${key}' (not in registry)` });
      }
      if (typeof value !== 'boolean') {
        issues.push({ level: 'error', key, code: 'entitlement_not_boolean', message: `Entitlement '${key}' must be boolean` });
      }
      continue;
    }
    if (def.type === 'limit' && !legacy) {
      issues.push({ level: 'warning', key, code: 'limit_in_entitlements', message: `Key '${key}' is a limit; expected in 'limits' not 'entitlements'` });
    }
    if (typeof value !== 'boolean') {
      issues.push({ level: 'error', key, code: 'entitlement_not_boolean', message: `Entitlement '${key}' must be boolean` });
    }
  }

  for (const [key, value] of Object.entries(lim)) {
    const def = BY_KEY.get(key);
    const legacy = LEGACY_PLAN_KEYS.has(key);
    if (!def) {
      if (!legacy) {
        issues.push({ level: 'warning', key, code: 'unknown_limit', message: `Unknown limit key '${key}' (not in registry)` });
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push({ level: 'error', key, code: 'limit_not_number', message: `Limit '${key}' must be a finite number (use -1 for unlimited)` });
      }
      continue;
    }
    if (def.type !== 'limit' && !legacy) {
      issues.push({ level: 'warning', key, code: 'not_a_limit', message: `Key '${key}' is not a 'limit' in registry (type=${def.type})` });
    }

    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push({ level: 'error', key, code: 'limit_not_number', message: `Limit '${key}' must be a finite number (use -1 for unlimited)` });
    } else if (key === AI_CREDIT_LIMIT_KEY && value < 0) {
      issues.push({ level: 'error', key, code: 'credit_not_unlimited', message: AI_CREDIT_NOT_UNLIMITED });
    }
  }

  return { valid: !issues.some((i) => i.level === 'error'), issues };
}

/**
 * Compare a set of plan rows against the registry — surfaces
 * keys present in DB but unknown to registry (drift/legacy)
 * and registry keys missing from every plan (gaps).
 */
export function diagnoseAgainstPlans(plans: Array<{
  id: string; slug: string; entitlements?: Record<string, unknown> | null; limits?: Record<string, unknown> | null;
}>): {
  unknownKeysInDb: Array<{ planSlug: string; key: string; bucket: 'entitlements' | 'limits' }>;
  registryKeysMissingEverywhere: string[];
  invalidLimitValues: Array<{ planSlug: string; key: string; value: unknown }>;
} {
  const unknownKeysInDb: Array<{ planSlug: string; key: string; bucket: 'entitlements' | 'limits' }> = [];
  const invalidLimitValues: Array<{ planSlug: string; key: string; value: unknown }> = [];
  const seenKeys = new Set<string>();

  for (const p of plans) {
    for (const k of Object.keys(p.entitlements || {})) {
      seenKeys.add(k);
      if (!BY_KEY.has(k)) unknownKeysInDb.push({ planSlug: p.slug, key: k, bucket: 'entitlements' });
    }
    for (const [k, v] of Object.entries(p.limits || {})) {
      seenKeys.add(k);
      if (!BY_KEY.has(k)) unknownKeysInDb.push({ planSlug: p.slug, key: k, bucket: 'limits' });
      if (typeof v !== 'number' || !Number.isFinite(v)) invalidLimitValues.push({ planSlug: p.slug, key: k, value: v });
    }
  }

  const registryKeysMissingEverywhere = CAPABILITY_REGISTRY
    .filter((c) => c.planConfigurable && !seenKeys.has(c.key))
    .map((c) => c.key);

  return { unknownKeysInDb, registryKeysMissingEverywhere, invalidLimitValues };
}