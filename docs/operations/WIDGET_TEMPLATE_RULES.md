# Widget template rules

Every template of the website chat widget (`public/widget/`) and of the call
center widget (`public/call-widget/`) follows these rules: the shipped ones,
and every new design added later. Each rule exists because the widget once
broke it, and the cost landed on every visitor of every customer site.

Most rules are enforced: `src/test/widget/templateRules.test.ts` runs them
against every template listed in `shared/widgetTemplates.ts`
(`CHAT_WIDGET_TEMPLATES`, `CALL_WIDGET_TEMPLATES`), so a new template is
checked the moment it is described there, in CI (`npm test`). The rest are
checked by the other tests named below, or are review rules.

How to add a template, step by step: `.claude/skills/widget-template/SKILL.md`
(the same procedure, for people and for Claude sessions). How editions pick
templates: `docs/operations/EDITIONS.md`.

## 1. What a template is

- Chat widget: a renderer `presentation-<id>.js` (pure functions: view-model
  in, HTML out), a stylesheet `presentation-<id>.css`, optionally a skin
  (`presentation-<id>.css` loaded after another template's stylesheet, for a
  restyle that reuses a renderer), and a fonts stylesheet
  (`presentation-<id>-fonts.css`, or the shared
  `presentation-default-fonts.css`).
