# RESPOK edition of the widget stories: brief and rules

The owner (2026-12-20): «دقیقا همینایی که درست کردی برای ریسپاک هم درست کن و تو فولدر جدید بزار».
So: the same six widget stories as WebYar's (s1-widget and f1–f5), for RESPOK, delivered
to a new folder. The concept, the five acts, the choreography, each story's own device and
its timing stay WebYar's. What changes is the brand (RESPOK), the language (English, left to
right) and the widget (RESPOK's real widget: the International edition, template `t1-intl`,
RESPOK's own launcher).

Read first: `SPEC.md` and `SERIES-FIX.md` (the WebYar series), `../README.md` (the kit and
the recorder `kit/widget-story.cjs`), then the WebYar story you are porting (all its files).

## Ids and folders

| RESPOK id | from | what |
|---|---|---|
| `rs1-widget` | `s1-widget` | the logo → the real widget → a Q&A about RESPOK. It is the RESPOK base: lockup, flight, look |
| `rf1-ai` | `f1-ai` | the AI agent at 3 a.m., a fashion store |
| `rf2-voice-call` | `f2-voice-call` | a voice call in the widget, a beauty clinic |
| `rf3-video-call` | `f3-video-call` | a video call, a home decor store, viewfinder + REC |
| `rf4-photo` | `f4-photo` | a photo in the chat, a sneaker store, polaroid |
| `rf5-voice-note` | `f5-voice-note` | voice notes, a travel agency, captions |

`NAME` in `capture.cjs` equals the folder's name. Never edit a WebYar story's folder,
`kit/kit.css`, `kit/widget-story.cjs` or `../finals/`. The shared RESPOK files
(`kit/respok.css`, `kit/brand/respok-*`) are made with `rs1-widget`; the f-stories use them as
they are (a story-only rule goes in the story's own `stage.css`).

## Toolchain for these renders

- `REPO=/tmp/claude-0/s/578811589358/scratchpad/main-new` (a worktree of current main, `cd06a55`, with `node_modules`).
- Output outside the repository: `node rf1-ai/capture.cjs /tmp/claude-0/s/578811589358/scratchpad/rout/rf1-ai --only 3.2,9.5 --until 9.6`.
- The recorder takes `launcherKit: 'rpk-kit'` (RESPOK's button: boot wait, glyph box `kit.GLYPH_RPK`, default
  shadow rules `kit.COVERED_RPK` + `kit.EXIT_RPK`) and `contextOptions: { locale: 'en-US', timezoneId: 'Europe/London' }`.

## RESPOK, as the repository has it (verified 2026-12-20 on main `cd06a55`)

- Name: **RESPOK**, written in capitals in every copy line (the apps, `android/app/src/respok/.../BrandCopy.kt`). The logo's wordmark is the drawn lowercase "respok": never type it as the logo.
- Logo files (copied into `kit/brand/`): `respok-thread-horizontal-color.svg` (the primary lockup, outlined, from `public/brand/intl/`), `respok-thread-symbol.svg` (the Thread symbol: the Question pill and the Answer pill), `respok-lockup-thread.svg` (the same lockup with the wordmark as round-capped strokes, from the brand kit in `docs/chat-widget-handoff/shared/brand/respok/`), `respok-thread-wordmark-color.svg`.
- Colours (brand kit v1.0, `docs/chat-widget-handoff/respok/README.md`): Ink `#16142B` (main colour, text, the launcher), Signal `#FF5A3C` (live, the Answer pill, highlights), Signal Deep `#D3361A` (badges, error), Slate `#5E5C75` (secondary text), Mist `#E4E3EC` (lines), Paper `#F5F5F8`, Away `#A9A7BC`, White. Hero gradient with Ink: `linear-gradient(155deg,#302C59 0%,#1E1B3B 50%,#16142B 100%)`. Contrast: Signal on white only for large text and icons (3.1:1); Signal Deep on white 4.5:1.
- Type: Figtree (400–800; the kit's `figtree-latin.woff2` is variable 300–900).
- The widget: edition `international`, template `t1-intl` (the t1 renderer with RESPOK's skin `presentation-t1-intl.css`), English, left to right, sentence case, Latin digits, times like "2:11 PM", Gregorian dates in the visitor's zone (`calendar: 'gregorian'`, `timeZone: null`). Message sides stay physical: the visitor on the right, the team on the left.
- The launcher (`shared/respokLauncher.ts`, loader `@intl-kit`): class `rpk-kit` (+ `rpk-kit-brand` for the seeded colour), an Ink circle with the Thread glyph (the Question pill white, the Answer pill Signal). Its first reveal is the loader's `playFabEntry`: a Web Animation `translateY(var(--gs-fab-exit,112px))` → `translateY(0)`, 280 ms, `cubic-bezier(.22,1,.36,1)`. There is no ping. Away (outside hours): class `rpk-kit-away`, the Answer pill turns into an outline in Away `#A9A7BC`. `rpk-kit-arrive`: the Answer pill slides in (a message arrives while the panel is closed).
- The footer credit: `poweredBy.logo` = `${ORIGIN}/brand/intl/respok-thread-horizontal-color.svg` (configSnapshot.ts: the International template credits the platform with its horizontal logo).
- Channels: RESPOK has every channel but Bale (`shared/edition.ts`: Bale is the Iranian edition's only). So no Bale anywhere.
- Apps: iPhone, Android (`RESPOK-Android.apk`), Windows (`Respok.exe`) and Mac (`RESPOK.app`). The iPhone app is not in the App Store yet, but the owner said (2026-12-20) to name it: they publish it before the launch. Only Bale goes.
- Web: the site is `respok.app` (the panel `app.respok.app`).

## The widget config for RESPOK (`widgetConfig()`)

Start from the WebYar story's `widgetConfig()` and change only what makes it RESPOK's:
`edition: 'international'`, `calendar: 'gregorian'`, `timeZone: null`, `locale: 'en'`,
`widgetLanguage: 'en'`, `brandName`/`workspaceName`/`platformName`/`platformBrandName: 'RESPOK'`,
`poweredBy: { text: 'Powered by', brand: 'RESPOK', url: 'https://respok.app', logo: `${ORIGIN}/brand/intl/respok-thread-horizontal-color.svg` }`,
`templateId: 't1-intl'`, `presentationSkinUrl: w('presentation-t1-intl.css')`, every text field in
English (launcher text, welcome, labels, offline texts), the team's names in English, and the
workspace logo a RESPOK one (the Thread symbol on a light tile, the story's own `workspace-logo.svg`).
Keep `primaryColor: '#3B82F6'` (the seeded colour, which the widget reads as the brand's: Ink).
Check every other field against `server/services/widget/configSnapshot.ts` on main.

## The words (English)

Faithful to the Persian, natural in English. No new claims, numbers or features. Team and AI:
polite, complete written sentences, no slang (common contractions are fine). Visitors: casual
and short. No emoji. Typographic quotes (“ ” ’). No single word alone on the last line of a
bubble, a headline or a caption.

- The lockup's line: "Online customer support, <b class="accent">all in one place</b>"
- Title lines, the pattern "X, <b class="accent">Y</b>":
  - rf1: "AI assistant, <b>answering 24/7</b>"
  - rf2: "Voice calls, <b>right inside the widget</b>"
  - rf3: "Video calls, <b>no app to install</b>"
  - rf4: "Photos and files, <b>right in the chat</b>"
  - rf5: "Voice notes, <b>instead of typing</b>"
- rs1's Q&A:
  - visitor "Hi, what is RESPOK?"
  - team "Hi! RESPOK is online customer support, all in one place: live chat on your site, voice and video calls, and a 24/7 AI agent."
  - visitor "What about my Telegram and Instagram messages?"
  - team "All in one inbox: Telegram, WhatsApp and Instagram."
  - visitor "Is it on mobile too?"
  - team "Yes! iPhone, Android, Windows and Mac apps, plus the web panel at respok.app."
- The URL pills: rs1 "Your store", rf1 "Your fashion store", rf2 "Your beauty clinic", rf3 "Your home decor store", rf4 "Your sneaker store", rf5 "Your travel agency".
- Each f-story translates its own words (questions, answers, chips, captions, the stage's own labels) under these rules. Names: the operator «سارا» is "Sara".

## The look

- White, with RESPOK's colours (Ink, Signal; Paper and Mist for quiet surfaces). Never a dark story, except where the real widget draws dark (call surfaces).
- `kit/respok.css` (made with rs1) holds the RESPOK stage: the backdrop's soft corner light in RESPOK colours, Ink type in Figtree, `.accent` in RESPOK's accent, the lockup, the tagline and the title line with its glyph disc (an Ink disc with a white line icon), so every RESPOK story draws them the same.
- The lockup: RESPOK's horizontal Thread lockup, built in RESPOK's own motion (e.g. the Question pill, then the Answer pill sliding in as the launcher's `rpk-kit-answer` does, then the wordmark). The flight: the Thread symbol flies to the launcher's glyph (`geo.glyph`), takes the button's colours (the Question pill white on Ink) as the real button rises in, gives way to the real glyph, and at the end flies back to the centre.
- No people, faces, photos of people, stock or AI-generated images. Operators: the platform silhouette. Instagram safe area: every text between y 250 and y 1580, side margins at least 72 px.
- The lockup, the tagline, the title line and the final hold are identical across the RESPOK series (rs1 sets them). Each f-story keeps its own device (f1 clock chip and stars, f2 sound rings, f3 viewfinder and REC, f4 polaroid, f5 sound bars and captions), recoloured for RESPOK.

## Checks before a story is done

- `--only` stills at every moment that changed, looked at full size: no Persian or Arabic script, no WebYar name, mark or turquoise anywhere; RESPOK's launcher, skin and footer credit.
- The full render: no `errors`, no `aborted` requests; ffprobe 1080x1920, H.264 High, yuv420p, 30 fps.
- The final hold next to rs1's final frame: the lockup at the same place.
- `git -C $REPO status --porcelain` empty.
