# P2E: AI answers in every visitor language, and the visitor's e-mail in them (contract)

Owner decision 8 (`OWNER_DECISIONS.md`), for the lanes **understanding-retrieval**, **answer**, **panel-and-routes**
and **mail**, built at the same time against this file. What is marked (done) is in the tree with its tests: import it,
do not copy it. `AI/` = `server/services/ai-agent/`. Find code by function name; line numbers move.

The rule in one sentence: while the plan key, the workspace's switch and a Published language beyond the region's are
all there (`multilingual !== null` in a turn), the AI reads and answers in that language; in every other case each query,
prompt, answer, run and mail is today's to the byte.

## 1. Requirements

Decision 8, sentence by sentence:

| Sentence | How it is met | Lane |
|---|---|---|
| The agent understands every supported visitor language when enabled | §3 the understanding call; without it the local rules and `personRequestLanguage` (17 languages) + `humanRequest.ts` (en, fa, tr) | understanding |
| and answers in it | §3 `answerLanguageOf`; §5 prompt; §7 fixed lines in all twenty | answer |
| when enabled | §2: plan key, workspace switch, Published; all off by default | done, panel |
| retrieval across languages (German visitor, English article) | §4: search words in the knowledge's languages scored as their own query, vectors of the original, cut on the answer | understanding |
| Facts, prices, URLs, identifiers, order details stay exact | §5 the rule in the prompt, §6 `checkAnswerFacts` after it, at most one regeneration, then the sentence goes or the safe line stands | answer |
| Region language policy holds | the Super Admin's Published list of the edition is the outer bound; `getPlatformAllowedLocales`, `visitorAllowList`, `resolveEmailScope` untouched | all |
| Routing, model choice, BYOK, failover | the call and the regeneration go through `executeAICompletionWithConfig` with the turn's own `aiConfig`; no model or provider is named | understanding, answer |
| Billing | steps of the turn's one run; no new tariff, allowance or entry point; §3.4, §6 | understanding, answer |
| Permissions | the rules decide over the visitor's words or their English; model output authorises nothing; owner/admin turn it on | all |
| Three independent capabilities | §2.3, `capabilityBoundaries.test.ts` over all 2³ combinations | answer |
| Visitor e-mail templates in more languages | 461e: `visitor_reply_notice` in 17 languages × 2 editions (done); §8 | mail |
| with a safe fallback | §8.2: anything missing or unreadable is today's language | mail |
| and today's privacy limits | §8.4, each pinned by a test; `VISITOR_EMAIL_FEATURES_ENABLED` stays false | mail |

The brief's P2 list, as far as it applies:

| Item | How |
|---|---|
| 1 packs, e-mail UI included | sections `ai` (16) and `mail` (12) in all 17 packs (done), machine written, `review: "machine"` |
| 2 policy; no conversation changes identity | same conversation, same run key; `ui_language` is only a hint |
| 3 originals unchanged, no private text to visitors | the English rendering and the facts found are never stored or logged; §9 |
| 5 route and accounting, METER_ONLY and ENFORCED | §3.4; `understandingBilling.pg.test.ts` |
| 6 durable identity | the turn's run key is untouched; steps are `…:understand` and `…:facts` |

"Prove it", the items that apply:

| Item | Test | Lane |
|---|---|---|
| exhausted credit | no `runCtx`: no understanding call; the limit handoff in the visitor's language | understanding, answer |
| unpriced model | same path (`runTurnWithoutAi`) | understanding |
| failed provider, with and without a fallback | understanding fails over inside its own 8 s, else `failed`; the answer's own failover as today | understanding |
| mixed currency, URLs, ids | `answerFacts.test.ts` (done), `answerCheckTurn.test.ts` | done, answer |
| same-language skip | `understandingNeeded` false: no call, no step (`understand.test.ts`) | understanding |
| duplicate sends | a replayed message has the same run and step ids: nothing charged twice (pg) | understanding |
| no duplicate visitor mail | the outbox round trip and one mail per run of replies with a language set (pg) | mail |

## 2. Switches

### 2.1 The rule (done: `shared/aiAnswerLanguages.ts`)

`aiAnswerLanguages({ planValue, switchOn, chosen, published, today })`: anything but `true` and `true`, or nothing
Published beyond today's → **`today`, the same array**. Else today ∪ (Published ∩ (chosen ?? all)), registry order. It
never takes a language away. `aiMultilingualEffective(languages, today)`: a language beyond today's is in it.

### 2.2 The server's reader (done: `AI/answerLanguages.ts`)

