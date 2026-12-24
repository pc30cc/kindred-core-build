# Email Inbox architecture: read live, keep content on the device

Status: **required** for every mailbox integration (Gmail now; Yahoo and any
custom provider when they are next touched), on all five clients: web,
Windows, macOS, iOS and Android.

This design limits what we hold of a user's mail. It does **not** replace
Google's OAuth app verification or the annual CASA security assessment that
restricted Gmail scopes (`gmail.modify`) require for a production app: mail
still passes through our API on its way to the user.

## Rules

1. **The provider is the source of truth.** Gmail (or Yahoo, …) holds the mail.
   Read/unread and starred are provider labels, changed at the provider.
2. **No email content on our servers.** No subject, body, snippet, address
   list, attachment or reply text in the database, object storage, job
   payloads, caches or logs. Allowed server state: the connection
   (`channel_integrations`), the encrypted refresh token (`plugin_secrets`),
   the sync cursor (`metadata.gmail_history_id`, watch expiry), and minimal
   assignment metadata if a feature needs it (ids only).
3. **No AI on mail.** Nothing reads mailbox content for AI, knowledge, search
   indexing or automation. Replies are written and sent by a person.
4. **Device cache first.** Clients show what they cached, then refresh.
   Lists are paginated; a thread body is fetched when it is opened; an
   attachment is downloaded only when the user asks for it.
5. **No polling, no full-mailbox downloads.** One provider watch per connected
   mailbox; provider pushes are coalesced; changes are read incrementally from
   the provider's cursor (Gmail `historyId`). An expired cursor recovers with a
   bounded, paginated reload of page one, not a full resync.
6. **One request, many callers.** Identical concurrent reads share one
   provider call (single-flight), and every caller is authorized first. Tabs
   and windows on one device share one fetch.
7. **Change signals carry no content.** Realtime events and push
   notifications say "mailbox changed" / "new email" and nothing else: no
   sender, subject or snippet.
8. **Bounded, isolated device caches.** Keyed by user + workspace + mailbox;
   capped in size and age; cleared on sign-out, on disconnect and when the
   server reports the mailbox is no longer connected (access revoked).
9. **Watch renewal is scheduled and staggered**, under the cluster-wide ticker
   lease. Shared coordination (Redis) is added only if the multi-server setup
   actually needs it.
10. **An owner/admin section.** The connected mailbox is the workspace's
    owner's and admins' only: every `/api/email-inbox` route answers 403 to
    any other member, a new-mail push goes to nobody else, and the panel and
    the apps do not show the section to them. The realtime signal shares the
    workspace's inbox channel with the chat team, and says only that a mailbox
    changed (rule 7).

Providers without push or incremental sync (Yahoo IMAP today) use bounded,
adaptive polling only while a client needs fresh data, and follow rules 2–8.

## Gmail — how it works now

| Concern | Where |
| --- | --- |
| Live reads (list, thread, attachment), label writes, `/changes`, send | `server/services/email/gmailLive.ts` |
| Routing a workspace to the live path | `server/services/email/inbox.ts` (`liveGmail`) |
| API | `server/routes/emailInbox.ts` — `GET threads?page_token=` (older apps: `before`/`nextBefore` carry the same token), `GET threads/:id`, `GET changes?since=`, `GET attachments/p<partId>~<messageId>/file`, `POST send` with `inline_attachments` |
| Pub/Sub push → coalesced, content-free signal | `server/routes/gmailPush.ts` → `server/services/email/gmailChangeNotifier.ts` |
| Watch renewal | `server/services/channels/gmail/watchRenewalTicker.ts` |
| Retired import | Worker `gmail_sync_inbox` is a no-op; `/internal/channels/gmail/upsert-thread-message` and `/attachment-ingest` answer 410 |
| Mailbox picker | `GET mailboxes`; `?provider=` on every route (see *More than one mailbox* below) |

Flow:

