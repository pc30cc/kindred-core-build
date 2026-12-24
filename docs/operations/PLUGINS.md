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

**Yahoo Mail is set aside** (owner, 2026-12-24): there is no access to connect it
with. Its code stays; it is hidden and off in Super Admin on both brands, and the
plan cards do not name it. Do not work on it or offer it until the owner says so.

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
| `stopped` | connected, but the plan no longer has it: nothing is received or sent (a WooCommerce store's products are still copied; the assistant does not use them) |

What is really connected comes first (`accounts`, from `channel_integrations`
and `commerce_connections`); an installation row alone never means "active".
Why something cannot be set up is one order of reasons for the catalogue and
for every route that starts a set-up (`server/services/plugins/availability.ts`):
edition, coming soon, switched off by the platform, maintenance, not
installable, not configured, then the plan. A plan that cannot be read is
`plan_unreadable`, never "not in your plan".

A plugin the Super Admin hides stays visible to the workspaces that have it
connected, so they can still switch it off and remove it.

While a deploy goes out the panel can be newer than the API. An answer without
these states is then read as "not ready yet": the pages say so and ask again
every 15 seconds.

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
  plan; the panel says why instead of offering it, also when the switch is
  pressed, and the question before switching off says that there is no way back
  for now), then starts what does not
  start by itself: X's and Yahoo's reading loop, and a full product sync of a
  store whose changes were ignored meanwhile. A cancelled reply is not sent
  after all. Connecting a messenger or a mailbox, also again with a new
  credential, switches on one that was off; a messenger's dialog says so.
