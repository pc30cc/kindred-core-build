# P3A: interactive forms (contract)

Brief P3, item 4: a workspace adds its own fields after those of the pre-chat and leave-a-message forms, and an
operator can send a form into a chat; answers are stored as structured rows and, in a thread, also as readable text.
P3B (flows) builds on §4 and §5.

Item 5 of the brief, a consent question asked by the widget itself, was built here and taken out whole on the owner's
word of 2026-12-26 (`OWNER_DECISIONS.md`, 12). Nothing of it is in the tree or in migration 462. What existed before
stays as it was: `__gs('consent')`, GPC, `tracking_requires_consent` and the pre-chat privacy line. §4.8 is what was
corrected about that setting on the way.

Off by default: forms need the plan key `advanced_forms` (off on every plan) and a saved form. Without them `/config`
is unchanged (`configBaseline`, `formsConfig.test.ts`).

## 1. Requirements

| Brief | How it is met |
|---|---|
| pre-chat, offline and in-chat forms | `placement` `prechat`, `offline` (one each), `chat` (up to 20) |
| short/long text, email, phone, department, date, radio, dropdown, multi-select, checkbox, consent (the field type `agreement`), contact preference, attachments | the 13 `FORM_FIELD_TYPES`. An attachment only in `offline` and `chat`, one per form: before a chat there is no thread to hold a file (for the owner to decide, §9) |
| required / optional / hidden | `state`. A hidden field is never in `PublicForm`, so it cannot be required |
| validation on both sides | `readFormAnswers` (done) on the server; the module checks the same rules before a request |
| accessible errors | §5.3 |
| draft recovery | §5.4 |
| editing allowed answers | `editable` per field of a `chat` form, for 24 hours, §4.5 |
| localization | the workspace's words through P2D (`widget_form`); the platform's through §6 |
| save mapping | `saveTo`: name, email, phone, department (`formSaves`, done), §4.4 |
| operator visibility | the message in the thread, and `FormAnswersCard` in the Inbox, the contact panel and the contact's own page, on the phone's screens too, §7 |
| mandatory platform fields stay locked | name, email, phone and the privacy line of today's forms keep their settings, policy and checks (`shared/prechatPolicy.ts`); a workspace's form only comes after them |
| structured answers, explicit retention | `widget_form_submissions`; policy row, 730 days, **disabled**; no text promises automatic deletion |
| no passwords, card data, sensitive data | `sensitiveKind`: the editor and the API refuse a label or hint asking for a password, card data or a national id; a title, introduction or help text that names one is only warned about in the editor (it may say "never write yours") |
| marketing never pre-checked | an agreement starts empty; one to marketing cannot be required (`marketing_required`) |
| Prove it: missing contact, a box left empty, keyboard, Persian date, interrupted upload | §5, §8 |

The two example flows, back navigation, invalid graph, duplicate step and stale flow revision are P3B's. A stale
*form* revision is here (§4.3).

## 2. Data

Migration `462_widget_forms.sql`; `widgetForms462.pg.test.ts` (chain plus the file twice).

| Table | Holds | Purge list |
|---|---|---|
| `widget_forms` | placement, name, enabled, revision, `document` | settings |
| `widget_form_submissions` | answers with their labels; unique `(workspace, visitor, client_submission_id)`; `request_hash`, what the request said; `contact_id`, `conversation_id` cascade; `form_id`, `message_id` set null | operational |

- Deleting a form, field or option deletes its translations.
- RLS on, `service_role` only. Types in `types.ts`.
- Privacy: the export has `form_submissions.json`; erasure deletes a contact's and their visitor ids' submissions, also
  those without a contact; an anonymised conversation loses its submissions. Merging contacts moves them. Logs name ids
  and codes, never an answer.

**Before 462 is applied** (RESPOK deploys code first): forms read as none (`isFormsTableMissing`);
form routes answer 409 `forms_migration_required`.

## 3. Shared modules

| Module | For |
|---|---|
| `shared/widgetForms.ts` | types, `FORM_LIMITS`, `cleanFormDocument` (strict, for a save), `readFormDocument` (lenient, for a read), `publicForm`, `readFormAnswers`, `formSaves`, `storedFormAnswers`, `formAnswerText`, `formAnswersBody`, `sensitiveKind`, `newFormId` |
| `shared/widgetFormWords.ts` | `FORM_WORDS` (en, fa, tr) |
| `server/services/widget/forms/store.ts`, `forms/publicForms.ts` | reading forms; the config's part and `asPublicForm` |
| `server/services/widget/visitorWords.ts` | the platform's words in a visitor's language, whole or in English |

