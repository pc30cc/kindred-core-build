# Notes for Claude Code sessions

## Running the Android app for someone to see (Mac)

The owner's MacBook Pro is reachable through Desktop Commander as
`rass-MacBook-Pro-7.local`. To put the app on its screen, use the launcher
that is known to show a picture there:

```sh
~/dev/webyar-emulator.command
```

It starts `Webyar_API36` with `-gpu swiftshader_indirect` (flag, not
`config.ini`), waits for boot and opens `com.webyar.ai`. Do not use
`Webyar_API37` (SurfaceFlinger crash-loop) or `-gpu host` (black window), and
keep `hw.display1.*` at 0 in the AVD (a second display halves the phone).
Build from a separate worktree (`~/dev/kcb-ui-preview`), never from the
owner's checkout in `~/dev/kindred-core-build`, which is on their own branch.

Why each of those holds, with measurements: `docs/ANDROID_LOCAL_DEV.md`.

## Before building an Android release

WebYar 1.10 (`versionCode` 33) is on the site since 2026-12-25 (Cafe Bazaar
gets each new file from the owner, by hand; the last one known there is 1.8,
`versionCode` 29); RESPOK 1.1.0 (`versionCode` 9) is on the site
only. Read `docs/ANDROID_RELEASE.md` → "Before the next release" first: every
WebYar build must keep `com.webyar.ai`, be signed with
`~/dev/webyar-release.jks` and use a `versionCode` above the last one
published (33).

## Widget templates (chat widget and call center widget)

Any new or changed widget design (template, skin, theme, fonts) follows
`docs/operations/WIDGET_TEMPLATE_RULES.md`, and the procedure is the project
skill `widget-template` (`.claude/skills/widget-template/SKILL.md`). In short:
no font bytes or `@font-face` in template stylesheets (faces only in the
document-level fonts stylesheet, woff2 with `unicode-range`), no network or
storage in renderers, only hashed file names without `?v=`, the size budgets
in `src/test/widget/templateRules.test.ts`, which checks every template in
`shared/widgetTemplates.ts`. Never raise a budget without the owner's say.

WebYar's chat widget has three templates: `default` (the original look; it
may change since 2026-10-21 (owner), but keeps its look and the budgets),
`t1` and `t2` (the 2026-10 designs, see
`docs/chat-widget-handoff/IMPLEMENTATION_NOTES.md`). Ids are neutral; the
names people see live in the Super Admin's catalog (migration 275), and a
template is worn only once the Super Admin enables it. Persian text in the
widget is IRANSans only (owner). Core behaviour only t1/t2 use lives in the
lazy `public/widget/runtime-ext.js`, gated on the renderer's `features`, so
`default` visitors never download it. The rating card follows the closed line
in every template (the template's `csat` option, on by default; t2's five
faces, stars in `default` and `t1`). Its flow is Core's
(`public/widget/runtime.js`, `ctx.rating`), so `default` rates without the
lazy modules, and a renderer only draws `view.csat`.

