# The Plugins section

Panel → Plugins («افزونه‌ها») is where a workspace connects its messengers,
mailboxes and stores. Owner, 2026-12-24: every plugin complete, with exact
texts, the way to install it, a real on/off switch, and removing it. Both
brands, in Persian, English and Turkish; owners and admins only.

This file is how the section works and how to run it. Change it with the code.

| Plugin | Connected | By | Plan needs |
| --- | --- | --- | --- |
| Telegram, Bale (Iran edition only) | a bot token pasted in the panel | the Channels Worker | channel `telegram`, `bale` |
| WhatsApp, Instagram | the ids and token of the owner's own Meta app; the callback address entered at Meta | the Channels Worker | channel `whatsapp`, `instagram` |
| X | X's own sign-in page, through the owner's own X app | Core, then the Channels Worker | channel `x` |
| Gmail, Yahoo Mail | Google's or Yahoo's consent page | Core | channel `gmail`, `yahoomail`, and module `email_inbox` |
| WooCommerce, WHMCS, OpenCart | from the shop's own admin, with our package installed there | Core (`docs/commerce/`) | module `commerce` |

## One word per plugin

`GET /api/plugins/catalog?workspace_id=` (owners and admins) answers one state
for each plugin, decided in `shared/plugins/state.ts`. The list, the plugin's
page and the "needs attention" banner only read it.

| State | Means |
| --- | --- |
| `coming_soon` | announced, cannot be set up yet |
| `unavailable` | switched off by the platform, not installable, or this server is not configured for it |
| `maintenance` | the platform has it in maintenance |
| `locked` | the plan does not have it |
| `available` | can be set up |
| `setup` | set-up was begun, nothing is connected yet |
| `active` | connected and working |
| `attention` | connected, and something needs the owner (`accounts[].problem`) |
| `paused` | connected, switched off by the workspace |
| `stopped` | connected, but the plan no longer has it: nothing is received or sent |

What is really connected comes first (`accounts`, from `channel_integrations`
and `commerce_connections`); an installation row alone never means "active".
Why something cannot be set up is one order of reasons for the catalogue and
for every route that starts a set-up (`server/services/plugins/availability.ts`):
edition, coming soon, switched off by the platform, maintenance, not
installable, not configured, then the plan. A plan that cannot be read is
`plan_unreadable`, never "not in your plan".

A plugin the Super Admin hides stays visible to the workspaces that have it
connected, so they can still switch it off and remove it.

The native apps read `slug`, `installed`, `supportsInbox` and `planAllowed`
from the same answer: fields are only ever added, and these four keep their
meaning.

## Off, on, remove, disconnect

`server/services/plugins/lifecycle.ts`; each one writes an audit row
(`plugin.installed`, `plugin.enabled`, `plugin.disabled`, `plugin.removed`).

- **Off** (`POST /api/plugins/disable`): the installation's status becomes
  `disabled`. Nothing is received or sent from that moment; replies that were
  waiting are cancelled, and their messages say so (`plugin_paused`). The
  credential, the settings and the conversations stay. Always allowed.
- **On** (`POST /api/plugins/enable`): asks what a set-up asks (platform and
  plan), then starts what does not start by itself: X's and Yahoo's reading
  loop, and a full product sync of a store whose changes were ignored
  meanwhile. A cancelled reply is not sent after all.