```ts
interface FormField { id; type; label; state: 'required'|'optional'|'hidden'; help?; placeholder?; options?: {id,label}[];
  saveTo?: 'name'|'email'|'phone'|'department'; range?: 'any'|'past'|'future'; purpose?: 'marketing'|'terms'; url?; editable? }
interface FormDocument { title: string; intro: string; fields: FormField[] }
interface PublicForm { id; revision; title; intro; fields: PublicFormField[] }   // no hidden field, no saveTo
interface FormAnswer { field; type; label; value: string|string[]|boolean; chosen?: string[]; purpose?; language?; url? }
```

Limits: 20 chat forms, 15 fields, 20 options, 200 / 2,000 characters for short / long text, 32,000 bytes a document.
Dates are ISO in storage and on the wire. `contact: true` on a public field marks details that are never kept in
the browser. `today` for `past`/`future` is the server's UTC date with a day's tolerance.

## 4. Forms on the server

### 4.1 `/config`

```ts
forms?: { words: Record<FormWordKey, string>; styleUrl: string; prechat?: PublicForm; offline?: PublicForm }
modules.form?: string
```

Absent without the plan or an enabled form. A chat form alone gives words, style and module. A department field is
asked with two departments or more; an attachment only with `attachments_enabled`. `prechat` is absent where the
plan has no pre-chat form. A language switch replaces `forms` with the rest of the config.

### 4.2 Panel: `/api/widget-forms`

`server/routes/widgetForms.ts`. Writes: owner and admin; reads: any member. A 403 `plan_upgrade_required` for
writes without the plan (turning a form off and deleting it are always allowed); 409 `forms_migration_required`.

| Route | Request | Answer |
|---|---|---|
| `GET /:ws` | | `{ available, forms: WidgetForm[] }` (`available` = the plan) |
| `POST /:ws` | `{ placement, name, enabled?, document }` | 201 `{ form }` |
| `PUT /:ws/:id` | `{ expected_revision, name?, enabled?, document? }` | `{ form }` |
| `DELETE /:ws/:id` | | `{ ok: true }` |
| `GET /:ws/submissions?conversation_id= \| contact_id=` | newest first, 50, `before=<created_at>` | `{ submissions: Submission[] }` |

Errors: 400 `{ error: 'form_invalid', problem: FormProblem, field?, at? }`; 409 `form_conflict { form }` when
`expected_revision` is not the stored one (compare-and-set in the UPDATE); 409 `form_exists` (second pre-chat or
offline form); 409 `form_limit`; 404 `form_not_found`. `revision` goes up only when `document` changes. Every write
goes to the audit log (ids and names, never answers) and invalidates `widget:<ws>`.

`GET …/submissions` applies the Inbox's own access: a member who may not open the conversation or contact gets 404.
`Submission = { id, form_id, form_name, placement, answers: FormAnswer[], language, revision, conversation_id,
message_id, attachment?: { id, file_name, status }, created_at, updated_at }`. No visitor id.

### 4.3 Visitor: `/api/widget/forms`

`server/routes/widgetVisitorForms.ts`, mounted **inside** `widgetRouter`, as identity is (token, origin and limits
come with it). The visitor is the signed cookie's (`readVisitorCookie`); no cookie: 401 `visitor_unknown`.

| Route | Rate | Request | Answer |
|---|---|---|---|
| `GET /:id?conversation_id=&locale=` | poll | | `{ form: PublicForm, submission: { id, revision, answers, editable } \| null }` |
| `POST /:id/submissions` | message | `SubmitBody & { conversation_id }` | `{ submission: { id, revision, answers, editable }, message_id }` |
| `PATCH /submissions/:id` | message | `{ client_edit_id, expected_revision, answers, locale }` | the same |

```ts
SubmitBody = { client_submission_id: uuid; revision: number; locale: string; answers: Record<fieldId, unknown>; asked?: fieldId[];
  sentences?: Record<fieldId, string> }
```

