# P3B: guided conversation flows (contract)

Brief P3, items 1 to 3: a workspace writes a step-by-step path (choices, cards, links, forms, departments) that leads a
visitor to an answer or to the team. Item 4's forms are P3A; item 5 was withdrawn (`OWNER_DECISIONS.md`, 12) and
nothing here asks for or records a consent.

Off by default: the plan key `visitor_flows` (on no plan), a published flow, and something that starts it. Without them
`/config` has the bytes it had and the widget asks for nothing more. Starter chips, Q&A and smart rules are as they were.

**Built in the foundation (done, tested):** §2, §3, §4.1, the plan key with its texts, the entry-point marks, the
translation kind, the words in 20 languages, module registration and budgets, and a first `runtime-flow.js`/`.css`.
Lanes build §4.2 to §7. Where this document and the types in `shared/widgetFlows.ts` differ, the types win.

## 1. Requirements

| Brief | How it is met |
|---|---|
| 1: versioned, typed flow | `FlowDocument` (v 1); each publish is an append-only row of `widget_flow_revisions` |
| 1: accessible editor; draft, validation, preview, publish, pause, duplicate, restore | §7; a list of steps with "goes to" selects, no canvas; preview by the shipped module without a request |
| 1: simple chips usable without it | nothing of them moves; a flow is one more thing a topic, a home card or a smart rule may do |
| 1: current flows stay on their revision | a run names its revision and finishes on it (§4.4) |
| 2: quick replies, persistent buttons | step `choices`, `style: quick` or `buttons` |
| 2: cards browsed sideways, 10 x 3 | step `cards`; native horizontal scroll, previous/next buttons (§5.4) |
| 2: approved links, FAQ articles | actions `open_url` (https), `open_article` (published). The widget opens them; neither moves the run nor reaches the server |
| 2: messages, forms, optional uploads | steps `message`, `form` (a P3A form of placement `chat`, its file included). A ticket form is P5's |
| 2: department, handoff, AI when permitted, clear finish | steps `department`, `handoff`, `ai`, `finish` |
| 2: at least 11 choices, long lists collapsed | up to 20; six shown, then "Show all" |
| 2: always type or leave | the composer stays; a typed message ends the run and goes where it always went, with the summary before it |
| 2: Back, restart, a human route, no loops | Back while an answer can be taken back (never past a sent form), restart once something was answered, a person at every step while somebody is there, and after the end too (§12); `validateFlow`: `auto_cycle`, `no_way_out`; 60 answers, then the team |
| 3: allowlisted actions, validated graph and parameters | `FLOW_ACTIONS`; `cleanFlowDocument` at each save and read, `validateFlow` at publish, `applyFlowAct` at each act |
| 3: invalid references, unsafe URLs, cycles, depth | `target_missing`, `url_invalid`, `auto_cycle`, `too_deep` (25), 60 steps, 64,000 B |
| 3: bound to visitor, thread, revision, node | signed visitor + workspace + run + `step` + `node`; the thread once it exists |
| 3: stale ignored gracefully, no double transition | 409 with the current state, repainted; `widget_flow_advance` under a row lock with action ids |
| 3: typed metadata, readable fallback | one row `metadata.kind = 'flow_summary'`, whose body is the path as text: an older client, a native app and a mail read it |
| 3: never code, webhooks, free commands | no such action exists; a visitor sends ids only |
| Prove: Returns, wrong size, order reference, request support | `e2e/flowsFullStack.spec.ts`, both editions, six templates |
| Prove: Technical support, department, offline ticket | the same spec; ends in the existing leave-a-message form with the department chosen |
| Prove: back, keyboard only, missing contact | the same spec; contact is asked by the existing pre-chat and leave-a-message forms |
| Prove: invalid graph, duplicate step, stale revision | `widgetFlows.test.ts`, `widgetFlowsRoutes.pg.test.ts`, the same spec |
| Prove: Persian date, interrupted upload | P3A's module draws the form step; one case inside a flow in the spec |
| Prove: consent | withdrawn |

## 2. Data

Migration `database/migrations/462b_widget_flows.sql` (needs 169, 331, 413, 461d; not 462). Server only, RLS on.

