# P2A: visitor language packs, policy and selector

Items 1 and 2 of the brief's P2, for the chat widget and the call widget on
both brands, as built (2026-12-25; local, not deployed). Translation of messages
(items 3 to 6) is P2B and is not built.

| | |
|---|---|
| Super Admin | Widget settings → Widget templates tab → "Visitor languages": the list, its order, the fallback. Per edition |
| Workspace | Widget → Appearance → Language: Automatic or one fixed language; on Automatic, "Languages visitors can choose". The language field needs `widget_appearance`, as before; the visitor languages need `widget_visitor_languages` |
| Call center | Call center → Settings and Super Admin → Call center: the widget's language lists, bounded by the same Super Admin list |
| Plan keys, flags | `widget_visitor_languages`, for the chat and the call widget (since decision 13; `PLAN_SWITCHES.md`). Without it: the region's languages |
| Off by default | an empty list is off, and it is the default |
| Migration | `449_widget_visitor_languages.sql`, before the code |

Nothing set up by the Super Admin = today: same languages, same config bytes,
same `runtime-en|fa|tr.js` file names (`src/test/widget/configBaseline.test.ts`).

## 1. How each requirement is met

| Brief | How |
|---|---|
| 1. Packs apart from dashboard locale, currency, model | A registry of its own (§2). No lookup reads `locales.ts`, billing or AI settings |
| 1. 20 complete packs | en, fa, tr stay in the widget's files; 17 JSON packs (§3). A missing or English word fails the build and a test (§4) |
| 1. BCP 47, fallback, direction | `resolveVisitorLanguage`, `preferredVisitorLanguage`, `dir`, `intl` (§2), tested against `Intl` |
| 1. Region/script tags without filename collisions | File name = the id in lower case, whole (`runtime-pt-br.js`, `zh-hans.json`), one per language, tested |
| 1. Chat, call, forms, screen readers, email UI, relative dates, errors, fallback | The nine sections of a pack: 639 words, every one a visitor can read (§3) |
| 1. Placeholders, plurals, punctuation, truncation | `packProblems` (§4), pack quality test, browser check (§12) |
| 1. No English filling | `sameAsEnglish` with a reason per word, else a failure |
| 2. Today's languages by default | Default list empty = off |
| 2. Visitor-only list and fallback, workspace bound to it | `widget_edition_settings.visitor_languages`, `widget_settings.widget_languages` (§5) |
| 2. WebYar Persian-only, regional lock | iran's list is its own row, empty until the Super Admin names a language; the AI, e-mails and dashboard keep the region's list whatever it says |
| 2. Testable in both editions, no production change | A row in a local database, or the fixtures of `visitorLanguageConfig.test.ts` |
| 2. Dashboard and non-widget rules kept | `shared/panelLanguages.ts` and `getPlatformAllowedLocales` are not touched |
| 2. Deterministic resolution | One function, `widgetVisitorLanguage` (§5.3) |
| 2. Selector only when meaningful | `config.language.options` exists only with two or more, the workspace on automatic (§5.2, §7) |
| 2. Just the selected pack | `runtime-<file>.js` holds one language; a switch loads one `runtime-i18n-<file>.js` (§3.3) |
| 2. Identity never changes on a switch | In-place relabel (§7.3), proven in a browser (§12) |

"Prove it" of P2:

| Item | Phase |
|---|---|
| German visitor → Turkish operator → German visitor | P2A: the visitor reads the whole widget in German, the operator's messages arrive unchanged. The translation: P2B |
| English ↔ Persian | P2A: a switch both ways in the middle of a thread (LTR ↔ RTL). Translation: P2B |
| Exactly one canonical message per send | P2A: a send in flight across a switch keeps its `client_message_id` and is one row (§7.4). Its translation variants: P2B |
| Delayed result arriving in a different thread | P2A: a late `/config` answer of an older pick is dropped (§7.3). Translation results: P2B |
| Manual correction, mixed currency and URLs, agent switching, same-language skip, exhausted credit, unpriced model, provider failover, duplicate sends of a translation, no duplicate billing or visitor mail | P2B; P2A makes no AI call, no charge and no mail |

