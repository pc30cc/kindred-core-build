# P2D: the workspace's own content in several languages (contract)

Owner decision 6 (`OWNER_DECISIONS.md`), for the lanes **server**, **widget**, **help-center** and **panel**,
built at the same time against this file. What is marked (done) is in the tree with its tests: import it, do not
copy it. Everything is off without the plan key `content_translation`.

The rule in one sentence: the original stays where it is and is never rewritten; a translation is a stored row
with a draft and a published half; a visitor reads the published half in the language of the answer, else the
original.

## 1. Requirements

Decision 6, sentence by sentence:

| Sentence | How it is met |
|---|---|
| welcome messages | `widget_text` / `welcome` (only a text the owner wrote, `isAuthoredWidgetText`) |
| home cards | `home_card` / `title`, `text`, `alt`. A card keeps one link |
| suggested questions | `ask_example` / `text`; the AI's own under its greeting: `ai_question` / `question` |
| topics | `topic` / `label` (shown and sent), `fallback` |
| buttons | `widget_text` / `launcher_label`; `smart_rule` / `cta`; the call widget's button texts (`call_text`) |
| pre-chat forms | `ai_text` / `handoff_prechat`; the call form (`call_form`). The chat form's own labels are the widget's words (packs); the workspace's own forms are `widget_form` (P3A) |
| offline messages | `widget_text` / `offline`, `label_offline`, `label_online` |
| consent messages | the call widget's `call_text` / `consent_required`, which gives way to its original when that changed. The chat has no consent text and gets none (`OWNER_DECISIONS.md`, 12) |
| custom placeholders | `widget_text` / `placeholder`, `reply_time`; `call_form` / `placeholder` |
| automated messages | `smart_rule` / `title`, `body`; the AI's message triggers and its workflows' messages and questions: `ai_trigger`, `ai_workflow` (§6.1). The AI's intro, handoff and fallback: P2E, §6 |
| help center content where supported | `kb_article`, `kb_category` in the widget's help and the public help API. Server-rendered `/help` pages: §13 |
| manual editing | `PUT …/texts`, the translations page, an article's tab; needs the plan key only |
| an optional AI Translate button | §7; needs the AI Assistant module too; without it everything else works |
| the original is always kept | no route here writes an original; "outdated" is computed |
| editable, and reviewed before it is published | AI text is a draft `generated`; `content_translation_publish` refuses it until a person saved or reviewed it |
| no AI credit without an explicit action | one route can spend (`POST …/ai/translate`), only with `accept_consumption: true`; no timer, save, visit or language switch calls it |
| stored, and made again only when the source changed or the owner asks | §7.3: only `missing` and `outdated` texts, or `again: true`; the same source text is never paid for twice |

The brief's P2 list, as far as it applies here:

| Item | How |
|---|---|
| 1, 2 packs and policy | unchanged. Languages here = the ones the widget offers now (`contentLanguages`); a preview is none of them |
| 3 originals unchanged, variants separate, nothing internal to visitors; codes, links, numbers | separate table; `/config` carries text only; `protectText` through `contentUnits` |
| 4 failure keeps the original, retry | a failed text stays as it was, with its code; the next press tries it again |
| 5 route, accounting, one tariff, policy shown | `completeTranslation` (done), the ordinary allowance, estimate and notice before the press |
| 6 durable identity | the unit row: workspace, source text, format, languages; the run key names its try |
| Prove it | exhausted credit, no price, failover, double press, late result: §12, on the unit store. Conversation items (agent switching, duplicate sends, mail) are P2B's |

## 2. Database: `461d_content_translations.sql` (done)

Applied by hand on WebYar **before** the merge, after a dry run in `BEGIN … ROLLBACK`; by RESPOK's migrator on
push. Re-runnable, writes no data. No header index (both tables are new). Needs 280a/379b, 331, 413.

- `workspace_content_translations`: unique `(workspace_id, kind, item_id, field, language)`; `draft_text`,
  `draft_state` `generated|reviewed`, `draft_origin` `manual|ai`, `draft_source_hash`, `reviewed_by/at`;
  `published_text/_origin/_source_hash/_at`, `actor_id` (who published: 413 clears it by its NAME); `revision`.
- `content_translation_units`: unique `(workspace_id, unit_hash, target_language)`; what the AI answered and
  was paid for. A finished row stays as long as the workspace (nothing is bought twice, however late); only a
  failed try goes, 30 days later, with a claim of another text.
- Both: RLS, `service_role` only. Purge lists: texts = settings, units = operational. Cascade with the workspace.

