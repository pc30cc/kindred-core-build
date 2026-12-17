/**
 * What an AI conversation costs the CUSTOMER, in their terms: the inputs of
 * shared/ai/conversationCost.ts (FX USD→IRR, the sell multiplier, the token
 * profile) and the conversion from the AI wallet's unit (IRR) to a currency.
 *
 * Used by the Super Admin's model list (server/routes/adminAiModels.ts: the
 * edition's currency) and the workspace's model card
 * (server/routes/ai-agent/modelChoice.ts: the account's currency). A display
 * estimate, never a charge.
 *
 * Currency rules (docs/design/2026-12-16-ai-models.md §2.3): IRR in Iran (the
 * panel shows Toman); elsewhere USD or TRY through billing_ai_wallet_rate,
 * never Rial or Toman.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { getPlatformEdition, getPlatformRegionMode } from '../platformRegion.js';
import { resolveFx, resolveSellPolicy } from '../ai-billing/rates.js';
import { aiWalletRate } from '../billing/account/aiPacks.js';
import { currencyForEditionRegion, isRialCurrency } from '../../../shared/edition.js';
import { profileInUse, readStoredProfile, type ConversationProfile } from '../../../shared/ai/conversationCost.js';

/** What the customer pays, in the edition's or the account's terms. */
export interface PriceContext {
  edition: 'iran' | 'international';
  /** IRR in Iran (shown as Toman), else the region's or the account's currency. */
  currency: string;
  fxUsdToIrr: string | null;
  multiplier: string | null;
  /** AI wallet units (IRR) per one unit of `currency`; 1 for IRR. Null when missing. */
  walletRate: number | null;
}

/**
 * FX and the sell multiplier. With a workspace, the multiplier its billing
 * charges: its own WORKSPACE policy, else the GLOBAL one (rates.ts
 * resolveSellPolicy, the same lookup a Run freezes). Without one, the GLOBAL
 * policy (the Super Admin's edition-wide list).
 */
export async function fxAndMultiplier(
  config: ServerConfig,
  workspaceId?: string | null,
): Promise<{ fxUsdToIrr: string | null; multiplier: string | null }> {
  const fx = await resolveFx(config, 'USD', 'IRR');
  let multiplier: unknown;
  if (workspaceId) {
    multiplier = (await resolveSellPolicy(config, workspaceId))?.multiplier;
  } else {
    const { data: policy } = await getServiceClient(config)
      .from('ai_sell_policies').select('multiplier').eq('scope', 'GLOBAL').is('effective_to', null).maybeSingle();
    multiplier = (policy as { multiplier?: unknown } | null)?.multiplier;
  }
  return {
    fxUsdToIrr: fx?.rate ?? null,
    multiplier: multiplier === null || multiplier === undefined ? null : String(multiplier),
  };
}

/**
 * The price context of a currency (IRR: rate 1; anything else through
 * billing_ai_wallet_rate). `workspaceId`: price for that workspace, with the
 * sell multiplier its billing charges (its WORKSPACE policy, else GLOBAL);
 * omitted, the GLOBAL multiplier (edition-wide figures).
 */
export async function priceContextFor(
  config: ServerConfig,
  currency: string,
  knownEdition?: PriceContext['edition'],
  workspaceId?: string | null,
): Promise<PriceContext> {
  const edition = knownEdition ?? (await getPlatformEdition(config));
  const code = currency.toUpperCase();
  const [{ fxUsdToIrr, multiplier }, walletRate] = await Promise.all([
    fxAndMultiplier(config, workspaceId),
    isRialCurrency(code) ? Promise.resolve(1) : aiWalletRate(config, code),
  ]);
  return { edition, currency: isRialCurrency(code) ? 'IRR' : code, fxUsdToIrr, multiplier, walletRate };
}

/** The edition's own currency (the Super Admin's view). Throws EditionUnavailableError for an unknown edition. */
export async function priceContext(config: ServerConfig): Promise<PriceContext> {
  const edition = await getPlatformEdition(config);
  let regionMode: unknown = null;
  try {
    regionMode = await getPlatformRegionMode(config);
  } catch {
    regionMode = null;
  }
  return priceContextFor(config, currencyForEditionRegion(edition, regionMode), edition);
}

/** An IRR amount in the context's currency: IRR as is (the panel shows Toman), else ÷ wallet rate. */
export function inCurrency(irr: number | null, pc: PriceContext): number | null {
  if (irr === null) return null;
  if (pc.currency === 'IRR') return irr;
  if (!pc.walletRate) return null;
  return Math.round((irr / pc.walletRate) * 1e6) / 1e6;
}

/**
 * The conversation profile every customer figure uses (shared/ai/conversationCost.ts
 * profileInUse): the saved measured profile once the Super Admin's switch is
 * on and its sample meets the minimum, else the assumed one. `measured` says
 * which. A failed read is the assumed profile (an estimate must load).
 */
export async function readConversationProfile(config: ServerConfig): Promise<{ profile: ConversationProfile; measured: boolean }> {
  const { data, error } = await getServiceClient(config)
    .from('app_runtime_config').select('value').eq('key', 'ai_conversation_profile').maybeSingle();
  return profileInUse(error ? null : readStoredProfile((data as { value?: unknown } | null)?.value));
}