| Table | Rows |
|---|---|
| `widget_flows` | name, `status` draft/live/paused, `draft`, `draft_version` (raised by every save of the draft or the name), `live_revision` |
| `widget_flow_revisions` | (`flow_id`, `revision`), `document`; a trigger refuses any change and any delete while the flow exists |
| `widget_flow_runs` | visitor, flow, revision, `start_id`, `language`, `status` active/ended, `outcome`, `step` (count), `node`, `path`, `department_id`, `actions` (last 50 ids), `settled_step`, `conversation_id`, `summary_message_id`, `earlier` (the answers of rounds before a restart that led to a sent form) |

At most one active run per workspace and visitor (partial unique index). Functions, `service_role` only, all return
`{ result, run? }`:

- `widget_flow_publish(ws, flow, expected_version, actor)`: `published {revision}`, `conflict`, `not_found`. A draft equal
  to the live revision makes no new one; it also resumes a paused flow.
- `widget_flow_start(ws, visitor, flow, revision, start_id, language, node, path, status, outcome, department, idle_hours)`:
  `started`, `duplicate` (same `start_id`), `resumed` (same flow, touched within 24 h, its conversation not closed), `gone`. Another flow's active run
  ends as `replaced`.
- `widget_flow_advance(ws, visitor, run, action, expected_step, expected_node, node, path, status, outcome, department, earlier)`:
  `advanced`, `duplicate`, `stale`, `ended`, `not_found`. A run that ended `finished` may still go on to a person. `expected_step` null = wherever it stands; null `node` or `path` = kept.

`outcome`: `finished`, `human`, `offline` (the run stays active while the leave-a-message form is open), `ai`, `message`,
`replaced`. `settled_step` is the server's mark that the conversation, rows and hand-over of moves up to it are written.

Retention: `widget_flow_runs`, 180 days after the last step, seeded **disabled**. Purge lists: flows and revisions
settings, runs operational. Before 462b: no flow is offered, visitor routes answer 404, panel saves 409.

`462c_qna_question_starts_a_flow.sql` adds `ai_agent_qna.flow_id` (a mark, no foreign key; no data): the flow a suggested
question of the AI's Q&A starts. Before it a save that names one answers 409 `flows_migration_required`.

## 3. Shared modules (done)

- `shared/widgetFlows.ts`: `FlowDocument`, `FlowStep`, `FlowAction`, `FLOW_LIMITS`; `cleanFlowDocument` (a draft: every
  shape and size held, words and targets may be missing), `readFlowDocument`, `validateFlow(doc, refs)`; `FlowWorld`,
  `flowStart`, `applyFlowAct`, `canGoBack`, `flowDepartment`, `readFlowPath`; `FlowState`, `FlowBlock`, `flowBlocks`;
  `flowAnswerLines`, `flowLastAnswer`, `flowSummaryBody`; `flowImageKeys`, `flowFormIds`, `flowArticleSlugs`; `flowStepItemId`.
- `shared/widgetFlowWords.ts`: `FLOW_WORDS` en/fa/tr; the 17 packs have section `flow` (machine).
- `shared/visitorWidgetPlanKeys.ts`: `VISITOR_FLOWS_KEY`; `TemplateOptionsPlan.flows`.
- Marks: a topic `{ kind: 'link', flowId }` (a build from before reads a link without a page: the way to the team),
  `HomeContactCard.flow_id`, smart action `start_flow` with `presentation_config.flow_id`.

What cannot be asked now leads to the team: a form that is off, out of the plan or asks nothing; an AI step while the AI
does not answer. A department step with one open department takes it, with none passes on. Both are decided per visitor,
not at publish. A run's department is the hand-off step's, else the last chosen.

`FlowWorld` on the server: `departments` = `resolveWidgetVisibleDepartments(config, ws, 'chat')`, cut to the step's list
when it has one; `formAsks` = `advanced_forms` in the plan and `publicForm` of that chat form has fields;
`aiAnswers` = `platformAiVerdict` says yes **and** the run has no conversation (once a form was sent, a person has it).

## 4. Server

### 4.1 `/config` (done)

With the plan, `chat_enabled` and at least one live flow:

```ts
flows?: { ids: string[]; words: Record<FlowWordKey, string>; styleUrl: string | null }   // publicFlowsConfig
modules.flow?: string | null
templateOptions.topics[].flowId?   homeCards[].flowId? (type contact)   smart.rules[].presentation_config: { action: 'start_flow', flow_id }
```

