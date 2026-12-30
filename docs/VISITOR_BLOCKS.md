# Blocking and reporting a visitor

Owner, 2026-12-30: an operator can block a visitor, take the block back, and
report a visitor to the platform's support, in the web panel and the apps, on
both brands. Google Play's user-generated-content policy asks this of an app
people write to each other in.

## What a block is

- **A person, not an address.** `visitor_blocks` (migration 467) holds the
  contact, the signed visitor ids seen with them (`visitor_sessions`, the
  conversation's and the contact's metadata). The list's name is read from the
  contact, so an erased contact leaves none behind; the block itself stays.
- **The address only when asked for.** "Block their IP address too" is off by
  default: an office or a mobile network shares one. Only its hash is stored
  (`hashIp`), and no visitor id or hash leaves the server.
- Their conversations move to Spam (as "Mark as spam" does) and carry
  `conversations.visitor_blocked_at`, which every client reads to show
  "Unblock". Taking the block back takes them out of Spam. Nothing is deleted.
- "Mark as spam" stays its own, softer action: it stops the AI and the
  notifications, and the visitor can still write.
- A visitor who clears their browser's data or comes back on another device
  and says nothing about who they are is a new visitor; only the address
  would catch them.

## Where it holds

| Door | Where |
| --- | --- |
| Chat widget: every write that reaches the team | `refuseBlockedVisitor`, mounted on `/api/widget` ahead of its router (`server/index.ts`). A new route is behind it unless it is added to `HARMLESS_WRITES` |
| Call widget: a call, a callback request | `POST /calls/request` and `/callbacks/request` (`server/routes/callWidget.ts`) |
| Telegram, Bale, Instagram, WhatsApp, X | `processInboundMessage`: the event ends `ignored`, nothing is stored or answered |

The widget gets 403 `visitor_blocked`; it shows the message as not sent. Who
is asking comes from the signed visitor credential, never from the body. When
the check itself fails, or 467 is not applied, nobody is blocked.

E-mail (the Gmail inbox) is not behind it: mail is blocked in the mailbox.

## API

`server/routes/visitorBlocks.ts`, for every member who may use the Inbox:

- `GET /api/visitor-blocks?workspace_id=` → `{ blocks }`, the newest 500
- `POST /block` `{ workspace_id, conversation_id, with_ip? }`; 409
  `visitor_not_blockable` when nobody is behind the conversation, or it is an
  operator's own support chat
- `POST /unblock` `{ workspace_id, conversation_id | block_id }`
- `POST /report` `{ workspace_id, conversation_id, reason, note?, locale? }`

A report is a message in the operator's own support chat
(`docs/PLATFORM_SUPPORT.md`; words in `shared/visitorReport.ts`), so the
answer reaches them there. With support switched off it answers 404
`support_disabled`.

## Clients

- Web: Inbox → conversation details (`VisitorSafetyActions`), and Settings →
  Inbox → Blocked visitors.
- Android and iPhone: the conversation's menu, and Settings → Blocked
  visitors.
- macOS and Windows: not yet. They show a blocked visitor's conversation in
  Spam, and the web panel has the rest.

## Rolling out

RESPOK's database migrates itself on push. WebYar's is migrated by hand
before the merge (CLAUDE.md, "Database").