1. **Connect:** OAuth stores the refresh token and starts `users.watch`
   (`INBOX`). Nothing is imported. The provider's callback exchanges
   nothing: it hands the code and state to the page the sign-in started from
   (the Email page or the mailbox's page in Plugins, `?mail_oauth=`), which
   finishes with the signed-in member's session
   (`POST /api/plugins/{gmail,yahoo}/oauth/complete`), and only the member
   who started the connect can (`server/services/channels/mailOAuthState.ts`;
   a consent link sent to someone else connects nothing).
2. **List:** `threads.list` (25 per page) + `threads.get?format=metadata` per
   row. The response carries `nextPageToken` and a `historyId` cursor.
   Snippets are plain text: the server decodes Gmail's HTML entities once, for
   the list and for a thread, and no client decodes them.
3. **Open:** `threads.get?format=full` (drafts are left out). Attachments are
   named by their MIME part id (Gmail's attachmentId changes on every read)
   and listed with `url` = `downloadPath` = a signed-in API path; bytes are
   streamed from Gmail on request, never stored.
4. **Change:** Google pushes → Core waits 2 s per mailbox to coalesce →
   reads added-message ids from `history.list` (ids only) → advances
   `gmail_history_id` → publishes `email_mailbox_changed` on
   `ws:<workspace>:inbox` → sends a content-free push if there is new mail.
5. **Refresh:** an open client calls `GET /changes?since=<its cursor>`; if
   threads changed (or `reset`), it reloads page one. Cached bodies stay valid
   while the thread's message count and last-message time are unchanged.
6. **Send:** `messages.send` inside the `/send` request. Attachments travel
   inline (base64, 20 MB total) and are not stored. Apps that stage first
   (`POST /attachments`) get their bytes back as an `inline:` key and return
   it with `/send`; nothing is written in between.
   The subject may be empty, new mail or answer: it is sent without one, and a
   thread without a subject is answered without one (no bare `Re:`).
7. **Errors:** a revoked grant (invalid_grant, 401, missing scope) answers
   409 `email_not_connected` and marks the integration errored, so every app
   shows it disconnected and drops its cache. Quota/rate limits answer 429
   `email_rate_limited`. A non-Gmail id (an old UUID) answers 404.
8. **Push:** content-free, `data.threadId` = the newest new mail's Gmail
   thread id, `data.provider` = `gmail`, `dedupeKey` from the history cursor
   (no uuid row exists).

## Yahoo — how it is read

The Channels Worker polls IMAP (`yahoo_poll_inbox`, every 75 s;
`channels/mail/yahoo/client.ts`) and Core stores what it finds
(`/internal/channels/yahoo/upsert-thread-message`).

- **A bounded poll.** One poll reads at most 25 new mails and 40 MB, oldest
  first (a mail larger than that is read alone), and the checkpoint moves with
  every mail read. When newer mail is still waiting, the next poll follows
  after 5 s, so a backlog is worked off in turns with every other channel's
  jobs. A connection lost half-way keeps what was read before it.
- **One mail never stops a mailbox.** A mail that could not be stored for a
  passing reason (Core or the storage did not answer, a 5xx) holds its folder's
  checkpoint back, and the next poll reads it again: 12 polls at most
  (`worker/channels/yahooMail.ts`), counted per mail in the job, next to the
  checkpoint. One the database refuses for what it says (`mail_not_storable`,
  422), one the parser refuses and one that ran out of tries are passed; a row
  without content stands in the thread for each, and the Worker's log names the
  mailbox and the UID, never what is in the mail. Few mails come to that: NULs
  leave the texts, ids and addresses, a time later than now is now, and a
  message id over 1,000 bytes is stored as one made from it
  (`<sha256@long-id.invalid>`), wherever it is named, because the unique
  indexes take no longer ones.
- **The spam folder** has its own checkpoint. Only replies are read from it;
  the headers of up to 250 mails are looked at in one poll.
- **A checkpoint is two numbers:** the folder's last UID and the UIDVALIDITY it
  was read under (`yahoo_last_uid` with `yahoo_uid_validity`, and the spam
  folder's pair). They only move together. When the server numbers a folder
  anew, its old checkpoint says nothing and the folder is read as at the first
  poll: its newest 25 mails, those already stored recognised by their
  Message-ID.
- **Files** follow the mail one by one, once per message, name and content id
  (`/internal/channels/yahoo/attachment-ingest`), also when Core knew the mail
  already. A file that ran out of tries, that Core refuses or that the plan's
  storage has no room for keeps a row without a `storage_key` (migration 414),
  and the thread shows its name as not saved.
- **A mail's files** are kept whatever their type, received or attached to a
  mail being written (Word, Excel, HEIC, an unknown one). In the storage a type
  outside its own list, and an SVG, is `application/octet-stream`, and a page,
  a script or an SVG is stored under a name that does not say so; the file's own name and type stay
  on its `email_attachments` row, and it is served as a download. Every other
  upload of the platform keeps the storage's list (`ALLOWED_TYPES`).
- **A mail's time** is when Yahoo received it (INTERNALDATE), as Gmail's is,
  and never later than now. A thread's `last_message_at` only moves forward.
- **One row, one address.** The stored mail belongs to the
  `channel_integrations` row it was read for (`email_threads.integration_id`),
  and a row is one address. Connecting another address makes (or finds) that
  address's own row and disconnects the one before; its mail stays stored
  under its own row, is not shown while another address is connected, and is
  back when that address is connected again. Lists, reads, changes, files and
  replies name the connected row, with or without `?provider=`.
- **A reply is queued once per request and content.** `client_request_id`
  holds the app's request id with a fingerprint of the mail (recipients,
  subject, body, files). A retry returns the reply already queued; one the
  operator changed before trying again is sent as a mail of its own, as on
  the live Gmail path.

## More than one mailbox (Gmail and Yahoo connected together)

A workspace may have a connected Gmail and a connected Yahoo at once.

- **Pick one:** every `/api/email-inbox/:workspaceId/*` route (POSTs
  included) takes an optional query parameter `provider=gmail|yahoo`. Named,
  only that mailbox is used: not connected, switched off in Plugins or not in
  the plan → the usual `email_not_connected` (409). Any other non-empty value
  → 400 `invalid_provider`. Without it: Gmail first, then Yahoo, and
  `GET threads` answers an empty list with `connected: false` when neither is
  open (the Mac and Windows apps name none).
- **List them:** `GET /api/email-inbox/:workspaceId/mailboxes` →
  `{ "mailboxes": [{ "provider": "gmail", "address": "me@gmail.com",
  "status": "connected", "unread": 12 }, { "provider": "yahoo", … }] }` —
  connected mailboxes only, Gmail first; `address` is what the plugin's
  connection endpoint reports. `unread` = unread INBOX threads: Gmail's own
  INBOX label counter (`users.labels.get`, single-flight per mailbox), Yahoo's
  unread `email_threads` rows of that mailbox. `null` when it cannot be read
  just now; a Gmail grant found revoked is marked errored and left out.
- **Push:** email notifications carry `data.provider` (`gmail` | `yahoo`)
  next to `data.threadId`, so an app opens the thread in the right mailbox.
- **Yahoo realtime:** when the Yahoo poll stores a *new* inbound message,
  Core publishes the same content-free `email_mailbox_changed` on
  `ws:<workspace>:inbox`, with `provider: "yahoo"` and `history_id: null`
  (coalesced per mailbox, 2 s). Both providers' events also carry `at` (the
  ISO time it was published — no content), so clients that de-duplicate by
  payload do not merge two signals into one. Re-deliveries publish nothing. Yahoo has no
  incremental `/changes` (`?provider=yahoo` answers `reset: true`): a client
  reloads page one. Clients showing one mailbox ignore events whose
  `provider` is another one's (the web's live Gmail sync does).

