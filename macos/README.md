# Webyar for Mac

The operator app for macOS: the same inbox, chat, calls, visitors, contacts,
call center and team messaging as the native Windows app (`windows-native/`),
built natively for the Mac in SwiftUI — Liquid Glass on macOS 26, and a
material fallback back to macOS 14.

## What it does

Everything the Windows app does, section for section:

- **Inbox** — the queues and channel inboxes in the sidebar (open, AI,
  needs a human, pending, resolved, spam, colleagues, other inboxes), the
  conversation list with the visitor's OS, flag, city and unread count, and
  the thread with attachments, voice notes, saved replies (`/`), emoji,
  drag and drop / paste to attach, AI take-over and "say now", status,
  priority, transfer, tags and internal notes in the details inspector. Only for
  the roles that answer chats (`WorkspacePlan.inboxRoles`, held to
  `shared/chatRoles.ts`): other staff open on Colleagues, Contacts,
  Visitors or the call center.
- **Calls** — voice and video with the visitor over LiveKit, from a
  conversation or from the call center, in their own window.
- **Call center** — the waiting line, the log, the numbers and your
  availability; an incoming call rings in a card over any page.
- **Visitors** — who is on the site right now, on a MapKit map, with their
  pages; start a chat with one click.
- **Contacts** and **Colleagues** (operator-to-operator messages).
- **Email** — the workspace mailbox the web console connects (Gmail or Yahoo), for
  owners and admins when the plan has it: All / Unread / Starred, search,
  older mail page by page; the thread as one page with earlier messages
  folded, HTML mail shown as sent (scripts off, links open in the browser,
  inline images); reply, reply all and forward with To / Cc / Bcc filled
  the way mail apps do, attachments (drop, pick, download), star and
  unread, and a compose window (⌘N; ⌘↩ sends).
- **Settings** — language (Persian, English, Turkish, right to left and the
  Persian calendar), appearance, notifications, open at login, the menu bar
  item, updates and the file cache.

And what a Mac is for: native notifications with a Dock badge, a menu bar
item with the unread count and your status, keeping running in the menu bar
when the window is closed, keyboard shortcuts (⌘1…⌘8 for the sections,
⌘R refresh, ⇧⌘E resolve, ⌥⌘I details), and self-update through Sparkle.

Super Admin → macOS app steers every installed copy without a release
(`GET /api/platform/macos-app`, read on launch and hourly, every minute
during maintenance; see `Core/Config/MacAppConfig.swift`): the appcast,
channel and cadence of updates and which builds must update, realtime and
polling, which sections and tools are on (ANDed with the workspace plan),
the menu bar item, open at login, the Dock badge and notifications, the
defaults of a first launch, a maintenance notice over the window, and the
help and legal links in the Help menu and Settings.

## Two brands

One source makes two apps: the Xcode target `Webyar` (WebYar, exactly as
before) and the target `Respok` (RESPOK), both in `project.yml`. They share
every Swift file; `Respok` adds `BRAND_RESPOK`, which `Core/Config/AppBrand.swift`
turns into RESPOK's server (`api.respok.app`), Keychain item, log folder and
User-Agent, and brings its own bundle id (`com.respok.mac`), name, icons and
mark (`Brands/Respok/Assets.xcassets`, from the brand kit's Thread / Signal set
the respok.app site uses) and wording: every line that names the
product, from `strings.respok.json` (shared with the Windows app) and
`Brands/Respok/mac-strings.respok.json`, laid over the shared table
(`Strings.swift`). `src/test/apps/desktopBrands.test.ts` fails when a new line
names WebYar without a RESPOK wording, or when the two targets drift apart.
The two apps install side by side. The interface keeps the product's shared
colours (`DesignSystem/Theme.swift`, as on Windows and in the web console); a
first launch follows the Mac's language, else Persian for WebYar and English
for RESPOK, and RESPOK writes Persian dates on the Gregorian calendar
(`AppBrand.fallbackLanguage`, `AppBrand.jalaliDates`).

Every script takes `BRAND=Respok` (default `Webyar`; `scripts/brand.sh`).

## How it is built

- `Webyar/Core` — the Windows app's `Webyar.Core`, ported to Swift line for
  line: the API client (Bearer transport, never an Origin header), the
  models, the plan rules, Centrifugo realtime, notification rules, the
  display rules (visitor names, previews, Persian dates and digits).
- `Webyar/Services` — the session and the watchers: presence and the
  heartbeat, the call queue, background notifications, Super Admin's ads,
  announcements and broadcasts, updates, the Keychain and the file cache.
- `Webyar/DesignSystem` — the product's colour tokens (the same as Windows,
  iOS and the web), the Liquid Glass helpers, and the shared components.
- `Webyar/Features` — one folder per section.

The copy is the Windows app's own `strings.json`, bundled as is, so the two
desktop apps can never word something differently; the few Mac-specific
lines are in `Webyar/Resources/*-strings.json`. Persian uses IRANSans, the
same font file the Windows app ships.

