/**
 * What a Super Admin's request changes, in words: the page it belongs to (a
 * key of ADMIN_NAV, src/components/layout/adminNav.ts) and what it does to
 * which thing. The server names the rows of the change trail with it
 * (server/services/adminTrail.ts), the Audit log page shows them
 * (src/lib/adminTrailWords.ts, i18n `adminPages.auditSupport.audit.trail`).
 *
 * A new route behind requirePlatformAdmin that writes gets a line here, or in
 * NOT_A_CHANGE when it changes nothing (a test, a preview, a comparison);
 * src/test/admin/adminTrailRoutes.test.ts fails until it does. One left out
 * still leaves its row, under "other".
 */

/** 'METHOD route' -> page, thing, what happened. */
const LINES = `
POST /api/admin/send-reset-link | users | reset_link sent
POST /api/admin/change-password | users | user password_set
POST /api/admin/block-user | users | user changed
POST /api/admin/impersonate | users | user login_as
DELETE /api/admin/users/:userId/avatar | users | user_photo removed
PATCH /api/admin/users/:userId/profile | users | user_profile changed
POST /api/admin/users/:userId/email-verification | users | user_email changed
PUT /api/admin/users/:userId/phone | users | user_phone changed
DELETE /api/admin/users/:userId/phone | users | user_phone removed
POST /api/admin/users/:userId/phone-verification/resend | users | user_phone sent
POST /api/admin/users/:userId/phone-verification/manual-verify | users | user_phone verified
POST /api/admin/management/users/:userId/roles | users | user_role granted
DELETE /api/admin/management/users/:userId/roles/:role | users | user_role revoked
DELETE /api/admin/management/users/:userId | users | user deletion_requested
POST /api/admin/management/users/:userId/deletion-retry | users | user deletion_requested
DELETE /api/admin/management/workspaces/:workspaceId | workspaces | workspace deletion_requested
POST /api/admin/management/workspaces/:workspaceId/deletion-retry | workspaces | workspace deletion_requested
POST /api/admin/management/email-templates | branding | email_template added
PUT /api/admin/management/email-templates/:id | branding | email_template changed
DELETE /api/admin/management/email-templates/:id | branding | email_template removed
PUT /api/admin/management/platform-settings | branding | platform_settings changed
PUT /api/admin/management/platform-domains | branding | platform_domains changed
PUT /api/admin/management/platform-branding | branding | branding changed
PUT /api/admin/management/platform-branding-localized | branding | branding changed
POST /api/admin/management/platform-branding/assets/:variant | branding | brand_file changed
DELETE /api/admin/management/platform-branding/assets/:variant | branding | brand_file removed
PUT /api/admin/management/panel-theme | panelTheme | panel_theme changed
PATCH /api/admin/management/feature-flags/:id | featureFlags | feature_flag changed
PATCH /api/admin/management/domains/:id | domains | workspace_domain changed
PUT /api/admin/management/runtime-config/:key | providers | runtime_config changed
DELETE /api/admin/management/runtime-config/:key | providers | runtime_config removed
PUT /api/admin/providers/sms | providers | sms_provider changed
DELETE /api/admin/providers/sms | providers | sms_provider removed
PUT /api/admin/providers/storage/replication | providers | storage_mirroring changed
POST /api/admin/providers/storage/sync | providers | storage_sync started
PUT /api/admin/providers/storage/:providerName | providers | storage_provider changed
PATCH /api/admin/providers/storage/:providerName | providers | storage_provider changed
POST /api/admin/providers/storage/:providerName/primary | providers | storage_primary changed
DELETE /api/admin/providers/storage/:providerName | providers | storage_provider removed
DELETE /api/admin/providers/email/suppressions/:address | providers | email_suppression removed
PUT /api/admin/providers/email/:slot | providers | email_provider changed
DELETE /api/admin/providers/email/:slot | providers | email_provider removed
PUT /api/admin/providers/seo-backlinks | seoIntegrations | seo_provider changed
DELETE /api/admin/providers/seo-backlinks | seoIntegrations | seo_provider removed
PUT /api/admin/providers/seo-keywords | seoIntegrations | seo_provider changed
DELETE /api/admin/providers/seo-keywords | seoIntegrations | seo_provider removed
PUT /api/admin/providers/seo-rank-tracking | seoIntegrations | seo_provider changed
DELETE /api/admin/providers/seo-rank-tracking | seoIntegrations | seo_provider removed
PUT /api/admin/providers/seo-performance | seoIntegrations | seo_provider changed
DELETE /api/admin/providers/seo-performance | seoIntegrations | seo_provider removed
PUT /api/admin/ai/providers/:provider | providers | ai_provider changed
DELETE /api/admin/ai/providers/:provider/key | providers | ai_key removed
POST /api/admin/ai/providers/:provider/sync | providers | ai_models added
POST /api/admin/ai/models/import-suggestions | providers | ai_models added
PUT /api/admin/ai/models/:provider/:model | providers | ai_models changed
POST /api/admin/ai/models/:provider/:model/price | providers | ai_price changed
PUT /api/admin/ai/routing | providers | ai_routing changed
POST /api/admin/ai/health/clear | providers | ai_health reset
POST /api/admin/ai/import-legacy | providers | ai_key added
POST /api/admin/ai/legacy/remove-key | providers | ai_key removed
POST /api/admin/ai/profile/measure | providers | ai_profile changed
PUT /api/admin/ai/profile/public-prices | providers | ai_profile changed
PUT /api/realtime/admin/config | providers | realtime changed
POST /api/realtime/admin/nodes | providers | realtime_node added
PUT /api/realtime/admin/nodes/:id | providers | realtime_node changed
DELETE /api/realtime/admin/nodes/:id | providers | realtime_node removed
POST /api/realtime/admin/nodes/:id/drain | providers | realtime_node changed
PUT /api/realtime/admin/control | providers | realtime changed
POST /api/realtime/admin/control/failover/evaluate | providers | realtime_failover started
PUT /api/admin/billing/gateways | finance | gateway changed
PUT /api/admin/billing/providers/:providerName | finance | gateway_credentials changed
PUT /api/admin/billing/locks | finance | billing_locks changed
PUT /api/admin/simple-billing/settings | finance | billing_settings changed
PUT /api/admin/simple-billing/ai-packs | finance | ai_packs changed
POST /api/admin/simple-billing/accounts/:workspaceId/adjust | finance | balance changed
PUT /api/admin/simple-billing/card-transfer/settings | finance | card_transfer_settings changed
POST /api/admin/simple-billing/card-transfers/:id/approve | finance | card_transfer approved
POST /api/admin/simple-billing/card-transfers/:id/reject | finance | card_transfer rejected
POST /api/ai-billing/admin/pricing/rate-cards | finance | ai_price changed
POST /api/ai-billing/admin/pricing/exchange-rates | finance | exchange_rate changed
POST /api/ai-billing/admin/pricing/sell-policies | finance | ai_price changed
POST /api/ai-billing/admin/mode | finance | ai_billing_mode changed
POST /api/ai-billing/admin/workspaces/:workspaceId/credit | finance | ai_credit changed
POST /api/ai-billing/admin/runs/:runId/refund | finance | ai_credit changed
POST /api/ai-billing/admin/recovery/run | finance | ai_billing_recovery started
POST /api/plans/admin | plans | plan added
PUT /api/plans/admin/:planId | plans | plan changed
DELETE /api/plans/admin/:planId | plans | plan removed
POST /api/plans/admin/assign | plans | plan assigned
POST /api/plans/admin/revoke | plans | plan revoked
POST /api/plans/admin/overrides/module | plans | plan_override changed
POST /api/plans/admin/overrides/channel | plans | plan_override changed
POST /api/plans/admin/overrides/limit | plans | plan_override changed
DELETE /api/plans/admin/overrides/module/:id | plans | plan_override removed
DELETE /api/plans/admin/overrides/channel/:id | plans | plan_override removed
DELETE /api/plans/admin/overrides/limit/:id | plans | plan_override removed
POST /api/plans/admin/usage/adjust | plans | usage changed
POST /api/admin/database/restore | database | database restored
POST /api/admin/database/purge | database | database purged
POST /api/admin/database/migrate/run | database | database_copy started
PUT /api/admin/database/backups/settings | database | backup_settings changed
POST /api/admin/database/backups/run | database | backup started
DELETE /api/admin/database/backups/:id | database | backup removed
POST /api/admin/backup/commands | backup | backup started
PATCH /api/admin/retention/policies/:policyKey | retention | retention_policy changed
POST /api/admin/retention/policies/:policyKey/run | retention | retention_cleanup started
POST /api/admin/retention/run-all | retention | retention_cleanup started
POST /api/admin/retention/seo-storage/backfill | retention | retention_cleanup started
POST /api/admin/retention/partitions/ensure | retention | retention_cleanup started
POST /api/admin/security/events/:id/resolve | security | security_event changed
POST /api/admin/security/blocked-ips | security | blocked_ip added
DELETE /api/admin/security/blocked-ips/:id | security | blocked_ip removed
PUT /api/admin/verification/purposes/:purpose | verification | verification_rule changed
POST /api/admin/verification/purposes/:purpose/reset | verification | verification_rule reset
PUT /api/admin/mobile-app/settings | mobileApp | app_settings changed
POST /api/admin/mobile-app/checklist | mobileApp | app_checklist changed
PUT /api/admin/desktop-app/settings | desktopApp | app_settings changed
POST /api/admin/desktop-app/campaigns | desktopApp | app_message added
PUT /api/admin/desktop-app/campaigns/:id | desktopApp | app_message changed
DELETE /api/admin/desktop-app/campaigns/:id | desktopApp | app_message removed
POST /api/admin/desktop-app/broadcasts | desktopApp | app_message sent
DELETE /api/admin/desktop-app/broadcasts/:id | desktopApp | app_message removed
PUT /api/admin/macos-app/settings | macosApp | app_settings changed
POST /api/admin/mobile-app/app-review/seed | mobileApp | app_review changed
POST /api/admin/mobile-app/app-review/enabled | mobileApp | app_review changed
PUT /api/admin/notifications/settings | notifications | notification_settings changed
POST /api/admin/notifications/log/purge | notifications | notification_log purged
PATCH /api/admin/notification-email | notifications | notification_email changed
POST /api/admin/notification-email/announce | notifications | announcement sent
PUT /api/admin/platform-support/settings | coreSettings | platform_support changed
PUT /api/admin/widget-catalog | widgetSettings | widget_catalog changed
PUT /api/admin/visitor-languages | widgetSettings | visitor_languages changed
PUT /api/admin/visitor-languages/mail | widgetSettings | visitor_mail_languages changed
PUT /api/admin/widget-booking | widgetSettings | widget_booking changed
PATCH /api/widget-settings/platform/config | widgetSettings | widget_settings changed
PATCH /api/widget-settings/:workspaceId/debug | widgetSettings | widget_debug changed
PATCH /api/admin/advanced-routing | widgetSettings | chat_routing changed
PUT /api/admin/widget-bridge/settings | widgetBridge | bridge_settings changed
DELETE /api/admin/widget-bridge/settings | widgetBridge | bridge_settings removed
PUT /api/admin/widget-bridge/route | widgetBridge | bridge_settings changed
PUT /api/admin/widget-bridge/site-lists/:provider | widgetBridge | bridge_sites changed
PUT /api/admin/widget-bridge/directory/:key/message | widgetBridge | bridge_message changed
POST /api/admin/widget-bridge/directory/:key/send | widgetBridge | bridge_message sent
POST /api/admin/widget-bridge/contacts | widgetBridge | bridge_contact added
PATCH /api/admin/widget-bridge/contacts/:id | widgetBridge | bridge_contact changed
PUT /api/admin/widget-bridge/contacts/:id/ai-reply | widgetBridge | bridge_contact changed
DELETE /api/admin/widget-bridge/contacts/:id | widgetBridge | bridge_contact removed
POST /api/admin/widget-bridge/contacts/:id/messages | widgetBridge | bridge_message sent
POST /api/admin/widget-bridge/batches | widgetBridge | bridge_message sent
POST /api/admin/widget-bridge/batches/:id/continue | widgetBridge | bridge_message sent
DELETE /api/admin/widget-bridge/batches/:id | widgetBridge | bridge_message removed
PUT /api/admin/calls/control-plane | voiceVideo | call_settings changed
PUT /api/admin/calls/rtc-endpoints | voiceVideo | call_network changed
PUT /api/admin/calls/agora | voiceVideo | call_provider changed
PUT /api/admin/calls/livekit | voiceVideo | call_provider changed
PUT /api/admin/calls/role-permissions | voiceVideo | role_permissions changed
POST /api/admin/calls/recordings/legal-hold/bulk | voiceVideo | recording_hold changed
POST /api/admin/calls/recordings/:id/legal-hold | voiceVideo | recording_hold changed
POST /api/admin/calls/recordings/:id/retention-override | voiceVideo | recording_retention changed
POST /api/admin/calls/recordings/:id/retention-restore | voiceVideo | recording_retention changed
POST /api/admin/calls/recordings/:id/retention-adopt | voiceVideo | recording_retention changed
PUT /api/call-center/admin/platform | callCenter | call_center changed
POST /api/call-center/admin/platform/ringback-audio | callCenter | ringback changed
PATCH /api/ai-agent/platform/settings | aiAgent | ai_agent changed
PUT /api/admin/map-geo/settings | mapGeo | map_settings changed
POST /api/admin/map-geo/maxmind/run-update | mapGeo | map_data started
POST /api/admin/map-geo/cache/purge | mapGeo | map_data purged
PATCH /api/plugins/admin/:pluginId | plugins | plugin changed
POST /api/plugins/admin/channels/jobs/retry | plugins | channel_jobs started
POST /api/plugins/admin/channels/integrations/:integrationId/disconnect | plugins | channel_connection removed
PATCH /api/admin/alerts/rules/:id | observability | alert_rule changed
POST /api/admin/alerts/evaluate | observability | alert_rule started
PUT /api/admin/alerts/webhook | observability | alert_webhook changed
PATCH /api/admin/auto-actions/definitions/:id | observability | auto_action changed
POST /api/admin/auto-actions/evaluate | observability | auto_action started
POST /api/admin/auto-actions/events/:id/override | observability | auto_action changed
PATCH /api/admin/reliability/slos/:id | observability | reliability_target changed
POST /api/admin/reliability/rollup | observability | reliability_target started
PATCH /api/admin/enforcement/rules/:id | observability | enforcement_rule changed
POST /api/admin/enforcement/flags | observability | enforcement_rule changed
POST /api/admin/enforcement/evaluate | observability | enforcement_rule started
POST /api/admin/enforcement/actions/:eventId/override | observability | enforcement_rule changed
`;

