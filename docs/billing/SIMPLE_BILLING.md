# Simple billing (replaces billing v2)

Agreed with the owner on 2026-10-10. This file is the specification; each
phase below lands as its own PR and ticks its line here.

## Why

Billing v2 (about 33 tables, ~50 server files, a 5-minute scheduler with ten
workers, dunning, pre-issued invoices) is far heavier than the product needs,
and it is Rial-only for the wallet and AI credit. Production holds almost no
billing data (2-4 invoices per database), so it can be replaced outright.

## The model: a prepaid account, no pre-issued invoices

- Every workspace has one **account** with a **balance** in one fixed currency.
  The balance is *service credit*: it is spent on the platform, never paid out
  as cash. Refunds go back through the gateway, for the payment they refund.
- Money comes in as a **top-up** (gateway payment, or a Super Admin grant) and
  goes out as **plan renewal**, **upgrade**, or an **AI credit pack**.
- No invoice exists before money moves. Every successful payment has a
  **receipt**, which is a complete invoice document (seller, buyer billing
  profile, lines, VAT, serial number), rendered from the ledger row.
- Tables (all new):
  - `billing_accounts`: one row per workspace: currency, balance, plan,
    billing interval, current period, auto-renew, scheduled change, card
    subscription reference, billing profile (company, economic code, national
    id, VAT id, address).
  - `billing_ledger`: append-only; one row per money movement with
    `balance_after`. About 1-2 rows per workspace per month.
  - `billing_payments`: one row per gateway attempt, created only when the
    customer presses pay. Unfinished attempts older than 30 days are deleted.
- AI usage does not write ledger rows; it keeps its own counter.

## Currency, gateways, tax per edition

| | Iran (`region_mode = iran`) | Multi Region / Global | Turkey only |
|---|---|---|---|
| Currency | Toman (stored as IRR) | USD (cents) | TRY (kuruş) |
| Gateways | Iranian gateways | Paddle (merchant of record), Stripe | iyzico, PayTR |
| VAT | percent from Super Admin (10% today) | empty by default (Paddle computes tax itself) | percent (20% KDV) |
| Auto-renew default | off (no stored cards) | on (saved card via Paddle subscription) | off |

- Going live: only ZarinPal (WebYar) and Paddle (RESPOK, with card renewal)
  are taken live; the other gateways stay inactive. Credentials, URLs, switch
  order and smoke tests: [GATEWAY_GO_LIVE.md](GATEWAY_GO_LIVE.md).
- A VAT field left empty is not shown anywhere.
- An account's currency is fixed by its first money movement.
- Each plan has its own monthly and yearly price per currency.

## Plans (Super Admin)

Per plan: monthly and yearly price per currency, limits, monthly AI credit,
VAT per edition, and **locked-data retention days** (empty = never deleted).
Since migration 305, also the plan's **pricing-page tab** and its
**«پیشنهادی» / Most popular badge** (see "Pricing-page tabs and the badge"
below).

## Renewal

- **Auto-renew on**: at the due moment the price is taken from the balance.
  In Multi Region with a saved card the card pays instead: Paddle charges it
  a day before the due moment, the payment lands in the balance and is spent
  on the next period in the same transaction, and the balance itself is never
  spent unasked (see "The saved card" below).
- **Auto-renew off**: from 7 days before the due date the panel shows a banner
  and reminder emails go out (7, 3 and 1 days before), with **Renew from
  balance** and **Pay online** buttons. Nothing is charged unless pressed.
- **Not renewed**: at the due moment the workspace moves to the free plan.
  There is no grace period.
- **Early renewal**: the new period starts at the end of the current one.
- **Yearly plans** grant their AI credit monthly, not all at once.

## Upgrade (immediate, no day counting)

- Monthly plan: pay `new price - old price`.
- Yearly plan: pay `(new yearly - old yearly) × remaining whole months / 12`,
  for at least one month: the period's last, started month counts as one.
- The AI credit difference is added at once; the due date does not move.
- With fewer than 7 days left the page also offers "upgrade from next period".
- Multi Region with a saved card: the difference (VAT on top) is charged to
  the card once (a Paddle one-time charge), then the card's recurring price
  follows the new plan without billing (`do_not_bill`). Not
  `full_immediately`: that bills the whole new price, not our difference.

## Downgrade and interval change (at period end)

- Takes effect at the end of the current period; it is paid at the due date
  at the cheaper price. It can be cancelled until then.
- If the next period was already paid, the price difference returns to the
  balance.
- Once a period has started, nothing is refunded for it.
- Monthly ↔ yearly also takes effect at period end.

## Over the limit after a downgrade: lock, never delete

- Locks are **computed** (rank by creation time against the plan limit), not
  stored, so a downgrade or upgrade writes nothing and an upgrade unlocks
  everything at once. Oldest items stay active; the newest are locked first.
  The owner does not pick.
- Knowledge base: locked articles are hidden from the help center and the AI
  and cannot be edited.
- Contacts: kept; the excess is blurred and not clickable. A new visitor's
  chat is never blocked.
- Chats: older than the plan's retention are blurred and locked; when the
  monthly quota is full the widget shows the leave-a-message form.
- Agents: the owner stays; the most recently joined are deactivated and their
  open chats return to the queue.
- Modules and channels: stopped, settings kept. The downgrade warning says that
  messages to stopped channels are not received meanwhile.
- AI: the plan's credit follows the new plan; purchased credit stays.
- Storage over the limit: only new uploads are blocked.
- Before a downgrade is confirmed, a report lists exactly what will be locked.
- Locked data can always be exported by the owner.
- Locked data is deleted after the plan's retention days, after notices 30
  and 7 days before.

## Emails

Every email the billing sends (renewal reminders 7/3/1 days, renewed,
expired to free, receipt, downgrade scheduled, data-deletion notices 30/7
days, top-up received) comes from the Super Admin's branding and email
settings, exactly like the rest of the platform: sender, logo, layout and
the text of each template. Nothing is hard-coded in the billing code.
Multi Region has its own templates, separate from Iran's, with its own brand
and languages; an Iran template is never used for a Multi Region workspace or
the other way round.

## AI credit

Fixed packs bought with one click from the balance.

## Screens

- Workspace: balance and top-up, plan and auto-renew, history with receipts,
  billing profile.
- Super Admin: plans and prices, gateways, accounts with balances, manual
  credit/debit, monthly revenue.

## Background work

One job: due periods, saved cards and open checkouts every 5 minutes;
reminders, AI credit, trials, retention deletion and pruning of stale payment
attempts hourly. Replaces
billing v2's 5-minute ticker (see "The hourly job" below).

## Phases

1. Hide billing v2 (workspace page, Super Admin finance tabs) and stop its
   scheduler. Code and data untouched. Everyone keeps their current plan.
2. Accounts, ledger, payments; top-up and receipts; billing profile. (Done:
   migration 259.)
3. Renewal, upgrade, downgrade, reminders, hourly job; Paddle saved card.
   3a (migration 261): everything but the saved card. 3b (migration 262):
   the Paddle saved card.
4. Computed locks, downgrade report, export, retention deletion. (Done:
   migration 265; see "Over the limit: computed locks" below.)
5. AI credit packs. (Done: migration 264; see "AI credit packs" below.)
6. Super Admin screens. (Done: migration 266; see "Super Admin screens"
   below.)
7. Move current subscriptions, back up and drop billing v2 code and tables.
   (Done once 268 is applied to a database: 267 and 268 in the repository;
   WebYar's database is migrated by hand, RESPOK's by its migrator.)
   7A (migration 267): the move and the removal of the v2 code; see "Phase
   7A (migration 267)" below. 7B (migration 268, after a 48-hour soak):
   archive the v2 tables and drop the v2 functions and columns; see "Phase
   7B (migration 268)" below.

## Technical design

Names avoid billing v2's tables (`billing_payments`, `billing_wallet_*` and
the rest, which 268 moved into the schema `billing_v2_archive`).

### Which plan a workspace is on

Unchanged: `workspace_subscriptions` (`plan_id`, `status`, `billing_interval`,
`current_period_start`/`end`) stays the only source the entitlement code
reads (`planSelection.ts`, `check_workspace_entitlement`). The simple billing
writes it through one SQL function, and billing v2's guard trigger
(`trg_billing_v2_block_direct_subscription`) and lifecycle mail trigger are
dropped, because v2 no longer runs and its mails are not Super Admin
templates.

### Tables

- `billing_settings` (one row per edition, `iran` | `international`): the
  seller shown on receipts (legal name, economic code / national id or VAT
  id, address, phone, email), VAT percent per currency (null = not shown),
  receipt number prefix, AI credit packs per currency.
- `billing_accounts` (one row per workspace): `currency` (fixed at creation
  from the region: IRR / USD / TRY), `balance_minor` (never negative),
  `auto_renew`, the scheduled change (`scheduled_plan_id`,
  `scheduled_interval`, `next_period_prepaid_minor`), the saved card
  (`card_provider`, `card_customer_id`, `card_subscription_id`), the billing
  profile (company, economic code, national id, VAT id, address, postal code,
  country, invoice email), and which reminders were sent for which period.
- `billing_account_ledger` (append-only): `kind` (topup, renewal, upgrade,
  ai_pack, admin_credit, admin_debit, refund, prepaid_return, and since
  264 ai_pack_return),
  `amount_minor` (+ in, − out), `balance_after`, `currency`, the plan and
  period it paid for, and for money that came through a gateway the receipt:
  `receipt_number`, `net_minor`, `tax_minor`, `tax_percent`, the buyer and
  seller snapshot. An `idempotency_key` is unique.
- `billing_account_payments`: one row per gateway attempt: provider,
  currency, `amount_minor` (what the gateway charges = net + VAT),
  `purpose` (topup, renewal, upgrade, ai_pack, plan) with its details,
  `status`, `provider_ref`, `provider_payment_id`, `ledger_id`. Attempts that
  never finished are deleted after 30 days.
- `billing_plans` gains `locked_data_retention_days` (null = never) and
  `ai_allowance` (per currency, minor units).

### Money flow

- A gateway payment is settled by one SQL function, in one transaction:
  check amount and currency, credit the net to the balance with a receipt,
  then perform the purpose (renewal, upgrade, AI pack, plan purchase) from
  the balance. If the purpose can no longer be done (the plan changed in the
  meantime), the money stays in the balance.
- VAT is charged on money coming in (top-up or direct payment) and shown on
  its receipt; spending the balance later creates no second receipt.
- Gateways listed are those allowed in the edition, active, accepting the
  account currency, and able to confirm a payment (a `verifyPayment` or a
  signed webhook that carries our payment id).

### Who reads the account

The account's money and papers are for the workspace's owner and admins (and
platform admins), as the billing page is: the balance, a prepayment, the
billing profile, the history, receipts and payments, the saved card, the
gateways. Any other member gets 403 on `ledger`, `receipts/:id` and
`payments/:id`; `GET /account/:ws` (`can_manage: false`) and `quote` answer
them the plan and its prices, with a balance of 0, no prepaid amount and an
empty billing profile. The AI credit (`GET /account/:ws/ai`) stays readable by
every member: the knowledge base shows it.

### Plans: buy, renew, upgrade, change (phase 3a, migration 261)

Each rule is one SQL function (service_role only), one transaction, keyed so
that a retry does nothing twice; a replayed key must be the same charge
(same workspace, kind and amount) or it is refused. Simple billing writes
`workspace_subscriptions` only through `billing_account_write_subscription`,
which also writes `plan_change_log`. Super Admin plan assignments still
write it directly; right after one (assign, revoke, grant) a prepayment for
the old period's next one returns to the balance and a scheduled change is
dropped (`billing_account_admin_replaced`), whatever the new end date, and
what is left of the replaced period's monthly AI credit ends (446, "AI
credit" below). A
prepayment made for a period replaced in any other way returns as soon as
the page, a quote, a checkout or a billing action sees it
(`billing_account_release_stale_prepaid`). Billing v2's customer endpoints
that would write it (plan change, invoice and wallet payments, v2 checkout,
cancel/resume) were removed in phase 7A.

