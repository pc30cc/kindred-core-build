# The plan switches of the visitor-widget work

Owner, 2026-12-26 (decision 13): everything built here is switched on and off per plan by the Super Admin. This is
the list, and the rule for every later phase (§4).

- **Where:** Super Admin → Plans → the plan → «امکانات جدید ویجت و گفتگو» ("New widget and chat features"). One section, one
  switch and one line of explanation each.
- **State:** all twenty-six are off, on no plan, and no migration names one. No price, limit, plan or existing key changed.
- **Shown:** the plan editor lists twenty-four. The other two, `widget_transcript_email` and `widget_rating_reminder`, are e-mails to
  visitors, which the platform does not send (`VISITOR_EMAIL_FEATURES_ENABLED` in `shared/visitorEmail.ts` is false): neither the
  Super Admin nor a workspace sees a switch for them, and the server refuses to turn them on (403 `visitor_email_disabled`).
- **The list in code:** `shared/visitorWidgetPlanKeys.ts`. Its guard, with an on/off test of the server per key and
  edition: `src/test/plans/visitorWidgetPlanKeys.test.ts` (one place per key; where a key is asked in more places, each
  refusal is in the test of its route). The real panel and widget: `e2e/planSwitchesFullStack.spec.ts`.

## 1. The switches

| Key | What it gives | Phase | Key before | Off means | Needs too |
|---|---|---|---|---|---|
| `widget_home_cards` | cards on the home screen | P1 | own | no cards, pictures included | |
| `widget_quick_topics` | topic buttons in `default` and `intl`; t1's topics on its home; what a topic does besides starting a chat (a page, the AI, a department); "Fill with examples" | P1, P2C | `widget_appearance` | `default`/`intl` have none; t1 and t2 keep the plain topics they always had; an acting topic of theirs leads to the team | |
| `widget_booking_page` | "Book a time" opens the booking page | P2C | `widget_appearance` | that topic leads to the team | `widget_quick_topics` |
| `widget_help_search` | a search field over a long help list in `default` and `intl` | P1 | none | the plain list; t1 and t2 keep the search they had | |
| `widget_reply_estimate` | "usually replies in about N minutes", measured | P1 | `widget_reply_time_text` | nothing measured, nothing said | |
| `widget_queue_place` | the visitor's place in the queue in `default`, `intl`, `t2`, `t2-intl` | P1 | `widget_appearance` | not said; t1 says it as it always did | |
| `advanced_forms` | the workspace's own forms: before a chat, in a left message, in the chat | P3A | own | not asked, not sent; forms and answers stay readable | |
| `visitor_flows` | guided flows: choices, cards, forms and departments, step by step, started from a topic, a home card or a smart rule | P3B | own | none is offered, no step is answered, one begun ends with the way to the team; flows, revisions and runs are kept | `advanced_forms` for a form step; AI Assistant for an AI step; the switch of what starts it (`widget_quick_topics`, `widget_home_cards`, `widget_smart_engagement`) |
| `widget_product_cards` | products of the connected WooCommerce or OpenCart store as cards in the chat; the product of the page the visitor is on | P4 | own | the answer is text, as before; cards in a history are text | `commerce` with `commerce_catalog`; AI Assistant; the workspace's switch |
| `widget_cart` | "Add to cart" on a product card, in the store's own cart | P4 | own | the card links to the product's page | `widget_product_cards`; the workspace's switch; the switch in the store plugin's own settings |
| `widget_coupons` | the workspace's coupons as a card, sent by an operator or shown by the AI to who asks for a discount | P4 | own | no card, no code, history included; coupons are kept | AI Assistant for the AI's part; the workspace's switch |
| `widget_tickets` | a ticket with a subject and a reference, opened from the chat, a guided flow or while the team is away, and the visitor's list of their own | P5 | own | no ticket is offered or listed; those there are stay ordinary conversations, readable and answerable on both sides | the `chat` module; the workspace's switch (Widget → Tickets) |
| `widget_visitor_languages` | the Super Admin's visitor languages in the chat and call widgets, the visitor's selector, the workspace's choice of them | P2A | `widget_appearance` / none for the call widget | the region's languages, as before | languages Published by the Super Admin |
| `content_translation` | the workspace's own texts and help center in several languages, by hand or with AI | P2D | own | the originals | `widget_visitor_languages` for languages beyond the region's; AI Assistant for AI Translate |
| `ai_message_translation` | both sides of a chat translated for the operator and the visitor | P2B | own | off; what was translated stays readable | AI Assistant |
| `ai_multilingual_answers` | the AI answers in the visitor languages | P2E | own | the region's languages | AI Assistant; languages Published |
| `visitor_mail_languages` | the reply e-mail in the visitor's language | P2E | none (one switch for the whole edition) | the region's language | the Super Admin's edition switch; languages Published |
| `widget_call_actions` | the call center's voice call, video call and callback offered inside the chat, where its own widget is on the page and offers them; the callback of a "Book a time" topic without a page | P7 | own | the chat offers none of them; the call widget itself stays as it is | the call center (`call_center`), on this website; the workspace's switch (Widget → Behavior) |
| `call_screen_share` | the visitor or the operator shows a screen in a live call, of the chat and of the call center | P7 | own | nobody can start, a running one ends; the call goes on | Voice & Video (`voice_video`); the Super Admin's "Screen share" (Call Center → Features); the workspace's switch (Widget → Behavior) |
| `widget_chat_menu` | a ⋯ menu in the chat's bar in `default` and `intl` (sound, past chats), and the language in every template's menu | P6 | own | `default`/`intl` have no menu of their own; t1 and t2 keep theirs, without the language | the workspace's switch (Widget → Chat tools, as for all seven); `widget_visitor_languages` for the language |
| `widget_chat_window` | the chat in a window of its own, and the visitor's tabs kept in step | P6 | own | each tab by itself, as before | the workspace's switch |
| `widget_end_chat` | "End chat" for the visitor, with a question first | P6 | own | not offered, and the route refuses; chats ended before stay ended | the workspace's switch |
| `widget_chat_export` | print the visitor's own chat, or save it as PDF with the browser | P6 | own | not offered, and the route refuses | the workspace's switch |
| `widget_rating_styles` | stars, faces or numbers for the rating | P6 | own | the template's own look, asked and stored as before | the workspace's choice |
| `widget_transcript_email` | the transcript by e-mail to the visitor's confirmed address | P6 | `transcriptEmail` of t1/t2 (off with the platform's switch) | not offered, and the route refuses | the platform's visitor mail (`shared/visitorEmail.ts`, off: until it is on the plan editor does not list this key); the workspace's switch |
| `widget_rating_reminder` | one e-mail a day later for a chat the AI solved that was not rated | P6 | own | none is noted or sent | as above; AI Assistant; the workspace's switch |