The call center widget (`public/call-widget`) wears the 2026-10 handoff
designs: template `default` is WebYar's (skin `presentation-default.css`),
`intl` is RESPOK's (`presentation-intl.css`, over the same renderer). A page
load is the loader, the registry, the engine (built: `runtime-core.js` and
the widget's one language, `runtime-i18n-<id>.js`; rules doc §5), the core
(`presentation-default.js`, which draws the launcher), `runtime.css`, the skin
and the fonts stylesheet; the panel (`presentation-default-panel.js` and
`.css`) loads on the visitor's first intent (rules doc, "Call widget panel").
Its budgets are `BUDGETS.call` in the same test. Since 2026-11-28 (owner)
it runs only on the workspace's registered website (its verified
`workspace_domains`) and the call center's own list (Install → Allowed
domains), never by the chat widget's rule; the plan's
`max_call_widget_domains` (registry default 1 = the registered website, -1 =
unlimited) bounds them, checked only when a save adds a site
(`server/services/callCenter/callWidgetDomains.ts`). Its on/off switch is in
the call center's masthead, for the workspace owner only. The
pixel gate is `e2e/callWidgetScreens.spec.ts` (Tier A, both brands, against
the handoff's boards). Decisions, deviations and rollout:
`docs/call-widget-handoff/IMPLEMENTATION_NOTES.md`. Members join a call room
as `operator:<opaque reference>` (or `admin:`, `internal:`) with their profile
name only (`server/services/calls/operatorIdentity.ts`): never put a
user id or an e-mail in a LiveKit identity, name or metadata (the visitor
sees them). After a transfer the desktop apps step out when the identity the
transfer's answer names (`assigned_participant_identity`) is in the room.

## Avatars: a silhouette or the workspace mark, never a letter (owner, 2026-10-24)

An operator or team member without a photo shows the platform's person
silhouette, and a workspace without a logo shows the workspace (storefront)
mark: never initials or a first letter, on every surface (chat widget, call
widget, web panel, the native apps) and in every new design or change. The
two glyphs live once in `shared/avatarGlyphs.ts`; the guards are
`src/test/widget/avatarGlyphs.test.ts`, `src/test/layout/noLetterAvatars.test.tsx`
and `src/test/native/avatarGlyphs.test.ts`. Visitors and contacts in the
operator panel keep their own look.

## The dashboard's language (owner, 2026-10-31)

The panel's languages are a Super Admin setting in both editions (Branding →
Platform settings: the active languages, the default one, the language
switcher shown or hidden) and never change the brand: WebYar in English or
Turkish stays WebYar (Toman, Iranian gateways, +98). They cover the
dashboard, its sign-in pages, Super Admin and operators' push and API texts;
what visitors and customers read (widget, AI, Telegram, every e-mail,
operators' included, help center, knowledge base) keeps the region's
languages (Persian only in Iran; in Multi the active languages serve both).
WebYar's AI answers in Persian whatever the visitor writes in; RESPOK's in the
visitor's language (owner, 2026-12-27). A WebYar workspace is Persian
(migration 449); one whose `workspaces.default_locale` is `en` or `tr` answers
in that language (`server/services/ai-agent/workspaceLanguage.ts`), as App
Review's sample shop does; the review notes say so.
The default shows for everyone who has not picked a language in a switcher
(`app-locale-choice`; in Iran the old `app-locale` is never a pick).
One rule, `shared/panelLanguages.ts`; details in
`docs/operations/EDITIONS.md`, "The dashboard's languages".

One exception, temporary (owner, 2026-11-01, for Apple's App Review; to be
removed later): in WebYar an account that has not moved money follows the
dashboard's language for its currency: Persian pays in Toman through the
Iranian gateways as before, any other language in US dollars with Apirone
(USDT on TRON, the plans' USD prices, the fee on the customer, what arrives
is credited). Once money moved the currency stays. Apirone is refused in
RESPOK. Migration 292 is applied by hand before the merge; setup and the way
back: `docs/operations/APIRONE.md`.

## The knowledge base on the owner's Mac (owner, 2026-10-24)

`~/Desktop/WebYar-RESPOK/knowledge-base` on `rass-MacBook-Pro-7.local` (inside
the iCloud folder `WebYar-RESPOK`) is the project's lasting memory: the
owner's decisions (`00-decisions/DECISIONS.md`), the roadmap (`01-roadmap`),
research, evaluations, designs with their screenshots, reports, security
fixes and the deploy log. After every step (a decision, a design, a PR merged
and deployed) update it, in Persian for the owner. Text goes through Desktop
Commander's `write_file`. Never push a commit only to carry a file to the Mac
(an image, a report, a scratch file): this repository is public since
2026-12-17, and a commit pushed and then reset stays readable by its id (the
repository's activity lists it). A PR's code still reaches the Mac's worktrees
through its pushed branch. A small binary (an image) goes through Desktop
Commander as base64: write it to a temporary file on the Mac, decode it there
(`base64 -D -i <file>.b64 -o <file>`) and compare `shasum -a 256` with yours.
For anything too large for that, ask the owner for a private transfer
repository; until one exists, describe it in text. Never write a secret in the
knowledge base, and keep people's names and personal addresses out of this
repository (code, docs, fixtures, commit messages and PR texts).

## Members hidden from each other (owner, 2026-11-04)

Two members of a workspace can be hidden from each other, both ways
(`workspace_member_hidden_pairs`, migration 295; one rule,
`server/services/teamVisibility.ts`): neither is in the other's team chat
colleague list (web panel and both apps), team list or team presence, and
neither can open a thread with, message or call the other. Everyone else, the
owner included, sees both. It lives in the code only (owner, 2026-11-04):
nobody sees it, in the workspace or in Super Admin; never add a setting,
screen or admin route for it. A pair is written by hand on the database
(user_a < user_b, both members). Guard (only `teamVisibility.ts` reads the
table): `src/test/teamCalls/teamVisibility.test.ts`.

## AI models, failover and prices (owner, 2026-12-16)

When a model does not answer, the next one answers on its own, on both
brands, and the customer pays the model that answered. Core decides, the AI
Runtime executes one attempt per call: the failover loop is
`runOneCompletion` (`server/services/ai/index.ts`), inside the idempotency
memo and the operation's one billing Run; the route is `resolveAIRoute`
(`server/services/ai/routing.ts`: a workspace BYOK row alone, else
`default_ai_provider` plus its same-provider `fallback_models`); the failure
classes are `shared/ai/failover.ts`; the in-process cooldowns
`server/services/ai/health.ts`. Interactive calls get 40 s / 3 attempts,
background ones 90 s / 4. A failed attempt is a FAILED billing step with no
usage event (free); the answer is priced with its own provider and model
(the old `PLATFORM_FALLBACK` cap is gone); under ENFORCED (both brands) a
model without an open rate card is never called (no price, no route). When
every model fails, the visitor is handed to the team (`no_ai_provider`). A
provider's own "insufficient credits" is never the workspace's credit. The
runtime answers a provider failure with 424, not 502 (Cloudflare, in front of
`ai.webyar.ai`, replaces a 502 body with its own page), with optional
`providerStatus`/`providerCode`/`errorClass`; contract stays `'1'`. gpt-5+
and gpt-6* take `max_completion_tokens`, and a refused `max_tokens` /
`temperature` is re-shaped once. Runbook, classes, cooldowns, billing and
rollout: `docs/operations/AI_MODELS.md`; design and the later PRs (catalog,
encrypted keys, prices on the panel, plan-level choice):
`docs/design/2026-12-16-ai-models.md`.

Since migration 307 (PR 2) Super Admin → Providers → AI is its own panel
(`src/features/aiModels`, `/api/admin/ai`, `server/routes/adminAiModels.ts`):
several vendors at once, each key encrypted under `PLUGIN_SECRETS_MASTER_KEY`
in `ai_platform_providers` (a browser sees a fingerprint only); the catalog
(`ai_models` + the append-only rate cards, prices published through
`ai_publish_rate_card`), sorted by cost per conversation; the routing chain
`app_runtime_config.ai_model_routing` (default, ordered fallbacks, embedding
provider, budget), written only by its own audited route (the generic
runtime-config route refuses it); health marks in `ai_model_health`. No
price, no route: 422 `price_required`. The resolver is BYOK → (workspace
choice, PR 3) → platform chain → legacy `default_ai_provider`, from a
per-process snapshot dropped by cache scopes `ai` and `all`. Every routing
save mirrors the chain's model on the legacy row's provider into
`default_ai_provider.model` (owner decision 7: workers 17/22 and RESPOK's
twins cannot decrypt yet); its plaintext key stays until every AI-calling app
holds the master key. A dead model, a rejected key or an empty
quota shows a banner on `/admin` and mails every platform admin, at most
once per 6 h per (provider, model) across processes
(`ai_model_health.last_alerted_at`; `server/services/ai/healthAlerts.ts`;
never a key in the mail). Super Admin runbook and rollout:
`docs/operations/AI_MODELS.md`, "Super Admin runbook".

Since migration 308 (PR 3) a workspace may choose its model when its plan has
`ai_model_choice` (off by default, per plan only, no migration names it;
`shared/aiModelChoice.ts`): owners and admins pick on the AI section's
Behavior page among the models the Super Admin marked "Workspaces may choose"
(enabled, priced, provider enabled), each with its cost per conversation in
the account's currency (Toman in Iran); members see it; without the key a
locked card names no model. `GET`/`PUT /api/ai-agent/model-choice`
(`server/routes/ai-agent/modelChoice.ts`); the resolver puts the valid choice
first, then the platform chain without it; a saved choice is kept but ignored
when the plan drops the key or the model is no longer offered. The
playground's override is limited to those models or the effective head
model. Settings → Providers has no AI card, and its GET answers `secretSet`,
never `secrets`. Runbook: `docs/operations/AI_MODELS.md`, "Workspace model
choice".

Since PR 4 (no migration) every customer "≈ N conversations" is a model's
rate card × FX × multiplier × the token profile in use
(`server/services/ai/conversationPricing.ts`), and since 2026-12-17 (owner:
an interim basis of about 7,000 Rial; this amends decision 11) by ONE rule:
the website (`GET /api/plans` `ai_credit`: the effective platform default at
the GLOBAL multiplier) and the panel (the billing page's plan picker, AI card
and packs, and the model card: the workspace's saved model on a plan with
`ai_model_choice`, else the platform default, at the workspace's own
multiplier) use the same profile, `profileInUse`
(`shared/ai/conversationCost.ts`): the assumed 5,500 input / 900 output
tokens (gpt-6-luna: 6,936 Rial on WebYar, 8,884 on RESPOK) until a measured
profile of at least 300 conversations from 10 workspaces, none over a
quarter, is saved and the Super Admin's "Use the measured profile for
prices" is on (the server refuses a smaller sample, and a save stores only
the figures shown). `AI_CONVERSATION_COST_IRR` (7000 since 2026-12-17) only
when an input is missing. Runbook: `docs/operations/AI_MODELS.md`, "Prices
follow the model".

Rolled out on both brands on 2026-12-17 (owner: "با luna انجام بده"; WebYar
08:53-08:56 UTC, RESPOK 08:56-08:57), through the services the Super Admin
routes call (script and logs: `/root/ai-rollout-20261217/` on the host): the
OpenAI key moved into `ai_platform_providers` (encrypted; the plaintext copy
in `default_ai_provider` stays, for workers 17/22 and RESPOK's twins); models
synced (94 listed); prices published, USD per 1M: `gpt-6-luna` in 0.10, out
0.50, cached 0.01; `gpt-5.4-mini` in 0.75, out 4.50 (`gpt-5.4-nano` 0.20 /
1.25 and `text-embedding-3-small` 0.02 as before); the chain `gpt-6-luna` →
`gpt-5.4-nano`, embeddings `text-embedding-3-small` (the legacy row's model
mirrored to `gpt-6-luna`); "Workspaces may choose" on for luna, nano and mini;
`ai_model_choice` on for `business-ai`. Each model answered a real
completion first, and both main workspaces answered with `gpt-6-luna`
after. The profile was measured the same day (read-only: WebYar 1
conversation in 30 days, RESPOK none, 29 internal ones on record; knowledge
base `05-reports/2026-12-17-ai-usage-measurement.md`), which led to the
interim basis above; nothing is saved and the switch is off on both brands.

## Plugins (owner, 2026-12-24)

Panel → Plugins connects a workspace's messengers (Telegram, WhatsApp,
Instagram, X; Bale in WebYar only), mailboxes (Gmail) and stores
(WooCommerce, WHMCS, OpenCart), on both brands. Yahoo Mail is set aside
(owner, 2026-12-24: no access to connect it with): its code stays, hidden and
off in Super Admin on both brands; do not work on it or offer it until the
owner says so. One state per plugin, decided
in `shared/plugins/state.ts` from what is really connected; no screen or route
judges it a second time. "Off" stops it for real: nothing is received or sent
until it is on again, while the credential, the settings and the chats stay;
"remove" gives the access up; a plan without the plugin stops it the same way
(`channelStopReason`, `server/services/plugins/pause.ts`). Feature code never
branches on a provider's id: it reads a capability of
`shared/channels/botProviders.ts`, and nothing in `server/` imports
`channels/providers/`. Every error code the server can answer has words for
the owner in the three languages (`shared/plugins/errorCodes.ts`; guard
`src/test/plugins/pluginErrorTexts.test.ts`), and every plugin a guide of the
same shape in each (`src/features/plugins/guides/<locale>/`; guard
`pluginGuides.test.ts`): change them with the code. X connects through the
customer's own X app (OAuth 2.0); connections on X's four old keys end on 31
March 2027. A change of the stores' sync needs apps 26 and 39 queued by hand.
How it works, what customers can send, and the rollout:
`docs/operations/PLUGINS.md`.

## Chat routing

Who may receive and answer chats is `shared/chatRoles.ts` only: the owner and
the team roles receive chats (each with a "Receive chats" switch, on by
default), staff never do, an admin may open the Inbox and supervise. A new
chat goes to the visitor's previous operator when they can take it
(last-agent routing), else to the chosen department's available operators,
else the whole team, by the workspace's mode (Auto: least busy; Round robin;
Manual: the queue), never past a member's maximum of open chats. The routing
ticker (`server/services/chatRoutingTicker.ts`, every 30 s, leased) hands out
waiting chats and the first-response timeouts. A quiet conversation of any
chat channel (the widget, Telegram, Bale, WhatsApp, Instagram, X and
platform support; owner, 2026-10-26: "everywhere"; the Email inbox has no
status and is not affected) closes on its own after the workspace's window
(1-48 h; the Super Admin's switch and default, 24 h;
`server/services/conversationIdleCloseTicker.ts`, migrations 284 to
287), never while the team owes an answer and never for the App Review
account (`apple@webyar.ai`: its workspace `ws_appreview` and the support
threads it requests; owner, 2026-10-26). Only the widget tells the visitor
(«گفتگو به پایان رسید» and the rating); every other channel closes silently,
and platform support shows its own end. A customer message within the grace
of a close (60 s on the widget, 600 s on the channels and support) brings
that conversation back; later, it starts a new one. The web
panel's Inbox has a «بسته‌شده» (Closed) box beside «حل‌شده»: every closed
conversation, the AI-held ones the timer closed included (owner, 2026-10-26;
not in the native apps, whose Resolved lists closed ones too). How it works,
every setting and the rollout: `docs/operations/CHAT_ROUTING.md`.