- Call widget: a core presentation `presentation-<id>.js` (or a registration in
  an existing one: `default` and `intl` both register in
  `presentation-default.js`), a panel module pair
  `presentation-<core>-panel.js` + `presentation-<core>-panel.css` (named by the
  descriptor's `panel: { script, style }`), and a skin `presentation-<id>.css`.
  The core holds what a page view shows (host, theme, launcher, placement, the
  persistent panel shell); the module every screen of the panel. The module
  registers `window.__ccw_panel = { v, create(H) }`: `v` is the version of its
  contract with the core (`PANEL_V` in the core), `create(H)` returns the panel
  instance, built on the core's frozen helpers `H`. Change `v` in both files
  whenever `H` or the instance contract changes (a module of another `v` is
  refused, never half-applied). Design and decisions of the 2026-10 call
  designs: `docs/call-widget-handoff/IMPLEMENTATION_NOTES.md`.
- Chat widget, optionally: the renderer's extras `presentation-<renderer>-x.js`,
  its markup that no first paint needs (t1's emoji grid; the late surfaces of
  issue #340 as they come). It registers `window.__gs_mod_extras = { id, v,
  create(H) }`: `id` is the RENDERER's (a skin over t1 wears t1's file), `v`
  the version of its contract with the renderer, `create(H)` returns the
  surfaces, built on the renderer's helpers `H`. The renderer keeps a one-line
  delegate per surface (`function cardHtml(vm) { return x('cardHtml', [vm]); }`):
  until Core hands the file over (`renderer.extend(mod)`, which takes only its
  own id and version) `x()` draws nothing and notes the miss, and Core repaints
  once when the file is in. The chat frame is built once, before any extras: a
  frame surface in them (the emoji grid) is put in by Core when they come. Its
  rules stay in the template's stylesheet (no `-x.css`). Change `v` in both
  files whenever a surface's arguments or `H` change.
- The descriptor in `shared/widgetTemplates.ts` and the browser registry
  (`public/widget/presentation-registry.js`; the call widget registers in its
  presentation script) name the same files under the same id (`extras` too,
  null without).
- Prefer a skin over a new renderer: a skin is ~1 KB for its visitors and no
  second renderer to keep in step with every runtime feature.

## 2. Delivery and caching (never change these per template)

- The build content-hashes every `presentation-*.js|css` it finds
  (`scripts/widget-hash.js`, `scripts/call-widget-hash.js`). Never reference
  a template file by its fixed name in code, and never add `?v=` to a hashed
  URL: the hash in the name is its version.
- Hashed files are served `public, max-age=31536000, immutable` with ONE
  Cache-Control header (`expires off;` in the nested nginx location, which
  would otherwise inherit the parent's `expires -1`), CORS `*`, gzip_static,
  and a missing hashed file is a `no-store` 404 (`@missing_widget_asset`), so
  a rolling deploy can never pin a 404 for a year. Pinned by
  `src/test/perf/assetDelivery.test.ts`; check a change with a real nginx
  (`nginx -t` on the rendered template) before shipping it: a broken
  `nginx.conf.template` takes app.webyar.ai down at container start, and any
  `${` in it other than `${BACKEND_URL}`, even in a comment, stops the
  container (docker-entrypoint.sh).
- Chat widget: template files load only when the visitor opens the panel, a
  nudge shows, or the visitor shows an open intent (pointer over the
  launcher, a touch on it, keyboard focus: `onOpenIntent` in loader.js), never
  on a page view alone. Only the selected template's files are requested. An
  intent also preconnects (crossorigin) to the API and the fonts' host, the
  two uncredentialed connections a first open needs; runtime.init() still
  waits for a real open.
- Call widget: its core presentation mounts at page load (the launcher lives
  in it), so every byte of the core, `runtime.css` and the skin is paid on a
  first page view. l.js does not request its scripts early inside the host
  page's load (a script requested before the load event delays it by its
  download): at once on a loaded page, else at the load event or when the
  bootstrap answers, whichever is first (a bootstrap answering first still
  starts them inside the load, as it always did). Page load is exactly the
  loader, the registry, the engine, the core, `runtime.css`, the skin and the
  fonts stylesheet.
- Call widget panel (the 2026-10 designs): the panel module and its
  stylesheet load on the visitor's first intent (pointer over the launcher,
  keyboard focus, a press or a touch on it), when the panel opens by any
  path, at mount for a call being restored (l.js starts the module with the
  page-load scripts when it remembers an active call session), and at idle on
  touch screens without hover. The core asks l.js through the engine's render
  context (`loadPanel`, l.js `ensurePanel`: the hashed name, then once the
  fixed name `?v=` as a new `<script>`; a failed attempt lets the next intent
  try again) and links the stylesheet itself into the shadow root right
  before the skin (cascade runtime.css → panel → skin; on error once more by
  the fixed name). Readiness: the panel's DOM is built as soon as the module
  is in; the visual open waits for the module **and** the stylesheet's
  `load` (and the first paint's faces, 500 ms at most; the launcher says
  `aria-busy` meanwhile), so no unstyled frame ever
  shows; if either fails after its retry the open is put back and the
  launcher keeps working. A render context without `loadPanel` (an old
  loader) and no module on the page counts as a failure, without an error.
  The operator preview (`CallWidgetPreview` in
  `src/pages/app/call-center/SettingsPage.tsx`) and the visual harness's
  `--source` mode put the module on the page before the engine. Checked by
  `src/test/callWidget/panelLoading.test.ts`, `callWidgetLoader.test.ts` and
  `e2e/callWidgetBehaviour.spec.ts` (item 10: page-load set, one request per
  file, hashed names, the fixed-name retry, a restored call, no unstyled
  frame, the refused module, the old loader; Slow 4G timing reported).
- Renderer features (chat): a behaviour a template needs beyond what Core
  does for `default` (search as you type, tab badges, a visible typing row,
  the home ask field, …) is declared by the renderer (`features` returned
  by `create()`) and lives in `public/widget/runtime-ext.js`, a lazy Core
  module (ModuleLoader name `ext`, content-hashed like the other modules).
  The template's descriptor says so (`coreFeatures: true` in
  `shared/widgetTemplates.ts`, checked against the renderer): /config then
  names the module (`config.modules.ext`, for such a template only, so the
  `default` and `intl` payloads are unchanged) and the loader requests it
  in the same pass as the template's files (after runtime.js), so it is in
  the browser's cache by init. runtime.js requests it again when such a
  renderer is mounted (a cache hit; the request the loader did not make,
  with the canonical-name retry) and holds that template's first paint on
  the skeleton until it is in, at most 1.5 s (a failed request releases at
  once, a late module repaints with what Core saw meanwhile). Painted
  without the module, the panel carries the class `ext-off` (removed when a
  late module mounts): the template's stylesheet sets aside the controls
  only the module answers (t1's home search; t2's ask field, which then
  opens a chat, and its topics), never a dead control. runtime.js,
  which every visitor of every template downloads on a first open, keeps
  only the hook points (`ext('<hook>', …)`, a no-op without the module):
  never put feature code there (`src/test/widget/runtimeExt.test.ts` checks
  both files agree, that `default` never requests the module and that the
  descriptors match the renderers; `loaderOpenIntent.test.ts` the loader's
  request). Sizes on 2026-10-17 (gzip 5, as shipped): runtime.js 54.6 KB,
  of which the hook points are 0.8 KB (53.8 KB before the first features);
  runtime-ext.js 6.2 KB; the loader's request 0.05 KB.
- The late pack: what a template draws only after its first paint (the
  extras, §1) and Core's code for it (`public/widget/runtime-late.js`,
  ModuleLoader name `late`, gated by `feat()` like runtime-ext.js). Both are
  hashed (`scripts/widget-hash.js`; the extras need no stylesheet of their
  own, but their renderer) and named by /config (`config.modules.extras`,
  `config.modules.late`) only for a template with `coreFeatures` and
  `extras`, so the `default` and `intl` payloads are unchanged. runtime-ext.js
  (never the loader) requests them together after the first paint (the
  browser's next idle moment, 2 s at most; 300 ms without
  `requestIdleCallback`), at once when the chat view is painted or a control
  needs them (t1's emoji button); a skeleton (`.wy-skeleton`) is not that
  paint, so nothing competes with the data it waits for. They load with the
  canonical-name retry, and runtime-ext applies them together or not at
  all: the renderer refuses extras of another
  template or version, runtime-ext a late module of another version
  (`v`), and then neither is used, so a canonical-name fallback from another
  deploy never half-applies. A feature of the pack is never a dead control
  before it is in or if it never comes: its markup is drawn only through the
  extras, and a base control that needs them (t1's emoji button) asks for
  them on a first press and goes if they fail or hold nothing for it
  (`hidden`; `.ext-off` without runtime-ext.js). runtime-late.js registers
  its handlers on runtime-ext's hooks (`api.on(hook, fn)`): runtime-ext's own
  handler runs first, then the late ones, each of which may consume or
  override its answer. The operator preview (`WidgetLivePreview.tsx`, which
  runs no Core: it loads runtime.js only for its words, `__gs_runtime.t`,
  and paints with no dictionary of its own; the extras) and the screenshot harness
  (`e2e/harness/templateScreens.ts`, both; `--late-after` shoots the live
  order instead) put them on the page before painting.
  `src/test/widget/runtimeExt.test.ts` checks who asks and when, the
  all-or-nothing rule and the one repaint. Sizes on 2026-10-18, after issue
  #340 and its follow-ups (gzip 5, as shipped, both brands): runtime.js
  55.5 KB (54.8 KB after rounds 1–4, +0.2 KB: round 2's closed-row guards,
  the hook points `send`, `away`, `inline`, `reaction`, `kbMeta`, `media`,
  the typing payload and the capability flips; then +0.8 KB for every
  template: the system rows' sentence in the visitor's language,
  `systemRowText`, `default`'s presence label, the hook point `autofocus`
  and the AI's built-in name read as none, `aiOwnName`), runtime-ext.js 7.4 KB (of 8; the pack's loader, the late
  module's API, those hooks' own empty handlers, the typing name, an
  article's author, the control the visitor is on and t1's pre-chat
  header), runtime-late.js
  10.4 KB (of 12: the rating card, Core's since migration 284 (below),
  the chat bar's menu, reactions, the
  pre-chat one question at a time, the message left while away, the place
  in the queue, the help articles offered while a first message is written,
  a download's progress, the emoji search), presentation-t1-x.js 4.8 KB and
  presentation-t2-x.js 5.9 KB (of 12 each; t1's emoji grid and its search
  field, t2's order card and articles tray, every late surface, out of the
  first paint); the renderers keep their first-open budgets (on 2026-10-23,
  after the names over runs went and the AI's badge became the sparkle: t1
  19.6 KB (19,597 B), t2 20.0 KB (19,968 B) in the Iranian build, 19.5 /
  19.8 KB (19,518 / 19,808 B) in RESPOK's, `default` 14.1 KB, of 20: t2 has
  32 B left, so its next surface goes in its extras). On 2026-10-24, after
  the avatars lost their letters (§4): t1 19,486 / 19,406 B, t2 19,950 /
  19,788 B (50 B left), `default` 14,086 B.
- The rating after a chat is Core's, not the late pack's (the inactivity
  close, migration 284: a card after every close, in every template).
  runtime.js (`ctx.rating`) runs it for every renderer that declares `csat`
  (`default` at the top level, so it still downloads neither runtime-ext.js
  nor a late pack; t1 and t2 as `features.csat`) while the template's `csat`
  option is on: `GET …/csat`, `view.csat`, the card's stars or faces, its
  comment and send (their focus and caret kept across repaints), the `POST`.
  A renderer only draws `view.csat` (`default`'s `csatHtml`, t1's and t2's
  extras) and never fetches or wires the rating. runtime-late.js keeps the
  card's transcript link and the ⋯, reading Core's answer; its `v` and
  runtime-ext's `LATE_V` are 4 (4 with P6: the ⋯ runs an item by its id,
  and the transcript is sent by runtime-menu.js after it asked), so an older
  late module is refused with its extras. Sizes on 2026-10-26 (gzip 5, as
  shipped, both brands): runtime.js 66,188 → 67,720 B (no budget),
  runtime-late.js 10,783 → 9,687 B, presentation-t1-x.js 5,364 → 6,387 B
  (extras contract v4), t1 19,420 / 19,340 B, `default` 15,410 B; t2's
  files unchanged.
- The emoji search's keywords (`public/widget/runtime-emoji.js`, ModuleLoader
  name `emoji`, `config.modules.emoji` for a template with `coreFeatures`):
  pure data (the renderer rules apply: no network, storage or host), the
  words in English, Persian and Turkish of every emoji t1 and Core draw,
  from the Unicode CLDR annotations (Unicode License v3, noted in its
  header) with the Persian reviewed. runtime-late.js asks for it on the
  search field's first use only, so a visitor who never searches never
  downloads it; 3.8 KB of a 4 KB budget. An emoji added to a picker gets
  its words there too (`emojiSearch.test.ts` checks every one).
- The home screen's cards (`public/widget/runtime-home.js` and
  `runtime-home.css`, `shared/widgetHomeCards.ts`, P1 of the visitor widget
  brief): one markup for every template, coloured by the template's own
  properties, put by Core at the end of `.wy-home-scroll` (every renderer's
  home has that scroller). /config names them (`modules.home`,
  `homeStyleUrl`) only for a workspace with cards. Renderer rules apply.
- The place in the queue for a template without Core features
  (`public/widget/runtime-queue.js`, `modules.queue`): only while the
  template's `queuePlace` option is on, asked for by Core when the thread
  holds the queue's line. Contract of both: `docs/visitor-widget/P1.md`.
- The launcher's styles (`public/widget/runtime-fab.css`, issue #340: the
  pill with the launcher text inside, the classic bubble, two bubbles, the
  agent's face; `fab.shape` / `fab.icon` in `shared/launcherStyles.ts`):
  the launcher is the loader's in every template, so a style is not a
  template's. /config names the hashed file (`config.fabStyleUrl`) only for
  a workspace wearing one, and only then does the loader request it, into
  its shadow root (canonical-name retry), keeping the launcher (and the
  card beside it) unseen until it is in (3 s at most). It restyles the
  loader's own launcher (classes `fx fx-<icon> fx-<shape>`, the pill's text
  in `data-fx`, `dir`; the agent's face is a person's silhouette, never a
  letter, since 2026-10-24), so without it the
  launcher is today's, and a launcher without a style is byte for byte as
  before (`launcherStyles.test.ts`). It follows the stylesheet rules of §3 (no
  font, no host, small inline SVGs; `templateRules.test.ts` checks it with
  the template stylesheets) and moves nothing of its own. 1.2 KB of its
  2 KB. The operator preview (`WidgetLivePreview.tsx`) draws the same
  classes and texts and asks for the manifest's runtime-fab.css in its
  frame; `launcherLogoBootstrap.test.ts` follows a style from the
  dashboard's tile through the settings PATCH and /config to each brand's
  built loader and the hashed file it requests.
- Visitor languages (`docs/visitor-widget/P2A.md`; registry
  `shared/visitorLanguages.ts`, words `shared/visitorPacks/<file>.json`,
  checked by `node scripts/widget-packs.mjs check`). Every language is its own
  file: `runtime-<file>.js` (the runtime with that language's words) for a
  first paint, `runtime-i18n-<file>.js` (the words alone) for a switch in the
  page. A visitor downloads the one they read and no other. The selector is
  Core's (`runtime-lang.js`, `runtime-lang.css`, `config.modules.lang` and
  `config.language.styleUrl`), one markup for every template, put at the end
  of `.wy-home-scroll`; /config names it only when there are two languages or
  more and the workspace has not fixed one. `ctx.language` (`options`,
  `current`, `open()`, `pick(id)`) offers it elsewhere. A renderer never
  compares a locale with `'fa'` for a direction, a date or a font: it reads
  the direction and the Intl tag it is given (Persian digits are the one
  exception, Persian only). Language files are also written by their plain
  names, for the canonical-name retry. The call widget's packs share one hash
  (`packs` in the build object, "<hash> ar de …"), so l.js carries ids, not
  seventeen names.
- A form of the workspace's own (`runtime-form.js`, `runtime-form.css`,
  `config.modules.form`, `config.forms`; `docs/visitor-widget/P3A.md` §5) is
  Core's in every template, `default` included, and downloaded only where one
  is asked. The module (`create(options)`, documented at the top of the file)
  draws and checks the fields and touches neither network nor storage: Core
  mounts it in a `[data-gs-form]` host inside the pre-chat form (`prechat`),
  the leave-a-message form (`offline`) or a thread's `form_request` row
  (`chat`), sends the answers, uploads the file and keeps the draft. A
  renderer draws nothing for it and is not told of it. Its colours come from the template's own properties (`--a`, `--ink`,
  `--line-2`, or `--wy-*`), read once at the top of the stylesheet: a new
  template needs one of the two sets there. It must fit at 320 px in every
  language, so a narrow field's name stands over it, never in it as a hint.
- A guided flow (`runtime-flow.js`, `runtime-flow.css`, `config.modules.flow`,
  `config.flows`; `docs/visitor-widget/P3B.md` §5) is Core's in every template
  too, and downloaded only once a visitor starts one. The module draws the
  steps the server says and reports what was pressed; it touches neither
  network nor storage. A form in a step is `runtime-form.js`'s, mounted by
  Core. No renderer is told of it, and its colours follow the forms' rule.
- Product cards, the cart and the coupon card (`runtime-shop.js`,
  `runtime-shop.css`, `config.modules.shop`, `config.shop`;
  `docs/visitor-widget/P4.md` §6) are Core's in every template too, and
  downloaded only once a message has a card. The module draws what the server
  and the store say and reports what was pressed; Core makes every request.
  The message's own text stays in its bubble. No renderer is told of it, and
  its colours follow the forms' rule.
- A visitor's tickets (`runtime-ticket.js`, `runtime-ticket.css`,
  `config.modules.ticket`, `config.tickets`; `docs/visitor-widget/P5.md` §7)
  are Core's in every template too, and downloaded only once the visitor opens
  them or a conversation that is one. The module draws the list, the form's
  frame and the bar above such a thread; the form's fields are
  `runtime-form.js`'s and the thread is the template's own. No renderer is told
  of it, and its colours follow the forms' rule.
- The chat's ⋯ menu (`docs/visitor-widget/P6.md` §6) is one list for every
  template: a part of the widget pushes a provider on `ctx.menuItems`, and
  never draws a menu of its own. `t1` and `t2` draw it in `runtime-late.js`
  and their extras, as before; the others get it from `runtime-menu.js`
  (`runtime-menu.css`, `config.modules.menu`), which also draws the question
  before an end and the rating's look (stars, faces, numbers) in all of them.
  The window of its own (`runtime-window.js`) and the printed chat
  (`runtime-print.js`, `runtime-print.css`: a document, not the widget) are
  Core's too. All four exist only with `config.controls`, load when the panel
  opens or an item is pressed, and make no request; a menu's words are the
  visitor's language, its icons constants of the module.
- The call center's calls in the chat (`runtime-calls.js`, `runtime-calls.css`,
  `config.modules.calls`) and a screen shown in a call (`runtime-share.js`,
  `runtime-share.css`, `config.modules.share`; `config.calls` names what is on;
  `docs/visitor-widget/P7.md` §7) are Core's in every template too. The first
  is a bridge to the call widget of the same page and draws one row above the
  composer. The second is one file for both widgets: the call widget gets its
  name from the bootstrap (`assets.share_script_url`), never from `l.js`. No
  renderer is told of either; the row's colours follow the forms' rule, the
  shown screen's are the call's own dark ones.
- Core's parts (`public/widget/runtime-part-<id>.js`): Core's own side of each
  of these options. **A feature's code never goes into `runtime.js`**, which
  everyone who opens the chat downloads and which has a limit of its own (§5);
  what a feature needs of Core goes in a part, and Core keeps a small seam.

  | Part | /config names it (`modules['part-…']`) with |
  | --- | --- |
  | `forms` | `config.forms` or `config.tickets` |
  | `flows` | `config.flows` |
  | `tickets` | `config.tickets` |
  | `shop` | `config.shop` |
  | `controls` (the menu's items, End chat, the tabs) | `config.controls` or `config.tickets`; `config.calls` in a template with a menu of its own |
  | `lang` (the selector and the switch) | `config.language.options` |
  | `home` (the cards) | `config.homeCards` |
  | `calls` (the row, the menu's calls, a shown screen) | `config.calls` |

  With an option off its part is not named and never asked for. The loader
  brings every `part-…` with the files of the first open and starts Core once
  all the rest is in, 1.5 s later at most, so the first paint has what it
  asks for. Core's seam is `corePart(ctx, id, stamp, on, api, make)`: `api` is the
  object the rest of the widget calls (`ctx.flows`, `ctx.tickets`,
  `chatUI.forms`, …), always the same one. It answers "nothing" where the
  option is off; while the file is late (`api.due`, 8 s at most, asked for
  again by `ModuleLoader` with the canonical-name retry) it holds back what
  must not go without it (`api.later`: a pre-chat form's send, a flow's start,
  a ticket's form in the place of the leave-a-message form); and it falls
  back as for the feature's own module when the file does not come. A file
  that comes after those 8 s is left alone: the page goes on as it began to
  without it, until the next page. A late one never rebuilds a pre-chat form
  on screen. The part's `create()` names Core's variables it uses, in Core's
  order; what changes under it, it reads from `core` (getters in `init`). Its
  `v` is a stamp of those names, the same in Core's call: a file another
  build left in a cache, whose list is another one, counts as not come. The
  test below says the new stamp when a list changes.
  `src/test/widget/runtimeParts.test.ts` holds all of this. The queue's place
  and the topics stay in Core (0.4 KB and 0.7 KB).
- A language runs longer than the three the designs were drawn with (up to a
  half again in German or Russian). A line that must stay one line in `en` and
  `fa` is let wrap in the others (`:not(:lang(en), :lang(fa))`), never cut.
  `e2e/widgetLanguages.spec.ts` and `e2e/callWidgetLanguages.spec.ts` look for
  cut-off words in all twenty languages, every template, at 320 px.
- A feature's server data is sent on request only, so the API serves
  `default` as before: the thread list's and a history's assigned operator
  (`operator=1`, which runtime.js `operatorQ()` adds only for a renderer
  declaring `conversationOperator`, `chatHeader` or `operatorTyping`; checked
  by `widgetOperatorFields.test.ts` and `operatorFieldsOptIn.test.ts`).
  Without it, `/conversations` and `/history` make no profile read and no
  workspace snapshot lookup of their own. Likewise the word search
  (`match=words` on `/api/widget/kb/search`, sent by runtime-ext.js for
  `kbSearch`; `kbWidgetSearch.test.ts`): without it the route keeps its
  one-phrase search, which every help center uses.
- Every hashed file has a one-time canonical-name fallback in the code that
  loads it (loader, runtime modules, the call module, call widget l.js): keep
  it when you touch loading code. A retried `<script>` is a NEW element
  (createElement): a cloneNode() copy keeps the "already started" flag and is
  never fetched (`src/test/widget/loaderOpenIntent.test.ts`).

## 3. Fonts (the 231 KB lesson)

The fonts stylesheet once inlined five faces as base64: 231 KB gzip on every
first open, 73% of the panel's bytes, the same Bold file twice, and a full
111 KB Inter for Persian visitors who never draw a Latin glyph in it.

- No font bytes in any stylesheet: no `data:font`, no base64.
- No `@font-face` in a template stylesheet or skin, and none in a call widget
  stylesheet (they live in a shadow root, where Chromium never fetches
  faces). Faces live ONLY in the template's fonts stylesheet, which the
  loader injects at DOCUMENT level.
- Every face: one `src: url(fonts/<file>.woff2) format('woff2')` (relative;
  the build hashes the file and rewrites the url), `font-display: swap`,
  `font-style: normal`, and a `unicode-range`, so a face is downloaded only
  when text on screen needs one of its characters. Only a family's LAST face
  may omit the range (the fallback for a browser without unicode-range). No
  face may claim emoji or symbol blocks.
- Every family has a name of the widgets' own, ending in `WY`: `IRANSansWY`,
  `InterWY`, `FigtreeWY`. The faces sit in the customer's own `<head>`, after
  the site's CSS, and family names are the page's: a face declared under the
  typeface's plain name would redraw the text of a site that uses the same
  typeface (IRANSans is common on Iranian sites). Every `font-family` of the
  widgets' stylesheets and every `document.fonts.load()` of a renderer uses
  that name (`templateRules.test.ts`); below, IRANSans, Inter and Figtree are
  the typefaces.
- Font files: woff2 only, under `public/widget/fonts/`, at most 45 KB each,
  every file named by a fonts stylesheet (no dead weight), no two files with
  the same bytes (point two weights at one file instead).
- Licences: a licensed face (IRANSans) ships byte-for-byte unmodified. An OFL
  face (Inter, Figtree) may be subset; keep its copyright and licence names.
  Subsets are generated once and committed
  (`scripts/fonts/subset-widget-fonts.py`): the Docker build has no Python.
- No external font hosts (Google Fonts, CDNs): customer sites' CSP and
  privacy, and one more connection.
- Customer sites with a Content-Security-Policy must allow the widget's
  asset host in `font-src` (`https://app.webyar.ai`, `https://app.respok.app`).
  Until 2026-10 the faces were `data:` URIs, so `font-src 'self' data:` was
  enough; such a page now shows both widgets in the system font (they still
  work) and logs one CSP error per face. Say so to a customer who reports it.
- The whole list such a site needs for the chat widget is on the panel's
  Widget → Install page, with the brand's own addresses (`widgetCspLines`,
  `src/lib/widgetEmbed.ts`): the asset host in `script-src`, `style-src` and
  `font-src`, `'unsafe-inline'` in `style-src` (the launcher's rules are inline
  styles), `https: data: blob:` pictures, `https: blob:` sound, and in
  `connect-src` the asset host, the API and the realtime sockets
  (`https://app.webyar.ai https://api.webyar.ai wss://*.webyar.ai`,
  `https://app.respok.app https://api.respok.app wss://*.respok.app`). A
  widget file that needs another kind of source changes that list with it
  (`e2e/widgetPages.spec.ts` runs the widget under it).
- Prefer the shared faces (IRANSans for Persian, InterWY for Latin; Figtree
  for the International skins only): a new family is downloaded by every
  visitor of that template.
- Figtree (SIL OFL 1.1, no Reserved Font Name) is the Latin and Turkish face
  of the International edition's skins: the chat's `t1-intl` / `t2-intl` and
  the call widget's `intl` (its skin `presentation-intl.css`; the call
  `default` names IRANSans and InterWY). It is
  variable (wght axis) and cut into two files in the shared
  `presentation-default-fonts.css`: `figtree-latin.woff2` (18,540 B: Basic
  Latin, Latin-1, the dotless ı and typographic punctuation) and
  `figtree-tr.woff2` (2,312 B: Ğ ğ İ Ş ş). Each is declared at weights
  400-800 against the same file (one download), with disjoint
  unicode-ranges, the Latin face last. The files are cut by
  `scripts/fonts/subset-widget-fonts.py --figtree <@fontsource-variable/figtree@5.2.10 files>`
  from sha256-pinned sources. The licence is
  `public/widget/fonts/OFL-Figtree.txt` (an OFL licence `.txt` is the only
  non-woff2 file allowed in `fonts/`). No other template names Figtree, so
  their visitors never download it. For an `-intl` id, prepare() warms the
  Latin file, and in Turkish the Turkish file too (that first paint draws
  ğ ş İ): en 18.5 KB, tr 20.9 KB. Code in articles is the system monospace
  (no DM Mono), as is the call widget's reference code.
