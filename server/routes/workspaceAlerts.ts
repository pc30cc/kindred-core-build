/**
 * WORKSPACE OPERATIONAL ALERTS — lightweight, derived, read-only.
 *
 * GET /api/workspace-alerts/:workspaceId
 *
 * Deliberately NOT a notification feed: conversation / team-chat activity is
 * already surfaced by the Inbox tabs. This endpoint only reports *operational*
 * conditions the operator must act on: their own verification and — for the
 * workspace's owner and admins — plan, quota, billing, AI credit and a chat
 * widget template the platform switched off.
 *
 * No new tables, no realtime, no background jobs — everything is derived from
 * data the app already stores, in a handful of parallel reads.
 */

import { Router } from 'express';
import { getServiceClient } from '../supabase.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { getWorkspacePlanInfo } from '../middleware/featureGating.js';
import { findIdentityById } from '../services/auth/identity.js';
import { getPhoneVerificationState } from '../services/phoneVerification/index.js';
import { renewalDueNotice } from '../services/billing/account/renewalNotice.js';
import { aiCreditLevel } from '../services/billing/account/aiCreditLevel.js';
import { BYTES_PER_MB, STORAGE_LIMIT_KEY } from '../../shared/planLimits.js';
import { getChatTemplateCatalog } from '../services/widget/configSnapshot.js';
import { isChosenTemplateUnavailable } from '../services/widget/templateCatalog.js';
import type { ServerConfig } from '../config.js';

export const workspaceAlertsRouter = Router();

export type AlertSeverity = 'critical' | 'warning' | 'info';

export interface WorkspaceAlert {
  id: string;
  kind: string;
  severity: AlertSeverity;
  /** Interpolation params for the i18n string on the client. */
  params?: Record<string, string>;
  /** Workspace-relative path (without the /app/w/<id> prefix). */
  action?: string;
  /** Critical alerts require action and cannot be dismissed. */
  dismissible?: boolean;
  /** Changes when the underlying condition worsens, which re-surfaces a dismissed alert. */
  signature?: string;
}

/** Usage-counter column backing each finite plan limit we can evaluate cheaply. */
const USAGE_MAP: Array<{
  limitKey: string;
  column: string;
  /** Converts the raw counter value into the limit's unit. */
  scale?: (raw: number) => number;
}> = [
  { limitKey: 'max_conversations', column: 'conversations_count' },
  { limitKey: 'max_visitors', column: 'visitors_count' },
  // No AI row: the monthly AI credit is money in the AI wallet (the billing
  // page's AI card), not the legacy `ai_credits_used` counter, which no
  // metered AI path writes any more: aiCreditLevel() below.
  { limitKey: 'max_call_minutes_per_month', column: 'call_minutes_used' },
  { limitKey: STORAGE_LIMIT_KEY, column: 'storage_bytes', scale: (b) => b / BYTES_PER_MB },
];

const DAY_MS = 86_400_000;
/** How long a dismissed (non-critical) alert stays hidden. */
const DISMISS_DAYS = 7;

function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  return Math.ceil((ts - Date.now()) / DAY_MS);
}

/**
 * Whether the workspace's chosen chat widget template is one the Super Admin
 * has switched off (its visitors wear the default meanwhile). False before
 * migration 275, without a choice, or when either read fails: an alert is
 * never raised on a guess.
 */
async function chosenWidgetTemplateUnavailable(config: ServerConfig, workspaceId: string): Promise<boolean> {
  const sb = getServiceClient(config);
  const [{ data, error }, { catalog, ready }] = await Promise.all([
    sb.from('widget_settings').select('widget_template_id').eq('workspace_id', workspaceId).maybeSingle(),
    getChatTemplateCatalog(config),
  ]);
  if (error || !ready) return false;
  return isChosenTemplateUnavailable(catalog, (data as { widget_template_id?: string | null } | null)?.widget_template_id);
}

/**
 * Derives the current operational alerts for a workspace.
 * Pure read — no dismissal filtering applied here. `manages`: the caller is
 * the workspace's owner or an admin (or a platform admin), who alone open its
 * billing page and set up its widget.
 */
