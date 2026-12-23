// ============================================
// How often one account may be mailed a link of one kind
// ============================================

import type { ServerConfig } from '../../config.js';
import { takeEmailQuota } from '../email/sendQuota.js';

/**
 * Once a minute, five times an hour, whoever asks: the public forms
 * (routes/auth-email.ts), the signed-in "resend" button (routes/account.ts)
 * and the sign-up's own mail draw on the same count. Counted per account (the
 * recipient), not per caller, so nobody is mailed again and again from many
 * addresses or by requests that arrive together (each take is atomic).
 */
const AUTH_LINK_COOLDOWN_SECONDS = 60;
const AUTH_LINKS_PER_HOUR = 5;

export type AuthLinkQuotaVerdict = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/** Counts one link and says whether it may be mailed. Never throws. */
export async function takeAuthLinkQuota(
  config: ServerConfig,
  kind: 'reset' | 'verify',
  userId: string,
): Promise<AuthLinkQuotaVerdict> {
  const cooldown = await takeEmailQuota(config, {
    scope: `auth_${kind}_cooldown`, key: userId, windowSeconds: AUTH_LINK_COOLDOWN_SECONDS, max: 1,
  });
  if (!cooldown.allowed) return { allowed: false, retryAfterSeconds: cooldown.retryAfterSeconds };
  const hourly = await takeEmailQuota(config, {
    scope: `auth_${kind}_hour`, key: userId, windowSeconds: 3600, max: AUTH_LINKS_PER_HOUR,
  });
  return hourly.allowed ? { allowed: true } : { allowed: false, retryAfterSeconds: hourly.retryAfterSeconds };
}
