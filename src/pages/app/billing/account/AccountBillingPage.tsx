/**
 * Workspace → Billing (simple billing, docs/billing/SIMPLE_BILLING.md):
 * the balance and its top-up, the current plan, the AI credit and its packs,
 * the billing details printed on receipts, and the history of every balance
 * movement with its receipt.
 *
 * Coming back from a gateway (`?payment=…&provider=…` plus the gateway's own
 * parameters) the page asks the server to confirm the payment, shows the
 * outcome, and cleans the address bar. A payment that saved a card for
 * automatic renewal (`card=setup`) then waits for the card to show; coming
 * back from changing the card in Paddle (`?card=updated`, or `paid` for a
 * failed renewal paid there) the page waits for Paddle's confirmation. A
 * crypto payment (Apirone) waits for the network, minutes rather than seconds.
 *
 * Iranian edition: an account that has not moved money takes the currency of
 * the panel's language (Persian: Toman, any other: dollars, paid in crypto)
 * before the page shows it; once money moved the currency stays.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Clock, Loader2, Plus, Receipt, Wallet, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SkeletonCard, SkeletonStats } from '@/components/common/Skeletons';
import { useTranslation, type TranslationKey } from '@/i18n';
import { accountBillingApi, type AccountView, type LedgerEntry, type LedgerPage, type VerifyOutcome } from '@/lib/accountBillingApi';
import { ErrorState, EmptyState, Ltr, Pager, billingDate, money } from '../shared';
import TopupDialog from './TopupDialog';
import PlanCard from './PlanCard';
import PlanPickerDialog, { type PlanPreselect } from './PlanPickerDialog';
import PayOnlineDialog, { type PayOnlineRequest } from './PayOnlineDialog';
import BillingProfileCard from './BillingProfileCard';
import AiCreditCard from './AiCreditCard';
import CardTransfersCard from './CardTransfersCard';
import { toast } from '@/lib/toast';
import { accountErrorText, isCryptoGateway, panelCurrencySwitch, planLabel, takeCardReturn, type CardBefore } from './accountUi';
import { refreshEffectiveEntitlements } from '@/hooks/useEntitlements';
import { packLabel } from '../../../../../shared/aiPacks';

const PAGE_SIZE = 20;

type PendingReturn = { paymentId: string; provider: string; params: Record<string, string>; cardSetup?: boolean };
/** A payment that saved a card: the card is waited for (saving), shows (saved), or is still on its way (later). */
type CardSetup = 'saving' | 'saved' | 'later';
type Return =
  | { phase: 'checking'; outcome?: VerifyOutcome; pending: PendingReturn }
  | { phase: 'done'; outcome: VerifyOutcome; amount?: number; pending: PendingReturn; card?: CardSetup };
type CardReturn = { kind: 'updated' | 'paid'; phase: 'checking' | 'done' | 'pending' };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** How often a return is checked again while it is pending (20 times): a crypto payment waits for the network. */
const RECHECK_MS = 3000;
const CRYPTO_RECHECK_MS = 15_000;

/** The payment was credited, but the balance it made did not cover the purchase (a crypto payment that arrived short). */
function shortOfPrice(result: Record<string, unknown> | null | undefined): boolean {
  return typeof result?.error === 'string' && /insufficient|underpaid/i.test(result.error);
}

/** The change made in Paddle's overlay shows on the card the server sends now. */
function cardChangeShows(kind: CardReturn['kind'], before: CardBefore | null, card: AccountView['card'] | undefined): boolean {
  if (kind === 'paid') return card?.status === 'active';
  // Without the card as it was (another tab, storage off) Paddle's completion is all there is.
  if (!before) return true;
  return Boolean(card && (
    card.id !== before.id || card.brand !== before.brand || card.last4 !== before.last4
    || card.exp_month !== before.exp_month || card.exp_year !== before.exp_year
  ));
}