| Function | Answer |
|---|---|
| `content_translation_save(_row, _expected_revision, _actor)` | the row; NULL = changed meanwhile (0 = "I saw no row"). `_row`: `{id, workspace_id, kind, item_id, field, language, text, state, origin, source_hash}`; `id` = the row that was seen, needed above revision 0 (a draft dropped and written anew starts at 1 again) |
| `content_translation_review / _publish / _unpublish(_workspace_id, _items, _actor)` | the number; all of `_items` `[{id, revision}]` or an exception `content_translation_changed`. Publish takes reviewed drafts only |
| `content_translation_move(_workspace_id, _kind, _moves)` | `[{from, to}]`; a moved text is a reviewed draft again, no longer published; what `to` already has stays |
| `content_translation_claim(_workspace_id, _unit_hash, _target, _request_id, _actor, _again, _lease_seconds, _max_attempts)` | `{outcome: claimed|existing|attempts_used, unit}` |
| `content_translation_finish(_id, _lease_token, _text, _error_code)` | the row, NULL when the lease is no longer yours |
| `content_translation_kb_search(_workspace_id, _language, _terms, _with_content, _widget_only)` | `article_id`s, newest first |
| `content_translation_article_hashes(_workspace_id, _article_ids)` | `article_id, content_hash` |

Triggers `trg_drop_content_translations`: a deleted article, category, department or smart rule takes its rows
along. `trg_drop_call_form_translations`: so does a field or an option that leaves the call form (new ones get a
random id, never one that was used). A deleted card or topic leaves rows nobody lists or serves; they count for
nothing.

## 3. Shared modules (done)

`shared/contentTranslation.ts`: `CONTENT_TRANSLATION_KEY`, `CONTENT_TRANSLATION_ENTRY_POINT`,
`CONTENT_TRANSLATION_LIMITS`, `CONTENT_KINDS`, `contentKindInfo`, `contentFallsBackWhenOutdated`,
`contentTranslationMax`, `renamedLabels`, `contentTranslationStatus`, `contentNeedsTranslation`,
`contentUnitRunKey`, the failure and refusal codes, and every JSON type of §8.

States, first match: `own` (the text's own screen has this language) → no row: `original` (the text is in this
language) or `missing` → a draft of the text as it is now: `draft_generated` / `draft_reviewed` → `published`
→ `outdated`. `original` is this contract's addition: a workspace's own language is not "missing"; it can still
be written by hand. A text can be live and have a draft: the view carries both halves.

`shared/contentUnits.ts`: `contentUnits(source, format)` → `{ units, join }`, `unit.restore(answer, target)`.
An article is cut at headings and past 3,500 characters; every tag, image and code block is a mark; an answer
that loses, adds or reorders one is null. HTML goes in through `sanitizeKbArticleHtml` and out through it again.
An image's `alt` stays in the original's language.

Hashes (`server/services/contentTranslation/hash.ts`, done): `sourceHash(text)` of the exact stored string,
`labelItemId(label)`, `optionField(value)`, `unitHash(unit)`. The browser never hashes: it returns the
`source_hash` it was given.

**Edited labels.** Topics and examples have no id. When a settings save edits a label in place
(`renamedLabels(before, after)`), the server moves its rows to the new item id as **drafts to check**: `outdated`,
not lost, and not served. Whether the new label says the same or is another topic in that place nobody can tell
from the list, so visitors read the new original until a person has published again. A label that was moved, removed or added is no edit.

## 4. Languages (done: `languages.ts`)

- `contentLanguages(config, ws)` → `{ languages, sourceLanguage }`: for the editor, read fresh. The Super
  Admin's published list as far as the workspace offers it; without a list the region's languages. A widget fixed
  to one language is held to the published list only, not to the workspace's older automatic one
  (`widgetOfferedLanguages` in `shared/visitorLanguages.ts`, the one rule for `/config`, the editor and `?locale=`).
  One language
  = nothing to translate: the page says so and links are not drawn.
- `visitorContentLanguage(config, ws, asked)` → registry id or null: for a visitor's request that names its
  language. Exact, published and offered only. Use it for **every** `?locale=` below. Never `visitorTextLocale`.
- A language taken off later: rows stay, are not listed, are never served.

## 5. Delivery to visitors

### 5.1 The resolver (done: `resolve.ts`)

```ts
const texts = await contentTextsFor(config, workspaceId, language, { allowed? });  // all kinds but the help center's
const texts = await publishedItemTexts(config, { workspaceId, language, kind, itemIds, fields? });  // help center, per request
texts.text(kind, itemId, field, original)   // the original when there is none, or it is empty
texts.find(kind, itemId, field, original)   // null when there is none
texts.outOfDate(kind, itemId, field, original)   // there is one, and the original no longer says it: find() gives null
```

Never throws. `texts === NO_CONTENT_TEXTS` (plan off, nothing published, unreadable, before 461d): **take the
path of today and rebuild nothing**, so the bytes are the same. Order for one text: the owner's own words in
exactly this language → `texts` → today's original with its fallbacks.

**An original that changed since** (lead, 2026-12-27; the resolver does it, for every kind). Changed in its words only: the
published translation goes on, with the owner's mark. Changed in a number, price, date, time, code, link, e-mail address or
phone: visitors read the original, for that text, until the translation is published again ("still right" is enough).
Always the original: `strictFields` / `whenOutdated: 'original'`.