- **Disconnect** (each plugin's own button): the credential goes, the
  settings and conversations stay, and the plugin is back at `setup`.
- **Remove** (`POST /api/plugins/uninstall`): disconnects everything the
  plugin has (a bot's webhook taken off, a mailbox's access given up, a
  store's key destroyed and its copied catalogue deleted), then the plugin is
  `uninstalled`. Allowed in every state.

`connection_id` limits the switch to one store of a plugin that holds several
(OpenCart).

The switch is asked wherever the plan's own stop is
(`server/services/plugins/pause.ts` lists the places): read once per workspace
for 15 s, dropped on every process through the cache bus scope `plugins`, and
read once more by the Channels Worker right before it sends. A read that fails
switches nothing off. An operator who answers in a channel that is off gets
403 `plugin_paused` (`plan_locked` when it is the plan), and the composer says
so and keeps the text.

The Super Admin's switches (Super Admin → Plugins) are about offering a
plugin: they stop new set-ups. They do not stop what is already connected.

## Messengers

- Connecting, checking and repairing run in the Channels Worker as operations
  (`channel_provider_operations`); Core waits a few seconds, then answers 202
  and the page asks `GET /api/plugins/operations/:id` until it has ended. A new
  credential is staged beside the live one and takes its place only when the
  provider has accepted it, so a failed "replace the token" leaves the working
  connection as it was.
- **Telegram and Bale**: we register the callback address ourselves. A bot
  that is disconnected or replaced leaves its address behind, so nothing it
  still delivers can reach the workspace.
- **WhatsApp and Instagram**: the owner enters our callback address and verify
  token in their Meta app; both exist from the moment the plugin is installed.
  Until Meta has called it, the plugin says `webhook_not_confirmed`. Meta
  signs what it sends: the check uses the App secret given with the
  credential, else the platform's `META_APP_SECRET`. WhatsApp numbers that
  were never registered with the Cloud API are registered with the six-digit
  PIN given in the form.
- **X**: `POST /api/plugins/x/oauth/start` → X's page → `GET …/callback` (one
  fixed address, `<public API address>/api/plugins/x/oauth/callback`, which
  the owner copies into their X app) → the plugin's page → `POST …/complete` by
  the member who started it, within 15 minutes. Access tokens live two hours
  and are renewed by the Worker. X has no webhook for us: new messages are
  read about once a minute.
  - The owner needs their own app at console.x.com with credits; X bills them
    for each message read and sent.
  - Accounts connected before 2026-12-24 use X's old keys, which X ends on 31
    March 2027. They keep working until then and show `x_keys_retiring`:
    signing in again moves them over.
  - X's encrypted chat (X Chat) does not come through this door. From 1
    January 2027 one-to-one conversations between two accounts that have both
    set it up are encrypted and do not reach the inbox.

## Mailboxes

`docs/EMAIL_INBOX_ARCHITECTURE.md`. Both can be connected from the plugin's
page and from the Email page; the browser comes back to the page it left. A
refused consent comes back as `?gmail=error&reason=<code>` and is said in
words. Gmail's watch at Google keeps being renewed while the plugin is off, so
switching on needs nothing from the owner. Yahoo's mail is copied to our
storage, and stays there after a disconnect.

## Stores

`docs/commerce/`. The shop's owner installs our package on the shop and starts
the connection from the shop's admin; the panel's approve page
(`/commerce/authorize`) says which shop asks and which connected shop it would
replace. One WooCommerce and one WHMCS per workspace, several OpenCart stores.
Disconnecting deletes the copied catalogue, the sync jobs and the links to the
shop's customers.

The commerce-sync workers (WebYar's app 26, RESPOK's 39) do not deploy on a
push: queue both by hand after a change in `server/services/commerce` or
`worker/commerce-sync`.

## Words

- Everything of the section is in `src/i18n/plugins/<locale>/`: `shell.ts` (the
  list and what every page shares), `channels.ts`, `mail.ts`, `stores.ts`,
  `errors.ts`. They are mounted as `plugins.*`; what Super Admin shows stays in
  `src/i18n/locales/`.
- Error codes never reach people. `shared/plugins/errorCodes.ts` maps every
  code of the routes, the worker and the providers to one entry of `errors.ts`,
  and `usePluginErrors()` is the only way one is shown.
  `src/test/plugins/pluginErrorTexts.test.ts` reads the server's sources for
  codes that have neither an entry nor an alias.
- The guides are `src/features/plugins/guides/<locale>/<plugin>.ts`, one file
  per plugin and language, loaded when the page needs one. The same guide
  gives the numbered set-up steps, the Guide tab, and what the "switch off"
  and "remove" questions say. `src/test/plugins/pluginGuides.test.ts` keeps
  the three languages in step.
- Our own name only as a brand token (`docs/operations/EDITIONS.md`).

## Code

| | |
| --- | --- |
| States, reasons, codes | `shared/plugins/{state,errorCodes}.ts`, `shared/channels/botProviders.ts` |
| Server | `server/routes/{plugins,pluginConnect,pluginXSignIn}.ts`, `server/services/plugins/`, `server/services/channels/`, `server/services/commerce/` |
| Panel | `src/pages/app/{PluginsPage,PluginDetailPage}.tsx`, `src/features/plugins/` (`messaging/`, `mail/`, `stores/`, `guides/`), `src/components/plugins/` |
| Gateway and workers | `channels/`, `worker/channels/`, `worker/commerce-sync/` |

A new plugin needs: its entry in `server/plugins/registry.ts`, its flags in
`shared/channels/botProviders.ts` (a messenger), its name and description in
the three languages, its three guides, its panel for the sections
`src/features/plugins/panel.ts` gives it, and words for its error codes.

## Tests

- `src/test/plugins/` (states, pages, panels, texts, guides),
  `src/test/channels/`, `src/test/commerce/`.
- `src/test/integration/plugins.pg.test.ts` goes through the real routes on a
  real database: roles, off, on, remove, one store of two, plan and platform
  stops. It runs in CI, and locally with `TEST_DATABASE_URL`.

The services themselves (Telegram, Bale, Meta, X, Google, Yahoo, a real shop)
are not called by any test.