Every amount the page shows comes from the quote (`GET .../quote`), which
mirrors the SQL exactly: what the action takes from the balance now
(`amount_minor`), what it returns first (`returned_minor`: a prepaid next
period that now costs less), the upgrade's own cost, the prepaid next
period and its new price, and for "from the next period" its own amounts.
The page sends back the net amount it showed (`expectedNetMinor`); if the
price, balance or period moved meanwhile the server answers 409
`QUOTE_CHANGED` with the new quote and charges nothing.

- **Buy** (`billing_account_purchase_plan`): on Free, a trial, or after a plan
  ran out. The full price from the balance; the period starts now; the
  month's AI credit is granted. Refused while a paid period runs (that is an
  upgrade or a change). Idempotent per the browser's key.
- **Renew** (`billing_account_renew`): pays the next period at the price of
  the plan and interval it will have (the change scheduled for the period
  end, if any). Before the due date it is kept as
  `next_period_prepaid_minor` (with `next_period_start`, the period it was
  paid for); the next period starts when the current one ends. Every
  renewal is its own charge. The page (and the job) name the period they
  renew (`p_expected_period_end`): once it was renewed or replaced, a retry
  or a second tab renews nothing (`PERIOD_CHANGED`); a second renewal of a
  prepaid period is refused (`ALREADY_RENEWED`). (Until 268, a next period
  paid through billing v2 and left to a person by 267's move was refused
  the same way; 268 runs only once none is left.) The page also sends the price
  it showed (`p_expected_price_minor`): a price or scheduled change that
  moved since answers `QUOTE_CHANGED` and charges nothing.
- **The due moment** (`billing_account_process_due`; the job every 5
  minutes, and the billing page, a quote or a checkout of that workspace at
  once): a prepaid next period starts (267 turned a next period paid
  through billing v2 into one); else, with auto-renew on and enough balance,
  it is paid from the balance and starts; else (or when Free is scheduled)
  the subscription becomes `expired` and the workspace is on Free at once.
  The plan stays on the row, so the page offers "Renew <plan>" (a purchase
  of that plan and interval) while it is still sold. Buying a plan in the
  minutes between the due moment and the job processes the due period
  first.
- **Upgrade** (`billing_account_upgrade`): at once, same interval, same due
  date. Monthly: the price difference. Yearly: the difference x whole months
  left / 12, at least one (`billing_account_upgrade_cost`). The month's AI credit
  difference is granted under its own source (after the month of the old
  plan, so it is never added on top of the new plan's full allowance). Since
  311 this also holds when the old plan has no AI credit: the upgrade gives
  the month the new plan's whole credit and the hourly job adds nothing to
  it, and however many upgrades a month sees, its credit adds up to the last
  plan's at most (or to what it already had). A window longer than one
  interval (a Super Admin grant) pays the monthly difference for each whole
  month left. A scheduled plan change is dropped; a prepaid next period
  stays paid at the new plan's price (the difference is taken with the
  upgrade, or returned first when it costs less).
- **Change at the period end** (`billing_account_schedule_change`):
  downgrade, Free, monthly <-> yearly, or a higher plan "from the next
  period" (offered when fewer than 7 days are left). Choosing the current
  plan and interval cancels, always (even when the plan is no longer sold).
  A prepaid next period is re-priced: the difference returns to the
  balance, or the missing part is taken from it (the page offers a top-up
  of what is missing; a change cannot be paid online). Without auto-renew
  and without a paid next period, a scheduled change applies only if the
  next period is paid; the page and the mail say so.
- **Pay online** for a plan, a renewal or an upgrade: the gateway charges
  what the balance is missing (at least the top-up minimum), plus VAT; the
  settlement credits it and spends it on the purpose in the same
  transaction, or leaves it in the balance if the purpose can no longer be
  done; what happened is stored on the payment (`purpose_result`) and the
  return page says it. It is never bought above the price quoted at
  checkout (299): the payment carries `purpose_detail.quoted_price_minor`
  (plan, renewal) or `quoted_charge_minor` (upgrade, saved-card charges
  too), and a price raised meanwhile leaves the money in the balance
  (`billing_quote_changed`); less than quoted (an upgrade with fewer whole
  months left) is fine. A renewal paid after the plan ran out buys that plan
  again, at the quoted price too. A refund of such a payment takes a
  prepaid next period back first. A refund reported as the running total
  refunded on the payment (Stripe, PayPal) is taken in SQL under the
  payment's lock (`billing_account_refund_payment_to_total`, 299, as
  `total:<payment id>:<n>`), so two refunds processed at once never take
  back more than the total. A lost Stripe dispute (`charge.dispute.closed`,
  `lost`) is a chargeback, keyed by the dispute.
  At most 50 payment attempts an hour per workspace (owner, 2026-10-30;
  429 `TOO_MANY_CHECKOUTS`). An attempt the gateway refused before opening
  its page (`checkout_failed`, e.g. Zibal's 103 while the gateway is not
  active yet) does not count; every attempt, refused ones included, stops at
  200 an hour (a loop would get the merchant blocked for too many requests).
  Platform admins are not limited. A gateway's refusal answers 424
  `CHECKOUT_PROVIDER_ERROR`, never 502: Cloudflare replaces an origin's 502
  or 504 with its own page (the same holds for `CARD_PROVIDER_ERROR` and the
  card-to-card receipt errors). The gateway's own words are in the log, on
  the payment (`failure_reason`, `checkout_failed: …`: Super Admin → Finance)
  and in the answer to a platform admin; a customer reads a plain sentence.
  What the payer reads on the gateway's page is the brand's name and the
  purpose in the workspace's language (`checkoutDescription.ts`), never an id;
  a card setup names the plan, since Paddle names every renewal after it.
- **AI credit**: each month of a period (and of a trial) gets the plan's
  monthly allowance once (`billing_account_grant_month`, cycle id
  `cycle:account:<month start>`, expiring at that month's end). The amount
  is the workspace's override, else `billing_plans.ai_allowance.IRR`, else
  the limit `included_ai_allowance_irr`, else `ai_credits_per_month`
  (migration 271 wrote every plan's granted amount into `ai_allowance.IRR`
  and removed the legacy `ai_credits_per_month`, so each plan has one
  monthly AI credit; every screen shows that number, as money in the
  account currency where a rate exists). It is 0 or more in both places:
  `-1` does not mean unlimited here and is refused. A
  month another path already funded is not funded again: billing v2's own
  cycle, or the old calendar grant (`YYYY-MM`) made in that month of the
  same period. Granting a month retires what is left of older calendar lots
  (another plan's, such as a trial's, or an earlier month's), as billing v2
  did, so the two never add up. The same holds for a period a Super Admin
  replaces (assign or revoke, migration 446): what is left of its own months'
  credit, the plan's and an upgrade's, ends with it (ledger `EXPIRATION`,
  reason `plan_period_replaced`), and an assignment then grants the new
  plan's month in full. So several assignments in a row leave the last
  plan's credit, and an extension at the end of a month gives a whole
  month's. What a reply in flight has reserved stays until it settles; bought
  packs, a Super Admin's credit and billing v2's lots stay the customer's.
  The AI wallet counts in its own unit (Rial).
- Billing v2's guard and lifecycle-mail triggers on `workspace_subscriptions`
  are dropped; its other triggers and functions went in 268, and its tables
  are in `billing_v2_archive` (see "Phase 7B (migration 268)").

### The hourly job (server/services/billing/account/job.ts)

Due periods every 5 minutes (`simple_billing_due` lease), so a workspace
moves to Free within minutes of its due moment. Beside it, every 5 minutes,
the saved cards' step (`simple_billing_card` lease, 3b below) and the open
checkouts (`simple_billing_recheck` lease, `recheck.ts`): a pending checkout
of ZarinPal, Zibal, NextPay or IDPay that has a stored reference is asked
about again, so a payment the gateway took while it did not answer the
customer's return is booked without them. From 15 minutes to 1 hour after
the checkout on every pass, then about once an hour until 24 hours; at most
50 a pass, one after the other, and a gateway that does not answer is left
alone for the rest of that pass. Only a confirmation has an effect, the same
as on the return (`verifyAccountPayment`); "not paid" or silence changes
nothing. A confirmation that is recorded but not booked yet is booked too,
whatever its gateway. Never asked: SEP, PayPing, the card gateways, Apirone.
The rest once an hour (first two minutes after start), under the
`simple_billing` ticker lease:
due periods again, the
month's AI credit, renewal reminders (7, 3, 1 days before; not sent when
auto-renew will pay or the next period is paid), trial reminders (3 and 1
days) and the end of a trial, pruning of unfinished payments (30 days), and
the `locks` step of phase 4 (below: a paused member's open chats back to the
queue, the deletion clock, the 30/7-day notices and the deletion; it acts
only while the edition's billing locks are on, at most 200 workspaces an
hour, a quarter of them kept for workspaces without an open clock). A
reminder is recorded in `billing_accounts.notices_sent` before it is sent
and taken back if the mail fails, so it goes out once. `SIMPLE_BILLING_JOB=off`
stops all of it on that process (renewals, the move to Free, AI credit and
reminders then wait for another process; only a workspace whose billing
page is opened has its own ended period processed): for a second replica
of a test install, never production.

The panel warns too: from 7 days before an unpaid due date (no prepaid
next period, and auto-renew cannot pay it) the sidebar banner and the
alerts bell say when the plan ends and link to the billing page
(`server/services/billing/account/renewalNotice.ts`).

### Billing emails

Templates (Super Admin -> Branding -> Email templates, per edition, fa/en/tr):
`billing_renewal_reminder`, `billing_renewed`, `billing_expired`,
`billing_plan_changed`, `billing_change_scheduled`, `billing_payment_receipt`,
`billing_plan_activated`, `billing_trial_ending`, `billing_trial_ended`, and
for the saved card (3b, sent in Multi Region only) `billing_card_renewed` (a
renewal the card paid, instead of `billing_renewed`; its `{card}` is "Visa ••••
4242", besides `{plan_name}`, `{amount}` (what the card was charged, VAT
included), `{balance}`, `{period_start}`, `{period_end}`),
`billing_card_payment_failed` (its `{failure_reason}` read from Paddle's
error code, as the billing page reads it), `billing_card_removed`, and for
phase 4 `billing_locked_data_deletion` (locked data is deleted on
`{deletion_date}`, sent 30 and 7 days before with `{days_left}`; also
`{plan_name}`, `{locked_summary}` such as "12 articles, 340 contacts", and
`{export_url}`; migration 265, both editions), and for card to card in the
Iranian edition `billing_transfer_rejected` (`{amount}`, `{reference}`,
`{reason}`; migration 440), which goes to the person who sent the transfer. A card
Paddle names no type for is "Card •••• 4242" in English and only "•••• 4242"
in Persian and Turkish, whose templates already say "card".
The server fills the variables in the edition's way (Toman, Persian digits
and the Persian calendar in Iran; the Gregorian calendar in Persian mail of
the international edition) and adds `billing_url`, `receipt_url`,
`{brand}`, `{year}`, `{support_email}`. Recipient: the billing profile's
invoice email, else the owner. `billing_change_scheduled` goes once per
target plan and interval per period (choosing back and forth mails each
once); an interval change names the interval ("Pro (monthly)").

Auto-renew starts off for every new account in 3a, Multi Region included:
its "default on" comes with the saved card (3b: saving a card turns it on),
so a card customer is never charged from a balance they did not expect to
be used.

### The saved card (phase 3b, migration 262)