## 2. The registry (`shared/visitorLanguages.ts`)

```ts
interface VisitorLanguage { id; file; dir: 'ltr'|'rtl'; intl; name; english; short; script }
```

| id | file | intl | dir | | id | file | intl | dir |
|---|---|---|---|---|---|---|---|---|
| en | en | en-US | ltr | | ru | ru | ru-RU | ltr |
| fa | fa | fa-IR | rtl | | uk | uk | uk-UA | ltr |
| tr | tr | tr-TR | ltr | | pl | pl | pl-PL | ltr |
| ar | ar | ar-u-nu-latn | rtl | | hi | hi | hi-IN | ltr |
| de | de | de-DE | ltr | | zh-Hans | zh-hans | zh-Hans-CN | ltr |
| fr | fr | fr-FR | ltr | | ja | ja | ja-JP | ltr |
| es | es | es-ES | ltr | | ko | ko | ko-KR | ltr |
| it | it | it-IT | ltr | | he | he | he-IL | rtl |
| pt-BR | pt-br | pt-BR | ltr | | id | id | id-ID | ltr |
| nl | nl | nl-NL | ltr | | ur | ur | ur-PK | rtl |

(The file is the source of truth for `intl`.)

- A tag becomes an id: case and `_` ignored; region dropped (`de-AT` → de);
  `iw` → he, `in` → id; every `pt*` → pt-BR; `zh`, CN, SG, Hans → zh-Hans;
  Traditional Chinese (Hant, TW, HK, MO) → none, so the next preference. In an
  `Accept-Language` header a bare `zh` after such a tag is the browser's own
  shortening of it (Chrome sends `zh-TW,zh;q=0.9,en;q=0.7`) and is passed over
  too; only a tag that names Simplified (`zh-CN`, `zh-Hans`) is read as that.
- **Digits**: Persian digits for `fa` only. CLDR's default for `ar` differs by
  country and for `ur` is Latin; Arabic is pinned to Latin so a number on
  screen and one inside a pack's text look the same.
- **Digits a visitor types** are read from any of these languages' keyboards:
  Persian, Arabic, Devanagari and full-width ones become ASCII, in a number's
  own field with the full-width `+ - ( ) .` and the dash a Japanese keyboard
  gives: `shared/asciiDigits.ts` on the server, and the widget's forms, emoji
  search and cart. The help search asks the database for a number in three
  writings (`kbSearchTerms`), because `kb_search_fold` (280a) folds the Persian
  and Arabic ones only.
- **Instant answers in Chinese, Japanese and Korean**, where words are not set
  apart, look for pairs of characters, as the AI's own search does (`denseWords`
  in `server/services/knowledge-base/widgetSuggest.ts`).
- Built-in = en, fa, tr (`BUILT_IN_VISITOR_LANGUAGES`); the rest are "pack
  languages" (`isPackLanguage`). P2B may use the registry for its languages.

## 3. Packs

### 3.1 The file

`shared/visitorPacks/<file>.json` (`VisitorLanguagePackFile`,
`shared/visitorLanguagePack.ts`):

```json
{ "id": "de", "review": "machine",
  "sameAsEnglish": { "core.email": "the same word in German" },
  "units": ["Min.", "Sek."],
  "core": {}, "t1": {}, "t1x": {}, "t2": {}, "t2x": {}, "csat": {}, "loader": {}, "server": {}, "call": {} }
```

| Section | What | Read from |
|---|---|---|
| `core` | chat Core: composer, thread, forms, errors, help, calls in chat, home, queue, emoji and selector words | `runtime.js` blocks |
| `t1`, `t2` | the templates' own words | `presentation-t1.js`, `-t2.js` |
| `t1x`, `t2x` | their late screens (transcript by e-mail, waiting), without the rating | `presentation-*-x.js` |
| `csat` | the rating, once for the three renderers | `presentation-default.js` CSAT |
| `loader` | nudge, unread, launcher labels | `loader.js` |
| `server` | `launcher, welcome, pill, availOnline, availOffline, topicContact` | server tables |
| `call` | the call center widget, core and panel | `public/call-widget/runtime.js` |