A suggested question carries its own `flow_id` in `GET /ai-agent/qna-suggestions`, only while that flow is live and in the plan.

An entry point whose flow cannot be started: a topic becomes its fallback label and starts a chat, a card starts a chat,
a rule becomes `open_chat`. Each entry point still needs its own switch. A failed read starts none and marks the snapshot
degraded. No step is ever in `/config`.

### 4.2 Panel: `/api/widget-flows` (`server/routes/widgetFlows.ts`, mounted beside `/api/widget-forms`)

Owner and admin (`authorizeWorkspaceAccess(…, { manage: true })`), except `/runs` (any member who can open the
conversation or contact). Every write: `recordAudit('widget_flow.<verb>')`; a write that changes what visitors get
(publish, pause, resume, delete) also `publishCacheInvalidation(['widget:' + ws])`.

```ts
interface FlowSummary { id; name; status: 'draft'|'live'|'paused'; steps: number; draft_version; live_revision: number|null; changed: boolean; updated_at }
interface FlowDetail extends FlowSummary { draft: FlowDocument; images: Record<string /* key */, string /* url */>; validation: FlowValidation }
```

`changed`: the draft differs from the live revision.

| Route | Body → answer |
|---|---|
| `GET /:ws` | `{ available, planned, limit: 20, flows: FlowSummary[] }`; `available: false` before 462b |
| `POST /:ws` | `{ name, draft? }` → 201 `{ flow: FlowDetail }` |
| `GET /:ws/:id` | `{ flow }` |
| `PUT /:ws/:id` | `{ expected_version, name?, draft? }` → `{ flow }` |
| `DELETE /:ws/:id` | 204; pictures no revision or draft of another flow names are deleted after |
| `POST /:ws/:id/publish` | `{ expected_version }` → `{ flow }` |
| `POST /:ws/:id/pause`, `/resume` | `{}` → `{ flow }`; resume runs `validateFlow` on the live revision first |
| `POST /:ws/:id/duplicate` | `{ name }` → 201 `{ flow }`, a draft; step ids are kept (paths and translations are per flow) |
| `GET /:ws/:id/revisions` | `{ revisions: [{ revision, created_at, by: string|null, steps, live }] }`, newest 50 |
| `POST /:ws/:id/restore` | `{ revision, expected_version }` → `{ flow }`: that document becomes the **draft**; nothing goes live |
| `POST /:ws/:id/images` | multipart as the home cards' upload, 2 MB, PNG/JPEG/WebP → 201 `{ key, url }` |
| `GET /:ws/runs?conversation_id=` or `?contact_id=` | `{ runs: FlowRunView[] }`, newest 20 |

```ts
interface FlowRunView { id; conversation_id: string|null; flow_name: string; revision: number; status; outcome; lines: FlowAnswerLine[]; updated_at }
```

`lines` are the workspace's original words. A picture is stored as `workspace/<ws>/widget/flow/<uuid>-<name>`
(`widgetAssetKey` gets category `flow`); a save naming a key that is not in storage answers `image_deleted`.
A picture dropped from the draft is deleted only when no revision names it.

| Status | `error` |
|---|---|
| 400 | `invalid_request`; `flow_invalid { problem, step?, at? }` (`FlowDocumentProblem`, `image_deleted`) |
| 403 | `plan_upgrade_required { denied: ['visitor_flows'] }` on create, save, publish, resume, duplicate, restore, image. Reading, pause and delete are always allowed |
| 404 | `flow_not_found`, `revision_not_found` |
| 409 | `flow_conflict { flow: FlowDetail }` (another editor saved); `flow_limit`; `flows_migration_required` |
| 422 | `flow_not_publishable { problems, warnings }` |
| 503 | `entitlements_unavailable` |

