# P2C: the owner's decisions 1 to 5, 7 and 9 applied to P1 and P2A

The contract for four lanes that build at the same time (2026-12-25). Scope: `OWNER_DECISIONS.md` points 1, 2,
3, 4, 5, 7 and 9. Local only: nothing is pushed, deployed, or run against a live system. "Done" = built with
this document (the foundation, §11); everything else is a lane's (§12).

| | |
|---|---|
| Migration | `449c_widget_booking_language_preview.sql` (done), before the code |
| New plan keys, flags | since decision 13: `widget_quick_topics`, `widget_booking_page` (with quick topics); home cards keep `widget_home_cards`. `PLAN_SWITCHES.md` |
| New config keys | `templateOptions.homeTopics`, `templateOptions.topics[].departmentId`, `availability.unknown`: each only when used |
| New widget files | none. Every budget stays as it is |
| Changes for widgets of today | the default reply line (decision 1), three Turkish lines, `callback_intro`, the presence check once a minute, one line of the call widget's `runtime.css`. All else is identical |

## 1. Each sentence of the decisions

| Decision | How it is met | Lane |
|---|---|---|
| 1 no promise without history | `homeReplyFast` and `t1.reply` leave every dictionary and pack; Core answers for the line (§3) | words |
| 1 real availability instead | online word / return time / neutral words (§3.1) | words, server |
| 1 the workspace's own text kept | `replyTimeText` first, `''` hides the line; both unchanged | words |
| 1 configurable per workspace | the text field and the measured estimate of P1; no `usual` option (lead) | panel |
| 2 configurable, every paid plan, per plan | the plan editor's existing switch (§5) | server |
| 2 production stays; configuration and fixtures | `scripts/plan-home-cards.mts`, dry run by default; `demoPlans.json` | server |
| 3 no hardcoded address | presets are booking topics without a URL (done); `bookingConfig.test.ts`: with no link stored, neither brand's presets send an address | server |
| 3 per brand and per workspace | two `booking_url` columns, one resolver (§4) | server, panel |
| 3 a meaningful conversation | the topic's `fallback`, an optional department (§4) | words |
| 3 internal callback where available | P7. `ctx.bookingAction` is the one place it goes into (§4.3) | P7 |
| 4 never changes its look by itself | `homeTopics` absent = t1's home of before P1 (§4.4) | words |
| 4 explicit setting | a switch under t1's topics | panel |
| 5 all 20 complete and professional | 433 corrections; `review` stays `machine` (§7) | words |
| 5 Disabled, Preview/Beta, Published per brand | `{ enabled, preview?, fallback }` (§6) | server, panel |
| 5 preview before the public | in Super Admin only, no public request (§6.3) | panel |
| 5 WebYar Persian only, RESPOK on its own | no list is written by anything here | all |
| 5 six automated checks | `visitorLanguageReview` (words done), the matrix (fit) (§6.4, §8) | layout |
| 7 three Turkish overflows, nothing hidden | three rules; the exemptions deleted (§8.1) | layout |
| 7 every language on phone, tablet, desktop | 320 and 768 on every PR; all widths on a path change, weekly, by hand (§8.2) | layout |
| 7 flexible layout and wrapping | wrapping rules only; no ellipsis, no smaller type (t2's rotating hint takes a second line below 360 px) | layout |
| 9 black corners | a browser build's fault, no product change; a guard that can fail (§9) | layout |
| 9 presence | the open panel learns a change in under a minute (§9) | words |
| 9 queue place | the spec's own two servers; one SQL line (§9) | layout |
| 9 WebKit | WebKitGTK over the main flows; it is not Safari (§9) | layout |
| 9 call camera screens | 320 looks were clean; the spec goes into the full matrix (§8.2) | layout |
| 9 call center language settings | four display defects (§9) | panel |
| 9 every language-list path | the lists are strict (§9) | server, panel |
| 9 existing widgets, sizes, budgets | §10 | layout |
| 9 the complete suite on a still tree | the lead, after the lanes | lead |

"Prove it" of the brief (P1 and P2) for what changes here:

| Item | Proof |
|---|---|
| Missing demo URL leaves no dead end | `widgetBooking.test.ts` (done), `topicsCore.test.ts`, one e2e in `widgetFirstImpression.spec.ts`: with a link the page opens; without, one message with `department_id` |
| Never fake availability or an exact ETA | a test walks every string of both widgets, 20 languages, for the retired sentences; `replyEstimateCore.test.ts` for each state |
| Offline team | the return time, in Persian and English, in all six templates |
| Plan downgrade | without `widget_appearance`: no topics, no booking link (`configBaseline` + a downgrade case) |
| Truncated labels, every required breakpoint | §8 |
| No interaction sends a chat by coming into view | unchanged; a topic sends on a press only |

## 2. Database (done)

`449c`: `widget_settings.booking_url text NULL`, `widget_edition_settings.booking_url text NULL` (both: https,
at most 2048), and a check that `visitor_languages.preview`, when there, is a list. Additive, re-runnable,
writes no data, no table (no purge list), no RLS change. Proven over the full chain and twice more:
`src/test/integration/widgetBookingPreview449c.pg.test.ts`.

| Before 449c | Then |
|---|---|
| Reads | `booking_url` absent = no link; the languages as today |
| `PATCH /api/widget-settings/:ws` with `booking_url` | 409 `booking_migration_required` (done) |
| `PUT /api/admin/widget-booking` | 409 `booking_migration_required` |

Way back: older code ignores both columns and `preview`. Its save of the languages writes the object without
`preview`: those languages are then off, never public.

## 3. The reply line (decision 1)

### 3.1 What is said, in this order

1. `config.replyTimeText` is a string: that text; `''` = no line. Unchanged.
2. `config.replyEstimate` (online only): the measured figure. Unchanged.
3. Nothing known about the team (`availability.unknown`): `homeReplyUnknown`, and no green dot.
4. Online: the online word: the owner's label, else `availOnline` / the renderer's `online`. Never "in a few
   minutes".
5. Away with `next_open_at` in the future: `homeReplyFrom` with that time.
6. Away without it: `homeReplySlow`, as today (a fact, not a time). `show_offline_message` keeps its own rule in
   every template.

### 3.2 Core (`public/widget/runtime.js`)

- The key `homeReplyFast` leaves the three `@locale` blocks and the packs. The renderers keep asking
  `t('homeReplyFast')`: Core's `t` in `resolvePresentation` answers it with `paceText(ctx, t)` and never lets
  the raw key through:

```js
/** The measured reply time, the neutral words while nothing is known, else ''. */
function paceText(ctx, t)
/** "We reply from Monday 9:00 AM": `homeReplyFrom` with next_open_at, '' without one in the future. */
function backText(ctx, t)
```

- Both `paceSaid` places use `paceText`; a header line equal to the online word must not be replaced by `''`
  (test: a department with an estimate, then one without).
- `homeReplySlow` answers `backText(ctx, t) || t('homeReplySlow')` for the renderer `__gs_presentation_default`
  only (t1 and t2 write their own return time and would say it twice).
- `backText` formats with one `Intl.DateTimeFormat` in `config.intl`, `config.calendar`, `config.timeZone`: hour
  and minute; with the weekday when it is not today in that zone. Persian in Tehran time as t1's `awayLine`.
- While `availability.unknown` is true, `ownWords` also puts `homeReplyUnknown` over `online on availOnline`,
  unless the owner has a label, and the panel gets `data-avail="unknown"` (removed with the next good answer).
- A failed `GET /api/widget/availability` keeps the last known state. Only a page that never had one is
  `unknown`.

New words, in en, fa, tr and 17 packs in one change:

| Key | en | fa | tr | Packs |
|---|---|---|---|---|
| `core.homeReplyFrom` | We reply from {time} | از {time} پاسخ می‌دهیم | {time} itibarıyla yanıtlıyoruz | the corrected `t1.backAt` |
| `core.homeReplyUnknown` | Send us a message | پیام خود را بفرستید | Bize mesaj yazın | new, same meaning |

Gone: `core.homeReplyFast`, `t1.reply` (out of `COPY_KEYS` too).

### 3.3 Renderers (only small swaps: t2 has 252 bytes left)

| File | Change |
|---|---|
| `presentation-default.js` | `replyTimeText`: online `tf('homeReplyFast','') \|\| tf('availOnline','')`; `homeHeadClass` has `has-pace` for the return time too |
| `presentation-t1.js` | `replyText(fallback)` ends in `\|\| ''`, no `L('reply')`; the online line is then "Online" alone |
| `presentation-t2.js` | `replyTimeText(online, word)`: the word only when nothing was written or measured, never in place of the owner's `''`; team header `L('on')`, thread header `L('online')`; `ctaHtml` passes the real state (today the help button promises "a few minutes" while the team is away) |

### 3.4 Server (`availability.ts`)

`AvailabilitySnapshot.unknown?: true`, never for a workspace without members, and carried by
`snapshotToWirePayload` only when true. The database client answers a failed read with `{ error }`, it does not
throw: `loadWorkspaceAvailabilityPrefs` and the config snapshot therefore mark what they give `unread` (the
members, their status; in the snapshot also the widget's hours), and `customerFacingState` makes `unknown` of it,
as of a throw. Nobody of the team gets a green dot then. A team nobody of whom receives chats is away all the same. `state` stays `online` (fails open), so
sending, routing and the AI behave as today. Same key in `GET /api/widget/availability`.

### 3.5 Other promises of speed, same change

What the server says for the team in a chat, where the owner wrote nothing: the AI's hand-over at a limit
(`limitHandoff.ts`), its acknowledgement and "nobody is online" lines (`runtime/templates.ts`,
`engine/helpers.ts`), the acknowledgement's placeholder in the panel, and the messenger bots' built-in texts
(`channels/telegram/settings.ts` `offline`, `deptConfirmed`; a stored copy of the old text is read as today's).
None names a speed. Texts an owner wrote are untouched.

`callback_intro` in the call widget's en, fa, tr and its copy in `src/lib/callWidgetTexts.ts`: "Tell us how to
reach you and our team calls you back." / «راه ارتباطی را وارد کنید؛ تیم ما با شما تماس می‌گیرد.» / "Size nasıl
ulaşacağımızı yazın; ekibimiz sizi geri arar."; `core.intro` (en): "Send us a message and we'll answer you
here.". Not a budget matter (shorter). The board of the call widget keeps its old sentence: a documented
deviation in `e2e/harness/callReference.ts` `prepareFrame` and in
`docs/call-widget-handoff/IMPLEMENTATION_NOTES.md` (layout lane).

### 3.6 Panel

No unmeasured sentence as a placeholder: `replyTimeDefault` becomes "Visitors see whether your team is online"
(fa «بازدیدکننده می‌بیند تیم شما آنلاین است یا نه», tr "Ziyaretçiler ekibinizin çevrimiçi olup olmadığını
görür"), and `widgetHome.replyEstimate.tooFew / tooSlow / unavailable` say the same instead of "the usual text".
`WidgetLivePreview`'s own `t` returns `''` for `homeReplyFast` unless `config.words` has it, and draws online
with the online word.

## 4. Booking, and t1's topics

### 4.1 Shapes (done: `shared/chatTemplateCatalog.ts`, `shared/widgetBooking.ts`)

```ts
interface ChatTemplateTopic { label; icon; kind?: 'ai' | 'link'; url?; booking?: true; departmentId?: string; fallback? }
interface VisitorTopic { label; icon; url?: string; departmentId?: string }
type ChatTemplateTopicAction = 'message' | 'ai' | 'link' | 'booking'
topicAction(topic); withTopicAction(topic, action)            // the panel's select
visitorTopics(topics, { aiAnswers, locale, contact?, booking?: string | null })
bookingDestination({ workspaceUrl, brandUrl, platformWorkspace }): string | null
parseBookingUrl(value): { ok: true; url: string | null } | { ok: false; code: 'invalid_booking_url' }
```

**The rollback trap, closed.** A third `kind` would make older code refuse, and drop, the workspace's whole
topics list. So a booking topic is stored as `{ kind: 'link', booking: true }` without a `url`: older code reads
a page without an address, which starts the conversation under `fallback`. What older code does lose: a save of
the topics from an older panel (or an older backend) drops `booking` and `departmentId`; the chip then stays a
page without an address until someone picks "Book a time" again. No chip disappears.

A link is https, has a host, no user name or password, at most 300 characters (`publicHttpsUrl`). An invalid
stored one reads as none. No address field of the panel (booking, a topic's page, a home card's links) cuts what is
pasted: a longer address stays whole, is refused with a text that names the 300, and is not saved.

### 4.2 Server

- `PATCH /api/widget-settings/:ws { booking_url: string | null }` (done): 400 "Invalid input" with issue
  `invalid_booking_url`; 403 `plan_upgrade_required` (`widget_booking_page`); 409 before 449c. `''` clears it.
- On a save of `widget_template_options`, a topic's `departmentId` that is no department of this workspace that
  takes chats is dropped before the write (a deleted department must not block the save); the answer shows it
  gone. An unreadable list drops nothing. The Super Admin's catalog never stores a `departmentId`.
- New `server/services/widget/booking.ts`: `readBookingRows(sb): { byEdition, ready, error }` (tolerant as
  `readVisitorLanguageRows`), `readEditionBooking`, `saveEditionBooking`, `isBookingColumnMissing`,
  `bookingUrlFor(config, { platform, edition, workspaceId, settings, topics })`. The last asks
  `isPlatformWorkspace` only when a booking topic exists, the workspace has no link and the brand has one; an
  error there is "not the platform's". `WidgetPlatformSnapshot.bookingUrls` holds the brand's links, kept over a
  failed read like the languages.
- `configSnapshot.ts` passes `booking` to `visitorTopics`. The brand's link is in no payload of another
  workspace (test with both workspaces on one database).
- New `server/routes/adminWidgetBooking.ts`, mounted `/api/admin/widget-booking`:

| | |
|---|---|
| GET | `{ edition, ready, bookingUrl: string \| null, updatedAt }` |
| PUT `{ bookingUrl: string \| null }` strict | the same body |
| Errors | 400 `invalid_booking_url`; 409 `booking_migration_required`; 503 edition unavailable; 403 not a platform admin |
| After | audit `admin.widget_booking.changed` (`entity_type` `widget_booking`), `publishCacheInvalidation(['platform'])` |

- `GET /api/widget-settings/:ws/templates` adds `booking: { ready: boolean; brandUrl: string | null;
  departments: Array<{ id; name }> }`. `brandUrl` is filled for the platform's own workspace only; `departments`
  are the ones visitors may choose for a chat. Absent from an older backend: the panel then offers no department
  and no "Book a time".

### 4.3 Core

```js
/** What a booking (or any) topic does: { url } | { departmentId } | {}. P7 puts the callback form between the two. */
ctx.bookingAction = function (topic) { … }
```

`ctx.openTopic(label)` finds the topic by label and asks it. `url`: a new tab, `noopener,noreferrer`, as now.
`departmentId`: `ctx.departments.select(id)` before the first message, only when the message starts a **new**
conversation and the department is among those the widget was given for chat; a running thread is never moved.
The server drops an id that is gone (`widgetChatDepartmentId`), so the message lands in the general queue. A thread holding only the AI's greeting,
drawn before a conversation exists, has not begun: a topic's department still applies there. A
form that holds the words back keeps the department.

### 4.4 t1's topics on the home

`ChatTemplateOptions.homeTopics` for `t1` and `t1-intl` (done): boolean, off, and absent from the config while
off. `runtime-late.js` starts `homeTopics` only with `opts.homeTopics && api.extras.placeHomeTopics`; the
preview has the same condition. With it off the home is the one of `5134a137^` (compare the DOM in a test,
topics set). `useStarterExamples.fill` sets `homeTopics: true` in the draft where the template has the key.

## 5. Home cards on paid plans (decision 2)

No code: Super Admin → Plans → a plan already draws the switch of `widget_home_cards` on both brands, and the
server gates on it.

`scripts/plan-home-cards.mts`, run inside one brand's backend container:

- **a dry run unless `--apply`**, which also needs `--actor=<platform admin id>`; prints the brand's edition,
  each plan and before / after;
- plans by facts: active, not free, with a price; a hidden one only with `--include-hidden`; never by slug;
- the plan route replaces `entitlements` whole, so the script re-reads the plan and writes the stored object
  **plus the one key**, compare-and-set on `updated_at` (a plan changed meanwhile is reported, not overwritten),
  through the services the route uses: validate, update, `recordPlanChange`, `handlePlanDefinitionChanged`.
  Never raw SQL;
- selection and merge are exported pure functions with a unit test, and one pg test on a disposable database.
  Never run against anything else.

`src/test/widget/fixtures/demoPlans.json`: the key on the two paid plans, not on the free one.
`src/test/plans/homeCardsPlanKey.test.tsx`: the editor shows and saves this key alone.

## 6. Languages: Disabled, Preview, Published (decision 5)

### 6.1 Shape (done: `shared/visitorLanguages.ts`)

`{ enabled: string[]; preview?: string[]; fallback: string | null }`. `enabled` **is** Published; in neither =
Disabled; `preview` is absent when empty and never holds a published language. Every public reader already takes
only `enabled`, so a preview cannot leak and stored rows need no change.

`visitorLanguageState(policy, id)`, `withVisitorLanguageState(policy, id, state)`,
`publicVisitorLanguagePolicy(policy)`, `parseVisitorLanguagePolicy({ enabled, preview?, fallback }, stored?)`:
without `preview` in the request the stored one stays, less what is published now.

`readVisitorLanguageRows` (the snapshot) strips `preview` before anything is cached, and
`saveEditionVisitorLanguages` writes it (both done). A preview alone switches nothing on. P2D and P2E read
Published only.

### 6.2 `/api/admin/visitor-languages`

GET and PUT answer today's body plus `preview: string[]` and, per language, `checks: { words:
LanguageWordsReview; fit: LanguageFitReview | null; print } | null` (`shared/visitorLanguageReview.ts`; the file
is read once per process, `problems` cut to 20 per language).

PUT `{ enabled, preview?, fallback }` strict. The stored policy is read first and given to the parser. Errors,
besides today's: 400 `visitor_language_preview_unknown`; 409 `visitor_language_not_shipped` for a language newly
in preview or published without its files; 409 `visitor_language_check_failed { id }` for one newly published
that is not `mayPublish` (built-in ones included; one published already is never blocked). The audit's old and
new values hold `preview`. A save elsewhere on the edition's row (the catalog, booking) never touches
`visitor_languages`, and this one never touches theirs (test all three orders).

### 6.3 Who sees a preview

The Super Admin, inside the panel, and nobody else. A "Preview" button on each shipped language opens a dialog
with `WidgetLivePreview`, as `WidgetCatalogSection.tsx` does: every template of the edition, the views of
`PREVIEW_VIEWS`, phone and desktop, the words from the pack's own chunk (`useVisitorPack`). It makes no request
to a public route and needs no save. The call widget has no preview component: the dialog says so.

Not built: a language on a live page before release (it would need a signed token). The language's files are
ordinary static files of the build, as in P2A; no page names one that is not published.

Proof: with a language in preview, `/api/widget/config`, `/bootstrap` with `ui_language` naming it, the call
bootstrap, `GET /api/widget-settings/:ws` and the call center's lists are equal to those without it (unit, and
in `widgetLanguagesFullStack.spec.ts`).

### 6.4 The checks (done: rules, file, script, test)

`node scripts/visitor-language-review.mjs [--fit <json>] [--check]` writes `shared/visitorLanguageReview.json`.
The server cannot run the checks: the widget's files with the reference words are not in its image.

| Check | `PackCheck` | Made by |
|---|---|---|
| Missing or unknown word | `missing` | `packProblems` |
| English left in | `untranslated` | the same; what is listed in `sameAsEnglish` with a reason is counted, not a fault |
| Placeholders | `placeholders` | the same |
| Pluralization | `plurals` | by rule: no word that changes with the number after a count (`COUNTED`) |
| Direction | `direction` | new: letters of the language's own script, none of the other direction, no direction mark |
| Overflow | `width`; `fit` | width by letters; `fit` measured in Chromium by the matrix |

Built-in languages are held to missing, placeholders and direction. `visitorLanguageReview.test.ts` fails while
the words' part is not what the packs give: **run the script after any change of a widget's words**.

`fitState(review, WIDGET_LAYOUT_PRINT)` (`src/lib/widgetLayoutPrint.ts`, put in by `vite.config.ts`): `fits |
cut | stale | unmeasured`. `stale` and `unmeasured` say "layout not measured for this version" and block
nothing; any change of a widget stylesheet or template makes it stale.

### 6.5 The row in Super Admin

A three-way control Off / Preview / Published in place of the switch; order arrows for Published only;
"Preview"; the check line under the name, for example "Complete · placeholders, plurals and direction in order ·
fits on phone, tablet and desktop · machine translation, not yet read by a native speaker"; a fault is named
with its word. Publishing a `machine` pack asks once. A failed check disables Published with the reason. A new
language never gets published by moving through Preview or by default.

## 7. The packs

- Apply all 433 rows of `P2C-packs.md` (scratchpad; rows in `corr/*.txt`, index into `ref.json`), wrong meanings
  first, **before** removing keys: the index is of the 639 words of P2A. `sameAsEnglish` for "Powered by",
  Hebrew `units` as `apply.py` does. Rows for retired keys (10, `t1.reply`) are applied and then leave with the
  key. `review` stays `"machine"`.
- The two chips sent as the visitor's own message (`VISITOR_VOICE`, done) are in the visitor's voice; the
  built-in ones are now "Talk to a person" / «گفتگو با پشتیبانی» / "Destek ile görüşme" (done).
- Then: `node scripts/widget-packs.mjs check`, `node scripts/visitor-language-review.mjs`, the matrix, the size
  budgets (9,000 bytes a language file).

## 8. Layout (decision 7)

### 8.1 Rules

```css
/* presentation-t1.css 455 */ :is(.hn, .hs):not(:lang(en), :lang(fa)) { white-space: normal; }
/* presentation-t1.css end */ @media (max-width: 359px) { .vb .wy-tab:lang(tr) { gap: 4px; } }
/* presentation-t2.css after 1153 */ @media (max-width: 640px) { .csat .ta:lang(tr) { height: 72px; } }
/* call panel */ .badge:not(:lang(en), :lang(fa), :lang(tr)) { height: auto; min-height: 28px; padding-block: 5px; } and its .chn { white-space: normal; }
/* call runtime.css */ .scrim { opacity: 0; visibility: hidden; }
/* chat, unknown presence */ [data-avail="unknown"] :is(.wy-online-dot, .ondot, .live:not(.off)) { display: none; }
```

`TURKISH_BEFORE` and `asBefore` are deleted from `e2e/widgetLanguages.spec.ts`; `templateSheets.test.ts` allows
`tr` to be missing from a `:not()` list, and nothing else. Look at the wrapped Russian and Ukrainian badge at
320 px, in both brands, and keep the pictures.

### 8.2 The matrix

`e2e/widgetLanguages.spec.ts`: one page per language and template, `setViewportSize` through the widths, at
least 150 ms before a read, also on the way back to the first width.

| Run | Chat | Call widget | Where |
|---|---|---|---|
| Every PR | 320, 768 | 320, 390 | `ci.yml`, the jobs that run them now |
| Full (`WIDGET_MATRIX=full`) | 320, 390, 768, 1024, 1440 | 320, 390, 1280 and the camera screens | new `.github/workflows/widget-language-matrix.yml`: on `shared/visitorPacks/**`, `public/widget/**`, `public/call-widget/**`, the specs; weekly; by hand |

The full run writes `test-results/visitor-language-fit.json` (`{ at, print, chat, call, languages: { [id]: {
words, cut } } }`, `print` = `widgetLayoutPrint()`, `words` = the review's `print`) as an artifact; the
committed file is updated with `--fit` by whoever runs it last. `OWN_TEXT` grows by demo names, never by a
language's word, and no exemption is left. Since P8 it draws P1's parts too: a home card of each kind, topics (one that
opens a page, as a booking link does), the reply time in minutes and in an hour, a team nobody can tell is there, and the
place in the queue. In the ten languages of another script it also fails on words left in Latin letters, names apart, in
both widgets (`e2e/harness/leftoverWords.ts`).

## 9. Quality (decision 9)

| Item | Change |
|---|---|
| Presence | `presence-watch.patch`: `REFRESH_WATCH_MS = 55000`, one cached GET a minute per open, visible panel. With `presenceOfflineStart.test.ts` as patched |
| Language lists | `language-lists.patch` (`adminManagement.ts`, `ai-agent/assistant.ts`, `callCenter.ts`) **and** `.filter(isPanelLocale)` on the stored `active_locales` in `BrandingPage.tsx`: neither ships without the other. A table test over the six list inputs of QA (g) |
| Scrim | `scrim.patch`, with its frame-by-frame test |
| Rotation | `rotation.patch` |
| Queue place | in `widgetFirstImpression.spec.ts`, once the workspaces exist: `UPDATE public.widget_settings SET assignment_mode = 'manual' WHERE workspace_id = …` |
| Corners | no product change. `templateRules.test.ts`: no rule of `public/widget/*.css` has a radius and a scrolling overflow at once, today's exceptions named; the pixel spec must fail with the mutation of QA (a), else it says what it cannot prove |
| Browsers | `resolveChromium` / `resolveCallChromium` also look in `chrome-linux64`; Tier A runs on the pinned build |
| Call center languages | the four defects of QA (e): the badge `inline-block`, names by `Intl.DisplayNames`, the gap, `Row` stacking below `sm` |
| WebKitGTK | `e2e/harness/webkitDriver.ts` from the QA harness; run once more over the main flows of both widgets at the end. It is WebKit's engine, not Safari: no iOS, no Safari media, keyboard or fonts |

Patches: `/tmp/claude-0/s/325894114513/scratchpad/qa/patches/`; they applied cleanly on `d2404cb8`.

## 10. Compatibility, privacy, budgets

- `fixtures/widgetConfigBaseline.json` does not change. `COLUMNS_AT_DEFAULT` has `booking_url: null` (done).
- On purpose not as before: §3's default line, §3.5, the three Turkish lines, t2's help button while away, the
  packs' words (no public widget speaks them unless a brand published them), the "Talk to a person" fallback of
  a topic whose AI or page is missing (new in P1, not deployed).
- An old runtime with a new config ignores the new keys: a booking topic without a link sends its words with no
  department. A new runtime with an old config finds none of them.
- A booking address goes to visitors only in the topic that opens it. Department ids are already given to
  visitors by the department list. Nothing new is logged; the audit row of the brand's link holds the link only.
- Budgets: t1 renderer 422 bytes left, t2 252, `runtime-ext.js` 613, `runtime-late.js` 1,973, t1 css 2,265, t2
  css 1,566, call `runtime.js` 156, call `runtime.css` 105, panel css 385. The first open has a cap (t2-intl: 634
  left). Logic goes to Core; nothing in `runtime-ext.js`. **Core itself has no cap and is not counted in the first
  open's:** it grew from 68,002 to 88,349 bytes by P4, although `WIDGET_TEMPLATE_RULES.md`
  says of it "never put feature code there". An open point: `EVIDENCE.md` §2.3 and §3.9, 2.

## 11. The foundation (done with this document)

`449c` and its pg test; `types.ts`, `models.ts`; `shared/widgetBooking.ts`; topics, `homeTopics` and the
built-in contact words in `shared/chatTemplateCatalog.ts`; `shared/widgetStarterPresets.ts`; the three states in
`shared/visitorLanguages.ts` and the two lines of `server/services/widget/visitorLanguages.ts`; the checks and
the direction rule in `shared/visitorLanguagePack.ts`; `shared/visitorLanguageReview.{ts,json}`,
`scripts/visitor-language-review.mjs`, `scripts/build/widgetLayoutPrint.{mjs,d.mts}`, `vite.config.ts`,
`src/lib/widgetLayoutPrint.ts`; `booking_url` in the PATCH schema, `entitlements.ts`, `DEFAULT_WIDGET_SETTINGS`,
`configBaseline.ts`; tests `widgetBooking`, `visitorLanguageReview`, and cases in `visitorLanguages`,
`chatTemplateCatalog`, `widgetStarterPresets`. These files are finished: a lane that finds a fault in one tells
the lead.

No new lazy module, so no manifest entry or budget line. (The plan keys came with decision 13.)

## 12. File ownership

A file not named belongs to nobody: ask the lead. Tests named after a file go with its owner.

**words-and-core**
- `public/widget/*.js`; `public/call-widget/runtime.js` (`callback_intro` only); `src/lib/callWidgetTexts.ts`
- `shared/visitorPacks/*.json`, `shared/visitorLanguageReview.json` (the words' part, by the script)
- `src/test/widget/`: `replyEstimateCore`, `presenceOfflineStart`, `prechatSteps`, `presentation-t1`,
  `presentation-t2`, `presentationFirstImpression`, `skeletonParity`, `topicsCore`, `coreFeaturesDefaultInert`,
  `visitorPacks`, `visitorPacksWest`, `visitorLanguagePack`, `visitorLanguageSwitch`; new
  `noUnmeasuredPromise.test.ts`, `bookingCore.test.ts`; `src/test/callWidget/callWidgetI18n.test.ts`

**server-settings**
- `server/services/widget/`: `configSnapshot.ts`, `availability.ts`, `booking.ts` (new), `visitorLanguages.ts`,
  `replyEstimate.ts` (comment); `server/routes/`: `widgetSettings.ts`, `widget.ts`, `adminVisitorLanguages.ts`,
  `adminWidgetBooking.ts` (new), `admin.ts`, `adminManagement.ts`, `callCenter.ts`, `ai-agent/assistant.ts`;
  `adminWidgetCatalog.ts` (the catalog's topics take no department)
- `scripts/plan-home-cards.mts`, `src/test/widget/fixtures/demoPlans.json`
- Tests: `adminVisitorLanguages`, `visitorLanguageConfig`, `visitorLanguages`, `configBaseline`,
  `templateCatalogConfig`, `configSnapshot`, `widgetSettingsAppearanceRoute`, `availability*`,
  `customerAvailability` (`src/test/widget/`); `src/test/admin/widgetCatalogRoute`; `callVisitorLanguages`,
  `callWidgetVisitorLanguages` (`src/test/callWidget/`); new `adminWidgetBooking`, `bookingConfig`,
  `languageListInputs`, `src/test/plans/planHomeCardsScript`, `src/test/integration/planHomeCards.pg`

**layout-and-quality**
- `public/widget/*.css`, `public/call-widget/*.css`
- every file of `e2e/`, `playwright.config.ts`, `.github/workflows/ci.yml` and the new workflow,
  `docs/call-widget-handoff/IMPLEMENTATION_NOTES.md`
- `src/test/widget/`: `templateSheets`, `templateRules` (new rules, no budget touched); the `fit` part of
  `visitorLanguageReview.json`, last of all

**panel**
- `src/pages/app/WidgetPage.tsx`, `src/components/app/widget/*`,
  `src/hooks/{useWidgetSettingsDraft,useVisitorLanguages}.ts`, a new `src/hooks/useAdminWidgetBooking.ts`
- `src/components/admin/widget/*` (new `BrandBookingSection.tsx`, after `VisitorLanguagesSection` in the
  "templates" tab), `src/pages/admin/`: `WidgetSettingsPage.tsx`, `BrandingPage.tsx`, `CallCenterPage.tsx`;
  `src/pages/app/call-center/SettingsPage.tsx`
- `src/i18n/`: `widgetHome.ts`, `visitorLanguages.ts`, `widgetCatalog.ts`, `locales/{en,fa,tr}.ts`
  (`replyTimeDefault` only)
- Tests: `src/test/admin/*` but `widgetCatalogRoute`; `src/test/calls/callCenterSettingsDesign`;
  `src/test/widget/`: `preview*`, `widgetPage*`, `templateChoiceUi`, `smartPreview`;
  `src/test/plans/homeCardsPlanKey`

### What each lane may rely on before the others land

- Panel: the shapes of §4.1, §4.2, §6.2 as mocks. "Book a time" shows "Opens <host>", or "No booking link:
  starts a chat with <department>"; the field "Booking link" stands beside the topics, once, and is offered
  while a topic uses it; the platform's own workspace also reads "The brand's link is used" while its own field
  is empty. Super Admin: the brand's link with the note that customers' widgets never get it. Every new error
  code has a text in en, fa, tr.
- Words: `config.templateOptions.topics[].departmentId`, `config.templateOptions.homeTopics`,
  `config.availability.unknown`.
- Layout: `data-avail` on the panel; the packs arrive once, then the full matrix.

Order at the end: packs → review script → CSS → full matrix → `--fit` → budgets → WebKitGTK → the lead's
complete suite on a still tree.

## 13. Rollout (written down, not executed)

1. Apply 449c by hand on WebYar before the merge; RESPOK's migrator applies it.
2. After the deploy nothing is on. Per brand, in Super Admin → Widget settings → Widget templates: the booking
   link; the languages (Preview, look, Published).
3. Per plan, after the owner names them: "Quick Topics in the Widget", "Book a Time", "Widget in Several Languages" and home cards in the plan
   editor (Plans → the plan → New widget and chat features). For home cards alone also `scripts/plan-home-cards.mts`
   (dry run, read it, then `--apply`).
4. Back: redeploy the older build. Topics stay (§4.1), preview languages turn off at its next save of the list,
   the links wait unused.

## 14. As built (2026-12-26): where it differs from the contract

- **No speed at all in the built-in words**, not only in the two retired keys: `core.intro`,
  `core.wyPrecontactDesc`, `call.queue_wait_announce` and, in some packs, `call.you_are_next` and
  `call.queue_next_short` were reworded too. No native speaker has read those. "As soon as we are back" stays: it
  names no time. The exemptions and their reasons are in `noUnmeasuredPromise.test.ts`.
- The return time carries the weekday past today and the date past six days; Persian in Tehran time, other
  languages in the visitor's own zone.
- **The server's own sentences too** (§3.5), found in review: `noUnmeasuredPromise.test.ts` reads them and the
  panel's placeholders in en, fa and tr. The AI's "we might sort it out faster right here" (it asks for the topic
  before a hand-over) says nothing of the team's answer and stays. Text the AI model writes is not checked.
- `homeTopics` and a topic's department are a workspace's only: the Super Admin's catalog drops both on a save.
- A published language can always go back to preview, whatever its checks say.
- **AI assistant languages:** its page used to send back a stored code the server now refuses (an old `ar`), and
  the whole save failed. It drops such a code with the owner's next change of the list; a language of the panel
  that the platform does not offer now is kept.
- t1's search hint while the team is away was longer than its field in English and most packs and was cut. Since P8 it
  says less there ("Find an answer in Help", not the handoff's "Your answer may be in our help") and fits at 320 px in all twenty.
  Every English t1 and t1-intl widget shows it, whatever is switched on: `ROLLOUT.md` §9 lists it for the owner.
- Below 360 px the default template's header line may take two lines, clear of the close button; t2's help
  subtitle may take two when narrow. Both also in en, fa and tr.
- A topic's row in the panel takes two lines on a phone: at 320 px its label field was 27 px wide.
- `e2e/widgetChatThread.spec.ts` ("actions show only on the line tapped") failed for t2 on the pinned Chromium
  153 before this phase too: the hover of a tap went back to the page's own mouse while the actions faded in. The
  test switches that fade off; the widget is unchanged. Not looked at on a real phone.

| Proof | Where |
|---|---|
| Reply line in every state, booking, t1's topics, presence within a minute: both brands, six templates, 320, 390 and 1440 px | `e2e/widgetHonestAnswers.spec.ts` (hermetic, about 70 s) |
| The same on a real server and database; the brand's link never in a customer's answers; both panels | `e2e/widgetFirstImpression.spec.ts`, `e2e/widgetLanguagesFullStack.spec.ts` |
| The team not read, a cleared reply line, the AI's greeting before a booking topic, a pasted long address | `availabilityUnreadConfig`, `availabilityBusinessHoursOff`, `presentation-t2`, `bookingCore`, `widgetPageFirstImpression`, `brandBookingSection`, `homeCardsEditor` (`src/test`) |
| Every language at every width | `WIDGET_MATRIX=full`, `shared/visitorLanguageReview.json` |
| WebKitGTK (not Safari) | `WIDGET_WEBKIT=1`, `e2e/webkitWidgets.spec.ts` |

The live preview makes its frame only once the language's file is here: a frame
that started empty and was filled a few milliseconds later stayed blank in
Chromium (found by the full-stack spec, `previewRealWords.test.tsx` guards it).

Left as it is: the live preview does not draw the small "opens a page" arrow on a topic; "See it" shows the
floating panel in a phone's width, not the full-screen phone layout, and has no call widget.