The reference is read from those files (`readWidgetWords`), never copied: a new
English word in the widget makes every pack incomplete, and the build says so.
Whoever adds a word later adds it to the 17 packs in the same change.

`review` stays `"machine"`: these packs were written by a machine and wait for a
native reader. Only that reader sets `"native"`. Never claim otherwise.

### 3.2 The translators' tool

```sh
node scripts/widget-packs.mjs template de > /tmp/de.json   # every key with its English
node scripts/widget-packs.mjs words core                   # en / fa / tr side by side
node scripts/widget-packs.mjs check de fr                  # every problem of the named packs
```

### 3.3 What a build makes

- Chat (`chatLanguageFiles`, called by `scripts/widget-hash.js`):
  `runtime-<file>.<hash>.js` for a pack language = its words + the runtime with
  none of its own; `runtime-i18n-<file>.<hash>.js` for **all** languages (en, fa
  and tr: their `core`), used by a switch. Each fills
  `window.__gs_i18n[id]: ChatLanguagePack { dir, intl, core, words?: { default, t1, t2 } }`.
- Call (`callLanguageFiles`): `runtime-i18n-<file>.js` filling
  `window.__ccw_i18n[id]` with the `call` words plus `_dir` and `_intl`.
- An invalid pack fails the build. A missing file does not: that language is
  "not shipped" and never offered (`isVisitorLanguageShipped`). Completeness of
  the set is the pack test's (`visitorPacks.test.ts`).

## 4. Rules of a pack (`packProblems`)

1. Every key, no unknown key, no empty text, the English placeholders exactly
   (`{s}` of t2's `helpSub`, `arts`, `found` is an English plural: leave it out).
2. No `<`, `>`, control character, or space at an end where English has none.
3. Equal to English only if named in `sameAsEnglish` with a reason; a reason for
   a word that is not equal is refused too. `B`, `KB`, `MB` and the example
   address are exempt.
4. Width: at most 1.6 × English + 4 (never under 12) up to 24 letters wide,
   2.2 × above, or what Persian or Turkish already uses. CJK signs count two.
   Aim at 1.3 × for buttons.
5. The 20 counted sentences (`COUNTED`) use no plural category: word them so
   nothing changes with the number ("Статей: {n}") or put an unchanging unit
   from `units` after it ("{n} мин"). Languages without plurals are free.
   The widget therefore needs no `Intl.PluralRules` at run time.
6. Style: short, natural, formal-neutral (Sie, vous, usted, Lei, вы); infinitive
   or noun on buttons where the language does so. Punctuation: `؟ ، ؛` in ar and
   ur (ur ends a sentence with `۔`), full-width `？！，。：` in zh-Hans and ja, NBSP
   (U+202F or U+00A0) before `? ! : ;` and inside « » in fr, `¿ ¡` in es, `।` in
   hi, one-sign ellipsis `…`. No bidi control characters: the widget isolates.
7. The same term everywhere in a pack: conversation, team, help center, article,
   call, callback, attachment. Brand names are never in a pack.

## 5. Server

### 5.1 Storage: `449_widget_visitor_languages.sql`

- `widget_edition_settings.visitor_languages jsonb NOT NULL DEFAULT '{}'`
  (object, at most 4 kB): `{ "enabled": [ids], "fallback": id|null }`.
- `widget_settings.widget_languages text[]`: NULL (all of the platform's) or 1
  to 60 ids. `widget_settings.widget_language` keeps `auto` or one id.
- `call_center_settings` and `platform_call_center_settings`
  `.widget_default_locale`: any language tag instead of en/fa/tr.
- No table (no purge list), no function, no grant, no data written.

Plan key: `widget_languages`, and a pack language in `widget_language` or in the call
widget's lists, need `widget_visitor_languages` (decision 13). en, fa and tr stay under
`widget_appearance`.

### 5.2 `config.language`

Only while the list is on; absent otherwise. In `/config`, `/bootstrap` and
`/boot`.

```ts
language: {
  id: string; dir: 'ltr'|'rtl'; intl: string;
  loader?: Record<string,string>;   // a pack language's `loader` words
  options?: { id; name; dir }[];    // two or more, this one included; absent = no selector
  packUrl?: string;                 // this language's runtime-i18n file; with options
  styleUrl?: string;                // runtime-lang.css; with options
}
```

With it: `config.locale` and `widgetLanguage` may be any registry id (exact
case, `pt-BR`), `runtimeUrl` is the pack language's runtime, `modules.lang` is
`runtime-lang.<hash>.js` (with `options` only), and `welcomeMessage`,
`launcherText`, `availability.labels`, the operator's name when a profile has
none and the contact topic speak it. Texts the owner wrote stay as written.
`poweredBy.text` is `''` for a pack language: the widget's own word is used.

### 5.3 Which language (`widgetVisitorLanguage`)

Offered = the platform's list in its order, ∩ what this build ships, ∩ the
workspace's own (all of them when that intersection is empty).

1. The workspace's fixed language, when the platform offers it (its own list
   does not matter); no selector then. One the platform no longer offers: 4, 5.
2. The visitor's pick, `ui_language` (body of `/boot(strap)`, query of
   `/config`; at most 35 characters; a pick not offered is ignored).