- Call widget faces: the family stacks live in the skins only (the call
  scripts name no family; `designContract.test.ts`). WebYar: `IRANSansWY`
  first in RTL, `InterWY` first in LTR (an English page never downloads
  IRANSans); Respok: `FigtreeWY` first in LTR, `IRANSansWY` first in RTL. At page
  load the host stays hidden until both stylesheets have loaded and, for a
  launcher that shows text (every style but `round` and `dark_square`), the
  faces that text needs are in (1 s at most; Persian: IRANSans 400 + 700;
  WebYar English: the InterWY Latin file; Respok English: `figtree-latin`).
  On the first intent the core warms the panel's first paint: it reads the
  root's computed stack and loads its first family for a sample of the
  locale's script, so the browser fetches exactly the faces whose
  `unicode-range` the text needs (Persian ≤ 120 KB, English or Turkish ≤ 50 KB;
  `e2e/callWidgetBehaviour.spec.ts` item 8 checks the files per brand and
  language). A touch screen's idle prefetch brings the panel's two files
  only: nothing of the panel is painted before an intent (a hidden panel
  that is laid out still fetches its faces), so a page view that never
  opens pays no panel face (item 10 checks it).
- `prepare(context)` (`context = { locale, templateId }`) warms only the faces
  the locale's FIRST paint draws, resolves within 500 ms even if a font never
  arrives, and never throws. A Persian first paint may cost at most 120 KB of
  fonts, an English or Turkish one 50 KB. Older loaders pass no context:
  behave as Persian. The loader runs prepare() once the fonts stylesheet has
  loaded (or failed, or 800 ms passed).