/** Sent with a writing method, but nothing on the platform changes. */
export const NOT_A_CHANGE: ReadonlySet<string> = new Set([
  'POST /api/admin/user-status',
  'POST /api/admin/management/email-templates/preview',
  'POST /api/admin/management/email-templates/test-send',
  'POST /api/admin/verification/templates/preview',
  'POST /api/admin/providers/sms/test',
  'POST /api/admin/providers/storage/:providerName/test',
  'POST /api/admin/providers/email/:slot/verify',
  'POST /api/admin/providers/email/:slot/test-send',
  'POST /api/admin/providers/seo-backlinks/test',
  'POST /api/admin/providers/seo-keywords/test',
  'POST /api/admin/providers/seo-rank-tracking/test',
  'POST /api/admin/providers/seo-performance/test',
  'POST /api/admin/ai/providers/:provider/test',
  'POST /api/admin/ai/models/:provider/:model/test',
  'POST /api/admin/ai/routing/test',
  'POST /api/admin/billing/providers/:providerName/test',
  'POST /api/admin/database/migrate/test',
  'POST /api/admin/database/migrate/compare',
  'POST /api/admin/database/backups/test',
  'POST /api/admin/notification-email/announce/test',
  'POST /api/admin/notifications/test',
  'POST /api/admin/notifications/test-ring',
  'POST /api/admin/widget/test-url',
  'POST /api/admin/widget-bridge/contacts/:id/check',
  'POST /api/admin/widget-bridge/previews',
  'DELETE /api/admin/widget-bridge/previews/:id',
  'POST /api/admin/calls/livekit/test',
  'POST /api/admin/calls/recordings/:id/playback-token',
  'POST /api/admin/map-geo/test-resolve',
  'POST /api/plans/admin/validate',
  'POST /api/ai/test',
  'POST /api/storage/test',
  'POST /api/cdn/test',
  'POST /api/realtime/admin/test',
  'POST /api/realtime/admin/preflight',
  'POST /api/realtime/admin/nodes/:id/test',
  'POST /api/realtime/admin/nodes/test-all',
  // Memory of this one server, read again on the next request.
  'POST /api/realtime/admin/refresh',
  'POST /api/call-center/admin/cache/invalidate',
]);

/**
 * The runs that only count when their body says `dryRun: true`
 * (server/routes/adminRetention.ts). On every other route the word means
 * nothing, and the change leaves its row.
 */
export const DRY_RUNS: ReadonlySet<string> = new Set([
  'POST /api/admin/retention/policies/:policyKey/run',
  'POST /api/admin/retention/run-all',
]);

export interface AdminChange {
  /** The Super Admin page, a key of ADMIN_NAV; 'other' for a route without a line. */
  page: string;
  /** The thing, then what happened to it. */
  what: string;
  verb: string;
}

export const ADMIN_CHANGES: ReadonlyMap<string, AdminChange> = new Map(
  LINES.trim().split('\n').map((line) => {
    const [route, page, words] = line.split(' | ');
    const [what, verb] = words.split(' ');
    return [route, { page, what, verb }];
  }),
);

/** The page of a general row, in `entity_type`: told from the older rows' own kinds by its prefix. */
export const ADMIN_PAGE_PREFIX = 'admin.';

export function adminChangeOf(route: string): AdminChange {
  return ADMIN_CHANGES.get(route) ?? { page: 'other', what: 'other', verb: 'changed' };
}
