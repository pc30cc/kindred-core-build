# WebYar Instagram story kit

Everything made for WebYar's Instagram stories up to 2026-12-17: the shared kit,
every story's source and the finished files. A new story is quickest when it
starts from the nearest existing one (the recipe below).

Proven on 2026-12-17: from a clean copy of `stories/`, with the repository at
`8980fb209` (main), `node f1-ai/capture.cjs out/f1-ai --only 13.8 --until 14` gave a
still that is pixel-identical to `finals/f1-ai/f1-ai.png` (0 differing pixels).

## What is here

- `stories/`: the sources.
  - `kit/`: the shared files.
    - `kit.css` holds the fonts, tokens, backdrops, type scale and keyframes. Its `.theme-light` block is the white look.
    - `render.cjs` renders the CSS-only stories.
    - `fonts/` holds IRANSans 400/500/700 and Figtree.
    - `brand/` holds the logo SVGs. Never retype the logo as text.
  - `SPEC.md`: the brief and rules for the whole series. Read it first.
  - `SERIES-FIX.md`: the one spec the feature stories follow (lockup, title line, final hold, voice, white). Read it second.
  - `s1-widget/`, `f1-ai/` … `f5-voice-note/`: the widget stories. Each one records the repository's real chat widget (`public/widget`) in a white stage.
  - `s2-live-chat/` … `s9-highlights/`: the older CSS-only series, built before s1-widget replaced the concept.
  - `s1-brand/`, `s1-intro/`: superseded by `s1-widget`. Kept for history.
  - `s0-*`: the kit's samples.
- `finals/<id>/`: the finished `<id>.mp4`, its poster `<id>.png` and `<id>-contact.png` (a frame every 0.5 s).

| id | what | length | poster at | status |
|---|---|---|---|---|
| s1-widget | logo → the real widget → Q&A about WebYar | 27.6 s | 19.81 s | approved by the owner, on the Mac (`1-widget/`) |
| f1-ai | AI agent at 3 a.m., a fashion shop | 29.77 s | 13.80 s | final, on the Mac (`امکانات-ویجت/۱-…`) |
| f2-voice-call | voice call in the widget, a beauty clinic | 28.57 s | 13.33 s | final, on the Mac |
| f3-video-call | video call, a furniture shop, viewfinder + REC | 31.93 s | 21.23 s | final, on the Mac |
| f4-photo | photo in the chat, a sneaker shop, polaroid | 28.27 s | 17.49 s | final, on the Mac |
| f5-voice-note | voice note, a travel agency, captions | 26.43 s | 17.53 s | final, on the Mac |
| s2 … s8, s9 | older 8 s CSS stories and 5 highlight covers | 8 s | 7.6 s | rendered white; never delivered. Ask the owner before using them |

All files are 1080x1920 at 30 fps, H.264 High, yuv420p and crf 17, with no metadata beyond ffmpeg's own.

## Toolchain

- Node and Playwright come from the repository checkout (`$REPO/node_modules/playwright`). Run `npm ci` in the checkout if `node_modules` is missing.
- Chromium is the environment's own (`/opt/pw-browsers`). The scripts find it themselves, or set `CHROME`.
- ffmpeg is part of the environment image (`/usr/bin/ffmpeg`).
- Env:
  - `REPO`: the repository checkout. Default `/home/user/kindred-core-build`. The widget stories serve `$REPO/public/widget` and its fonts.
  - `PW`: the Playwright package path, if not the checkout's.
- Fidelity: the widget stories show whatever the checkout's widget draws. To re-render an exact copy of a delivered story, point `REPO` at a worktree of main as of its render (2026-12-16, around `a0c62a19b`). For a new story, use current main.

## Rendering

CSS-only stories (s0–s9):

    cd stories && node kit/render.cjs s2-live-chat/index.html out/s2-live-chat [--no-video] [--guides]

It prints JSON with `unsafe`, `overflow` and `errors`, and all three must be empty. The `data-duration` and `data-poster` attributes on `<html>` set the length and the poster time.

Widget stories (s1-widget, f1–f5):

    cd stories && node f1-ai/capture.cjs [outdir] [--only 3.2,6.4] [--until 8] [--keep-frames] [--fps 30]

- `--only` writes stills at those seconds. The whole timeline still runs, so use `--until` to stop early.
- A full render takes a few minutes and writes `out/<id>/<id>.mp4`, `.png` and `-contact.png`.

## Anatomy of a widget story (the template)

Each widget story is four files and the same five acts.