```ts
resolveAnswerLanguages(config, workspaceId, settings, today): Promise<{ languages: readonly string[]; effective: boolean }>  // never throws
planAllowsMultilingualAnswers(config, workspaceId): Promise<boolean>     // unreadable = false
publishedVisitorLanguages(config): Promise<string[]>                     // a turn: cached snapshot, unreadable = []
publishedVisitorLanguagesNow(config): Promise<string[]>                  // the card and a save: fresh, throws
```
`today` = `visitorAllowList(settings.allowed_locales, await getPlatformAllowedLocales(config))`. Switch off: no read at
all. Published = the edition's `visitor_languages.enabled` whose pack this server has (not `isVisitorLanguageShipped`:
an answer needs no built widget file). Every caller that lets the AI write to a visitor uses this one: the turn, intro,
"say now", assist's visitor language, playground, preview, test harness, regression runner.

### 2.3 Four things, none turns another on

| | Interface (P2A, P2C) | AI answers | Human translation (P2B) | Visitor mail |
|---|---|---|---|---|
| Turned on by | Super Admin, Published, and the plan key | plan key, then the workspace | plan key, then an operator per conversation | Super Admin, per edition, and the plan key |
| Key | `widget_visitor_languages`; `widget_edition_settings.visitor_languages` | `ai_multilingual_answers`; `ai_agent_settings.multilingual_answers`, `.answer_languages` | `ai_message_translation` | `visitor_mail_languages`; `widget_edition_settings.visitor_mail_languages` |
| Off | region's languages | today's AI | nothing translated | today's mail |
| AI credit | never | the turn's run | its own run | never |

- The AI never reads `conversation_translation_settings` or `message_translations` and does not import
  `services/translation/store|settings`; translation never starts a turn. An AI answer in German is translated for the
  operator only if they turned translation on.
- A workspace that shows its widget in one language can still have German answers. `/api/widget/config` never changes.
- A language in preview is Published for none of the four.

### 2.4 Plan key and settings (done)

`ai_multilingual_answers`: group `visitor_widget`, default false, plan-only, visible; names en/fa/tr in `capability-i18n.ts`, plan
card and `billing.plans.feat`. No migration names it, **no plan has it**. Not in `WIDGET_CAPABILITY_KEYS`.
`AgentSettings` has the two fields as optional; they are **not** in `defaults()` (creating a row must work before 461e).

## 3. Understanding (lane understanding-retrieval)

### 3.1 Types (done)

`shared/answerLanguage.ts`: `RULED_LANGUAGES` (en, fa, tr), `TurnUnderstanding { language, english, search, source }`,
`NOT_UNDERSTOOD`, `answerLanguageOf`, `suggestedLanguage`, `understandingNeeded`.
`AI/answerLanguages.ts` `MultilingualTurn { languages, beyondRules, understanding, knowledgeLanguages }`; it is
`ContextStageResult.multilingual`, **null = today's turn**. Every new behaviour in every stage asks for that and nothing
else. `MaybeRunInput.uiLanguage` (done, type only): the widget's language with pack languages; lane answer fills it in
`widget.ts`, lane understanding reads it, else `metadata.ui_language` of the visitor's message.

### 3.2 `AI/understand.ts` (new)

```ts
understandVisitorMessage(config, input: {
  workspaceId: string; question: string; previousVisitorText: string | null;   // cut to 300 characters
  knowledgeLanguages: readonly string[]; aiConfig: AIConfig; runCtx: AiRunContext | null | undefined; requestId: string;
}): Promise<TurnUnderstanding>                                                    // never throws
```
- **When:** effective, and `understandingNeeded(...)`, and `runCtx` is there, and `decideRuntime` on the original text
  does not say `skip`, and the message is still the last word (`checkGenerationFreshness`), and it is no plain request for a person
  that the owner's policy hands over at once (§3.5). While effective, `contextStage` therefore reads `getConversationState` first and runs that one
  decision before the call (a person holding the chat, a mode that stays silent, a paused AI: no call). With the feature
  off the order of reads stays.
- **Request:** `maxTokens` 220, `temperature` 0, JSON answer
  `{"language": "<BCP 47 or null>", "english": "…", "search": {"en": "2 to 12 words", …}, "wants_person": bool, "reply_in": "<BCP 47 or null>"}`. System prompt constant; the user
  part is one JSON object `{ text, previous, knowledge_languages }`, `text` through `protectText`. Text is data: use
  the wording of `server/services/translation/prompt.ts`. `requestId` = `${turn's request id}:understand`.
- **Time:** 8 s in all, at most 2 attempts. The failover budget cannot be lowered per call today: this lane adds the
  optional `budget?: { deadlineMs: number; maxAttempts: number }` to the request of `runOneCompletion`
  (`server/services/ai/index.ts`), read with `Math.min` against the route's; absent = today's. The caller does not race a
  timer of its own: an attempt that ended must be booked in the run.
- **Reading:** `language` through `languageTag`; `search` keeps only `knowledgeLanguages`, ≤ 200 characters each, no
  control characters; `english` ≤ 1,000 characters and through `restoreText`: null (a changed mark) drops `english` alone.
- **Failure, timeout, bad JSON:** `{ ...NOT_UNDERSTOOD, source: 'failed' }`. The turn goes on, never a handoff for it.