The session token and "remember me" live in the Keychain. The app is
sandboxed and uses the hardened runtime.

## Build

```bash
brew install xcodegen
cd macos
xcodegen            # writes Webyar.xcodeproj
open Webyar.xcodeproj
```

Or from the command line:

```bash
scripts/install-local.sh   # Release build, installed in ~/Applications and opened
```

(A plain `xcodebuild … -configuration Release` build keeps the hardened
runtime, which refuses LiveKit's WebRTC framework under an ad hoc signature;
the script builds without it.)

`WEBYAR_SAMPLE=1` (Debug builds only) answers every API call from memory, so
every screen can be laid out without a server or an account;
`WEBYAR_DEBUG_DIR=<folder>` also writes a PNG of each window there and takes
one-line commands from `<folder>/command.txt` (`route contacts`, `open c-1`,
`lang en`, `appearance dark`, `settings`, `ring`, `route email`, `mail e-2`,
`compose`, `websnap`) — see `App/DebugTools.swift`.
`xcodebuild test` runs the Windows app's Core tests, ported with the same
expected values.

### Versions

A release takes only the versions this repository names, so two builds of one
commit use the same packages, and a new version of one is a change
somebody made:

- **LiveKit and Sparkle**: `exactVersion` in `project.yml`, and `Package.resolved`
  beside it with the exact commit of each package (theirs too). XcodeGen copies
  that file into the project it writes, and the release builds stop when a
  package would resolve to anything else. To move to a newer version, change
  `exactVersion`, then:

  ```bash
  xcodegen
  xcodebuild -resolvePackageDependencies -project Webyar.xcodeproj -scheme Webyar
  cp Webyar.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved .
  ```

  For Sparkle also change `SPARKLE_VERSION` and `SPARKLE_SHA256` in
  `.github/workflows/macos.yml` (the `checksum` in that version's
  `Package.swift`).
- **XcodeGen in CI**: `XCODEGEN_VERSION` and `XCODEGEN_SHA256` in the workflow.
- **dmgbuild**: `scripts/dmg/requirements.txt`, with the hash of each package.

`src/test/ci/macReleaseWorkflow.test.ts` keeps them in step.

## Updates

Installed apps update through Sparkle from their brand's public feed: WebYar's
is `pc30cc/mac-os` (`appcast.xml` at its root), RESPOK's is
`pc30cc/respok-releases` (`mac/appcast.xml`); each has `releases/<version>/`
with the zip Sparkle downloads and the DMG people download. Each site serves
its brand's newest DMG in a zip (`https://app.webyar.ai/downloads/Webyar-Mac.zip`,
`https://app.respok.app/downloads/RESPOK-Mac.zip`), mirrored from the feed
(`deploy/app-downloads/`). The app itself carries no
feed address and never reuses a remembered one: Super Admin → macOS app
tells it where the appcast is (this repository's, by default) on every
launch, as it tells it the channel and the DMG link, so the feed can move
without a new build. Until the platform has answered in a launch, the app
does not look for updates. Every update is signed
with an EdDSA key; its public half is `SPARKLE_PUBLIC_KEY` in `project.yml`,
so the apps refuse anything signed with another key.

**Every merge to `main` that changes the app publishes both brands** from CI
(`.github/workflows/macos.yml`), as `<Major>.<Minor>.<count>` with build
number `<count>`, where count is the number of commits on `main`'s
first-parent line (one more with every merge). The Windows apps of the same
commit get the same version, and a change to either desktop app releases all
four apps. It needs `SPARKLE_PRIVATE_KEY`, plus
`MAC_RELEASES_TOKEN` (WebYar) and `RESPOK_RELEASES_TOKEN` (RESPOK); without
them the apps are built but not published, and the run says so. Those three are
read in a job of their own (`Publish`), which only signs and pushes what the
build job made. With the Developer ID secrets it signs and notarizes; without
them it signs ad hoc, as `release-local.sh` does.

Two other ways to publish, both through `scripts/publish-feed.sh`:

- **From a Mac** — `[BRAND=Respok] scripts/release-local.sh <version> <build> [stable|beta] ["notes"]`
  builds, packages, signs with the private key `generate_keys` keeps in that
  Mac's Keychain, and pushes. Signed ad hoc: the first manual install needs
  right-click → Open once; updates after that need nothing. The build number
  must grow with every release. Back up the private key once with
  `generate_keys -x <file>` and keep it somewhere safe: without it, no
  update can ever reach the installed apps again.
- **From CI without a merge** — run `.github/workflows/macos.yml` on `main`
  with `publish_now`: the same as a merge, numbered the same way. It needs
  the secrets listed at its top, including that same private key as
  `SPARKLE_PRIVATE_KEY`. (There is no tag flow: a hand-picked version could
  sort below the automatic ones or carry a lower build number.) After adding a
  missing secret, use `publish_now`, or re-run only the brand's own `Publish`
  job: the number comes from the commit, so the brand that already published
  would try to publish the same version again and fail.
