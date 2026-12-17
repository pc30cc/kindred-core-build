/**
 * AI HEALTH ALERTS — owner decision 8 (2026-12-16).
 *
 * When a model is marked dead because its provider retired or refused it
 * (`model_unavailable`, `model_incompatible`), or a provider's key is
 * rejected (`auth`, model '*') or its quota runs out (`provider_quota`,
 * model '*'), the platform admins are told:
 *
 *   - a banner on the Super Admin dashboard (/admin), from
 *     GET /api/admin/ai/alerts (activeAiAlerts below), naming the provider and
 *     model and linking to Super Admin → Providers → AI;
 *   - an email to every platform admin (`user_roles.role = 'admin'`),
 *     through the platform email provider (sendPlatformEmail: the provider
 *     registry, the suppression list, the brand's layout), as the stored
 *     template `ai_model_alert` (migration 307b, fa/en/tr for both
 *     editions; Super Admin → Branding → Email templates), its words from
 *     ./healthAlertWords.ts.
 *
 * At most ONE mail per (provider, model | '*') per 6 h, across every
 * process: the slot is claimed with one conditional UPDATE of
 * `ai_model_health.last_alerted_at` (migration 307). Two nodes marking the
 * same model at the same moment race on that row's lock; the second sees the
 * fresh timestamp and claims nothing.
 *
 * Best-effort: started from the health persistence after the mark is
 * written, never awaited by an AI call, every failure only logged. The mail
 * names the provider, the model and what to do: never a key, never a
 * customer's data, and the provider's error text only redacted.
 *
 * Language: each admin's dashboard language (operatorLocale) when the
 * platform's email languages include it, else the region's first one
 * (resolveEmailScope): every e-mail keeps the region's languages
 * (CLAUDE.md, "The dashboard's language").
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { isAiCatalogSchemaMissing } from './providerStore.js';
import { aiAlertValues, composeAiAlertMail, type AiAlertKind, type AiAlertInput } from './healthAlertWords.js';

export { AI_ALERT_WORDS, composeAiAlertMail, type AiAlertInput, type AiAlertKind } from './healthAlertWords.js';

export const AI_ALERT_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** The health changes worth telling an admin about; null for the rest. */
export function aiAlertKind(t: { model: string; state: string; failureClass?: string | null }): AiAlertKind | null {
  if (t.state === 'dead' && t.model !== '*' && (t.failureClass === 'model_unavailable' || t.failureClass === 'model_incompatible')) return 'model_dead';
  if (t.model === '*' && t.state !== 'ok' && t.failureClass === 'auth') return 'auth';
  if (t.model === '*' && t.state !== 'ok' && t.failureClass === 'provider_quota') return 'quota';
  return null;
}

/**
 * Claims the 6-hour alert slot of one (provider, model) in the database.
 * True for exactly one caller per window, whichever process it runs in.
 * False before 307, on a read failure, or inside the window.
 */
export async function claimAiAlertSlot(config: ServerConfig, provider: string, model: string, now = Date.now()): Promise<boolean> {
  const cutoff = new Date(now - AI_ALERT_INTERVAL_MS).toISOString();
  try {
    const { data, error } = await getServiceClient(config)
      .from('ai_model_health')
      .update({ last_alerted_at: new Date(now).toISOString() })
      .eq('provider', provider)
      .eq('model_key', model)
      .or(`last_alerted_at.is.null,last_alerted_at.lt."${cutoff}"`)
      .select('provider');
    if (error) {
      if (!isAiCatalogSchemaMissing(error)) console.warn('[ai-alert] slot not claimed:', error.message);
      return false;
    }
    return Array.isArray(data) ? data.length > 0 : !!data;
  } catch (err) {
    console.warn('[ai-alert] slot not claimed:', err instanceof Error ? err.message : err);
    return false;
  }
}

/** Gives back a slot this process claimed at `now` (only if nobody claimed it since). Never throws. */
export async function releaseAiAlertSlot(config: ServerConfig, provider: string, model: string, now: number): Promise<void> {
  try {
    await getServiceClient(config)
      .from('ai_model_health')
      .update({ last_alerted_at: null })
      .eq('provider', provider)
      .eq('model_key', model)
      .eq('last_alerted_at', new Date(now).toISOString());
  } catch {
    /* the slot then simply runs its 6 h */
  }
}

/** The template's values in one language (healthAlertWords.ts), named here so the template catalog's test reads its keys. */
function alertValues(input: AiAlertInput, locale: string) {
  const v = aiAlertValues(input, locale);
  return { alert_title: v.alert_title, what: v.what, todo: v.todo, last_error: v.last_error };
}