- **The chat must be open** (`server/services/widget/chatGate.ts`, shared with `/message` and `/offline-messages`): the
  widget or its chat switched off, or a plan without chat, answers 403 `Chat not enabled` on all three routes.
- **An id stands for one answer.** The row keeps a SHA-256 of what was sent (form, answers and, before a chat or in
  leave-a-message, what was typed beside them). The same again finishes and answers as before; anything else under
  that id is 409 `submission_changed`, nothing written. The widget takes a new id as soon as the words change, so
  a correction after a lost answer is a submission of its own.
- **`asked`** is the ids of the fields that were drawn. When the form asks others now at the same revision (files
  switched off, a second department), or a chosen department is gone, the answer is `form_changed` with the form as it is.
- **`sentences`** is each agreement's text as it was drawn. What is stored as agreed to is what was read: when a drawn
  agreement was not shown in exactly the words it has now (a translation was published meanwhile, which does not raise the
  revision), or a widget does not say what it showed, the answer is `form_changed` too, and nothing is written.

- A form is given only when a `form_request` of it is in that conversation, the visitor owns the conversation
  (`verifyConversationOwnership`), the form is enabled and the plan has forms. Otherwise 404 `form_not_found`.
  A plan that cannot be read is neither: 503 `{ error: 'entitlements_unavailable', retryable: true }`, nothing written.
- Order: the chat gate; the submission with this `client_submission_id`, if any (same answer, nothing written); ownership;
  `revision` (409 `{ error: 'form_changed', form }`); `readFormAnswers` (400 `{ error, field, form: true }`); the file;
  then the writes. An answer whose code is unknown to the client shows `field_invalid`.
- One submission per `form_request` message is not enforced: a form sent twice may be answered twice. The widget
  shows the newest submission of a form whose message is newer than its request.
- A closed conversation: 409 `conversation_closed`.
- The file: `answers[field]` is an attachment id made by today's upload routes. The server takes it only when
  `isVisitorsOwnUpload`, same workspace, status `uploaded`, not yet attached; else 400 `file_missing` (another visitor's id
  answers the same). The message carries it as `metadata.attachment_id`, and it becomes `attached` as for `/message`.

Writes: submission row, then the contact message (body `formAnswersBody` in the visitor's language, metadata
`{ kind: 'form_answers', v: 1, submission_id }`, `client_message_id` derived from the submission id), then
`message_id`. A failure between them is repaired by the retry: the submission exists, so only what is missing is
written. The message goes through the same steps as `/message` (reopen, routing, push, AI, language), from a shared
function, not a second copy. A visitor or operator client may not send `kind: form_request | form_answers` itself:
both are stripped by `sanitizeClientMessageMetadata` and its visitor twin.

### 4.4 Pre-chat and leave-a-message

Both existing POSTs take an optional `form: SubmitBody & { id }`. Everything is checked **before anything is
written**; the built-in fields keep their checks, codes and order, and come first.

- **When `form` is missing** the POST goes on as today and no submission is written: a page from before the form, an
  older widget or a module that did not load never locks a visitor out. So a required extra field is asked by the
  widget and checked by the server whenever the form is sent, but it is not a gate to the chat (as today's
  pre-chat form is not one for `/message`). A form changed since: 409 `{ error: 'form_changed', form }`; switched off
  or without the plan since: `form` is ignored and the rest goes on. A plan that cannot be read: 503, nothing written.
- **The workspace's fields alone** (name, email and phone all off) are a pre-chat form too: it is shown by today's timing,
  and routing waits for it as for the others (`chatRoutingPrechat.ts`). With one of them required there is no "No thanks".
- **Pre-chat**: the submission has `conversation_id` null; the visitor's first message in a new conversation links
  their unlinked `prechat` submissions of the last 24 hours. No message is written for it: answers show in the panel card.
- **Leave-a-message**: the submission is linked at once, and the message's body is the visitor's text, an empty line
  and the answers, so mail and push show them. The file goes on that message. `client_submission_id` makes this
  form's POST idempotent (it was not before). A visitor without a readable cookie gets a new signed id, so their
  answers are kept too. The away thread's variant takes no form.
- **Saves**: name, email and phone go through `mergeVisitorIdentity` / the offline capture as typed, *unverified*
  claims (C6), and only where the built-in field gave nothing. Department: as `department_id` of the capture; for
  pre-chat the first message's when the visitor chose none; for a chat form only while nobody holds the conversation.