- `index.html`, `stage.css`, `stage.js`: the stage.
  - The white kit backdrop and the lockup: the logo at top 690/width 600, the tagline at 968, and the title line «X، Y» at 1062 with its 56 px glyph disc.
  - A browser window with the business's page. The URL pill reads «… شما».
  - The flying brand mark, the drawn mouse cursor and the story's own device (clock chip, sound rings, viewfinder, polaroid, captions).
- `capture.cjs`: the story's config. The recorder itself is shared: `kit/widget-story.cjs` (since 2026-12-17). A story's file holds only what is its own, in this order:
  1. Constants: the origin (a reserved `*.example` name that never resolves), the workspace id, the virtual clock start, the geometry (`ZOOM` 2.05, the `HOST` rect, `PANEL_H`).
  2. The words: the team's and AI's replies, and the visitor's typed text.
  3. The timeline `T` and the ending `END`, in story seconds. `buildEvents()` turns them into scheduled actions: real mouse moves, clicks, keystrokes, and realtime frames from the stand-in driver.
  4. `widgetConfig()` in `configSnapshot.ts`'s shape, the team and template options, and the stand-in realtime driver (`FAKE_DRIVER`).
  5. The in-memory API (`api`, and `early` for answers held until a story moment): every `/api/widget/*` call the feature makes is answered in the server's real shape.
  6. `plan(geo)`: the stage plan (the mark's flight, the cursor's first glide and click, the story's device).
  7. `handlers`: the story's own events (`measure-*` glides, `answer`, `typing`, `invite`, …).
  8. `kit.main({...})`: the config and the hooks it needs (see the list at the top of `kit/widget-story.cjs`).
- `kit/widget-story.cjs` does everything the stories did the same: the hermetic browser (no DNS, a dead proxy, every request answered or aborted), the page with the real loader tag, the widget's files from `$REPO/public/widget`, the boot and the freeze onto the virtual clock, the widget pinned and zoomed into the browser window, the geometry (the lockup's mark, the launcher's glyph, `tipOnLauncher`), the shared events (`classes`, `down`, `up`, `char`, `enter`, `park`, `launcher-class`, `story-class`, `host-class`), the frame loop (advance 1/30 s, run the due events, move the real mouse along the drawn cursor, seek every animation in the page and the shadow root, screenshot), and the encode, poster and contact sheet. Its hooks cover what differs: a fast-forward (`warpMs`), events on their own clock moment (`eventClock`, f5), extra boot waits (`bootReady`), a custom animation seek (`stepAll`, f4), per-frame work before the stage (`beforeStage`, f2) or after the flight (`afterFlight`, f3's camera), and the report.
- The five acts:
  1. The lockup builds and holds (0 to about 4 s). It is fully gone before the site rises.
  2. The site rises. The mark flies to the corner and becomes the real launcher (enter + ping).
  3. The cursor hovers and clicks. The real widget opens, and the feature plays out inside it with real typing, real Core behaviour and real templates.
  4. The cursor closes the panel with the widget's real X. The launcher returns, and the mark flies back to the centre.
  5. The lockup rebuilds and holds still for 2.0 to 2.5 s.

## Making a new story fast

1. Pick the nearest story and copy its folder:
   - `s1-widget` for the plainest chat (the team answers);
   - `f1-ai` for anything the AI answers (held answers, Q&A chips, the night clock);
   - `f2-voice-call` or `f3-video-call` for calls (the LiveKit stand-in, a fast-forward);
   - `f4-photo` for attachments (the file chooser, held uploads);
   - `f5-voice-note` for audio (the media stand-ins).
