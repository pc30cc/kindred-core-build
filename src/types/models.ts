// Core data models
import type { PanelHomeCard } from '../../shared/widgetHomeCards';

export interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  preferred_locale: string | null;
  company_name: string | null;
  website_domain: string | null;
  main_goal: string | null;
  ai_mode: string | null;
  signup_locale: string | null;
  signup_ip: string | null;
  created_at: string;
  updated_at: string;
}

export interface Account {
  id: string;
  name: string;
  slug: string;
  owner_id: string;
  created_at: string;
  updated_at: string;
}

export interface AccountMember {
  id: string;
  account_id: string;
  user_id: string;
  role: 'owner' | 'admin' | 'member';
  created_at: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  owner_id: string;
  account_id: string | null;
  /** The site it serves, from its domains (GET /api/workspaces). */
  website_domain?: string | null;
  default_locale: string;
  panel_locale: string;
  widget_locale: string;
  created_at: string;
  updated_at: string;
  /** Its logo (workspace_branding), as GET /api/workspaces resolves it; null without one. */
  logo_url?: string | null;
}

export interface WorkspaceMember {
  id: string;
  workspace_id: string;
  user_id: string;
  role: 'owner' | 'admin' | 'agent' | 'viewer';
  created_at: string;
}

export interface WorkspaceDomain {
  id: string;
  workspace_id: string;
  domain: string;
  verified: boolean;
  is_primary: boolean;
  created_at: string;
}

export interface WorkspaceBranding {
  id: string;
  workspace_id: string;
  platform_name: string;
  short_name: string;
  logo_url: string | null;
  favicon_url: string | null;
  primary_color: string;
  accent_color: string;
  support_email: string | null;
  sender_name: string | null;
  meta_title: string | null;
  meta_description: string | null;
  social_image_url: string | null;
  footer_text: string | null;
  legal_name: string | null;
  /**
   * DEPRECATED platform-identity copies. These are per-workspace columns that
   * shadow values the platform already owns, and every one of them has drifted
   * at least once. Read the platform's answer from `GET /api/platform/origins`
   * instead: canonical/app/public/api from `platform_domains`, widget URLs from
   * `widget_platform_settings`. Kept on the type only because the columns still
   * exist and admin tooling still lists them.
   */
  canonical_base_url: string | null;
  panel_base_url: string | null;
  widget_base_url: string | null;
  widget_public_base_url: string | null;
  widget_loader_base_url: string | null;
  widget_api_base_url: string | null;
  asset_base_url: string | null;
}

