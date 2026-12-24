/**
 * API client for the self-hosted backend server.
 * All widget bootstrap, visitor tracking, AI, and storage go through this.
 * No Lovable Cloud dependency.
 */

// Same-origin (`''`) when VITE_API_BASE_URL is not configured at build time —
// the frontend nginx `/api/` proxy (BACKEND_URL) then handles the request.
import { API_BASE } from './apiBase';
// Single shared authenticated transport: cookie on the web, Keychain-backed
// `Authorization: Bearer <opaque session token>` inside the native shell.
import { authFetch } from './authFetch';




async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await authFetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw Object.assign(new Error(body.error || `API error: ${res.status}`), { status: res.status, code: body.code, body });
  }
  return res.json();
}

// ─── Widget ──────────────────────────────────────────────────────

export function fetchWidgetConfig(workspaceId: string, origin?: string) {
  const params = new URLSearchParams({ workspace_id: workspaceId });
  if (origin) params.set('origin', origin);
  return request<{
    enabled: boolean;
    workspaceId: string;
    branding: {
      platformName: string;
      primaryColor: string;
      logoUrl: string | null;
      launcherText: string;
      welcomeMessage: string;
    };
    position: string;
    locale: string;
    features: { chat: boolean; knowledgeBase: boolean; visitorTracking: boolean };
    runtimeUrl: string | null;
    styleUrl: string | null;
    callRuntimeUrl: string | null;
  }>(`/api/widget/config?${params}`);
}

// ─── Visitor Tracking ────────────────────────────────────────────