Of the old original only the hash is kept, so `facts.ts` holds the translation itself against the original of now
(`factsChanged`), on the readers the AI's answers are checked with (`shared/answerFacts.ts`). The same fact in another
writing is no change: the digits of every script, "49,90 €" and "€49.90", "6 pm" and "18:00", «۲ روز» and "two days", a date in
the other order, `/en/…` and `/de/…`. What cannot be read as the same counts as changed. A short word in capitals is a
code where it stands beside a word for one ("code SAVE", "SAVE kodu", «کد SAVE»), else as often a word. Where both texts have
as many lines, and a line as many sentences, a fact has to stand in the same one: two prices that changed places are a
change. A visitor may be waiting, in the process everybody shares: an article's original is cleaned first, as the page
cleans it, everything is read in one pass, and a text over 200,000 characters (HTML included) counts as changed. An article is all in one
language: one part that gives way takes the others along (`contentOverlay.ts`). The page says which of the two holds
(`published.served`; `page.outdatedServed`, `outdatedFacts`, `outdatedOriginal`); a list does not have an article's text and says
nothing of it. Which language of a per-language map the translation was made from is the widget's own (`texts.own`): one more
read per (workspace, language) and minute, only where something is published.

Cached 60 s per (workspace, language), dropped by `widget:<ws>` (a publish announces
`contentCacheScopes(ws)`), `entitlements:<ws>`, `platform`, `all`.

### 5.2 `/config`, `/bootstrap`, `/availability` (widget lane)

In `buildWidgetConfigBody`, after `effectiveLocale`:
`contentTextsFor(config, workspaceId, effectiveLocale, { allowed: <snapshot's content_translation> })`. From
`snap.settings` (the plan already applied), so a field the plan clears has no translation either.

| Text | Where |
|---|---|
| `welcome` | only when `isAuthoredWidgetText`; the result is authored |
| `reply_time`, `placeholder`, `launcher_label` | `replyTimeText` (`''` stays hidden), `placeholderText`, `fab.label` |
| `label_online`, `label_offline`, `offline` | in `availability.ts` (`texts` passed in). A text from here counts as `labels.own`. `GET /availability` (`visitorContentLanguage`) and `bootstrapAvailability` the same |
| `topic`, `ask_example` | before `visitorTopics`, by `labelItemId(<original label>)`; `label` and `fallback` together, so what is pressed is what is sent and found |
| `home_card` | `publicHomeCards` gets `words?: (cardId, field, own) => string | null`; exact language first, so `pt-BR` finds its own |
| `smart_rule` | a rule with a translation goes out as `{ default_locale: base, locales: { [base]: words } }`, `base` = the tag before `-`; the engine is not changed. `smartOpening.ts` stores the same words in the thread |
| `handoff_prechat` | the one key of `aiAgent.handoffPrechatMessageLocalized` for this language is filled when the map lacks it |
| `department` | `GET /api/widget/departments/visible?locale=`; a wrong or missing `locale` = today's answer |

A smart rule's or map's own language is exact (`own[effectiveLocale]`); for a rule the base tag too, as the
engine reads it.

### 5.3 The chat widget (widget lane)

- `runtime.js` `speak()`: `LANG_KEYS` + `replyTimeText`, `placeholderText`, `fab`, `offlineMessage`; of `aiAgent`
  only `handoffPrechatMessageLocalized`; `ownPlaceholder` recomputed; the department list forgotten; each smart
  rule's `content_config` replaced **in place** by id (the engine keeps the array). A refused switch undoes all.