## Email (owner, 2026-10-29: provider-driven)

Every platform mail goes through one provider registry
(`server/services/email/providers/`), to whichever provider the Super Admin
picks (Super Admin → Providers → Email: our relay, Resend or SendGrid);
switching is that setting, never a code change, and nothing outside an
adapter may special-case a provider. The setting
(`app_runtime_config.default_email_provider`) wins over `RESEND_API_KEY`,
`SENDGRID_API_KEY` and `SMTP_*`, which only fill blanks; its secrets are
encrypted under `PLUGIN_SECRETS_MASTER_KEY` on save and never reach a browser.
WebYar sends through Resend again since 2026-12-16 08:31 UTC (owner: Gmail
put the relay's new IP in Spam; domain `webyar.ai` verified there, DKIM
`resend._domainkey`, envelope `send.webyar.ai`; bounces through Resend's
webhook to `/api/email-events/resend`; the relay row it replaced and its way
back: `/root/resend-switch-20261216/` on the host). RESPOK sends through our
own Postfix relay, as both brands did from 2026-10-29 15:11 UTC,
`mail-relay` on host.respok.app (`deploy/mail-relay/`: SASL per brand on
`mail-relay:587` over the coolify network, DKIM selector `mx2026`, PTR
`mail.respok.app`); receiving stays on iCloud. Since 2026-11-26 that hop has
STARTTLS with the relay's own certificate (self-signed for `mail-relay`, made
on the host into `/opt/mail-relay/tls/`, never committed; a brand's smtp
provider checks it as `tls_ca`, `encryption` `starttls`) and no AUTH before
it, and the relay's bounce watcher runs beside it. A brand saved back to
`encryption` `none` can no longer send; going back to the 2026-10-29 relay
first clears what the new compose wrote into the carried-over `main.cf`
(`deploy/mail-relay/README.md`, "TLS" and "Going back").
Failed transactional mail is retried by the email outbox (289b); a
suppressed address (289; hard bounces of the address and complaints, fed by
`/api/email-events/{resend,sendgrid,relay}` and the relay's bounce watcher;
a 5.7.x refusal of our sending suppresses nothing and is alerted) is never
mailed. A container that sends mail must be on the coolify network.
A visitor who left before an operator answered is mailed, five minutes later,
that there is a reply (owner, 2026-12-24; migration 310;
`server/services/visitorReplyEmail.ts`; the workspace's switch is in Widget →
Behavior, on by default): never the reply's text or anything the visitor
typed, because the address is not verified. The other visitor mails stay off
(`shared/visitorEmail.ts`).
How it works, DNS, rollout and the way back to Resend:
`docs/operations/EMAIL.md`.

## Colleague calls (owner, 2026-11-01)

Voice and video calls between two members of a workspace, from the team chat,
on the iPhone and Android apps and, since 2026-11-02 (owner), the web panel
(every open tab rings from realtime; not the desktop apps). The phones ring
like a phone call with the screen off: iOS through PushKit and
CallKit, Android through a high-priority data FCM and a full-screen
CallStyle notification. A plan feature (`team_calls`, off by default, the
Super Admin turns it on per plan), allowed only with the plan's `voice_video`
module and its `voice`/`video` channel; its minutes and concurrency count in
the plan's call limits. The iPhone rings for colleague calls only: call-centre
(visitor) calls never send a VoIP push (`server/services/push/callRing.ts`),
because iOS turns every VoIP push into a CallKit call. A call is placed only
through `team_call_place()` (migration 293). Every call that ends leaves one
line in the two members' team chat (`team_messages.call_session_id`,
migration 294; written once from `announceTeamCall`), drawn as a call bubble
that calls back. The contract between the server
and both apps (API, payloads, states, ring and stop, webhook and ticker
rules, rollout) is `docs/operations/TEAM_CALLS.md`: change it with the code.

## Iran relay (owner, 2026-11-04)

Iranian mobile data passes no call media to LiveKit abroad (its own TURN
included), so WebYar's calls from Iran go through a coturn relay inside Iran:
`185.213.167.216:3478` (Desktop Commander device `webyar`, which also runs the
owner's other services), relaying only to LiveKit (`5.39.70.213`). WebYar
only: RESPOK's `call_rtc_endpoints` lists no relay. Super Admin → Voice &
Video → Channels and recording → RTC and TURN endpoints is the only place to
change its address, its shared secret (saved encrypted under
`PLUGIN_SECRETS_MASTER_KEY`, shown only as a fingerprint) and the relay
countries; never write `call_rtc_endpoints` by hand. The countries are `IR`
(empty or `*` is everyone, but the call-centre widget and its console then
carry none), so callers elsewhere keep LiveKit's own TURN: a client handed
TURN URLs uses them instead of LiveKit's ICE servers. A switch beside the
countries (`turn.relay_only`, since 2026-12-26, off by default) makes those
countries' callers use the relay alone; never use the page's "ICE policy" for
that, it forces everyone. Never list
LiveKit's own TURN (`turn.webyar.ai`) in those URLs, and `ws_url` stays
`wss://rt.webyar.ai`. Each token gets its own credential (valid 6 h, the
page's lifetime) under its caller's name for the day, an opaque hash: the
relay's quota counts by that name, so it stays the same on every token.
Rotate the secret on the relay and in Super Admin together, at a quiet hour.
Runbook (server, firewall, probe, changes): `deploy/iran-relay/README.md`.

## The mobile apps as a plan feature (owner, 2026-11-02)

The Super Admin turns the iPhone and Android apps on or off per plan (plan
key `mobile_app`, on by default, no migration). A workspace whose plan has it
off shows the whole app faded behind one card on both apps and both brands;
nothing in it works. The iPhone's card never mentions the website or buying
(App Review), nor does RESPOK's Android card (Google Play, owner,
2026-12-30); WebYar's Android card says to visit the website and opens the
panel's billing page. The apps lock only on an explicit `false` (never while loading
or on a failed read), and the server sends no alert push or ring to that
workspace's phones (fails open). The web panel and the desktop apps never
read the key. Both apps' sign-in screens carry a small "Website" link (the
word, never the address) to the site in the app's language. RESPOK's
Android app has none (Google Play, owner, 2026-12-30;
`AppBrand.linksToWebsite`). Contract:
`docs/operations/MOBILE_APP_PLAN.md`; cross-area guard
`src/test/mobileApp/crossAreaContract.test.ts`.

## The getting-started guide (owner, 2026-12-20)

On a person's first sign-in to the web panel, on both brands: the brand's
intro (WebYar's kit logo builds itself as in its stories), a welcome card
with a goal question (owners and admins), a spotlight tour that follows the
person's role and plan (classic and Art shells, the phone's bottom bar
included) and a setup checklist whose ticks are read live from the
workspace. A plan without AI never shows the AI in the tour; its owner gets
one teaser card at the end. Not in the iPhone and Android apps for now
(owner, 2026-12-20). Only accounts created after migration 309 get it on
their own; everyone has "Getting started guide" in the account menu. One
switch per brand: the platform flag `onboarding_guide` (Super Admin →
Feature flags). The tour finds its targets by their `data-tour` names
(`nav-<key>` on the menus): a menu item whose key is renamed leaves its step
lit on "More"/"Menu" or in the middle, so keep both shells' keys
(`src/test/onboarding/tourAnchors.test.ts`). A Super Admin signed in as the
person ("Login as user") opens no run by itself (the account menu's entry
still opens one, to look at) and saves nothing. A call comes first: while
a call surface (`data-call-surface`, on every call window and card: a new
one gets it) or any other dialog of the panel is up, the guide steps aside
and comes back where it was; a dialog kept in the page while closed must be
`hidden`, `inert` or `data-state="closed"`, not only `aria-hidden`, or the
guide waits for it.
Design, rules and rollout: `docs/operations/ONBOARDING_GUIDE.md`.

## The iOS app in Xcode on the Mac

`~/dev/kcb-ios-preview` is the copy of the iOS app (`ios/Webyar`)
open in the owner's Xcode. A LaunchAgent (`ai.webyar.xcode-sync`, script
`~/dev/webyar-xcode-sync.sh`, log `~/dev/webyar-xcode-sync.log`) moves it to
the latest `origin/main` every 3 minutes and regenerates the Xcode project, so
whatever is merged shows up there on its own. It skips the update while a
tracked file there has local edits. Do not check other branches out in that
folder: build and test a PR in a separate worktree (e.g. `~/dev/kcbi-pr`).
Turn the sync off with `launchctl bootout gui/$(id -u)/ai.webyar.xcode-sync`.