3. `Accept-Language` by q-value, past what is not offered; then the workspace's
   `locale`.
4. The platform's fallback.
5. The first language offered.

A list that is empty, unreadable, or before migration 449: off, as today. The
last good list is kept for a failed read.

### 5.4 Super Admin routes

`server/routes/adminVisitorLanguages.ts`, mounted in `admin.ts` at
`/visitor-languages` (`requirePlatformAdmin`, the edition from `getPlatformEdition`, 503 unknown).

- `GET /api/admin/visitor-languages` → 200
  ```ts
  { edition, ready: boolean, enabled: string[], fallback: string|null,
    languages: { id, name, english, dir, builtIn: boolean, shipped: boolean, review: 'machine'|'native'|null }[],
    regionLanguages: string[],   // what the widgets speak while the list is empty
    updatedAt: string|null }
  ```
- `PUT` `{ enabled: string[], fallback: string|null }` (strict) → 200, the GET
  body. 400 `Invalid input` + `issues`; 400 `visitor_language_unknown`; 400
  `visitor_language_fallback_not_enabled` (both from
  `parseVisitorLanguagePolicy`); 409 `visitor_language_not_shipped` `{id}` for a
  language being added; 409 `visitor_languages_migration_required`; 503.
  A save calls `publishCacheInvalidation(['platform'])` and one audit row
  `admin.visitor_languages.changed` (old and new list), its words in
  `src/lib/adminTrailWords.ts`.

### 5.5 Workspace settings (`PATCH /api/widget-settings/:ws`)

`widget_language` accepts a registry id in any case and stores its
exact form; `widget_languages` is null or 1-60 registry ids (400 otherwise);
409 `visitor_languages_migration_required` before 449.

And:
- `GET /:ws` gets `visitor_languages: { on: boolean, offered: {id,name,dir}[],
  fallback }` for the workspace's edition (offered = the platform's list ∩
  shipped), so the panel never guesses.
- A save that **changes** `widget_language` to a pack language, or
  `widget_languages` to a list with an id, that the platform does not offer: 400
  `visitor_language_not_offered` `{id}`. Without the plan key: 403 `plan_upgrade_required`, and GET answers
  `on: false` with `locked: true`. An unchanged stored value never blocks
  another save. en, fa and tr are accepted as today while the list is empty.
- `locale` is never written with a pack language: the AI, e-mails and the help
  center read it.

### 5.6 What keeps the region's languages