- `&locale=` (the widget's language) on `/departments/visible`.
- `loader.js` `onLanguage()`: the visible launcher label and its `data-fx` too.
- A smart bubble on screen keeps its words until it closes. Untranslated lines keep `ownText()`'s isolation;
  no `dir` comes from the store. No renderer, CSS or new module.

### 5.4 The call widget (widget lane)

The bootstrap's cache entry stays without a language.

- `GET /api/call-widget/bootstrap` takes `&locale=<ccw_locale>` (l.js sends it when there is one). On a **copy**
  per request, for `visitorContentLanguage(asked) ?? the default language`: department names, form `label`,
  `placeholder`, option `label` (never `value` or `id`), `display_name`, and `custom_texts[lang]` filled where the
  owner wrote none. `content_languages: string[]` only when a call or department text is published.
- `GET /api/call-widget/content?<ws|pk as the bootstrap>&locale=` → `{ locale, display_name, departments, form,
  custom_texts }`: the same parts **whole**, originals included, so that going back works. Same origin gate,
  limiter and 404/403 as the bootstrap; `Cache-Control: no-store`; 400 `invalid_language`.
- `l.js` wraps `w.setLocale` after the mount, only with `content_languages`: another language than the shown one
  is fetched first, its parts laid over `bootstrap`, then the engine switches. The last pick wins; a failure, or
  1.5 s, switches all the same. The engine is not changed.

### 5.5 Help center (help-center lane)

- `kb.ts` `/categories`, `/articles`, `/category-articles`, `/article`, `/search`, featured cards and
  `widgetSuggest.ts`: today's query, then `publishedItemTexts` for the ids of **this answer**, laid over
  `title`, `excerpt` (`content` in `/article` only), `name`, `description`. Order, slug, counts, ids, locks and
  feedback are the original's. Where today's select has no `id`, add it only for the overlay and take it out.
- `/article`: `locale` is the language of the body that is sent. Sanitized on save and again here.
- An article already written in the asked language (`row.locale`) is not overlaid.
- `/search`: today's result, then `content_translation_kb_search` for the language, merged by article id, in the
  same search slots (`searchSlots.ts`) and limits. A failure of the second leaves the first.
- A translation is never an article row: no quota, no second listing, no AI index, no feed.

## 6. The registry (done: `registry.ts`, `kinds/departments.ts`; server and help-center add kinds)

A later phase adds one line to `CONTENT_KINDS`, one file in `kinds/` with its import in `kinds/index.ts`, and
`texts.text(…)` where it serves. An example, the forms of P3A, shortened (whole: `kinds/widgetForms.ts`):

```ts
// shared/contentTranslation.ts
{ id: 'widget_form', group: 'forms', permission: 'manage', served: 'snapshot', planKey: 'advanced_forms', strictFields: ['agreement'] },

// server/services/contentTranslation/kinds/widgetForms.ts
registerContentKind({
  id: 'widget_form',
  screen: () => 'widget?tab=prechat',
  async list({ config, workspaceId }) {
    const forms = await readWidgetForms(getServiceClient(config), workspaceId);
    return { texts: forms.filter((f) => f.document.title).map((f) => ({ itemId: f.id, field: 'title', source: f.document.title,
      max: FORM_LIMITS.title, format: 'label', label: { key: 'contentTranslation.fields.formTitle', params: { name: f.name } } })) };
  },
});

// where it is served (forms/publicForms.ts)
texts.text('widget_form', form.id, 'title', form.document.title)
```

Rules: one original per text, a plain string with a stable id, no new `{fa,en,tr}` map; ids are assigned once
(a flow: `itemId = flowId`, `field = n.<node>.text`); versioned documents list the PUBLISHED one; a kind that is
a table row adds its trigger; words in `contentTranslation.kinds` and `.fields` in three languages. `planKey` is
one of `WIDGET_CAPABILITY_KEYS`. The kind's own save calls nothing here.

The kinds of P2D (`list()` in this order; empty originals are left out; `max` = the original's limit):

| Kind, item | Fields, format, `label.key` (`contentTranslation.fields.…`) | Screen |
|---|---|---|
| `widget_text`, '' | `welcome` text 2000 `welcome`; `reply_time` text 500 `replyTime`; `placeholder` label 500 `placeholder`; `launcher_label` label 100 `launcherLabel`; `offline` text 2000 `offlineMessage`; `label_online`, `label_offline` label 100 `onlineLabel`, `offlineLabel` | `widget?tab=appearance`, `…=availability` |
| `home_card`, card id | `title` label 60, `text` text 120, `alt` text 120: `cardTitle`, `cardText`, `cardAlt` | `widget?tab=appearance` |
| `topic`, `labelItemId` | `label`, `fallback` label 24: `topicLabel`, `topicFallback`. The EFFECTIVE options, the platform's defaults too | same |
| `ask_example`, `labelItemId` | `text` label 60: `askExample` | same |
| `smart_rule`, rule id | `title` label 80, `body` template 400, `cta` label 40 of the published version: `smartTitle/Body/Cta` with `{name}` | `widget?tab=smart` |
| `ai_text`, '' | `handoff_prechat` text 1000: `handoffPrechat` | the AI section's Behavior page |
| `ai_trigger`, trigger id | `message` text 4000: `aiTrigger` with `{name}`; every trigger that sends a message, on or off | `ai-agent/triggers` |
| `ai_workflow`, workflow id | `s.<step id>` text 4000: `aiWorkflowStep` with `{name}`, `{step}`; a message or a question of a workflow that is not archived. A step saved before it had an id gets one from its words | `ai-agent/workflow` |
| `ai_question`, Q&A id | `question` label 500: `aiQuestion`; `sourceLanguage` = its `locale`; of each language the ten a visitor can be offered | `knowledge-base?tab=qna` |
| `department`, id (done) | `name` name 64: `departmentName` | `settings/team-departments` |
| `call_form`, field id | `label` label 120, `placeholder` label 160, `o.<hash>` label 120: `callFieldLabel`, `callFieldPlaceholder`, `callFieldOption` with `{name}` | `call-center/settings` |
| `call_text`, '' | field = the widget's key, label 200: `callText` with `{name}` | same |
| `call_name`, '' | `display_name` name: `callName` | same |
| `kb_article`, id | `title` text 300, `excerpt` text 2000, `content` html 500,000: `articleTitle/Excerpt/Content`; `sourceLanguage` = its `locale`; a list gives `source: null` + `sourceHash` for `content`; pages of 200 | `knowledge-base/articles/<id>` |
| `kb_category`, id | `name` label 200, `description` text 2000: `categoryName/Description` | `knowledge-base` |

A per-language map: the original is the text in the workspace's language, else `default_locale`, else the first
non-empty; every other non-empty key is `own`.

### 6.1 The AI's automations (`server/services/ai-agent/runtime/automationTexts.ts`)

A trigger's or a workflow step's text is chosen like every other: the owner's own words for the visitor's language, else the
published translation, else what they wrote. English, Persian and Turkish visitors keep the check they had: words in another
script are not sent, and with P2E's language reading on, Arabic or Urdu words are not sent as Persian. Beyond the three
letters do not say that a text is in the visitor's language, only that it is not: a text mostly in a script their language
does not use (Persian for a German, Russian for an Italian) is not sent, nor Persian to an Arab or Arabic to a reader of
Urdu, and the AI answers instead. An English text goes to everybody. What was not sent stands in the run (`language_mismatch`) and in the AI
section's Activity, with the automation's name.

The questions under the AI's greeting are laid over in `GET /api/widget/ai-agent/qna-suggestions` (for the language the
widget is in), so a press sends the words the visitor read. The Q&A's answers are no text of their own here: the AI answers
from them in the visitor's language.

## 7. AI Translate (server lane)

### 7.1 The one way to the model (done: `server/services/translation/complete.ts`)

`completeTranslation(config, { workspaceId, runKey, entryPoint, payload, systemPrompt, prompt, maxTokens, route,
conversationId?, channel? })` → `{ result: {ok, text, sourceLanguage} | {ok: false, code}, close }`. Store the
outcome, **then** `close()`. `translationLeaseSeconds(route)`, `cameBackUnchanged(answer, asked)`. P2B's
`translateOne` is its first caller; no second copy of billing code.

### 7.2 One unit

`contentUnits(source, format)`; a unit without `words` stays as it is; `tooLong` → `content_too_long`, before
anything is asked. `unitHash({ format, max: label ? max : null, source: sourceLanguage, text: unit.text })` →
claim (lease from the route, `attempts` 20) → `completeTranslation` with run key `contentUnitRunKey(id,
attempt)`, entry point `content_translation`, payload `{ unit: unit_hash, attempt }`, `maxTokens =
translationMaxTokens(text.length)` → `unit.restore` → finish → `close()`. The unit keeps the model's answer
**with its marks**; `restore` runs again when it is read: a changed link costs nothing. An answer that does not
restore is `protected_text_changed`; one that came back unchanged while `certainLanguage` says another language
than the target is `invalid_answer`.

The prompt is a constant of its own in `services/contentTranslation/prompt.ts`: P2B's rules, "a text of a
business's website widget or help center", the format, for a label "at most N characters", "keep the names of
products and companies". The user turn is JSON `{ target, source?, format, max?, text }`: nothing about the
workspace.

### 7.3 One press

1. `estimate` (free). 2. The dialog: how many texts and characters, what is there already, "about" the cost in
the account's currency, the remaining credit, the notice. 3. Confirm makes a `request_id` (uuid) and sends the
`keys` in turns of 20 texts / 60,000 characters with `accept_consumption: true`.

- Taken without `again`: `missing` and `outdated` (`contentTakenByAi`: not an outdated draft somebody wrote, which would be
  lost; it takes `again`). A text in any other state answers `kept`, unasked. Never
  taken: `own`, `original`; `name` only when its key was sent by a person who picked it (never through `kinds`).
- `again: true`: also drafts and published texts, after a confirmation of its own.
- 3 units at once, no new one after 45 s: the text answers `more`, and the panel sends it again with the **same**
  `request_id`; finished units are read, not bought.
- The same press never pays twice; a new press tries failed units again. `answer_lost`: the use was counted, only
  a new press asks again.
- `ai_allowance_exhausted` and `billing_rate_not_configured` stop the turn: `stopped`; what is done stays.
- Before a save the original is read again: changed → `source_changed`, nothing saved. Saved as `generated` / `ai`
  with the revision seen at the start; somebody wrote meanwhile → `kept`, theirs stays.
- A label that came back longer than `max` is saved with `too_long`: it can be edited, not reviewed. A label's length is
  counted in characters (an emoji is one), the same in the panel, the server and the database (`contentTextLength`).
- Published text is never touched.
- One request at a time per workspace and person, 30 a minute: 429 `rate_limited`.

Estimate: units not yet `ready`, as `conversationCostIrr({ price of the route's first model, fx, multiplier,
profile: { input_tokens, output_tokens } })` with `fxAndMultiplier(config, ws)` and `inCurrency`. Tokens:
characters / 4 for Latin script, / 2 for others, + 350 a unit for the instructions; output = 1.3 × the text.
Rounded up, called "about" (an assumption, not a measurement). No price → `cost: null` and the button is off.
30 estimates a minute per workspace and person (`estimatesPerMinute`), then 429 `rate_limited`; free otherwise.

## 8. Routes: `/api/content-translations/:ws` (router and `GET /` done; the rest server lane)

`authorizeWorkspaceAccess`, then `contentRights` (done, `access.ts`): `manage` kinds for owner and admins;
`knowledge_base` kinds for `can_manage_knowledge_base`, publishing also `can_publish_knowledge_base`. Kinds a
person may not edit are neither listed nor counted. Errors `{ error, code }`, the code from
`CONTENT_TRANSLATION_REFUSALS`; 409s about one text carry it as it is now in `text`. Client:
`src/lib/content-translations-api.ts` (done); types in the shared module.

| Route | Request → answer |
|---|---|
| `GET /` | `ContentTranslationsOverview`. Works without the plan key and before 461d (`ready: false`) |
| `GET /texts?kind&language&item&status&q&after` | `{ texts: ContentTextView[], next }`, 100 a page. An html text is null without `item` |
| `PUT /texts` | `{ kind, item_id, field, language, text, source_hash, id, revision, publish? }` → `{ text }`. `id` and `revision` of the row as it was seen (null and 0: there was none); another row now → 409 `translation_changed`. A person's text is reviewed; origin stays `ai` when the AI's text was not changed. The same text with the new `source_hash` = "still right" |
| `DELETE /texts` | `{ id, revision }` → `{ text }`; drops the draft; a row that was only a draft is gone |
| `POST /review`, `/publish`, `/unpublish` | `{ rows: [{ id, revision }] }` ≤ 200 → `{ reviewed }`, `{ published }`, `{ unpublished }`; all or none |
| `POST /ai/estimate` | `{ languages, kinds?, texts?, again? }` → `{ languages: { [id]: ContentTranslationEstimate } }` |
| `POST /ai/translate` | `{ request_id, language, texts ≤ 20, again?, accept_consumption: true }` → `{ results, stopped }` |

| Status, code | When |
|---|---|
| 400 `invalid_request`, `invalid_language`, `translation_empty`, `translation_too_long` | shape; a language the widget does not offer now; empty; over `max` |
| 403 `content_permission_required`, `feature_not_available`, `ai_not_available` | role; plan; AI Assistant module |
| 404 `content_not_found` | no such kind, item or text |
| 409 `content_translation_migration_required` | a write before 461d |
| 409 `source_changed`, `translation_changed` | the original or the row is another one than was seen |
| 409 `content_has_own_words` | the text's own screen has this language |
| 409 `not_reviewed`, `item_incomplete`, `still_published` | publishing an AI draft; a `wholeItem` item without a current text for each non-empty original; `DELETE` on a row that is published and has no draft |
| 409 `consumption_not_accepted`; 429 `rate_limited` | §7.3 |
| 503 `entitlements_unavailable`, `content_translation_unavailable` | plan or database unreadable, `retryable: true` |

`publish` refuses a draft whose hash is not the original's now (`source_changed`). Plan, read fresh: needed for
`PUT`, `review`, `publish`, AI; **not** for `GET`, `unpublish`, `DELETE`. HTML is sanitized before it is stored.
After publish and unpublish: `publishCacheInvalidation(contentCacheScopes(ws))` and one audit line
(`content_translation.published` / `.unpublished`: kind, language, number; never a text).

`PATCH /api/widget-settings/:ws`: after a successful save that changed topics or examples, `renamedLabels` →
`content_translation_move` for `topic` and `ask_example`. Its failure is logged and never fails the save.

## 9. Panel

Words: `src/i18n/contentTranslation.ts` (`kinds`, `fields`, `status`, `errors` done, three languages; the panel
lane adds `page` and `ai`), `src/i18n/contentTranslationHelp.ts` (help-center lane, `tab` done). Language names:
`languageLabel`. Error words: `contentTranslation.errors.<code>`, else `generic`.

### 9.1 The page (panel lane)

- Route `translations`, lazy, not under `RequireWorkspaceAdmin` (help-center editors come too: the server says
  which kinds). Entrances: a button beside the widget page's tabs, one in the help center. No new menu item: the
  tour's `nav-<key>` names stay.
- `src/pages/app/TranslationsPage.tsx`; `src/features/contentTranslation/`: `LanguageProgress` ("18 of 24 published, 2 outdated"),
  `TextRow`, `AiTranslateDialog`, `ReviewAllDialog`, `TranslateLink`; `src/hooks/useContentTranslations.ts`.
- A row: the original (`dir="auto"`), the translation (`lang`, `dir` of `visitorLanguage(id)`), field name,
  counter against `max`, state, Save / Review / Publish / Take back / Translate again. Both halves when a
  published text has a draft. `own` and `original`: read-only, with a link to the text's screen.
- "Mark all as reviewed": one confirmation that says how many nobody opened. "Publish all reviewed".
- A 409 keeps what was typed and shows both. What is typed remembers the versions it was typed against, on the
  page and in the article's tab: a new read in between is told, and Save does not go over it unseen. Unsaved text: the panel's unsaved-changes guard.
- One language, no text, no plan (`PlanLockedOverlay` look, with the counts), before 461d, read failure: a
  sentence of its own each. No plan never hides that published texts can be taken back.
- 1440: languages beside the rows, original and translation next to each other. 390 and 320: one column, the
  language picker on top, no sideways scroll, targets of 44 px. Persian digits in Persian.
- `<TranslateLink kind item? field? />`: one line, nothing with one language, the locked look without the plan while a plan
  on sale has the key (with none: a plain link, only where translations are stored),
  "3 outdated" when there are. In: `WidgetPage.tsx` (reply time, welcome, launcher, placeholder),
  `HomeCardsEditor`, `TemplateOptionsFields`, `AvailabilitySection`, `SmartRuleEditor`,
  `persona/AdvancedSettings`, `TeamDepartmentsPage`, the call center's `SettingsPage`.
- The live preview stays in the original (§13).

### 9.2 An article (help-center lane)

`src/features/contentTranslation/ArticleTranslationTab.tsx` in `ArticleEditorPage`, the same for a category in
its dialog: language picker with states, title, summary and body beside the original, the page's own rich editor,
Save / Review / Publish for the three together, AI Translate through the panel lane's
`AiTranslateDialog({ workspaceId, languages, texts?, kinds?, open, onOpenChange, onDone })`. An unsaved article
says "save first".

## 10. Plan, privacy, failure

- `content_translation` (done): registry (group `visitor_widget`, off, plan only), capability words, plan card, the
  entry point's words, `WIDGET_CAPABILITY_KEYS` (the snapshot's verdict; clears no column). No migration or
  price names it. The Super Admin turns it on per plan.