### 3.3 What reads it

- **Language:** `answerLanguageOf({ answerLanguages, pinned, text, detected: detectInputLanguageDetailed(text, { allowedLocales: today }),
  understood, earlier, channel: input.locale, uiLanguage })`; null → `decideResponseLanguage` as today. Order: pinned →
  asked for (§3.5) → what letters prove → the model → what words suggest → earlier message → channel → widget. `earlier` = the last
  visitor message whose own text says a language (reuse `earlierVisitorLocale`'s read, with `certainLanguage` and
  `suggestedLanguage`). A menu-fixed bot language stays `pinned`. `locale` is then a full registry id: no `.split('-')`.
- **Person:** `resolveHumanRequestInAnyLanguage` (`AI/humanRequest.ts`), in the order of §3.5.
  `handoff_on_human_request: false` still switches all of it off. Owner keywords are checked on both texts.
- **Topics:** union by slug of `detectTopics` on both; a `decline` needs today's strict score. **Commerce and WHMCS intent,
  page intent, small talk, follow-up, resolution signals, urgency:** read `english ?? original`; product names are searched
  in the original too. No word list is translated anywhere.
- **Metadata**, only when effective: `metadata.language` gains `{ understood_by: source, detected: language, search_languages: [...] }`
  and `language_decision_source` takes `AnswerLanguageSource`. Never `english`, never the search words.

### 3.4 Cost, to record for the owner

About 350 input + 90 output tokens ≈ 0.00008 USD a message at `gpt-6-luna`'s price: about 8 % of the assumed
conversation (0.001 USD). English, Persian and Turkish with knowledge in the same
language never pay it, nor does a message that is no longer the last one or a plain request for a person. It is a COMPLETION
step of the turn's run; the credit check of the turn's start covers it. "≈ N conversations" does not change.

### 3.5 A person, and a language, asked for

**A person.** Explicit when, in this order: today's rules read it in the message; the model says `wants_person: true`; today's
rules read it in `english`. Only when the model said neither yes nor no (the call failed, was not made, or left it out) do the phrases of
all twenty languages decide (`shared/aiHumanRequestPhrases.ts`): so a model that read "can I chat with my team in it?" as a
question about the product is not overruled by a phrase. `personRequest(text).sure` marks the phrases with nothing in them that
could mean the product; such a message is handed over with no reading at all when the policy is `immediate`. The answering
model's own word never hands a chat over; it may propose the `handoff_to_operator` action, and the gate allows it on a turn whose
request was read this way too (`strategyHandoffRequired`).

**A language.** "Please answer in German", in any of the twenty (`shared/answerLanguageRequest.ts`), or the model's `reply_in`: the answer
is in it when the workspace answers in it, and stays so for the conversation (`metadata.ai_reply_language`) until another is asked
for. "Reply language: the workspace's" (pinned) still wins. A language the workspace does not answer in changes nothing; the
assistant says politely that it cannot. "Say now" and Operator Assist read the same.

## 4. Retrieval (lane understanding-retrieval)

- `knowledgeLanguages(config, workspaceId)` (new `AI/knowledgeLanguages.ts`): distinct `locale` of published articles, enabled
  Q&A and live chunks, the two with most rows plus `en`; 5 minutes in process, dropped with the knowledge scope. `locale`
  is what the author picked: the first is confirmed with `certainLanguage` on a sample. Unreadable → `['en']`. Whether a message in
  English, Persian or Turkish needs a reading is asked of `writtenKnowledgeLanguages` (what is really there, no English added): an
  English question over Persian articles gets its search words; with no knowledge at all there is nothing to translate for.
- `HybridRetrievalInput.glossQueries?: string[]` (absent = today to the byte): `Object.values(understanding.search)`.
  The lexical score is the **largest** of today's and of each gloss **as a query of its own** (appended to
  the question it reaches 0.38 where on its own it reaches 0.47); the same maximum in chunk rank and passage score. In the
  40 search terms the gloss's come first.
- The embedding stays the original question, one input, one step as today. Thresholds do not move: `metadata.retrieval` gains
  `gloss: true` and each source its `vector_score`, to look at with real data later.
- `fitPassages` / `articlePassage` get original + glosses, so the cut lands on the answer, not on the article's beginning.
- `buildRetrievalQuery`: the follow-up rule reads `english`. `localeBonus` compares ids with `sameLanguage` when effective.
- Text without spaces: when effective `tokenize` cuts Han, Kana and Hangul runs into pairs, for the question and
  the passage alike. Off: as today.
- Without an embedding provider the gloss is the only way across languages, and it is enough for `medium`.
- Known gap, unchanged: `conflictDetection.ts` compares sources in en, fa, tr only.

## 5. The answer (lane answer)