`FlowReferences` for `validateFlow`: forms of placement `chat`; articles published and visible in the widget (the same
query as the home cards'); departments a visitor may be offered, whoever is online; `ai`: `out` without the module,
`off` when the AI is switched off.

**Entry points.** Saves of topics and home cards already refuse a new or changed flow without the plan (done).
`workspaceSmartRules.ts` does the same for `start_flow` (`denied: ['visitor_flows']`; an unchanged rule may be sent back),
and publishing a rule whose flow is not of this workspace is `flow_not_found`. Naming a paused flow is allowed: §4.1
makes it a way to the team meanwhile.

### 4.3 Visitor: `/api/widget/flows` (`server/routes/widgetVisitorFlows.ts`, a sub-router beside `/forms`)

The same chain as the other visitor routes: widget token, allowed origin, signed visitor (401 `visitor_unknown`), rate
limit group `flow` (60 a minute, starts 10 a minute). A sent form and a hand-over also take one from the visitor's
messages (`message`, 15 a minute), as they write to the team: over it, 429 with `Retry-After`. Every answer with a state is `{ state: FlowState }`.

| Route | Body |
|---|---|
| `POST /start` | `{ flow_id, start_id: uuid, locale }` |
| `POST /runs/:id/act` | `{ action_id: uuid, step: number, node: string, conversation_id: uuid|null, locale } & Act` |
| `GET /current?locale=` | the active run, or the one that ended in the last 10 minutes; `{ state: null }` without one |

```ts
type Act = { do: 'choose'; choice } | { do: 'department'; department_id } | { do: 'back' | 'restart' | 'human' }
  | { do: 'form'; client_submission_id; revision; answers; asked; sentences }   // P3A's submission body without form_id
```

| Status | `error` | The widget |
|---|---|---|
| 400 | `invalid_request`; a form error as P3A's (`{ error, field, form: true }`) | marks the field, keeps the answers |
| 403 | the chat's own gates, as `/message` | the message Core has for it |
| 404 | `flow_not_found`: not live, not in the plan, before 462b, another visitor's | `words.gone`, the composer |
| 409 | `flow_stale { state }`; `form_changed { form }` | repaints with `words.moved`; the form again |
| 410 | `flow_ended { state }` | `words.gone`, the composer and a button `words.human` |
| 503 | `entitlements_unavailable` | `words.failed`, the press may be repeated |

An act the current step does not offer (`applyFlowAct` null) is 409 `flow_stale`: the client is behind, whatever the reason.

### 4.4 One act

1. Read the run (visitor, workspace) and its revision. `action_id` known: finish what is not settled (step 5), answer the
   state. `step`/`node` differ: 409.
2. Flow paused or deleted, or plan gone: end the run (`replaced`), 410. A **newer revision** changes nothing. `human` is
   still honoured here: it is the clean way out.
3. `applyFlowAct`. For `form`, first `checkAnswers` (a refusal moves nothing), then open the conversation, write the summary,
   `keepSubmission` (idempotent by `client_submission_id`), and only then step 4 with the submission's row id. If two tabs
   send at once, both answers are kept and one moves (P3A-3: nothing the visitor sent is thrown away).
4. `leads: 'human'`: §4.5 decides `human` (ended) or `offline` (active). `finished`: ended. Then `widget_flow_advance`; its
   `duplicate` and `stale` are answered with the run it returns.
5. Settle, idempotently, and set `settled_step = step` last. A crash between is finished by the retry or by `/current`.

No act but these touches a conversation: choosing, going back and reading cost no quota, push nothing, start no AI.

### 4.5 The conversation

`server/services/widget/openConversation.ts` (new): what `/message` does today to find or open one, moved out and used by
both, with every gate it has (origin, plan `chat`, block list, monthly quota, pre-chat). It calls `ensure_active_conversation`
with `p_match_thread_key: 'flow:<run>'`, and so does a `/message` that brings the run along, so that a press and a message at
once are one conversation; the `conversation_id` on screen is used while it is this visitor's and live.

- **Summary row**, once per run: `sender_type 'bot'`, `client_message_id 'flow:<run>'`, `metadata { kind: 'flow_summary', v: 1,
  run_id }`, body `flowSummaryBody(words.summary, lines)` in the run's language. No push, no unread, no AI. When the run goes
  on, its body is rewritten in place; the panel reads the live path from `/runs`. Without an answer (`lines` empty) there is none.
  `clientMessageMetadata.ts` strips the kind from what clients send.
- **Hand-over with somebody there**: availability `online` and quota not full. Summary, then the visitor's row (what they
  picked last, `flowLastAnswer`, else `words.human`), delivered by `deliverVisitorMessage` with AI off, then
  `markNeedsHuman(reason: 'human_request')`. `department_id` goes in the row's metadata, which existing routing reads; routing
  and roles are untouched.