export function trackVisitor(data: {
  workspace_id: string;
  visitor_id: string;
  current_page: string;
  referrer?: string;
  browser?: string;
  device?: string;
  os?: string;
}) {
  return request<{ session_id: string; visitor_id: string }>('/api/visitors/track', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export function heartbeatVisitor(data: {
  workspace_id: string;
  session_id: string;
  current_page: string;
}) {
  return request<{ ok: boolean }>('/api/visitors/heartbeat', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ─── AI ──────────────────────────────────────────────────────────

export async function aiTestConnection(data: {
  provider: string;
  apiKey: string;
  model?: string;
  baseUrl?: string;
}) {
  return request<{
    success: boolean;
    latencyMs: number;
    model: string;
    error?: string;
  }>('/api/ai/test', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function aiGetConfig(workspaceId: string) {
  return request<{
    configured: boolean;
    provider?: string;
    model?: string;
    maxTokens?: number;
    temperature?: number;
  }>(`/api/ai/config/${workspaceId}`, {
  });
}

// ─── Storage ─────────────────────────────────────────────────────

export async function storageUpload(data: {
  workspaceId: string;
  fileKey: string;
  data: string; // base64
  contentType: string;
}) {
  return request<{
    success: boolean;
    url?: string;
    fileKey?: string;
    error?: string;
  }>('/api/storage/upload', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function storageDelete(data: { workspaceId: string; fileKey: string }) {
  return request<{ success: boolean; error?: string }>('/api/storage/delete', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function storageGetUrl(workspaceId: string, fileKey: string) {
  const params = new URLSearchParams({ workspaceId, fileKey });
  return request<{ url: string | null }>(`/api/storage/url?${params}`, {
  });
}

export async function storageTestConnection(data: {
  provider: string;
  apiKey?: string;
  storageZone?: string;
  region?: string;
  cdnUrl?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket?: string;
  s3Region?: string;
  endpoint?: string;
}) {
  return request<{
    success: boolean;
    latencyMs: number;
    error?: string;
  }>('/api/storage/test', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function storageGetConfig(workspaceId: string) {
  return request<{
    configured: boolean;
    provider?: string;
    region?: string;
    bucket?: string;
    cdnUrl?: string;
    maxFileSizeMB?: number;
  }>(`/api/storage/config/${workspaceId}`, {
  });
}

// ─── CDN ─────────────────────────────────────────────────────────

export async function cdnPurge(data: { workspaceId: string; paths?: string[] }) {
  return request<{
    success: boolean;
    purgedPaths?: string[];
    error?: string;
  }>('/api/cdn/purge', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function cdnTestConnection(data: {
  provider: string;
  api_key?: string;
  api_token?: string;
  api_secret?: string;
  domain?: string;
  zone_id?: string;
  pull_zone_id?: string;
  hostname?: string;
  service_id?: string;
  access_key_id?: string;
  secret_access_key?: string;
  distribution_id?: string;
  zone_url?: string;
  zone_name?: string;
}) {
  return request<{
    success: boolean;
    latencyMs: number;
    provider: string;
    error?: string;
    details?: string;
  }>('/api/cdn/test', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function cdnGetConfig(workspaceId: string) {
  return request<{
    configured: boolean;
    provider?: string;
    domain?: string;
  }>(`/api/cdn/config/${workspaceId}`, {
  });
}

export async function cdnGetAssetUrl(workspaceId: string, path: string) {
  return request<{ url: string }>('/api/cdn/asset-url', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, path }),
  });
}

// ─── Billing ─────────────────────────────────────────────────────

// The public plan list (GET /api/billing/plans). Workspace billing lives in
// accountBillingApi.ts, Super Admin's in adminSimpleBillingApi.ts.
export async function billingGetPlans(locale?: string) {
  const params = new URLSearchParams();
  if (locale) params.set('locale', locale);
  return request<{ plans: Array<Record<string, unknown>> }>(`/api/billing/plans?${params}`);
}

// ─── Health ──────────────────────────────────────────────────────

export function checkHealth() {
  return request<{ status: string; timestamp: string }>('/api/health');
}

// ─── Admin User Management ──────────────────────────────────────

export async function adminSendResetLink(email: string) {
  return request<{ success: boolean }>('/api/admin/send-reset-link', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export async function adminChangePassword(userId: string, newPassword: string) {
  return request<{ success: boolean }>('/api/admin/change-password', {
    method: 'POST',
    body: JSON.stringify({ userId, newPassword }),
  });
}

export async function adminBlockUser(userId: string, blocked: boolean) {
  return request<{ success: boolean; blocked: boolean }>('/api/admin/block-user', {
    method: 'POST',
    body: JSON.stringify({ userId, blocked }),
  });
}

export async function adminGetUserStatus(userId: string) {
  return request<{
    id: string;
    email: string;
    email_confirmed_at: string | null;
    banned_until: string | null;
    last_sign_in_at: string | null;
    created_at: string;
  }>('/api/admin/user-status', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
}

/** Hard-delete a user and every trace of their data (platform admin only). */
export async function adminDeleteUser(userId: string) {
  return request<{ success: boolean; summary: unknown; storageFailures: number }>(
    `/api/admin/management/users/${userId}`,
    { method: 'DELETE' },
  );
}

export async function adminDeleteUserAvatar(userId: string) {
  return request<{ success: boolean }>(`/api/admin/users/${userId}/avatar`, {
    method: 'DELETE',
  });
}

// ─── Admin: edit user identity / profile ─────────────────────────
export interface AdminUserProfilePatch {
  full_name?: string | null;
  company_name?: string | null;
  website_domain?: string | null;
  preferred_locale?: 'fa' | 'en' | 'tr' | null;
  email?: string;
}

export async function adminUpdateUserProfile(userId: string, patch: AdminUserProfilePatch) {
  return request<{ success: boolean }>(`/api/admin/users/${userId}/profile`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function adminSetUserEmailVerified(userId: string, verified: boolean) {
  return request<{ success: boolean; verified: boolean }>(`/api/admin/users/${userId}/email-verification`, {
    method: 'POST',
    body: JSON.stringify({ verified }),
  });
}

export async function adminSetUserPhone(userId: string, phone: string, country = 'IR') {
  return request<{ success: boolean; phone: string; country: string }>(`/api/admin/users/${userId}/phone`, {
    method: 'PUT',
    body: JSON.stringify({ phone, country }),
  });
}

export async function adminRemoveUserPhone(userId: string) {
  return request<{ success: boolean }>(`/api/admin/users/${userId}/phone`, {
    method: 'DELETE',
  });
}

export interface AdminUserEmailLog {
  id: string;
  template_slug: string | null;
  recipient_email: string | null;
  subject: string | null;
  status: string | null;
  provider_name: string | null;
  error_message: string | null;
  created_at: string | null;
  sent_at: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface AdminUserSmsLog {
  id: string;
  purpose: string | null;
  delivery_status: string | null;
  provider_name: string | null;
  provider_message_id: string | null;
  created_by: string | null;
  sent_at: string | null;
  created_at: string | null;
  consumed_at: string | null;
  expires_at: string | null;
  phone_masked: string | null;
}

export async function adminGetUserMessages(userId: string, limit = 50) {
  // Email/SMS logs are platform-admin data: the only path is the first-party
  // admin API (session-authenticated, service_role-backed). There is no
  // browser-direct Supabase fallback — that used to depend on an
  // `authenticated`/auth.uid() RLS policy that no longer applies.
  return request<{ emails: AdminUserEmailLog[]; sms: AdminUserSmsLog[] }>(
    `/api/admin/users/${userId}/messages?limit=${limit}`,
    undefined,
  );
}

export async function adminImpersonateUser(userId: string) {
  return request<{ url: string }>('/api/admin/impersonate', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
}

export function authSignUp(data: {
  email: string;
  password: string;
  website: string;
  fullName?: string;
  locale?: string;
  metadata?: Record<string, unknown>;
}) {
  return request<{
    user: {
      id: string;
      email?: string;
      email_confirmed_at?: string | null;
      user_metadata?: Record<string, unknown>;
      created_at?: string;
    };
    needsEmailVerification: boolean;
    resent?: boolean;
  }>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export { API_BASE };

// ─── Admin: SMS provider (platform-level, super admin only) ──────
// The backend never returns the stored credential; `hasApiKey` is the only
// signal the browser receives about it.

export interface AdminSmsProviderInfo {
  providerName: 'kavenegar' | 'smsir' | 'telnyx' | 'disabled';
  configured: boolean;
  enabled: boolean;
  hasApiKey: boolean;
  sender: string | null;
  verifyTemplate: string | null;
  lineNumber: string | null;
  verifyTemplateId: number | null;
  verifyParameterName: string | null;
  /** Telnyx only (missing from an older backend). */
  verifyProfileId?: string | null;
  /** Telnyx only: 'sms' or 'call'. */
  channel?: 'sms' | 'call' | null;
  /** Kavenegar and Telnyx: offer a voice call when the SMS does not arrive. Null where the vendor cannot call. */
  voiceFallback?: boolean | null;
  updatedAt: string | null;
}

export interface AdminSmsTestResult {
  success: boolean;
  provider: string;
  latencyMs?: number;
  balance?: number | null;
  currency?: string;
  accountType?: string | null;
  /** Telnyx: the name of the configured Verify Profile. */
  profileName?: string | null;
  error?: string;
  errorCode?: string;
}

export async function adminGetSmsProvider() {
  return request<AdminSmsProviderInfo>('/api/admin/providers/sms', {
  });
}

export type AdminSmsProviderSavePayload =
  | {
      providerName: 'kavenegar';
      enabled: boolean;
      apiKey?: string;
      sender?: string;
      verifyTemplate: string;
      voiceFallback?: boolean;
    }
  | {
      providerName: 'smsir';
      enabled: boolean;
      apiKey?: string;
      lineNumber: string;
      verifyTemplateId: number;
      verifyParameterName: string;
    }
  | {
      providerName: 'telnyx';
      enabled: boolean;
      apiKey?: string;
      verifyProfileId: string;
      channel?: 'sms' | 'call';
      voiceFallback?: boolean;
    };

export async function adminSaveSmsProvider(payload: AdminSmsProviderSavePayload) {
  return request<AdminSmsProviderInfo>('/api/admin/providers/sms', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function adminDeleteSmsProvider() {
  return request<AdminSmsProviderInfo>('/api/admin/providers/sms', {
    method: 'DELETE',
  });
}

export async function adminTestSmsProvider() {
  return request<AdminSmsTestResult>('/api/admin/providers/sms/test', {
    method: 'POST',
  });
}

// ─── Admin: SEO Backlinks provider (platform-level, super admin only) ────
// The backend never returns the stored credential; `hasCredentials` is the
// only signal the browser receives about it.

export interface AdminBacklinksProviderInfo {
  providerName: 'dataforseo' | 'disabled';
  configured: boolean;
  enabled: boolean;
  hasCredentials: boolean;
  login: string | null;
  updatedAt: string | null;
}

export interface AdminBacklinksTestResult {
  success: boolean;
  provider: string;
  latencyMs?: number;
  balance?: number | null;
  currency?: string;
  error?: string;
  errorCode?: string;
}

export async function adminGetBacklinksProvider() {
  return request<AdminBacklinksProviderInfo>('/api/admin/providers/seo-backlinks', {});
}

export interface AdminBacklinksProviderSavePayload {
  providerName: 'dataforseo';
  enabled: boolean;
  login?: string;
  password?: string;
}

export async function adminSaveBacklinksProvider(payload: AdminBacklinksProviderSavePayload) {
  return request<AdminBacklinksProviderInfo>('/api/admin/providers/seo-backlinks', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function adminDeleteBacklinksProvider() {
  return request<AdminBacklinksProviderInfo>('/api/admin/providers/seo-backlinks', {
    method: 'DELETE',
  });
}

export async function adminTestBacklinksProvider() {
  return request<AdminBacklinksTestResult>('/api/admin/providers/seo-backlinks/test', {
    method: 'POST',
  });
}

// ─── Admin: SEO Keyword Research provider (platform-level, super admin only) ──
// Mirrors the Backlinks provider block above exactly.

export interface AdminKeywordsProviderInfo {
  providerName: 'dataforseo' | 'disabled';
  configured: boolean;
  enabled: boolean;
  hasCredentials: boolean;
  login: string | null;
  updatedAt: string | null;
}

export interface AdminKeywordsTestResult {
  success: boolean;
  provider: string;
  latencyMs?: number;
  balance?: number | null;
  currency?: string;
  error?: string;
  errorCode?: string;
}

export async function adminGetKeywordsProvider() {
  return request<AdminKeywordsProviderInfo>('/api/admin/providers/seo-keywords', {});
}

export interface AdminKeywordsProviderSavePayload {
  providerName: 'dataforseo';
  enabled: boolean;
  login?: string;
  password?: string;
}

export async function adminSaveKeywordsProvider(payload: AdminKeywordsProviderSavePayload) {
  return request<AdminKeywordsProviderInfo>('/api/admin/providers/seo-keywords', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function adminDeleteKeywordsProvider() {
  return request<AdminKeywordsProviderInfo>('/api/admin/providers/seo-keywords', {
    method: 'DELETE',
  });
}

export async function adminTestKeywordsProvider() {
  return request<AdminKeywordsTestResult>('/api/admin/providers/seo-keywords/test', {
    method: 'POST',
  });
}

// ─── Admin: SEO Rank Tracking provider (platform-level, super admin only) ──
// Mirrors the Backlinks provider block above exactly.

export interface AdminRankTrackingProviderInfo {
  providerName: 'dataforseo' | 'disabled';
  configured: boolean;
  enabled: boolean;
  hasCredentials: boolean;
  login: string | null;
  updatedAt: string | null;
}

export interface AdminRankTrackingTestResult {
  success: boolean;
  provider: string;
  latencyMs?: number;
  balance?: number | null;
  currency?: string;
  error?: string;
  errorCode?: string;
}

export async function adminGetRankTrackingProvider() {
  return request<AdminRankTrackingProviderInfo>('/api/admin/providers/seo-rank-tracking', {});
}

export interface AdminRankTrackingProviderSavePayload {
  providerName: 'dataforseo';
  enabled: boolean;
  login?: string;
  password?: string;
}

export async function adminSaveRankTrackingProvider(payload: AdminRankTrackingProviderSavePayload) {
  return request<AdminRankTrackingProviderInfo>('/api/admin/providers/seo-rank-tracking', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function adminDeleteRankTrackingProvider() {
  return request<AdminRankTrackingProviderInfo>('/api/admin/providers/seo-rank-tracking', {
    method: 'DELETE',
  });
}

export async function adminTestRankTrackingProvider() {
  return request<AdminRankTrackingTestResult>('/api/admin/providers/seo-rank-tracking/test', {
    method: 'POST',
  });
}

export interface AdminBacklinksPlatformStats {
  totalScans: number;
  completedScans: number;
  runningScans: number;
  failedScans: number;
  workspacesUsed: number;
  totalBacklinksFetched: number;
}

export async function adminGetBacklinksStats() {
  return request<AdminBacklinksPlatformStats>('/api/admin/providers/seo-backlinks/stats', {});
}

export interface AdminRecentBacklinkScan {
  id: string;
  workspace_id: string;
  workspace_name: string | null;
  target_url: string;
  provider: string;
  status: string;
  total_backlinks: number | null;
  referring_domains: number | null;
  error_category: string | null;
  created_at: string;
  finished_at: string | null;
}

export async function adminListRecentBacklinkScans(limit = 20) {
  return request<{ scans: AdminRecentBacklinkScan[] }>(`/api/admin/providers/seo-backlinks/scans?limit=${limit}`, {});
}

// ─── Admin: SEO Keyword Research platform stats ──────────────────────────

export interface AdminKeywordsPlatformStats {
  totalRuns: number;
  completedRuns: number;
  runningRuns: number;
  failedRuns: number;
  workspacesUsed: number;
  totalKeywordsLookedUp: number;
}

export async function adminGetKeywordsStats() {
  return request<AdminKeywordsPlatformStats>('/api/admin/providers/seo-keywords/stats', {});
}

export interface AdminRecentKeywordRun {
  id: string;
  workspace_id: string;
  workspace_name: string | null;
  seed_keywords: string[];
  provider: string;
  status: string;
  total_keywords: number | null;
  error_category: string | null;
  created_at: string;
  finished_at: string | null;
}

export async function adminListRecentKeywordRuns(limit = 20) {
  return request<{ runs: AdminRecentKeywordRun[] }>(`/api/admin/providers/seo-keywords/runs?limit=${limit}`, {});
}

// ─── Admin: SEO Rank Tracking platform stats ─────────────────────────────

export interface AdminRankTrackingPlatformStats {
  totalTrackedKeywords: number;
  activeTrackedKeywords: number;
  workspacesUsed: number;
  checksLast24h: number;
}

export async function adminGetRankTrackingStats() {
  return request<AdminRankTrackingPlatformStats>('/api/admin/providers/seo-rank-tracking/stats', {});
}

export interface AdminRecentRankCheck {
  id: string;
  workspace_id: string;
  workspace_name: string | null;
  keyword: string;
  position: number | null;
  provider: string;
  checked_at: string;
}

export async function adminListRecentRankChecks(limit = 20) {
  return request<{ checks: AdminRecentRankCheck[] }>(`/api/admin/providers/seo-rank-tracking/checks?limit=${limit}`, {});
}

// ─── Admin: SEO Performance provider (platform-level, super admin only) ──
// Unlike the other three modules, PageSpeed Insights authenticates with a
// single optional API key rather than login+password.

export interface AdminPerformanceProviderInfo {
  providerName: 'pagespeed' | 'disabled';
  configured: boolean;
  enabled: boolean;
  hasCredentials: boolean;
  updatedAt: string | null;
}

export interface AdminPerformanceTestResult {
  success: boolean;
  provider: string;
  latencyMs?: number;
  error?: string;
  errorCode?: string;
}

export async function adminGetPerformanceProvider() {
  return request<AdminPerformanceProviderInfo>('/api/admin/providers/seo-performance', {});
}

export interface AdminPerformanceProviderSavePayload {
  providerName: 'pagespeed';
  enabled: boolean;
  apiKey?: string;
}

export async function adminSavePerformanceProvider(payload: AdminPerformanceProviderSavePayload) {
  return request<AdminPerformanceProviderInfo>('/api/admin/providers/seo-performance', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function adminDeletePerformanceProvider() {
  return request<AdminPerformanceProviderInfo>('/api/admin/providers/seo-performance', {
    method: 'DELETE',
  });
}

export async function adminTestPerformanceProvider() {
  return request<AdminPerformanceTestResult>('/api/admin/providers/seo-performance/test', {
    method: 'POST',
  });
}

export interface AdminPerformancePlatformStats {
  totalAudits: number;
  completedAudits: number;
  runningAudits: number;
  failedAudits: number;
  workspacesUsed: number;
  totalPagesAudited: number;
}

export async function adminGetPerformanceStats() {
  return request<AdminPerformancePlatformStats>('/api/admin/providers/seo-performance/stats', {});
}

export interface AdminRecentPerformanceAudit {
  id: string;
  workspace_id: string;
  workspace_name: string | null;
  crawl_id: string;
  provider: string;
  status: string;
  pages_audited: number | null;
  error_category: string | null;
  created_at: string;
  finished_at: string | null;
}

export async function adminListRecentPerformanceAudits(limit = 20) {
  return request<{ audits: AdminRecentPerformanceAudit[] }>(`/api/admin/providers/seo-performance/audits?limit=${limit}`, {});
}

// ─── Admin: SEO GSC Insights (platform-level, super admin only) ─────────
// No stored credential — the Google OAuth client id/secret live in the
// server environment only. This is status + platform-wide adoption stats.

export interface AdminGscPlatformConfig {
  configured: boolean;
}

export async function adminGetGscPlatformConfig() {
  return request<AdminGscPlatformConfig>('/api/admin/providers/seo-gsc', {});
}

export interface AdminGscPlatformStats {
  totalConnections: number;
  activeConnections: number;
  revokedConnections: number;
  errorConnections: number;
  totalPropertiesLinked: number;
}

export async function adminGetGscStats() {
  return request<AdminGscPlatformStats>('/api/admin/providers/seo-gsc/stats', {});
}

export interface AdminRecentGscConnection {
  workspace_id: string;
  workspace_name: string | null;
  google_account_email: string | null;
  status: string;
  properties_linked: number;
  created_at: string;
}

export async function adminListRecentGscConnections(limit = 20) {
  return request<{ connections: AdminRecentGscConnection[] }>(`/api/admin/providers/seo-gsc/connections?limit=${limit}`, {});
}

// ─── Admin: SEO Site Explorer (platform-level, super admin only) ────────
// No stored credential — reuses the Backlinks/Keyword Research DataForSEO
// credentials already configured above.

export interface AdminExplorerPlatformStats {
  totalLookups: number;
  completedLookups: number;
  runningLookups: number;
  failedLookups: number;
  workspacesUsed: number;
  backlinkLookups: number;
  keywordLookups: number;
}

export async function adminGetExplorerStats() {
  return request<AdminExplorerPlatformStats>('/api/admin/providers/seo-site-explorer/stats', {});
}

export interface AdminRecentExplorerLookup {
  id: string;
  workspace_id: string;
  workspace_name: string | null;
  kind: 'backlinks' | 'keywords';
  target_domain: string;
  status: string;
  result_count: number | null;
  created_at: string;
}

export async function adminListRecentExplorerLookups(limit = 20) {
  return request<{ lookups: AdminRecentExplorerLookup[] }>(`/api/admin/providers/seo-site-explorer/lookups?limit=${limit}`, {});
}

// ─── Phone verification (account-level OTP) ──────────────────────
// Responses are sanitized by the backend: they never contain the SMS vendor,
// template, sender/line number, provider message id or a raw provider error.

export type PhoneVerificationPurpose = 'widget_access';

export interface PhoneVerificationStatus {
  workspaceId?: string;
  required: boolean;
  satisfied: boolean;
  canVerify: boolean;
  phoneSet?: boolean;
  phoneMasked?: string | null;
  allowedCountries?: string[];
  resendAfterSeconds?: number;
  verifiedAt?: string | null;
  /** Resume fields — the backend only returns these to the subject. */
  hasActiveChallenge?: boolean;
  activeChallengeId?: string | null;
  challengeExpiresInSeconds?: number | null;
  remainingAttempts?: number | null;
  /** Whether "Call me instead" can be offered, and how the first code goes out. */
  delivery?: { voiceCall: boolean; defaultChannel: PhoneDeliveryChannel };
}

/** How a code is delivered: a text message or a voice call that reads it out. */
export type PhoneDeliveryChannel = 'sms' | 'call';

export interface PhoneChallenge {
  success: true;
  challengeId: string;
  phoneMasked: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  /** Missing from an older backend: treat as 'sms'. */
  channel?: PhoneDeliveryChannel;
}

/** What the provider knows about the last code: reached the phone, failed, on its way, or not known. */
export type PhoneDeliveryState = 'delivered' | 'failed' | 'pending' | 'unknown';

export interface PhoneCheckResult {
  success: true;
  verified: true;
  phoneMasked: string | null;
  verifiedAt: string | null;
}

export interface PhoneVerificationContext {
  purpose: PhoneVerificationPurpose;
  workspaceId?: string;
  workspaceSlug?: string;
}

export async function getPhoneVerificationStatus(ctx: PhoneVerificationContext) {
  const params = new URLSearchParams({ purpose: ctx.purpose });
  if (ctx.workspaceId) params.set('workspaceId', ctx.workspaceId);
  if (ctx.workspaceSlug) params.set('workspaceSlug', ctx.workspaceSlug);
  return request<PhoneVerificationStatus>(`/api/phone-verification/status?${params}`, {
  });
}

export async function startPhoneVerification(
  input: PhoneVerificationContext & { country: string; phone: string },
) {
  return request<PhoneChallenge>('/api/phone-verification/start', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** A new code; `channel` 'call' reads it out in a voice call ("Call me instead"). */
export async function resendPhoneVerification(ctx: PhoneVerificationContext, channel?: PhoneDeliveryChannel) {
  return request<PhoneChallenge>('/api/phone-verification/resend', {
    method: 'POST',
    body: JSON.stringify(channel ? { ...ctx, channel } : ctx),
  });
}

export async function getPhoneVerificationDelivery(ctx: PhoneVerificationContext & { challengeId: string }) {
  const params = new URLSearchParams({ purpose: ctx.purpose, challengeId: ctx.challengeId });
  if (ctx.workspaceId) params.set('workspaceId', ctx.workspaceId);
  if (ctx.workspaceSlug) params.set('workspaceSlug', ctx.workspaceSlug);
  return request<{ state: PhoneDeliveryState }>(`/api/phone-verification/delivery?${params}`, {});
}

export async function checkPhoneVerification(
  input: PhoneVerificationContext & { challengeId: string; code: string },
) {
  return request<PhoneCheckResult>('/api/phone-verification/check', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** Server-side invalidation of the outstanding code ("change number"). */
export async function cancelPhoneVerification(
  input: PhoneVerificationContext & { challengeId?: string | null },
) {
  return request<{ success: true; cancelled: number }>('/api/phone-verification/cancel', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

// ─── Admin: phone verification (super admin only) ────────────────

export interface AdminPhoneVerification {
  userId: string;
  phone: string | null;
  phoneMasked: string | null;
  country: string | null;
  verified: boolean;
  verifiedAt: string | null;
  verificationMethod: 'sms_otp' | 'admin_manual' | null;
  verifiedByAdminId: string | null;
  verifiedByAdminEmail: string | null;
  manualVerificationReason: string | null;
  hasActiveChallenge: boolean;
  challengeExpiresInSeconds: number | null;
  lastSentAt: string | null;
  remainingAttempts: number | null;
}

export async function adminGetUserPhoneVerification(userId: string) {
  return request<AdminPhoneVerification>(`/api/admin/users/${userId}/phone-verification`, {
  });
}

/**
 * Super-admin-only diagnostic carried alongside the error code. The backend
 * sends it on THIS route only (server/routes/adminPhoneVerification.ts); the
 * public phone-verification routes never do.
 */
export interface PhoneVerificationFailure extends Error {
  detail?: string;
  providerErrorCode?: string;
}

export async function adminResendUserPhoneVerification(userId: string) {
  // Not `request()`: that helper collapses the body to `body.error`, and for
  // this action the whole point is that `phone_verification_unavailable` on
  // its own cannot tell an operator whether the server is missing a pepper or
  // the SMS provider refused the template.
  const res = await authFetch(`${API_BASE}/api/admin/users/${userId}/phone-verification/resend`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({ error: res.statusText }))) as {
      error?: string; detail?: string; providerErrorCode?: string;
    };
    const err = new Error(body.error || `API error: ${res.status}`) as PhoneVerificationFailure;
    if (body.detail) err.detail = body.detail;
    if (body.providerErrorCode) err.providerErrorCode = body.providerErrorCode;
    throw err;
  }
  return res.json() as Promise<{
    success: true; phoneMasked: string; expiresInSeconds: number; resendAfterSeconds: number;
  }>;
}

export async function adminManualVerifyUserPhone(userId: string, reason: string) {
  return request<{
    success: true;
    verified: true;
    verificationMethod: 'sms_otp' | 'admin_manual';
    verifiedAt: string | null;
    alreadyVerified?: boolean;
  }>(
    `/api/admin/users/${userId}/phone-verification/manual-verify`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

// ─── Account email verification ──────────────────────────────────

export interface ResendVerificationResult {
  success: boolean;
  sent?: boolean;
  already_verified?: boolean;
  email?: string;
}

export class ResendVerificationError extends Error {
  constructor(
    public readonly code: 'too_many_requests' | 'email_send_failed' | 'unauthorized' | 'unknown',
    public readonly retryAfterSeconds?: number,
  ) {
    super(code);
    this.name = 'ResendVerificationError';
  }
}

/**
 * Re-send the verification email for the CURRENTLY signed-in account.
 * Routed through the self-hosted backend (`/api/account/resend-verification`),
 * which issues a fresh token and delivers it via the configured email
 * provider — no Supabase built-in mail involved.
 */
export async function resendMyVerificationEmail(locale?: string): Promise<ResendVerificationResult> {
  const res = await fetch(`${API_BASE}/api/account/resend-verification`, {credentials: 'include', 
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ locale: locale || 'en' }),
  });
  const body = await res.json().catch(() => ({} as { retry_after_seconds?: unknown }));
  if (res.ok) return body as ResendVerificationResult;
  if (res.status === 429) {
    throw new ResendVerificationError('too_many_requests', Number(body?.retry_after_seconds) || 60);
  }
  if (res.status === 401) throw new ResendVerificationError('unauthorized');
  if (res.status === 502) throw new ResendVerificationError('email_send_failed');
  throw new ResendVerificationError('unknown');
}

// ─── Admin: database maintenance (backup / restore / purge) ──────

/** The whole file of an export, or `download_incomplete`: the server breaks the connection of one it cannot finish. */
async function wholeFile(res: Response): Promise<Blob> {
  try {
    return await res.blob();
  } catch {
    throw new Error('download_incomplete');
  }
}

export async function downloadDatabaseBackup(full = false): Promise<void> {
  const res = await fetch(`${API_BASE}/api/admin/database/backup${full ? '?full=1' : ''}`, {
    credentials: 'include',
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error || `API error: ${res.status}`);
  }
  const blob = await wholeFile(res);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${full ? 'full_' : ''}backup_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function restoreDatabaseBackup(payload: unknown) {
  return request<{ ok: boolean; result: unknown; schema?: { applied: number; failed_count: number } | null; schemaKept?: boolean }>(
    '/api/admin/database/restore',
    {
      method: 'POST',
      body: JSON.stringify({ payload, confirm: 'RESTORE' }),
    },
  );
}


export function purgeDatabase(scope: 'data' | 'full') {
  return request<{ ok: boolean; result: { scope: string; tables_truncated: number } }>(
    '/api/admin/database/purge',
    { method: 'POST', body: JSON.stringify({ scope, confirm: 'DELETE' }) },
  );
}

// ─── Admin: one-click migration to a self-hosted Supabase/Postgres target ───

export function testSelfhostTarget(connectionString: string) {
  return authFetch(`${API_BASE}/api/admin/database/migrate/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionString }),
  }).then(async (res) => {
    const body = await res.json().catch(() => ({} as Record<string, unknown>));
    if (res.status === 404) throw new Error('migration_backend_not_deployed');
    if (!res.ok) throw new Error(String(body.error || `API error: ${res.status}`));
    return body as { ok: boolean; version: string; tableCount: number; database: string; user: string };
  });
}

/** One line of the self-host migration's progress stream. */
export interface SelfhostMigrationEvent {
  type: string;
  stage?: string;
  applied?: number;
  total?: number;
  failed?: number;
  table?: string;
  tables?: number;
  rows?: number;
  skipped?: string;
  message?: string;
}

export async function streamSelfhostMigration(
  options: { connectionString: string; includeSchema: boolean; truncateTarget: boolean },
  onEvent: (event: SelfhostMigrationEvent) => void,
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/admin/database/migrate/run`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (res.status === 404) throw new Error('migration_backend_not_deployed');
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error || `API error: ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try { onEvent(JSON.parse(line)); } catch { /* ignore partial */ }
    }
  }
  if (buffer.trim()) {
    try { onEvent(JSON.parse(buffer)); } catch { /* ignore */ }
  }
}

// ─── Admin: exact structure + row-count comparison with a self-hosted target ───

export interface DbCompareResult {
  ok: boolean;
  identical: boolean;
  sourceTables: number;
  targetTables: number;
  sections: {
    key: string;
    source: number;
    target: number;
    missingOnTarget: string[];
    extraOnTarget: string[];
  }[];
  tables: {
    missingOnTarget: string[];
    extraOnTarget: string[];
    sourceRows: number;
    targetRows: number;
    mismatched: {
      table: string;
      sourceRows: number;
      targetRows: number;
      missingColumns: string[];
      extraColumns: string[];
      typeMismatches: { column: string; source: string; target: string }[];
    }[];
  };
}

export function compareSelfhostTarget(connectionString: string) {
  return authFetch(`${API_BASE}/api/admin/database/migrate/compare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionString }),
  }).then(async (res) => {
    const body = await res.json().catch(() => ({} as Record<string, unknown>));
    if (res.status === 404) throw new Error('migration_backend_not_deployed');
    if (!res.ok) throw new Error(String(body.error || `API error: ${res.status}`));
    return body as DbCompareResult;
  });
}

/** Downloads the whole database as a gzipped plain-SQL dump (psql importable). */
export async function downloadSqlDump(): Promise<void> {
  const res = await authFetch(`${API_BASE}/api/admin/database/dump.sql.gz`, { method: 'GET' });
  if (res.status === 404) throw new Error('migration_backend_not_deployed');
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(String((body as { error?: string }).error || `API error: ${res.status}`));
  }
  const blob = await wholeFile(res);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `database_${new Date().toISOString().replace(/[:.]/g, '-')}.sql.gz`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ─── Central Data Retention (Super Admin) ────────────────────────────────

export interface RetentionPolicyDto {
  id: string;
  policy_key: string;
  table_name: string;
  timestamp_column: string;
  category: string;
  retention_mode: 'permanent' | 'rolling' | 'latest_n_runs' | 'archive_then_delete';
  hot_retention_days: number | null;
  keep_last_n: number | null;
  archive_enabled: boolean;
  archive_after_days: number | null;
  delete_after_archive: boolean;
  enabled: boolean;
  batch_size: number;
  description: string | null;
  last_run_at: string | null;
  last_run_status: string | null;
  last_rows_deleted: number | null;
  last_error: string | null;
  next_run_at: string | null;
}

export interface RetentionRunDto {
  id: string;
  policy_key: string;
  dry_run: boolean;
  triggered_by: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  rows_matched: number;
  rows_archived: number;
  rows_deleted: number;
  batches: number;
  error: string | null;
}

export interface RetentionRunOutcome {
  policyKey: string;
  status: string;
  rowsMatched: number;
  rowsArchived: number;
  rowsDeleted: number;
  batches: number;
  error: string | null;
}

async function retentionJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(`${API_BASE}/api/admin/retention${path}`, init);
  const body = await res.json().catch(() => ({} as Record<string, unknown>));
  if (res.status === 404) throw new Error('retention_backend_not_deployed');
  if (!res.ok) throw new Error(String((body as { error?: string }).error || `API error: ${res.status}`));
  return body as T;
}

export function listRetentionPolicies() {
  return retentionJson<{ policies: RetentionPolicyDto[]; archiveAdapter: string }>('/policies');
}

export function updateRetentionPolicy(policyKey: string, patch: Record<string, unknown>) {
  return retentionJson<{ policy: RetentionPolicyDto }>(`/policies/${encodeURIComponent(policyKey)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function runRetentionPolicy(policyKey: string, dryRun: boolean) {
  return retentionJson<{ outcome: RetentionRunOutcome }>(`/policies/${encodeURIComponent(policyKey)}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dryRun }),
  });
}

export function listRetentionRuns(policyKey?: string) {
  const q = policyKey ? `?policyKey=${encodeURIComponent(policyKey)}` : '';
  return retentionJson<{ runs: RetentionRunDto[] }>(`/runs${q}`);
}

export function getSeoStorageMetrics() {
  return retentionJson<{ metrics: Record<string, number> }>('/seo-storage');
}

export function runSeoStorageBackfill(maxCrawls = 25) {
  return retentionJson<{ result: { crawlsProcessed: number; crawlsRemaining: number; observationsCreated: number } }>(
    '/seo-storage/backfill',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ maxCrawls }) },
  );
}

// ─── Partition diagnostics ───────────────────────────────────────────────
export interface PartitionHealthDto {
  parent_table: string;
  partition_key: string;
  partition_count: number;
  current_partition: string | null;
  next_partition: string | null;
  next_partition_ready: boolean;
  oldest_partition: string | null;
  oldest_start: string | null;
  newest_partition: string | null;
  newest_end: string | null;
  total_rows: number;
  total_bytes: number;
  largest_partition: string | null;
  largest_bytes: number;
  has_default: boolean;
  default_rows: number;
  health: 'ok' | 'attention' | 'critical';
  issues: string[];
}

export interface PartitionInventoryDto {
  parent_table: string;
  partition_name: string;
  is_default: boolean;
  range_start: string | null;
  range_end: string | null;
  est_rows: number;
  total_bytes: number;
}

export interface PartitionRetentionCandidateDto {
  policy_key: string;
  parent_table: string;
  partition_name: string;
  range_start: string;
  range_end: string;
  cutoff: string;
  est_rows: number;
  est_bytes: number;
}

export function getPartitionDiagnostics() {
  return retentionJson<{ tables: PartitionHealthDto[]; partitions: PartitionInventoryDto[] }>('/partitions');
}

export function ensurePartitions(table?: string) {
  return retentionJson<{ created: { table: string; partitions: string[] }[] }>('/partitions/ensure', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(table ? { table } : {}),
  });
}

export function validatePartitionLayout() {
  return retentionJson<{
    ok: boolean;
    tables: PartitionHealthDto[];
    alerts: { table: string; severity: 'warning' | 'critical'; code: string }[];
  }>('/partitions/validate');
}

export function previewPartitionRetention(policyKey: string) {
  return retentionJson<{ candidates: PartitionRetentionCandidateDto[] }>(
    `/partitions/retention-preview/${encodeURIComponent(policyKey)}`,
  );
}

// ── Backup & disaster recovery (super admin, read-focused) ─────────────────
// There is deliberately no restore call here. Production restore is an
// operational procedure (docs/BACKUP_AND_DISASTER_RECOVERY.md), not a button.

export type BackupKindDto = 'base' | 'wal' | 'logical' | 'object';

export interface BackupHealthRowDto {
  kind: BackupKindDto;
  backup_id: string;
  status: 'running' | 'succeeded' | 'failed';
  finished_at: string | null;
  age_seconds: number | null;
  bytes: number | null;
  encrypted: boolean;
  verification_status: 'unverified' | 'verified' | 'failed';
  verified_at: string | null;
  last_restore_tested_at: string | null;
  destination: string | null;
  lsn: string | null;
}

export interface BackupRunDto extends BackupHealthRowDto {
  id: string;
  started_at: string;
  checksum: string | null;
  error: string | null;
  metadata: Record<string, unknown>;
}

export interface WalStatusDto {
  archive_mode: string;
  wal_level: string;
  archive_timeout_seconds: number;
  archived_count: number;
  last_archived_wal: string | null;
  last_archived_time: string | null;
  archive_lag_seconds: number | null;
  failed_count: number;
  last_failed_wal: string | null;
  last_failed_time: string | null;
  current_lsn: string | null;
  database_bytes: number;
}

export interface RestoreDrillDto {
  id: string;
  drill_kind: 'full_restore' | 'pitr' | 'object_storage';
  environment: string;
  source_backup_id: string | null;
  target_time: string | null;
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'passed' | 'failed';
  findings: Record<string, unknown>;
  notes: string | null;
}

export type BackupReadinessStateDto = 'verified' | 'pending' | 'not_tested' | 'failed';

export interface BackupReadinessDto {
  local_wal: BackupReadinessStateDto;
  offsite_backup: BackupReadinessStateDto;
  full_restore: BackupReadinessStateDto;
  pitr: BackupReadinessStateDto;
  object_backup: BackupReadinessStateDto;
  fully_protected: boolean;
}

export interface RecoveryMetricsDto {
  last_physical_backup_at: string | null;
  last_verified_physical_backup_at: string | null;
  last_remote_wal_at: string | null;
  oldest_pitr_at: string | null;
  newest_pitr_at: string | null;
  last_logical_backup_at: string | null;
  physical_backup_bytes: number | null;
  object_backup_bytes: number | null;
  last_full_restore_drill_at: string | null;
  last_pitr_drill_at: string | null;
  last_object_restore_drill_at: string | null;
  measured_restore_seconds: number | null;
}

export interface BackupOverviewDto {
  health: 'ok' | 'attention' | 'critical';
  readiness: BackupReadinessDto;
  metrics: RecoveryMetricsDto;
  alerts: { scope: string; severity: 'warning' | 'critical'; code: string; detail?: string }[];
  latest: BackupHealthRowDto[];
  wal: WalStatusDto | null;
  pitr: {
    window_start: string | null;
    window_end: string | null;
    rpo_actual_seconds: number | null;
    rpo_target_seconds: number;
    rto_target_seconds: number;
  };
  lastDrills: RestoreDrillDto[];
  destinations: { kind: BackupKindDto; destination: string | null; offsite: boolean }[];
  schedule: { kind: BackupKindDto; cron: string | null; next_run_at: string | null }[];
}

async function backupJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(`${API_BASE}/api/admin/backup${path}`, init);
  const body = await res.json().catch(() => ({} as Record<string, unknown>));
  if (res.status === 404) throw new Error('backup_backend_not_deployed');
  if (!res.ok) throw new Error(String((body as { error?: string }).error || `API error: ${res.status}`));
  return body as T;
}

export function getBackupOverview() {
  return backupJson<BackupOverviewDto>('/overview');
}

export function listBackupRuns(kind?: BackupKindDto) {
  const q = kind ? `?kind=${encodeURIComponent(kind)}` : '';
  return backupJson<{ runs: BackupRunDto[] }>(`/runs${q}`);
}

export function listRestoreDrills() {
  return backupJson<{ drills: RestoreDrillDto[] }>('/drills');
}

export function listBackupCommands() {
  return backupJson<{
    commands: {
      id: string; command: string; status: string; requested_at: string;
      completed_at: string | null; error: string | null;
    }[];
  }>('/commands');
}

/** Queues a safe command for the host-side backup agent. Never a restore. */
export function requestBackupCommand(command: 'run_base_backup' | 'run_logical_backup' | 'verify_latest_backup') {
  return backupJson<{ id: string }>('/commands', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command }),
  });
}