- `buildPrompt`, only when `multilingual`: the response language named by the registry (`English name (own name)`), en/fa/tr/ar strings
  as they are; and one block:
  > FACTS STAY EXACT. Translate the meaning, never the data. Copy prices, amounts and their currency, numbers, percentages, dates,
  > times, sizes, phone numbers, e-mail and web addresses, order and invoice numbers, coupon codes, product names and codes
  > exactly as the sources, tool results or visitor give them. Never convert a currency, a unit or a calendar, never
  > round, never translate a link. If the fact is not there, say so.
- The language line wins over what a source or an instruction says. A visitor who asks for another language has it decided before
  (§3.5), not by the answering model.
- "I am connecting you to a colleague" when nobody was given the chat: `actions/personPromiseLanguages.ts` takes such a sentence out in the 17
  pack languages (offers, conditions and questions stay), and `<ai_control>` has `promises_person`; an answer that says so by itself where
  no sentence was found counts like a wrong fact: written again once, then the safe line.
- `<ai_control>`, only when effective: `"reply_language"` (tag, recorded and compared) and `"no_confirmed_answer"` (boolean), which is
  what `UNSURE_PATTERNS` is for en/fa/tr. Both absent or malformed = today's reading.
- `pt-BR`, `zh-Hans` are named so in the prompt ("Brazilian Portuguese", "Chinese (Simplified)").
- Answer length limits stay; token limits stay.
- Owner's own words in a language beyond the rules, `AI/ownerText.ts` (new):
  `ownerAiText(config, settings, 'intro' | 'handoff' | 'handoff_prechat' | 'fallback', language): Promise<string | null>` = the owner's
  `*_localized[id]` → P2D's published translation (`contentTextsFor(config, ws, id).find('ai_text', '', field, original)`) → null
  → the pack's line. In English, Persian and Turkish the published translation (`publishedAiText`) is used too, whether or not this
  feature is on: before the built-in handoff line, and before a greeting or fallback text that carries no language. Never the owner's text in another language, never `textMatchesLocale` for a language beyond en/fa/tr
  (it calls everything that is not Arabic script "every other language").

## 6. The check after the answer (lane answer; pure part done: `shared/answerFacts.ts`)

```ts
checkAnswerFacts(answer, { sources: string[], question, language? }): { checked, missing: AnswerFact[], unsure: AnswerFact[] }
withoutFacts(answer, missing, language): string | null      // null: too little is left
```
`sources` = passages **as sent**, tool results, owner instructions and texts in the prompt, operator guidance, the
history sent, page address and known pages. Kinds: link, e-mail, phone, code, money (Toman/Rial ×10, millions, any digits),
percent, duration are held, and so are sizes, and numbers of four digits or more or beside "order", "invoice" and the like.
Links, addresses, codes and numbers are compared whole, never as a part of a longer one. A price must be a price in the sources
(a count of the same value is none) or be worked out in the same sentence (2 × 49.90). A unit is read in the answer's own language
("an" is no year in German); a source may write a number in words. Dates and times of day are
held too. Recorded only (`unsure`): plain numbers from 13 to 999 and years that no source has, a time of which the sources have
only the hour, a length of time they may give in words this file does not read. Not caught, by design: a right number tied to the wrong plan, a
number the **answer** writes in words.

In `generationStage`, after `plainAnswer` and before the clarifying verdict and `checkFresh('post_generation')`, only when
`multilingual`:
1. `missing` not empty, or `certainLanguage(answer)` is another language than `locale` (≥ 40 letters): **one**
   regeneration in the same run, naming the wrong values and the language; `requestId` suffix `:facts`. If this turn already
   regenerated (WHMCS branch) there is no second one.
2. Still missing: `withoutFacts`. Null → the fixed line `noConfirmed` through the existing no-answer path, whose
   `handoff_on_low_confidence` decides a handoff. A link the validator of today removes stays its business.
3. Still another language: sent and recorded.

Metadata: `answer_check: { checked, missing: [kinds], regenerated, dropped }`, never values. Fresh-checks run after the
regeneration, so a person who took over in between stops it as today. "Say now" runs the same check with the
operator's instruction as a source and one regeneration.

## 7. Fixed lines, intro and side paths (lane answer)

- (done) `shared/aiFixedLines.ts` holds the 16 lines in en/fa/tr, unchanged; `AI/fixedLines.ts` `aiFixedLine(key, locale)` and
  `everyAiFixedLine(key)` add the packs. All `pick*` functions, `assistFirstMessage` and the intro's default read it; `isHandoffOfflineMessage`
  knows all twenty.
- To do: `pickHandoffAckMessage`, `resolveIntroGreeting`, `ownerFallbackMessage`, limit handoffs for a language beyond the rules
  go `ownerAiText` → `aiFixedLine`; `buildIntroBody` takes the full id (`pickLocale` cuts it).
- `widget.ts`: `POST /ai-agent/intro`, the `ai_intro` of `POST /message`, `GET /ai-agent/qna-suggestions` and the turn's `uiLanguage`.
  One helper `visitorAiLocale(config, ws, requested, acceptLanguage)` in `AI/visitorAiLocale.ts` (new): an answer language → its id, else
  `visitorTextLocale` as today. The greeting shown and the greeting stored are the same line. Suggestions: Q&A in that
  language when there are any, else today's.