/** Every language's values: the email core takes the set of the language it sends in. */
function alertLocalized(input: AiAlertInput) {
  return { fa: alertValues(input, 'fa'), en: alertValues(input, 'en'), tr: alertValues(input, 'tr') };
}

/** The platform admins and their addresses. */
async function platformAdmins(config: ServerConfig): Promise<Array<{ id: string; email: string }>> {
  const sb = getServiceClient(config);
  const { data: roles, error } = await sb.from('user_roles').select('user_id').eq('role', 'admin');
  if (error || !roles?.length) return [];
  const ids = [...new Set((roles as Array<{ user_id: string }>).map((r) => r.user_id).filter(Boolean))];
  const { data: profiles } = await sb.from('profiles').select('id, email').in('id', ids);
  return ((profiles ?? []) as Array<{ id: string; email: string | null }>)
    .filter((p) => typeof p.email === 'string' && p.email.includes('@'))
    .map((p) => ({ id: p.id, email: p.email as string }));
}

/**
 * Sends one alert to every platform admin if this process wins the 6-hour
 * slot. Never throws. Returns how many mails went out (0 when the slot was
 * taken, nobody is an admin, or no mail could be sent).
 */
export async function sendAiHealthAlert(config: ServerConfig, input: AiAlertInput, now = Date.now()): Promise<number> {
  try {
    if (!(await claimAiAlertSlot(config, input.provider, input.model, now))) return 0;
    const admins = await platformAdmins(config);
    if (!admins.length) {
      await releaseAiAlertSlot(config, input.provider, input.model, now);
      return 0;
    }
    const [{ sendPlatformEmail, resolveEmailScope }, { operatorLocale }, { resolveAppBaseUrl }] = await Promise.all([
      import('../email/index.js'),
      import('../operatorLocale.js'),
      import('../auth-email.js'),
    ]);
    let base = '';
    try {
      base = await resolveAppBaseUrl(config);
    } catch {
      base = '';
    }
    const link = `${base}/admin/providers?type=ai`;
    let sent = 0;
    for (const admin of admins) {
      const preferred = await operatorLocale(config, admin.id).catch(() => 'en');
      const scope = await resolveEmailScope(config, preferred).catch(() => null);
      const locale = scope?.locales[0] ?? 'en';
      // The template's own text only while its row is missing (before 307b).
      const fallback = composeAiAlertMail(input, locale, link);
      const result = await sendPlatformEmail(config, {
        to: admin.email,
        subject: fallback.subject,
        text: fallback.text,
        html: fallback.html,
        templateSlug: 'ai_model_alert',
        templateData: { action_url: link, ...alertValues(input, locale) },
        // The core picks the row's language at send time: every language's words.
        localizedData: alertLocalized(input),
        locale,
        category: 'transactional',
      }).catch(() => null);
      if (result?.success) sent += 1;
    }
    console.warn(`[ai-alert] ${input.kind} ${input.provider}/${input.model}: told ${sent} of ${admins.length} platform admin(s)`);
    // Nobody was told (no provider, every send refused): give the slot back,
    // so the next mark tries again instead of staying silent for 6 h.
    if (sent === 0) await releaseAiAlertSlot(config, input.provider, input.model, now);
    return sent;
  } catch (err) {
    console.warn('[ai-alert] alert failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}

export interface ActiveAiAlert {
  kind: AiAlertKind;
  provider: string;
  model: string;
  until: string | null;
  since: string | null;
  inChain: boolean;
}

/** The marks the dashboard banner shows: alert-worthy and not over yet. Empty before 307. */
export async function activeAiAlerts(config: ServerConfig, now = Date.now()): Promise<ActiveAiAlert[]> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('ai_model_health')
    .select('provider, model_key, state, failure_class, cooldown_until, last_failure_at');
  if (error) return [];
  const { data: routingRow } = await sb.from('app_runtime_config').select('value').eq('key', 'ai_model_routing').maybeSingle();
  const chain = ((routingRow as { value?: { chain?: Array<{ provider?: string; model?: string }> } } | null)?.value?.chain ?? []);
  const out: ActiveAiAlert[] = [];
  for (const r of (data ?? []) as Array<Record<string, string | null>>) {
    const kind = aiAlertKind({ model: String(r.model_key), state: String(r.state), failureClass: r.failure_class });
    if (!kind) continue;
    const until = r.cooldown_until ? Date.parse(r.cooldown_until) : NaN;
    if (!Number.isFinite(until) || until <= now) continue;
    const provider = String(r.provider);
    const model = String(r.model_key);
    out.push({
      kind, provider, model, until: r.cooldown_until, since: r.last_failure_at,
      inChain: chain.some((c) => c.provider === provider && (model === '*' || c.model === model)),
    });
  }
  return out.sort((a, b) => Number(b.inChain) - Number(a.inChain));
}
