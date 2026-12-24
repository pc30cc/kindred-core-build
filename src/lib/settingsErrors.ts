/**
 * A sentence for a refused or failed settings request, in the panel's
 * language: the codes and server messages the settings pages get back
 * (uploads, Settings → Domains, the workspace's name, its members and
 * departments) never reach a toast as
 * they are ("file_too_large", "HTTP 403", "Request failed: 500").
 */
import type { TranslationKey } from '@/i18n';
import { planRefusalText } from './planRefusal';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

const BY_CODE: Record<string, TranslationKey> = {
  file_too_large: 'settings.errors.fileTooLarge',
  'icon must be smaller than 5 mb': 'settings.errors.fileTooLarge',
  'avatar must be smaller than 10 mb': 'settings.errors.fileTooLarge',
  unsupported_image_type: 'settings.errors.fileType',
  invalid_data: 'settings.errors.fileType',
  empty_file: 'settings.errors.fileEmpty',
  'empty file': 'settings.errors.fileEmpty',
  plan_upgrade_required: 'settings.errors.plan',
  seat_locked: 'settings.errors.plan',
  domain_taken: 'settings.errors.domainTaken',
  domain_listed: 'settings.errors.domainListed',
  // A platform host (api.<brand>, app.<brand>, …) is the platform's own.
  platform_domain: 'settings.errors.domainTaken',
  // The website and the primary domain are fixed once registered (owner, 2026-10-28).
  website_fixed: 'settings.errors.forbidden',
  primary_domain_fixed: 'settings.errors.forbidden',
  'not a member of this workspace': 'settings.errors.forbidden',
  forbidden: 'settings.errors.forbidden',
  'domain not found': 'settings.errors.notFound',
  // The team pages: members (server/routes/workspaceMembers.ts) and departments.
  forbidden_role_escalation: 'staffAccess.adminsByOwner',
  member_not_found: 'settings.errors.memberGone',
  target_not_a_workspace_member: 'settings.errors.memberGone',
  not_workspace_members: 'settings.errors.memberGone',
  department_not_found: 'settings.errors.departmentGone',
  department_not_in_workspace: 'settings.errors.departmentGone',
  department_in_pending_invitation: 'teamDept.toastDeptInvited',
};

/** The domain checks' codes (server/utils/workspaceDomainInput.ts). */
const DOMAIN_CODES = new Set([
  'invalid_type', 'empty', 'whitespace', 'too_long', 'invalid_scheme', 'userinfo_not_allowed',
  'path_not_allowed', 'port_not_allowed', 'malformed', 'localhost_not_allowed', 'ip_not_allowed',
  'wildcard_not_allowed',
]);

/** A request's refusal: its `code` or `error`, and its HTTP status. */
export class SettingsRequestError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = 'SettingsRequestError';
    this.code = code;
    this.status = status;
  }
}

/** The refusal's code, lowercased: a SettingsRequestError's, else the message. */
function codeOf(err: unknown): string {
  return String(
    err instanceof SettingsRequestError ? err.code : err instanceof Error ? err.message : err ?? '',
  ).trim().toLowerCase();
}

/**
 * A domain or website refusal (taken, a platform host, or one the domain
 * checks reject): signup and first-run provisioning show its sentence in
 * place of the server's code.
 */
export function isDomainRefusal(err: unknown): boolean {
  const code = codeOf(err);
  return code === 'domain_taken' || code === 'platform_domain' || DOMAIN_CODES.has(code);
}

export function settingsErrorMessage(err: unknown, t: Translate): string {
  if (err instanceof TypeError) return t('settings.errors.network');
  const plan = planRefusalText(err);
  if (plan) return plan;
  const code = codeOf(err);
  const status = err instanceof SettingsRequestError ? err.status : 0;
  if (BY_CODE[code]) return t(BY_CODE[code]);
  if (DOMAIN_CODES.has(code)) return t('settings.errors.domainInvalid');
  if (code.startsWith('phone_verification')) return t('settings.errors.phoneVerification');
  if (status === 401) return t('settings.errors.session');
  if (status === 403) return t('settings.errors.forbidden');
  if (status === 413) return t('settings.errors.fileTooLarge');
  return t('settings.errors.generic');
}