- Faces of the visitor languages: IRANSans is for Persian only. Arabic, Urdu,
  Hebrew, Hindi, Chinese, Japanese and Korean read in the visitor's own system
  faces (`:lang()` stacks in each template stylesheet: `--wy-script`, with
  `--wy-latin` before it for Latin words and digits), so they download no
  font. IRANSans must never be in such a stack, even last: it holds most
  Arabic letters and not all, and a word would mix two faces
  (`templateRules.test.ts`, "a language IRANSans is not for").

## 4. Renderers are pure presentation

- No network or storage: no `fetch`, `XMLHttpRequest`, `WebSocket`,
  `EventSource`, `sendBeacon`, `localStorage`, `sessionStorage`,
  `indexedDB`, `document.cookie`, dynamic `import()`, `eval`,
  `new Function`, and no address of any host. URLs a template shows
  (links, logos) come from the view-model.
- Interaction is expressed with `data-*` behaviour hooks the core binds;
  visual classes carry no behaviour. Never rename an existing `data-*` hook.
- A stylesheet's `:has()` selector stands in a rule of its own, never in a
  selector list with others: a browser without `:has()` (Chrome/WebView
  < 105, Safari < 15.4, Firefox < 121) drops the whole rule, so the other
  selectors lose it too (`default`'s chat header once showed both
  reply-time lines there). The state a browser without it keeps must read
  right (`templateRules.test.ts` checks every template stylesheet,
  `e2e/widgetHasFallback.spec.ts` the chat header).