"Needs too" is said in the switch's own line in the plan editor.

AI answers and the reply e-mail do **not** need `widget_visitor_languages`: a workspace may show its widget in one
language and still answer in German. Content in several languages works without it for the region's languages.

## 2. What has no switch, and why

| Built | Why none |
|---|---|
| Help's states (failed, empty, retry), "no answer" apart from "failed" (P1) | a correction |
| No reply speed nobody measured; online, the return time or neutral words instead (P2C, decision 1) | corrected wording, for everyone |
| The presence check once a minute, the "not known" state (P2C) | the widget said "online" wrongly |
| Turkish lines, layouts that cut words, screen reader and keyboard repairs, text direction (P2A, P2C) | accessibility and repairs |
| The Super Admin's language list, preview, automatic checks, templates' defaults, the brand's own booking link | tools of the platform, not of a workspace |
| The AI's fixed lines and its fact check in the visitor's language (P2E) | parts of `ai_multilingual_answers`: never run without it |
| An operator's reading language (P2B) | a preference that only `ai_message_translation` uses |
| `consent_required` text of the call widget, the pre-chat privacy line, `__gs('consent')` | existed before; the consent question itself was dropped (decision 12) |
| The menu of t1 and t2, the past chats and the sound in it; an unknown item of it no longer mails a transcript (P6) | there before; a repair |
| File, date and phone fields, the agreement field, form answers in the Inbox and in an export (P3A) | parts of `advanced_forms`; a stored answer is always readable |
| "Ended by the visitor" in the Inbox, on the contact's page, in the overview and in the operators' report (P6) | only a chat ended with `widget_end_chat` has it; it stays readable after the switch is off |
| A ticket's badge, its card and its lines in the Inbox (P5) | parts of `widget_tickets`; a ticket that is there is always readable |
| The thread stays at its newest message when it loses room; the "new messages" number in the visitor's digits; a page left before its first message was answered opens that conversation again (P5) | repairs, for everyone |
| "Wait for visitor consent before tracking" held by the server for smart events, AI reminders and live presence too (P3A) | a setting from before this work, now kept everywhere |
| A price the store hides stays in the store: it is not sent, so neither a card nor the AI can say it (P4, with WooCommerce plugin 1.3.0) | a repair |

