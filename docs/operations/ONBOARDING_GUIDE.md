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
   drawing (`SHIPS_IRAN_KIT`, `scripts/build/brandAudit.mjs`). Not shown under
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
   - owner and admins: Inbox, Chat widget, Plugins and messengers (if picked),
     Call center (if picked), AI assistant (if the plan and the platform
     have it), Knowledge base (its text without AI when there is none), Team,
     Quick search, the account menu;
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
   trackpad. With nothing on screen the card stands in the middle. Esc
   closes the tour, the arrow keys move (mirrored right to left), Tab stays
   in the card, focus returns where it was.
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
  browser). One item per section the person has: put the widget on the site,
  connect a messenger, publish an article, turn on the AI, invite a
  colleague. Each item has its way there. Never drawn over a conversation
  screen (Inbox, email, team chat, visitors), where the corner is the
  composer's. Its X closes it in this workspace (a toast says the guide is in
  the account menu); "See the tour again" starts a run.
- **The AI tip**: once, for an owner or admin who has been through the guide,
  the first time the AI section appears for them (an upgrade): the AI item lit
  with "Your AI assistant is ready", "Open the AI assistant" or "Got it".
  Spent quietly if the person is already on the AI section; not shown over a
  conversation screen. A run whose tour showed the AI (or was put off while
  the AI was there) counts as having shown it.
- **"Getting started guide"** in the account menu, whenever the guide is on
  (accounts from before it included): starts a run without the intro.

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
records nothing; a replay skipped keeps a finished tour finished. Members
invited to a workspace are new accounts too, so they get the member's run.

## The switch

One per brand: the platform feature flag `onboarding_guide` (Super Admin →
Feature flags), on when 309 adds it. Off: nothing opens, the account menu has
no entry, the checklist and the tip are gone; the server reads nothing else.
A missing flag reads as off.

## Server

`GET /api/onboarding?workspaceId=<uuid>` (the signed-in person;
`Cache-Control: no-store`):

```json
{
  "available": true,
  "enabled": true,
  "tour": { "outcome": "completed", "version": 1, "finishedAt": "…" },
  "goals": ["chat", "ai"],
  "tipsSeen": ["ai_unlocked"],
  "role": "owner",
  "checklist": { "hidden": false, "steps": { "widget": true, "channel": false, "kb": false, "ai": true, "team": false } }
}
```

- `available` false: 309 is not applied (no guide, no menu entry; every PUT
  answers 409 `migration_required`). `enabled` false: the switch is off.
- `outcome`: `null` (never finished or skipped: the run opens), `completed`,
  `skipped`, `preexisting`.
- `role`: the person's own role in that workspace (`workspace_members`; a
  suspended member reads `null`). A run never opens by itself without one.
- `checklist`: only for the workspace's owner or an admin. Its ticks are
  never stored; each read looks at the workspace's own data, so they follow
  what happened, wherever it happened:

  | Step      | Done when                                                                 |
  |-----------|---------------------------------------------------------------------------|
  | `widget`  | a `visitor_sessions` row, or a `conversations` row with a visitor session |
  | `channel` | a `channel_integrations` row with `status = 'connected'`                  |
  | `kb`      | a `knowledge_base_articles` row with `status = 'published'`               |
  | `ai`      | `ai_agent_settings.enabled = true`                                         |
  | `team`    | an invitation not revoked, or a second member                             |

  A read that fails counts as not done. The panel reads again on focus and
  every 5 minutes.

`PUT /api/onboarding` (the person's own row only):

- `{ "action": "tour", "outcome": "completed" | "skipped", "goals"?, "tips"? }`
- `{ "action": "goals", "goals": [...] }`
- `{ "action": "tip", "tip": "ai_unlocked" }`
- `{ "action": "checklist", "workspaceId": "<uuid>", "hidden": true | false }`
  (membership checked; a seat paused by the plan still may)

Goals and tips are kept to the known ids (`shared/onboarding.ts`); at most 64
workspaces are remembered as "checklist closed" per person, the oldest
falling off.

## Storage (migration 309)

`public.user_onboarding`, one row per person (`user_id` → `profiles`, deleted
with the person): `tour_outcome`, `tour_version`, `tour_finished_at`, `goals`,
`tips_seen`, `checklist_hidden`. Server-only: RLS on, nothing for PUBLIC, anon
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
  `src/test/onboarding/onboardingRoutes.test.ts`, migration
  `src/test/database/onboardingGuide309.test.ts`.
- `src/features/onboarding/`: `steps.ts` (who gets what, pure), `api.ts`
  (the query and the optimistic save), `bus.ts` (the account menu's request),
  `OnboardingHost.tsx` (in `AppLayout`, both shells; loads the rest only when
  there is something to show), `OnboardingExperience.tsx` (the run),
  `BrandIntro.tsx`, `WelcomeDialog.tsx`, `TourOverlay.tsx` (with
  `tourGeometry.ts`), `EndCards.tsx`,
  `SetupChecklist.tsx` (with `checklistFold.ts`), `onboarding.css`. Tests
  `src/test/onboarding/onboardingSteps.test.ts` and
  `src/test/onboarding/onboardingFlow.test.tsx`.
- Texts: `src/i18n/onboarding.ts` (en, fa, tr; the brand is always
  `{{brand}}`).