## Production server: `host.respok.app` (since 2026-10-28)

WebYar and RESPOK run on `host.respok.app` (public IP `5.39.70.213`, an OVH
dedicated server: 128 GB RAM, 878 GB RAID1 `/dev/md3`; Desktop Commander
device `6d3bb7f3-2b4d-4fae-a55c-d11ef442192c`, listed as `host`), under its
own Coolify (4.5.0 on 2026-10-28; it updates itself nightly). Its dashboard
has no domain: `http://5.39.70.213:8000`. The owner moved everything there
from `vps-50cc1602` on 2026-10-28 06:04-06:43 UTC (a cold copy with the same
Coolify uuids and app ids, about 4 minutes down; its report is
`/root/migration-20261028/migration-report.json`).

`vps-50cc1602` (`192.99.68.134`, device `7b4d1a32-e6fe-475e-a178-9fc2a16a7097`)
is the old box: its 44 containers are stopped with restart `no` and its
timers and bot disabled, its data kept as a rollback copy until the owner
retires it. Do not start, deploy or change anything there. Its `/root` (the
migration folders, `billing-v2-backup`, the move kit, the drill logs) was
copied to `/root/from-vps-50cc1602/` on the new box; the `/root/...` paths in
the ledger below are there now. The old Coolify on `analyticsme.site` is not
used for WebYar either (owner, 2026-10-08): do not touch it.

Coolify project "WebYar App" (repo `pc30cc/kindred-core-build`, branch
`main`, GitHub App "CustomerCore"):
- 24 WebYar Fronted (`app.webyar.ai`), 25 WebYar Express Backend
  (`api.webyar.ai`): auto-deploy on every push to `main`.