## Folders

Apps draw a mailbox's folder menu (the ☰ of a mail client) from the server;
the names are the same for every mailbox (`server/services/email/folders.ts`).

- **The menu:** `GET /api/email-inbox/:workspaceId/folders[?provider=]` →
  `{ "folders": [{ "id": "inbox", "kind": "system", "name": null,
  "unread": 7, "total": null }, …, { "id": "label:Label_10", "kind": "label",
  "name": "Clients", "unread": 1, "total": null }] }`. Counts only, never
  mail; `Cache-Control: no-store`; no mailbox connected → 409
  `email_not_connected`.
  - Gmail: `inbox`, `starred`, `important`, `sent`, `drafts`, `all`, `spam`,
    `trash`, then the user's labels by name (`users.labels.list`, labels
    hidden from Gmail's label list left out). Counts are Gmail's own
    (`users.labels.get`): unread for Inbox, Spam and each label (the first 40
    labels), `total` for Drafts. A count that cannot be read is `null`.
  - Yahoo (table-backed): `inbox` (its unread count), `starred`, `sent` — the
    channel worker fills the table from the inbox and from what is sent here.
- **A folder's threads:** `GET threads?folder=<id>` (with `unread=true` and
  `starred=true` still narrowing it). Absent or empty is `inbox`, as before.
  Anything that is not a system folder or `label:[A-Za-z0-9_-]{1,100}` → 400
  `invalid_folder`; a folder the mailbox does not have (Yahoo `spam`, …) →
  400 `unsupported_folder`.
  - Gmail lists the folder's label (`all` is no label; `spam` and `trash` set
    `includeSpamTrash`). Rows in `sent` and `drafts` name the recipients
    (`participants` = the To of the latest sent message or draft), as mail
    clients do there.
    In the other folders a row names who wrote last, or, in a thread nobody
    answered, whom our last mail was to.
  - Yahoo `sent` is the threads with an outbound message (the newest 500
    outbound messages are scanned); `starred` is `is_starred`.
