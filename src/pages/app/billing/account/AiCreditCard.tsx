/**
 * The AI credit card of the billing page (simple billing phase 5,
 * docs/billing/SIMPLE_BILLING.md): what the AI wallet holds, in the account
 * currency (Toman in Iran), split into the plan's monthly credit (until its
 * end) and purchased credit (which never expires), and the credit packs
 * Super Admin sells.
 *
 * Packs are sold only while AI billing is ENFORCED: in METER_ONLY the card is
 * not shown at all. Without an exchange rate no amount is shown and nothing
 * is offered. A pack is bought from the balance with one confirmation; when
 * the balance is short the same dialog pays the difference online
 * (PayOnlineDialog, purpose 'ai_pack'). The server decides every amount: the
 * page sends the price it showed, and a pack changed meanwhile is refused
 * (QUOTE_CHANGED) with the card as it is now.
 *
 * On a plan without AI (plan_has_ai false) no pack is offered, since its
 * credit could not be used: whoever manages billing gets a short card that
 * opens the plans on their AI tab. Credit already held is shown, with a line
 * that it is kept until the plan has AI again.
 *
 * "≈ N conversations" (the wallet now and each pack) and the cost of one
 * conversation always follow the workspace's model, as the server estimates
 * them (server/services/ai/conversationPricing.ts: the model at the profile
 * in use, one rule with the website; the fixed basis answers only when an
 * input is missing), so they agree with the model card. The money stays in the
 * account currency (Toman in Iran; USD or TRY elsewhere).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n';
import { accountBillingApi, type AccountView, type AiPack, type AiSection } from '@/lib/accountBillingApi';
import { toast } from '@/lib/toast';
import { billingDate, money } from '../shared';
import { bonusPercent, packLabel } from '../../../../../shared/aiPacks';
import type { PayOnlineRequest } from './PayOnlineDialog';
import { accountErrorText, aiSectionOf, newPurchaseKey } from './accountUi';
import { TLatin } from '@/features/aiModels/shared';

/** Refusals after which the card shows what is on offer now. */
const REDRAW = new Set(['QUOTE_CHANGED', 'AI_PACK_NOT_AVAILABLE', 'AI_PACK_PLAN_REQUIRED', 'AI_PACKS_UNAVAILABLE', 'AI_CREDIT_UNAVAILABLE']);

type Chosen = { pack: AiPack; key: string; online: boolean };

/**
 * The price of one conversation, from the server's UNROUNDED minor units:
 * never floored (a price is not a balance). Rial is shown as the page's
 * Toman; other currencies keep up to 4 decimals of the major unit, so
 * $0.0026 reads "$0.0026", as the model card shows it. Hidden (null) only
 * when it would read as zero: under 0.005 of a minor unit (0.00005 of the
 * major one) for USD/TRY, or under 5 Rial (0 Toman) for IRR.
 */
function unitPrice(
  costMinor: number | null | undefined,
  currency: string,
  locale: string,
  amount: (minor: number) => string,
): string | null {
  if (typeof costMinor !== 'number' || !Number.isFinite(costMinor)) return null;
  if (currency.toUpperCase() === 'IRR') return costMinor < 5 ? null : amount(Math.round(costMinor));
  if (costMinor < 0.005) return null;
  const tag = locale === 'fa' ? 'fa-IR' : locale === 'tr' ? 'tr-TR' : 'en-US';
  return new Intl.NumberFormat(tag, {
    style: 'currency', currency: currency.toUpperCase(), minimumFractionDigits: 2, maximumFractionDigits: 4,
  }).format(costMinor / 100);
}

/** A whole number in the page language's digits (Persian digits in fa, as the amounts beside it). */
function localNumber(n: number, locale: string): string {
  const tag = locale === 'fa' ? 'fa-IR' : locale === 'tr' ? 'tr-TR' : 'en-US';
  return new Intl.NumberFormat(tag).format(n);
}