- **An agreement** is a tick box with the workspace's own sentence. What was agreed to, or left empty, stays in the
  submission: the sentence as it was read (`label`), the language it was in (`language`: the workspace's own when nobody
  translated it), its link (`url`), its `purpose` and `true` or `false`. There is no second record of it. A tick
  belongs to its sentence: when the text, the link or the purpose is another one (a form that changed, another language),
  the box is empty again (`set()` in `runtime-form.js`). The built-in
  privacy box keeps its mark in the contact's metadata (`recordPrivacyConsent`), as before.

### 4.5 Changing answers

Fields with `editable` of a form in a chat (the other two leave no form in the thread; the setting is not offered
there and not kept), for `FORM_LIMITS.editHours` after the first submission, while the conversation is open. Only
those fields are read from the body; the rest stay. 409 `form_conflict { submission }` on a stale `expected_revision`;
409 `edit_over`. The row keeps the current answers and `revision + 1`; a new message says what changed (title
`words.edited`, only the changed answers, `edited: true`), so the operator sees it happen. Repeats by `client_edit_id`;
other answers under a used one are `form_conflict` (the message keeps `edit_hash`, which no visitor is sent). An
emptied field is sent as `null` and is cleared; a required one is refused.

### 4.6 Sending a form into a chat

`POST /api/conversations/send-message` takes `form_id` (instead of body and attachment). The server checks member,
plan, `placement: 'chat'`, enabled, and that the channel is the widget, and says which is missing: 400 `form_channel`, 403 `plan_upgrade_required`
(`denied: ['advanced_forms']`), 503 `entitlements_unavailable` while the plan cannot be read, 404 `form_not_found`. It checks first,
and writes an ordinary operator message: body = title, intro and the asked labels, one per line, in the original
language; metadata `{ kind: 'form_request', v: 1, form_id }`. Everything a send does (claim, push, realtime) happens.
The text and metadata come from `server/services/widget/forms/request.ts`. There is no sender for a flow yet: P3B adds it.

### 4.7 Limits of failure

| Case | Result |
|---|---|
| plan unreadable | no form on the page; a form being sent or answered is refused with 503 and stays as typed |
| plan lost | saved forms and answers stay; no form is asked; a form in a thread reads as its text; the panel shows answers read-only |
| forms unreadable at `/config` | today's forms, degraded cache lifetime |
| module or stylesheet does not load | pre-chat, offline: today's form alone, sent without `form`. In a thread: the message's text |
| submission row fails to write | 500; nothing merged, no message; the widget keeps everything typed |
| phone apps, mail, Telegram | the readable body |

### 4.8 The existing consent setting, corrected

`tracking_requires_consent`, GPC and the page's `__gs('consent')` were held by `/track` and `/event` only. Smart
Engagement's figures (`/smart/event`), the AI nudges (`/nudge/evaluate`) and the live presence (PUT `/action`) now send
the page's answer (`true`, `false`, or `null` for "nothing was said") and the server holds it to the same rule:
`{ ok: true, tracked: false }`, for a nudge `{ decision: 'suppress' }`, nothing written, no AI call. A request without the
field is an older page and goes on. On the default setting nothing changes. `/offline-messages` needed nothing: it
stores no page, referrer or device. `/message` is as before.

## 5. The form in the widget