| Reader | Rule |
|---|---|
| The visitor's message, for the AI | `POST /message` and `/offline-messages` carry `ui_language` (`config.language.id`) only while `config.language` is there. The AI's language for a message that does not say its own is that one when the region has it (`visitorTextLocale`), else as before: the region's languages only, a fixed language outside them read as automatic (`visitorWidgetLocale`) |
| "Reply now" and drafts (`conversationShownLocale`) | the same reading without the visitor's request: `ui_language` of their last message, the workspace's fixed language when the region has it, the browser's. A widget fixed to a pack language is read as automatic here too |
| Any other `locale` in a visitor's body or query (greeting, questions, nudge, transcript) | used when the region allows it, else `visitorWidgetLocale` |
| Reply e-mail (`visitorReplyEmail.ts`) | `ui_language` of the visitor's last message, the fixed language, the browser's, `widget_settings.locale`: the first the region has. Without `ui_language` and without a fixed pack language (that is, with no list set) exactly as before: a browser the mail has no words for gets the region's first language, not the workspace's |
| Telegram, web panel, native apps | unchanged |
| Knowledge base | the widget's routes return every published article whatever its language, so a German visitor sees the workspace's articles; `/help/de` redirects to the help center's default (`widgetKbVisitorLanguage.test.ts`) |

`ui_language` stays on the visitor's message as `metadata.ui_language` (a
registry id; anything else is dropped and never refuses the message). A visitor
who changes the language and writes nothing more is mailed in the language of
their last message.

## 6. Chat client

