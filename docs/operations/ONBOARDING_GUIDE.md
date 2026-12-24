# The getting-started guide

Owner, 2026-12-20: a person who signs in to the panel for the first time gets
a short, step-by-step guide, on both brands (WebYar, RESPOK). It is made of a
welcome card with a goal question, a spotlight tour that follows the person's
role and plan, and a setup checklist whose ticks come from the workspace's own
data. It replaces the old `GetStartedWizard`, which was switched off.

This file is the contract between the server (`server/routes/onboarding.ts`,
migration 309) and the panel (`src/features/onboarding`). Change it with the
code.

## What a person sees

A run, in order:

1. **The brand intro** (the first sign-in only, about 3 seconds; a click,
   Enter, Esc or "Skip" ends it). WebYar's own kit, with no logo uploaded by
   the Super Admin: the logo builds itself as in the brand's stories, with the
   tagline under it. Any other brand (RESPOK, or an uploaded logo): the logo
   comes in softly, then the tagline. The RESPOK build carries none of the kit's
   drawing: `BrandIntro` reaches it only behind `SHIPS_IRAN_KIT`, a literal in
   each build (`shared/buildBrand.ts`), so the RESPOK bundle drops it (checked
   on a RESPOK build: no trace of the drawing). `scripts/build/brandAudit.mjs`
   checks names, domains and images, not this drawing. Not shown under
   "reduce motion".
2. **The welcome card**, with the person's first name. The owner and admins
   are asked what they want to do (chat with visitors, AI, calls,
   messengers), offered only what the plan has; chat and AI are picked by
   default. Members are not asked: their card says where their conversations
   arrive. "Start the tour" or "Later" (and the card's X or Esc, which is
   "Later").