- A chat stylesheet's lengths (and those of the rules the loader and Smart
  Engagement write) are px, never `rem`: `rem` is the font size of the
  customer's `<html>` (62.5% in many themes), also inside a shadow root, so a
  part sized in it shrinks beside its px text. A custom property it
  reads is one a stylesheet or script of the widget defines. A help article's
  code block and table, wider than the panel, scroll in their own box: the
  panel's scroller hides what is past its edge
  (`templateSheets.test.ts`, `e2e/widgetHostPage.spec.ts`).
- A height in `dvh` has the same height in `vh` before it: a browser that
  does not know the unit (Chrome < 108, Safari < 15.4, Firefox < 101) drops
  the declaration, and a panel without a limit stands above a short window
  with its close button.
- A help article's numbered step stacks its paragraphs and lists (the `li` is
  never a flex or grid row). A template that draws the numbers itself starts
  its counter at `var(--wy-ol, 0)`: Core's sanitizer writes that on a list
  with a `start` of its own or a `reversed` one, the step sets it back to
  `initial` for a list inside it, and `ol[reversed]` counts down
  (`templateSheets.test.ts`, `e2e/widgetHostPage.spec.ts`).
- Avatars (owner, 2026-10-24): a person without a photo (an operator, a
  team member, an article's author) is the platform's person silhouette and
  the workspace without a logo its storefront (`shared/avatarGlyphs.ts`),
  never a letter; the AI without a logo of its own wears the workspace's.
  A renderer emits the tile empty (`aria-hidden`, its tone class kept) and
  its stylesheet paints the glyph with `background: currentColor` and
  `mask: var(--wy-person)` / `var(--wy-workspace)` (with `-webkit-mask`),
  whose URIs live once in Core's `runtime.css`. Not a byte of JS
  (`src/test/widget/avatarGlyphs.test.ts` boots every template and fails
  on a letter). The call widget: `.sil` (the person, `runtime.css`) and
  `.lg.ws` (the business, the panel's stylesheet).
- Two things every chat template draws for Core: a failed visitor message's
  `failText` (why it was not sent, in the visitor's language: no connection
  yet, too many at once, too long, chat not available) in place of the
  generic `msgFailed`, on a run of its own (`'x' + index` as its group key,
  so its Retry stays on it); and the composer pill's `data-chars-left`
  (what is left of the 5,000-character limit, set by Core from 500 on),
  drawn by the template's stylesheet with `content: attr(data-chars-left)`.
  A hook only a new template needs is a renderer feature (§2): Core's code
  for it goes in `runtime-ext.js`, not in `runtime.js`.
- What Core puts in a template's own places, so a template draws nothing
  more for it: the owner's composer text (`config.placeholderText`) as the
  composer's `placeholder`; the owner's offline message
  (`availability.offline_message`) as the leave-a-message form's
  `presence.introLabel`, and, in the offline mode "show only the offline
  message", as the empty thread's welcome (`config.welcomeMessage` while that
  thread is drawn, the composer hidden). The availability itself is read
  again while the panel is open (`GET /api/widget/availability`), so a
  template drawing it from `config.availability` and the presence store
  follows it. The status labels the owner wrote in the visitor's language
  (`availability.labels.own`) and the offline message stand in
  `config.words` under the templates' names for them (`online`, `on`,
  `off`, `away`, `awayEmail`, `awayT`; `ownWords` in `runtime.js`): a
  template with words of its own reads that map first. A text of the owner's
  set in a line of the widget's comes with its own direction in it
  (`ownText`: isolates, only when it differs from the widget's); a block that
  is the owner's text alone gets it from `runtime.css`. And, above a thread
  whose history did not come, Core's own
  line with its Retry (`.wy-empty` with a `.wy-btn-outline`, in the chat
  frame, the composer staying): a template's stylesheet styles both classes.
- What else every chat template gets from Core (2026-10, round C3):
  - a visitor message with `threadStart: true` opened a new conversation
    under one that had ended (closed): the template draws a "New
    conversation" divider before it (`wyNewConversation`) and starts a new
    run there; a template that draws the closed line (`closedNotice`) may
    leave it out right under that line (default and t1 do);
  - the microphone is on only while the composer that shows it is in front
    of the visitor: closing the panel, another view, a hidden or locked
    composer, or a full-size call stops the recording, and the note waits
    in the composer, unsent;
  - the panel's `lang` (the widget's language) and its readable accent:
    `--gs-primary-aa` (the colour the loader put on the shell, the kit's in
    place of the uncustomised one, darkened until white on it reaches
    4.5:1; a light one kept, with dark ink) and `--gs-on-primary` (that
    ink), set on `.shell` (runtime.js `Util.readableAccent`), where a
    stylesheet resolves its `--wy-accent` (a custom property inherits its
    value: a token on `.panel` changes nothing below it). `default` and
    `intl` wear them (`e2e/widgetAccentContrast.spec.ts`), so whatever
    stands on the accent there is `--wy-on-accent`, never white; t1 and t2
    compute their own. The Smart Engagement bubble beside the launcher comes
    before Core: until Core has set the ink, `smartClient.js` puts the same
    dark one on the shell for a light colour;
  - on a phone the open panel is modal (`aria-modal`, Tab kept inside);
  - the operator's typing in `[data-typing-row]` / `[data-typing-label]`
    (shown 3.5 s per signal), which `default` draws visibly above its composer;
  - the department picker's markup (`.dept-picker`, `.dept-option`,
    `.dept-option__status` for a department nobody answers now,
    `.dept-option.is-offline`): every template's stylesheet styles it;
  - every field 16px on phones and touch screens, from each stylesheet
    (iOS zooms the page into a smaller field);
  - a list row's `status` is the server's; `closed` reads as over, like
    `resolved` (never "open", no live dot).