- Plan off, or lost: rows stay, visitors read the originals, the page is locked with its counts; with the key on no plan
  on sale, one sentence and what is stored, without a lock or a way to the plans.
- Any failed read for a visitor = originals; never an error, a mix of a page, or a stale draft.
- To the provider: the text, its languages, its format. Logs: ids, codes, numbers. `/config` never says that a
  text is a translation or who wrote it. Texts are the business's public content: nothing for the visitor
  exporter.
- Going back: the older code reads neither table; nothing has to be dropped.

## 11. Budgets (gzip, measured before the work)

`loader.js` room 4,194; `runtime-ext.js` 613; `presentation-t2.js` 81 and `presentation-t1.js` 408 (not
touched); call engine 107 and `runtime.css` 96 (not touched); `l.js` keeps its own cap of 2,600. No budget is
raised. Widget words, CSS and renderers do not change; if one does, the review script and the full matrix run
again (P2C.md §8.2) and the fit result is written anew.

## 12. File ownership and tests

A file not named belongs to nobody: ask the lead. Tests named after a file go with its owner.

**server**: `server/services/contentTranslation/*` (but `resolve.ts`'s signature and `kinds/helpCenter.ts`),
new `prompt.ts`, `translate.ts`, `estimate.ts`, `edit.ts`; `server/routes/contentTranslations.ts`; the label move
in `server/routes/widgetSettings.ts`; 461d if it must change. Tests: `src/test/contentTranslation/{kinds,routes,
aiTranslate,prompt}.test.ts`, `src/test/integration/contentTranslation{s461d,Read,Billing,Edit}.pg.test.ts`.
Prove: every kind's `list()` over a fixture (unique keys, valid ids, `source.length ≤ max`, a word for each
label); two editors, 409 and nothing lost; an AI draft unpublishable by route and SQL; double press, lost answer,
retry after half a failure, credit gone at text 5 of 12, no price, next model answers: runs counted; an article
of 40 blocks with one failing buys one unit on the next press; a hostile answer cleaned; an edited topic
`outdated`.