- **A thread from a folder:** `GET threads/:id?folder=<id>`. Gmail shows the
  messages that folder holds: `spam` and `trash` only those, `drafts` the
  thread with its draft (`deliveryStatus: "draft"`, `direction: "outbound"`),
  every other folder the thread without drafts, spam or trash — as before.
  A thread with nothing in that folder is 404 there. With no `folder`, a
  thread that has nothing in the inbox is shown from Spam or Trash, and
  `POST send` answers its last message there: `/send` names no folder.

- **Whom a reply goes to:** each message carries `replyToAddresses`
  (`[{ email }]`, its Reply-To; empty when it names nowhere else; for Yahoo
  stored in `email_messages.reply_to_addresses`, migration 383). A client
  answers the last received message at those addresses, else at its
  `fromAddress`; in a thread nobody answered, whom our last message was to;
  never the connected mailbox itself (web: `src/lib/emailReply.ts`).

## Clients

### Web (done)

- `src/lib/emailCache.ts`: IndexedDB, scoped `userId|workspaceId|mailbox`,
  7-day max age, 300 entries per scope (LRU). Web Locks give cross-tab
  single-flight: a tab takes `email:<key>`, re-checks IndexedDB, and only
  fetches if nothing fresh is there. `BroadcastChannel` tells other tabs to
  refresh or drop. Cleared on sign-out (`AuthContext`), on disconnect, and on
  `email_not_connected`.
- `src/hooks/useEmailInbox.ts`: list = infinite query with the cached page as
  placeholder; thread = cache hit without a request when the version matches;
  `useEmailMailboxSync` = one realtime subscription, one leader tab calls
  `/changes`; changed threads lose their cached body. Without an open
  realtime connection, the same ids-only `/changes` check runs once a minute
  while the page is visible. A fetch that started before a clear never writes
  back. The Yahoo inbox keeps its server polling and no device cache.