async function deriveAlerts(req: object, workspaceId: string, userId: string, manages = false) {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const period = new Date().toISOString().slice(0, 7);

  const [planInfo, usageRes, overridesRes, identity, renewal] = await Promise.all([
    getWorkspacePlanInfo(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId).catch(
      () => null,
    ),
    sb
      .from('workspace_usage_counters')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('period', period)
      .maybeSingle(),
    sb
      .from('workspace_limit_overrides')
      .select('limit_key, limit_value')
      .eq('workspace_id', workspaceId),
    findIdentityById(config, userId).catch(() => null),
    renewalDueNotice(config, workspaceId).catch(() => null),
  ]);

  let alerts: WorkspaceAlert[] = [];

  // ── 1. Account verification ──────────────────────────────
  if (identity && !identity.emailVerifiedAt) {
    alerts.push({ id: 'email_unverified', kind: 'email_unverified', severity: 'warning' });
  }

  // Phone verification — the number is the account's recovery/identity channel,
  // so both "no number yet" and "number present but unverified" are surfaced.
  const phoneState = await getPhoneVerificationState(config, userId).catch(() => null);
  if (phoneState && !phoneState.verified) {
    alerts.push({
      id: 'phone_unverified',
      kind: phoneState.phoneMasked || phoneState.phone ? 'phone_unverified' : 'phone_missing',
      severity: 'warning',
      params: phoneState.phoneMasked ? { phone: phoneState.phoneMasked } : undefined,
      action: '/settings/profile',
    });
  }


  // ── 2. Subscription / trial lifecycle ────────────────────
  const sub = planInfo?.subscription ?? null;
  const plan = planInfo?.plan ?? null;
  const planName: string = plan?.name || plan?.slug || '';

  if (sub) {
    const trialLeft = daysUntil(sub.trial_end);
    const periodLeft = daysUntil(sub.current_period_end);

    if (sub.status === 'trialing' && trialLeft !== null && trialLeft <= 7) {
      alerts.push({
        id: 'trial_ending',
        kind: trialLeft <= 0 ? 'trial_expired' : 'trial_ending',
        severity: trialLeft <= 2 ? 'critical' : 'warning',
        params: { days: String(Math.max(trialLeft, 0)), plan: planName },
        action: '/billing',
      });
    } else if (
      sub.status === 'active' &&
      periodLeft !== null &&
      periodLeft <= 7 &&
      sub.cancel_at_period_end
    ) {
      alerts.push({
        id: 'subscription_ending',
        kind: 'subscription_ending',
        severity: periodLeft <= 2 ? 'critical' : 'warning',
        params: { days: String(Math.max(periodLeft, 0)), plan: planName },
        action: '/billing',
      });
    } else if (['past_due', 'unpaid', 'incomplete'].includes(String(sub.status))) {
      alerts.push({
        id: 'subscription_past_due',
        kind: 'subscription_past_due',
        severity: 'critical',
        action: '/billing',
      });
    }
  }

  // Simple billing never sets cancel_at_period_end: a paid period that will
  // not renew (renewalNotice.ts) ends on Free at the due moment, no grace.
  // A saved card whose renewal payment failed (phase 3b) says so: it is
  // critical, Paddle charges a day before the due moment.
  if (renewal && !alerts.some((a) => a.kind === 'subscription_ending')) {
    alerts.push({
      id: 'renewal_due',
      // A change to Free the customer chose cannot be renewed: cancelling it keeps the plan.
      kind: renewal.card_past_due ? 'card_payment_failed' : renewal.ends_on_free ? 'change_to_free' : 'renewal_due',
      severity: renewal.card_past_due || renewal.days_left <= 2 ? 'critical' : 'warning',
      params: { days: String(renewal.days_left), plan: planName },
      action: '/billing',
    });
  }

  // ── 3. Quota pressure (>=80% warn, >=100% critical) ──────
  const overrideMap = new Map<string, number>(
    ((overridesRes.data || []) as Array<{ limit_key: string; limit_value: unknown }>).map((o) => [o.limit_key, Number(o.limit_value)]),
  );
  const planLimits: Record<string, number> = planInfo?.limits || {};
  const usage = (usageRes.data || {}) as Record<string, unknown>;

  for (const entry of USAGE_MAP) {
    const limit = overrideMap.has(entry.limitKey)
      ? overrideMap.get(entry.limitKey)!
      : Number(planLimits[entry.limitKey]);
    if (!Number.isFinite(limit) || limit <= 0) continue; // -1 / 0 / missing = unlimited or n/a

    const raw = Number(usage[entry.column] || 0);
    const used = entry.scale ? entry.scale(raw) : raw;
    // "Reached" is the limits' own test (used >= limit); the percent rounds
    // down, so it reads 100 only then.
    const reached = used >= limit;
    const pct = Math.floor((used * 100) / limit);
    if (pct < 80) continue;

    alerts.push({
      id: `limit_${entry.limitKey}`,
      kind: reached ? 'limit_reached' : 'limit_near',
      severity: reached ? 'critical' : 'warning',
      params: { limit: entry.limitKey, percent: String(Math.min(pct, 999)) },
      action: '/billing',
    });
  }

  // ── 4. AI credit ─────────────────────────────────────────
  // The AI wallet, not a quota: used up, the assistant answers nobody and
  // every chat goes to the team (aiCreditLevel.ts).
  const credit = manages ? await aiCreditLevel(config, workspaceId).catch(() => null) : null;
  if (credit) {
    alerts.push({
      id: 'ai_credit',
      kind: credit === 'empty' ? 'ai_credit_empty' : 'ai_credit_low',
      severity: credit === 'empty' ? 'critical' : 'warning',
      action: '/billing',
    });
  }

  // The billing page is the owner's and admins': nobody else is sent there.
  if (!manages) alerts = alerts.filter((a) => a.action !== '/billing');

  // ── 5. The widget's template, switched off by the platform ──
  // The owner chose it; while the Super Admin keeps it disabled their
  // visitors see the catalog's default. The choice is kept and comes back
  // when it is enabled again, which also clears this alert.
  if (manages && (await chosenWidgetTemplateUnavailable(config, workspaceId).catch(() => false))) {
    alerts.push({
      id: 'widget_template_unavailable',
      kind: 'widget_template_unavailable',
      severity: 'warning',
      action: '/widget',
    });
  }

  // Critical conditions demand action, so they are never dismissible. The
  // signature encodes the *state* of the alert: when it worsens (e.g. quota
  // 80% -> 95%) the signature changes and a previous dismissal stops applying.
  // Account-verification alerts (email/phone) are never dismissible either:
  // they must stay visible until the user actually verifies.
  const NEVER_DISMISSIBLE = new Set(['email_unverified', 'phone_unverified', 'phone_missing']);
  for (const a of alerts) {
    a.dismissible = a.severity !== 'critical' && !NEVER_DISMISSIBLE.has(a.kind);
    a.signature = `${a.kind}:${a.severity}:${a.params?.percent ?? ''}`;
  }

  const severityRank: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };
  alerts.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
  return alerts;
}