**widget**: `server/services/widget/{configSnapshot,availability,smartEngagement,smartOpening}.ts`,
`shared/widgetHomeCards.ts`, `server/routes/{widget,widgetDepartments,callWidget}.ts`,
`public/widget/{runtime,loader}.js`, `public/call-widget/l.js`. Tests: new `contentConfig`, `contentSwitch`,
`contentLoaderLabel` (`src/test/widget/`), `callContent`, `callContentSwitch` (`src/test/callWidget/`); extends
`configBaseline`, `visitorLanguageSwitch`, `loaderLanguage`, `widgetHomeCards`, `topicsCore`,
`widgetPlanAndSmartOpening`, `bootstrapDbCost`, `templateRules`. Prove: key off, no row, table missing: `/config`,
`/bootstrap`, `/availability`, departments and the call bootstrap byte for byte as before (the extra read of a
cold cache counted once); `de` holds no marker of another language, a draft or a preview; en → de → fa → en in one
page over six templates; a refused switch; a topic pressed in German sends German and opens its page.

**help-center**: `server/services/contentTranslation/kinds/helpCenter.ts` (+ its import line),
`server/routes/kb.ts`, `server/services/knowledge-base/{widgetSuggest,…}.ts`,
`src/pages/app/knowledge/ArticleEditorPage.tsx`, `src/pages/app/KnowledgeBasePage.tsx` (category dialog and the
page's entrance), `ArticleTranslationTab.tsx`, `src/i18n/contentTranslationHelp.ts`. Tests:
`src/test/kb/contentTranslation*.test.ts(x)`, `src/test/integration/kbContentTranslation.pg.test.ts`; extends
`kbFeatured`, `kbPaging`, `kbSuggest`, `kbWidgetSearch`. Prove: off = the same bytes; no half page; quota, lists
and the AI's index unchanged; search in the language and in the original.

**panel**: the rest of `src/features/contentTranslation/`, `src/hooks/useContentTranslations.ts`,
`src/lib/content-translations-api.ts`, `src/i18n/contentTranslation.ts`, the route in `src/App.tsx`, the link
places of §9.1, `e2e/contentTranslationFullStack.spec.ts` and its line in `ci.yml`. Tests:
`src/test/contentTranslation/*.test.tsx`. The browser spec, both editions, with the fake AI Runtime: an owner
writes a German welcome and topic, translates a home card and an article with AI, reviews, publishes; the German
visitor reads them, also after a switch in the page; the original changes, the owner sees Outdated; a second
press asks nobody for unchanged texts. The page seen at 1440, 390 and 320.

What may be relied on before others land: the resolver and its empty answer (widget, help-center), the API
client and the types with a mock (panel, help-center), `AiTranslateDialog`'s props (help-center; until it lands
the button is not drawn). `kinds/index.ts`: each adds its own line.

