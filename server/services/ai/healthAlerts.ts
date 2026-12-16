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
 *     registry, the suppression list, the brand's layout).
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
import { redactSecrets } from '../../lib/redactSecrets.js';
import { isAiCatalogSchemaMissing } from './providerStore.js';
import { catalogProvider } from '../../../shared/ai/modelCatalog.js';

export const AI_ALERT_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type AiAlertKind = 'model_dead' | 'auth' | 'quota';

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

type AlertLocale = 'en' | 'fa' | 'tr';

interface AlertWords {
  subject: Record<AiAlertKind, string>;
  what: Record<AiAlertKind, string>;
  todo: Record<AiAlertKind, string>;
  lastError: string;
  open: string;
  footer: string;
}

/**
 * The alert mail, per language. {provider} and {model} are filled with the
 * vendor's name and the model id (Latin). No brand name: the layout adds
 * the platform's.
 */
export const AI_ALERT_WORDS: Record<AlertLocale, AlertWords> = {
  en: {
    subject: {
      model_dead: 'AI model not answering: {provider} {model}',
      auth: 'AI provider key rejected: {provider}',
      quota: 'AI provider out of quota: {provider}',
    },
    what: {
      model_dead: '{provider} refused the model {model} (retired, unknown or incompatible). The AI is skipping it and answering with the next model in the routing chain.',
      auth: '{provider} rejected the platform\'s API key. Every model of this provider is skipped until the key works again.',
      quota: 'The platform\'s {provider} account has run out of quota or credit. Every model of this provider is skipped until it is topped up.',
    },
    todo: {
      model_dead: 'Open Super Admin → Providers → AI → Routing and replace {model} with a model that has a price; then clear its mark under Health.',
      auth: 'Open Super Admin → Providers → AI → Providers, save a valid key for {provider} and press Test.',
      quota: 'Top up the {provider} account, then clear the provider\'s mark under Super Admin → Providers → AI → Health.',
    },
    lastError: 'Last error:',
    open: 'Open Providers → AI',
    footer: 'You receive this because you are a platform admin. At most one message per model or provider every 6 hours.',
  },
  fa: {
    subject: {
      model_dead: 'مدل هوش مصنوعی پاسخ نمی‌دهد: {provider} {model}',
      auth: 'کلید ارائه‌دهندهٔ هوش مصنوعی رد شد: {provider}',
      quota: 'سهمیهٔ ارائه‌دهندهٔ هوش مصنوعی تمام شد: {provider}',
    },
    what: {
      model_dead: '{provider} مدل {model} را نپذیرفت (بازنشسته، ناشناخته یا ناسازگار). هوش مصنوعی از آن رد می‌شود و با مدل بعدی زنجیرهٔ مسیریابی پاسخ می‌دهد.',
      auth: '{provider} کلید API پلتفرم را رد کرد. همهٔ مدل‌های این ارائه‌دهنده تا درست شدن کلید رد می‌شوند.',
      quota: 'سهمیه یا اعتبار حساب پلتفرم نزد {provider} تمام شده است. همهٔ مدل‌های این ارائه‌دهنده تا شارژ حساب رد می‌شوند.',
    },
    todo: {
      model_dead: 'در سوپر ادمین ← ارائه‌دهندگان ← هوش مصنوعی ← مسیریابی، مدل {model} را با مدلی که قیمت دارد جایگزین کنید؛ سپس در بخش سلامت وضعیتش را پاک کنید.',
      auth: 'در سوپر ادمین ← ارائه‌دهندگان ← هوش مصنوعی ← ارائه‌دهندگان، کلید معتبر {provider} را ذخیره و «آزمایش» را بزنید.',
      quota: 'حساب {provider} را شارژ کنید و سپس در سوپر ادمین ← ارائه‌دهندگان ← هوش مصنوعی ← سلامت، وضعیت ارائه‌دهنده را پاک کنید.',
    },
    lastError: 'آخرین خطا:',
    open: 'باز کردن ارائه‌دهندگان ← هوش مصنوعی',
    footer: 'این پیام را چون مدیر پلتفرم هستید دریافت می‌کنید. برای هر مدل یا ارائه‌دهنده حداکثر یک پیام در هر ۶ ساعت.',
  },
  tr: {
    subject: {
      model_dead: 'Yapay zekâ modeli yanıt vermiyor: {provider} {model}',
      auth: 'Yapay zekâ sağlayıcı anahtarı reddedildi: {provider}',
      quota: 'Yapay zekâ sağlayıcısının kotası bitti: {provider}',
    },
    what: {
      model_dead: '{provider}, {model} modelini reddetti (kullanımdan kalkmış, bilinmiyor veya uyumsuz). Yapay zekâ onu atlıyor ve yönlendirme zincirindeki sonraki modelle yanıt veriyor.',
      auth: '{provider}, platformun API anahtarını reddetti. Anahtar yeniden çalışana kadar bu sağlayıcının tüm modelleri atlanır.',
      quota: 'Platformun {provider} hesabının kotası veya kredisi bitti. Hesap doldurulana kadar bu sağlayıcının tüm modelleri atlanır.',
    },
    todo: {
      model_dead: 'Süper Yönetici → Sağlayıcılar → Yapay zekâ → Yönlendirme bölümünde {model} modelini fiyatı olan bir modelle değiştirin; ardından Sağlık bölümünde işaretini temizleyin.',
      auth: 'Süper Yönetici → Sağlayıcılar → Yapay zekâ → Sağlayıcılar bölümünde {provider} için geçerli bir anahtar kaydedin ve Test et\'e basın.',
      quota: '{provider} hesabını doldurun, ardından Süper Yönetici → Sağlayıcılar → Yapay zekâ → Sağlık bölümünde sağlayıcının işaretini temizleyin.',
    },
    lastError: 'Son hata:',
    open: 'Sağlayıcılar → Yapay zekâ\'yı aç',
    footer: 'Bunu platform yöneticisi olduğunuz için alıyorsunuz. Her model veya sağlayıcı için 6 saatte en fazla bir mesaj.',
  },
};

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(provider|model)\}/g, (_, k: string) => vars[k] ?? '');
}