Multi Region and Global only: edition `international`, region mode `multi`
or `global`, account currency USD, gateway `paddle` or `paddle_sandbox` with
its **Automatic card renewal (Multi Region)** switch on (off by default;
Super Admin → Providers → Billing). Iran never has a card: every card path
starts from a card row, and none is ever created there. Paddle setup,
permissions, events and the sandbox checks to run before switching it on:
`docs/operations/PADDLE_SANDBOX.md`.

- **What a card is.** One Paddle subscription per workspace with one
  recurring price we set (`billing_account_cards`; at most one live card,
  `active` or `past_due`). Paddle's clock charges it; our server only moves
  that clock to the end of the last paid period − 24 hours, and that price
  to the next period's plan, interval and price with VAT. Paddle can never
  be asked by our sync to bill: every change is `do_not_bill`, after a
  preview that shows nothing billed now.
- **Saving it.** "Renew automatically with this card" in the pay-online
  dialog (ticked by default, Paddle gateways only) for a plan or a renewal:
  the checkout charges the full price of the period (a renewal: the next
  period paid now) and its price recurs, so paying it makes Paddle create the
  subscription. `subscription.created` registers the card for the checkout's
  workspace (`billing_card_register`), points the account at it and turns
  auto-renew on. A second card of the same workspace (two tabs) is cancelled.
  The job registers a paid card checkout whose event never came. A card
  registered before its checkout settled waits up to 2 hours for it, counted
  from the later of the checkout being opened and the card being registered
  (a checkout paid hours after it was opened keeps its card).
- **Renewal.** Paddle charges the card 24 hours before the due moment. The
  transaction becomes a `card_renewal` payment (`billing_card_record_charge`,
  once per transaction) and is settled in one transaction
  (`billing_card_settle`): credited, then spent as the prepaid next period
  (`billing_card_apply_renewal`), which the due moment starts. No receipt of
  ours (Paddle mails its invoice); our mail is `billing_card_renewed`, which
  names the card. A renewal Paddle charged for the next period's very plan
  and interval renews at what it charged, even when the price rose since
  Paddle's item was last set (the new price applies from the period after);
  a price that fell is the one spent, and the rest stays in the balance.
  Its net, tax and VAT percent are the ones on Paddle's item (its
  `custom_data` carries `net_minor`, `tax_minor` and `vat_percent`; a VAT
  change re-syncs the item), so a VAT change Paddle's item could not follow
  before the charge never prints a percent the tax was not priced with.
  A payment that cannot be spent on the renewal (card no longer live,
  auto-renew off, already renewed, Free or unsold next, another plan or
  interval below the price) stays in the balance, with a receipt and a
  REVIEW log (`payments.review`).
- **Declined.** The card is `past_due`, `billing_card_payment_failed` goes out
  once per transaction, and the banner, the alerts bell and the billing page
  say so. A failed attempt Paddle reports after the transaction was collected
  (its notifications come in any order) changes nothing and is not mailed. The customer can update the card and pay (Paddle's
  update-payment-method transaction, in Paddle.js) or renew from the
  balance (the card is cancelled first, but only for a renewal that will go
  through: otherwise the renewal's own refusal is answered and the card
  stays). Turning auto-renew off then cancels the card at once (Paddle's
  retries stop; the plan runs to its end).
- **The due moment.** The server first asks Paddle for a paid renewal it
  never heard of and settles it. `billing_account_process_due` never renews a
  card account from the balance: with nothing prepaid the workspace moves to
  Free (no grace) and the card is marked `canceling`, then cancelled at
  Paddle at once (Paddle's own retries stop). A renewal that still arrives
  after that buys the plan again, but only for a card cancelled because it
  had not paid (`not_renewed`), and only when it covers that plan's price
  now (the balance is never spent on it unasked).
- **Upgrade.** Charged to the card: exactly the quoted difference, one
  `/charge` per payment row (`card_charge`, at most one pending per
  workspace), with `prevent_change` so a decline changes nothing. A charge
  whose answer never came is never posted again: it is looked up by the
  payment id on its item (the webhook, the verify route, which the dialog
  calls while it waits for up to a minute, the job) and fails
  as `charge_not_found` after an hour. Paddle's minimum is 70 cents. Only
  the total the button showed is charged (`expectedTotalMinor`, VAT
  included; another one answers `QUOTE_CHANGED` and the page reloads its
  VAT). Each attempt counts toward the 50 payment attempts an hour
  (`TOO_MANY_CHECKOUTS`). The page offers it only for a card whose gateway
  still has card renewal on for the viewer (`card.chargeable`); otherwise
  the upgrade is paid online or from the balance.
- **Plan changes.** Downgrade, interval change, Free and their cancel are
  3a's; triggers on the billing tables move the card's `sync_version`, and
  the reconciler (`card.ts` `syncCard`, after every action and from the job)
  moves Paddle's date and price, or cancels at Paddle's period end (Free,
  not sold, auto-renew off). Plan actions are refused while the card is
  `past_due` (`CARD_PAST_DUE`) and from 2 hours before Paddle's charge until
  Paddle moved its date on, at most 6 hours after (`CARD_RENEWAL_IN_PROGRESS`).
  The same window is also kept around the charge our own period expects (its
  end − 24 hours) while that renewal is not recorded, because Paddle moves
  its date on before the renewal reaches us; once that time has passed, a
  renewal Paddle charged is pulled and settled first, which ends it.
  The reconciler never moves Paddle's date earlier over a renewal Paddle
  charged that we have not recorded: it settles that renewal instead, and it
  decides again on what is paid right before it moves a date earlier (a
  renewal another notification settled meanwhile moves our date on). One
  that did not renew our period (charged at another amount, so credited as a
  top-up for review; or refused by a renewal guard) keeps Paddle's date too:
  Paddle is never asked to charge that period again. Nor is its date moved
  earlier while the checkout that saved the card is not settled here (a card
  saved mid-period paid the next period with it): that checkout is asked
  about first, and until it settles the date stays (`setup_unsettled`).
  Inside the freeze the reconciler changes only what never bills and never
  charges sooner, and only while Paddle's own 30-minute lock is still away:
  a date of Paddle's earlier than the one our period anchors (its end − 24
  hours, never the one clamped to now + 45 minutes, which would push a
  correct date on at every pass) is moved later; a stop is scheduled at
  Paddle's period end; and the item is set to the next period's (a plan or
  interval change made just before), with Paddle's date kept, after a
  preview that bills nothing and does not move that date (one that would
  waits). Never a date earlier.
- **Customer actions.** Auto-renew off: Paddle cancels at its period end
  first, then the flag goes off (on again before then undoes it); refused
  (`CARD_RENEWAL_IN_PROGRESS`) once Paddle's charge time has passed and its
  renewal is not recorded yet (its money would stay unspent). Remove card:
  refused at that same moment (never for a past_due card), else cancelled at
  Paddle first, then here; the plan runs to its end. A cancel made in
  Paddle's own portal is followed (auto-renew off, mail), never undone.
  "Renew from balance" with a card moves Paddle's charge one period on
  first, so the card does not pay the period the balance paid. Paying a
  renewal online is refused while a card is live (`CARD_PAYS_RENEWAL`).