- What else every chat template gets from Core (2026-10, round C4):
  - the workspace's privacy line in every visitor form (pre-chat, its
    one-step-at-a-time form, leave-a-message): Core puts
    `.prechat-privacy[data-prechat-privacy]` after the form's
    `.prechat-fields` (or before the leave-a-message button's row): a
    `.prechat-privacy__text` paragraph with the owner's text (or
    `prechatPrivacy`) and the policy link, and, when the workspace asks for
    consent, a `.prechat-privacy__consent` label with its checkbox
    (`[data-prechat-consent]`) and the refusal line (`[data-err="privacy"]`).
    Every template's stylesheet styles it; a template that draws its own
    `[data-prechat-privacy]` keeps it;
  - the help center lists past its first 50 articles: the plain list (a
    template without categories, or a help center without them) reads the
    next page when its scroller nears the end, and the place in the list
    stays across the repaint; a category (`kbCategories`) shows the server's
    count and its own articles (`kbStore.catArticles`), read when opened.
- Three pages of Core every template follows:
  - the preview of a reply beside the closed launcher (`.gs-toast`) is one
    card for all, drawn by `runtime.css`; no template styles it;
  - away with "show only the offline message" and nobody (the AI neither) to
    answer a new conversation, `homeHtml` gets `chatEnabled: false` and
    `notice` (the message, also as `welcomeMessage`): draw the message where
    the start button was, no button, and no line that promises an answer
    (the headers read `config.availability.offline_mode`); help's
    chat button follows `hideChatCta`;
  - `pageHtml(inner)` (optional) wraps a page Core draws itself (the
    department picker): the workspace's name, the way back home, `inner` in
    the view's scroller, the footer.