- **Room:** the list stands beside the mail by the Inbox's rule
  (`useInboxColumns`: the mail keeps 380px); below 768px, or with less room
  than that, the open mail covers the list. The address carries the mail, so
  the browser's Back closes it; the header's own way back goes over every
  mail opened since the list. The mail's frame is a new one for each document
  it shows: a frame loading a second document would take a Back of its own.
- **What is written and not sent** (`src/hooks/useMailDraft.ts`, kept by
  `src/lib/composerDrafts.ts`): a reply per mail and the new mail, text and
  files, for this member and workspace, in memory only. It goes when it was
  sent and with the session; its request id stays until it went out.
- **A mailbox that is gone:** `email_not_connected` from any request (or
  `connected: false` in the list) shows the page's "no longer connected" card
  with that provider's connect button (a lone Yahoo one offers Gmail too).
  With something unsent the provider's page opens in a new tab, or not at all
  where the browser opens none. Any other failure keeps the list on screen.
- **A mail that did not go out:** `delivery_error` is for support. The panel
  words the reason from it (`shared/channels/mailFailure.ts`), and a text it
  does not know gets the general sentence. A new fixed sentence in
  `YAHOO_ERROR_MESSAGES` or `GMAIL_ERROR_MESSAGES` belongs there too.

### Android

- The reader (`feature/email/EmailReader.kt`) is one white page in a
  WebView with JavaScript off. Each mail's own `<style>` is scoped to its
  box (`MailCss`: `html`/`body` become the box, `@media` kept, `@import`
  dropped), and the mail reflows to the phone: its desktop widths are let go
  of where they are written (a table 300px or wider becomes 100%, cells lose
  fixed widths, boxes of 100px or more take the width they are given,
  `min-width` goes; pictures keep theirs), nothing is wider than its column,
  and long words break. Anything still wider scrolls sideways inside the
  mail's own box — never off the page, where in a right-to-left page it could
  not be reached.
- The ☰ in the mail list opens the folder menu (`GET folders`, re-read each
  time it opens) with the mailboxes on top when there are two; the list,
  paging and a thread opened from it carry `folder=`.

### Windows, macOS, iOS (to do)

The API keeps the same response shapes, so the apps keep reading and replying
with text. Each app must now also:

| | Cache | Change signal | Background |
| --- | --- | --- | --- |
| Windows (`windows-native`) | SQLite (`LocalStore.cs`), shared across windows | realtime `email_mailbox_changed` | none |
| macOS (`macos/Webyar`) | SQLite (`LocalStore.swift`), shared across windows | realtime | none |
| iOS (`ios/Webyar`) | local store in `Core/Cache` | realtime in foreground; APNs alert (no content) | no reliance on silent push |
| Android (`android/`) | Room | realtime in foreground; FCM (no content) | WorkManager only for required work |

and: key the body cache on the thread version; clear the cache on sign-out,
disconnect and `email_not_connected`; treat thread ids as opaque strings
(Gmail ids are not UUIDs). Paging (`before`/`nextBefore`), attachment
staging and attachment `url` keep working unchanged in the meantime.

## Verification checklist

- Opening, listing and replying in a Gmail inbox writes no row to
  `email_threads`, `email_messages`, `email_attachments` or `channel_jobs`.
- Reopening a thread whose version is unchanged makes no `/threads/:id` request.
- With several tabs open, one mailbox change produces one `/changes` request
  and one `/threads` request.
- Push notifications for email show no sender, subject or snippet.

## Purging old data

Rows imported before this change (Gmail `email_threads`, `email_messages`,
`email_attachments`, and queued `gmail_*` jobs carrying reply bodies) are not
removed automatically. Deleting them is a deliberate, irreversible step for an
operator to take. Attachment files they reference live in object storage under
the keys in `email_attachments.storage_key`.
