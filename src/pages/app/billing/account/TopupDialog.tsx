/**
 * Top up the account balance: the amount (in the units people read), the
 * payment method, and — when the edition has VAT for this currency — the
 * VAT line and the total. The server recomputes all of it; this only shows
 * what will be charged.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Building2, CreditCard, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useIsGlobalAdmin } from '@/hooks/useAdmin';
import { useTranslation } from '@/i18n';
import { parsePlanPriceInput, planPriceDecimals } from '@/lib/planPrice';
import { toast } from '@/lib/toast';
import { accountBillingApi, type AccountGateway, type CardTransferAccount } from '@/lib/accountBillingApi';
import { cn } from '@/lib/utils';
import { money } from '../shared';
import { ADMIN_TEST_TOPUP, TOPUP_LIMITS, chargeFor, topupAmountProblem } from '../../../../../shared/simpleBilling';
import { isPaddleProvider } from '../../../../../shared/testGateways';
import GatewayPicker from './GatewayPicker';
import CardTransferStep from './CardTransferStep';
import {
  QUICK_TOPUPS,
  accountErrorText,
  billingReturnOrigin,
  followCheckout,
  isCryptoGateway,
  toDisplayAmount,
  toMinorAmount,
} from './accountUi';

export interface TopupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  slug: string;
  currency: string;
  vatPercent: number | null;
  gateways: AccountGateway[];
  onCurrencyChanged?: () => void;
  /** The edition the server reports for this account ('international' abroad). */
  edition?: string | null;
  /** Opens with this amount filled in (what a change is missing), never below the minimum. */
  initialAmountMinor?: number | null;
  /** Iranian edition: the bank account for a card-to-card top-up, when on. */
  cardTransfer?: CardTransferAccount | null;
  /** A card-to-card receipt was submitted (the page refreshes its list). */
  onCardTransferSubmitted?: () => void;
}