- **Disconnect** (each plugin's own button): the credential goes, the
  settings and conversations stay. A messenger or a mailbox is back at
  `setup`, a store at `available`.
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
403 `plugin_paused` (`plan_locked` when it is the plan); the panel says so on
whatever page is open, and the text is back in the message box of its own
conversation (`src/components/inbox/replyBox.ts`, in memory, per member). A
reply in the chat of a messenger that is no longer connected is marked not
delivered, `not_connected`.

The Super Admin's switches (Super Admin → Plugins) are about offering a
plugin: they stop new set-ups. They do not stop what is already connected: its
settings, check, repair and disconnecting stay usable, and only a new
credential has to wait. One exception: the AI assistant reads no WHMCS or
OpenCart shop while its plugin is switched off, under maintenance or without
its AI switch there (`platformAllowsLiveReads`, within 15 s; the catalogue says
so in `readsHeld`, and the plugin's page tells its owner).

## Messengers

- Connecting, checking and repairing run in the Channels Worker as operations
  (`channel_provider_operations`); Core waits a few seconds, then answers 202
  and the page asks `GET /api/plugins/operations/:id` until it has ended. A new
  credential is staged beside the live one and takes its place only when the
  provider has accepted it, so a failed "replace the token" leaves the working
  connection as it was.
- Saving the messages, the menu or the profile reads the settings anew and lays
  only what the member changed over them, so two admins do not take back each
  other's texts (`src/features/plugins/messaging/useDraft.ts`).
- A connect that a restart cut off is finished, not undone: the attempt that
  connected an account is written on the integration in the same step
  (`metadata.last_connect`), so whoever finds its operation still open (the
  page, the next attempt, or Core's sweep every 5 minutes) knows how it ended.
- **Telegram and Bale**: we register the callback address ourselves. A bot
  that is disconnected or replaced leaves its address behind, so nothing it
  still delivers can reach the workspace. The list of commands the app shows is
  sent after a connect and after every save of the messages or the menu.
- **WhatsApp and Instagram**: the owner enters our callback address and verify
  token in their Meta app; both exist from the moment the plugin is installed.
  Until Meta has called it, the plugin says `webhook_not_confirmed`
  (`metadata.webhook_confirmed_at`, or a message received, is the only proof).
  Meta signs what it sends: the check uses the App secret given with the
  credential, else the platform's `META_APP_SECRET`. One Meta app delivers for
  all its numbers and accounts to one address: what was sent to another one
  than the connected is left out. WhatsApp numbers that were never registered
  with the Cloud API are registered with the six-digit PIN given in the form.
- **X**: `POST /api/plugins/x/oauth/start` → X's page → `GET …/callback` (one
  fixed address, `<public API address>/api/plugins/x/oauth/callback`, which
  the owner copies into their X app) → the plugin's page → `POST …/complete` by
  the member who started it, within 15 minutes. Access tokens live two hours
  and are renewed by the Worker. X has no webhook for us: new messages are
  read about once a minute, and no wait between two looks is longer than 10
  minutes (used-up credits, a limit, an outage).
  - The owner needs their own app at console.x.com with credits; X bills them
    for each message sent and for each event a look hands out, known or new.
    That is why an account that was quiet for an hour is asked for one event a
    look (`channels/providers/x/client.ts`): cents a month instead of dollars.
  - Accounts connected before 2026-12-24 use X's old keys, which X ends on 31
    March 2027. They keep working until then and show `x_keys_retiring`:
    signing in again moves them over.
  - X's encrypted chat (X Chat) does not come through this door. From 1
    January 2027 one-to-one conversations between two accounts that have both
    set it up are encrypted and do not reach the inbox.

### What customers send, and what they get

- **A message that is neither words nor a file** becomes text
  (`server/services/channels/messageParts.ts`): a place with a map link, a
  contact card, a poll, a checklist, a formatted Telegram message, an order
  from the catalogue. A story is only ever linked, never copied (Meta's rule),
  and its link ends with the story. What the messenger does not hand over is a
  line that says so, in the operators' language. A sticker arrives as a still
  picture, and a file of a type or size we do not keep as a line in the
  conversation. Nothing is dropped without a word. While a file is on its way
  the message says "Receiving…"; one the messenger does not hand over at once
  is asked for again for a good minute, and is stored once, however often it
  arrives (`telegram/mediaIngest.ts`).
- **Our own lines are for the team**: the AI assistant is given what the
  customer wrote (`ownText`), and a message that holds nothing but such a line
  goes to a person.
- **A message is taken in once.** Core claims it for 5 minutes; a request that
  finds it claimed answers 500 `inbound_in_progress`, and the Worker hands it
  over again later, so a restart in the middle loses nothing.
- **A long reply** is cut between paragraphs, lines or words into messages the
  messenger takes (`channels/providers/replyParts.ts`) and sent in order. How
  far it got is kept on the job after each part: a retry goes on from there.
- **A reply with a file** is one delivery, its text the caption where it fits,
  and goes as a whole or not at all: a file that cannot be sent is said to the
  operator under the message, where the words stay. The same send asked again (the answer
  was lost) finishes what the first one left open and sends nothing twice. X
  takes only pictures; other files go as a link that opens for 30 days.
- **What became of a reply** is on the message: `metadata.channel_delivery`
  (`sent`, `delivered`, `read`, `failed`) and, for a failure,
  `channel_delivery_error`. The Inbox shows a failure under the message, with
  its reason in words. The native apps do not show it yet. A refusal that
  stops every message (the token, the payment, an account Meta has restricted:
  `isConnectionErrorCode`) is also the plugin's problem, and its page says what
  to do.
- **The menu** has pages where a messenger shows fewer entries than the
  workspace has. A button is found again by the words it had: those of the
  keyboard a customer still sees, cut to the messenger's length, and those of
  our starting texts before 2026-12-24 (`FORMER_LABELS` in
  `telegram/settings.ts`). A workspace that kept a starting text gets its new
  wording; its own texts are never touched.
- **Names** come from the messenger until somebody of the team writes one in
  Contacts; that one is never overwritten (`customerName.ts`). Instagram tells
  the name only when asked, a moment after the first message; the messages of
  the others carry it. An Instagram customer's name, and the photo on every
  messenger that has one, are asked for at most once in 7 days, or again after
  an hour when they could not be fetched.
- **WhatsApp without a number**: since 2026 a customer can hide the number
  behind a username. The message then carries Meta's business-scoped user id
  (BSUID) instead; replies go to it, and a customer who later shows the
  number stays one contact and one conversation. When WhatsApp says that a
  customer has changed the number, the contact and its open conversations move
  with them (`customerAddress.ts`).

## Mailboxes

`docs/EMAIL_INBOX_ARCHITECTURE.md`. Both can be connected from the plugin's
page and from the Email page; the browser comes back to the page it left. A
refused consent comes back as `?gmail=error&reason=<code>` and is said in
words; the routes answer the code only, and what Google or Yahoo said is in the
log. Gmail's watch at Google keeps being renewed while the plugin is off, so
switching on needs nothing from the owner. Yahoo's mail is copied to our
storage, and stays there after a disconnect. Gmail is read and answered at
Google itself and leaves no record, so its page has no Activity section;
Yahoo's lists only the email sent from the panel.

- A mailbox that cannot be used is closed everywhere by one question
  (`channelStopReason`): switched off, no channel in the plan, or no Email
  Inbox module in the plan. The desktop apps then see no mailbox, and a request
  that names one gets 409 `email_not_connected`.
- Access that Google or Yahoo withdrew (a new password, our app removed there)
  is `mail_token_revoked`: only signing in again puts it right. What passes by
  itself or only costs time (looks that keep failing, Gmail's alerts) is a
  `warning` on the account; the plugin stays `active`.
- Each Yahoo mailbox has its own integration row, so another one connected
  later never reads or answers with the first one's mail. Of Gmail there is one
  row per workspace.
- Disconnecting Gmail gives the access back at Google only when nothing else
  of ours uses that account: Search Console may be signed in with the same one.

## Stores

`docs/commerce/`. The shop's owner installs our package on the shop and starts
the connection from the shop's admin; the panel's approve page
(`/commerce/authorize`) says which shop asks and which connected shop it would
replace. One WooCommerce and one WHMCS per workspace, several OpenCart stores. A shop
that another workspace holds is refused until it is disconnected there.
Disconnecting destroys the key, deletes the copied catalogue and the sync jobs,
and ends the links to the shop's customers.

The shop keeps its key only after our answer to `exchange`, so the first check
runs after that answer, and three times before a refusal is written down
(`firstStoreCheck`); until then the store reads "Connecting…". What a store can
do is not known until a check has worked, so the assistant asks it nothing
before that. When the first one failed, or a restart of Core cut it off, the
plugin's page asks again whenever it is opened, at most once a minute.

Later checks: WooCommerce by its sync worker, WHMCS and OpenCart only by "Check
connection" (OpenCart at most once a minute) and by use: what the store answers
when the assistant reads it moves its state, for the worse and back
(`storeAnswer.ts`), and only a change is written. What something else answers in
the store's place (a firewall, the shop's 404 page) may be about the visitor's
words alone; the store is then asked itself, at most once in ten minutes, and
only that counts (`recheckStore`). A check that finds something wrong answers
424 with the code, not 502: Cloudflare replaces a 502's body with its own page.

"Sync now" while a failed copy waits for its next try starts that try at once.

The commerce-sync workers (WebYar's app 26, RESPOK's 39) do not deploy on a
push: queue both by hand right with a merge that changes
`server/services/commerce` or `worker/commerce-sync`. A worker from before
2026-12-24 keeps contacting and copying a WooCommerce store that is switched
off, and never asks again a store that reads "Connection key not accepted" or
"Connecting…". The new worker also runs against the old Core, so it may go
first. Once an hour it deletes finished jobs, and the products that are left of
stores disconnected more than ten minutes ago.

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

## Rollout of 2026-12-24

No migration. A merge deploys the apps two at a time, so old and new ones run
side by side for about a quarter of an hour. The new Channels Worker and
Gateway work with the old Core; the new Core needs the new Worker for a reply
with a file and its words, a long reply, X's sign-in and the registration of a
WhatsApp number. So, at a quiet hour (the merge restarts LiveKit too, which
ends the calls in progress):

1. Coolify → Advanced → Auto Deploy off for WebYar's 25 (Core) and 24 (panel),
   and RESPOK's 32 and 33.
2. Merge, and wait until 20 and 19 (Channels Worker, Gateway) have finished;
   RESPOK's are 36 and 31.
3. Look in each brand's database (reading only) that the new Worker reports
   itself, since nothing can be connected without it
   (`channels_worker_offline`), and that nothing is left half done:

   ```sql
   SELECT max(last_seen_at) FROM channel_worker_heartbeats; -- within two minutes
   SELECT operation, status, count(*) FROM channel_provider_operations
    WHERE status IN ('pending', 'running') GROUP BY 1, 2;
   ```
4. Queue by hand: 25 and 32; when they run, 24 and 33; then 26 and 39 (the
   commerce-sync workers, never deployed by a push).
5. Auto Deploy on again for the four apps of step 1.
6. Try each connected plugin once: a message in, a reply with a picture out,
   and "Check connection" of each store.

Way back: the previous image of each app, Core and panel first, then, with no
operation open (the second query above), the Worker. Three things the old
version does not know:

- X's new sign-in. Once somebody has connected X with it the Worker must not go
  back: the old one cannot read that credential, and X stands still.
- A plugin that is switched off. It receives, answers and reads the store
  again, and the old panel has no switch for it. Find them first, and tell
  their owners:

  ```sql
  SELECT i.workspace_id, i.plugin_id FROM workspace_plugin_installations i
   WHERE i.status = 'disabled' AND (
     EXISTS (SELECT 1 FROM channel_integrations c WHERE c.installation_id = i.id
                AND c.status <> 'disconnected' AND c.external_account_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM commerce_connections s WHERE s.installation_id = i.id
                AND s.revoked_at IS NULL));
  ```
- This version's words on a bot's buttons. A tap on the FAQ, help articles or
  (Turkish) new chat button of a keyboard sent meanwhile arrives as an ordinary
  message until the bot sends its next keyboard.

What customers notice: the away message ("nobody is online") now really
reaches the customers of the messengers, and with two or more visible
departments a new chat waits up to two minutes for the customer's choice
before it is given to somebody (`docs/operations/CHAT_ROUTING.md`).

## Tests

- `src/test/plugins/` (states, pages, panels, texts, guides),
  `src/test/channels/`, `src/test/commerce/`.
- `src/test/integration/plugins.pg.test.ts` and `stores.pg.test.ts` go through
  the real routes on a real database: roles, off, on, remove, one store of
  two, plan and platform stops, pairing, what a disconnected store leaves. They
  run in CI, and locally with `TEST_DATABASE_URL`.

The services themselves (Telegram, Bale, Meta, X, Google, Yahoo, a real shop)
are not called by any test.