- **Nobody there, or the quota is full**: no conversation. Outcome `offline`, state `department_id`; Core opens the existing
  leave-a-message form. `POST /offline-messages` takes `flow_run?: uuid`: the capture's conversation gets the summary before
  the message, and the run ends, still `offline`. Its own checks (required contact, honeypot, over-quota tag) are as they are.
- **A form step**: the submission is a message the team has at once (`markNeedsHuman`, no AI); the flow goes on.
- **A typed message**: `/message` takes `flow_run?: uuid`. A run of this visitor without a conversation, or with this one: summary,
  then the message; the run ends as `ai` when it stood on an AI step, else `message`. Anything else in `flow_run` is ignored,
  never an error. On an AI step the AI answers under today's rules; its history has the summary.

### 4.6 Privacy

`readSubjectFlowRuns` in `subject.ts` (by contact's conversations and visitor ids); exporter `flow_runs.json` (flow name,
revision, lines, outcome, times); the anonymizer deletes the runs, as 4c-2 does submissions. A run holds ids, a department's
name and a submission's id; what was typed is in the message or the submission. A visitor id never leaves the server.

## 5. Widget

### 5.1 Module (first version done; the lane finishes it)

`public/widget/runtime-flow.js`: `window.__gs_mod_flow = { v: 1, create(options) → { node, set, focus, destroy } }`, documented at the
top of the file. No network, no storage, no template name. Budgets 7,000 and 2,000 B gzip.

Hooks: `.gs-flow`, `[data-flow-step]`, `[data-flow-current]`, `[data-flow-choice="<id>"]`, `[data-flow-do="back|restart|human"]`,
`[data-gs-form="flow"]`. Looks: the template's own properties, read once at the top of `runtime-flow.css`.

### 5.2 Core (`runtime.js`): the host only

- `flows.start(id, source)`: guards `config.flows.ids`, opens the chat, runs pre-chat first when it is required "always", then
  `ModuleLoader.loadFor(ctx, 'flow', 'runtime-flow.js', cb)` and `POST /start` at once. Module or start failed (8 s): `words.failed`
  and the ordinary chat; never an empty panel.
- Called from `ctx.openTopic` (topic `flowId`), the home card action (`runtime-home.js`, contact card `flowId`), and
  `src/lib/widget/smartClient.js` `runAction` (`start_flow`; unknown to an older runtime, which opens the chat).
- Host element `<div data-gs-flow>`, the same node put back after each repaint, at the end of the thread (above its rows when a form
  was already sent, so that the newest row stays last). It comes before the offline branch and the department gate; the composer stays.
- `sessionStorage gs:flow:<ws>` = `{ run, v: 1 }`: `/current` is asked only when it is there. Removed when the run ended. No answer
  of the visitor is stored.
- One act at a time: `busy` until the answer; one `action_id` per press, reused by its retries (1 s, 3 s, then `words.failed`).
- `state.conversation_id` first seen: the thread is loaded as after a sent message; rows are deduplicated by id.
- `outcome: 'offline'`: `renderContactFallback` with `department_id` preselected and `flow_run` sent. `human`: the thread, `words.handed`.
- Another customer signs in, logout, or "new conversation": the host goes; the server knows the run by its visitor.
- Pre-chat timing `after_handoff` is asked where a hand-over asks it today.

### 5.3 Form step

`onForm(host, block)`: Core mounts `runtime-form.js` through `forms.place()` with `block.form`, words from `config.forms.words`
(an enabled chat form always brings them), draft, upload and errors as P3A; its answers go to `/act`, not `/forms`.

### 5.4 Accessibility and layout

A region named `words.region`; the current step takes the focus after an act made from inside it, never when the visitor is
typing. `notice` is `role=status`. Buttons and links are native; 44 px. "Show all" has `aria-expanded` and moves the focus to the
first new choice. Cards: a list that scrolls with touch, wheel and arrow keys, previous/next buttons (`words.previous`, `words.next`,
disabled at the ends) when it overflows, right to left in RTL; `scroll-behavior` smooth only without `prefers-reduced-motion`
(guard `matchMedia`). Fits 320 px. A card without a picture is a card, never an initial.