export default function TopupDialog({
  open,
  onOpenChange,
  workspaceId,
  slug,
  currency,
  vatPercent,
  gateways,
  onCurrencyChanged,
  initialAmountMinor = null,
  edition = null,
  cardTransfer = null,
  onCardTransferSubmitted,
}: TopupDialogProps) {
  const { t, locale, dir } = useTranslation();
  const [raw, setRaw] = useState('');
  // Online through a gateway, or card to card (Iranian edition, when on).
  const [method, setMethod] = useState<'online' | 'card'>(gateways.length || !cardTransfer ? 'online' : 'card');
  const [step, setStep] = useState<'amount' | 'transfer'>('amount');
  // Afresh each time the dialog opens, and only then: the page behind it reads
  // the account again while a transfer's details are being typed.
  const wasOpen = useRef(false);
  const hasGateways = gateways.length > 0;
  const hasCardTransfer = Boolean(cardTransfer);
  useEffect(() => {
    const opened = open && !wasOpen.current;
    wasOpen.current = open;
    if (opened) setStep('amount');
    // A method that is no longer offered is not kept.
    if (opened || !hasCardTransfer) setMethod(hasGateways || !hasCardTransfer ? 'online' : 'card');
    else if (!hasGateways) setMethod('card');
    if (!hasCardTransfer) setStep('amount');
  }, [open, hasGateways, hasCardTransfer]);

  useEffect(() => {
    if (!open || !initialAmountMinor || initialAmountMinor <= 0) return;
    const wanted = Math.max(initialAmountMinor, TOPUP_LIMITS[currency]?.min ?? 0);
    // Rounded up to what can be typed, so it never falls short.
    const factor = 10 ** planPriceDecimals(currency);
    setRaw(String(Math.ceil(toDisplayAmount(wanted, currency) * factor - 1e-6) / factor));
  }, [open, initialAmountMinor, currency]);
  const [provider, setProvider] = useState<string>(gateways[0]?.provider_name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const limits = TOPUP_LIMITS[currency];
  // A platform Super Admin, abroad, can pay one unit to try a live gateway.
  const { data: isGlobalAdmin } = useIsGlobalAdmin();
  const adminTestMinor = isGlobalAdmin && edition === 'international' ? ADMIN_TEST_TOPUP[currency] ?? null : null;
  const display = parsePlanPriceInput(raw);
  const minor = display === null ? null : toMinorAmount(display, currency);
  const problem = minor === null ? (raw.trim() ? 'TOPUP_AMOUNT_INVALID' : null) : topupAmountProblem(minor, currency, { adminTest: adminTestMinor !== null });
  const charge = useMemo(() => (minor && !problem ? chargeFor(minor, vatPercent) : null), [minor, problem, vatPercent]);
  const chosen = gateways.find((g) => g.provider_name === provider) ?? gateways[0];

  const pay = async () => {
    if (!minor || problem || !chosen) return;
    setBusy(true);
    setError(null);
    try {
      const callbackUrl = `${billingReturnOrigin()}/${slug}/billing`;
      const res = await accountBillingApi.topup(workspaceId, {
        amountMinor: minor,
        currency,
        providerName: chosen.provider_name,
        callbackUrl,
      });
      await followCheckout(res, {
        locale,
        closeDialog: () => {
          setBusy(false);
          onOpenChange(false);
        },
        onError: (e) => toast.error(accountErrorText(e, t)),
      });
    } catch (e) {
      setError(accountErrorText(e, t));
      setBusy(false);
      // The account's currency is not the one shown: the page reloads it.
      if ((e as { code?: string })?.code === 'CURRENCY_CHANGED') onCurrencyChanged?.();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent
        dir={dir}
        className={cn('max-h-[92vh] overflow-y-auto', step === 'transfer' ? 'sm:max-w-lg' : 'sm:max-w-md')}
      >
        <DialogHeader>
          <DialogTitle>{t('billing.account.topup.title')}</DialogTitle>
          {limits && (
            <DialogDescription>
              {t('billing.account.topup.amountHint', {
                min: money(limits.min, locale, currency),
                max: money(limits.max, locale, currency),
              })}
            </DialogDescription>
          )}
        </DialogHeader>

        {step === 'transfer' && cardTransfer && charge && minor ? (
          <CardTransferStep
            workspaceId={workspaceId}
            account={cardTransfer}
            netMinor={minor}
            totalMinor={charge.total}
            currency={currency}
            busy={busy}
            setBusy={setBusy}
            onBack={() => setStep('amount')}
            onSubmitted={() => {
              onOpenChange(false);
              setRaw('');
              onCardTransferSubmitted?.();
            }}
          />
        ) : (
        <>
        <div className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="topup-amount">{t('billing.account.topup.amount')}</Label>
            <Input
              id="topup-amount"
              inputMode="decimal"
              dir="ltr"
              autoFocus
              value={raw}
              onChange={(e) => setRaw(e.target.value)}
              aria-invalid={Boolean(problem)}
              disabled={busy}
            />
            <div className="flex flex-wrap gap-2" aria-label={t('billing.account.topup.quick')}>
              {(QUICK_TOPUPS[currency] ?? []).map((amount) => (
                <Button
                  key={amount}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setRaw(String(amount))}
                >
                  {money(toMinorAmount(amount, currency) ?? 0, locale, currency)}
                </Button>
              ))}
              {adminTestMinor !== null && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="border-dashed border-amber-500 text-amber-700 dark:text-amber-400"
                  disabled={busy}
                  onClick={() => setRaw(String(toDisplayAmount(adminTestMinor, currency)))}
                  data-admin-test-topup=""
                >
                  {t('billing.account.topup.adminTest', { amount: money(adminTestMinor, locale, currency) })}
                </Button>
              )}
            </div>
            {problem && raw.trim() && (
              <p className="text-sm text-destructive">{t(`billing.account.errors.${problem}` as never)}</p>
            )}
          </div>

          {cardTransfer && (
            <div className="space-y-2">
              <Label>{t('billing.account.cardTransfer.method')}</Label>
              <div role="radiogroup" className="grid gap-2 sm:grid-cols-2">
                {([
                  ['online', CreditCard, 'billing.account.cardTransfer.online', 'billing.account.cardTransfer.onlineHint'],
                  ['card', Building2, 'billing.account.cardTransfer.card', 'billing.account.cardTransfer.cardHint'],
                ] as const).filter(([value]) => value === 'card' || gateways.length > 0).map(([value, Icon, label, hint]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={method === value}
                    disabled={busy}
                    onClick={() => setMethod(value)}
                    data-testid={`topup-method-${value}`}
                    className={cn(
                      'flex items-start gap-3 rounded-xl border p-3 text-start transition-colors',
                      method === value ? 'border-primary bg-primary/5 ring-1 ring-primary/40' : 'border-border hover:bg-muted/50',
                    )}
                  >
                    <Icon className={cn('mt-0.5 h-5 w-5 shrink-0', method === value ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
                    <span className="space-y-0.5">
                      <span className="block text-sm font-medium">{t(label)}</span>
                      <span className="block text-xs text-muted-foreground">{t(hint)}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {method === 'online' && (
            <GatewayPicker gateways={gateways} value={chosen?.provider_name} onChange={setProvider} disabled={busy} />
          )}

          {charge && (
            <dl className="space-y-1.5 rounded-md bg-muted/50 p-3 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{t('billing.account.topup.credit')}</dt>
                <dd className="tabular-nums">{money(charge.net, locale, currency)}</dd>
              </div>
              {vatPercent !== null && (
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{t('billing.account.topup.vat', { percent: String(vatPercent) })}</dt>
                  <dd className="tabular-nums">{money(charge.tax, locale, currency)}</dd>
                </div>
              )}
              <div className="flex justify-between gap-4 border-t pt-1.5 font-semibold">
                <dt>{t('billing.account.topup.total')}</dt>
                <dd className="tabular-nums">{money(charge.total, locale, currency)}</dd>
              </div>
            </dl>
          )}

          {charge && method === 'online' && isPaddleProvider(chosen?.provider_name ?? '') && (
            <p className="text-xs text-muted-foreground" data-paddle-tax-note="">{t('billing.account.topup.taxAtCheckout')}</p>
          )}

          {charge && method === 'online' && isCryptoGateway(chosen?.provider_name) && (
            <p className="text-xs text-muted-foreground" data-crypto-fee-note="">{t('billing.account.topup.cryptoAtCheckout')}</p>
          )}

          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>

        <DialogFooter>
          {method === 'card' && cardTransfer ? (
            <Button onClick={() => setStep('transfer')} disabled={busy || !charge} className="w-full sm:w-auto" data-testid="topup-card-next">
              {t('billing.account.cardTransfer.next')}
            </Button>
          ) : (
            <Button onClick={pay} disabled={busy || !charge || !chosen} className="w-full sm:w-auto">
              {busy && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden />}
              {busy ? t('billing.account.topup.paying') : t('billing.account.topup.pay')}
            </Button>
          )}
        </DialogFooter>
        </>
        )}
      </DialogContent>
    </Dialog>
  );
}