export default function AiCreditCard({
  workspaceId,
  view,
  version = 0,
  locked = false,
  onChanged,
  onPayOnline,
  onSeeAiPlans,
}: {
  workspaceId: string;
  /** The account: its balance (what a pack is paid from) and whether this member can buy. */
  view: Pick<AccountView, 'balance_minor' | 'can_manage' | 'currency'>;
  /** Changes when the page reloaded after a payment or a plan change: the card reads its section again. */
  version?: number;
  /** Nothing can be bought meanwhile (the account currency is being changed). */
  locked?: boolean;
  /** A pack was bought: the page reloads the balance and the history. */
  onChanged: () => void;
  onPayOnline: (request: PayOnlineRequest) => void;
  /** Opens the plans on the ones with AI. */
  onSeeAiPlans?: () => void;
}) {
  const { t, locale } = useTranslation();
  const [section, setSection] = useState<AiSection | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the latest read is shown (a slow answer never overwrites a newer one).
  const reads = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++reads.current;
    try {
      const next = await accountBillingApi.ai(workspaceId);
      if (id === reads.current) setSection(next);
    } catch {
      // The AI card is an extra: the rest of the page works without it.
    }
  }, [workspaceId]);

  useEffect(() => {
    void refresh();
    return () => {
      // Unmounted (or another workspace): answers still on their way are dropped.
      reads.current += 1;
    };
  }, [refresh, version]);

  if (!section || section.mode !== 'ENFORCED') return null;

  const currency = section.currency;
  const amount = (minor: number) => money(minor, locale, currency);
  const display = section.display;
  const packs = view.can_manage && section.sellable && display ? section.packs : [];
  const noAi = section.plan_has_ai === false;
  // What the credit would answer means nothing while the plan has no AI.
  const conv = noAi ? null : section.conversations ?? null;
  const count = (n: number) => localNumber(n, locale);
  const nameOf = (pack: AiPack) => packLabel(pack, locale, t('billing.account.ai.packCredit', { credit: amount(pack.credit_minor) }));

  const open = (pack: AiPack) => {
    setError(null);
    // One key per purchase: a retry after a lost answer buys once.
    setChosen({ pack, key: newPurchaseKey(), online: view.balance_minor < pack.price_minor });
  };

  const close = () => {
    if (busy) return;
    setChosen(null);
    setError(null);
  };

  const payOnline = (pack: AiPack) => {
    setChosen(null);
    setError(null);
    onPayOnline({
      purpose: 'ai_pack',
      packId: pack.id,
      priceMinor: pack.price_minor,
      balanceMinor: view.balance_minor,
      expectedPriceMinor: pack.price_minor,
      title: t('billing.account.ai.payOnlineTitle', { pack: nameOf(pack) }),
    });
  };

  const buy = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const result = await accountBillingApi.buyAiPack(workspaceId, {
        packId: chosen.pack.id,
        expectedPriceMinor: chosen.pack.price_minor,
        key: chosen.key,
      });
      setChosen(null);
      toast.success(t('billing.account.ai.bought', { credit: money(result.credit_minor, locale, result.currency || currency) }));
      onChanged();
      void refresh();
    } catch (e) {
      const code = String((e as { code?: unknown } | null)?.code ?? '');
      const text = accountErrorText(e, t);
      if (REDRAW.has(code)) {
        // The pack, its price, the rate or the mode changed: show what is on offer now.
        setChosen(null);
        toast.error(text);
        const fresh = aiSectionOf<AiSection>(e);
        if (fresh) setSection(fresh);
        else void refresh();
      } else if (code === 'INSUFFICIENT_BALANCE') {
        // The balance went down meanwhile (another tab, a renewal): pay the difference online.
        setChosen((c) => (c ? { ...c, online: true } : c));
        setError(text);
        onChanged();
      } else {
        setError(text);
      }
    } finally {
      setBusy(false);
    }
  };

  const pack = chosen?.pack ?? null;
  const shortfall = pack ? Math.max(pack.price_minor - view.balance_minor, 0) : 0;
  const online = Boolean(chosen && (chosen.online || shortfall > 0));

  const seePlans = noAi && view.can_manage && onSeeAiPlans && (
    <Button variant="outline" onClick={onSeeAiPlans} disabled={locked} data-testid="ai-see-plans">
      {t('billing.account.ai.seePlans')}
    </Button>
  );

  if (noAi && section.wallet.available <= 0) {
    if (!seePlans) return null;
    return (
      <Card data-testid="ai-plan-card">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-6">
          <div className="min-w-0 space-y-1">
            <p className="flex items-center gap-2 text-sm font-medium text-foreground">
              <Sparkles className="h-4 w-4" aria-hidden />
              {t('billing.account.ai.noAiTitle')}
            </p>
            <p className="text-sm text-muted-foreground">{t('billing.account.ai.noAiBody')}</p>
          </div>
          {seePlans}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid="ai-credit-card">
      <CardHeader className="pb-2">
        <CardDescription className="flex items-center gap-2">
          <Sparkles className="h-4 w-4" aria-hidden />
          {t('billing.account.ai.title')}
        </CardDescription>
        {display && (
          <>
            <CardTitle className="text-3xl tabular-nums" data-testid="ai-available">
              {amount(display.available_minor)}
            </CardTitle>
            <p className="text-xs text-muted-foreground">{t(noAi ? 'billing.account.ai.held' : 'billing.account.ai.available')}</p>
            {conv && (
              <p className="text-xs text-muted-foreground" data-testid="ai-conversations">
                {conv.model
                  ? (
                    // The model name stays Latin (never Persian digits).
                    <TLatin
                      text={(v) => t('billing.account.ai.conversationsAvailableModel', { count: count(conv.available), model: v.model })}
                      values={{ model: conv.model }}
                    />
                  )
                  : t('billing.account.ai.conversationsAvailable', { count: count(conv.available) })}
                {unitPrice(conv.cost_minor, currency, locale, amount) && (
                  <span data-testid="ai-conversation-cost">
                    {' · '}
                    {t('billing.account.ai.conversationCost', { amount: unitPrice(conv.cost_minor, currency, locale, amount)! })}
                  </span>
                )}
              </p>
            )}
          </>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {!display ? (
          <p className="text-sm text-muted-foreground" data-testid="ai-unavailable">{t('billing.account.ai.unavailable')}</p>
        ) : (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {display.plan_remaining_minor > 0 && (
              <li data-testid="ai-plan-part">
                {section.plan_expires_at
                  ? t('billing.account.ai.planPart', {
                    amount: amount(display.plan_remaining_minor),
                    date: billingDate(section.plan_expires_at, locale),
                  })
                  : t('billing.account.ai.planPartNoDate', { amount: amount(display.plan_remaining_minor) })}
              </li>
            )}
            <li data-testid="ai-purchased-part">
              {t('billing.account.ai.purchasedPart', { amount: amount(display.purchased_remaining_minor) })}
            </li>
          </ul>
        )}

        {noAi && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground" data-testid="ai-credit-kept">{t('billing.account.ai.keptWithoutAi')}</p>
            {seePlans}
          </div>
        )}

        {packs.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-sm font-medium text-foreground">{t('billing.account.ai.packsTitle')}</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {packs.map((p) => {
                const bonus = bonusPercent(p);
                const labelled = Boolean(packLabel(p, locale, ''));
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`ai-pack-${p.id}`}
                    disabled={locked}
                    onClick={() => open(p)}
                    className="flex flex-col items-start gap-1 rounded-lg border bg-card p-3 text-start transition-colors hover:border-primary hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{nameOf(p)}</span>
                      {bonus > 0 && (
                        <Badge variant="secondary" data-testid={`ai-pack-bonus-${p.id}`}>
                          {t('billing.account.ai.bonus', { percent: localNumber(bonus, locale) })}
                        </Badge>
                      )}
                    </span>
                    {labelled && (
                      <span className="text-xs text-muted-foreground">
                        {t('billing.account.ai.packCredit', { credit: amount(p.credit_minor) })}
                      </span>
                    )}
                    {typeof conv?.packs[p.id] === 'number' && conv.packs[p.id] > 0 && (
                      <span className="text-xs text-muted-foreground" data-testid={`ai-pack-conversations-${p.id}`}>
                        {t('billing.account.ai.packConversations', { count: count(conv.packs[p.id]) })}
                      </span>
                    )}
                    <span className="text-sm font-semibold tabular-nums text-foreground">{amount(p.price_minor)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>

      <Dialog open={Boolean(chosen)} onOpenChange={(next) => !next && close()}>
        <DialogContent className="sm:max-w-md" data-testid="ai-pack-confirm">
          <DialogHeader>
            <DialogTitle>{t('billing.account.ai.confirmTitle')}</DialogTitle>
            <DialogDescription>
              {pack ? t('billing.account.ai.confirmBody', { price: amount(pack.price_minor), credit: amount(pack.credit_minor) }) : ''}
            </DialogDescription>
          </DialogHeader>
          {pack && !online && (
            <p className="rounded-md bg-muted/50 p-3 text-sm tabular-nums" data-testid="ai-pack-balance-after">
              {t('billing.account.ai.balanceAfter', { amount: amount(view.balance_minor - pack.price_minor) })}
            </p>
          )}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={busy}>
              {t('billing.common.cancel')}
            </Button>
            {pack && online ? (
              <Button onClick={() => payOnline(pack)} disabled={busy} data-testid="ai-pack-pay-online">
                {t('billing.account.ai.payOnline')}
              </Button>
            ) : (
              <Button onClick={() => void buy()} disabled={busy || !pack} data-testid="ai-pack-buy">
                {busy && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden />}
                {t('billing.account.ai.buy')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