- **Routing Paddle's events.** A transaction Paddle made from a subscription
  (any origin but a checkout's) and the subscription's own events are card
  events: they act only through our own card row or our own card checkout,
  never on the workspace their copied `custom_data` names (RESPOK's database
  is a clone of WebYar's), and never by the checkout's copied `intent_id`.
  A subscription not registered yet is our checkout's only while that
  checkout has no card and Paddle's checkout transaction names that very
  subscription. One that is not ours is acknowledged and nothing is done.
  Our `custom_data` (`workspace_id`, `card_id`) is written once; other keys
  Paddle keeps are left as they are. A refund or a
  chargeback of a card payment uses the refund path; a chargeback also
  cancels the card at once (REVIEW). A refunded card renewal that renewed
  the period turns auto-renew off (the card stops at Paddle's next date);
  one that renewed nothing (kept in the balance for review, such as a charge
  for a period already paid) changes nothing else. A chargeback reversal
  books nothing and is logged REVIEW for a person.
- **A deleted workspace.** Its card row is kept: a card not cancelled yet
  is marked `canceling` (`workspace_deleted`) instead of being deleted, and
  the job cancels it at Paddle. Its ledger rows and payments go with it:
  since 263 the purge (`admin_purge_workspaces`, used by workspace and user
  deletion) names the workspaces it purges, and the append-only ledger lets
  their rows go. Deleting a user keeps the ledger rows and payments of
  workspaces that survive (one the user topped up, say), with `actor_id` and
  `created_by` left pointing at the deleted user. Outside a purge the ledger
  stays append-only. Since 269 the money facts of the rows that go are kept
  in two append-only archives the revenue report reads (phase 6, "Revenue
  archive").
- **The job's card step** (every 5 minutes): cards to sync, paid card
  checkouts with no card, upgrade charges still pending, cards still to
  cancel at Paddle, and renewals Paddle charged whose event never came.
- **Routes.** `GET /account/:ws` adds `card` (with `chargeable`),
  `card_available`, `card_providers` (managers only); `POST checkout` takes
  `autoRenew`; `POST card/charge` (`{purpose: 'upgrade', planId,
  expectedNetMinor, expectedTotalMinor}`), `POST card/update`,
  `DELETE card`; `PUT auto-renew` answers the card too (International
  only).
- **Deploying.** The server reads the card table on every due step, plan
  action and renewal notice, Iran included (it finds nothing there): apply
  262 to WebYar's database by hand before merging, as every migration
  (RESPOK's migrator applies it on push). It is inert without card rows.
  On RESPOK the new backend may start before its migrator has applied 262:
  until then those reads treat the missing table as no card.

### Over the limit: computed locks (phase 4, migration 265)

Nothing is stored about what is locked. Per workspace and kind, SQL computes
the effective limit and a cutoff row; a row ranked after it is locked. A
downgrade, an upgrade, an override or a deleted row changes what is locked
at the next read, without writing anything to the locked rows.

- **The switch.** `billing_settings.locks_enabled` per edition, off by
  default (a fresh database has no row: off). While it is off nothing is
  locked, stopped or deleted anywhere: no row lock, no paused seat, no
  stopped channel, no new storage gate, no `quota_full` in the widget, no
  `over_quota` capture, no acknowledgement for a downgrade. The downgrade
  report is then a preview. Super
  Admin → Plans → Billing settings → Billing locks: a **Preview** of every
  active workspace on its current plan (what would lock now, and the
  workspaces whose X plugin stops), then the switch, which asks first
  (`/api/admin/billing/locks`, `/preview`). WebYar and RESPOK turn it on
  separately, after the owner has reviewed the preview.
- **Which limit.** The plan in force (the twin of `planSelection.ts`, else
  Free), the workspace's limit override first. Only a limit the plan names
  locks: an absent key, `-1`, or a value that is not a whole number locks
  nothing (registry defaults are never used, so the Trial plan without
  `max_agents` and every plan without `data_retention_days` lock nothing).
  The plan editor therefore does not write the default it shows for a lock
  limit (`max_agents`, `max_contacts`, `max_kb_articles`,
  `data_retention_days`) that an existing plan does not name, unless the
  Super Admin changes it. A workspace that is not `active`, or a self-host
  install without billing, never locks. Locks fail open: an unreadable plan
  locks nothing more; the create-time quotas stay fail-closed (503).
- **Ranking.** Oldest first by `(created_at, id)`; a missing `created_at`
  ranks first; limit 0 locks every row.
  - Knowledge base: every article, any status, against `max_kb_articles`
    (aliases `ai_kb_max_articles`, `kb_articles`).
  - Contacts: not spam, and not an anonymous widget visitor (no name, email
    or phone), against `max_contacts`; the contact quota counts the same
    rows (`billing_countable_count`).
  - Members: everyone but the owner and suspended members, against
    `max_agents − 1` (the owner holds a seat), keyed by user id. The seat
    count of invitations (`wi_resolve_seat_capacity`) reads the same limit
    (Free's 2 seats after a plan ends, no longer 0) and, while the switch
    is on, does not count suspended members (off, every member counts, as
    before: suspend, invite, reinstate cannot pass `max_agents`).
  - Chats: by last activity (`updated_at`, else `created_at`) older than the
    plan's `data_retention_days`. The widget, channel and support writers
    move `updated_at` with a visitor's message (no trigger does it; a
    channel menu tap does not), so a customer who comes back reopens the
    thread.
- **What a lock does.** Every refusal is a 403 `{error, upgrade_required:
  true}`.
  - Knowledge base: hidden from the help center, the widget, Telegram's help
    menu and the AI (retrieval re-check, index sync), read-only (403
    `kb_article_locked`, also from the AI KB builder's accept and publish);
    deleting stays allowed and unlocks the next article at once.
  - Contacts: listed blurred and redacted (only id and creation date leave
    the server), 403 `contact_locked` (with the plan's `limit`) on open,
    its chats list, its place, device and IP (`/visitor-intel/network`; a
    batch leaves it out) and edit; delete stays allowed. A new visitor is never
    blocked. In an unlocked chat a locked contact is redacted too (D4).
    The iPhone and Android apps read the row's `locked` and draw a locked row
    that opens nothing; the iPhone's text never mentions upgrading.
  - Chats: listed without subject or preview (`locked_by_retention`), 403
    `conversation_locked` (with `retention_days`) on messages, reply,
    change, claim and take-over.
  - Members: 403 `seat_locked` everywhere in that workspace except
    `GET /api/workspace-members/me`, which the app reads to show "your seat
    is paused" instead of the page; out of routing, push and email
    notifications. Their open chats return to the queue when the plan
    change applies, when a member is suspended or removed, from the hourly
    job, and when routing meets one. Suspended members are not routed
    either (this one applies with the switch off too).
  - Modules: stopped by their existing gates. Channels: stopped, settings
    and secrets kept; ingest answers 200 `{accepted: false, reason:
    'plan_locked'}` so providers do not retry, a reply in such a chat is
    refused (`plan_locked`) and a queued one cancelled, and the plugin
    catalog shows it as stopped. An unreadable plan stops nothing.
  - Storage: only new operator uploads are blocked (AI files, workspace
    icon, call-center avatar; 403 at the limit, 503 when unreadable); an
    inbound Yahoo Mail attachment is skipped and its message kept, with the
    file's name shown as not saved.
  - The monthly chat quota: the widget gets `availability.quota_full` and
    shows the leave-a-message form, and those messages are kept (tag
    `over_quota`).
  - Converting a learned answer to an article now counts against
    `max_kb_articles` like any new article (with the switch off too).
- **The report.** `billing_lock_report(ws, plan)` plus the server's modules,
  channels and AI credit (`locks/report.ts`). While the switch is on, the
  quote of a change to another plan at the period end, and of a plan bought
  with no paid period (a trial, Free, a lapsed plan), carries it
  (`lock_report`), and the plan picker shows it; when it lists anything,
  the change or the purchase from the balance needs the customer's "I
  understand" (`acknowledgeLocks`, else 409 `LOCKS_NOT_ACKNOWLEDGED` with
  the report). Its counts are those of now; the dialog says they are final
  at the effective date. With the switch off the quote carries no report
  and the change goes through as before. `GET .../lock-report` (managers)
  serves the panel's banner, which owners and admins see while something is
  locked, with the next deletion date and links to upgrade and export.
- **Export.** The owner (`workspaces.owner_id` only) can always export what
  is locked when the export runs, on every plan, whatever `contact_export`
  says: a ZIP (articles as JSON and Markdown, contacts as JSON and CSV,
  chats with their messages, in parts of a bounded size, `conversations.json`,
  `conversations-2.json` and so on, and up to 500 MB of attachments; at most
  50,000 rows per kind, the manifest says when more were left out), one at a time
  per workspace (`billing_lock_exports`). It is stored in the privacy-export
  storage when one is set up, else the workspace's own (not counted against
  its quota nor held to its upload size limit), and kept 7 days; each
  download link works once and for 15 minutes, and a new one can be asked for
  until then. While the workspace's own export storage is refused (its address
  is not public or does not resolve) an export fails and is tried again: it
  never goes to another storage, and a download answers 503. The hourly sweep
  looks at every expired file, whatever it could not delete before. Routes:
  `POST|GET /api/billing/account/:ws/locked-export`,
  `POST .../locked-export/:id/download-token`,
  `GET /api/billing/account/locked-export/download?token=`; a worker on
  every replica builds the file (`locks/exportWorker.ts`).
- **Deletion.** Only when the plan sets `locked_data_retention_days` (L; none
  does by default) and the switch is on. The hourly job records when it
  first saw a kind locked (`billing_lock_clocks`, a clock, not a lock: no
  row ids), sends `billing_locked_data_deletion` 30 and then 7 days before
  the deadline, and deletes only after both went out: at the latest of
  since + L, 30 days after the 30-day notice and 7 days after the 7-day
  notice. A notice is claimed first (one replica sends it) and recorded
  only once its mail went out; a claim never confirmed expires after 30
  minutes. It deletes only rows locked now and announced by the 30-day
  notice (`billing_locked_delete_targets`: created before it and past the
  cutoff it named, so a limit lowered later locks more rows that wait for
  an episode, and notices, of their own; a contact that began to count
  after the notice, `contacts.counted_since`, waits too), then the storage
  objects of the rows that are gone. Chats go in monthly batches (the 1st,
  00:00 UTC) with the cutoff fixed when the 30-day notice goes out, the
  first batch no sooner than L days after chats were first seen locked (the
  clock's row `start`). A clock runs on one plan (381): any change of plan
  starts it again with new notices, an upgrade that still leaves rows over
  the limit included, and a plan without L has none. Deleting rows or
  raising a limit until nothing is locked removes it; rows a raised limit
  unlocked are never deleted under a notice sent before. The report's
  `first_deletion_not_before` is the earliest date the running clock
  allows. Members are never deleted, nor are modules or channels. Turning
  the switch off re-indexes the AI knowledge of the workspaces whose
  articles were locked.
- **Deploying.** On WebYar build the three indexes of 265's header with
  `CREATE INDEX CONCURRENTLY` first, then apply 265 by hand (after 264) as every
  migration. Nothing changes until the switch is turned on.

Decisions the rules above leave open (agreed in the phase 4 design):

| # | Question | Decision |
|---|---|---|
| D1 | Every widget visitor creates a contact. | Spam and anonymous widget contacts (no name, email or phone) count neither for the quota nor for the lock. |
| D2 | "Chats older than retention": created or last active? | Last activity (`updated_at`, else `created_at`); a visitor's new message moves it. |
| D3 | Do suspended members hold seats? | No: not counted, not ranked; suspending frees a seat. |
| D4 | A locked contact in an open chat. | The chat works; the contact's link and stored fields are hidden. |
| D5 | Notices for chats that expire every day. | Monthly deletion batches: at most two notices a month. |
| D6 | What is deleted? | Articles, contacts and chats only. |
| D7 | Where the deletion clock lives. | `billing_lock_clocks`, written by the job; a downgrade writes nothing. |
| D8 | Channel messages while stopped. | Answered 200 and dropped, so providers do not retry. |
| D9 | Unreadable plan. | Locks fail open; create quotas stay fail-closed. |
| D10 | Leave-a-message over the monthly quota. | Kept and shown to operators, tagged `over_quota`; not locked. |
| D11 | Rollout. | A switch per edition, off by default, turned on after the Super Admin's preview; Iran stays off until the owner reviews it. |

### AI credit packs (phase 5, migration 264)

Fixed packs of AI credit, bought with one click from the balance or paid
online. Credit bought this way never expires; the plan's monthly credit is
spent first.

- **The packs.** Super Admin → Plans → AI credit packs, per edition and
  currency: Iran `IRR`; Multi Region / Global `USD` and `TRY`. Stored in
  `billing_settings.ai_packs` as `{"USD": [{"id": "m", "price_minor": 2000,
  "credit_minor": 2200, "active": true, "label": {"fa", "en", "tr"}}]}`. The
  price and the credit are both in the pack's own currency, in minor units
  ("$20 buys $22 of AI credit"; in Iran both in Rial, entered as Toman). At
  most 8 per currency; `id` is `^[a-z0-9][a-z0-9_-]{0,23}$`, unique per
  currency, and stays once saved; an Iranian price is whole Toman (a multiple
  of 10 Rial). None are seeded: until Super Admin saves packs, none are
  offered.
- **Who may buy.** Only a workspace whose plan has AI (module `ai_assistant`,
  overrides included; owner, 2026-12-25): without it `GET /ai` answers
  `plan_has_ai: false` with no packs, and buying or paying for one answers 409
  `AI_PACK_PLAN_REQUIRED`. The page then shows a short card that opens the plans
  on the AI tab, or the credit already held as kept. A payment that settles
  after the plan changed still delivers its pack.
- **When they are sold.** Only while AI billing is `ENFORCED` (in
  `METER_ONLY` credit blocks nothing, so selling it would mislead; the
  billing page hides the AI card), and only with an exchange rate for the
  account's currency (below). A payment made online that settles after the
  mode changed still delivers its pack: the money was paid.
- **The AI wallet's unit.** The AI wallet counts in Rial. A pack's credit is
  converted at purchase with the rate the AI meter charges with
  (`ai_exchange_rates`, the open row): `currency→IRR`, else `currency→USD ×
  USD→IRR`; IRR is 1. The rate and the wallet amount are kept on the ledger
  row. No rate: the pack is not offered and nothing is debited
  (`billing_ai_fx_unavailable`). The page shows the AI balance in the
  account's currency (`floor(wallet / rate)`), Toman in Iran: credit that
  ends (the plan's, and a refund's compensation lot) with its end date, and
  credit with no end (packs, Super Admin's credit) as never expiring. In Multi Region
  the `USD→IRR` rate is only an internal scale: changing it after packs were
  sold rescales every workspace's AI credit in dollars, so the pack editor
  warns about it.
- **From the balance** (`billing_account_buy_ai_pack`, one transaction, lock
  order account then AI wallet): an `ai_pack` ledger row of −price (no
  receipt: the money already had one when it came in), then a `PURCHASED` AI
  lot with no expiry (`ai_purchase_credit`, unchanged). The page sends the
  price it showed (another one: `QUOTE_CHANGED`, nothing charged) and a key:
  the ledger row is `ai_pack:<workspace>:<browser key>`, its lot
  `ai_pack_lot:<ledger id>`. A replay returns the same row and lot, before
  the pack is looked up, so it still answers after the pack was edited or
  removed; the same key on another workspace is refused.
- **Pay online** (purpose `ai_pack`, like a plan, renewal or upgrade): the
  gateway charges what the balance is missing (at least the top-up minimum),
  plus VAT; the settlement credits it with its receipt ("AI credit") and buys
  the pack in the same transaction (key `ai_pack:payment:<payment id>`). A
  pack changed or removed meanwhile, or a rate gone, leaves the money in the
  balance and says why (`purpose_result.error`). A saved card never pays for
  a pack.
- **What never touches purchased credit.** The month's grant, an upgrade, a
  change at the period end, the due moment (also the move to Free), the end
  of a trial, the expiry of lots, and phase 4's locks: they act on
  `PLAN_ALLOWANCE` lots or lots with an expiry only.
- **Refunds.** A refund of a payment that bought a pack reverses the pack
  first (`billing_ai_pack_reverse`): at most the refund's net share, never
  more than the pack's price in all, and never more than the share of the
  price its unused credit is worth (what a reply in flight reserved is not
  unused). That credit leaves the lot (AI ledger `ADJUSTMENT`, reason
  `ai_pack_refund`; the lot is `DEPLETED` when empty) and its price share
  returns to the balance as `ai_pack_return`; the refund is then taken from
  the balance as before. What the pack already used stays `shortfall_minor`
  and is logged REVIEW. A refund of a plain top-up whose money later bought a
  pack from the balance does not touch the pack.
- **Email.** `billing_ai_pack_purchased` (fa/en/tr, both editions), after
  every pack, with `{pack_name}` (the pack's name in the mail's language,
  else a generic "AI credit pack"), `{credit}`, `{amount}`, `{balance}`,
  `{ai_balance}` (empty without a rate) besides the common variables. A pack
  paid online also gets `billing_payment_receipt`.
- **The old Rial top-up** (`/api/ai-billing/.../topup/config|preview|checkout`)
  and its verify callback were removed in phase 7A (404); 267 credited what
  an old intent had paid. Super Admin's manual AI credit stays.
- **When it runs out.** While AI billing is `ENFORCED` and the assistant is on
  (and the plan and the platform allow it), the owner and the admins get an
  alert in the bell: critical when nothing is left, a warning when less than a
  tenth of the last monthly credit or pack is left
  (`server/services/billing/account/aiCreditLevel.ts`, the billing page's own
  wallet, kept 30 s). The AI section says that the assistant is not answering,
  and Activity names the reason of such a run. No e-mail is sent for it.
- **Not in this phase.** The plan's monthly AI credit per currency
  (`billing_plans.ai_allowance.USD`) is still read as IRR; phase 6's plan
  screens take it up.
- **Deploying.** Apply 264 to WebYar's database by hand before merging (it
  redefines settlement and refund, which the server calls); RESPOK's migrator
  applies it on push. It is inert until packs are saved and AI billing is
  `ENFORCED`. Then: set the packs, make sure RESPOK has a `USD→IRR` rate (and
  `TRY→USD` or `TRY→IRR`), and switch AI billing to `ENFORCED` when ready.


### Super Admin screens (phase 6, migration 266)

Migrations in the order they landed: 264 is phase 5 (AI packs), 265 is
phase 4 (computed locks), 266 is this phase. 266 does not depend on 265.
Everything is behind the single platform admin role (`requirePlatformAdmin`);
there is no finance sub-role. A credit or debit has its own safeguards
instead (below).

- **Where.** Finance (`/admin/finance`) shows the tabs Revenue (the default), Accounts, Gateways, AI and Audit.
  An account opens at `/admin/finance/accounts/:workspaceId`.
  `/admin/billing` redirects to `finance?tab=accounts`. Plans, prices and
  Billing settings stay in Plans (`/admin/plans`), whose tabs follow
  `?tab=`; `?tab=assign&workspace=<id>` preselects the workspace to assign.
  The assign form shows the running plan and the new end, takes a length and
  an end date, and asks first when the running period is cut or was paid for;
  the plan dialog of Users asks the same (`src/pages/admin/assignPlanExpiry.ts`).
  Both send what they asked about (`seen`, `subscriptionMark` in
  `shared/planAssignment.ts`), for a revoke too: when another subscription is
  stored by then (the owner bought a plan meanwhile) the server writes nothing
  and answers 409 `SUBSCRIPTION_CHANGED`, and the page reads the list again and
  asks with the fresh one. Without `seen` nothing is compared.
- **Change trail.** The last tab lists who changed which money setting, with
  the old and new value of the changed fields (`recordAdminChange`,
  `server/services/auditLog.ts`): plans (`admin.plan.*`, assign and revoke
  included), gateways and their credentials (`admin.gateway.updated`,
  `admin.gateway_credentials.updated`; a credential only says `changed`), the
  billing settings, card to card and the locks switch, the plan a new
  workspace starts on (`admin.signup_plan.updated`) and the AI billing's mode,
  rate, multiplier and model prices (`admin.ai_billing.*`; a price published
  on Providers → AI: `admin.ai_model.price_published`). A row that cannot be
  written never fails the change.
- **API** (`/api/admin/simple-billing`, `server/routes/adminSimpleBilling.ts`,
  every input checked with zod; client `src/lib/adminSimpleBillingApi.ts`,
  types in `shared/simpleBillingAdmin.ts`): `GET accounts`,
  `GET accounts/:ws` (`/ledger`, `/payments`, `/receipts/:ledgerId`),
  `POST accounts/:ws/adjust`, `GET revenue`, `GET gateways`; `GET/PUT
  settings` also carry `ai_currencies` and `ai_packs`. The read functions of
  266 (`billing_admin_accounts`, `billing_admin_account_payments`,
  `billing_admin_revenue_days`, `billing_admin_ledger_days`,
  `billing_admin_liability`) are `SECURITY DEFINER`, service_role only.
  `billing_admin_revenue_days` and `billing_admin_ledger_days` return one
  jsonb array, not a set of rows: a set-returning RPC is cut at db-max-rows
  (`DATABASE_MAX_ROWS`, 1000) without an error, and a long window has more
  day rows than that.
- **Accounts.** Every workspace, joined to its account (LEFT JOIN), so a
  workspace with no account yet can be found and credited. Filters:
  `with_account` (default), `all`, `positive_balance`, `auto_renew`, `card`,
  `prepaid`, `due_7d` (live paid plans, status active, past_due or
  trialing, ending within 7 days, or past due and not processed yet;
  expired and canceled ones are left out), `owner:<user id>` (every workspace the user owns, with or
  without an account). Sorts: balance (default), period end, last payment,
  newest, name. Search: name, slug, owner email (from `profiles.email`) or an
  exact workspace or owner id; `%` and `_` are literal. Above the list: what
  is owed to customers per currency (balances and prepaid next periods). CSV
  is built in the browser (no server export) and holds every workspace the
  filters match: it reads every page (100 at a time), not just the one on
  screen. Text cells that start like a formula (`=`, `+`, `-`, `@`) get a
  leading apostrophe.
- **An account.** Balance (Credit, Debit), plan (period, trial, scheduled
  change, prepaid next period, link to Plans → Assign), saved card, billing
  profile, then the ledger (admin rows show category, reason and the admin's
  email; `idempotency_key` is never sent), the payments with their refunds,
  and receipts in a dialog that prints only the receipt (`ReceiptDocument`,
  the same component the customer's receipt page renders). Opening it changes
  nothing: it never calls `processDueNow`, `ensureAccount`, `syncCard`,
  `cardView` or Paddle. A period that has ended but that the job has not
  processed yet shows "Due, waits for the job".
- **Credit and debit** (`billing_account_admin_adjust`, now 8 arguments; the
  6-argument call still resolves). Category (`goodwill`, `compensation`,
  `correction`, `migration`, `test`, `other`) and a reason of 3-500
  characters are required and stored in the ledger row's `description`. At
  most the currency's largest top-up per change (`TOPUP_LIMITS.max`, also
  checked in SQL). The server decides the currency (the account's, else the
  region's); the dialog shows the balance after the change, asks to confirm,
  and sends the balance and currency it showed: if either moved, 409
  `BALANCE_CHANGED` / `CURRENCY_CHANGED` with the fresh account and nothing
  is written. The command key is made when the dialog opens and kept for
  retries: a replay of the same change returns the first row (even with a
  stale balance); the same key with another workspace, sign or amount is
  `KEY_REUSED`. A debit never takes the balance below zero
  (`INSUFFICIENT_BALANCE`). The actor is always the signed-in admin (a body
  naming one is refused). At most 30 changes per admin per hour (429
  `TOO_MANY_ADJUSTMENTS`), counted from the ledger, so every backend process
  sees the same count: the admin's own `admin_credit` / `admin_debit` rows
  (`actor_id`) of the last 60 minutes. The backend reads that count first
  (`adjustRateLimit.ts`, the quick answer), and the booking enforces it
  again (migration 270): `billing_account_admin_adjust` takes a per-admin
  transaction lock (`pg_advisory_xact_lock` on the actor), counts, and
  refuses the change past 30 (`billing_adjust_rate_limited`, the same 429).
  So requests of one admin sent at the same moment, even each for another
  workspace, book at most 30. A refused attempt books no row and does not
  count; a replay of a key that already booked is not a new change and goes
  through at the limit too; a NULL actor (267's move) is not limited. An
  unreadable ledger answers 500 and books nothing. Deploying 270: apply it
  to WebYar by hand (one transaction, lock_timeout 5s, no table locked; dry
  run with its final `COMMIT;` turned into `ROLLBACK;`; re-runnable);
  RESPOK's migrator applies it on push. The server code works with or
  without it (without it only the quick read limits). Each change also
  writes an `audit_logs` row (`billing.admin_adjust`, shown in Finance →
  Audit), best effort and not on a replay. No mail goes to the customer; the
  row shows in the customer's history with its admin label; the reason, the
  category and who booked it are for admins only (`listLedger` and
  `getReceipt` leave them out). A credit is not spent by itself: it is used
  at the next due moment only if auto-renew pays from the balance.
- **Revenue** (per currency, never added across currencies; months of the
  edition's calendar: Jalali and Toman for Iran, Gregorian for
  international; days are cut in `Asia/Tehran` or UTC). From succeeded
  payments by `completed_at`: count, gross, VAT, net, split by purpose,
  gateway and source. Refunds count in the month they happened: 266 stamps
  `refunded_at` on every refund entry of `purpose_detail.refunds` (trigger
  `trg_billing_account_payments_stamp_refunds`; older entries were backfilled
  from their ledger rows, else the payment's `updated_at`). Net after refunds
  is net minus the refunds' net share. Test gateways are left out unless
  "Include test gateways" is on. A card renewal counts the net and tax stored
  on its payment; Paddle's own tax on USD is not ours and is not shown; a
  chargeback reversal books nothing. Balance movements (credits, debits,
  renewals, upgrades, packs, returns) are shown per kind and marked "Not
  revenue". 1-36 months (6, 12 or 24 on the page); the current month is to
  date. "This year to date" always comes from the 12-month report: while it
  loads the tiles wait, and if it fails they say so with a retry, never a
  sum of a shorter period. Chart labels carry a two-digit year in both
  calendars. Payments of a workspace deleted for good still count: since
  269 they are archived as they go and the report reads the archive, so a
  closed month does not change (the page and the CSV say so; see "Revenue
  archive" below).
- **Gateways.** A read-only card above the gateways table says, per gateway
  and account currency, whether it is offered and why not (not allowed in
  the edition, inactive, currency not accepted, cannot confirm a payment,
  test), plus Paddle's automatic card renewal. The rule lives once, in
  `gatewayListing()` (`gateways.ts`), which the customer's gateway list uses
  too. Reasons link to where they are fixed (the table below, or Providers →
  Billing at `/admin/providers?type=billing&provider=<name>`).
- **Plans.** `POST`/`PUT /api/plans/admin` accept only the plan columns
  (unknown key: 400 `INVALID_REQUEST` with `issues`); a price must be a
  whole number ≥ 0 (`INVALID_PRICE`; only the edition's currencies are
  checked, another stored currency is kept as it is); retention days
  (`locked_data_retention_days`, phase 4) are whole days from 1 to 36500
  (phase 4's range; a digits-only string is read as that number), or null /
  empty (never deleted); `ai_allowance` is whole numbers ≥ 0 per currency
  (null = none). A bad retention, `is_hidden` or `ai_allowance` answers
  phase 4's readable `error` with its `field` (and `issues`); the same
  schema backs phase 4's `cleanPlanExtras`. POST stores `is_hidden`,
  retention and `ai_allowance`. The plan form keeps phase 4's rule that a
  lock limit (`max_agents`, `max_contacts`, `max_kb_articles`,
  `data_retention_days`) an existing plan does not name is not written with
  its shown default unless the admin edits it. The
  form edits the monthly AI credit only in the currencies the grant reads.
  `billing_plan_ai_allowance` reads only `ai_allowance.IRR` (then the limit),
  so in Iran the form edits it under Pricing (as Toman), copies it into
  `limits.included_ai_allowance_irr` (the server does too) and hides that
  limit; in the international edition there is no USD or TRY field (it would
  be stored but never granted): the limit `included_ai_allowance_irr` stays
  in the limits editor and `ai_allowance.IRR` takes its value. It is shown and
  typed there in US dollars at the published USD→IRR rate (its date beside the
  field; the stored Rial moves only when the field is edited), and in Rial,
  said so, while no rate is published (`src/lib/aiCreditLimit.ts`; Finance →
  AI publishes the rate in both editions). A stored USD
  or TRY value is kept as it is, and plan cards show only the IRR credit.
  When the grant reads other currencies (a follow-up, not part of phase
  7), they join
  `GRANTED_AI_ALLOWANCE_CURRENCIES` in `PlansPage.tsx`. The VAT of each
  currency is shown read-only next to the prices, with a link to Billing
  settings.
- **Billing settings.** AI packs are edited by phase 5's `AiPacksPanel` (same
  tab, `PUT /ai-packs`); the settings `PUT` keeps the stored packs when
  `ai_packs` is left out, as the settings form does.
- **Users and Workspaces.** Users → Finance lists the accounts of the workspaces the user owns (instead of
  billing v2's `UserFinanceCard`), and a workspace's page shows a read-only
  billing summary with a link to its account. Both pages open from `?id=`.
- **Billing v2 retired.** `POST /api/billing/admin/grant`,
  `POST /api/billing/admin/plans` and `POST /api/admin/billing/reset`
  answered 410 `BILLING_V2_RETIRED` in phase 6; since phase 7A they are
  removed (404), with the flag and Finance's danger zone.
- **Known limits.** Payments purged before 269 was applied are gone (only a
  backup taken before the purge has them), so a month that lost them stays
  lower. Since 269 a purge no longer changes the report (below). (The adjust
  rate limit, once per process, is counted from the ledger since the phase 6
  follow-up, and enforced in the booking itself since 270.)
- **Revenue archive (migration 269).** When a payment that is revenue
  (succeeded, or carrying refunds) or a ledger row is deleted, whatever
  deletes it (the purge of a workspace or of a user's workspaces, or a plain
  workspace delete's cascade), an `AFTER DELETE` trigger copies its money
  facts into `billing_revenue_archive` (payment id, purpose, provider,
  source, status, currency, amount, net, tax, `tax_percent`,
  `refunded_minor`, the refunds with their `refunded_at`, created / updated /
  completed times, the workspace's id and name at that moment) or
  `billing_ledger_archive` (ledger id, kind, amount, currency, net, tax,
  receipt number, payment id, `created_at`, the workspace's id). No personal
  data is copied (buyer, `created_by`, `actor_id`, description). A row 263's
  purge keeps (a workspace that survives a user's deletion) is not
  archived; the pruning job's unpaid attempts never are. A plain workspace
  delete cascades after the workspace row is gone, so its name is empty
  there. `billing_admin_revenue_days` and `billing_admin_ledger_days` add the
  archived rows whose source row no longer exists (a row restored from a
  backup counts once); the API and the page are unchanged (the report is
  per month, currency, provider, source and purpose, never per workspace).
  The archives are append-only for every role (a trigger refuses UPDATE and
  DELETE, the owner's too). One change is let through: when a payment
  restored from a backup is deleted again, its archive row gains the refunds
  it got in between (and a higher `refunded_minor`, a later `updated_at`);
  an archived refund is never changed or removed, and no other column
  changes, so a closed month's refunds never drop. A second run of 269
  creates a missing trigger only and never drops one (a DROP TRIGGER on
  the payments or the ledger would take ACCESS EXCLUSIVE and could deadlock
  with a settle or a refund in flight); no application role may INSERT, UPDATE, DELETE
  or TRUNCATE them, and service_role may only SELECT (RLS on). So the only
  way a row gets in is the real deletion of a revenue row, and it is that
  row as it was. Their workspace column is `purged_workspace_id`, not
  `workspace_id`, and they have no user column: the purge deletes from every
  `public` table with a uuid `workspace_id`, `admin_delete_user` from every
  one with a user column. No migration may drop, empty, rewrite or rename
  them (`src/test/ci/migrationDataDestruction.test.ts`). Tests:
  `src/test/integration/simpleBillingRevenueArchive.pg.test.ts`. Deploying:
  apply 269 to WebYar by hand before merging (one transaction, lock_timeout
  5s, dry run with its final `COMMIT;` turned into `ROLLBACK;`; re-runnable);
  RESPOK's migrator applies it on push. Until it is applied the report and
  the purge work as before.
- **Deploying.** Apply 266 to WebYar's database by hand before merging, with
  a dry run inside `BEGIN ... ROLLBACK` first (the file has no
  `BEGIN`/`COMMIT` of its own and can be run twice); RESPOK's migrator
  applies it on push. Until it is applied the new screens fail (their read
  functions are missing), while the old server's 6-argument adjust call keeps
  working against it. After deploy, on both editions: the accounts list
  loads; credit and debit a test workspace with category `test` (the row
  shows in the customer's history and in Finance → Audit); revenue shows
  Jalali months and Toman on WebYar, Gregorian months and USD (TRY when
  present) on RESPOK; the three v2 endpoints answer 410.

### Phase 7A (migration 267)

7A moves what billing v2 still holds into simple billing and removes the v2
code. Nothing of v2's data is deleted or rewritten: the v2 tables, functions
and columns stay until 7B (migration 268) archives the tables into the
`billing_v2_archive` schema and drops the functions and columns. 267 is compatible with the code from before 7A,
so it is applied to WebYar's database by hand before the merge.

**What 267 does** (one `BEGIN … COMMIT`, `SET LOCAL lock_timeout = '5s'`;
it raises unless 265 and 266 are applied, and it can be run again):

- creates the schema `billing_v2_archive` and its table `migration_log`
  (one row per moved or waived item, `UNIQUE (source_table, source_id)`);
  no role but the owner can read either;
- `billing_account_process_due` no longer activates a v2 `scheduled` period
  (otherwise a period the move prepaid would start twice and its prepayment
  would come back); `billing_account_v2_next_period` (same signature and
  grants, for the code from before 7A) names only a v2 next period the move
  left to a person (`needs_review`, or an item whose apply failed): until it
  is resolved or waived, renew and the saved card refuse a second charge
  (`billing_already_renewed`), no reminder is sent, and `process_due` holds
  the workspace as it is (`{action: 'none', reason: 'v2_period_needs_review'}`)
  instead of renewing it from the balance or dropping it to Free. A period
  the move acted on, or one waived, no longer counts;
- `billing_account_grant_month`: a billing v2 period or cycle AI lot blocks a
  month only when it was granted within the period being funded. A v2 lot of
  a replaced period (the v2 month running when Super Admin assigns a plan)
  stays the customer's and no longer keeps the new period from its month's
  AI credit; a v2 period that simply runs on is still never funded twice;
- `app_review_seed_workspace` grants the App Review plan through simple
  billing (`billing_account_write_subscription` to 2099, `admin_grant`, then
  `billing_account_grant_month`), with no v2 period;
- adds `billing_v2_migration_plan(p_workspace_id)`,
  `billing_v2_migrate_to_simple(p_apply)` and
  `billing_v2_migration_waive(table, id, reason, actor)`; none is executable
  by `service_role`, `authenticated` or `anon` (operators and migrations
  only);
- runs the move (`billing_v2_migrate_to_simple(true)`) and prints its report
  as `NOTICE billing v2 move: {json}`;
- drops the v2 triggers on live tables: `trg_billing_enroll_workspace` and
  `trg_billing_v2_seed_new_workspace` on `workspaces` (a new workspace gets
  no v2 rows) and `trg_billing_v2_block_legacy_allowance` on
  `workspace_ai_balance_lots`.

**What moves.** IRR money is credited only in the `iran` edition (WebYar),
never converted, through phase 6's `billing_account_admin_adjust` with
category `migration` (an `admin_credit` with key `admin:v2:<table>:<id>`, no
new receipt: v2's own document was the receipt):

- a v2 wallet balance that matches its ledger (reason "Billing v2 wallet
  balance");
- an unapplied v2 payment, at its invoice's net share (subtotal − discount)
  or at amount − refunds ("Billing v2 unapplied payment");
- a paid v2 next period (`scheduled`): contiguous and in the future, it
  becomes simple billing's prepaid next period (a credit and an equal
  `renewal` debit, `next_period_prepaid_minor`, `next_period_start` and the
  scheduled plan), exactly what `billing_account_renew` leaves; already due
  and still running, it is activated (subscription written, AI month granted
  once); replaced (not contiguous), its money is credited to the balance
  ("Billing v2 next period, replaced"). Its money is also credited, and
  nothing is activated, when the period has already ended (v2 never started
  it: "Billing v2 next period, never started") or when its subscription was
  `canceled` (the move does not turn a canceled subscription back on:
  "Billing v2 next period, subscription canceled");
- subscription rows: `past_due` past its end and `free_fallback` become
  `expired`, `past_due` still running becomes `active`, `canceled` at period
  end becomes `active` with auto-renew off, a pending downgrade becomes the
  account's scheduled change, through `billing_account_write_subscription`
  (change `v2_migration`, a `plan_change_log` row, v2 columns cleared).

A payment intent is never a second copy of money v2 recorded elsewhere: a
`processing` or `succeeded` intent with a linked payment that received the
money (`succeeded`, `partially_refunded`, `refunded`) is ignored, because
that payment is the item the move credits (or reviews, or ignores as
already applied); one whose wallet deposit reached the v2 wallet is ignored
because the wallet is credited. Its details name the linked payment, its
state and its `migration_log` action.

Everything else is ignored (no money moved) or **`needs_review`**: nothing is
written for it and it is listed in the report with a reason and the item's
details (for an intent: any linked payment, its invoice and deposit). In the
`international` edition (RESPOK, a clone of WebYar's data) every v2 money
item is `needs_review`. Other reasons: a wallet that does not match its
ledger or is frozen, a payment not in IRR, a `processing` payment intent
whose money v2 never recorded (no payment that received it, no deposit), a
paid invoice never applied, an admin-granted next period with no money, a
prepay when the account already has another scheduled change or prepayment,
a subscription in `unpaid`, `incomplete`, `paused` or `suspended`, an amount
above the adjust cap. Each item runs in its own sub-transaction under the
account lock; a failed item is rolled back and reported, and that
workspace's later items wait for the next run.

**Reading the report and clearing items** (as `postgres`):

```sql
SELECT public.billing_v2_migrate_to_simple(false);  -- dry run: what would move, what needs review
SELECT public.billing_v2_migrate_to_simple(true);   -- move what is unambiguous now
-- after resolving an item by hand (e.g. Super Admin → Accounts → Credit, category migration):
SELECT public.billing_v2_migration_waive('billing_payment_intents', '<id>', 'paid at the gateway; credited by hand');
-- RESPOK's clone residue, after matching the ids against WebYar:
SELECT public.billing_v2_migration_waive(NULL, NULL, 'clone_residue: RESPOK was cloned from WebYar on 2026-10-07; same ids in WebYar');
```

A waive needs a reason of at least 3 characters; an item already moved or
waived is left as it is. 7B's migration 268 runs the move once more and
refuses to archive anything while an item is still open.

**Code removed in 7A.** The v2 routes (customer billing under
`/api/billing/workspaces/*`, checkout, verify-callback, payment intents,
status, portal, events, entitlement, `/api/billing/admin/*`,
`/api/admin/billing-v2/*`, the v2 Super Admin finance routes, AI top-up), its
services (invoices, payment intents, wallet, scheduler, dunning,
notifications, customer actions), the workspace v2 billing pages and payment
page, Finance's v2 tabs and the flag `LEGACY_BILLING_ENABLED`. What stays:
`GET /api/billing/plans` (the landing page reads it), the gateway webhook
(account payments, refunds and saved cards; an event naming neither, such as
a late one about an old v2 intent, is answered 200 and logged
`[billing] REVIEW`), gateways and provider credentials. Super Admin → assign
plan writes the subscription with `billing_account_write_subscription`
(change `admin_assign`), returns a replaced prepayment
(`billing_account_admin_replaced`, which since 446 also ends what is left of
the replaced period's AI credit) and grants the month's AI credit
(`billing_account_grant_month`). The dashboard's AI card reads the account
AI section. `src/test/ci/noV2References.test.ts` keeps v2 tables, the
columns 268 drops, removed RPCs, modules and API paths out of the code.

**Deploying 7A.** Back up first (a `pg_dump -Fc` of the v2 tables and the
simple billing tables on each database, copied off the server). Dry-run 267
on WebYar with its final `COMMIT;` changed to `ROLLBACK;` (not inside
`psql --single-transaction`: the file has its own `BEGIN`/`COMMIT`) and read
the `NOTICE` report; do the same on RESPOK so its report is known before its
migrator applies it. Resolve WebYar's `needs_review` items, apply 267 with
`PGOPTIONS='-c lock_timeout=5s'` (re-run on a lock timeout: the whole file
rolls back), record it in the migration ledger, then merge. Applying by hand follows
the repository's procedure for WebYar's database (CLAUDE.md, "Migrations":
a folder with `scripts/migrate-database.sh` and the file, `docker cp` into
the database container, run as `postgres`). After the merge, smoke-test on
both editions: assign a plan to a test workspace (subscription, AI credit,
plan change log), create a workspace (no v2 rows), the billing page, a
top-up and a renewal, the dashboard AI card, Super Admin → Finance, and one
hourly-job tick in the logs. Then a 48-hour soak with at least one daily
backup, and `billing_v2_migrate_to_simple(false)` on both databases with
`needs_review` empty (or waived) before 7B.


### Phase 7B (migration 268)

7B archives what is left of billing v2. No financial row is copied away or
deleted: the v2 tables move, whole, into the schema `billing_v2_archive`
(`ALTER TABLE … SET SCHEMA`), next to 267's `migration_log`. What goes is
code: the v2 functions and triggers, and nine columns of
`workspace_subscriptions` that only v2 used. 7B changes no server or client
code; 7A already stopped every reader (`noV2References.test.ts`). Phase 7
counts as done on a database once 268 is applied there.

**What 268 does** (one `BEGIN … COMMIT`, `SET LOCAL lock_timeout = '5s'`,
no `CASCADE` anywhere; it can be run again, and a second run finds nothing
to do):

0. **Locks first.** Its first statement takes `ACCESS EXCLUSIVE` on
   `workspaces`, `billing_plans`, `workspace_subscriptions` and then each v2
   table still in `public`, in that order — the order requests take them.
   Taken step by step instead (the column drop in 4 before the foreign keys
   to `workspaces` in 5), a request holding `workspaces` and then reading
   `workspace_subscriptions` would deadlock with it. Requests on those
   tables wait until the COMMIT (a second or two).

1. **Guards, before any change.** It raises unless 267 is applied. While v2
   tables are still in `public` it runs the move once more
   (`billing_v2_migrate_to_simple(true)`, which picks up anything written
   since 267) and raises `billing_v2_unmigrated: n item(s): …` (up to 20
   items, with a hint) if any `needs_review` item is neither resolved nor
   waived. Then every money item in `migration_log` (`credit`, `prepay`,
   `activate`, `credit_replaced`) must have its `admin_credit` ledger row
   (key `admin:v2:<table>:<id>`, same amount and currency), and per currency
   the log's total must equal the ledger's `admin:v2:` credits
   (`billing_v2_log_ledger_mismatch`); workspaces deleted since are left out,
   since their ledger went with them. A raise rolls everything back: nothing
   is archived.
2. **Simple billing stops asking about v2.** `billing_account_renew`,
   `billing_card_apply_renewal`, `billing_account_reminder_candidates` and
   `billing_account_process_due` are redefined from their latest versions
   with only the `billing_account_v2_next_period` condition removed
   (including 267's `v2_period_needs_review` hold in `process_due`; the
   guard made sure no such period is left), keeping their grants; then
   `billing_account_v2_next_period` is dropped.
   `billing_account_write_subscription` no longer clears the dropped columns
   (it still clears `canceled_at`, `past_due_since`, `grace_period_ends_at`
   and `free_fallback_at`). `admin_reset_settings_tables` no longer lists the
   v2 configuration tables. `billing_account_grant_month` names no v2 table
   and is unchanged: old v2 AI lots stay in `workspace_ai_balance_lots` and
   still keep a month from being funded twice.
3. **Triggers and functions dropped.** Every trigger on a v2 table, then
   every overload of every `billing_v2_*` function (the move's three
   functions too: their work is done, their log stays) and of the v2 engine
   (`billing_activate_period`, `billing_activate_due_periods`,
   `billing_settle_invoice`, `billing_apply_invoice_effects`,
   `billing_apply_subscription_payment`, the collection functions,
   `billing_recover_unapplied_invoices`), the v2 wallet
   (`billing_wallet_*`), the legacy allowance
   (`billing_legacy_allowance_active`, `billing_retire_legacy_allowance`),
   the freeze and append-only guards, the v2 notifications
   (`billing_notify_*`), `billing_enroll_workspace` and
   `admin_reset_billing_data`. Kept: `billing_touch_updated_at`
   (`billing_gateways`), `billing_purge_active`, `expire_stale_trials` and
   every `billing_account_*`, `billing_card_*`, `billing_lock*` and
   `billing_admin_*` function.
4. **Columns dropped** from `workspace_subscriptions`, with their foreign
   keys and checks: `current_period_id`, `v2_allowance_effective_period_id`,
   `billing_engine_version`, `billing_v2_effective_at`, `billing_anchor_at`,
   `next_invoice_at`, `next_plan_id`, `pending_change_type`,
   `pending_change_currency`. `billing_interval`, `trial_start`,
   `free_fallback_at`, `past_due_since`, `grace_period_ends_at` and
   `canceled_at` stay: they still have readers (entitlement, plan selection,
   the plan banner), and since 267 they stay NULL.
5. **The 28 v2 tables move** to `billing_v2_archive` with every row, index,
   identity, check and the foreign keys between them: `billing_payments`,
   `billing_payment_intents`, `billing_payment_allocations`,
   `billing_subscription_applications`, `billing_subscription_periods`,
   `billing_invoices`, `billing_invoice_lines`,
   `billing_invoice_applications`, `billing_invoice_collections`,
   `billing_wallet_accounts`, `billing_wallet_ledger`,
   `billing_wallet_deposits`, `billing_period_allowance_grants`,
   `billing_entitlement_cycles`, `billing_notification_jobs`,
   `billing_retention_signals`, `billing_v2_audit`, `billing_v2_rollout`,
   `billing_v2_policy`, `billing_v2_workspace_policy`, `billing_v2_jobs`,
   `billing_v2_worker_health`, `billing_currencies`,
   `billing_exchange_rates`, `billing_tax_rates`, `billing_coupons`,
   `billing_coupon_redemptions`, `billing_usage_items`. Before the move each
   loses its policies and its foreign keys to tables that stay
   (`workspaces`, `billing_plans`, `workspace_subscriptions`), so deleting or
   purging a workspace, or deleting a plan, neither stops at an archived row
   nor cascades into one (`admin_purge_workspaces` scans `public` only). The
   dropped keys' definitions are printed in the `NOTICE billing v2 archive:
   …` line, with each table's row count. Afterwards `PUBLIC`, `anon`,
   `authenticated` and `service_role` have no access to the schema or its
   tables; row level security stays on, with no policy. `billing_gateways`,
   `billing_provider_credentials` and `billing_events` stay in `public`
   (simple billing uses them).
6. **Data.** The email templates only v2 sent (`subscription_activated`,
   `wallet_deposit_received`, `ai_credit_purchased`, `trial_ending_soon`,
   `trial_expired`) are copied with every column into
   `billing_v2_archive.email_templates` (plus `archived_at`), then deleted
   from `public.email_templates`. The retention policies of the archived
   tables are deleted (the retention job reads `public`). Plans with
   `limits.included_ai_allowance_irr` and no `ai_allowance.IRR` get it as
   `ai_allowance.IRR` (`billing_plan_ai_allowance` reads that first, so no
   plan's month changes); the limits key stays, as it is also the
   per-workspace override key.
7. **Backup role.** When the role `webyar_backup` exists and is not a member
   of `pg_read_all_data`, it gets `USAGE` on the schema and `SELECT` on its
   tables, so the in-app `pg_dump` keeps working
   (`docs/operations/DATABASE_BACKUPS.md`). On WebYar it is a member of
   `pg_read_all_data` already, so nothing is granted there.
   Super Admin → Database's JSON backup, SQL dump and one-click migration
   read the archive too: `admin_export_archive_tables` lists its tables and
   columns, and `admin_export_table` takes `billing_v2_archive.<table>`. The
   JSON backup carries them as `billing_v2_archive.<table>` keys (its restore
   reloads `public` only), the SQL dump as `INSERT INTO
   "billing_v2_archive".…` (the target's migrations create the tables), and
   the migration copies them into the target's archive (a target without it
   gets a warning per table).
8. **Post-checks** (`billing_v2_archive_check_failed`, listing every
   failure, and the whole file rolls back): no v2 table left in `public`; no
   foreign key across the archive's edge; outside the archive no function
   body, view, trigger or policy names an archived table, a dropped column or
   a removed function (matched in any letter case: an unquoted
   `PUBLIC.BILLING_INVOICES` is the same table), and no object depends on an
   archived table; no application role can reach the archive.

**Reading the archive.** As `postgres` (or the backup role):
`\dt billing_v2_archive.*`, then for instance `SELECT * FROM
billing_v2_archive.billing_invoices WHERE workspace_id = '<id>'`. The
records are complete; the v2 engine that interpreted them is gone. No
migration may drop the archive, empty or rename its tables, or move them
out (`src/test/ci/migrationDataDestruction.test.ts`), and a financial table
may only ever move into `billing_v2_archive`. Removing it later needs its
own deliberate migration and a change to that test.

**Restoring a table** (by a person, as `postgres`, only when a record must
live in `public` again; reading it in place is usually enough):

```sql
BEGIN;
ALTER TABLE billing_v2_archive.billing_invoices SET SCHEMA public;  -- indexes and keys between v2 tables move with it
-- the keys to public that 268 dropped: copy each definition from 268's NOTICE
-- (or from the migration that created it); NOT VALID, because rows of
-- workspaces or plans deleted since would fail the check:
ALTER TABLE public.billing_invoices ADD CONSTRAINT billing_invoices_workspace_id_fkey
  FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE NOT VALID;
COMMIT;
```

Its policies and grants are not restored (no code reads it any more; take
them from the migrations that created them if one should). An email
template comes back with `INSERT INTO public.email_templates (<columns>)
SELECT <columns> FROM billing_v2_archive.email_templates WHERE slug = '…'`.
The off-server dumps taken before 267 and before 268 (below) restore with
`pg_restore` into a scratch database, never over the live one.

**Moving a database.** `scripts/db/move-data.sh` copies `public` only; it
stops when the source's archive holds records unless
`BILLING_V2_ARCHIVE=separately`, and prints the command that copies the
whole archive in one transaction (`docs/DATABASE.md` §6).

**Deploying 7B** (after 7A has run everywhere for at least 48 hours, with at
least one daily backup since, and `billing_v2_migrate_to_simple(false)`
showing no open `needs_review` on both databases, or every item waived; on
RESPOK the clone residue is waived as `clone_residue` after matching its ids
against WebYar):

1. Check RESPOK's overlay (`/data/respok/migrator/overlay.sql`) for the 28
   table names and the 9 column names; the overlay runs after every
   migration, so a match is fixed and proved with
   `/root/respok/overlay-guard-test.sh` before the merge.
2. Back up both databases: `pg_dump -Fc` of the v2 tables, the simple
   billing tables, `workspace_subscriptions`, `plan_change_log`,
   `email_templates`, `data_retention_policies` and `-n billing_v2_archive`;
   `pg_restore -l` the file and copy it off the server. Check `df -h /`
   (below 75%), then Coolify's "Backup now".
3. WebYar: dry-run 268 with its final `COMMIT;` turned into `ROLLBACK;`
   (not inside `psql --single-transaction`), read the `NOTICE` lines, then
   apply it by hand at a quiet time with `PGOPTIONS='-c lock_timeout=5s'`
   (the locks on `workspaces`, `billing_plans` and `workspace_subscriptions`
   are held until the `COMMIT`; on a timeout everything rolls back, run it
   again) and record it in the migration ledger.
4. Merge 7B. RESPOK's migrator applies 268. If it raises
   `billing_v2_unmigrated`, nothing was archived: resolve or waive the
   items, then queue the DB Migrator (app 40) again.
5. After: Super Admin → Database → Backup on both databases (the in-app
   `pg_dump` must succeed with the new schema; on RESPOK confirm which role
   it uses, see `DATABASE_BACKUPS.md`), `\dt billing_v2_archive.*` with row
   counts compared with the dump, and 7A's smoke test again.

### Card to card (Iranian edition, migration 274)

A temporary way to top up the wallet while no online gateway is live. Only
the wallet is topped up this way; plans, renewals and AI packs are then paid
from the balance as usual.

- **Bank account.** Super Admin → Finance → Card to card: holder name, card
  number (16 digits, Luhn checked), IBAN (شبا; IR + 24 digits, mod-97
  checked), bank name, and the switch that offers the method. Stored in
  `billing_settings.card_transfer` of the `iran` row
  (`shared/cardTransfer.ts` cleans and validates it). The account view
  (`GET /api/billing/account/:ws`) returns `card_transfer` to managers only
  in the Iranian edition, only when the switch is on and every field is set,
  only for an IRR account.
- **The payer.** The top-up dialog offers "Online payment" and "Card to card"
  (only the latter when no gateway is live). Card to card shows the amount to
  transfer (credit + VAT), the account drawn as the bank card with copy
  buttons, then the transfer form: tracking number (required, digits),
  transfer time (within 30 days), the last four digits of the payer's card
  (optional), a note, and the bank receipt (JPG/PNG/WebP/PDF, at most 5 MB;
  the declared type must match the file's first bytes). The billing page
  lists the workspace's requests with their state; one awaiting review can be
  withdrawn.
- **Requests.** `billing_card_transfers` (service_role only). The receipt
  file is platform-owned (`platform/billing/card-transfers/<ws>/<id>-receipt.<ext>`),
  never counted toward the workspace's storage, and streamed by the backend
  only to the workspace's managers and to Super Admins. Limits: three
  requests awaiting review and ten a day per workspace; a tracking number
  backs one pending or approved request at a time.
- **Review.** Finance → Card to card lists the receipts (awaiting review
  first). Approve credits the amount asked for, or another amount the admin
  enters (VAT recomputed on it), through `billing_card_transfer_approve`: in
  one transaction it creates a `manual` payment, records it verified
  (reference `card_transfer:<request id>`) and settles it with
  `billing_account_settle_payment` — the same numbered receipt, ledger row,
  balance, `billing_payment_receipt` mail and revenue (provider `manual`) as
  a gateway payment. Approving again replays. Reject needs a reason, shown to
  the workspace. Both write an audit row (`billing.card_transfer_approved` /
  `billing.card_transfer_rejected`).
- **Who is told** (migration 440). The Card to card tab of Finance carries the
  number of requests awaiting review. Every platform admin gets the mail
  `card_transfer_waiting` when a request arrives, at most once an hour
  (`billing_settings.card_transfer_told_at`, taken with one conditional
  UPDATE; `account/cardTransferMail.ts`): a request that comes inside the
  hour is told after it by the billing job, and an hour with nothing new
  sends none. The person who sent a request that is rejected gets
  `billing_transfer_rejected` with the reason (the workspace's billing
  recipient when that account has no address). Both templates are in
  Branding → Email templates; only the Iranian edition sends them.

### Pricing-page tabs and the badge (migration 305)

Owner, 2026-11-30: the pricing pages of WebYar (webyarlanding, fa/en/tr) and
RESPOK (spok) show the plans in two tabs, «پشتیبانی انسانی» / Human support /
İnsan desteği and «انسان + هوش مصنوعی» / Human + AI / İnsan + Yapay Zekâ,
and the badge is the Super Admin's choice per plan, no longer the middle
plan guessed from its position.

- **Data.** `billing_plans.pricing_group` (`text NOT NULL DEFAULT 'human'`,
  `CHECK (pricing_group IN ('human','human_ai'))`) and
  `billing_plans.is_popular` (`boolean NOT NULL DEFAULT false`; any number of
  plans may wear it). Every existing plan lands in `human` with no badge. One
  rule for reading them, `shared/pricingGroup.ts`: anything but `human_ai`
  is `human`.
- **API.** `GET /api/plans` (public) returns both on every plan, next to
  `slug`, `prices`, `entitlements`, `limits`, `is_free`, `sort_order`,
  `localized`, `default_currency` … Until 305 is applied the read falls back
  to the columns it had (`server/lib/missingColumn.ts`) and answers `human`
  and `false`, so the sites keep one list. `POST`/`PUT /api/plans/admin`
  whitelist both (`pricing_group` one of the two, `is_popular` a boolean;
  anything else is 400 `INVALID_REQUEST`); a new plan defaults to `human`
  and `false`. Before 305 a save that keeps those defaults still goes
  through; another tab or the badge needs 305.
- **`signup_trial_days`** (owner, 2026-12-02; top level, next to `plans`):
  the days a new signup gets on the trial, read as
  `applySignupPlanToWorkspace` gives it (`signupTrialDays()` in
  `server/services/billing/signupPlan.ts`: the signup policy is `trial` and
  the active, non-free plan `trial` has `trial_days` > 0), else `null`, also
  on any read error (the plans are still returned); the sites show their
  free-trial banner only for a number above 0, never a hard-coded length.
- **`ai_credit`** (owner, 2026-12-02; on every plan): `null` when the plan's
  monthly AI credit (`planAiAllowance`) is 0, else `{ irr, usd,
  conversations, cost_per_conversation_irr, model }` (`aiCreditOf` in
  `shared/planLimits.ts`): `usd` at the AI wallet's rate
  (`aiWalletRate(config, 'USD')`, read once per request; 2 decimals; `null`
  when the rate cannot be read or the amount rounds to $0, never failing the
  list), `conversations` = `irr / cost_per_conversation_irr` rounded to 10 /
  50 / 100, at least 10. The sites show it as the Human + AI cards'
  «اعتبار هوش مصنوعی ماهانه» / "Monthly AI credit" row; the legacy
  `limits.ai_credits_per_month` stays.
  - **Prices follow the model** (PR 4, 2026-12-16; one rule since
    2026-12-17; `docs/design/2026-12-16-ai-models.md` §2.10,
    `server/services/ai/conversationPricing.ts`,
    `docs/operations/AI_MODELS.md` "Prices follow the model"): the cost of
    one conversation is the effective platform default's open rate card ×
    the USD→IRR rate × the GLOBAL sell multiplier × the token profile in
    use: the assumed 5,500 input / 900 output tokens until Super Admin →
    Providers → AI → Routing → "Use the measured profile for prices" is on
    with a saved measurement of at least 300 conversations from 10
    workspaces (none over a quarter). With `gpt-6-luna` that is 6,936 Rial
    on WebYar and 8,884 on RESPOK (2026-12-17). The effective default is the
    first chain model that is enabled, priced and neither retired nor dead
    (a cooldown does not move it; the legacy `default_ai_provider` model
    without a chain). 60 s per process, dropped by cache scope `ai`.
  - **The fallback** `AI_CONVERSATION_COST_IRR` (7000 Rial since
    2026-12-17; 5000 before) answers only when an input is missing (no
    priced model, no FX rate or multiplier, a failed read): then
    `cost_per_conversation_irr` is 7000 and `model` is `null`.
  - The two fields are additive: `cost_per_conversation_irr` (Rial) and
    `model` (`{ display_name }` only: never a provider, host or key). The
    landing sites (webyarlanding, the RESPOK site) read `irr`, `usd` and
    `conversations` only and need no change.
  - The billing page counts the same way (one rule): at the model the
    workspace saved (PR 3) on a plan with `ai_model_choice` (from the saved
    choice and the catalog, never the live route, so a cooldown does not
    move it), else at the platform default, with the workspace's own
    multiplier and the same profile in use as the website and PR 3's model
    card; 7000 Rial only when an input is missing: the plan picker's
    `ai_conversations` / `ai_conversation_model` per plan, and the AI card's
    `conversations` (the cost of one conversation in the account currency,
    unrounded: Rial shown as Toman in Iran, USD or TRY abroad at
    `billing_ai_wallet_rate`; the wallet's conversations and each pack's
    rounded down). The picker's `ai_conversations` are rounded down too, as
    the model card counts; only the website uses the pricing-page rounding.
- **Super Admin → Plans.** Each plan card shows its tab as a chip and a star
  that turns the badge on or off at once (a `PUT` of `is_popular` alone);
  the plan editor's General section has «تب صفحهٔ قیمت» (the tab) and the
  badge switch.
- **The billing page's plan picker** (`GET /api/billing/account/:ws/plans`,
  `listPlanOptions`) carries both too: the dialog shows the two tabs only
  while both have a plan sold in the account's currency (else one list, as
  before), opens on the tab of the plan it was opened on or of the
  workspace's plan (else Human support), and shows the badge.
- **The sites** (their `src/lib/plans.ts`, `plans.server.ts`): a plan's
  `group` is its `pricing_group` (missing or unknown: `human`); `popular` is
  `is_popular` when the API sends it as a boolean on any plan, else the old
  middle-plan rule per tab. The tab bar shows only while both tabs have a
  visible plan after the site's own filters (RESPOK hides the Human + AI tab
  and its plans while its AI switch is off); otherwise the page is one list
  as before, and so is the built-in fallback with no API. The default tab is
  each site's own admin setting `plans.defaultTab` (`human` | `human_ai`,
  default `human_ai`); `?plans=human` or `?plans=ai` opens a tab and wins
  over it. The monthly/yearly toggle stays one control above the tabs; the
  comparison table follows the open tab.

Rollout:

1. WebYar: apply `305_billing_plans_pricing_group.sql` by hand on the
   production database **before the merge** (CLAUDE.md "Migrations": a dry
   run inside `BEGIN … ROLLBACK` first; it only adds two columns with
   constant defaults and a check, rewrites no row and writes no other data;
   a second run changes nothing), and record it in the ledger. RESPOK: its
   DB Migrator applies it on push; the backend reads the old columns until
   then.
2. Merge and deploy the backend, then the sites.
3. Super Admin → Plans on each brand: put each plan in its tab and star the
   plans that wear the badge. Until both tabs hold a plan the sites show one
   list, as before.
4. On each site's admin, choose the default tab (Plans settings).

Way back: the sites ignore the two fields when they are missing, so the
code can be reverted alone; the columns can stay (or
`ALTER TABLE public.billing_plans DROP COLUMN is_popular, DROP COLUMN
pricing_group;` once no deployed code reads them).

