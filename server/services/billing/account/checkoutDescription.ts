/**
 * What a gateway is told a payment is for, and so what the payer reads on its
 * page: the brand's name and the purpose, in the workspace's language
 * ("Brand: Plan renewal"). Ids are never part of it; no lookup reads it.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { getBillingRegion } from '../edition.js';

export type CheckoutPurpose = 'topup' | 'plan' | 'renewal' | 'upgrade' | 'ai_pack';

const PURPOSES: Record<string, Record<CheckoutPurpose, string>> = {
  fa: { topup: 'افزایش اعتبار حساب', plan: 'خرید پلن', renewal: 'تمدید پلن', upgrade: 'ارتقای پلن', ai_pack: 'اعتبار هوش مصنوعی' },
  en: { topup: 'Account credit', plan: 'Plan purchase', renewal: 'Plan renewal', upgrade: 'Plan upgrade', ai_pack: 'AI credit' },
  tr: { topup: 'Hesap bakiyesi', plan: 'Plan satın alma', renewal: 'Plan yenileme', upgrade: 'Plan yükseltme', ai_pack: 'Yapay zekâ kredisi' },
};

const base = (tag: unknown) => (typeof tag === 'string' ? tag.trim().toLowerCase().split('-')[0] : '');

/** Never throws: a description is no reason to stop a payment. */
export async function checkoutDescription(config: ServerConfig, workspaceId: string, purpose: CheckoutPurpose): Promise<string> {
  let locale = 'en';
  let brand = '';
  try {
    const sb = getServiceClient(config);
    const [{ data: workspace }, { data: names }, { edition }] = await Promise.all([
      sb.from('workspaces').select('default_locale').eq('id', workspaceId).maybeSingle(),
      sb.from('platform_branding_localized').select('locale, platform_name'),
      getBillingRegion(config),
    ]);
    const own = base((workspace as { default_locale?: unknown } | null)?.default_locale);
    locale = own in PURPOSES ? own : edition === 'iran' ? 'fa' : 'en';
    const nameIn = (wanted: string) => {
      const row = ((names ?? []) as Array<{ locale?: unknown; platform_name?: unknown }>).find((r) => base(r.locale) === wanted);
      return typeof row?.platform_name === 'string' ? row.platform_name.trim() : '';
    };
    brand = nameIn(locale) || nameIn('en');
  } catch (e) {
    console.warn(`[billing-account] checkout description without the brand: ${e instanceof Error ? e.message : String(e)}`);
  }
  const words = PURPOSES[locale][purpose];
  return brand ? `${brand}: ${words}` : words;
}