/** Owners, admins and platform admins: the billing and widget pages are theirs alone. */
function managesWorkspace(auth: { isAdmin?: boolean; role?: string | null }): boolean {
  return auth.isAdmin === true || auth.role === 'owner' || auth.role === 'admin';
}

workspaceAlertsRouter.get('/:workspaceId', async (req, res) => {
  const workspaceId = req.params.workspaceId;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;

  const config = serverConfigOf(req);
  const sb = getServiceClient(config);

  try {
    const [derived, dismissalsRes] = await Promise.all([
      deriveAlerts(req, workspaceId, auth.userId, managesWorkspace(auth)),
      sb
        .from('workspace_alert_dismissals')
        .select('alert_key, signature, dismissed_until')
        .eq('workspace_id', workspaceId)
        .eq('user_id', auth.userId),
    ]);

    const now = Date.now();
    const dismissed = new Map<string, { signature: string; until: number | null }>(
      ((dismissalsRes.data || []) as Array<{ alert_key: string; signature: string | null; dismissed_until: string | null }>).map((d) => [
        String(d.alert_key),
        {
          signature: String(d.signature || ''),
          until: d.dismissed_until ? Date.parse(d.dismissed_until) : null,
        },
      ]),
    );

    const alerts = derived.filter((a) => {
      if (!a.dismissible) return true;
      const d = dismissed.get(a.id);
      if (!d) return true;
      if (d.until !== null && d.until <= now) return true; // dismissal expired → show again
      return d.signature !== a.signature; // condition changed → show again
    });

    res.json({
      alerts,
      counts: {
        total: alerts.length,
        critical: alerts.filter((a) => a.severity === 'critical').length,
      },
      generatedAt: new Date().toISOString(),
    });
  } catch {
    res.status(500).json({ error: 'Failed to resolve workspace alerts' });
  }
});

/**
 * POST /api/workspace-alerts/:workspaceId/dismiss
 * Body: { alertId } to dismiss one alert, or { all: true } for every
 * dismissible alert currently active. Critical alerts are always ignored.
 */
workspaceAlertsRouter.post('/:workspaceId/dismiss', async (req, res) => {
  const workspaceId = req.params.workspaceId;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;

  const sb = getServiceClient(serverConfigOf(req));
  const body = (req.body || {}) as { alertId?: string; all?: boolean };

  try {
    const derived = await deriveAlerts(req, workspaceId, auth.userId, managesWorkspace(auth));
    const targets = body.all
      ? derived.filter((a) => a.dismissible)
      : derived.filter((a) => a.dismissible && a.id === body.alertId);

    if (targets.length === 0) {
      res.json({ dismissed: 0 });
      return;
    }

    const until = new Date(Date.now() + DISMISS_DAYS * DAY_MS).toISOString();
    const { error } = await sb.from('workspace_alert_dismissals').upsert(
      targets.map((a) => ({
        workspace_id: workspaceId,
        user_id: auth.userId,
        alert_key: a.id,
        signature: a.signature || '',
        dismissed_at: new Date().toISOString(),
        dismissed_until: until,
      })),
      { onConflict: 'workspace_id,user_id,alert_key' },
    );
    if (error) throw error;

    res.json({ dismissed: targets.length });
  } catch {
    res.status(500).json({ error: 'Failed to dismiss alerts' });
  }
});