## 13. Not in P2D

The AI's intro, handoff and fallback (P2E: a kind each and
`contentTextsFor` where they are said); a home card's link per language;
server-rendered `/help/:locale` pages and the sitemap (they need hreflang and canonical rules; the article's
"open in the help center" link shows the original); a translated live preview; image `alt` in articles;
`business_hours` labels (no visitor sees them).

## 14. The foundation (done with this document)

461d with `contentTranslations461d.pg` (whole chain, applied twice more); `types.ts`; the two shared modules;
hashes, registry with one real kind, access, languages, resolver, overview and the mounted router with
`contentTranslationRead.pg`; `complete.ts` with P2B's tests unchanged; the plan key everywhere it is read
(`contentTranslationPlanKey`, `configBaseline`); the panel's client and first words. No settings column was
needed.

## 15. As built: what differs, and the proof

- One small module was needed after all: the call widget's `runtime-i18n-content.js` (its own texts on a
  switch; budget 1 KB, a line in the hash script and in `templateRules`). It loads only for a workspace whose
  call texts are published in another language. The chat widget has no new file.
- A switch of language in the page also re-reads what the visitor has open in the help tab: the article, the
  search and the category (`kbUI.reread()` in `runtime.js`); an answer asked in the language before is dropped.
- Help search and the articles offered over the composer are kept per language: after a switch the same words are
  asked again (`runtime-ext.js`, `runtime-late.js`).
