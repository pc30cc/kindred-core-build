/**
 * The words of the AI health alert (owner decision 8), per language: the
 * values of the stored template `ai_model_alert` (migration 307b) and the
 * mail's own text while that row is missing. No I/O here: the email
 * template catalog's preview reads it too (server/services/email/
 * templateCatalog.ts). No brand name (the email core fills {brand}); never a
 * key: the provider's error is redacted again and cut short.
 */
import { redactSecrets } from '../../lib/redactSecrets.js';
import { catalogProvider } from '../../../shared/ai/modelCatalog.js';

export type AiAlertKind = 'model_dead' | 'auth' | 'quota';

export interface AiAlertInput {
  kind: AiAlertKind;
  provider: string;
  model: string;
  lastError?: string | null;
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


const LOCALES: readonly AlertLocale[] = ['fa', 'en', 'tr'];

function localeOf(locale: string): AlertLocale {
  return (LOCALES as readonly string[]).includes(locale) ? (locale as AlertLocale) : 'en';
}

/** The template's values in one language: {alert_title}, {what}, {todo}, {last_error}. */
export function aiAlertValues(input: AiAlertInput, locale: string): { alert_title: string; what: string; todo: string; last_error: string } {
  const w = AI_ALERT_WORDS[localeOf(locale)];
  const vars = { provider: catalogProvider(input.provider)?.label ?? input.provider, model: input.model === '*' ? '' : input.model };
  const error = input.lastError ? redactSecrets(input.lastError).slice(0, 300) : '';
  return {
    alert_title: fill(w.subject[input.kind], vars).trim(),
    what: fill(w.what[input.kind], vars),
    todo: fill(w.todo[input.kind], vars),
    last_error: error ? `${w.lastError} ${error}` : '',
  };
}

/** Every language's values, for the email core to take the one it sends in. */
export function aiAlertLocalizedValues(input: AiAlertInput): Record<string, Record<string, string>> {
  return {
    fa: aiAlertValues(input, 'fa'),
    en: aiAlertValues(input, 'en'),
    tr: aiAlertValues(input, 'tr'),
  };
}