export interface Contact {
  id: string;
  workspace_id: string;
  email: string | null;
  name: string | null;
  phone: string | null;
  /**
   * READ-ONLY on the client. Derived server-side from
   * `contacts.avatar_storage_key` for whichever storage provider is primary
   * (a legacy stored value may still be returned during rollout). It is not
   * accepted by the create / bulk / update endpoints: a contact avatar
   * WebYar keeps enters through an ingest path, never as a typed URL.
   */
  readonly avatar_url: string | null;
  notes: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  /** Stable anonymous display code — see src/lib/contact-display.ts. */
  visitor_code?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Conversation {
  id: string;
  workspace_id: string;
  contact_id: string | null;
  visitor_session_id: string | null;
  subject: string | null;
  status: 'open' | 'pending' | 'resolved' | 'closed';
  assigned_to: string | null;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  tags: string[];
  /** Channel routing + AI state, written concurrently server-side. */
  metadata?: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface ConversationMessage {
  id: string;
  conversation_id: string;
  // Mirrors the DB enum public.sender_type. 'ai' = AI auto-reply,
  // distinct from 'agent' (human operator) and 'bot' (legacy generic bot).
  sender_type: 'agent' | 'contact' | 'system' | 'bot' | 'ai';
  sender_id: string | null;
  body: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface VisitorSession {
  id: string;
  workspace_id: string;
  visitor_id: string;
  current_page: string | null;
  referrer: string | null;
  browser: string | null;
  device: string | null;
  os: string | null;
  country: string | null;
  city: string | null;
  ip_hash: string | null;
  started_at: string;
  last_seen_at: string;
}

export interface VisitorPresence {
  id: string;
  workspace_id: string;
  visitor_session_id: string;
  status: 'online' | 'idle' | 'offline';
  current_page: string | null;
  updated_at: string;
}

export interface WidgetSettings {
  id: string;
  workspace_id: string;
  enabled: boolean;
  /** `#RRGGBB`, or null: "Brand colour" (shared/widgetColor.ts). */
  primary_color: string | null;
  launcher_text: string | null;
  welcome_message: string | null;
  /** Reply-time note under the workspace name in the widget header. */
  reply_time_text: string | null;
  /** Widget header display name; empty => workspace name. */
  brand_name: string | null;
  /** Optional widget panel shadow tint; empty => template default. */
  shadow_color: string | null;

  logo_url: string | null;
  placeholder_text: string | null;
  position: 'bottom-right' | 'bottom-left';

  /**
   * The chat widget template the workspace chose (migration 275); null = the
   * Super Admin's default. Worn only while enabled in the catalog
   * (GET /api/widget-settings/:workspaceId/templates says what visitors get).
   */
  widget_template_id?: string | null;
  /** The template options (shared/chatTemplateCatalog.ts); {} = the defaults. */
  widget_template_options?: Record<string, unknown>;

  // Launcher (FAB). `fab_image_url` is READ-ONLY on the client: it is derived
  // server-side from `widget_settings.fab_image_storage_key` for whichever
  // storage provider is primary, and is not writable through the settings
  // PATCH — the image is changed via POST/DELETE
  // /api/widget-settings/:workspaceId/fab-image.
  fab_label?: string | null;
  fab_scale?: number;
  fab_icon?: string | null;
  fab_help_icon?: string | null;
  fab_shape?: string | null;
  fab_icon_color?: string | null;
  fab_text_color?: string | null;
  fab_chat_label?: string | null;
  fab_help_label?: string | null;
  fab_animation?: boolean;
  readonly fab_image_url?: string | null;

  show_logo?: boolean;
  show_team_avatars?: boolean;
  show_powered_by?: boolean;
  attachments_enabled?: boolean;
  voice_notes_enabled?: boolean;
  emoji_enabled?: boolean;
  smart_engagement_enabled?: boolean;
  store_raw_ip?: boolean;
  // Visitor privacy (migration 281; absent before it).
  tracking_requires_consent?: boolean;
  tracking_keep_query?: boolean;
  visitor_data_retention_days?: number | null;
  assignment_mode?: 'auto' | 'round_robin' | 'manual';
  // Chat routing (migration 278): returning visitors to their previous
  // operator, the default maximum of open chats per operator, and the
  // first-response timeout in minutes (0 = off).
  last_agent_routing_enabled?: boolean;
  last_agent_window_days?: number;
  default_max_concurrent_chats?: number;
  first_response_timeout_minutes?: number;
  // The inactivity close (migration 284; absent before it): hours (1–48) a
  // conversation of any chat channel (the widget, Telegram, Bale, WhatsApp,
  // Instagram, X, platform support; since 286) may go without an exchange
  // before the system closes it; null = the platform's default
  // (shared/inactivityClose.ts). It lives with the widget's settings because
  // routing reads them for every channel.
  inactivity_close_hours?: number | null;
  /** Email a visitor who left when the team replies (migration 310; absent before it: on). */
  visitor_reply_email?: boolean;
  /** The home screen's cards (shared/widgetHomeCards.ts; migration 460, absent before it). */
  home_cards?: PanelHomeCard[];
  /** Show an estimate made of the team's own first replies while `reply_time_text` is null (migration 460). */
  reply_time_estimate_enabled?: boolean;
  /** The https page a "book a time" topic opens; null = it starts a conversation (migration 461c, absent before it). */
  booking_url?: string | null;
  /** Shopping in the chat (shared/widgetShop.ts; migration 463, absent before it): product cards, the cart on them, coupons. */
  shop_cards_enabled?: boolean;
  shop_cart_enabled?: boolean;
  shop_coupons_enabled?: boolean;
  /** Visitor tickets (shared/visitorTickets.ts; migration 464, absent before it): how they are offered, what the form asks. */
  ticket_mode?: import('../../shared/visitorTickets').TicketMode;
  ticket_form?: Record<string, unknown>;
  /** What a visitor can do with their chat (shared/widgetControls.ts; migration 465, absent before it): the menu, a window of its own, "End chat", printing it, the two mails, the rating's look. */
  chat_menu_enabled?: boolean;
  chat_window_enabled?: boolean;
  end_chat_enabled?: boolean;
  chat_export_enabled?: boolean;
  transcript_email_enabled?: boolean;
  rating_reminder_enabled?: boolean;
  rating_style?: 'auto' | 'stars' | 'faces' | 'numbers';
  /** The call center's calls and callback inside the chat, and a screen shown in a live call (shared/callScreenShare.ts; migration 466, absent before it). */
  call_actions_enabled?: boolean;
  call_screen_share_enabled?: boolean;
  allowed_domains: string[];
  allow_subdomains: boolean;
  chat_enabled: boolean;
  kb_enabled: boolean;
  visitor_tracking_enabled: boolean;
  locale: string;
  /** 'auto' (the visitor's browser, among the platform's languages, else `locale`) or one language. */
  widget_language?: string | null;
  /** The visitor languages offered while `widget_language` is 'auto'; null = all of the platform's (migration 461). */
  widget_languages?: string[] | null;
  debug_mode: boolean;
  // Phase 8 — Availability
  live_chat_enabled: boolean;
  offline_mode: 'hide_widget' | 'show_offline_message' | 'capture_message';
  offline_message: string | null;
  offline_message_localized: Record<string, string> | null;
  availability_labels: Record<string, { online?: string; offline?: string }> | null;
  business_hours: BusinessHoursConfig | null;
}

export interface BusinessHoursConfig {
  enabled: boolean;
  timezone: string;
  weekly: Partial<Record<'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat', Array<{ from: string; to: string }>>>;
  overrides?: Array<{ date: string; closed?: boolean; intervals?: Array<{ from: string; to: string }>; label?: string }>;
}

export interface KnowledgeBaseArticle {
  id: string;
  workspace_id: string;
  category_id: string | null;
  slug: string;
  locale: string;
  title: string;
  content: string;
  excerpt: string | null;
  status: 'draft' | 'published' | 'archived';
  order: number;
  /**
   * KB unification — Phase 2 visibility flags.
   * - visible_in_widget: include this article in the public help-center / widget.
   * - used_by_ai: allow the AI Agent to use this article as a retrieval source.
   * Both default to true server-side so existing articles keep their behavior.
   */
  visible_in_widget: boolean;
  used_by_ai: boolean;
  /**
   * The member shown as the article's author in the widget (migration 276;
   * absent on a database before it). null: no author shown.
   */
  author_user_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeBaseCategory {
  id: string;
  workspace_id: string;
  slug: string;
  locale: string;
  name: string;
  description: string | null;
  icon: string | null;
  order: number;
  created_at: string;
}

export interface ProviderConfig {
  id: string;
  workspace_id: string;
  provider_type: string; // 'auth' | 'email' | 'ai' | 'storage' | 'search' | 'notification' | 'cache'
  provider_name: string;
  config: Record<string, unknown>; // encrypted at rest
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Translation {
  id: string;
  workspace_id: string | null;
  locale: string;
  namespace: string;
  key: string;
  value: string;
}

export interface AuditLog {
  id: string;
  workspace_id: string;
  user_id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  ip_address: string | null;
  created_at: string;
}

export interface FeatureFlag {
  id: string;
  workspace_id: string | null;
  key: string;
  enabled: boolean;
  description: string | null;
}

export interface EmailTemplate {
  id: string;
  workspace_id: string;
  slug: string;
  locale: string;
  subject: string;
  html_body: string;
  text_body: string | null;
}