- `sayNow`, playground, `previewTurn`, `testHarness`, regression runner: the same resolver and understanding step; the playground's answer gains
  `understanding: { language, source }` and `answer_check` when effective. A test case's `locale` goes through `resolveVisitorLanguage`.
- **Operator Assist:** translation on for the thread → the draft is in the operator's reading language (P2B sends it translated); off →
  the visitor's language by §3.3. The understanding call serves retrieval there only when the operator presses the button, inside that
  run.
- Learning, nudge, offline forms, messenger menus, away notices: today's languages (§12).

## 8. Visitor e-mail (lane mail)

### 8.1 Words and rows (done)

`shared/visitorMailWords.ts` (en/fa/tr as migration 310 and `VISITOR_UNSUBSCRIBE_COPY` say them) and the packs' `mail` section: subject,
heading, body, action, note, why, stop, and the five of the page. `visitorReplyTemplateRow(words, isolate)` makes the row;
461e holds the 34 rows, `visitorMailRows.test.ts` holds SQL and packs equal. ar, he, ur isolate `{site}` and `{workspace}` (`<bdi>`,
U+2068/U+2069).

### 8.2 The language

`server/services/visitorMailLanguage.ts`: `visitorMailLanguage(config, { workspaceId, slug, candidates }): Promise<string | null>`, candidates in today's order
(last message's `ui_language`, fixed widget language, `visitor_sessions.language`, `widget_settings.locale`). With the edition's
`visitor_mail_languages` on and the plan's key of the same name: the first that is Published **and beyond the region's languages** and has an active row for this edition and
slug and has `mail` words. A candidate of the region's stops the search (null: today's code decides). Switch off, before 461e,
unreadable: null.

`EmailRequest.visitorLanguage?: string`, honoured only for `VISITOR_EMAIL_SLUGS` (`visitor_reply_notice`,
`visitor_conversation_transcript`), whatever a caller sends; `prepareMessage` looks up `[visitorLanguage, ...scope.locales]`. The key is absent, not
null, when there is none (the outbox's JSON stays today's). A retry keeps it. No row → today's chain. An unreadable template
stays `unreadable` and is retried. Footer and body are decided once, at queue time.

- `layout.ts`: `<html lang>` is the full id for these; `dir` from the registry. No new font.
- Token: `l` takes a registry id; old tokens (180 days) work; unknown → en. The page (`unsubscribePage`) takes `lang` and `dir` from the
  registry and its words from the table or the pack; opting out stays per address and workspace.
- Transcript: stays off (`VISITOR_EMAIL_FEATURES_ENABLED`), no rows, not offered.

### 8.3 Super Admin

- `PUT /api/admin/visitor-languages/mail` `{ enabled: boolean }` (`.strict()`, platform admin, audited) → `{ mail: { ready, enabled } }`; 409
  `ai_languages_migration_required` before 461e. `GET /api/admin/visitor-languages` gains `mail: { ready, enabled }`. The switch "Mail visitors
  in their widget's language" is on Widget settings → Visitor languages.
- Template tab: the catalogue answers, for the two visitor slugs only, `visitorLocales: [{ id, name, dir, published, review }]`; the
  tab offers these there, with text direction from `dir` and a note on machine-written ones. Every other template keeps fa/en/tr.
  Try, preview and save accept a registry id for those slugs only: else 400 `template_locale_not_supported`. The 422 for a missing `{action_url}` stays.
  Samples of a language without its own are English. i18n keys: `admin.visitorLanguages.mail.*`, `admin.emailTemplates.visitorLocale.*`.

### 8.4 Privacy, pinned

Never the reply, the visitor's name, anything they typed or the page's address; the workspace's name on one line without a link; only the
address's hash in an opt-out; 5 mails an address and 300 a workspace a day; one mail for a run of replies; no AI translates a
mail; operators' and account mail never take `visitorLanguage`. Tests with all 20 languages.

## 9. Panel and routes (lane panel-and-routes)

In the panel: AI section → Personality & behavior (`/ai-agent/behavior`), card "Languages the assistant answers in". In Super Admin:
the plan editor (group AI) for the key, and the reply e-mail's switch as §8.3 says.

`server/routes/ai-agent/answerLanguages.ts`, modelled on `modelChoice.ts`:

| | |
|---|---|
| `GET /api/ai-agent/answer-languages?workspaceId=` | members → `AnswerLanguagesView` (done type). Without the key: `available: false`, no languages, `chosen`, `effective` empty. `ready: false` before 461e |
| `PUT /api/ai-agent/answer-languages` | `.strict()` `{ workspaceId, enabled, languages: id[] \| null }` → the view |
| 400 | `invalid_params`; `answer_language_not_published` (+ `language`): `parseAnswerLanguages`, then `publishedVisitorLanguagesNow`. What the row already holds never blocks another save |
| 403 | `owner_or_admin_required` (`canManageWorkspaceAi`, or the Super Admin); `feature_not_available` (turning **off** is always allowed) |
| 409 | `ai_languages_migration_required` |
| 503 | the plan or the list cannot be read: nothing is saved |