export default function AccountBillingPage({ workspaceId, slug }: { workspaceId: string; slug: string }) {
  const { t, locale, dir } = useTranslation();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<AccountView | null>(null);
  const [ledger, setLedger] = useState<LedgerPage | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [topup, setTopup] = useState<{ open: boolean; amountMinor: number | null }>({ open: false, amountMinor: null });
  const [picker, setPicker] = useState<{ open: boolean; preselect: PlanPreselect | null; openOn?: 'human_ai' }>({ open: false, preselect: null });
  const [payOnline, setPayOnline] = useState<PayOnlineRequest | null>(null);
  const [ret, setRet] = useState<Return | null>(null);
  const [cardRet, setCardRet] = useState<CardReturn | null>(null);
  // Bumped whenever something may have moved the AI wallet: the AI card reads it again.
  const [aiVersion, setAiVersion] = useState(0);
  // Bumped when a card-to-card receipt is submitted: the list reloads.
  const [transferVersion, setTransferVersion] = useState(0);
  const handledReturn = useRef(false);
  const handledCardReturn = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Iranian edition: while the account can still change currency
  // (view.currency_choice), it takes the one of the panel's language. A
  // request in flight is shared by the reads waiting for it; a refusal is
  // logged, never shown and never asked again this visit, so nothing loops;
  // a switch that went through is forgotten, so a later mismatch (the
  // language switched back, another member's switch) is asked again.
  // Until the page shows the account in the currency it ends in, nothing
  // can be paid (in the currency that is about to go).
  const currencySwitches = useRef(new Map<string, Promise<boolean> | false>());
  const switchesInFlight = useRef(0);
  const [switchingCurrency, setSwitchingCurrency] = useState(false);
  const followPanelLanguage = useCallback((v: AccountView): Promise<boolean> | null => {
    const desired = panelCurrencySwitch(v, locale);
    if (!desired) return null;
    const key = `${workspaceId}:${v.currency}>${desired}`;
    const known = currencySwitches.current.get(key);
    if (known === false) return null;
    if (known) return known;
    const run = accountBillingApi.setCurrency(workspaceId, desired).then(
      () => true,
      (e: unknown) => {
        console.warn(`[billing] the account currency stays ${v.currency} (not ${desired}):`, (e as { code?: unknown } | null)?.code ?? e);
        return false;
      },
    );
    currencySwitches.current.set(key, run);
    // Attached before any reader awaits it, so the map is current when they go on.
    void run.then((ok) => {
      if (ok) currencySwitches.current.delete(key);
      else currencySwitches.current.set(key, false);
    });
    return run;
  }, [workspaceId, locale]);

  // Reads are numbered: an answer older than the one on the page is dropped,
  // and only the newest read's failure is said.
  const reads = useRef(0);
  const shownRead = useRef(0);
  const load = useCallback(async () => {
    reads.current += 1;
    const read = reads.current;
    setError(null);
    let holding = false;
    try {
      const [v, l] = await Promise.all([
        accountBillingApi.view(workspaceId),
        accountBillingApi.ledger(workspaceId, page, PAGE_SIZE),
      ]);
      let shown = v;
      // The page opens in the currency the account ends in (the AI card too).
      const switching = followPanelLanguage(v);
      if (switching) {
        holding = true;
        switchesInFlight.current += 1;
        setSwitchingCurrency(true);
        if (await switching) {
          shown = await accountBillingApi.view(workspaceId);
          setAiVersion((n) => n + 1);
        }
      }
      if (read > shownRead.current) {
        shownRead.current = read;
        setView(shown);
        setLedger(l);
      }
    } catch (e) {
      if (read !== reads.current || !mounted.current) return;
      if (shownRead.current === 0) setError(accountErrorText(e, t));
      // The page stays as it was: said beside it.
      else toast.error(accountErrorText(e, t));
    } finally {
      // Released with the view it was held for (same render), never before.
      if (holding) {
        switchesInFlight.current -= 1;
        if (mounted.current && switchesInFlight.current === 0) setSwitchingCurrency(false);
      }
    }
  }, [workspaceId, page, t, followPanelLanguage]);

  // The read of the history page and language on screen now: a payment that is
  // followed for minutes ends on these, not on the ones it started with.
  const loadNow = useRef(load);
  useEffect(() => {
    loadNow.current = load;
    void load();
  }, [load]);

  // A plan, renewal or payment changed: the page, and the panel's banners and
  // gating (the workspace's snapshot) at once.
  const changed = useCallback(() => {
    void loadNow.current();
    setAiVersion((v) => v + 1);
    void refreshEffectiveEntitlements(workspaceId).catch(() => undefined);
  }, [workspaceId]);

  // The return from a gateway. Its parameters are kept in this tab's session
  // storage before the address bar is cleaned, so a check that could not
  // finish (network, a deploy) can be repeated — by the "check again" button
  // or a reload — without them. The server confirms with the gateway (or
  // from the confirmation it already recorded); while the payment is still
  // pending the page asks again, every few seconds, for about a minute (a
  // crypto payment, which the network confirms, every 15 s for five minutes).
  const stashKey = `billing:account-return:${workspaceId}`;
  const confirmReturn = useCallback(
    async (pending: PendingReturn) => {
      const crypto = isCryptoGateway(pending.provider);
      setRet({ phase: 'checking', pending });
      let outcome: VerifyOutcome = { status: 'pending' };
      for (let i = 0; i < 20 && mounted.current; i += 1) {
        if (i > 0) await wait(crypto ? CRYPTO_RECHECK_MS : RECHECK_MS);
        try {
          // Ask the server to confirm on the first tries and every fifth one;
          // in between, read the payment (a card's webhook may settle it).
          if (i < 3 || i % 5 === 0) {
            outcome = await accountBillingApi.verify(workspaceId, pending.paymentId, pending.provider, pending.params);
          } else {
            const status = await accountBillingApi.payment(workspaceId, pending.paymentId);
            outcome = status.status === 'succeeded'
              ? {
                status: 'succeeded',
                ledgerId: status.ledger_id,
                ...(status.purpose && status.purpose !== 'topup'
                  ? { purpose: status.purpose, purposeResult: status.purpose_result ?? null }
                  : {}),
              }
              : status.status === 'pending'
                // The gateway was not asked: what it said last still stands.
                ? outcome
                : { status: 'failed', reason: status.failure_reason ?? status.status };
          }
        } catch {
          /* no answer this time: still pending, as last said */
        }
        if (outcome.status !== 'pending') break;
        if (mounted.current) setRet({ phase: 'checking', outcome, pending });
      }
      if (!mounted.current) return;
      if (outcome.status !== 'pending') {
        try {
          window.sessionStorage.removeItem(stashKey);
        } catch {
          /* storage unavailable */
        }
      }
      let amount: number | undefined;
      if (outcome.status === 'succeeded') {
        const status = await accountBillingApi.payment(workspaceId, pending.paymentId).catch(() => null);
        amount = status?.net_minor;
      }
      if (!mounted.current) return;
      if (outcome.status === 'succeeded' && pending.cardSetup) {
        // Paddle registers the card a moment after the payment
        // (subscription.created): wait for it, about a minute.
        setRet({ phase: 'done', outcome, amount, pending, card: 'saving' });
        changed();
        let saved = false;
        for (let i = 0; i < 20 && mounted.current && !saved; i += 1) {
          await wait(3000);
          saved = await accountBillingApi.view(workspaceId).then((v) => Boolean(v.card), () => false);
        }
        if (!mounted.current) return;
        setRet({ phase: 'done', outcome, amount, pending, card: saved ? 'saved' : 'later' });
      } else {
        setRet({ phase: 'done', outcome, amount, pending });
      }
      changed();
    },
    [workspaceId, stashKey, changed],
  );

  // The return from changing the card (or paying a failed renewal) in
  // Paddle's overlay: Paddle confirms it by webhook, so the page asks again
  // every few seconds, for about a minute, until the card shows it.
  const followCardReturn = useCallback(
    async (kind: CardReturn['kind']) => {
      const before = takeCardReturn(workspaceId);
      setCardRet({ kind, phase: 'checking' });
      let shows = false;
      for (let i = 0; i < 20 && mounted.current && !shows; i += 1) {
        if (i > 0) await wait(3000);
        shows = await accountBillingApi.view(workspaceId).then((v) => cardChangeShows(kind, before, v.card), () => false);
      }
      if (!mounted.current) return;
      setCardRet({ kind, phase: shows ? 'done' : 'pending' });
      changed();
    },
    [workspaceId, changed],
  );

  useEffect(() => {
    if (handledReturn.current) return;
    const paymentId = params.get('payment');
    const provider = params.get('provider');
    let pending: PendingReturn | null = null;
    if (paymentId && provider) {
      const gatewayParams: Record<string, string> = {};
      params.forEach((value, key) => {
        if (key !== 'payment' && key !== 'provider' && key !== 'card') gatewayParams[key] = value;
      });
      pending = { paymentId, provider, params: gatewayParams, ...(params.get('card') === 'setup' ? { cardSetup: true } : {}) };
      try {
        window.sessionStorage.setItem(stashKey, JSON.stringify(pending));
      } catch {
        /* storage unavailable: this check still runs */
      }
      // Cleaning the address bar re-runs this effect; the ref makes that a no-op.
      setParams(new URLSearchParams(), { replace: true });
    } else {
      try {
        const stored = window.sessionStorage.getItem(stashKey);
        if (stored) pending = JSON.parse(stored);
      } catch {
        pending = null;
      }
    }
    if (!pending?.paymentId || !pending.provider) return;
    handledReturn.current = true;
    void confirmReturn(pending);
  }, [params, setParams, stashKey, confirmReturn]);

  useEffect(() => {
    if (handledCardReturn.current || params.get('payment')) return;
    const kind = params.get('card');
    if (kind !== 'updated' && kind !== 'paid') return;
    handledCardReturn.current = true;
    setParams(new URLSearchParams(), { replace: true });
    void followCardReturn(kind);
  }, [params, setParams, followCardReturn]);

  if (error && !view) {
    return (
      <div className="p-4 md:p-6 lg:p-8" dir={dir}>
        <ErrorState message={error} onRetry={() => void load()} retryLabel={t('billing.common.retry')} />
      </div>
    );
  }

  if (!view || !ledger) {
    return (
      <div className="space-y-5 p-4 md:p-6 lg:p-8">
        <SkeletonStats count={2} />
        <SkeletonCard lines={6} />
      </div>
    );
  }

  // The page already asked for (its read failed): asked for again.
  const openPage = (next: number) => (next === page ? void load() : setPage(next));
  const pages = {
    page: `${ledger.page} / ${Math.max(1, Math.ceil(ledger.total / ledger.pageSize))}`,
    prev: dir === 'rtl' ? '›' : '‹',
    next: dir === 'rtl' ? '‹' : '›',
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-4 md:p-6 lg:p-8" dir={dir}>
      <header className="space-y-1">
        <h1 className="text-2xl font-bold text-foreground">{t('billing.account.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('billing.account.subtitle')}</p>
      </header>

      {ret && (
        <ReturnBanner
          ret={ret}
          currency={view.currency}
          slug={slug}
          onDismiss={() => setRet(null)}
          onCheckAgain={(pending) => void confirmReturn(pending)}
        />
      )}
      {cardRet && <CardReturnBanner ret={cardRet} onDismiss={() => setCardRet(null)} />}

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-2">
              <Wallet className="h-4 w-4" aria-hidden />
              {t('billing.account.balance.title')}
            </CardDescription>
            <CardTitle className="text-3xl tabular-nums" data-testid="account-balance">
              {money(view.balance_minor, locale, view.currency)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">{t('billing.account.balance.note')}</p>
            {view.can_manage && (
              <Button disabled={switchingCurrency} onClick={() => setTopup({ open: true, amountMinor: null })}>
                <Plus className="me-2 h-4 w-4" aria-hidden />
                {t('billing.account.balance.topup')}
              </Button>
            )}
          </CardContent>
        </Card>

        <PlanCard
          workspaceId={workspaceId}
          slug={slug}
          view={view}
          locked={switchingCurrency}
          onChanged={changed}
          onChoosePlan={(preselect) => setPicker({ open: true, preselect: preselect ?? null })}
          onPayOnline={setPayOnline}
        />
      </div>

      {view.can_manage && view.edition === 'iran' && (
        <CardTransfersCard workspaceId={workspaceId} version={transferVersion} />
      )}

      <AiCreditCard
        workspaceId={workspaceId}
        view={view}
        version={aiVersion}
        locked={switchingCurrency}
        onChanged={changed}
        onPayOnline={setPayOnline}
        onSeeAiPlans={() => setPicker({ open: true, preselect: null, openOn: 'human_ai' })}
      />

      <BillingProfileCard
        workspaceId={workspaceId}
        edition={view.edition}
        profile={view.billing_profile}
        canManage={view.can_manage}
        onSaved={(profile) => setView((v) => (v ? { ...v, billing_profile: profile } : v))}
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('billing.account.history.title')}</CardTitle>
        </CardHeader>
        <CardContent>
          {ledger.items.length === 0 ? (
            <EmptyState message={t('billing.account.history.empty')} />
          ) : (
            <div className="table-cards overflow-x-auto">
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('billing.account.history.date')}</TableHead>
                    <TableHead>{t('billing.account.history.description')}</TableHead>
                    <TableHead className="text-end">{t('billing.account.history.amount')}</TableHead>
                    <TableHead className="text-end">{t('billing.account.history.balanceAfter')}</TableHead>
                    <TableHead className="text-end">{t('billing.account.history.receipt')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ledger.items.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell className="whitespace-nowrap" data-label={t('billing.account.history.date')}>{billingDate(entry.created_at, locale)}</TableCell>
                      <TableCell data-primary="">
                        <div className="min-w-0 max-md:font-medium">
                          <div>{t(`billing.account.history.kinds.${entry.kind}` as TranslationKey)}</div>
                          <LedgerDetail entry={entry} />
                        </div>
                      </TableCell>
                      <TableCell
                        data-label={t('billing.account.history.amount')}
                        className={`text-end tabular-nums ${entry.amount_minor > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}`}
                      >
                        <bdi>
                          {entry.amount_minor > 0 ? '+' : '−'}
                          {money(Math.abs(entry.amount_minor), locale, entry.currency)}
                        </bdi>
                      </TableCell>
                      <TableCell className="text-end tabular-nums" data-label={t('billing.account.history.balanceAfter')}>{money(entry.balance_after, locale, entry.currency)}</TableCell>
                      <TableCell
                        className="text-end"
                        data-label={t('billing.account.history.receipt')}
                        data-card-hidden={entry.receipt_number ? undefined : ''}
                      >
                        {entry.receipt_number ? (
                          <Button asChild size="sm" variant="ghost">
                            <Link to={`/${slug}/billing/receipts/${entry.id}`}>
                              <Receipt className="me-1 h-4 w-4" aria-hidden />
                              <Ltr>{entry.receipt_number}</Ltr>
                            </Link>
                          </Button>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          <Pager page={ledger.page} pageSize={ledger.pageSize} total={ledger.total} onPage={openPage} labels={pages} />
        </CardContent>
      </Card>

      {view.can_manage && (
        <TopupDialog
          open={topup.open}
          onOpenChange={(open) => setTopup((v) => ({ ...v, open }))}
          initialAmountMinor={topup.amountMinor}
          workspaceId={workspaceId}
          slug={slug}
          currency={view.currency}
          edition={view.edition}
          vatPercent={view.vat_percent}
          gateways={view.gateways}
          cardTransfer={view.card_transfer ?? null}
          onCardTransferSubmitted={() => setTransferVersion((v) => v + 1)}
          onCurrencyChanged={() => void load()}
        />
      )}
      {view.can_manage && (
        <PayOnlineDialog
          key={payOnline ? `${payOnline.purpose}:${payOnline.planId ?? payOnline.packId ?? ''}:${payOnline.autoRenew === false ? 'no-card' : 'card'}` : 'closed'}
          request={payOnline}
          onOpenChange={(open) => !open && setPayOnline(null)}
          workspaceId={workspaceId}
          slug={slug}
          currency={view.currency}
          vatPercent={view.vat_percent}
          gateways={view.gateways}
          // A refused checkout (the currency, a pack or its price changed): the
          // page, and the AI card's packs, as they are now.
          onCurrencyChanged={() => {
            void load();
            setAiVersion((v) => v + 1);
          }}
          cardAvailable={view.card_available === true && !view.card}
          cardProviders={view.card_providers ?? []}
        />
      )}
      <PlanPickerDialog
        open={picker.open}
        onOpenChange={(open) => setPicker((v) => ({ ...v, open }))}
        preselect={picker.preselect}
        openOn={picker.openOn ?? null}
        workspaceId={workspaceId}
        view={view}
        onDone={changed}
        onPayOnline={setPayOnline}
        onTopup={view.can_manage ? (amountMinor) => setTopup({ open: true, amountMinor }) : undefined}
      />
    </div>
  );
}

function ReturnBanner({ ret, currency, slug, onDismiss, onCheckAgain }: {
  ret: Return;
  currency: string;
  slug: string;
  onDismiss: () => void;
  onCheckAgain: (pending: PendingReturn) => void;
}) {
  const { t, locale } = useTranslation();
  // The gateway has seen no payment: said so, with the way back to its page.
  const unpaid = ret.outcome?.status === 'pending' && ret.outcome.reason === 'not_paid_yet';
  const openInvoice = unpaid && ret.outcome?.paymentUrl ? (
    <Button asChild size="sm" variant="outline">
      <a href={ret.outcome.paymentUrl} target="_blank" rel="noopener noreferrer">{t('billing.account.result.openInvoice')}</a>
    </Button>
  ) : null;
  if (ret.phase === 'checking') {
    // A crypto payment takes minutes: said calmly from the gateway's first answer.
    const key = unpaid ? 'cryptoUnpaid' : ret.outcome && isCryptoGateway(ret.pending.provider) ? 'cryptoPending' : 'checking';
    return (
      <Alert role="status" data-testid="payment-checking">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>{t(`billing.account.result.${key}`)}</span>
          {openInvoice}
        </AlertDescription>
      </Alert>
    );
  }
  const { outcome } = ret;
  // A payment for a plan, renewal or upgrade was spent on it in the same
  // step; if that could no longer be done, the money stayed in the balance.
  const purposeFailed = outcome.status === 'succeeded' && Boolean(outcome.purpose) && !purposeDone(outcome.purposeResult);
  const Icon = outcome.status === 'succeeded' ? (purposeFailed ? AlertTriangle : CheckCircle2) : outcome.status === 'pending' ? Clock : XCircle;
  const aiPack = outcome.purpose === 'ai_pack';
  const text =
    outcome.status === 'succeeded'
      ? aiPack
        ? purposeFailed
          // The pack changed before the payment settled: the money is in the balance.
          ? t('billing.account.ai.return.kept', { amount: money(ret.amount ?? 0, locale, currency) })
          : t('billing.account.ai.return.done')
      : outcome.purpose
        ? purposeFailed
          ? shortOfPrice(outcome.purposeResult)
            // Credited, but short of the price (a crypto payment that arrived short).
            ? t('billing.account.result.purposeShort')
            : t('billing.account.result.purposeFailed', { amount: money(ret.amount ?? 0, locale, currency) })
          : t(`billing.account.result.purposeDone.${outcome.purpose === 'renewal' ? 'renewal' : outcome.purpose === 'upgrade' ? 'upgrade' : 'plan'}` as TranslationKey)
        : t('billing.account.result.succeeded', { amount: money(ret.amount ?? 0, locale, currency) })
      : outcome.status === 'pending'
        ? t(unpaid ? 'billing.account.result.cryptoUnpaid' : isCryptoGateway(ret.pending.provider) ? 'billing.account.result.cryptoPending' : 'billing.account.result.pending')
        : t('billing.account.result.failed');
  return (
    <Alert role="status" variant={outcome.status === 'failed' ? 'destructive' : 'default'} data-testid="payment-result">
      <Icon className="h-4 w-4" aria-hidden />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        {ret.card ? (
          <span className="space-y-1">
            <span className="block">{text}</span>
            <span className="flex items-center gap-1.5 text-muted-foreground" data-testid="payment-result-card">
              {ret.card === 'saving' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
              {t(`billing.account.card.return.${ret.card === 'saving' ? 'setupChecking' : ret.card === 'saved' ? 'setupDone' : 'setupPending'}` as TranslationKey)}
            </span>
          </span>
        ) : (
          <span>{text}</span>
        )}
        <span className="flex gap-2">
          {openInvoice}
          {outcome.status === 'pending' && (
            <Button size="sm" variant="outline" onClick={() => onCheckAgain(ret.pending)}>
              {t('billing.account.result.checkAgain')}
            </Button>
          )}
          {outcome.status === 'succeeded' && outcome.ledgerId && (
            <Button asChild size="sm" variant="outline">
              <Link to={`/${slug}/billing/receipts/${outcome.ledgerId}`}>{t('billing.account.result.receipt')}</Link>
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            {t('billing.account.result.dismiss')}
          </Button>
        </span>
      </AlertDescription>
    </Alert>
  );
}

/** Coming back from Paddle's overlay after changing the card, or paying a failed renewal with it. */
function CardReturnBanner({ ret, onDismiss }: { ret: CardReturn; onDismiss: () => void }) {
  const { t } = useTranslation();
  const Icon = ret.phase === 'checking' ? Loader2 : ret.phase === 'done' ? CheckCircle2 : Clock;
  const phase = ret.phase === 'checking' ? 'Checking' : ret.phase === 'done' ? 'Done' : 'Pending';
  return (
    <Alert role="status" data-testid="card-result">
      <Icon className={`h-4 w-4${ret.phase === 'checking' ? ' animate-spin' : ''}`} aria-hidden />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>{t(`billing.account.card.return.${ret.kind}${phase}` as TranslationKey)}</span>
        {ret.phase !== 'checking' && (
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            {t('billing.account.result.dismiss')}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** Spending the payment on its purpose happened ({ action }), or not ({ error }, or nothing recorded yet). */
function purposeDone(result: Record<string, unknown> | null | undefined): boolean {
  return Boolean(result && typeof result.action === 'string' && !('error' in result));
}

/**
 * Under a plan, renewal, upgrade or returned-prepayment row: the plan, its
 * interval and the period it paid for. Under an AI credit pack: its name and
 * the credit it added.
 */
function LedgerDetail({ entry }: { entry: LedgerEntry }) {
  const { t, locale } = useTranslation();
  if (entry.kind === 'ai_pack') return <AiPackDetail entry={entry} />;
  if (!entry.plan_name && !entry.period_start) return null;
  const parts: string[] = [];
  if (entry.plan_name) parts.push(planLabel(entry.plan_name, entry.plan_localized ?? {}, locale));
  if (entry.billing_interval === 'monthly' || entry.billing_interval === 'yearly') {
    parts.push(t(`billing.account.plan.interval.${entry.billing_interval}` as TranslationKey));
  }
  if (entry.period_start && entry.period_end) {
    parts.push(t('billing.account.history.period', {
      start: billingDate(entry.period_start, locale),
      end: billingDate(entry.period_end, locale),
    }));
  }
  return <div className="text-xs font-normal text-muted-foreground" data-testid="ledger-detail">{parts.join(' · ')}</div>;
}

/** "AI credit · Small pack · $6.00": the pack bought, as its ledger row recorded it. */
function AiPackDetail({ entry }: { entry: LedgerEntry }) {
  const { t, locale } = useTranslation();
  const d = entry.description ?? {};
  const credit = typeof d.credit_minor === 'number' ? d.credit_minor : Number(d.credit_minor);
  if (!Number.isFinite(credit) || credit <= 0) return null;
  const currency = typeof d.credit_currency === 'string' && d.credit_currency ? d.credit_currency : entry.currency;
  const creditText = t('billing.account.ai.packCredit', { credit: money(credit, locale, currency) });
  const label = d.label && typeof d.label === 'object' && !Array.isArray(d.label)
    ? packLabel({ label: d.label as Record<string, string> }, locale, '')
    : '';
  return (
    <div className="text-xs font-normal text-muted-foreground" data-testid="ledger-detail">
      {label ? `${label} · ${creditText}` : creditText}
    </div>
  );
}