2. In the copy, change:
   - `NAME` (it must equal the folder's name: the page is served at `/<NAME>/index.html`);
   - the site in `index.html` and `stage.css` (the business, the URL pill «… شما»), and the origin;
   - the title line «X، Y» and its icon;
   - the words;
   - `T`, `END` and `buildEvents()`;
   - the API answers the feature needs (look at the server route the widget calls, and answer in its real shape);
   - `plan()` and the `handlers` for the new glides and the story's own device.
   Leave `kit/widget-story.cjs` alone unless every story needs the change; a story-only need is a hook in its own `kit.main({...})`. If the kit must change, re-render s1-widget and f1–f5 and compare them with the previous kit's renders (below).
3. Iterate with `--only` stills at the moments that matter (`--plan` prints the timeline's moments). Look at every still at full size.
4. Render in full, then run the checks in `SERIES-FIX.md` §7:
   - stills at the moments you changed;
   - the final hold next to s1-widget's at 27.0 s;
   - the flicker scan;
   - ffprobe;
   - `git -C $REPO status --porcelain` empty: the repository is never touched.
5. Deliver to the Mac (below) and report to the owner in Persian.

### Checking a kit change

Render the six widget stories with `--keep-frames`, once with the old kit and once with the new, against the same `REPO` on the same machine. Hash the PNG frames (`ffmpeg -framerate 30 -i <frames>/f%05d.png -f framemd5 -`). Do not compare the mp4s by md5: x264 does not give the same bytes twice here, and `finals/` were encoded elsewhere. Use PSNR against `finals/`.

Repeatability: no widget story is frame-exact from run to run, even with an unchanged recorder. A few percent of the frames differ between two runs of the same code, scattered single frames plus a few short stretches. The causes:
- a hover's transition starts a frame early or late (the browser updates `:hover` on its own schedule);
- a keystroke's or a realtime frame's repaint lands either side of a screenshot (the `settle()` waits are real time);
- in f5, the captions follow the real `<audio>` playback.
So compare with the old recorder's own run-to-run noise, not with zero.

The kit's acceptance run (2026-12-17, `REPO` at `8980fb209`, two renders at a time, 4 CPUs). The numbers are differing frames, by hash of the PNG frames:

| story | frames | old kit vs old kit | old kit vs new kit |
|---|---|---|---|
| s1-widget | 827 | 54 | 48 |
| f1-ai | 893 | 27 | 21 |
| f2-voice-call | 857 | 38 | 42 |
| f3-video-call | 958 | 61 | 69 |
| f4-photo | 848 | 49 | 45 |
| f5-voice-note | 793 | 43 | 40 |

All twelve renders reported no errors and no blocked requests. f3's longest run of differing frames (9.53–11.13 s, the visitor typing) shows up between two old-kit renders too. Every poster was checked as a still with `--only`:
- s1, f1, f3 and f4: pixel-identical to `finals/`;
- f2: 17 pixels in the sound rings differ from `finals/`, with the old kit and the new alike;
- f5: differs run to run (its captions).

## The owner's rules (all in force)

- White background and brand colours (turquoise `#16C7A8`, green `#0B7D6C`/`#0B8A78`, ink `#12141F`). Never a dark story, except where the real widget draws dark (the offline launcher, call surfaces).
- No people, faces, stock photos or AI-generated images. Operators appear as the platform's silhouette, never initials. No emoji in mock messages.
- Persian copy:
  - Persian digits, «», the Persian comma «،» and ZWNJ;
  - no orphan word on the last line;
  - the team and the AI write in a polite, written register; visitors may be colloquial.
- Safe areas: keep text between y 250 and y 1580. Side margin at least 72 px.
- Captures are hermetic: no production host, no real workspace, conversation or visitor.
- `kit/capture-launcher.cjs` is the old "widget-opening" clip. It loads the LIVE widget from webyar.ai, so do not use it for new stories.
- Never change the repository for a story. Never commit story files to main or to a PR.
- Each story has its own idea and device, so the series is not repetitive. The lockup, title line and final hold are identical across the series.
- Talk to the owner in simple Persian.

## Delivery to the owner's Mac

- The Mac is `rass-MacBook-Pro-7.local`, Desktop Commander device `9cf88d54-86c9-4c50-ac78-43cff73a2b48`.
- Route:
  1. Commit the files in a temporary commit on your designated branch, only while no PR is open from it.
  2. On the Mac, run `git -C /Users/ras/Desktop/WebYar-RESPOK/code/kindred-core-build fetch --depth 1 origin <branch>`.
  3. Then `git archive FETCH_HEAD <folder> | tar -x -C <tmp>`.
  4. Copy the files into place and check their sha256.
  5. Reset the branch with `--force-with-lease=<branch>:<full sha>`. A short sha fails.
- Folders on the Mac:
  - `~/Desktop/WebYar-Stories/1-widget/`: s1;
  - `~/Desktop/WebYar-Stories/امکانات-ویجت/`: f1–f5, as `۱-هوش-مصنوعی`, `۲-تماس-صوتی`, `۳-تماس-تصویری`, `۴-ارسال-عکس`, `۵-پیام-صوتی` (.mp4/.png);
  - `~/Desktop/WebYar-Stories/widget-opening/`;
  - `~/Desktop/WebYar-Stories/story-kit/`: a copy of this kit.
- After each step, add a note in Persian to `~/Desktop/WebYar-RESPOK/knowledge-base/00-decisions/DECISIONS.md`. Never write a secret there.

## Open questions for the owner

- The widget's header in the stories reads «وب‌یار», as in the approved s1. On a real business's site it shows that business's name.
- The live widget on webyar.ai is purple (`#8B5CF6`). The stories use the brand turquoise.
- Whether to deliver or publish the older s2–s9 series.