## 3. How an "off" is held

- **Visitor:** `resolveWidgetEntitlements` reads the plan; the config, the bootstrap, the call widget, the mail and the AI turn
  leave the capability out. With every key off `/config` is byte for byte the one of `1608381a`, whatever the workspace
  and the Super Admin have set up, in all six templates (`src/test/widget/configBaseline.test.ts`).
- **An unreadable plan:** a process that had read the config keeps its last good one; with none, all twenty-six keys read as off, stored
  home cards, booking link and languages included. The columns from before this work keep their look, as before. A save, a form being
  sent or answered and a translation answer 503, not "upgrade".
- **Saving:** 403 `plan_upgrade_required` with the key in `denied`, only when the save turns the thing **on** or adds to it. Sending the
  stored value again, a list with items taken off, turning it off and removing it are always accepted, so no other setting of the page is
  ever stuck. Topics are compared with what the page shows, the Super Admin's defaults under the workspace's own.
- **In use:** a reply translated before the plan lost `ai_message_translation` can no longer be corrected or sent (403
  `feature_not_available`); one that went out is still answered for, and the operator's own words are an ordinary message.
- **Kept:** nothing stored is deleted (texts in a language the plan no longer has wait, as those of a language back in preview do). Turned on again, it is back as it was.
- **Panel:** the Widget page names what the plan does not have and another plan **on sale** has, in one card with one link to the plans
  (`LockedWidgetFeatures`); with no such plan that card says nothing, nor of what the worn template does by itself
  (`templateHasWithoutKey`: the help search of t1 and t2, the queue place of t1). The rest of the panel keeps the same rule: an offer, a lock or a
  locked link only while `useKeysOnSale` finds a plan with the key; with none, what is stored stands under one plain sentence, and where
  nothing is stored nothing is said. A stored setting stays visible, read-only, and can be turned off; of several home cards, one alone
  too. A plan that could not be read is never called one without the feature: nothing is locked, and the server answers the save.
- **At once:** saving a plan drops the entitlement, widget and AI caches; a visitor's open page follows at its next load.

## 4. The rule for every later phase

1. One boolean key per thing the owner would sell or withhold alone: not one per control, and no switch for a repair,
   accessibility, corrected wording or something an existing feature needs to work.
2. The key goes into `VISITOR_WIDGET_PLAN_KEYS`, into the registry (group `visitor_widget`, `defaultValue: false`), and into
   `src/lib/capability-i18n.ts` and `billing.plans.feat` in en, fa and tr, with one plain line that also names what else it needs.
   No migration names it and no plan gets it.
3. It is the feature's only key. Never put a new part under another feature's key, a code constant or a hidden flag.
4. The server decides: the visitor's answer leaves it out, its routes refuse it, and the save refuses only turning it on.
   The panel offers it, or shows a lock, only after `useKeysOnSale`.
5. Add its line to `ENFORCED` in the guard test (it does not compile without one), its columns to `COLUMNS_AT_DEFAULT` and an example to
   `ROW_IN_USE`, its row to §1 or, without a key, its reason to §2.
6. Never change a price, a plan, a limit or an existing key to make room for it.

## 5. Turning them on

First the migrations: a key turned on before its columns exist changes nothing, and saving its setting answers 409
(`ROLLOUT.md` §4; for tickets 464, for the chat tools 465). After the deploy nothing is on. The Super Admin opens a plan, turns on what it should have, saves; workspaces of that plan
have it at their next page load, once the workspace has turned on what has a switch of its own (tickets in Widget → Tickets, the
chat tools and the look of the rating in Widget → Chat tools). The way back is the same switch. `scripts/plan-home-cards.mts` still turns home cards alone
on for every paid plan (a dry run unless `--apply`).