- One conversation per visitor (owner, 2026-10-23/24; Core's rules in
  `docs/chat-widget-handoff/IMPLEMENTATION_NOTES.md`). The mode is the
  renderer's capability, never a feature flag: Core runs it for a renderer
  that exports `pastBarHtml(vm)` (`typeof Presentation.pastBarHtml ===
  'function'`), so `default` and `intl` get it while declaring no
  `features` (they still never download runtime-ext.js or a late pack).
  Every chat template exports it: `default` draws its own markup, t1 and t2
  forward it to their extras (`x('pastBarHtml', [vm])`; the extras contract
  is then v3: `closedHtml(m)` and `pastBarHtml(vm)` among its surfaces, so a
  renderer refuses extras of an older version). What such a renderer gets:
  - home: `conversations` holds the current conversation only (or none),
    `pastCount` how many are history and `pastUnread` the answers unseen
    there; every `[data-home-action="chat"]` goes to the current one (Core's
    goCurrent), so a template draws ONE such door, never a second, parallel
    «new conversation»; `[data-view="list"]` opens the history;
  - the list is the history (`back` is where the visitor came from; no
    new-conversation control, no open/resolved words: Core decides what is
    current); a closed row opens read-only, an older live one writable;
  - a read-only past conversation: Core removes any `[data-past-bar]` on
    every chat render, hides `[data-input-bar]` and puts
    `pastBarHtml({ current, online })` right before it; its
    `[data-chat-current]` goes to the current conversation (`current`), else
    starts one (`online`) or leaves a message. Core refuses every send,
    quote, draft, file and voice from it; the stylesheet hides the quote
    button there too. Core also hides `[data-reply-preview]` there (a quote
    picked in the current one is back with it), and paints the chat's
    skeleton while a switch between a read-only and a writable thread loads;
  - the `conversation_closed` line on a real close (descriptor and renderer
    `closedNotice`: `features.closedNotice`, or top-level for `default`),
    worded `{name} ended the chat` / `Chat ended` in every template
    (default: Core's `wyEndedBy`, `wyEnded`; t1 and t2 the same words from
    their extras); a resolve draws none (it ends nothing for the visitor);
    the system's close after a quiet period (`metadata.by: 'system'`,
    no `agent_name`) is the nameless `Chat ended`;
  - the rating card under that line (the renderer's `csat`, the template's
    `csat` option), drawn from `view.csat` alone when `view.csat.closedId`
    is the line's id: Core binds `[data-csat-rate]`, `[data-csat-comment]`
    and `[data-csat-submit]` inside `[data-csat]` and talks to the server;
    with `subject: 'ai'` the card names nobody and, where it has a face,
    wears the workspace mark (never a letter, §4 avatars);
  - a menu that draws the history item declares `features.pastChats`
    (t1, t2: runtime-late.js reads it; `default` declares none, its ⋯ is
    runtime-menu.js's own).
- The first impression (P1 of the visitor widget brief,
  `docs/visitor-widget/P1.md`; `presentationFirstImpression.test.ts`):
  - the workspace's topics are `[data-topic]` buttons, only while a chat can
    be started, and none leaves a view exactly as it was. `default` and
    `intl` draw them on home and in the empty thread from
    `config.templateOptions.topics`; t1 in its thread, and on home through
    its extras; t2 under its ask field;
  - two surfaces have no room in t1's and t2's full renderers, so Core calls
    them on the extras MODULE after a paint: `placeHomeTopics(scroller,
    topics)` (t1) and `placeQueue(thread, q)` (t2). The late
    module looks for them before the renderer takes the extras, so they are
    on the module from its load and draw once `create(H)` ran; they are not
    among the surfaces it returns, and leave `v` alone. Both can be called again at any time and
    take their own markup away (`[]`, `null`);
  - the place in the queue (`queuePlace`): `default` and `intl` from
    `view.queue` under the queued line, t1 in that line, t2 by `placeQueue`.
    No minutes while the team is away;
  - Help says `vm.emptyText` when Core gives one (a failed load or search is
    not «no articles»). `default` and `intl` have a search field from the
    seventh article on. Core puts `kb-none` on the panel when nothing is
    published: t1 then takes Help out of its menu;
  - kept apart on purpose: t2's ask field and its examples, reactions,
    instant answers and order row, and t1's stepped pre-chat. Each needs the
    lazy pack, which `default` and `intl` never download.
- Call widget: the presentation (the core and the panel module) never calls
  the network or storage; the runtime never touches the DOM
  (`src/test/callWidgetPresentationContract.test.ts`).
- Shipped JS targets ES2017 (the build lowers it); no new npm dependencies
  in widget files.
- No forbidden template-system tokens (`src/test/widget/noTemplateSystem.test.ts`).
- A renderer's extras (§1) are renderer markup: the same rules, and the same
  scan (`templateRules.test.ts`).
- RTL and LTR from one stylesheet (logical properties), both editions,
  both brands: the RESPOK build must pass `scripts/build/brandAudit.mjs`
  (`src/test/widget/widgetBrandBuild.test.ts` runs it on every file).

## 5. Size budgets

Minified as shipped (`scripts/build/widgetBrand.mjs`), gzip level 5 (what
nginx sends). Numbers live in `BUDGETS` in `templateRules.test.ts`; raising
one is a decision, with the reason in the commit and here.

| File | Budget | Paid on |
| --- | --- | --- |
| chat `loader.js` | 24 KB | every page view of every site |
| chat Core (`runtime.js` as `runtime-<id>.js`, its largest language) | 81.9 KB | first open |
| chat Core's parts (`runtime-part-<id>.js`): `forms` 5 KB, `flows` 4.7 KB, `tickets` 4.6 KB, `lang` 3.9 KB, `controls` 3.7 KB, `shop` 3.3 KB, `home` 1.8 KB, `calls` 2.9 KB | each its own | first open, only with its option (§2, "Core's parts") |
| chat renderer | 20 KB | first open |
| chat stylesheet | 18 KB | first open |
| chat skin | 6 KB | first open |
| chat fonts stylesheet | 3 KB | first open |
| chat template total (renderer + stylesheet + skin + fonts stylesheet) | 40 KB | first open |
| chat `runtime-ext.js` | 8 KB | first open of a t1/t2 template |
| chat `runtime-late.js` | 12 KB | after the first paint of a template with extras |
| chat renderer extras (each `presentation-<renderer>-x.js`; not in the template total) | 12 KB | after the first paint |
| chat `runtime-fab.css` | 2 KB | page views of a workspace wearing a launcher style |
| chat `runtime-emoji.js` | 4 KB | the emoji search's first use |
| chat `runtime-home.js` / `runtime-home.css` | 2 KB / 1.5 KB | the first open of a workspace with home cards |
| chat `runtime-queue.js` | 1.5 KB | a `default`/`intl` visitor waiting in the queue, its option on |
| chat `runtime-lang.js` / `runtime-lang.css` | 2 KB / 1.2 KB | the first open of a visitor with languages to choose from |
| chat `runtime-form.js` / `runtime-form.css` | 7 KB / 2 KB | a form of the workspace's own about to be asked |
| chat `runtime-flow.js` / `runtime-flow.css` | 7 KB / 2 KB | a guided flow the visitor started |
| chat `runtime-shop.js` / `runtime-shop.css` | 9 KB / 2 KB | a message with a product or a coupon card |
| chat `runtime-ticket.js` / `runtime-ticket.css` | 7 KB / 2 KB | the visitor opens their tickets, the ticket form or a ticket's thread |
| chat `runtime-menu.js` / `runtime-menu.css` | 6 KB / 1.8 KB | the panel opens in a workspace with a control of the chat on (`config.controls`) |
| chat `runtime-window.js` | 5 KB | the panel opens, or a reply or a call to tell the other tabs of (`controls.window`) |
| chat `runtime-print.js` / `runtime-print.css` | 4.2 KB / 0.8 KB | the visitor prints the chat |
| chat `runtime-calls.js` / `runtime-calls.css` | 2.5 KB / 0.85 KB | the panel's first open in a workspace that offers the call center's calls in the chat |
| `runtime-share.js` / `runtime-share.css`, both widgets | 5 KB / 1.4 KB | a call of a workspace whose calls may show a screen |
| one language's words (`runtime-i18n-<file>.js`) | 9 KB | a switch of language in the page (a pack language's first paint: the same words inside its `runtime-<file>.js`) |
| call `l.js` (built) | 2.6 KB | every page view |
| call `runtime-i18n-content.js` (the workspace's own texts on a switch) | 1 KB | page views of a workspace with published translations only |
| call engine (built: `runtime-core.js` + one `runtime-i18n-<id>.js`; `runtime.js` whole) | 21.1 KB | first page view |
| call core presentation | 10.5 KB | first page view |
| call `runtime.css` | 4.9 KB | first page view |
| call skin | 2.2 KB | first page view |
| call page-load total (l.js + registry + engine + core + `runtime.css` + skin + fonts stylesheet) | 42.2 KB | first page view |
| call panel module | 18.5 KB | the visitor's first intent |
| call panel stylesheet | 10.8 KB | the visitor's first intent |
| call first-open total (panel module + its stylesheet) | 29.3 KB | the visitor's first intent |
| one font file | 45 KB | when its text is on screen |
| Persian first-paint fonts / English or Turkish | 120 KB / 50 KB | first open |

Core's limit (2026-12-27): `runtime-fa.js` was 68.0 KB before the visitor
widget brief and 95.5 KB with every feature's code in it; with that code in
the parts it is 78.8 KB. The largest language is Russian, 80.9 KB (97.6 KB
before), and the limit 81.9 KB. What is left of the
growth is Core for every visitor (failed loads said and retried, one ring per
message, held messages, reply times, languages' plurals and numbers, topics),
the seams, and the places in the chat, home and Help the options stand in.

Each brand's build is measured as it ships: the loader in both (the RESPOK
build leaves out the Iran region's kit), each chat template in the brand of
every edition that offers it (`EDITION_CHAT_WIDGET_TEMPLATES`: Iranian →
`iran`, International → `respok`), Core's modules in both. The call widget
likewise: each call template in its own brand's build (`default` → `iran`,
`intl` → `respok`), the files every call template ships (loader, registry,
engine, `runtime.css`, the core, the panel pair) in both, the larger
counting; the call `l.js` is measured **built**: with the names a build
writes into it (`__CALL_WIDGET_BUILD__` made as `scripts/call-widget-hash.js`
makes it, each file's shipped bytes' sha256, and the chat build's names for
the fonts stylesheet and LiveKit), not as its raw source and not with a
repeated fake hash (which compresses 75–77 B better than real names); the
test checks its names and its `l.js` against what the script itself writes
on a scratch tree.

The call caps were set for the 2026-10 designs (owner decision: the design
may cost what it needs, measured, plus a small headroom): each is the size
measured on 2026-10-19 + max(250 B, 6%), rounded up to the next 100 B. Before
that, the round-7 search for waste in the two files above their estimates
(the core 9.8 KB vs 8.5, the panel module 17.4 KB vs 15) measured each
function's share of the shipped gzip: the bytes are spread over the drawn
features (the nine launcher styles 1.0 KB, the chat stacking 0.6 KB, the
theme pipeline 0.6 KB, the lazy-panel loading 0.45 KB in the core; some 60
screen and control builders of 0.05–0.8 KB each in the module), with no
lowered-syntax helper, no unused function and one dead statement (removed,
18–22 B). The core's cap was set again on 2026-10-20 (round 7b), the same
way, after WebYar's stage hold for colours lighter than its lightest preset
(+32 B in the core, +129 B in WebYar's skin; the page-load total's cap
comes out unchanged). Measured (gzip 5, as shipped; at `6f8af41`, before
the designs, in brackets):

| Cap | Measured | Cap set | Why it grew |
| --- | --- | --- | --- |
| `l.js` built | 2,254 iran / 2,253 respok (2,055) | 2,600 | `ensurePanel` (the panel's lazy load, the active-call preload) and the panel pair's two names in the build |
| engine `runtime.js` | 19,863 iran / 19,792 respok (17,105) | 21,100 | the design's strings in fa/en/tr, positions, transfers (E19), cancel during loading (E21), callback booking, connection quality, level meter, microphone retry, camera denied, operator reference privacy |
| core `presentation-default.js` | 9,816 (7,821) | 10,500 | nine launcher styles and their states, placements, chat stacking, theme and accent pipeline (with Respok's stage tint and WebYar's stage hold), digits and dates, the lazy panel's loading and readiness, the launcher faces' wait |
| `runtime.css` | 4,561 (3,621) | 4,900 | design tokens with their `@supports` fallbacks, nine launcher styles, five placements, launcher motion |
| skin | 1,886 `intl` / 323 `default` (519 / 269) | 2,200 | Respok's skin re-keys every non-chrome rule of the design (launcher, panel, stage); WebYar's adds its stage hold |
| page-load total | 39,806 `intl` / 38,315 `default` (32,555 / 32,369) | 42,200 | the sum of the above (registry 337 and fonts stylesheet 1,161 unchanged) |
| panel module | 17,445 respok / 17,024 iran (new) | 18,500 | every panel screen (19 screens, light and stage), forms, callback steps and slots, media, the minimised bars, the phone sheet; the Respok build adds its lockup |
| panel stylesheet | 10,167 (new) | 10,800 | the panel frame, every screen, the stage, video, the minimised bars, the phone sheet and full screen, panel motion |
| first-open total | 27,612 respok / 27,191 iran (new) | 29,300 | panel module + its stylesheet, on the visitor's first intent only |

A page view that never opens the call panel pays the page-load total only
(+5.9–7.3 KB over `6f8af41`); the panel's 27.6 KB come on the first intent
(pointer over the launcher, focus, a press), before the click.

Since 2026-11-24 the engine also ships cut by language
(`scripts/build/runtimeLocales.mjs`, `scripts/call-widget-hash.js`): its
strings are blocks between `// @locale <id>` markers in `runtime.js`, and the
build writes `runtime-core.js` (the engine without them) and one
`runtime-i18n-<id>.js` per language, which adds its strings to
`window.__ccw_i18n`. A built `l.js` runs the core with the widget's language
only: the visitor's pick (`ccw_locale`) or the bootstrap's default, started
with the page-load scripts, else the one the engine asks for
(`missingLocale`) before the mount; a language the visitor switches to comes
then (`loadLocale`). A language file that fails sends the loader to the
fixed names, where `runtime.js` keeps every language (as for the operator
preview and the raw `l.js`). Measured that day (gzip 5, as shipped, iran):
`runtime.js` 20,583 B before, 20,754 B whole after; a built page load runs
the core 12,838 B with Persian 3,454 B (16,292 B), English 2,738 B or
Turkish 3,102 B, 4.3–5.0 KB less; `l.js` built 2,470 B (the cut's names
and its loading). The engine's cap is checked on both: the core with the
largest language, and `runtime.js` whole.

The International skins on 2026-10-18: `presentation-t1-intl.css` 2.1 KB
and `presentation-t2-intl.css` 2.0 KB (of 6), in both builds.

After P1 (2026-12-25, gzip 5, larger of both builds):
`presentation-default.js` 16,420 B and `.css`
13,210 B; `presentation-t1.css` 15,421 B, `presentation-t2.css`
16,158 B; `presentation-t1-x.js` 6,732 B, `presentation-t2-x.js` 6,787 B;
`runtime-home.js` 985 B and `.css` 778 B. `presentation-t1.js`
(19,590 B) and `presentation-t2.js` (19,945 B) are full: new markup goes to
their extras.

A launcher look belongs to `loader.js` (every page view): a template that
wants its own launcher must fit the loader budget, or take its look from
config instead of new code. A launcher style that not every site wears
goes in `runtime-fab.css` (§2), never in the loader. Sizes on 2026-10-18,
after issue #340 (gzip 5, as shipped): the loader 23.1 KB in the Iranian
build (23.7 KB before: RESPOK's kit left out, the styles' wiring added),
22.6 KB in RESPOK's (22.1 KB before: the Open logo added).

The build supports a second kit marker, the mirror of the Iran region's
`@iran-kit` (left out of the RESPOK build): `/* @intl-kit:begin */ …
/* @intl-kit:end */` with the switch `var INTL_KIT = true;` is left out of
the Iran build (`scripts/build/widgetBrand.mjs`, the widgets' copy of the
dashboard's `SHIPS_INTL_KIT`; every build refuses malformed markers of
either kit; a name a deleted block defines must be used only inside
`if (INTL_KIT ...)` branches, or the Iran build fails). It holds
RESPOK-only loader code: RESPOK's launcher kit (`RESPOK_KIT_CSS`, its
Thread and Open glyphs, `respokKitOn`, `rpkOpen`, `ensureRespokKitStyle`;
the operator preview's copy is `shared/respokLauncher.ts`), whose uses
(the button, its badge, the shell's `lg-thread` / `lg-open`) sit behind
`INTL_KIT`, so the Iran loader does not pay for it. The edition is the
database's (`platform_settings.region_mode`, which the Super Admin may
switch; a missing row is International) and the brand the build's: an
Iran-brand deployment switched to the International edition then shows
the plain launcher instead of RESPOK's, with no other brand's art, as the
dashboard's Iran build goes without International-only extras (decided for
issue #340; `widgetBrandBuild.test.ts` pins both loaders and boots the Iran
one in the International edition). The build checks every name a deleted
block declares, each declarator of a `var a = 1, b = 2;` or `var a, b;`
included, and its function and class declarations, and refuses a
declaration it cannot read (a destructuring one).

## 6. Server side (no per-template work, but do not undo it)

- The server picks ONE template per request and sends only its asset URLs;
  per-template server cost is an in-memory lookup.
- Widget config is cached per workspace in each API process (60 s, with
  cross-node invalidation over Postgres LISTEN/NOTIFY), and the bootstrap
  returns it inline, so a page view costs one API request and no database
  query on a cache hit: `docs/operations/WIDGET_CONFIG_CACHE.md`. A template
  that needs new settings adds them to that snapshot, never a per-request
  query.
- Which template a workspace wears is the Super Admin's catalog
  (`widget_edition_settings.chat_templates`, in the platform snapshot) and
  the workspace's `widget_settings.widget_template_id` (migration 275,
  `shared/chatTemplateCatalog.ts`). A template in the edition's `offered` is
  disabled until the Super Admin enables it, so shipping one changes nothing
  for visitors. Its options (`CHAT_TEMPLATE_OPTIONS`) reach the renderer as
  `config.templateOptions`; its display names stay in the dashboard and never
  reach the widget. See `docs/operations/EDITIONS.md`, "The chat widget
  template catalog".