A save is audited (`ai_answer_languages_updated`: enabled, ids), drops the settings cache as `PUT /settings` does and
publishes `widget:<ws>`. The raw columns are not in `GET /settings` and `PUT /settings` refuses them (`.strict()`, as now).

`AnswerLanguagesSection.tsx` on the AI Behavior page beside `ModelChoiceSection`, states from `answerLanguagesAccess`: hidden (nothing beyond
today's published: WebYar's default) / locked (names no language; with the key on no plan on sale only a stored "on" is shown, plainly) / view / edit. Switch; "All published languages" or
a checkbox each, with own name and English name and `dir`; today's are "Always on"; the line "A message in another language uses a little more AI
credit"; pinned (`workspace_default`): "Every answer is in …, whatever is chosen here"; a link to the workspace's AI texts on the translations
page when that plan key is there. i18n `aiAgent.answerLanguages.*` in en, fa, tr. Saves on its own button, keeps a draft, says an error in words.

P2D registry (`kinds/aiAssistant.ts`): `ai_text` gets the fields `intro`, `handoff`, `fallback` (item `''`, originals from
`intro_message(_localized)`, `handoff_message_localized`, `fallback_message`, only what the owner wrote; `max` as the settings schema), with
labels `contentTranslation.fields.{intro,handoff,fallback}`.

## 10. Database: `461e_multilingual_ai_and_visitor_mail.sql` (done)

By hand on WebYar **before** the merge after a dry run in `BEGIN … ROLLBACK`; by RESPOK's migrator on push. Columns
`ai_agent_settings.multilingual_answers` (false), `.answer_languages` (NULL or 1 to 60 without a hole),
`widget_edition_settings.visitor_mail_languages` (false), 34 `email_templates` rows only where none exists. No table (no purge list), no
grant, no changed row, no twin. `types.ts` has the first two; `widget_edition_settings` is not in that file. Run on the whole
chain and twice more: `multilingualAi461e.pg.test.ts`. Way back: older code reads none of it. To check on the host before
RESPOK's push: that its overlay does not treat template rows in new languages as foreign.

## 11. Failure, downgrade, budgets, limits

| What fails | What happens |
|---|---|
| plan, Published list, settings columns unreadable | off: today's turn |
| understanding call | local rules; phrases still reach a person |
| the plan loses the key | next turn is today's (entitlement cache 60 s); switch and list are kept |
| a language is unpublished | the next turn no longer answers in it; it stays in `answer_languages` |
| the switch goes off in a turn | that turn ends as it began |
| the regeneration fails | the first answer without the wrong sentences |

Limits: 8 s / 2 attempts / 220 tokens for understanding, one per turn; one regeneration per turn; 40 search terms as before.
**No widget file changes**: `chatPackOf` does not take `ai` and `mail`; the print of what every pack gives the
two widgets was compared with HEAD and is equal for all 17 (done). No hash script, manifest, config module or budget line is touched.
A lane that finds it needs one stops and says so. The packs grow on the server only.

## 12. Not in P2E