- 26 WooCommerce Worker (`WORKER_KIND=commerce-sync`): auto-deploy off,
  like the apps below: queue it (and RESPOK's 39) by hand when a change to
  the commerce sync (`server/services/commerce`, `worker/commerce-sync`)
  needs it.
- 16 LiveKit: auto-deploy on every push to `main` since 2026-11-03 (owner),
  so a merge restarts it and drops the calls in progress at that moment.
- 21 AI Runtime (`ai.webyar.ai`): auto-deploy on every push to `main`
  (found on 2026-11-04, when it deployed with the merge of #387).
- 15 Centrifugo, 17 Intelligence Worker, 18 Source Sync Worker, 19 Plugins
  Channels (`channels.webyar.ai`), 20 Channels-Worker and 22 Regression AI
  Worker auto-deploy on every push to `main` too, and so do RESPOK's 29, 30
  (AI Runtime), 31, 34, 36 and 37: `application_settings.is_auto_deploy_enabled`
  in `coolify-db`, read on 2026-11-05, which is the place to check. A merge
  therefore queues 19 apps.
- 23 Seo-Crawler and RESPOK's 35 (Source Sync Worker) and 38 (Seo-Crawler):
  auto-deploy off, so a push does not update them; queue them by hand when a
  change needs them (35 runs the same source sync, crawler and indexer code
  as WebYar's 18).
- 42 Widget Bridge Worker (RESPOK's 43, `Dockerfile.widget-bridge`):
  auto-deploy off too. Its Chromium runs under the seccomp profile its custom
  Docker options name, `/root/.docker/buildx/bridge/seccomp.json` on the host
  (the same file as `/data/coolify/bridge/seccomp.json`). A server move must
  carry that file, or the deploy fails in its first seconds (2026-10-28).
- LiveKit (WebYar 16, `docker-compose.livekit.yml`; RESPOK 41, the host
  script `/data/respok/livekit/start.sh`) has `LIVEKIT_NODE_IP=auto`: it finds
  the host's public IPv4 on every start (`deploy/livekit/README.md` §3), so a
  server move needs only the DNS of `livekit.*` and `turn.*` changed. Their
  ports (7881/7882 tcp, 3478/3479 and 50000-50500 udp) are reserved from the
  kernel's ephemeral range (`/etc/sysctl.d/60-livekit-reserved-ports.conf`):
  without it a restart can fail with "address already in use" when an
  outgoing DNS query holds one of them.
- WebYar's call signalling goes through Cloudflare (since 2026-11-03): apps
  get `ws_url` `wss://rt.webyar.ai`, routed to LiveKit by the hand-written
  `/data/coolify/proxy/dynamic/livekit-signal-cf.yaml`. The backend keeps
  `rtc_url` `wss://livekit.webyar.ai`. A direct WebSocket from an Iranian
  mobile network dies after its first few KB, so calls failed there. Media
  still goes direct (callers in Iran: through the Iran relay, above). Do not
  point `ws_url` back at `livekit.webyar.ai`
  (`deploy/livekit/README.md` §4.1).
- Coolify builds two apps at a time, so after a merge the whole set (with
  RESPOK's) takes about 15 minutes. A deploy that has not appeared yet is
  usually still queued: look at `application_deployment_queues` in the
  `coolify-db` container before assuming it failed.
- Node: the host runs nodesource Node 24.22.1, and every image is built
  `FROM node:24.22-alpine` (the widget bridge `node:24.22-bookworm-slim`),
  the same minor. `.nvmrc` (`24`) and the `engines` of `package.json` and
  `server/package.json` (`>=24`) carry the major, which CI's setup-node
  reads. RESPOK's DB Migrator (app 40, the only app not built from a
  Dockerfile) does not use Node: Nixpacks 1.41 reads the repo as C# (the
  `windows-native/` projects) and the app runs its own bash and psql
  commands; its plan is the same with or without `.nvmrc`. When the host's minor
  moves, bump all seven `FROM node:` lines together
  (`src/test/ci/nodeVersion.test.ts`). Outbound TLS keeps Node 24's default
  security level 2: on 2026-10-28 the 60 outside hosts the apps call (AI,
  email, storage, payment and SMS gateways, channels, CDNs) were probed from
  this server with Node 24.22.1 and Node 20 (`/root/node24-check/tls-probe.mjs`)
  and connected the same way. A host offering DHE or an RSA key under 2048
  bits is refused; if a customer's server needs that, lower it on that one
  client, never globally.

The same server also runs:
- RESPOK, a second rebranded copy of this repo (Coolify projects "RESPOK" and
  "RESPOK App", apps 28-41, `*.respok.app`) with its own database
  `respok-postgres` (`k6pnithcamskd4trrpo6jabv`). Its apps 32 (backend),
  33 (frontend) and 40 (DB Migrator) also auto-deploy on every push to
  `main`; 39 (WooCommerce, `commerce-sync`) does not, like WebYar's 26.
  Never point a WebYar app at RESPOK's database or the other way round.
- Commerce test shops: `whmcs.webyar.ai` is the `webyar-whmcs-test` stack
  here (`/opt/webyar-whmcs-test/`; on 2026-10-28 its Cloudflare origin, and
  `limer.tr`'s, still named the old box, so both answered 521 until the owner
  changes them). `p.webyar.ai` (WooCommerce) and
  `open.webyar.ai` (OpenCart) did not move here: since 2026-10-07 they
  answer 503 and 523 (seen 2026-10-22), so WebYar's WooCommerce connection
  to `p.webyar.ai` reads offline (`commerce_invalid_response`). That is the
  shop, not the sync; bringing them back is the owner's call.
- `mail-relay` (Postfix) and its bounce watcher, RESPOK's outgoing mail
  (WebYar's too until 2026-12-16, now Resend's): a compose project outside
  Coolify (`deploy/mail-relay/README.md`).
- The landing pages: app 1 `webyar.ai` (repo `pc30cc/webyarlanding`), app 27
  LimerLanding `limer.tr` (repo `pc30cc/lart`), app 28 RESPOK Landing.
- The desktop downloads of both brands (since 2026-10-09): container
  `app-downloads` (nginx, outside Coolify), Traefik file
  `/data/coolify/proxy/dynamic/app-downloads.yaml`, files in
  `/data/app-downloads/{webyar,respok}`, mirrored every 5 minutes from each
  brand's release repos by the timer `app-downloads-sync`. It serves
  `app.webyar.ai/downloads/Webyar-Setup.exe` and its zip `Webyar-Windows.zip`,
  `Webyar-Mac.dmg` and `Webyar-Mac.zip`, `Webyar-Android.zip` (the zip of the
  frontend's own `Webyar-Android.apk`), plus `windows/` (the Windows apps'
  update feed), and the same as `RESPOK-*` on `app.respok.app`. See
  `deploy/app-downloads/README.md`. RESPOK's overlay
  section 5b keeps its app settings (feeds, bundle ids) RESPOK's
  (`/root/respok/overlay-apps-test.sh` proves it).

### Deploying and stopping

Deploy only through Coolify's queue: a push, the Deploy button, or the move
kit's `/root/webyar-move/deploy.php` (`DEPLOY_UUID`, `DEPLOY_COMMIT`;
`ROLLBACK=1` reuses the existing image). Never use Coolify's API
create-and-deploy endpoints or the MCP `Deploy` tool. To stop an app for
maintenance, use Coolify's `StopApplication` with `dockerCleanup=false,
removeContainers=false`; the defaults remove the container (`docker rm -f`)
and queue Coolify's Docker cleanup, which prunes build cache, unused images
and older app images. This server has no helper script for it yet. The kit's
`db_action.php` stop removes the database container (the volume stays).
While the backend is stopped, `https://api.webyar.ai` answers 503 (Coolify's
catch-all), so plugin events and webhooks are retried.

That 503 page (an unknown host, or an app stopped, deploying or unhealthy) and
every app's maintenance page are ours since 2026-10-28 (owner): English,
brand-neutral, stored in Coolify's own fields (Server → Proxy → Custom error
page; each resource's Maintenance page). Change them in `deploy/error-pages/`
and apply with its `apply.php`, never by editing
`/data/coolify/proxy/error-pages/503.html`, which Coolify rewrites. A new
application or service starts with Coolify's maintenance page: run `apply.php`
again after adding one.

Never change `PLATFORM_SIGNING_SECRET` or `PLUGIN_SECRETS_MASTER_KEY`;
`DATABASE_URL` and `DATABASE_MODE` are set and removed together.

Client IP: Cloudflare is in front of the app/api hosts, but the origin is
also reachable directly. The backends believe `cf-connecting-ip` only when the
hop Traefik saw is a Cloudflare address (`server/utils/clientIp.ts`, which is
also `req.ip`). Never give coolify-proxy (Traefik) `forwardedHeaders.insecure`
or private ranges in `forwardedHeaders.trustedIPs`, and keep
`TRUSTED_PROXY_IPS` unset. Details: `docs/operations/WIDGET_CONFIG_CACHE.md`,
"Client IP".

### Disk

The root disk is 878G (RAID1, Docker included), 53G used (7%) on 2026-10-28.
A deploy round after a merge adds about 12 GB of build cache plus the new
images, a LimerLanding deploy about 5 GB. The old box's 72G disk is what the
thresholds below were tuned for (68% to 91% per round there); they carried
over unchanged. A full disk stops Postgres too.

- Coolify's Docker cleanup (server `localhost` → Docker Cleanup) checks every
  5 minutes (`*/5 * * * *`, force off, threshold 75%; since 2026-10-08, before
  that forced once a day at 00:00). At 75% or more it removes the build cache,
  unused images that belong to no app, and each app's images beyond the 2
  newest. Containers are named `<uuid>-<timestamp>`, which Coolify's check for
  the running image does not match, so 2 means the running image and one
  before it: a `ROLLBACK=1` further back rebuilds from git. Runs are listed in
  `docker_cleanup_executions` (coolify-db); a failed run alerts Telegram.
- Keep "delete unused volumes/networks" off; that keeps the database volumes
  safe.
- `webyar-whmcs-test:php83` was built on this server and cannot be pulled. If
  its container is removed, the next cleanup deletes it, so stop that stack
  with `docker compose stop`, not `down` (its Dockerfile is in
  `/opt/webyar-whmcs-test/`).
- Telegram's high-disk alert (Sentinel, checked every minute) fires above 80%,
  at most once a day until usage drops to 75%. Keep the cleanup threshold below
  it, or every deploy round alerts before the cleanup runs. Changes and
  manual cleanups on the old box: `/root/from-vps-50cc1602/disk-cleanup-20261008.log`.

### Database

- Coolify database `webyar-postgres` (uuid `oqzy9q4ovntam9jgf7nxzqun`,
  `pgvector/pgvector:pg17`: PostgreSQL 17.11, pgvector 0.8.7), database
  `webyar`. It is on the `coolify` network only and has no public port.
- The backend (25) and the workers 17, 18, 20, 22, 23 and 26 run
  `DATABASE_MODE=postgres-only` as `webyar_app`
  (`oqzy9q4ovntam9jgf7nxzqun:5432/webyar`, `sslmode=disable`). `webyar_app`
  is NOINHERIT, member of `service_role`; `webyar_backup` is read-only.
- Backups: Coolify dumps `webyar` daily at 02:13 UTC and keeps 14 copies in
  `/data/coolify/backups/databases/root-team-0/webyar-postgres-oqzy9q4ovntam9jgf7nxzqun/`
  (on the server's own disk; Coolify has no S3 storage). The off-site copy is
  Super Admin → Database → Backup, on since 2026-10-28 on both brands: daily
  at 03:00 UTC to the storage pool's `bunny_storage`
  (`bunny://webyar/backups/database/…`, RESPOK's `bunny://respok/…`),
  encrypted under `PLUGIN_SECRETS_MASTER_KEY`, 30 days kept (`pg_dump` from
  the backend as `webyar_backup` via `BACKUP_DATABASE_URL`). The first run of
  each was downloaded back and decrypted; `/root/webyar-move/db-backup.mts`
  does check, apply, run and verify from inside a backend container. Without
  that key the off-site copies cannot be read, so it must exist somewhere
  other than this server. See `docs/operations/DATABASE_BACKUPS.md`.
- Migrations:
  - WebYar's database is never migrated automatically. Apply new files by hand
    on the production server (`host.respok.app` since 2026-10-28), before
    merging the code that needs them:
    1. Put `scripts/migrate-database.sh` and the new files in a folder with
       the repo's layout (`scripts/`, `database/migrations/`), e.g.
       `/root/webyar-migrate-253/`.
    2. Dry-run the SQL inside `BEGIN ... ROLLBACK`.
    3. Copy the folder into the container (the host folder is not visible
       there, and the script reads `../database/migrations` next to itself):
       `docker cp /root/webyar-migrate-253 oqzy9q4ovntam9jgf7nxzqun:/tmp/m253`.
    4. Run it as `postgres`:
       `docker exec -e DATABASE_URL=postgresql://postgres@/webyar -e PGOPTIONS='-c lock_timeout=5s' oqzy9q4ovntam9jgf7nxzqun bash /tmp/m253/scripts/migrate-database.sh`,
       then remove `/tmp/m253` from the container.
  - The ledger `public._schema_migrations` is complete: the chain at
    `fa0e79d` (250 files), plus `252_email_sender_placeholders_cleared.sql`,
    `253_workspace_panel_theme.sql` (2026-10-08 07:08 UTC),
    `254_workspace_panel_theme_options.sql` (2026-10-08 13:27 UTC),
    `255_billing_v2_renewal_currency.sql` (2026-10-08 21:42 UTC),
    `256_billing_v2_notification_currency.sql` (2026-10-08 22:15 UTC),
    `257_app_settings_per_edition.sql` (2026-10-09 16:11 UTC) and
    `258_app_review_status_per_edition.sql` (2026-10-09 17:06 UTC). Both were
    also applied by hand to RESPOK's database, whose overlay section 5b/5c now
    touches only its `international` rows.
    Simple billing, applied by hand to WebYar before each merge (RESPOK's
    migrator applied them on push): `259_simple_billing_accounts.sql`
    (2026-10-10 13:10 UTC), `260_email_templates_per_edition.sql` (13:40),
    `261_simple_billing_renewals.sql` (19:50), `262_simple_billing_card.sql`
    (2026-10-11 04:15), `263_billing_purge_ledger.sql` (19:13),
    `264_simple_billing_ai_packs.sql` (21:22), `265_billing_computed_locks.sql`
    (23:32; its three indexes were built CONCURRENTLY beforehand),
    `266_simple_billing_admin.sql` (2026-10-12 00:38),
    `267_billing_v2_retire.sql` (02:48; the move found nothing to credit and
    no needs_review on either database), `268_billing_v2_archive.sql` (07:43),
    `269_billing_revenue_archive.sql` and
    `270_billing_admin_adjust_rate_limit.sql` (09:33). Full `pg_dump -Fc`
    copies taken before 267 and before 268: `/root/billing-v2-backup/` on
    `vps-50cc1602`, now `/root/from-vps-50cc1602/billing-v2-backup/` on the
    new box. Then `271_plan_storage_mb_ai_credit.sql` (2026-10-16
    08:33 UTC), `272_plan_storage_gb_removed.sql` (09:51),
    `273_sms_provider_telnyx.sql` (11:09), `274_billing_card_transfer.sql`
    (19:23), `275_widget_template_catalog.sql` (2026-10-17 22:07; a dump of
    `widget_settings` and `kb_article_feedback` taken just before it:
    `/root/webyar-migrate-275/pre-275-tables.dump`) and
    `276_widget_chat_features.sql` (2026-10-18 17:29; its header's
    `CREATE INDEX CONCURRENTLY` was run first; a dump of
    `knowledge_base_articles` and `email_templates` plus a schema dump taken
    just before it: `/root/webyar-migrate-276/`) and
    `277_call_widget_design.sql` (2026-10-20 05:24; a dump of
    `call_center_settings` and its schema taken just before it:
    `/root/webyar-migrate-277/`).
    Chat routing and widget fixes (PR #351), all applied 2026-10-22 10:18 UTC
    in one run, after their header indexes were built CONCURRENTLY
    (`conversations_open_assignee_idx`, `conversations_contact_recent_idx`,
    `widget_smart_events_ws_created_idx`) and a dry run of the ten files
    inside one `BEGIN … ROLLBACK`: `278_chat_routing_distribution.sql`,
    `278b_chat_routing_member_release.sql`, `279_widget_offline_mode_values.sql`,
    `279b_widget_primary_color_brand.sql`, `280_widget_visitor_forms.sql`,
    `280a_widget_kb_search_fold.sql`, `280b_widget_queue_per_department.sql`,
    `281_widget_visitor_privacy.sql`, `282_operator_manual_away.sql`,
    `282b_operator_presence_sources.sql`. A dump of the tables they touch
    and a schema dump taken just before: `/root/webyar-migrate-278/`. 281
    seeds its visitor retention policies disabled, and its delete keeps
    migration 171's fence (`retention_cleanup_not_ready`) until the owner
    lifts it in a reviewed migration of its own.
    Then `283_offline_message_template_phone.sql` (2026-10-22 11:30 UTC,
    once the backend of PR #351 was live, per `docs/operations/CHAT_ROUTING.md`
    step 8; it updated the platform's six `offline_message_received`
    templates; a dump of `email_templates` taken just before it:
    `/root/webyar-migrate-283/pre-283-email_templates.dump`).
    Then `284_conversation_inactivity_close.sql`, applied by hand before the
    merge of the inactivity close (2026-10-26 08:58 UTC; its header index
    `conversations_live_updated_idx` built CONCURRENTLY first, at about
    08:54, and a dry run inside `BEGIN … ROLLBACK`; a dump of the tables it
    touches and a schema dump taken just before, and the backlog dry run's
    dump, log and CSV: `/root/webyar-migrate-284/`). It closes nothing and
    leaves the Super Admin's inactivity switch off while live conversations
    exist; the backlog is closed once, by hand, after the owner reviewed its
    list (`database/backfill/284_inactivity_backlog_close.sql`, steps in
    `docs/operations/CHAT_ROUTING.md`, "Rollout of 284"), whose commit turns
    the switch on. Done after the owner's go: WebYar's backlog commit at
    2026-10-26 11:21 UTC closed the 33 reviewed conversations silently (0
    skipped) and turned the switch on; RESPOK (nothing due) had its switch
    turned on at 11:21. Then `285_inactivity_close_app_review_workspace.sql`
    (the App Review workspace `ws_appreview` is never closed for quiet;
    applied by hand before its merge, 2026-10-26 11:51 UTC; a schema dump
    and the dry run in `/root/webyar-migrate-285/`; no App Review
    conversation had been closed). Then
    `286_inactivity_close_every_channel.sql` (every chat channel closes for
    quiet, silently but the widget; the App Review verdict is `exempt` and
    covers that account's support threads; a media-only message counts as a
    turn; applied by hand once the merge's backend (PR #362) was live, since
    it needs that backend and the backend does not need it, as 283 was:
    2026-10-26 23:23 UTC; a schema dump, the dry run's by-channel counts and
    the checks in `/root/webyar-migrate-286/`; no new gate: the switch was
    already on, and the timer's first pass, at 23:24, closed the 6 the dry
    run listed (1 Telegram, 5 resolved platform support threads), silently
    (no line written), and nothing of the App Review account; RESPOK's
    migrator applied it at 23:25, with nothing due there; steps in
    `docs/operations/CHAT_ROUTING.md`, "Rollout of 286"). Then
    `287_inactivity_close_prechat_wait_assigned.sql` (a pre-chat wait
    counts only while nobody holds the conversation; applied by hand before
    its merge, 2026-10-27 09:00 UTC; a schema dump and the dry run's verdicts
    of the rows carrying `routing_pending` in `/root/webyar-migrate-287/`; it
    writes no data; the dry run moved only the test workspace's probe (held,
    answered, quiet) from `routing` to `due`, and the WebYar workspace's 2
    flagged conversations, both assigned, read `needs_reply` on both sides;
    RESPOK, which had no flagged conversation in its dry run
    (`/root/respok-migrate-287/`), by its migrator on push; steps in
    `docs/operations/CHAT_ROUTING.md`, "Rollout of 287"). Then
    `288_owner_website_registered_once.sql` (an account's later workspaces
    no longer re-claim the owner's website, which made them fail with the
    verified-domain index; it writes no data), applied by hand on
    host.respok.app before the merge of the website rule, 2026-10-28
    21:59 UTC (a schema dump and the dry run in `/root/webyar-migrate-288/`;
    the 3 verified domain rows unchanged); RESPOK by its migrator on push.
    Then the email migrations of PR #372, `289_email_suppressions.sql`,
    `289b_email_outbox.sql`, `289c_notification_email_queue.sql`,
    `289d_email_send_quota.sql`, `289f_email_inbox_request_ids.sql` and
    `289g_email_review_fixes.sql`, applied by hand in one run before its merge,
    2026-10-30 02:07 UTC, after a dry run of the six inside one `BEGIN …
    ROLLBACK` at 01:22 (a dump of `email_templates`, `notification_email_jobs`,
    `email_messages` and `user_email_notification_prefs`, a schema dump, the
    dry run's and the run's logs: `/root/webyar-migrate-289/`). 289d gave the
    six seeded `offline_message_received` templates (both editions, all still
    as seeded) their plain subject and added `offline_messages_summary`; the
    rest writes no data. RESPOK by its migrator on push.
    Then `290_platform_brand_assets.sql` (2026-10-30 19:23 UTC, before the
    merge of PR #375; RESPOK by its migrator at 20:19) and
    `291_email_templates_redesign.sql`, which needs the backend that wraps
    content rows, so it ran after that merge, once backends 25 and 32 were
    live: WebYar's by the script at 20:19:42 UTC, RESPOK's by `psql -f` at
    20:20:06 (its name had been entered in RESPOK's ledger at 19:23 so the
    migrator skipped it, so that ledger row reads 19:23:29), each replacing
    168 rows (0 added, none kept; dumps and logs in
    `/root/webyar-migrate-291/` and `/root/respok-migrate-291/`). Then
    `292_billing_crypto_usd_accounts.sql` (2026-11-01 07:40), by hand
    before its merge. Then `293_team_calls.sql` (colleague calls: the App
    Review plan and its seed get `team_calls`, and `team_call_place()`, which
    every colleague call is placed through), applied by hand before the
    merge of colleague calls, 2026-11-02 01:37 UTC, after a dry run inside
    `BEGIN … ROLLBACK` at 00:57 that changed only the App Review plan (a
    dump of `billing_plans`, a schema dump, the dry run's and the run's logs:
    `/root/webyar-migrate-293/`); RESPOK by its migrator on push.
    Then `294_team_call_chat_records.sql` (the call in the chat:
    `team_messages.call_session_id`, unique, FK to `call_sessions`; it
    writes no data), applied by hand before its merge, 2026-11-02 11:17 UTC,
    after a dry run inside `BEGIN … ROLLBACK` the same minute (the 33 team
    messages unchanged, a re-run a no-op; a dump of `team_messages`, a
    schema dump, the dry run's and the run's logs: `/root/webyar-migrate-294/`);
    RESPOK by its migrator on push.
    Then `295_workspace_member_hidden_pairs.sql` (two members of a workspace
    hidden from each other; server-only table, it writes no data), applied by
    hand before its merge, 2026-11-04 10:44 UTC, after a dry run inside
    `BEGIN … ROLLBACK` (a schema dump of `workspace_members`, the dry run's
    and the run's logs: `/root/webyar-migrate-295/`); RESPOK by its migrator
    on push. Its one pair, and the account of the member it was made for,
    were written by hand: `/root/test-accounts-20261104/`.
    Then the 2026-11-04 audit's five migrations, applied by hand in one run
    before their merges, 2026-11-04 18:46 UTC:
    `296_admin_delete_user_keeps_shared_rows.sql` (PR #392),
    `297_workspace_actor_suspension.sql` (#403),
    `298_call_state_guards.sql` (#404; its index
    `call_sessions_unanswered_created_idx` built CONCURRENTLY first, at
    18:45), `299_billing_audit_fixes.sql` (#393) and
    `301_widget_api_fixes.sql` (#405); 300 is unused. They only replace or add
    functions, a trigger, an index and one nullable column, and write no
    data. A dry run of the five inside one `BEGIN … ROLLBACK`, re-running
    each, changed no row. A before/after diff of every replaced function
    showed only the intended lines: the actor lookup in the invitation
    functions and `offboard_workspace_member`, and 299's quote checks in
    `billing_account_settle_payment` (the live body otherwise unchanged). The schema
    dump, the dry run, the diff and the run's logs are in
    `/root/webyar-migrate-296-301/`. RESPOK by its migrator on push.
    Then `302_call_create_concurrency.sql` (`call_session_create()`: every
    call creation recounts and inserts under the per-workspace lock 298
    takes; PR #410), applied by hand before its merge, 2026-11-04 23:29:21
    UTC, after a dry run inside `BEGIN … ROLLBACK` at about 21:20 (a second
    run a no-op, EXECUTE for `service_role` only, `limit_reached` at the limit
    with nothing written, an insert with the right defaults under it, unknown
    keys refused, 137 calls before and after). Its header changed after the
    dry run (the invitation accept named as a caller), its SQL did not; the
    file applied is the merged one (sha256 `b9a54814…`). It only adds a
    function and writes no data. A schema dump, the dry run and the run's log:
    `/root/webyar-migrate-302/`. RESPOK by its migrator on push.
    Then `303_conversation_list_summaries.sql` (the Inbox list's per-row
    summaries, `conversation_list_summaries()`, read only past the 2000-message
    window; PR #420), applied by hand before its merge, 2026-11-06 22:19:07
    UTC, after dry runs inside `BEGIN … ROLLBACK` on both databases (results
    equal to the window's for every conversation, 46/46 and 2/2; nothing left
    after the rollback; a second run a no-op; EXECUTE for `service_role` only).
    The file applied is the merged one (sha256 `4060bb0f…`). It adds a
    function and the row type `_cls_turn_at` and writes no data. A schema
    dump, the run's log and the checks: `/root/webyar-migrate-303/`. RESPOK by
    its migrator on push.
    Then `304_conversation_messages_thread_order_idx.sql` (the thread-order
    index `(conversation_id, created_at DESC, id DESC)` that every thread
    page reads; PR #421), applied by hand before its merge, 2026-11-09
    14:34:53 UTC, its index built CONCURRENTLY first (14:34:45, valid),
    after a dry run inside `BEGIN … ROLLBACK` on both databases (the index
    valid, a second run a no-op, nothing left after the rollback). The file
    applied is the merged one (sha256 `a5e641d1…`). It writes no data and
    drops no index (none became redundant). A schema dump of
    `conversation_messages`, the plans before and after, the dry run and the
    run's logs: `/root/webyar-migrate-304/`. RESPOK by its migrator on push
    (27 rows).
    Then `305_billing_plans_pricing_group.sql` (a plan's pricing-page tab,
    `pricing_group` human | human_ai, and its «پیشنهادی» badge,
    `is_popular`; the Human / Human + AI pricing tabs), applied by hand
    before its merge, 2026-11-30 16:44:54 UTC, after a dry run inside
    `BEGIN … ROLLBACK` (both columns at their defaults on the 6 plans, a
    second run a no-op, nothing left after the rollback). The file applied
    is sha256 `abbf0d9a…`. It writes no data beyond the two columns'
    defaults. A schema dump and a dump of `billing_plans` taken just before,
    the dry run and the run's logs: `/root/webyar-migrate-305/`. RESPOK by
    its migrator on push. The same day, by hand on both databases (owner,
    2026-11-30; dumps and logs in `/root/plans-rename-20261130/`), the
    public plans were renamed Free «رایگان», Startup «استارتاپ» (slug
    `pro`) and Business «تجاری» (slug `enterprise`, sort_order 3), the plan
    Pro «حرفه‌ای» (slug `professional`, sort_order 2) was added, Bale was
    turned off in every RESPOK plan, and WebYar's `professional` got the
    badge. Later that day (owner, 2026-11-30), by hand on both databases,
    the slugs were renamed: `pro` → `startup` (Startup), `professional` →
    `pro` (Pro), `enterprise` → `business` (Business); `free`, `trial` and
    `app-review` unchanged. The public lineup is now free, startup, pro,
    business; a self-host chain (seed 239) still has free, pro, enterprise.
    The code's per-slug fallbacks name both sets. On the sites' pricing
    pages a card is "Contact sales" only for a plan with no price, never by
    its slug (owner).
    Since 2026-12-25 (owner) both brands sell the same three plans: Free
    (`free`), Growth (`startup-ai`) and Pro (`pro-ai`, popular), RESPOK's at
    $0, $19 and $39 a month (yearly = 10x). RESPOK's other plans are hidden,
    not deleted; its AI credits stay its own, Bale and Yahoo Mail are off, and
    a new sign-up starts on Free, without a trial. Monthly visitors on both
    brands: Free 5,000, Growth 50,000, Pro unlimited. By hand, through the
    backend's own services: scripts, dumps and logs in
    `/root/respok-plans-20261225/`. RESPOK's site (repo `pc30cc/spok`) got
    its real products and solutions the same day
    (`/root/respok-catalog-20261225/`).
    Then `306_app_review_seed_plan_business.sql` (the App Review seed reads
    the `business` plan, else `enterprise`; it only replaces that function
    and writes no data), applied by hand before its merge, 2026-11-30
    20:51:49 UTC, after a dry run inside `BEGIN … ROLLBACK` (a second run a
    no-op, EXECUTE for `service_role` only). The file applied is sha256
    `fedfe681…`. The function before it, a schema dump, the dry run and the
    run's log: `/root/webyar-migrate-306/`. RESPOK by its migrator on push.
    Then `307_ai_model_routing.sql` (AI providers with encrypted keys,
    `ai_models`' catalog columns, `ai_model_health` with the alert slot
    `last_alerted_at`; Super Admin's data reset keeps `ai_platform_providers`;
    it writes no data) and `307b_ai_model_alert_email_template.sql` (the AI
    health alert's email template `ai_model_alert`, fa/en/tr for both
    editions, added only where no row exists), applied by hand in one run
    before the merge of PR 2 (AI model catalog), 2026-12-16 18:07:07 UTC
    (ledger 18:07:07.377 and 18:07:07.426), after a dry run of both inside one
    `BEGIN … ROLLBACK` at 17:42 on WebYar and on RESPOK's database (both new
    tables RLS on, `service_role` only; the 3 `ai_models` rows at the new
    defaults; `admin_reset_settings_tables` 55 → 56 entries, the new one
    `ai_platform_providers`, the rest as live; a second run a no-op; nothing
    left after the rollback). 307b inserted the 6 `ai_model_alert` rows
    (fa/en/tr × iran/international). The files applied are sha256
    `aa8f9901…` (307) and `62925c24…` (307b). A schema dump of `ai_models`
    and `email_templates`, a data dump of both, the function before, the dry
    run and the run's logs: `/root/webyar-migrate-307/`. The ledger holds 316
    files. RESPOK by its migrator on push (its overlay touches neither
    table's new rows; the templates carry no brand name).
    Then `308_workspace_ai_model_choice.sql` (a workspace's own AI model,
    `workspace_ai_model_choice`: one row per workspace, server-only; Super
    Admin's data-only purge keeps it: `admin_reset_settings_tables` gets that
    table; it writes no data), applied by hand before the merge of #450 (PR 3,
    workspace model choice), 2026-12-16 21:21:43 UTC (ledger
    21:21:43.542735; WebYar's ledger 316 → 317 files). A first dry run of an
    earlier version of the file (CHECK length 1-128) ran at about 18:09
    (`first-dry-run-a0949b02/`); the file applied, sha256 `85651f37…`, was
    dry-run inside `BEGIN … ROLLBACK` on both databases at 20:07:23 (RLS on,
    `service_role` only through the policy `service_role_only`; the reset
    list 56 → 57; a 160-character model id accepted, 161 and empty refused; a
    second run a no-op; nothing left after the rollback). A schema dump of
    `workspaces`, the function before, the dry runs and the run's log:
    `/root/webyar-migrate-308/` (RESPOK's dry run: `/root/respok-migrate-308/`).
    RESPOK by its migrator on push. After the deploy, the plan key
    `ai_model_choice` (no migration) is turned on for `business-ai` on both
    databases: ON 2026-12-17 08:56:05 UTC (WebYar) and 08:57:01 UTC
    (RESPOK), written as the plan editor's save writes it, with the
    platform admin `fc7c4681…` as actor, by the rollout script (owner,
    "با luna انجام بده"; see "Rolled out" in the AI models section above);
    the models offered with "Workspaces may choose": `gpt-6-luna`,
    `gpt-5.4-nano`, `gpt-5.4-mini` (`docs/operations/AI_MODELS.md`,
    "Workspace model choice", Rollout).
    Then `309_onboarding_guide.sql` (the getting-started guide: one row per
    person in `user_onboarding`, server-only; every profile that existed is
    marked `preexisting`, so only people who sign up after it see the guide
    on their own; the platform flag `onboarding_guide`, on; Super Admin's
    purges keep the table: `admin_reset_identity_tables` gets it), applied by
    hand before the guide's merge, 2026-12-20 18:24:01 UTC (ledger
    18:24:01.58544; WebYar's ledger 317 → 318 files), after a dry run inside
    `BEGIN … ROLLBACK` on both databases at 18:23:16 (RLS on, `service_role`
    only through the policy `service_role_only`; 20 rows for WebYar's 20
    profiles and 1 for RESPOK's 1, all `preexisting`; the flag row once; the
    purge list 9 → 10, the old list plus `user_onboarding`, with its grants
    and `search_path` kept; bad writes refused; a second run a no-op; nothing
    left after the rollback). The file applied is sha256 `1b3a4589…`, fetched
    on the host from the branch's pushed commit and checked. A schema dump of
    `profiles` and `feature_flags`, the function before, the dry run and the
    run's log: `/root/webyar-migrate-309/` (RESPOK's dry run:
    `/root/respok-migrate-309/`). RESPOK by its migrator on push.
    Then `310_visitor_reply_email.sql` (the visitor's reply email:
    `widget_settings.visitor_reply_email`, on; the server-only tables
    `visitor_reply_notices` and `visitor_email_optouts` with their two
    functions; the template `visitor_reply_notice`, fa/en/tr for both
    editions, added only where no row exists), applied by hand before its
    merge, 2026-12-24 11:55:06 UTC (WebYar's ledger 318 → 319 files), after a
    dry run inside `BEGIN … ROLLBACK` on both databases at 11:54 (RLS on,
    `service_role` only; 6 template rows, 282 → 288; a second run a no-op;
    nothing left after the rollback). The file applied is sha256
    `3098b363…`. A schema and a data dump of `widget_settings` and
    `email_templates`, the dry run and the run's log:
    `/root/webyar-migrate-310/` (RESPOK's dry run:
    `/root/respok-migrate-310/`). RESPOK by its migrator on push.
    Then the 93 files of the platform-wide repairs (every file after 310 up
    to `447_…`, named `311_…` and on), applied by hand on BOTH databases in
    one run each before that merge (owner, 2026-12-25): WebYar 06:52:10 UTC
    (ledger 319 → 412), RESPOK 06:52:42 (319 → 412), after a rehearsal of all
    of them on a copy of each database (a second run a no-op, RESPOK's overlay
    twice clean) and with their ten header indexes built CONCURRENTLY first.
    Rows written: 323 (availability defaults, 2 and 1), 378b (51 products'
    search text, WebYar), 317b (1 phone country, RESPOK), 431 (the hourly AI
    reply limit 20 → 200: 6 and 1 workspaces), 440 (12 mail templates each)
    and 411c (sign-up codes on, both). Never run one of the older files again
    by itself: a later one replaced its functions. Dumps before, kit and logs:
    `/root/webyar-release-20261225/`. The widget bridge's own database got
    `widget_bridge_batches.brake_from` the same minute, and the Source Sync
    Workers (18, 35) the variables `AI_RUNTIME_URL`,
    `AI_RUNTIME_INTERNAL_SECRET` and `PLUGIN_SECRETS_MASTER_KEY`, equal to
    their backend's: keep them equal. The merge (`2c127b59b`, 06:53 UTC)
    deployed 19 apps by itself; 23, 26, 35, 38, 39, 42 and 43 were queued by
    hand and all were live at 07:06, with the relay's bounce watcher.
    Then 448 (WebYar's own App Review demo), applied by hand to WebYar on
    2026-12-27 11:27:33 UTC (owner; ledger 413), with one
    `SELECT public.app_review_seed()` in the same transaction, after a dry
    run. Sign-in address and password unchanged. The old functions, the old
    demo rows and the logs: `/root/webyar-migrate-448/`. RESPOK by its
    migrator on push; its demo stays as it was.
    Then 449 (a workspace's language follows the edition), applied by hand to
    WebYar on 2026-12-27 12:35:53 UTC (owner; ledger 414) after a dry run: all
    15 workspaces became Persian, then App Review's was set back to English
    (`default_locale`), which its AI answers in. The values before and the log:
    `/root/webyar-migrate-449/`. RESPOK by its migrator on push; it changes
    nothing there.
    Then the 13 files of the visitor widget (P1 to P7, PR #487):
    `460_widget_first_impression.sql`, `461_widget_visitor_languages.sql`,
    `461b_message_translation.sql`, `461c_widget_booking_language_preview.sql`,
    `461d_content_translations.sql`, `461e_multilingual_ai_and_visitor_mail.sql`,
    `462_widget_forms.sql`, `462b_widget_flows.sql`,
    `462c_qna_question_starts_a_flow.sql`, `463_widget_shop.sql`,
    `464_visitor_tickets.sql`, `465_visitor_chat_controls.sql` and
    `466_call_screen_share.sql`, applied by hand to WebYar in one run before
    the merge, 2026-12-28 08:42:44-08:42:45 UTC (owner; ledger 414 → 427),
    after a dry run of all of them twice inside one `BEGIN … ROLLBACK` on both
    databases (40 mail templates and 2 retention policies more, both policies
    off; the second round a no-op; nothing left after the rollback). They
    turn nothing on: every new plan key is off in every plan. Never run 334
    again by itself: 464 replaced its `ensure_active_conversation`. A full
    dump and a schema dump taken just before, the kit, the checks and the
    logs: `/root/webyar-migrate-460/` (RESPOK's dump, dry run and overlay
    rehearsal: `/root/respok-migrate-460/`). RESPOK by its migrator on push.
    Turning things on, what to watch and the way back:
    `docs/visitor-widget/ROLLOUT.md`.
    Then `467_visitor_blocks.sql` (blocking a visitor, PR #489,
    `docs/VISITOR_BLOCKS.md`), applied by hand to WebYar before the merge,
    2026-12-30 14:11:52 UTC (owner; ledger 427 → 428), after a full dump and
    a dry run twice inside one `BEGIN … ROLLBACK`. It blocks nobody by itself
    and adds `visitor_blocks` to 331's operational purge list. The dump and
    the log: `/root/webyar-migrate-467/`. RESPOK by its migrator on push
    (14:16:45 UTC).
  - A migration that adds a table to `public` also names it in one of the four
    purge lists of 331 (`admin_reset_operational_tables`, `…_settings_…`,
    `…_identity_…`, `…_permanent_…`: what Super Admin → Database deletes and
    what it keeps); the guard is
    `src/test/integration/adminDatabaseTools331.pg.test.ts`.
  - Since 269, deleted payments and ledger rows are copied to the append-only
    `billing_revenue_archive` and `billing_ledger_archive` (revenue reports
    include them). Never drop, empty or untrigger them; a CI rule forbids it.
  - Since 268 (`268_billing_v2_archive.sql`) the billing v2 tables live,
    intact, in the schema `billing_v2_archive` (no app role can read them;
    `webyar_backup` can). Never drop or empty that schema: it holds financial
    records, and a CI rule forbids it. Restore a table with
    `ALTER TABLE billing_v2_archive.<t> SET SCHEMA public` by hand.
  - RESPOK's database is migrated automatically: its DB Migrator (app 40)
    runs `scripts/migrate-database.sh` on every push to `main`, then
    `/data/respok/migrator/overlay.sql`. Since 2026-10-08 the overlay is a
    guard only: it replaces a value only while it is WebYar's (its name or
    domains, Persian/Rial defaults) or missing. It never resets what the
    Super Admin sets (plans and their visibility, logos, texts, site mode,
    languages); it used to, on every deploy. Before changing it, dry-run it
    with its `COMMIT;` turned into `ROLLBACK;`
    (`/root/respok/overlay-guard-test.sh` proves both directions).
  - The database has no public port, so `deploy-migrations.yml` cannot reach
    it; keep the `DATABASE_URL` Actions secret unset.
- The move kit (import, cutover log, `deploy.php`, `db_action.php`,
  `verify.sh`) is `/root/webyar-move/`. `docs/operations/PRODUCTION_DATABASE_MODE.md`
  was written before the move: its Coolify app ids and `/root/webyar-rollout/`
  kit paths refer to the old server.

The hosted Supabase project `bdycuenbjztkgnaqonfm` still holds WebYar's data
as of the cutover snapshot (2026-10-07 05:41:03 UTC). It is the fallback and
receives no writes; no running container refers to it. Do not write to it,
pause it or delete it. Going back to it loses everything written since,
unless that data is moved back first, which needs Supabase's `postgres` role.

History, kept for reference:
- 2026-10-28 06:04-06:43 UTC: both brands moved from `vps-50cc1602` to
  `host.respok.app` (`5.39.70.213`), same Coolify uuids and app ids. After it,
  the same day: LiveKit's address became automatic (PR #365), the migration's
  plaintext dumps were deleted on both boxes, root's `authorized_keys` on the
  new box was cut back to Coolify's own key, the Intelligence workers (17, 34)
  were rebuilt from `main`, and the off-site backup to Bunny was turned on.
- 2026-10-07 05:41 UTC: WebYar's data moved from Supabase to the self-hosted
  `webyar-postgres` (then on the old server).
- 2026-10-07 14:12-14:24 UTC: the apps and the database moved to
  `vps-50cc1602` with the same Coolify uuids (`/root/webyar-move/cutover_new.log`).
  App ids changed: the backend is now 25, not 29.
- 2026-10-07 21:37-23:30 UTC: RESPOK was cloned from WebYar's databases and
  deployed (`/root/respok/`).
- 2026-10-05 to 2026-10-07: Supabase's session pooler, pooler cap 15. The
  2026-10-06 rehearsal found that the session pooler ignores `PGOPTIONS` and
  URL `options`. When running a tool against Supabase, set the role by
  statement.
- Production functional test passed 2026-10-06 (28/28) with an
  owner-authorized test account, before the move.