## 6. Words and languages

- **Platform**: `flows.words`, all of a pack's or English. After the last change of words or CSS the review file is stale: the fixer
  runs the matrix once at the end and `scripts/visitor-language-review.mjs --fit`, then `--check`.
- **Workspace**: kind `widget_flow` (needs `visitor_flows` and `content_translation`), item `<flow>.<step>`, fields `text`, `c.<choice>`,
  `t.`/`b.`/`a.<card>`. Listed from the draft; read for a visitor with `publishedItemTexts` against the text of the run's revision; an
  outdated one falls back to the original, text by text.
- **Panel**: new `src/i18n/widgetFlows.ts` (en, fa, tr), key `widgetFlows`, wired as `widgetForms.ts`. One line per key of
  `FLOW_DOCUMENT_PROBLEMS`, `FLOW_PUBLISH_PROBLEMS`, `FLOW_WARNINGS` and `image_deleted`; a test holds the lists together.

## 7. Panel

`src/features/widgetFlows/`, a tab `flows` of Widget settings ("Guided flows" / «گفتگوی مرحله‌ای» / "Adım adım akışlar"), after the starter and
Q&A part. Owner and admin.

- **List**: name, state, "changes not published", actions edit, pause/resume, duplicate, delete (confirmed). Empty state: start from
  scratch, or from "Returns" or "Technical support" (drafts in the panel's language, built in code).
- **Editor**: steps as cards in an ordered list; type, text, choices/cards, and a labelled "goes to" select naming steps by number
  and first words, plus "New step", "The team", "Start again". Move up/down buttons, no drag needed. The first step is a select.
  Ids by `newFormId`. Leaving with unsaved changes asks. Everything by keyboard.
- **Save** with `expected_version`; 409 offers "Load the other version" or "Keep mine" (saves over the new version number).
- **Validation** runs in the browser by `validateFlow` with loaded references, the server decides; each problem is a button that
  opens and focuses its step and field.
- **Preview**: `runtime-flow.js` in the preview frame of `ModulePreview.tsx`, driven by `flowStart`/`applyFlowAct`/`flowBlocks` in the
  browser with a world of the workspace's departments; phone and desktop width, language, restart. It writes and requests nothing.
- **Versions**: number, time, who; "Restore into the draft".
- **Entry points**: topic action "Starts a guided flow" (`TemplateOptionsFields`), a flow select on the contact card
  (`HomeCardsEditor`), the action's select in `SmartRuleEditor`. The options exist in the types and texts and are filtered out of the two
  selects until this lane adds the flow select. Each names a paused flow as paused. The editor lists where a flow is started.
- **Locked**: `LockedWidgetFeatures` and `PlanReadOnlySection`, as the other twelve; pause and delete stay.
- **Inbox and contact**: `FlowSummaryCard` for a `flow_summary` row (falls back to its body) and "Guided flow" beside form answers, from
  `/runs`. Mobile layouts and native apps show the body.

## 8. Failure and downgrade

| Case | What happens |
|---|---|
| 462b missing | no flow offered; panel says it is being set up; no 500 |
| plan taken away | entry points lead to the team at the next load; a run ends at its next act; everything is kept |
| plan unreadable | 503 on writes and acts; `/config` offers none; nothing is ended |
| flow paused | as the plan, for that flow |
| form, article, department or AI gone after publish | the step leads to the team; the article's button is left out; the editor shows the problem |
| picture gone | the card without it |
| old runtime, new server | no `flows.start`: the chat opens. New runtime, old server: no `config.flows` |

## 9. File ownership

Shared files are marked with the part a lane may touch; re-read before each edit. The foundation's files are changed only to
repair a bug, and the answer says so: `shared/widgetFlows.ts`, `shared/widgetFlowWords.ts`, `462b_widget_flows.sql`, `types.ts`,
`shared/visitorWidgetPlanKeys.ts`, `shared/{chatTemplateCatalog,widgetHomeCards,contentTranslation,visitorLanguagePack}.ts`,
`src/lib/widget/{smartRules,smartEngine}.ts`, `server/services/widget/flows/{store,publicFlows}.ts`, `configSnapshot.ts`,
`contentTranslation/kinds/widgetFlows.ts`, `src/test/widget/{widgetFlows,flowsConfig}.test.ts`, `widgetFlows462b.pg.test.ts`.

**Server**: new `server/routes/{widgetFlows,widgetVisitorFlows}.ts`, `server/services/widget/openConversation.ts`,
`server/services/widget/flows/{world,runs,settle,references,images,views}.ts`; in `server/index.ts` the mount; `server/routes/widget.ts` (sub-router,
`flow_run` on two routes, extraction of the opening); `server/routes/workspaceSmartRules.ts`; `server/services/widget/{visitorMessage,clientMessageMetadata}.ts`;
`server/services/storage/keys.ts`; `server/services/privacy/{subject,exporter,anonymizer}.ts`; the widget rate-limit table. Tests:
`src/test/integration/widgetFlowsRoutes.pg.test.ts`, `src/test/privacy/*` for runs, `src/test/widget/flowsVisitorRoutes.test.ts`, storage key tests.

**Widget**: `public/widget/{runtime-flow.js,runtime-flow.css,runtime.js,runtime-home.js}` (no renderer), `src/lib/widget/smartClient.js`
(then `node scripts/build-smart-engine.mjs` for the generated `smart-engine.js`), `src/test/widget/flows/*` (jsdom, the shipped
renderers of six templates, through `coreFeaturesHarness.ts`, which loads the module already), `e2e/harness/languageWidget.ts`,
`e2e/{widgetLanguages,flowsFullStack}.spec.ts`, `.github/workflows/ci.yml` (the full-stack line), the packs' `flow` words if the matrix asks for shorter ones.

**Panel**: `src/features/widgetFlows/**`, `src/hooks/useWidgetFlows.ts`, `src/i18n/widgetFlows.ts` and its wiring, `src/pages/app/WidgetPage.tsx` (the tab),
`src/components/app/widget/{TemplateOptionsFields,HomeCardsEditor,LockedWidgetFeatures}.tsx`, `src/components/app/widget/{topicDraft,homeCardsDraft}.ts`,
`src/components/app/widget/smart/SmartRuleEditor.tsx`, the Inbox and contact panel where form answers stand, `src/test/panel/widgetFlows/*`,
`e2e/planSwitchesFullStack.spec.ts`. The Super Admin switch and its texts are done; the lane checks them on the screen.

Contract between lanes: §4.2 for server and panel, §4.3 and `FlowState` for server and widget, the header of `runtime-flow.js` for
widget and panel. The API of the module may grow by optional keys only.

## 10. Proof

`E2E_FULL_STACK=1 E2E_PG_SUPERUSER_DSN=… PLAYWRIGHT_CHROMIUM_PATH=… npx playwright test e2e/flowsFullStack.spec.ts`: real API, database, panel and widget.

1. Both brief flows in both editions and six templates: rows in the thread, one summary, the department, the offline capture.
2. Browsing ten steps writes no conversation, message, notification or quota.
3. Two taps at once, a retry after a lost answer, a second tab: one move, one summary, one visitor row.
4. Published while a visitor is inside: they finish the old revision; paused: `words.gone` and the human route.
5. Keyboard only, from the topic to the hand-over; back; restart; "Show all" of 12; a card's third action.
6. Missing contact in the leave-a-message form; typed text in the middle of a flow; reload in the middle.
7. The plan key off and on; another workspace's run, flow, picture and submission refused.
8. A translated flow; its original edited: the original in that place.

Also run `src/test/{widget,callWidget,storage,plans,privacy,database,ci}`, with no "Unhandled Errors".

**Rollout.** WebYar: dry-run 462b in `BEGIN … ROLLBACK`, apply by hand, then merge; RESPOK's migrator on push. Nothing shows until a
plan has the key and a workspace publishes a flow and starts it from somewhere. **Way back**: the key off; older code reads none of it.

## 11. Decisions

| # | Decision | Why |
|---|---|---|
| P3B-1 | One summary row, rewritten, not one row per tap | the thread, quota and pushes are for conversations; the path is in the run |
| P3B-2 | Links and articles are never sent to the server | they move nothing; nothing about a click is recorded |
| P3B-3 | A form step hands the chat to the team at once | an answer a person must read must not wait for the end of a flow |
| P3B-4 | An AI step after a sent form is a warning in the editor and the team at run time | the conversation is a person's by then |
| P3B-5 | Back does not cross a sent form | it cannot be unsent; its own editing is P3A's |
| P3B-6 | The same flow within 24 hours is taken up again while its conversation is not closed; another one replaces it | one visitor, one place to stand |
| P3B-7 | Restore writes the draft | nothing changes for visitors without "Publish" |
| P3B-8 | Pause is not a revision | the run's document must stay what was published |
| P3B-9 | A flow has no trigger of its own | topics, home cards and smart rules start things already; nothing starts by itself |

## 12. As built (2026-12-26)

Where this differs from the text above:

- A picture is uploaded as JSON base64, as the home cards' are, not multipart. One that was uploaded and never saved stays in storage.
- A new flow is a row as soon as its kind is chosen: its pictures need its id.
- `clientMessageMetadata.ts` lives in `server/services/channels/`.
- With the month's chats used up and no chat of their own, a visitor's form and AI steps lead to the leave-a-message form.
  A form switched off in the middle leads to the team.
- `/runs?contact_id` finds a run through the contact's conversations: a run holds no contact. A run whose conversation is
  another contact's is left out of an export and an erasure.
- A 410 whose state ended otherwise than `replaced` (a second tab finished it) is repainted with `words.moved`, not `words.gone`.
- After the end the flow stays above the later messages, and its summary row is hidden for the visitor only.
- `conversation_id` is written just after an ended run is marked ended: a reader may find it null for a moment.
- After a hand-over the header may say the team is away although hours are open: it then says what the queue found
  (nobody connected), as for any other message (P2C).

After the review (13 findings, all real, all fixed; tests in `widgetFlowsRoutes.pg.test.ts`, `flowModule.test.ts`, `flows/coreFlows.test.ts`):

- **Nobody was there, now somebody is.** Pressing the topic or "Talk to a person" again hands the run over. A reload does not
  ask for anybody: it puts the visitor back on their step, with every way on. Over the leave-a-message form the button
  "Talk to a person" comes by itself when the widget learns that the team is there; the form and what was typed stay.
- **"Talk to a person" is an entry of the path** (`{ step, human: true }`), read by nobody and in no summary. Back takes it back
  alone, so the visitor stands on the step they were on. Back from the form that came for a typed message is local: the
  step and their words in the composer.
- **A closed conversation is not theirs any more.** Availability and the month's quota are asked again before a new one, and
  once more right before it is created; if the month filled up in between, the run becomes `offline`. The same topic then
  starts a new run, a reload shows none, and a message ends the old run with its summary in the new conversation. One
  closed for quiet within its grace is still theirs, as for any message.
- **Start again after a sent form** keeps what led to it: the one summary row and `/runs` have the earlier rounds first.
  Answers that led to nothing sent leave with the restart.
- **After the end** ("finish") the widget offers "Start again" (a new run) and "Talk to a person" (the same run, its summary kept),
  and the topics are back above the thread. The panel's preview does the same.
- **Focus.** A start moves it to the first step, unless the visitor is typing; an act moves it to the first step that is new, so
  a screen reader reads a message before the question after it. Each step is a `group` named by its text.
- **The summary row is no turn of the AI**: a contact's conversation is not "handled by AI" because of it, and in the thread
  it does not carry the AI's picture.

### Settings

| What | Where |
|---|---|
| The flows (write, preview, publish, pause, versions) | Panel → Widget → "Guided flows" («گفتگوی مرحله‌ای») |
| What starts one | the topics and the contact card of the same Widget page; Smart rules, action "Start a guided flow"; Knowledge Base → Q&A → a question → "Guided flow" (the question is sent where that flow cannot start) |
| The plan switch `visitor_flows` | Super Admin → Plans → the plan → "New widget and chat features" («امکانات جدید ویجت و گفتگو») |

There is no feature flag besides the plan key.

### Limits

- Push, owners' mail and storage bytes are stubs in the pg suite; a card's picture was uploaded only against a stand-in.
- An AI step was proven by routes and rules, not with an answering AI in a browser.
- The words of 17 languages are machine-made; the owner has them read.
- The widget learns that the team came back at its ordinary availability refresh (the panel opened, or once a minute), not at once.

**Way back** after 462b: turn the key off (runs end at their next act, everything is kept). The tables may stay; older code reads
none of them.