## 7. Before a template ships

1. `npx vitest run src/test/widget/templateRules.test.ts src/test/widget src/test/edition src/test/perf`
2. Build both brands in a scratch copy:
   `VITE_BRAND=iran node scripts/widget-hash.js && VITE_BRAND=iran node scripts/call-widget-hash.js`,
   the same with `VITE_BRAND=respok`, then
   `VITE_BRAND=respok node scripts/build/brandAudit.mjs dist`.
3. If `nginx.conf.template` changed: render it with
   `envsubst '${BACKEND_URL}'` and run `nginx -t` on it.
4. Open the template in a real browser for fa and en: the panel opens in its
   own typeface, and only the expected font files are requested.
5. The widget Playwright specs (`e2e/widget*.spec.ts`) locally: CI does not
   run them.
6. A call template: its harness and specs locally, one worker
   (`docs/call-widget-handoff/IMPLEMENTATION_NOTES.md`, "Visual QA"):
   `e2e/callWidgetScreens.spec.ts` (Tier A: every state of both brands
   against the re-rendered reference HTML, ≤ 0.20% of pixels and box probes
   within ±0.5px; `npx tsx e2e/harness/callScreens.ts --matrix` for every
   preset accent and radius), `e2e/callWidgetBehaviour.spec.ts` (no rebuild
   per tick, minimise and restore, forms, audio, accessibility, reduced
   motion, digits and dates, fonts, phones, the lazy panel, transfers) and
   `e2e/callWidgetPlacement.spec.ts` (the eight placements, the chat widget
   on the same page in both load orders, the page lock).