1. **Words.** `I18n.t(locale, key)` reads `window.__gs_i18n[locale].core` first,
   then its own dictionary, then English. Before `create`, Core sets
   `config.dir`, `config.intl` and `config.words = {...pack.words[renderer],
   ...ownersWords}` (renderer from the descriptor's `globalKey`). `env.t` keeps
   looking up the **owner's** words, then `core`: `retry`, `team`, `help`,
   `reply`, `phone`, `routingInQueue` exist in both with different texts.
   The extras (t1-x, t2-x) and `default`'s `CSAT` read the pack through
   `config.words` before their own dictionary.
2. **Direction and tag.** Direction comes from `config.dir`, dates and numbers
   from `config.intl`, in Core, the loader's launcher and the renderers; the
   Persian calendar, time zone and digits stay with fa only.
   Without `config.language` every output stays byte for byte what it is.
3. **Today / Yesterday** come from `t('dayToday')`, `t('dayYesterday')`.
4. `textFitsLocale` (powered-by, template texts): true for a pack language only
   when the text's script is the language's own; else the widget's word.
5. **Loader**: `config.language.loader` over `LOADER_STRINGS`; launcher `dir`
   from `config.language.dir`; sends `ui_language` (§7.2).
6. **Fonts.** No new font bytes. `IRANSansWY`'s `unicode-range` covers all of
   U+0600-06FF, so ar and ur would be drawn half in it. The panel, launcher and
   nudge carry `lang="<id>"`, and each skin gives `:lang(ar)`, `:lang(ur)`,
   `:lang(he)`, `:lang(hi)`, `:lang(zh)`, `:lang(ja)`, `:lang(ko)` a stack without
   IRANSansWY: the Latin face, then `system-ui, 'Segoe UI', Tahoma, 'Noto Sans',
   'Noto Sans Arabic', sans-serif` (ja, zh and ko get their own Noto CJK name so
   Han signs take the right forms). `prepare()` warms the Latin face for them.
   Cyrillic falls through Latin faces as it does today. fa is IRANSans only.
7. A pack word is text: it goes through the same escaping as today's words.
8. Emoji search keywords stay en/fa/tr; other languages search in English.

The tightest renderer, t2, has 102 B free: shared date and direction code lives
in Core's `env`, which has no budget. No budget was raised.

## 7. The selector and a switch

### 7.1 Where

`runtime-lang.js`, `window.__gs_mod_lang` v 1: `create({ options,
current, words: { title, change, failed }, onPick }) → { node, open(),
close(focus), set({ current?, words?, busy?, error? }) }`. Classes `.gs-lang`,
`.gs-lang-btn`, `.gs-lang-frame` (the round corners; what is hidden) around
`.gs-lang-list` (what scrolls), `.gs-lang-note`; options carry `data-lang`. One
element doing both is drawn with black panel corners by Chromium (tested).
Listbox with arrows, Home, End, Enter; Escape closes the list only. A press on
the button never takes the focus from the open list, so the same button closes
it in Safari too.

Core loads it with `ModuleLoader.loadFor(ctx, 'lang', …)` only when
`config.modules.lang` and `language.options` are both there, with its stylesheet
`language.styleUrl`, after home is drawn in an open panel. One line at the end
of home, after the home cards, in all six templates (`default`, `intl`, `t1`,
`t1-intl`, `t2`, `t2-intl`), placed as `placeHomeCards` places its node. A failed
load leaves no control. For P6's menu Core exposes `ctx.language = { options,
current, open(), pick(id) }` (null without options).

Its words are the core keys `langTitle`, `langChange`, `langChanged` (said in
the live region after a switch), `langFailed`.

### 7.2 The choice

`localStorage` `gs:lang:<workspaceId>` on the visited site, written only after
a switch succeeded and only while the visitor's storage may be used (the same
consent path as the widget's other keys; else in memory). Loader sends it as
`ui_language` with `/boot` and Core with `/config`, so the next page's first
paint is right. The stored id leaves when the server answers another language
with `options` present. The server keeps the language only on the messages the
visitor sends (§5.6).

### 7.3 The switch

`pick(id)`:
1. `set({busy:true})`; `GET /config?ui_language=<id>` with today's credential.
   A newer pick makes an older answer stale: it is dropped.
2. Load `language.packUrl` unless `window.__gs_i18n[id]` is there. It must be on
   the origins Core already accepts for its modules.
3. Replace only the language's keys of `ctx.config`: `locale, widgetLanguage,
   language, launcherText, welcomeMessage, availability, teamMembers,
   platformBrandName, platformName, poweredBy, templateOptions, homeCards,
   greetingMessage`. Never the visitor, session, conversation or feature keys.
   The team is read anew (never matched by name: two people may share one).
4. In place: a new presentation instance for the new words, the static shell and
   chat frame relabelled by walking old and new markup together (a spike showed
   their structure is the same in en, fa and de for the three renderers; only
   text, `aria-*`, `placeholder`, `title` and `dir` differ), then the dynamic
   views redrawn from the same stores. Nodes with state stay: composer, file
   input, message list, call surface.
5. Tell the loader (launcher label, `dir`, `lang`, the unread badge's digits);
   refetch help categories; store the choice; `set({current, words, busy:false})`; focus stays on the
   selector; announce `langChanged`.

A refused file's reason is composed again in the new language, its limit and
kinds included.

Any failure in 1 or 2, or 15 seconds without both (a request that never answers
included): nothing changed, `set({busy:false, error:true})`, and another pick is
possible; what comes later is dropped. The focus an opening panel gives itself
(300 ms after) leaves an open language list alone: it used to close it. If the
two markups differ in structure (an unknown template) the language stays and it
says `langFailed`; nothing is ever torn down and mounted again (no shipped
template needs it, the browser check covers all six).

### 7.4 What survives, asserted in the browser

Visitor id and credential, conversation id, realtime subscription, draft, reply
target, chosen files and an upload in progress, a pending send (same
`client_message_id`, one row), unread count, scroll place, an open call.
A switch is refused while recording a voice message (the button is busy).

## 8. Call center widget

**Server.** One helper beside `computeEffectiveCallCenterLocales`:
en, fa, tr as today; a pack language only when it is in the platform's
`widget_available_locales`, in the workspace's own, in the **edition's visitor
language list**, and shipped. `bootstrap.i18n` keeps `default_locale` and
`available_locales`, and gets, only when a pack language is available:
`languages: { id, name, short, dir, intl }[]`. The
settings routes (`server/routes/callCenter.ts`, platform and workspace) take
registry ids, at most 20.
Errors: 400 `visitor_language_not_offered` `{id}`; an unchanged stored value
never blocks a save. `widget_custom_texts` works per id as it does.

**Client.** `scripts/call-widget-hash.js` writes the `callLanguageFiles` too. The
17 files share **one** hash (of all of them together), so the loader carries one
token, not 17 names; each also exists under its fixed name, as the built-in ones
do. Direction and Intl tag come from the pack's `_dir` and `_intl`.
Order: stored pick, page language and browser as today, over the available ones.
A pack that does not load: the widget mounts in the first available built-in
language, else English, never with key names. The switcher is the one
the call widget already had, with the names from `languages`; fonts as in §6.6.

## 9. Panel

| Place | What |
|---|---|
| Super Admin → Widget settings → Widget templates, card under the catalog | "Visitor languages": one line per language (own name, English name, "Built in" or "Machine translation, not yet read by a native speaker"), switch, order by the list, a fallback select over the chosen ones, what visitors read while nothing is chosen, a plain warning that the AI and e-mails keep the region's languages. Save, saving, saved, error, migration missing |
| Widget → Appearance → Language | Empty list: today's select, unchanged. Else: Automatic or one offered language; with Automatic, check boxes "Languages visitors can choose" (all on = null; the last one cannot be cleared). One language left: a line that no selector is shown |
| Live preview | A pack language injects `window.__gs_i18n[id] = chatPackOf(pack, language)` before the full `runtime.js` (the JSON by dynamic `import`, so it is its own chunk) |
| Call center → Settings and Super Admin → Call center | The language lists read the offered languages; en, fa, tr first |

Texts: new `src/i18n/visitorLanguages.ts` (en, fa, tr), mounted as
`visitorLanguages.*` as `widgetHome.ts` is: `admin.*`, `workspace.*`, `call.*`,
`errors.<code>` for every code above. Language names come from the registry,
never from translations.

## 10. Failure, downgrade, privacy, budgets

| Case | What happens |
|---|---|
| Migration 449 missing | Widgets as before; the two saves answer 409 |
| Older loader or cached runtime with a new server | Sends no `ui_language`; runs the pack language's `runtimeUrl`, which carries its words |
| New files with an older server | No `config.language`: today's behaviour |
| A language taken off the list | The next `/config` answers another one; the stored pick is dropped |
| Build without a pack, or a manifest without its files | Not offered; the visitor reads the fallback, whole |
| Plan loses `widget_appearance` | As `widget_language` today: stored value is kept, changes refused |
| Offline during a switch | Old language stays, `langFailed` |

Privacy: a language tag, as `Accept-Language` already says one, is kept on the
visitor's own messages while a list is set, and goes with them. Nothing is
logged. The browser keeps one id per site.

Budgets (gzip, `BUDGETS` in `templateRules.test.ts`): **no existing one moves**.
New `runtime-lang.js` 2,000 B (1,389 now), `runtime-lang.css` 1,200 B
(760 now), one language file 9,000 B (tr 4,393, fa 4,992, the largest pack
7,274). A pack language's `runtime-<file>.js` is about 1 to 3 kB over
`runtime-fa.js`, because it also carries the template's words. 

## 11. Files

- Registry and packs: `shared/visitorLanguages.ts`, `shared/visitorLanguagePack.ts`,
  `shared/visitorPacks/*.json`; build `scripts/build/widgetLocales.mjs`,
  `scripts/widget-packs.mjs`, `scripts/widget-hash.js`, `scripts/call-widget-hash.js`.
- Widgets: `public/widget/runtime-lang.{js,css}`, `runtime.js` ("The visitor's
  language"), `loader.js`; `public/call-widget/runtime.js`, `l.js`.
- Server: `server/services/widget/{visitorLanguages,configSnapshot}.ts`,
  `server/routes/{adminVisitorLanguages,widget,widgetSettings,callCenter,callWidget}.ts`,
  `server/services/ai-agent/replyLanguage.ts`, `server/services/visitorReplyEmail.ts`.
- Panel: `VisitorLanguagesSection.tsx`, `WidgetLanguageSetting.tsx`,
  `src/hooks/useVisitorLanguages.ts`, `src/i18n/visitorLanguages.ts`,
  `src/lib/visitorPacks.ts`.

## 12. Tests

- `src/test/widget/`: `visitorLanguages` (tags, headers, policy),
  `visitorLanguageConfig`, `visitorLanguageSwitch` (the shipped files, a switch
  and what fails), `runtimeLang`, `loaderLanguage`, `visitorTextLocaleRoutes`,
  `messageSendBehavioral` (`ui_language`), `visitorPacks`, `visitorPacksWest`,
  `visitorLanguagePack`, `adminVisitorLanguages`, `configBaseline`;
  `templateSheets` (a rule for the longer languages leaves en, fa and tr as they
  were).
- `src/test/ai-agent/shownWidgetLanguage.test.ts`,
  `src/test/kb/widgetKbVisitorLanguage.test.ts`,
  `src/test/callWidget/{callVisitorLanguages,callWidgetVisitorLanguages}.test.ts`,
  `src/test/admin/visitorLanguagesSection.test.tsx`.
- PostgreSQL: `widgetVisitorLanguages449`, `visitorReplyEmail310`.

Where it is proven: `e2e/widgetLanguages.spec.ts` (hermetic, the build's files,
API in memory), `e2e/callWidgetLanguages.spec.ts` (hermetic, both brands × 20),
`e2e/widgetLanguagesFullStack.spec.ts` (both editions on a real server, database
and storage, with the panel's own pages; `E2E_FULL_STACK=1`; `E2E_PORT_BASE` and
`E2E_PROXY_PORT` when another stack holds the usual ports).

Local policy for a manual look, either edition:
`UPDATE widget_edition_settings SET visitor_languages =
'{"enabled":["fa","en","de","ar"],"fallback":"fa"}' WHERE edition = 'iran'`
in a local database only (insert the row when there is none).

## 13. Known limits

As they were at the end of P2A. Repaired since: the three Turkish lines (P2C §8); the e-mails, the AI's languages and
a language picked later (P2E); the owner's own texts and the articles in the widget (P2D); the call widget's camera
screens and the call center's language settings were looked at in P2C (§8.2, §9). Still so: the packs are unread, the
help center's own web pages keep the site's languages, and nothing was run in Safari.

- 17 packs are machine-written and unread by a native speaker; the panel says so.
- European Portuguese reads the Brazilian pack; Traditional Chinese has none and
  falls to the visitor's next language.
- Turkish keeps the look it had, what is too long at 320 px included: `t1`'s
  "Ana sayfa" tab (2 px) and its away line (6 px), `t2`'s rating hint (7 px) and
  a row's long subtitle, which ends with an ellipsis as in English and Persian.
  The wider rules are for the pack languages only.
- E-mails to visitors, the AI's allowed languages and the help center's pages
  stay fa/en/tr. What the owner wrote (welcome, topics, cards) is shown as
  written: only `{fa,en,tr}` fields exist for it.
- A language picked after the visitor's last message does not reach the reply
  e-mail or the AI's next answer to it.
- The language list's button was made for Safari's focus behaviour in jsdom; it
  was not run in Safari. The call widget's camera screens and the call center's
  language settings were not opened in a browser with a pack language.
- Emoji search in the 17 languages is English.
- `ar`, `ur`, `he`, `hi` and CJK use the device's fonts.
- A workspace's own language (`widget_settings.locale`) is `en` from the start and comes before the Super Admin's
  fallback. So while English is published that fallback decides nothing, until the owner has picked a language once under
  Widget → Appearance → Widget language; the panel does not show the own language.

## 14. Rollout and way back

449 by hand on WebYar before the merge, by the migrator on RESPOK. The deploy
changes nothing a visitor sees. Turning it on: Super Admin → Widget settings →
Widget templates → Visitor languages, **and** "Widget in Several Languages" in each plan that gets
them (Plans → the plan → New widget and chat features). Way back: that switch, or
clear the list (at once; open pages at their next load), or deploy the older
code, which ignores both columns and `metadata.ui_language`; first set back a call center default language that
is not en, fa or tr (older code reads it as English).