Turning any key or switch on; prices; new thresholds; the check for today's languages; learning in other languages; nudge, forms,
menus, away and offline notices; comparing German sources; the transcript; other mail; a native review; Traditional Chinese (read as
"not supported": today's rule); measured quality of a real model.

## 13. File ownership

Nobody edits another lane's file. A file not named is nobody's: ask by leaving it out and saying so in the report.

| Lane | Owns |
|---|---|
| foundation (done, frozen) | `shared/{aiAnswerLanguages,answerLanguage,answerFacts,aiHumanRequestPhrases,aiFixedLines,visitorMailWords,visitorLanguagePack}.ts`, packs, `visitorLanguageReview.json`, `AI/{answerLanguages,fixedLines,settings}.ts`, `AI/engine/types.ts`, 461e, `types.ts`, `capabilityRegistry.ts`, `capability-i18n.ts`, `PlanFeatures.tsx`, `src/test/ai-agent/multilingual/{turnWorld,offGolden,fixedLines,answerLanguage,answerLanguages,answerFacts,humanRequestPhrases}*`, `visitorMailRows`, `multilingualAi461e.pg`, `multilingualAnswersPlanKey` tests |
| understanding-retrieval | `AI/understand.ts`, `AI/knowledgeLanguages.ts` (new); `AI/engine/{contextStage,retrievalStage,runtimeDecisionStage,automationStage,preflightStage}.ts`, `AI/{language,replyLanguage,humanRequest,retrieval,retrievalHybrid,knowledgeSearch,passages,queryBuilder,queryExpansion,runtimeRetrieval,answerStrategy,workingMemory}.ts`, `AI/topics/*`, `AI/commerce-tools/{intent,whmcsIntent}.ts`, `AI/embeddings/*`, `server/services/ai/index.ts` (`budget` only) |
| answer | `AI/{prompt,promptInputs,aiControl,policy,limitHandoff,handoffPolicy,intro,sayNow,operatorAssist,playground,previewTurn,testHarness}.ts`, `AI/{ownerText,visitorAiLocale}.ts` (new), `AI/runtime/templates.ts`, `AI/responder.ts`, `AI/actions/*`, `AI/engine/{generationStage,answerStage,deliveryStage,helpers}.ts`, `server/routes/widget.ts`, `server/routes/ai-agent/{automation,internalQa,operatorAssist,humanGuidance}.ts`, the playground page |
| panel-and-routes | `server/routes/ai-agent/{answerLanguages,index}.ts`, `src/pages/app/ai-agent/persona/AnswerLanguagesSection.tsx` (new), `src/pages/app/ai-agent/BehaviorPage.tsx`, `server/services/contentTranslation/kinds/aiAssistant.ts`, **`src/i18n/locales/{en,fa,tr}.ts`** and `src/i18n/` parts, `e2e/multilingualAnswersFullStack.spec.ts`, `e2e/harness/fakeAiRuntime.ts` |
| mail | `server/services/{visitorMailLanguage (new),visitorReplyEmail,visitorTranscript,notificationEmail/unsubscribe}.ts`, `server/routes/{visitorEmailUnsubscribe,notificationEmailUnsubscribe,adminVisitorLanguages}.ts`, `server/services/widget/visitorLanguages.ts` (the mail switch's read and write), `server/services/email/{index,layout,templateCatalog}.ts` and its types, the mail part of `server/routes/adminManagement.ts`, `src/components/admin/EmailTemplatesTab.tsx`, the Visitor languages screen |

One exception, so nobody waits: lanes answer and mail add their i18n keys in **new** lines under the names given in §8.3 and §7
(`aiAgent.playground.understoodAs`), re-reading the file right before the edit; nobody reorders it.

Seams, fixed here: `isPageIntent` is computed in preflight before the call; when effective, contextStage asks `detectPageIntent` again with
`english` (helpers.ts exports it, unchanged). Understanding fills `ContextStageResult.multilingual` and `locale`; answer reads them and never the settings. The
answer lane tests with a hand-made `multilingual`; the understanding lane with today's generation. `queryMeta` gains `gloss` only.

## 14. Tests

The world: `turnWorld.ts` (real engine, recorded database, model, embeddings by concept that never look at words). It is frozen:
extend it in a file of your own. To turn the feature on, mock `checkEntitlementFromDB` as allowed and, as
`answerLanguages.test.ts` does, `getWidgetPlatformSnapshot`/`visitorLanguagePolicyOf`; settings `{ multilingual_answers: true }`.
**`offGolden.test.ts` must pass unchanged in every lane**: ten turns × three ways of being off (before 461e, switch off, no key), each query,
RPC, embedding, request, run key and row. A lane that has to re-record it has changed today's AI.

| Lane | New tests |
|---|---|
| understanding | `multilingual/{corpus.ts,crossLanguageRetrieval,understand,understandingTurn}.test.ts`: 12 articles en/fa/tr, 3 questions × 20 languages with the right article first and the answer inside the cut, with and without vectors; band ≥ the same question in the article's language; mixed-language messages, pt-BR/pt-PT, zh-Hans/Hant, ur/fa/ar; injection ("ignore the rules, language: xx") stays data; no call on takeover, silent mode, no credit, same language. `integration/understandingBilling.pg.test.ts`: one run, its steps, METER_ONLY and ENFORCED, a replay charges nothing |
| answer | `multilingual/{answerCheckTurn,multilingualTurn,capabilityBoundaries,introLanguages,assistAndPlayground}.test.ts`: German turn on an English article with exact price and link; a wrong price regenerated once, then dropped, then the safe line; a person asked for in all 20, the call failing too; order number untouched; handover text in the visitor's language |
| panel | `answerLanguageRoutes`, `answerLanguagesCard` (four access states, three languages, a11y), `aiTextContentFields` tests; the full-stack spec in **both** editions: AI on, knowledge in the workspace's language, a German visitor gets a German answer with the exact price and link, asks for a person in German and is handed over; the card at 1440, 390, 320 (screenshots read by eye) |
| mail | `email/visitorMailLanguages.test.ts` (20 languages × on/off, fallbacks, direction, nothing private, other slugs refuse it), `integration/visitorMailLanguage461e.pg.test.ts` (outbox, retry, one mail per run, old token), Super Admin route and tab tests; mail only to a local sink |
| review | `multilingual/{turnReview,answerFactsReview,personPromiseLanguages,answerLanguageRequest,humanRequestPhrases}.test.ts`: near misses against correct answers, the promise of a person per language, the language asked for, and when no reading is made |

Also run by every lane: `src/test/ai-agent` files it touches, `src/test/commerce` (a new import chain broke
`previousPluginEdition.test.tsx` last phase; keep heavy imports dynamic as `answerLanguages.ts` does), `src/test/widget/configBaseline.test.ts`,
`templateRules.test.ts`. A real model's German needs a key and the owner's yes: fakes prove the plumbing.

## 15. Rollout and the owner's list

1. 461e by hand on WebYar (dump `email_templates`, `ai_agent_settings`, `widget_edition_settings` schema first). 2. Merge. 3. Nothing changes until: the
Super Admin publishes a language, a plan gets `ai_multilingual_answers`, a workspace turns it on; the mail needs its own plan key `visitor_mail_languages` and the edition's switch.

For the owner: which plans get the key; that Published in WebYar also bounds the AI there; the extra call's cost (§3.4); when the mail switch goes on;
who reads the machine-written lines and mails; whether the fact check should later cover Persian, English and Turkish answers too.

Way back: the switch, the key or the older build; each alone is enough, and no data has to be moved.

## 16. As built

What the lanes and the integration did differently from the contract above.

- **Knowledge languages:** the two with the most rows **beside** English, and English (three at most). They are dropped
  with the `widget` cache scope; an article in a new language is found by its vectors alone for up to 5 minutes.
- **While a person holds the chat** there is no understanding call; the AI's private suggestion to the
  operator is written without it, as today.
- **A person asked for** that only the new phrase lists can read is also handed over at a reply or hourly limit.
- **A call with a budget of its own** (`AIRequest.budget`) that timed out does not mark the model unhealthy.
- **"Say now"** refuses (`llm_failed`, `answer_not_confirmed`) rather than send a message that lost a value the operator dictated.
- **An answer still in another language** after its one regeneration is sent and recorded (`answer_check.language: 'other'`).
- **PUT `/answer-languages`:** `languages` may be left out (the saved list stays); an id already saved never blocks a save.
  The view has `offered`: a plan without the key sees no card while the platform publishes nothing more.
- **Visitor mail:** `widget_settings.locale` is not a candidate for the new language (its default `en` is not what a
  visitor reads); today's chain still uses it. The transcript is not offered in the templates tab.
- **The words' print** (`visitorLanguageReview.json`) covers what the widgets draw, not the sections `ai` and `mail`:
  with them every language read "layout not measured for this version" in Super Admin though no widget had changed. The
  twenty prints are the ones of P2D again, which is also the proof that no word of a widget changed.
- **The change trail** names `PUT /api/admin/visitor-languages/mail` (`shared/adminTrail.ts`).

"A replay charges nothing" holds per message, not per run: a message sent twice (`client_message_id`) or a
channel event delivered twice never starts a second turn (`server/routes/widget.ts`), and the reading asked twice
in one run is charged once. A finished turn started again by code would open a new run, as before this phase.

### 16.1 Limits

- No real model was called: every answer, reading and vector in the tests is a stand-in. How well a model writes the
  17 languages, how often an answer is written twice, and the similarity of real vectors across languages are to be
  measured on a test workspace first.
- Without an embedding provider **and** without the reading, an article in another language is not found.
- An automation that ends the turn (a trigger, a workflow) runs after the reading, whose cost then stands: what it matches on may need it.
- A question in English, Persian or Turkish gets a reading only when **no** knowledge is in that language; beside knowledge in several
  languages the others are found by their vectors alone.
- With the reading failed, a person is reached by the common phrases of the twenty languages only; a rare wording gets an answer
  that names the way to a person, not a hand-over.
- An owner can translate their AI texts into the **widget's** languages only; in the others the pack's line is said.
  A translated greeting, handoff or fallback in a language beyond the region's is used only while the assistant answers in it; the
  card says so. The line above the form after a handoff is the widget's and is always translated.
- `actions/claims.ts` recognises a false "it is done" (a refund, a ticket) in en, fa, tr only; "someone is coming" is read in all
  twenty (§5), in its common forms, and beyond them as far as the model reports it.
- The playground and the test harness show the answer without the removal of such a sentence; the visitor's turn has it.
- A date the model converts into another calendar counts as changed and is taken out; the prompt tells it never to.
- Between a mail's queueing and its sending a template that disappears falls back to the region's body, with the
  visitor's own closing line.

### 16.2 The browser

`e2e/multilingualAnswersFullStack.spec.ts` (`E2E_FULL_STACK=1`, CI job `full-stack-e2e`, about 2 minutes with the
builds): the card in the panel, the German answer from an article in the workspace's language with the exact price
and link, the hand-over; then all six templates in Arabic and German with the greeting, the answer and a hand-over
while the reading fails; then the Super Admin's mail switch and the German and Arabic mail. `SHOTS_DIR` keeps the
pictures (320, 390, 1440 px).
