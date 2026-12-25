/**
 * A sentence for a refused or failed request, in the panel's language: the
 * codes and server messages a page gets back (uploads, Settings → Domains,
 * the workspace's name, its members and departments, contacts, saved replies,
 * privacy requests) never reach a toast as they are ("file_too_large",
 * "HTTP 403", "Invalid payload"). A value the server does not take is named
 * by its field.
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
  feature_not_entitled: 'settings.errors.plan',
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
  duplicate_shortcut: 'canned.duplicateShortcut',
  contact_exists: 'contacts.alreadyExists',
  contact_locked: 'contacts.locked.error',
  // Privacy requests (server/routes/privacy.ts).
  // Nowhere to put an export: trying again changes nothing, support helps.
  export_unavailable: 'privacy.toast.exportUnavailable',
  reauth_required: 'privacy.errors.reauthRequired',
  'invalid password': 'privacy.reauth.failedDescription',
  'rate limit exceeded for privacy jobs in this workspace': 'privacy.errors.tooMany',
  'export not ready': 'privacy.errors.notReady',
  'export expired': 'privacy.errors.expired',
  'download limit reached': 'privacy.errors.downloadLimit',
};

/** The fields a refusal may name (`details`: field -> reasons), by the words their forms use. */
const FIELDS: Record<string, TranslationKey> = {
  name: 'contacts.colName',
  email: 'contacts.email',
  phone: 'contacts.phone',
  tags: 'contacts.tags',
  notes: 'contacts.notes',
  shortcut: 'canned.form.shortcut',
  title: 'canned.form.titleLabel',
  body: 'canned.form.body',
  full_name: 'account.fullName',
  first_name: 'account.firstName',
  last_name: 'account.lastName',
  support_email: 'workspaceInfo.email',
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

/** What the clients of the API put on the errors they throw (src/lib/*-api.ts). */
type Refusal = { code?: unknown; status?: unknown; details?: unknown; body?: { details?: unknown } | null };

const refusalOf = (err: unknown): Refusal => (err && typeof err === 'object' ? err : {}) as Refusal;

/** The refusal's code, lowercased: the one it carries, else the message. */
function codeOf(err: unknown): string {
  const { code } = refusalOf(err);
  return String(
    typeof code === 'string' && code ? code : err instanceof Error ? err.message : err ?? '',
  ).trim().toLowerCase();
}

/** The first field the server did not take, by its name on the form. */
function refusedField(err: unknown): TranslationKey | null {
  const refusal = refusalOf(err);
  const details = refusal.details ?? refusal.body?.details;
  if (!details || typeof details !== 'object') return null;
  const named = Object.keys(details).find((field) => FIELDS[field]);
  return named ? FIELDS[named] : null;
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

/** `fallback` takes the general sentence's place where a page has a closer one. */
export function settingsErrorMessage(err: unknown, t: Translate, fallback?: string): string {
  if (err instanceof TypeError) return t('settings.errors.network');
  const plan = planRefusalText(err);
  if (plan) return plan;
  const code = codeOf(err);
  const status = Number(refusalOf(err).status) || 0;
  const field = refusedField(err);
  const known = BY_CODE[code] ?? BY_CODE[err instanceof Error ? err.message.trim().toLowerCase() : ''];
  if (known) return t(known);
  if (DOMAIN_CODES.has(code)) return t('settings.errors.domainInvalid');
  if (field) return t('settings.errors.invalidField', { field: t(field) });
  if (code.startsWith('phone_verification')) return t('settings.errors.phoneVerification');
  if (status === 401) return t('settings.errors.session');
  if (status === 403) return t('settings.errors.forbidden');
  if (status === 413) return t('settings.errors.fileTooLarge');
  return fallback ?? t('settings.errors.generic');
}