Module `runtime-form.js` (`window.__gs_mod_form`, API in the file's header: `create(options) → { node, values, check,
set, focus, destroy }`), sheet `runtime-form.css`; budgets 7,000 and 2,000 B gzip (minimal valid files and lines done).
Loaded by `ModuleLoader.loadFor(ctx, 'form', 'runtime-form.js', cb)` only when a form is about to be asked. The
module has no network, no storage and no template name in it.

### 5.1 Where it stands

| Place | Hook (`runtime.js`) | Notes |
|---|---|---|
| pre-chat, every variant | `wirePrechatForm`, `renderHandoffPrechatInline` | mounted after the built-in fields, before the privacy line and the button; no button of its own. In the stepped variant it is one more step |
| leave a message | `renderContactFallback` | the same; not in the away thread |
| in a thread | message rendering, a `form_request` | of each form, the newest request without an answer is live, so two different forms can be open at once; older requests of the same form and unknown forms read as text. A form asked again while it is being filled in moves to the new request with what was typed. After sending: the answers' message, with `words.edit` while `editable` |

Host element: `<div data-gs-form="<placement>">`; Core puts the *same* node back after a repaint, so focus and
values stay. All six templates get it from Core; no renderer changes (t2 has 81 B left).

Renderers are not told of it: there is no view-model key for it. What the owner wrote (title, introduction, names,
help, choices) stands in `<bdi dir="auto">`, so an English sentence keeps
its full stop in a Persian widget while its line starts where the widget's do.

### 5.2 Fields

Email, phone and digits: `inputmode`, `autocomplete` for `contact` fields; Persian, Arabic, Devanagari and full-width digits are normalised on
both sides. Date: day, month and year controls in the language's calendar, Jalali in Persian only, with
`Intl` (no date library), joined to ISO by the module; an impossible day is `dateInvalid`, never moved. Radio and
multi-select are native inputs in a `fieldset`; dropdown is a native `select`. Agreement: a native checkbox, empty,
with the policy link (`target=_blank rel=noopener`).

### 5.3 Accessibility

Every control has a `label` or `legend`; `required` is said in text for optional fields (`words.optional`) and by
`aria-required`; help and error by `aria-describedby`; `aria-invalid` on error. `check()` marks every wrong field,
announces `words.errors` once (`role=alert`) and focuses the first. Tab and Space reach everything; Enter in a one-line
field submits, in a text area adds a line; nothing traps focus. Targets 44 px on touch; focus ring visible in each
template; `dir` from `config.language`; no motion under `prefers-reduced-motion`.

### 5.4 Drafts

Core keeps a draft per form: memory for fields with `contact`, an agreement and the file; `sessionStorage`
`gs:form:<ws>:<formId>` for the rest (`{ revision, values }`), written 400 ms after a change, dropped on success and
when the revision changes in a way that a field or option is gone. Never `localStorage`. After a reload the kept
answers return with `words.draftBack`. It is the visitor's own unsent text (needed for what they asked), so it does
not wait for consent; an unavailable `sessionStorage` means memory only. Another customer of the store in the same
browser (`data-commerce-subject`) does not inherit it.

### 5.5 Upload

Core uploads with today's client code and limits (`config.attachments`); the module shows progress, `fileFailed` with
`fileRetry`, and removes. Submitting while a file is on its way waits for it. A broken upload never loses the other
answers. A form whose required file fails cannot be sent, and says so.

## 6. Words

- **Server-sent**: `forms.words`; no widget file carries one.
- **17 packs** (widget lane): section `form`, keys of `shared/widgetFormWords.ts`, all or English
  (`visitorWords.ts`). It is one of the `PACK_SECTIONS`; it is drawn in the widget, so it is **not**
  one of the `FREE_SECTIONS`: it is width-checked and part of the layout print. `readWidgetWords` reads the table with
  `tableWords`; `chatPackOf` must not ship it. Every new word starts as `machine` review, as P2C did.
- After words and CSS are final: the matrix of P2C §8.2 with forms open in `widgetLanguages.spec.ts`.
- **Workspace words**: kind `widget_form` (needs `advanced_forms`; field `agreement` strict: an outdated translation is
  never shown). An agreement's `language` is the text's real one.
- **Panel**: new `src/i18n/widgetForms.ts` in en, fa, tr, wired as `contentTranslation.ts` is; Persian plain.

## 7. Panel

| Screen | What |
|---|---|
| Widget → Pre-chat form | card **Extra fields** under today's settings (locked built-in fields shown above it, read-only), a second one for the leave-a-message form |
| the same tab | **Forms for the chat**: list, add, edit, on/off, delete with confirmation |
| editor | `FormEditor`: list of fields, add by type, up/down buttons (keyboard) and drag, state, options, save-to, range, purpose, "visitor may change it"; live preview by the shipped module. Errors of `cleanFormDocument` at the field, before the request; `sensitive_field` says why. Unsaved changes warn; `form_conflict` offers the other version |
| without the plan | the existing locked card while a plan on sale has it, else a plain sentence; saved forms can be read, turned off and deleted. None saved and no such plan: nothing |
| Inbox composer, and the phone's | **Send a form** (only in a widget conversation, with the plan and a chat form that is on), a menu of names. On the phone's screen (`MobileConversationPage`) only where the operator answers, not the AI, and it gives its place to the words while there are any in the box |
| Inbox, contact panel, the contact's own page | `FormAnswersCard`: form, time, each label and answer in the operator's language (`formAnswerText`; Persian dates Jalali), changed mark, file link through today's attachment view; pre-chat answers too. For who may use the Inbox. The phone's thread has it behind **Form answers** in the header's menu, there once something was answered |

Loading, empty, failed and saving states for each. The before-462 answer shows "being updated, try again shortly".

## 8. Proof

`E2E_FULL_STACK=1` with the pinned Chromium, both editions, all six templates (`e2e/formsFullStack.spec.ts`).

| Case | Expected |
|---|---|
| missing contact: "by email", no address | `contact_missing` at the field, on both sides; nothing written |
| declined marketing / terms | sent with `false` and the sentence; a required terms box stops the form |
| keyboard only | every type filled and sent; first error focused; a panel form built and reordered |
| Persian date | ۱ فروردین ۱۴۰۵ typed → `2026-03-21` stored → Jalali in thread and panel |
| interrupted upload | connection dropped mid-file, retry, then sent once; other answers intact |
| foreign or attached file id | `file_missing` |
| double click, lost answer | one submission, one message |
| form edited while open | `form_changed`, answers that still fit stay |
| plan off, 462 missing, module blocked | today's widget |

## 9. As built, where it differs, and what P3B takes

- **Away, with nothing to ask but own fields**: t1 and t2 take a message in the thread when no contact detail is
  asked. A workspace with leave-a-message fields gets the form instead, or its fields would never be asked.
- **Department field**: its options depend on who is in a department, so both member routes
  (`workspaceDepartments.ts`, `workspaceMembers.ts`) now drop the workspace's `widget:` cache.
- **Answers as text**: `formAnswerLine` puts no colon after a label that ends in its own mark (`?`, `؟`, `!`, `:`).
- **View key and flow sender**: planned here, taken out in review because nothing used them.
- **P3B**: `window.__gs_mod_form` draws and checks any `PublicForm`; `forms.place()` in `runtime.js` is its one host
  (loading, draft, upload, 8 s limit). The one check of both sides is `readFormAnswers` in `shared/widgetForms.ts`.
- **Limits**: a file of a first try whose answer was lost has to
  be attached again after a correction (`file_missing`), and both submissions are kept; the 17 machine-made language packs are unreviewed; the
  native apps cannot send a form (they show the text); the widget's live preview does not draw own fields; retention
  rows are seeded disabled, so nothing is deleted by age.
- **For the owner to decide: a file field before the chat.** The pre-chat form cannot ask for a file; the
  leave-a-message form and a form in the chat can. A visitor's file belongs to a message of a conversation, and before
  the chat there is neither: files of people who never start one would need a place, a limit and a clean-up of their
  own. Not built.

## 10. Settings, tests, rollout

| What | Where |
|---|---|
| own fields, forms for the chat | Widget → Pre-chat form: "Extra fields in the pre-chat form", "Extra fields in the leave-a-message form", "Forms for the chat" (owner, admin) |
| send one | Inbox, a widget conversation, "Send a form" in the composer, on the phone's screen too |
| the answers | the thread, and "Form answers" in the Inbox, the contact panel and the contact's own page |
| who has forms | Super Admin → Plans → the plan → "New widget and chat features", `advanced_forms` "Widget Forms", off on every plan |

Tests: `src/test/widget/{widgetForms,formsConfig,trackPrivacy}.test.ts`,
`src/test/widget/forms/*`, `src/test/panel/widgetForms/*`, `src/test/plans/advancedFormsPlanKey.test.tsx`,
`src/test/integration/{widgetFormsRoutes,widgetForms462}.pg.test.ts`, `e2e/formsFullStack.spec.ts`.
Stand-ins there: the visitor's site, the network where a case cuts it, push and mail.

**Rollout.** 1) WebYar: dry-run 462 inside `BEGIN … ROLLBACK`, apply it by hand, then merge; RESPOK's migrator applies it on
push, and the code works before it (§2). 2) Nothing shows until a plan gets `advanced_forms` and a workspace saves a
form. 3) First on a test workspace: a form in each place.

**Way back.** Turn the plan key off: forms stop being asked, forms and answers stay. Older code ignores
the tables of 462; leave them, they hold answers.