export interface AiAlertInput {
  kind: AiAlertKind;
  provider: string;
  model: string;
  lastError?: string | null;
}

/** The mail for one alert in one language: subject, text and HTML. No key ever: the error is redacted again here. */
export function composeAiAlertMail(input: AiAlertInput, locale: string, link: string): { subject: string; text: string; html: string } {
  const w = AI_ALERT_WORDS[(['en', 'fa', 'tr'].includes(locale) ? locale : 'en') as AlertLocale];
  const vars = { provider: catalogProvider(input.provider)?.label ?? input.provider, model: input.model === '*' ? '' : input.model };
  const subject = fill(w.subject[input.kind], vars).trim();
  const what = fill(w.what[input.kind], vars);
  const todo = fill(w.todo[input.kind], vars);
  const error = input.lastError ? redactSecrets(input.lastError).slice(0, 300) : '';
  const text = [what, '', todo, ...(error ? ['', `${w.lastError} ${error}`] : []), '', `${w.open}: ${link}`, '', w.footer].join('\n');
  const dir = locale === 'fa' ? 'rtl' : 'ltr';
  const html = `<div dir="${dir}">`
    + `<p>${escapeHtml(what)}</p><p>${escapeHtml(todo)}</p>`
    + (error ? `<p><strong>${escapeHtml(w.lastError)}</strong> <span dir="ltr">${escapeHtml(error)}</span></p>` : '')
    + `<p><a href="${escapeHtml(link)}">${escapeHtml(w.open)}</a></p>`
    + `<p style="color:#888;font-size:12px">${escapeHtml(w.footer)}</p></div>`;
  return { subject, text, html };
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
    if (!admins.length) return 0;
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
      const mail = composeAiAlertMail(input, locale, link);
      const result = await sendPlatformEmail(config, {
        to: admin.email, subject: mail.subject, text: mail.text, html: mail.html, locale, category: 'transactional',
      }).catch(() => null);
      if (result?.success) sent += 1;
    }
    console.warn(`[ai-alert] ${input.kind} ${input.provider}/${input.model}: told ${sent} of ${admins.length} platform admin(s)`);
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