- A person's unpublished draft whose original changed is outdated, and AI Translate still leaves it alone
  unless "again" is pressed (`contentTakenByAi`).
- The page is `src/pages/app/TranslationsPage.tsx`: every lazy page lives under `src/pages`.
- t2's topic chips have room for the dots of a label in another script than the panel's (a text nobody
  translated keeps its original).

Browser proof: `e2e/widgetContentLanguages.spec.ts` (hermetic: both brands, the six templates, the server's own
functions over fixed rows) and `e2e/contentTranslationFullStack.spec.ts` (the real server, database and panel in
both editions; only the AI provider and the visitor's site are stand-ins).

### 15.1 Where it is

| What | Where |
|---|---|
| Turn it on | Super Admin → Plans → the plan → "New widget and chat features" → "Content in Several Languages" (`content_translation`, off). Languages beyond the region's also need `widget_visitor_languages`; AI Translate also needs the plan's AI Assistant and a priced model |
| Languages | Super Admin → Widget settings → Widget templates → "Visitor languages" (the published ones); the workspace: its language setting on the Widget page |
| All texts | Widget → "Translations" beside its tabs (`/app/…/translations`), also from the help center; a "Translate" link beside each text's own field |
| An article, a category | Help center → the article → Translations; the category's dialog |

No feature flag and no settings column. Without the key, or with nothing published, `/config` and every other
answer are byte for byte as before.

### 15.2 Limits

- A field label or option of the call form that is **edited in place** keeps its id, so its old translation is
  served, marked outdated for the owner, until somebody looks (§5.1), unless a number or the like changed in it. Fields made
  before this phase keep their ids (`field_1`): one that is deleted takes its translations along.
- §5.1's comparison knows the original of now, not the one that was translated. Two numbers that changed places inside
  one sentence go unseen, and anywhere in the text where the translation has more or fewer lines or sentences; so does a code
  in small letters without a digit. An article over 200,000 characters shows its original after any change. A translation that converted a price or a calendar on purpose gives way at the first change of its original's
  words, and so does one that left a number out. Numbers said in words are read where the language's words are known
  (`answerFacts.ts`); a list shows an article's translated title although its text gives way when it is opened.
- Estimates and AI presses are counted per server process.
- An article is saved whole; two people on the same field get a 409, not a merge.
- The call widget fetches its content file with the page, only where call texts are published in another language.
- The AI provider was a stand-in in every test; no real iPhone or Safari was used. §13 lists what is left out.

### 15.3 Rollout and the way back

1. WebYar: dry-run 461d in `BEGIN … ROLLBACK`, apply it by hand, then merge. RESPOK: its migrator. Before it the
   panel says the page is not ready and visitors read the originals.
2. Check `/config` of a workspace (unchanged), then turn the key on for the plans the owner names, with `widget_visitor_languages` where
   visitors should read more than the region's languages.
3. Back: turn the key off (rows stay, originals are served at once), or deploy the older code, which reads
   neither table. Nothing has to be dropped; the call form's trigger is harmless without the code.