3. **The tour**: the page dimmed, one element of the menu lit with a soft
   pulse, a card beside it with Back / Next / Skip and "Step n of m". The
   steps (`steps.ts`, `tourSteps`):
   - owner and admins: Inbox, Widget, Plugins and messengers (if picked, and
     only when the plan has a messenger: Telegram, Bale, WhatsApp, Instagram
     or X), Call Center (if picked), AI Agent (if the plan and the platform
     have it), Knowledge Base (its text without AI when there is none), Team,
     Quick search, the account menu (each named as in the menu);
   - a member with the Inbox: their inbox, search, the account menu;
   - a member without it (staff): the team chat if the plan has it, search,
     the account menu (its text without the status, which staff do not have).

   A step lights the first of its elements on screen (`data-tour`, carried
   by both shells: `AppSidebar`, `AppTopBar`, the phone's bottom bar
   `MobileBottomNav`, the Art header, top menu and side menu, `UserMenu`). A
   section folded under the Art top menu's "More" lights "More", and on a
   phone a section that is not in the bottom bar lights its "Menu"; the card
   then says where to find it ("You'll find it in the "More" menu"). Quick
   search is left out where the screen has none (a phone's classic shell),
   and its keyboard shortcut is named only where there is a mouse or
   trackpad. With nothing on screen the card stands in the middle, and the
   light of the step before never stays. An element scrolled out of its menu
   is scrolled into view inside that menu only, as little as needed (never
   the page, nor a box that clips without scrolling, which the person could
   not scroll back); one its menu clips counts as not on screen. Focus moves
   to "Next" once the card stands in its place (it takes its first place at
   once and glides only between steps). The keys work wherever focus is: Esc
   closes the tour, the arrow keys move (mirrored right to left), Enter goes
   on, Tab stays in the card. A key held down decides nothing: its repeats
   are dropped, here and on the welcome and closing cards (a held Esc or
   Enter from the intro never runs through them). Keys aimed at a layer
   drawn above the tour (a call's window) are that layer's. The panel's own
   shortcuts (Ctrl or ⌘ with a key) wait while a run is on screen (the
   intro, the welcome and closing cards, the tour); the browser's still
   work, but its Ctrl/⌘ K, which in the panel is the search.
   Focus returns where it was, unless it has moved on (into a call's
   window).
4. **The AI card**: only for the workspace's **owner**, on a plan without the
   AI module (`ai_assistant`) while the platform offers AI to customers
   (`aiSurface` true), never in the native shell. Three points, "See the
   plans" (the billing page) and "Later". No price, no currency. Admins and
   members never see it, and AI is otherwise not mentioned anywhere in the
   guide on such a plan.
5. **The closing card**: "Show the checklist" for the owner and admins (it
   opens the checklist, and brings it back if it was closed in this
   workspace), "Let's go" for everyone else.

Between runs:

- **The setup checklist** (owner and admins, after their first run): a card
  in the bottom corner on the end side (left in Persian, right in English),
  folded into a pill when the person wants (remembered per workspace on this
  browser); on a phone it starts folded, and following one of its steps folds
  it. One item per section the person has: put the widget on the site
  (it opens the widget's Install tab, `/widget?tab=install`), connect a
  messenger (only when the plan has one), publish an article, turn on the AI,
  invite a colleague. Each item has its way there. Never drawn over a
  conversation screen (Inbox, email, team chat, visitors), where the corner
  is the composer's, and lifted above the bars at the bottom of the screen
  (the panel's notices, `data-shell="notice"`, and what is marked
  `data-bottom-bar`: the save bars of the AI Agent's Behavior page and of
  the call center's settings, and the Art shell's locked-data banner, which
  sits at the bottom there; a new sticky bottom bar gets the mark). Its X
  closes it in this workspace (a toast says the guide is in the account
  menu); "See the tour again" starts a run. It is drawn only with ticks the
  server read: right after a save opens it (the tour ended or put off, the
  checklist brought back) it waits for that read, never showing every item
  as not done first.
- **The AI tip**: once, for an owner or admin who has been through the guide,
  the first time the AI section appears for them (an upgrade, the platform
  turning AI on, a new role: its text names none): the AI item lit with "The
  AI Agent is ready", "Open the AI Agent" or "Got it". It waits until the
  page is at rest (no field or frame being typed in, no other dialog, menu
  or page-wide layer open, a call ringing or on included); spent quietly if the person is already on the AI
  section (not a word, even if that save fails); not shown over a
  conversation screen. Seen on a page, it does not come back there even if its save
  failed (the save's failure says so). A run whose tour showed the AI (or was
  put off while the AI was there, a replay skipped included) counts as
  having shown it.
- **"Getting started guide"** in the account menu, whenever the guide is on
  (accounts from before it included): starts a run without the intro.

**A call comes first.** While a call rings or is on, the guide steps aside.
Every call surface carries `data-call-surface` (the colleague call's card and
window, the operator's call window, minimized included, the call's cards in
the Inbox's side panel, the Live Desk's console; a new one gets the mark),
and any other dialog of the panel counts too. An operator's call is also
known by its own state (`OperatorCallContext`'s surface: waiting, connecting
or connected), so one docked in the Inbox with no conversation open, or
still ringing at the visitor's, draws nothing and still counts. The intro ends, and the
welcome card, the tour, its closing cards and a tip on screen go, so the
page takes clicks and keys again. They come back where they were once it is
over and the page is at rest (no field or frame being typed in, the widget
preview's included, and no menu or modal layer holding the page: a card
that comes back takes focus): the welcome with the goals as picked, the tour at its
step. A call, not any dialog, is said once a run ("The guide steps aside for
the call and comes back when it ends."). A run asked for from the account
menu during a call opens after it, but never in place of the first sign-in's
run, which comes back by itself (its "Later" still recorded). The tip comes
back without a word. The checklist, which covers nothing, stays. (A surface
or dialog counts unless it is the guide's own, closed
(`data-state="closed"`, unless it still holds focus while it closes), inside
`[hidden]` or `[inert]`, or not drawn; never
by `aria-hidden`, which the welcome card, a modal, puts on the rest of the
page, a ringing call included.)

Never in the iPhone/Android apps (`isNativePlatform()`: no read, nothing
drawn; owner, 2026-12-20: not needed there for now), and never in the way: a failed read, a missing migration or a guide
whose code fails to load shows nothing (`OnboardingHost`'s boundary).

## Who gets it on their own

Only accounts created after migration 309 (owner decision, 2026-12-20): 309
gives every profile that exists when it runs a row marked `preexisting`, which
never opens by itself. Those people find the guide in the account menu; their
checklist shows once they have been through a run.

A new account sees the run on its first sign-in to a workspace it is a member
of, once: finishing records `completed`, "Later" or "Skip" records `skipped`,
and either ends it on every device. A run put off from the account menu
records nothing; a skip never undoes a finished tour (a replay skipped, a
second tab's run put off), on the server and in the panel. Members invited
to a workspace are new accounts too, so they get the member's run.

The run is decided by the page's first read of each workspace's state (its
retries included), and opens at most once per page: a read that fails, or a
switch turned on later, leaves it to the next page load, never in the middle
of work. A run still at its intro or welcome card ends when the tour is
finished or skipped in another tab or device (the panel reads again on every
focus until then, the window's included: another window beside the
browser's). It never opens over the plan's "seat paused" notice (no
role, below).

A Super Admin signed in as the person (Super Admin → "Login as user": the
admin's own session parked in the `gs_impersonator` cookie) gets
`impersonated: true`: no run opens by itself, and every PUT is answered
`{ "ok": true, "saved": false }` without being saved, so the admin's clicks
never become the person's choices. The account menu's entry still opens a
run to look at. The server reads the cookie by the rule of the session's own
banner (`resolveImpersonator`): a live session of another person, a platform
admin. A cookie left over from an impersonation that lapsed (the admin
signed in as themselves since) is not one, so the admin's own guide saves as
usual; a lookup that fails, a read error of the session or of the admin role
included, counts as one. (Default chosen with the guide,
2026-12-20; the owner may change it.)

## The switch

One per brand: the platform feature flag `onboarding_guide` (Super Admin →
Feature flags), on when 309 adds it. Off: nothing opens, the account menu has
no entry, the checklist and the tip are gone; the server reads nothing else.
A missing flag reads as off; a read of the flag that fails is a 500, never
"off" (the panel keeps what it showed).

## Server

`GET /api/onboarding?workspaceId=<uuid>` (the signed-in person;
`Cache-Control: no-store`):

```json
{
  "available": true,
  "enabled": true,
  "impersonated": false,
  "tour": { "outcome": "completed", "version": 1, "finishedAt": "…" },
  "goals": ["chat", "ai"],
  "tipsSeen": ["ai_unlocked"],
  "role": "owner",
  "checklist": { "hidden": false, "steps": { "widget": true, "channel": false, "kb": false, "ai": true, "team": false } }
}
```

- `available` false: 309 is not applied (no guide, no menu entry; every PUT
  answers 409 `migration_required`, but one from a Super Admin signed in as
  the person, answered as below). `enabled` false: the switch is off.
- `outcome`: `null` (never finished or skipped: the run opens), `completed`,
  `skipped`, `preexisting`.
- `impersonated`: a Super Admin is signed in as the person (above).
- `role`: the person's own role in that workspace (`workspace_members`; a
  suspended member, or one whose seat the plan has paused
  (`isSeatLocked`), reads `null`; the owner's seat is never paused). A run
  never opens by itself without one.
- `checklist`: only for the workspace's owner or an admin. Its ticks are
  never stored; a read looks at the workspace's own data, so they follow
  what happened, wherever it happened. They are read only when the checklist
  can show (the person's tour `completed` or `skipped`, the checklist not
  closed in that workspace); otherwise `steps` is `null` (not read, which is
  not "nothing done") and nothing of the workspace is read:

  | Step      | Done when                                                                 |
  |-----------|---------------------------------------------------------------------------|
  | `widget`  | a `visitor_sessions` row, or a `conversations` row with a visitor session |
  | `channel` | a connected messenger: `channel_integrations` with `status = 'connected'` and `provider` in `BOT_PROVIDER_IDS` (`shared/channels/botProviders.ts`; a mailbox is not one) |
  | `kb`      | a `knowledge_base_articles` row with `status = 'published'`               |
  | `ai`      | `ai_agent_settings.enabled = true`                                         |
  | `team`    | an invitation not revoked, or a second member                             |

  Each asks for one row (the team's, two members: a second one), through
  the workspace's index. The conversations
  one runs only when no visitor session answered; no index covers
  `visitor_session_id`, so in a workspace whose conversations all came from
  messengers it reads through all of them (only while the checklist shows).
  A read that fails counts as not done (a failed read of the person's seat
  is a 500, never "no seat"). While the checklist is on screen the panel
  reads again on focus, the window's included (once the last read is 30
  seconds old), at once when it appears again with an old read, and every 5
  minutes; never while it is not drawn (a conversation screen, a
  run). After a read that failed it reads again on focus and every 5
  minutes until one works (the checklist and the menu's entry come back; a
  late answer starts no run).

`PUT /api/onboarding` (the person's own row only):

- `{ "action": "tour", "outcome": "completed" | "skipped", "goals"?, "tips"? }`
- `{ "action": "goals", "goals": [...] }`
- `{ "action": "tip", "tip": "ai_unlocked" }`
- `{ "action": "checklist", "workspaceId": "<uuid>", "hidden": true | false }`
  (membership checked; a seat paused by the plan still may)

Goals and tips are kept to the known ids (`shared/onboarding.ts`); at most 64
workspaces are remembered as "checklist closed" per person, the oldest
falling off.

Each action changes only its own columns (`onboardingPatch`), merged with the
row as read (tips and closed checklists are added to, never replaced), and
the write is guarded by the row's `updated_at`: it lands only where nobody
saved since the read, else the row is read again and the save retried (4
reads; then 503 `onboarding_busy`, and the panel says the save failed). So
two tabs' saves never undo each other. A save with nothing to change (the
goals as stored, a tip already seen, the checklist already so) writes
nothing. A skip after `completed` keeps the tour finished and its goals (only
new tips are kept). A Super Admin signed in as the person: answered, never
saved.

## Storage (migration 309)

`public.user_onboarding`, one row per person (`user_id` → `profiles`, deleted
with the person): `tour_outcome`, `tour_version`, `tour_finished_at`, `goals`,
`tips_seen`, `checklist_hidden`, `created_at`, and `updated_at`, the write
guard (every save moves it; no trigger). A person's first save creates the
row with its defaults (`ON CONFLICT DO NOTHING`). Server-only: RLS on, nothing for PUBLIC, anon
or authenticated, everything for `service_role`, no SECURITY DEFINER function.
Super Admin's data purges keep it (`admin_reset_identity_tables()` lists it,
with 110's list), as they keep people.

`ONBOARDING_TOUR_VERSION` (1) is stored with how a tour ended. Nothing shows a
newer tour again to people who saw an older one; that would be a decision of
its own.

## Rollout

1. WebYar, by hand on the production server **before** the merge (CLAUDE.md,
   Migrations): dry-run `309_onboarding_guide.sql` inside `BEGIN … ROLLBACK`
   (one `preexisting` row per profile, the flag added once, the purge list
   110's plus `user_onboarding`, `proconfig` `search_path=public`, a second
   run a no-op, nothing left after the rollback), then apply it with
   `scripts/migrate-database.sh`. Keep the schema dump and the logs in
   `/root/webyar-migrate-309/`. Done: dry runs on both databases at
   2026-12-20 18:23:16 UTC (WebYar 20 profiles, RESPOK 1, all
   `preexisting`), applied on WebYar at 18:24:01 UTC (CLAUDE.md, the ledger).
2. Merge. RESPOK's migrator applies 309 on the push; the backend and the
   frontend of both brands deploy as usual. Before the code is live the old
   panel simply has no guide; before 309 the new code shows none.
3. Check on each brand with a new test account: the intro, the welcome card,
   the tour in both shells (classic and Art), the checklist and its ticks, and
   the account menu's entry for an existing account.

To turn it off: Super Admin → Feature flags → `onboarding_guide`. The way back
in code is the merge's revert; the table can stay.

## Code

- `shared/onboarding.ts`: the names both sides share.
- `server/routes/onboarding.ts`: GET/PUT; tests
  `src/test/onboarding/onboardingRoutes.test.ts` and, for the strict
  session and admin lookups the "Login as user" check uses,
  `src/test/onboarding/strictLookups.test.ts`; on a real database (the
  whole chain: the guard, saves from several tabs, the probes)
  `src/test/integration/onboardingGuide309.pg.test.ts`, migration
  `src/test/database/onboardingGuide309.test.ts`.
- `src/features/onboarding/`: `steps.ts` (who gets what, pure), `api.ts`
  (the query and the optimistic save), `bus.ts` (the account menu's request),
  `OnboardingHost.tsx` (in `AppLayout`, both shells; loads the rest only when
  there is something to show), `OnboardingExperience.tsx` (the run),
  `BrandIntro.tsx`, `WelcomeDialog.tsx`, `TourOverlay.tsx` (with
  `tourGeometry.ts`), `EndCards.tsx`, `heldKeys.ts` (held keys, the panel's
  shortcuts),
  `SetupChecklist.tsx` (with `checklistFold.ts`), `onboarding.css`. Outside
  it: `WidgetPage` opens the tab named by `?tab=`; the AI Agent's Behavior
  save bar (`ai-agent/persona/SaveBar.tsx`), the call center's settings bar
  and, in the Art shell, the locked-data banner's place in `AppLayout`
  carry `data-bottom-bar`. Tests
  `src/test/onboarding/onboardingSteps.test.ts`,
  `src/test/onboarding/onboardingFlow.test.tsx`,
  `src/test/onboarding/tourGeometry.test.ts` (what is lit, and the menu-only
  scroll), `src/test/onboarding/callsComeFirst.test.ts` (the call
  surfaces' marks the guide steps aside for) and, for the menus' anchors in
  both shells, `src/test/onboarding/tourAnchors.test.ts`.
- Texts: `src/i18n/onboarding.ts` (en, fa, tr; the brand is always
  `{{brand}}`).
