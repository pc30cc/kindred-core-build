# Chat routing

How a chat (a website widget conversation, or a channel conversation such as
Telegram) gets an operator, which settings change that and where they live,
the background tickers, how a quiet conversation of any chat channel is
closed, and how to roll the database side out.

Code: `server/services/chatRouting.ts` (the decisions),
`server/services/chatRoutingTicker.ts` (the clock),
`server/services/chatRoutingPrechat.ts` (the pre-chat wait),
`server/services/conversationAssignment.ts` (assigning by hand),
`server/services/conversationIdleCloseTicker.ts` (the inactivity close),
`shared/chatRoles.ts` (who may do what), `shared/inactivityClose.ts` (the
inactivity close's bounds and markers). The SQL is in migrations 278, 278b
and 280b (`chat_route_claim` and its helpers) and 284 (the inactivity close;
285 the App Review workspace, 286 every chat channel, 287 a pre-chat wait
only while unassigned). 438 gives the Manual queue out once the workspace
assigns automatically.
A visitor who ends their own chat: `server/services/widget/controls/endChat.ts`
and migration 465 ("A visitor ends their chat", below).

## How it works

**Who receives chats.** `shared/chatRoles.ts` is the only list:

- The owner and the team roles (`agent`, `team_lead`, `support_agent`,
  `sales_agent`) are the only people routing gives chats to
  (`ROUTABLE_CHAT_ROLES`), and only while their "Receive chats" switch is on
  (on by default, also for the owner).
- Staff (`admin`, `marketing_manager`, `seo_manager`, `analyst`, `developer`,
  `billing`, `viewer`) never receive chats automatically. Of them, only
  `admin` may open the Inbox (`INBOX_ROLES`): the others get 403
  `inbox_not_allowed` and the panel hides the Inbox. Nor do they get what
  carries its conversations: no phone push for a customer message, a note,
  a handoff, an assignment, an email or a mention in a conversation (a
  colleague's direct message still reaches them), no conversation in the
  app icon's badge, no realtime conversation or inbox channel (403
  `inbox_not_allowed`), no contact's conversations
  (`GET /api/contacts/:id/conversations`, 403 `inbox_not_allowed`; the
  contact itself stays readable), and no unread digest email. The AI
  section's reads that carry what visitors wrote (its run log, overview,
  diagnostics and learning list) are for the owner and admins only, as the
  section is in the panel (403 `owner_or_admin_required`).
- `viewer` is read-only access, as Staff access tells the owner
  (`shared/readOnlyRole.ts`): it reads what the other staff roles read, and
  creates, changes and deletes nothing the workspace shares (contacts, canned
  responses), nor makes it call an outside service (a store check, an AI
  test): 403 `read_only_role`, by `write: true` in
  `authorizeWorkspaceAccess`. The panel does not offer it those buttons. Its
  own profile, notifications and team chat stay its own.
- Supervisors (`owner`, `admin`, `team_lead`) see "All conversations" and may
  move anyone's chat. Everyone else may take an unassigned chat or transfer
  their own. The list's `assigned_to_me` takes the caller's own id; a
  colleague's is for supervisors only (403 `assignment_scope_not_allowed`).
- The Inbox list (`GET /api/conversations`, and `GET /:id`) gives every row
  its own conversation's summary: last message, last visitor message,
  unread count, `handled_by`, `needs_reply` and `waiting_since`
  (`server/services/conversationListSummaries.ts`). It reads one window of
  the newest 2000 messages of the listed conversations; while that window
  holds all of them its summaries are exact. Past it, migration 303's
  `conversation_list_summaries()` reads each conversation on its own (one
  busy conversation used to blank the others). `needs_reply` is the newest
  turn's (`needsReply.ts`: a customer who writes again after an answer is
  owed), `waiting_since` the first customer turn after the last answer.
  The last message is never a queue line (`routing_in_queue`,
  `routing_no_agent_available`; only when there is nothing else), and not a
  line about who has the chat (joined, transferred, unassigned) while the
  visitor wrote last; closed, call and rating lines are, as they come. The
  window and the function keep the same rule (migration 438b). A channel
  message that is only a file names its kind from `metadata.attachments`,
  also before the file is stored.
- The list answers a page at a time, newest activity first (`updated_at`,
  ties by `id`): 1000 conversations (fewer when `DATABASE_MAX_ROWS` is
  lower), or `?limit=1…1000`, with `older: { before, before_id }` while the
  list goes on; the same query with `?before=…&before_id=…` reads the next
  page. A targeted read (`?ids=`) has no `older`. A finished conversation
  belongs to who handled it: an operator lists it only when nobody else
  holds it and either no operator wrote in it or they did themselves.
  Migration 325's `conversation_inbox_page()` applies that rule before the
  page is cut (the same condition as the Resolved tab's number,
  `conversation_inbox_counters`), so colleagues' finished conversations
  never crowd an operator's own out of their list; without the function the
  route reads the newest rows and leaves out the ones that are not theirs.
  The web panel shows "Load earlier conversations" under the list
  (`useConversations`: `hasOlder`, `loadOlder`; a refetch reads every page
  loaded). The native apps read the first page only.
- A thread (`GET /api/conversations/:id/messages`) answers its newest 1000
  messages (fewer when `DATABASE_MAX_ROWS` is lower), in thread order, with
  `older: { before, before_id }` while there are earlier ones; the same
  route with `?before=…&before_id=…` reads the page before. `?limit=1…1000`
  makes a page smaller (the web panel reads 100 at a time and loads earlier
  ones on request); without it a page stays 1000, which the native apps
  rely on (their full read replaces their cached thread). `limit` is ignored
  by a `?since` delta, and a client never sends `since` with `before`. A
  page reads the thread-order index `conversation_messages_thread_order_idx`
  (`(conversation_id, created_at DESC, id DESC)`, migration 304): a range
  scan of `limit` rows, and an older page starts at its `created_at <=
  before` bound (the exact text the client sent, microseconds kept). A
  `?since` delta reads every row changed since the cursor (minus 10 s),
  page by page in `(updated_at, id)` order, so it never stops at one read's
  1000 rows (a capped delta stalled when 1000 or more rows changed inside
  one 10 s window, a visitor's backlog marked seen, say); past 5000 changed
  rows (`SYNC_DELTA_MAX`) it answers a full read instead (`sync.mode`
  `full`). The messages carry every reaction and every shown attachment
  they have (both read per page, by key). The notes and
  the timeline keep the plan's retention lock (403 `conversation_locked`;
  deleting a note stays allowed). "Delete all conversations" deletes every
  one in batches, with its notes and timeline, and cancels the channel
  replies still waiting to be sent (`channel_jobs`, `conversation_deleted`).
  The stored files of each batch go once its rows are gone, which also frees
  them from the workspace's storage; one that storage will not delete is
  counted in the backend's log. A file taken out of the composer
  (`DELETE /api/conversation-attachments/:id`) goes with its row too; one a
  message already carries stays (409 `attachment_in_use`).
- A suspended, seat-paused or removed member is never routed a chat. When a
  member is removed, suspended or moved to a role without the Inbox, their
  open chats are released (278b); those active in the last 24 hours are
  routed again at once, older ones wait in Unassigned until the visitor
  writes.

**When a chat is routed.** At the visitor's first message, unless an AI will
answer it (the AI is off by default; `suggest_only` never answers;
`auto_reply_when_offline` answers only while nobody is online, and the widget
is told so: with the team online it asks its first form at once). When the AI
does answer, the chat is routed when it hands over. The AI answers text: a
file sent without any hands the chat to the team there and then, unless the
AI is composing its answer to the question before it. A message left in the
widget's leave-a-message form is routed too (no visitor notice: the form
confirmed it), waiting for the ticker when nobody can take it. The away
thread's first message while the visitor has a live conversation joins that
one as its next message: routed (or left to the AI that answers it) like any
other, again with no notice, since the away card told the visitor. On a bot
channel (Telegram, Bale, WhatsApp, Instagram, X) a message nobody is there to
answer gets the plugin's away screen, once in ten minutes (45 seconds while
"close writing" is on), and is routed all the same: the chat waits. If the
visitor is asked the pre-chat form (the form they actually get: the Super
Admin's policy, the plan and the workspace's own, timing not "never"; never
on a channel), routing waits for it, once per conversation, and routes
anyway two minutes later if the form never comes; a form sent, even empty,
is never waited for again. A visitor already answered in the conversation, by
the AI (its greeting and its hand-over line are no answer) or by a person, is
not held for the form either: when the team comes back in the middle of an AI
chat, their next message is routed at once, whatever the form asks. An AI
handoff still waits for the form it shows. A messenger's customer who is asked
for a department (two visible ones or more; Telegram, Bale, WhatsApp,
Instagram) is waited for the same way: the tap routes the chat to that
department, and two minutes without one route it to the whole team
(`server/services/channels/telegram/departmentPicker.ts`). A message the
messenger's away screen answered is routed too, so it waits for whoever comes
first. An operator who takes the conversation during the
wait ends it: the first reply's claim, the visitor outreach's and the Claim
button clear `metadata.routing_pending` (`routing_pending_at` kept, so it is
not held for the form again), and so does a routing run that finds it
already assigned (the form, or an AI handoff, after an assignment by hand, a
transfer, a take-over or a claim that raced the wait's own start). Until such
a run, those leave the flag; since 287 it no longer holds the inactivity
close back on a conversation somebody holds. A claim that fails (a database blip) is retried
by the ticker. If the plan cannot be read for a moment, the stored mode
stands rather than Manual. If the workspace's settings, members or
departments cannot be read, the last answer stands (departments and members);
with none, nothing is decided or told: a chat keeps its operator, and one
nobody holds waits for the ticker.

**Who gets it**, in this order:

1. **The same operator as before** ("last-agent routing"): the most recent
   of the contact's other conversations in the last N days (default 30),
   among their five most recent, that a person handled; its operator (its
   assignee, else the last operator who wrote in it). Conversations only the
   AI answered, or that hold only the AI's greeting, are passed over: with a
   fresh conversation after every close (one current conversation per
   visitor, 2026-10-24) they often lie between two visits. If that operator
   still receives chats, is online and active (not away), is under their
   maximum and belongs to the chosen department, they get it straight away.
   Otherwise routing goes on at once; it never waits for them. Not in Manual
   mode.
2. **The chosen department's operators** who receive chats and are available.
   If none is available, the whole team, unless the Super Admin turned "Use
   the general pool" off (then the chat waits for the department). No
   department chosen: the whole team. A message left while the team is away
   (the away thread or the leave-a-message form) carries the choice too.
3. Among them, by the workspace's **mode**:
   - **Auto**: the one with the fewest open and waiting-on-visitor
     conversations right now (not spam); on a tie, whoever received one
     longest ago.
   - **Round robin**: turns, with one rotation per department (and one for
     the whole team), continuing after the last pick.
   - **Manual**: nobody is assigned; the chat waits in Unassigned and the
     visitor sees their place in the queue. A plan without
     `widget_assignment_routing` always routes as Manual, whatever is stored.
4. **Available** means: their own availability says so ("Appear offline" off,
   "Show me as available to visitors" on, not "Away from desk", inside their
   schedule if they use one), the panel, the desktop app or the Android app
   is open, and they hold fewer chats than their maximum (workspace default
   5, a member may have their own). Active operators come first; an operator
   idle for less than 30 minutes is used only when no active one is free. An
   operator who chose "Away from desk" in the account menu (282) gets nothing
   new, not as the previous operator nor as the owner fallback, keeps the
   chats they hold, and does not make the widget online. "Open" ends as soon
   as the operator closes their last panel tab (the tab's beacon, 282b), not
   up to 5 minutes later; their other tabs, the desktop app and the phone
   keep them here. Signing out (or any other end of the session) ends what
   that session's tabs and apps held at once (437), while another device
   still signed in keeps them online. A session a Super Admin opened as
   somebody ("Login as user") never makes that person online.
5. **Owner fallback**: when nobody above can take it, the owner gets it if the
   Super Admin's global advanced-routing policy allows the owner fallback for
   chats (the same policy calls use) and the owner receives chats and is
   online.
6. **Nobody**: the chat waits unassigned. The visitor is told which case it
   is: "nobody is online right now" (`routing_no_agent_available`, reason
   `nobody_online`) or "everyone is busy, you are in the queue"
   (`routing_in_queue`, reason `all_busy`). The ticker hands it out as soon as
   someone comes online or frees up. Only Manual mode shows the visitor a
   place number (`GET /queue` counts the manual queue, per department since
   280b); a chat waiting in Auto or Round robin gets the notice without one.

The pick and the assignment are one SQL call, `chat_route_claim`, under a
per-workspace advisory lock that also counts each candidate's load, so chats
arriving at the same moment spread out instead of all landing on one person.

**After assignment.**

- **"X joined"** (owner, 2026-10-23): the visitor reads "X joined the
  conversation" (fa "X به گفتگو پیوست") right before X's first message
  after the AI, or before the first human answer in a chat the AI never
  had. The operator's reply writes it (`POST
  /api/conversations/send-message`, `server/services/operatorReplyJoin.ts`),
  once per stretch since the AI's newest message; a colleague who writes
  next gets their own line, someone who already wrote in that stretch none.
  Nothing is written at an assignment (routing, a claim, Take over, a
  transfer), so the line never names someone who has not written and never
  comes after their message. A transfer is an Inbox-only line ("A
  transferred this conversation to B", internal). A new chat the operator
  opens from the Visitors page gets no line: the visitor has not written
  yet. A platform admin who holds an Inbox seat in the workspace claims an
  unassigned chat on reply like any member; one without a seat claims
  nothing, but the visitor still reads who joined.
- **First-response timeout** (default 5 minutes, 0 = off, Auto and Round
  robin only): if the operator routing chose has not written in the chat by
  then, it goes to the next available operator (never back to them for that
  chat), or back to Unassigned if nobody is free.
- **By hand**: the first operator reply to an unassigned chat claims it;
  Take over and self-assign are atomic (409 `already_assigned` with the
  holder when someone was faster); a reassignment from a stale screen gets
  409 `assignment_changed`. `POST /api/conversations/:id/transfer` moves a
  chat to a person or to a department (a department transfer unassigns it
  and routes it inside that department only: not the whole team, not the
  owner fallback; nobody there, it waits for them, until the thread ends or
  someone gives it to a person). Assigning to a suspended member, a
  non-member or staff is refused (400 `invalid_target`). Assigning an
  AI-handled chat to a person is a human takeover.
- **Unassign** routes the chat again, in every mode.
- **Reopen** (the visitor writes in a resolved chat): it stays with its
  operator only if they are available, under their maximum and the reopen is
  inside the last-agent window; otherwise it is unassigned and routed.
  Resolving resets the AI's state, so the AI may answer a later thread that
  nobody holds; a thread its operator keeps (or reopens by hand) is a human
  takeover, and the AI, in either auto mode, never answers a conversation an
  operator holds.
- **Who holds a chat** is one rule (`server/services/ai-agent/conversationHold.ts`),
  read again right before the AI writes a message or a state. A person holds
  it once it was taken over, or is assigned to somebody who has written in it:
  the AI writes nothing to the visitor (no acknowledgement, no automation),
  changes no state and hands nothing off; suggestions for the operator go on.
  A handoff that already waits is not made or announced again. "Pause after a
  human reply" off: a plain reply that left the chat unassigned and not taken
  over does not hold it. "Stop on handoff" off: a handoff that already waited
  when the visitor wrote does not stop the AI's answer, and the chat keeps its
  place with the team. A file without a word never cancels the answer to the
  question before it. Say Now follows the same rule: a chat the AI does not
  have is answered 409 `not_ai_managed`, and nothing is sent. Routing reads it
  too: a chat the AI stands back from is never left waiting for its answer.
- **The AI's reply limits.** "Automatic replies per conversation" counts the
  AI's own replies in this thread; its greeting and Say Now are not among
  them. "Replies per hour (whole workspace)" counts the automatic replies of
  the last hour over all the workspace's conversations (the run log), and does
  not touch suggestions. A visitor who meets a limit is handed to the team,
  once in every thread: the mark of that handoff ends with the thread
  (`threadEndPatch`).
- **Reaching out** (Visitors → Start chat, `POST
  /api/conversations/start-from-visitor`, R-29): the operator writes in the
  visitor's live conversation (open, pending or resolved), never a second
  one beside it; with none, a new one, theirs. The operator reaching out is
  who the visitor's answer goes to: an unassigned one becomes theirs (a
  claim), and a resolved one is reopened and taken from whoever resolved it
  (method `manual`, source `visitor_outreach`, with the Inbox's transfer
  line), theirs to continue, so the visitor's answer is not routed again. A
  platform admin reaching out takes nothing: the reopened chat keeps its
  operator, who is looked at again, as for any reopen, when the visitor
  answers. A chat the plan locked (past its retention) is never continued:
  the outreach starts a new conversation. A new one is made under the
  visitor's lock (`ensure_active_conversation`, the one their own first
  message takes), so two operators reaching out at once, or one while the
  visitor writes, end up in the same conversation.
- **Phones**: a customer message in an unassigned chat reaches those whose
  push scope is "All conversations"; "Assigned to me" (`push_scope`
  `assigned`, the wording of the phone and desktop apps) is their own
  conversations only. "The AI handed this conversation to your team" is sent
  only for a real handoff (`ai_handoff_at`), never for a chat the AI never
  had. An internal note reaches whoever the chat's messages would, and every
  colleague it names, whatever their scope and quiet hours
  (`server/services/noteMentions.ts`: a member's full name, or `@` and the
  first name).
  The web panel (its chime, and a browser banner in the background) is as
  silent as the phones for spam and while the AI answers a chat nobody holds,
  and rings once when the AI hands it over and routing gave it to nobody new.
- Every assignment and unassignment is a timeline event with its method
  (`auto`, `round_robin`, `last_agent`, `owner_fallback`, `timeout_reassign`,
  `take_over`, `first_reply`, `manual`, `manual_claim`, and the release
  reasons such as `member_removed`).

**The visitor's online/offline** (the widget's status) counts only members
who would be routed a chat: routable roles with "Receive chats" on, not
suspended, seat-paused or staff.

## Settings and where they live

| Setting | Where | Stored in | Default |
|---|---|---|---|
| Mode: Auto / Round robin / Manual | Workspace: Widget → Behaviour → Conversation assignment | `widget_settings.assignment_mode` | Auto |
| Return returning visitors to the same operator | Same section | `widget_settings.last_agent_routing_enabled` | on |
| Look back (days) | Same section | `widget_settings.last_agent_window_days` (1–365) | 30 |
| Maximum open conversations per operator | Same section | `widget_settings.default_max_concurrent_chats` (1–50) | 5 |
| First-response timeout (minutes) | Same section | `widget_settings.first_response_timeout_minutes` (0–60) | 5 |
| Close a quiet conversation after (hours) | Same section (every plan, every mode, every chat channel since 286) | `widget_settings.inactivity_close_hours` (1–48, empty = the platform default) (284) | empty |
| Receive chats (per member, owner included) | Workspace: Team & departments | `workspace_members.receives_chats` | on |
| Max (per member) | Team & departments | `workspace_members.max_concurrent_chats` (1–50, empty = the workspace default) | empty |
| Departments and their members | Team & departments | `workspace_departments`, `workspace_department_members` | none |
| My availability (Appear offline, Show me as available to visitors, schedule) | Each operator: Availability | `user_availability_prefs` (`timezone` NULL = never picked: the language's or browser's zone is shown, and stored when the schedule starts, 323) | available, no schedule |
| My status: Online / Away from desk / Offline | Each operator: the account menu | `user_availability_prefs.manual_away` (282) with `force_offline` | Online |
| Use the general pool | Super Admin → Widget settings → Routing | global advanced-routing policy, `general_pool_enabled` | on |
| Return returning visitors to the same operator (platform) | Same page | `last_agent_routing_enabled` (off = off for every workspace) | on |
| Workspace-owner fallback (master and per channel) | Same page | `owner_fallback_enabled`, `owner_fallback_for_chat` | on |
| Close quiet conversations automatically (platform switch) | Same page, "Quiet conversations" | `widget_platform_settings.inactivity_close_enabled` (284; off = nothing closes automatically anywhere, on any channel) | on (284 sets it off once on a database with live conversations; the backlog commit turns it on) |
| Default window of quiet conversations (hours) | Same group | `widget_platform_settings.inactivity_close_default_hours` (1–48) | 24 |
| Assignment routing in the plan | Super Admin → Plans | plan capability `widget_assignment_routing` | per plan |

The workspace switch for last-agent routing works only while the platform
switch is on. The workspace panel reads the platform policy through
`GET /api/workspace-departments/:workspaceId/routing-policy`, the same
`loadGlobalAdvancedRouting` routing reads, so the panel says what the
server does; the same answer carries `inactivity_close_enabled` and
`inactivity_close_default_hours` (`loadInactivityCloseSettings`; off and 24
before 284 or when unreadable). The Super Admin's two inactivity settings are
saved through `PATCH /api/widget-settings/platform/config`, the workspace's
window through `PATCH /api/widget-settings/:workspaceId` (not plan gated);
before 284 a save naming them answers 409
`inactivity_close_migration_required`.

The workspace's window stays in Widget → Behaviour → Conversation assignment
although it applies to every chat channel since 286: that section's other
settings (the mode, the maximum, the timeout, returning visitors) already
govern channel chats, because routing reads `widget_settings` for them too
(`chatRouting.ts`, `channels/inboundProcessing.ts`). Known limit, documented
and not built: the Widget page is behind the plan channel `chat_widget`, so a
workspace whose plan has no widget cannot see the setting, and its channel
chats close at the platform default.

## The routing ticker

`server/services/chatRoutingTicker.ts`, started by the backend
(`server/index.ts`): every 30 seconds (first pass 45 seconds after boot)
one replica takes the `chat_routing` lease (`tickerLease`, as the other
tickers) and asks `chat_routing_due()` for up to 100 due rows of each kind:

- `prechat`: the pre-chat wait ran out (two minutes): route anyway, and again
  every two minutes until an attempt comes to an outcome (406);
- `waiting`: a chat nobody could take: try again. The rows whose retry fell
  due longest ago go first, so more than 100 waiting chats take turns; a
  pass's rows are tried oldest wait first, and a workspace where nobody of
  the whole team was online is skipped for the rest of that pass (a chat only
  its department may take, whose members are away, holds back no other). A wait that saw activity (the
  visitor wrote, the chat was handed back) in the last hour is retried every
  25 seconds, an older one every 2 minutes; one that nothing but the ticker
  touched for 24 hours is forgotten (it stays in Unassigned, and the
  visitor's next message routes it again), as released chats are;
- `timeout`: an assignee missed the first-response timeout: reassign, unless
  they have answered by the time it is their turn (406).

A chat that waits in Manual mode has no due row: it is the team's to take.
Before each pass the ticker looks for such chats in workspaces that assign
automatically now (`chat_routing_manual_waits`, migration 438: the mode was
moved to Auto or Round robin, or the plan began to include it; the mode in
force decides) and turns them into ordinary waits, due in that same pass
(`chat_routing_release_manual_queue`): the longest in the queue first, never
past a member's maximum, the visitor told nothing new. One nobody can take
yet has the outcome `all_agents_busy`, no place number any more, and is
retried, forgotten and closed for quiet like any other wait.

Every step is idempotent (the assignment is `chat_route_claim`'s
compare-and-set; due rows are handed out under `SKIP LOCKED`), so the lease
only avoids duplicate work. Before migration 278 the function is missing and
a pass does nothing. Nothing needs to be deployed for it besides the
backend.

## Closing quiet conversations

A conversation of any chat channel in which neither the visitor nor the team
(a person or the AI) has exchanged anything for N hours is closed (status
`closed`) by the system (owner, 2026-10-23/24, migration 284, for the
website widget; owner, 2026-10-26, migration 286: "extend the automatic
close everywhere, precisely and completely"). The AI never closes anything.
N is the workspace's "Close a quiet conversation after" (1–48 hours), else
the Super Admin's default (24); a workspace has no off, only the Super
Admin's switch stops it, for every workspace and every channel at once. The
same window, switch and guards apply on every channel; there is no window
per channel.

- **Every chat channel** (since 286): the website widget (no channel
  recorded, or `widget`), Telegram, Bale, WhatsApp, Instagram, X
  (`metadata.channel` the provider) and platform support (`platform_support`,
  a `platform_support_threads` row, a chat or a ticket from before tickets
  were removed). Never spam. Before 286 only the widget closed (284 and 285
  read `not_widget` for the others).
- **Not e-mail.** The Email inbox (Gmail, Yahoo) is not a conversation: it
  lives in `email_threads` and `email_messages` (migration 163), which have
  no status, so there is nothing to close and nothing changes there.
- **Never the App Review account** (owner, 2026-10-26; migrations 285 and
  286): `conversation_idle_check` reads `exempt` (285 called it
  `not_widget`), so neither the timer nor the backlog closes it, for
  - the demo's seeded threads (`metadata.app_review_seed`, 284);
  - any conversation of the workspace Apple's reviewers sign in to (slug
    `ws_appreview`, the account `apple@webyar.ai`, migrations 248/249),
    started there since included (285);
  - a platform support thread that account requested
    (`platform_support_threads.user_id` is the profile with the e-mail
    `apple@webyar.ai`), or one written from that workspace
    (`source_workspace_id`) (286). A support thread lives in the support
    workspace, so 285's workspace test did not see it.
- **The last exchange** is the newest of: the visitor's turn, a person's
  answer, the AI's answer (needsReply.ts's rules, in SQL as
  `conversation_message_turn`: system rows, routing notices, menu taps,
  echoes, failed deliveries and the AI's hand-over line do not count), and a
  connected call (its end; now while it lasts, that is while the `call`
  guard below believes it live: a call whose end was never recorded counts
  its connect after 12 h). With none, when the conversation was created. Open, pending and resolved conversations all use
  the same N.
- **A message that is only media counts** (286): a message with an empty
  body and a non-empty `metadata.attachments` array (a channel photo, voice
  note, document or sticker without a caption) is the visitor's turn, or the
  team's for an agent or the AI, as a message with an `attachment_id`
  already was. `conversation_message_turn` and `server/services/needsReply.ts`
  changed together and stay identical (a test compares them over every
  fixture), so an unanswered voice note keeps the conversation owed, and the
  Inbox's Needs Reply badge counts it too.
- **Never while the team owes an answer** (`conversation_idle_check`):
  - `needs_reply`: open, and the visitor's turn is the newest, with no answer
    and no call connected after it (a tie is owed; a bare "thanks" stays owed
    until someone resolves it, as the Inbox badge says);
  - `ai_handoff`: `needs_human`, `human_assigned` or a handoff requested;
  - `routing`: `routing_pending` while nobody holds the conversation, the
    manual queue, a routing wait, a pre-chat deadline or a first-response
    timeout running. A pre-chat wait counts only while the conversation is
    unassigned (287): a person who took it before routing ran (their first
    reply or the Claim button claims it) ended the wait, and whether the
    visitor still waits for an answer is `needs_reply`'s, above. 286 read
    the flag whoever held the conversation, and nothing cleared it then, so
    such a conversation was never closed;
  - `call`: a call ringing or live (started in the last 12 h), an invitation
    or a call queue entry still open;
  - `callback`: a callback request requested, scheduled or in progress;
  - `guidance`: the AI asked the team and waits.
  Guards only a person clears (a callback, a guidance request, an old
  `routing_pending` on an unassigned conversation) can pile up: the backlog
  script's dry run lists them, and can be run again at any time.
- **What a close writes** (`conversation_close_if_idle`, row-locked, a
  compare-and-set on `updated_at`, the decision taken again): status `closed`;
  the close markers (`shared/inactivityClose.ts` `CLOSED_KEYS`:
  `closed_reason` `inactivity`, `closed_by` `system`, `closed_at`,
  `closed_from`, `closed_source`, `closed_idle_hours`,
  `closed_last_exchange_at`, `closed_outcome`, `closed_line_id`,
  `closed_prev_stamps`); the two thread-end stamps (`routing_thread_ended_at`,
  `ai_thread_reset_at`: the widget's `endedAt` and the next thread's start);
  one timeline event, as the Inbox's PATCH files a close (`resolved` with
  `to: closed` from open or pending, `status_changed` from resolved; actor
  `system`; read "Closed · Automatically, after N h without messages").
- **What it never writes**: `updated_at` (retention locks, the Resolved lists
  and the visitor's history go by it), the AI's hold (`ai_state`,
  `managed_by_ai`, the handoff and takeover keys: an AI-only conversation
  stays out of every working queue, Open, Pending, Resolved and Automated,
  and shows only in the web panel's Closed box, below, whose Reopen takes it
  over first, as Take over does, so it lands with that operator, not back
  with the AI), `routing_pending`, routing's state or skip list, an audit
  row. No push, no transcript, no e-mail.
- **The visitor's line and the rating (the widget only).** When the visitor
  of a widget conversation ever wrote, the
  close inserts the nameless closed line in the same transaction (`kind`
  `conversation_closed`, `by` `system`, `agent_name` null, `closed_reason`
  `inactivity`; body "The conversation was closed"): the widget draws «گفتگو
  به پایان رسید» and, where the template's rating is on, the card. The line
  is prepared before the close; when a read for it fails the conversation
  is left for the next pass, never closed without it. It goes out live once
  the race grace (below) is over, and only if the close still stands. The
  line names the operator the rating is about (the assignee if they wrote,
  else the newest person who wrote), or nobody. A person answered when one
  wrote or a call connected (the card is theirs); only the AI when it gave a
  real answer, never by its greeting alone: then the card asks about the AI
  (`subject` `ai`, kept out of every operator's satisfaction). A thread that
  already ends with a closed line keeps it (`closed_line_id` null). The
  Inbox thread shows the line as «گفتگو پس از مدتی بی‌پیامی به‌طور خودکار
  بسته شد». The lists move as for the PATCH (`conversation_resolved` from
  open or pending, `conversation_updated` from resolved, actor null) and the
  open timeline reloads.
- **Silent on every other channel** (owner, 2026-10-26). Nothing is sent to
  a Telegram, Bale, WhatsApp, Instagram or X customer and no line is written
  into their conversation, as for an operator's close today:
  `prepareClosedLine` returns nothing for a conversation that is not the
  widget's (`conversationClosedNotice.ts`), and the outbound trigger
  (`trg_channel_enqueue_outbound`, migration 150) queues only agent, bot and
  AI rows, never a system one, so no `channel_jobs` row is made. Platform
  support shows its own end and its own rating from the status, as for a
  close by the team. The Inbox reads the close the same way on every channel
  (the timeline event, «خودکار» in the Closed box, the reports).

  | Channel | What the customer sees at the close | What their next message does |
  |---|---|---|
  | Website widget | «گفتگو به پایان رسید» and, where the template's rating is on, the card (when they ever wrote) | Within 60 s: back into that conversation, the line retracted. Later: a new conversation (the gated, counted branch) |
  | Telegram, Bale | Nothing | Within 600 s: back into that conversation. Later: a new conversation, which the bot treats as a first contact (the away screen, the department question again) |
  | WhatsApp, Instagram | Nothing | As Telegram. An operator who reopens it and answers more than 24 h after the customer's last message may be refused by Meta (no templates; out of scope) |
  | X | Nothing | As Telegram (DMs are read about every 65 s, which the 600 s grace covers; after a rush, or a refusal by X, up to 10 minutes apart), without the department question or the menu: X shows no buttons |
  | Platform support | The app's own end, from the status: closed from open or pending; a resolved one still reads resolved, with its resolve date (below) | Naming it within 600 s of a close from open or pending: back into it. Later, or a resolved one: refused with `conversation_ended`, as before; the app offers a new conversation |
  | Email inbox | Not a conversation; nothing changes | Nothing changes |

- **Platform support specifics.** A support thread closes on the support
  workspace's own window (its Widget → Behaviour setting, else the
  platform default); the AI never runs there, and `needs_reply` keeps a
  thread the team owes open. A resolved thread closes too, as a resolved
  widget conversation does, but to the requester (the support apps) one
  closed for quiet from `resolved` (`closed_reason` `inactivity`,
  `closed_from` `resolved`) is still presented as `resolved`, with `endedAt`
  its resolve time (`updated_at`), so its label and icon do not change; one
  closed from open or pending is presented as `closed`, with `endedAt` its
  `metadata.closed_at`. The ticker announces each close to the requester's
  devices (`support_update` through `onSupportConversationChanged`, a no-op
  for any other conversation); there is still no push. The rating is
  support's own (`platform_support_threads.rating`), offered as for any
  ended thread the team answered. See `docs/PLATFORM_SUPPORT.md`.
- **The race.** A customer message that arrives within the grace of the
  close goes back into that conversation as it was
  (`conversation_reopen_after_idle_close`, which works for any channel:
  `closed_from`, the stamps as they were, the markers removed, the line it
  wrote retracted with `metadata.internal`, a `reopened` event with reason
  `customer_replied_after_inactivity_close`; `reopenAfterIdleCloseRace`); its
  lifecycle, routing and the AI then run on the restored status, as for any
  message. A message being inserted while the close runs holds it back (its
  foreign key's lock) and keeps the conversation open. Both shapes are
  covered on every channel: the close committed before the message (the
  widget names the conversation; a channel looks up the thread's newest
  conversation, through its contact, before `ensure_active_conversation`,
  reopens it, and the RPC then matches it; platform support reopens the
  conversation the app names before its writable check), and the message in
  flight (after the insert, the status read with the `updated_at` touch; if
  `closed`, reopened with the message's id). A duplicate delivery reopens it
  once. A menu tap or other bot navigation never brings a conversation back.
  A support thread closed from `resolved` is never brought back: it stays
  closed (shown to the requester as resolved) and the message is refused
  with `conversation_ended`, as before its close.
  - The grace: 60 seconds for the widget
    (`INACTIVITY_CLOSE_RACE_GRACE_SECONDS`), 600 seconds for the channels and
    platform support (`INACTIVITY_CLOSE_CHANNEL_RACE_GRACE_SECONDS`; the SQL
    caps it at 600). It is measured when the backend processes the message,
    and a channel message waits in a queue first (a worker picks a job up
    within about 6 s, X is read every 65 s to 10 minutes, a failed job is
    retried).
  - Since the widget's line reaches an open widget only after those 60
    seconds, a realtime widget never shows a line the server took back; a
    widget in polling mode can fetch it in between and keeps it on screen
    until its next history load.
  - Later than the grace, or after an operator's close: a new conversation,
    as before (on a channel `ensure_active_conversation` never matches a
    closed one, migrations 071/072; platform support refuses a message that
    names the closed one with `conversation_ended`, and the app starts a new
    one).
- **The ticker**: `server/services/conversationIdleCloseTicker.ts`, every 5
  minutes (first pass 2 minutes after boot), one replica (the
  `conversation_idle_close` lease; not in `TICKER_CYCLE_SECONDS`, the
  compare-and-set makes passes idempotent), at most 50 closes a pass, the
  longest untouched first; rows the team owes never use up the batch. Log:
  `[idle-close] pass due=… closed=… skipped={…}`, or `[idle-close] pass off`.
  Nothing in it is per channel: it closes what `conversation_idle_due` lists
  (every chat channel since 286), prepares a line only for a widget
  conversation, and announces a support close to the requester (above).
- **The 30-day bound.** The timer never closes a conversation untouched
  (`updated_at`) for more than 30 days: that is the backlog, closed by hand.
  One that stopped being owed after more than 30 days without anything
  touching it is listed by the backlog script's dry run; closing it needs the
  owner's go, as for the first backlog.
- **Latency.** The switch is read by the SQL itself (`conversation_idle_due`
  and the close), so nothing closes the moment it is off; the ticker's own
  cached copy (60 s, cleared at once by the save and on every process by the
  cache bus) only decides whether it takes the lease. In polling mode the
  widget's heartbeat touches `updated_at` while a page is open, which delays
  the close (never makes it early).
- **The backlog** already quiet when 284 shipped is closed once, silently and
  by hand: `database/backfill/284_inactivity_backlog_close.sql` (its header
  has the commands). The dry run lists every live conversation with
  its verdict (widget conversations only when 284 shipped; every chat channel
  since 286, as it goes by `conversation_idle_check`, the App Review
  account's `exempt` rows refused; counts by verdict and workspace, one row
  each: no message text, no contact data), writes the due ids to a CSV,
  closes them inside the
  transaction, checks and rolls back. The commit closes the reviewed ids only
  (each checked again), writes no visitor line and turns the switch on in the
  same transaction; a reviewed file that is missing or empty, an id that is
  not in that database (another brand's CSV, or conversations deleted since
  the dry run: dry-run again and have the owner review), or a list that closes nothing
  while it would turn the switch on stops it before anything changes. The
  App Review workspace (`ws_appreview`) is never closed, by the timer or the
  backlog (migration 285; before it, only its seeded threads), nor, since
  286, a support thread its account requested. 286 has no backlog run of its
  own: when measured (2026-10-26) none of the channel conversations it makes
  due had been untouched for 30 days, so the timer takes them all; its dry
  run checks that again ("Rollout of 286").
- **The Closed box** (web panel only; owner, 2026-10-26): the Inbox's
  «بسته‌شده» beside «حل‌شده» (`GET /api/conversations?queue=main&status=closed`)
  lists every closed conversation, the AI-only ones the timer closed included,
  each one the timer closed tagged «خودکار» (Automatic). Every other status
  keeps the AI's rows out, so Resolved and its counters do too. The native
  apps have no Closed box: their Resolved lists closed conversations without
  the AI's.
- **Reports** (`conversationEndOf`): "Closed automatically" counts the
  system's closes of open or pending conversations; a resolved conversation
  the system closed later stays its operator's resolve; a close by an
  operator (`closed_reason` `operator`, written by the PATCH) or by an older
  server (no markers) is an operator's. The same rule counts operator
  activity's "resolved" and the weekly summary e-mail's. A PATCH or reply
  that reopens a closed conversation nulls every marker. Every channel is
  read the same way.
- **The conversation count.** A channel or support customer who writes after
  the grace starts a new conversation (`ensure_active_conversation` on a
  channel, `platformSupport/service.ts` for support), which counts in
  `conversations_count` like any other; that path has no `max_conversations`
  gate (`docs/CONVERSATION_LIMIT_POLICY.md`).
- **Out of scope** (owner, 2026-10-26; not built): a notice or a rating on a
  channel; WhatsApp templates; a window per channel.

## A visitor ends their chat ("End chat")

Where the plan has `widget_end_chat` and the workspace switched it on (Widget →
Chat tools; both off by default), the visitor can end their own widget
conversation from the chat's menu (migration 465,
`POST /api/widget/conversations/:id/close`; contract:
`docs/visitor-widget/P6.md`, §5.1). It is a third kind of end beside the
team's and the quiet period's: `closed_reason` and `closed_by` are `visitor`,
never `operator` or `inactivity`.

- **Whose.** Only the signed visitor whose conversation it is, and only a widget
  conversation: another channel's, or platform support's, answers as one that is
  not theirs (403). No status of it has to be right first: open, pending and
  resolved all end the same way, one the team owes an answer too (it is the
  visitor's to end), and one with a form, a flow or an order in it.
- **At once and once.** `conversation_close_by_visitor()` takes the
  conversation's row lock and writes the status, the markers (`CLOSED_KEYS`), the
  two thread-end stamps, the timeline event and the visitor's nameless closed
  line together, or nothing. Whoever comes second, another tab, an operator's
  close or the timer, finds it ended and writes nothing: one line, one rating
  card, one event. The line is prepared before (as for the quiet close); when
  that fails the visitor is told to try again (503) and nothing has changed.
- **Not during a call** (409 `call_active`): one that rings or connects stops it
  for ten minutes at most, a live one as long as the `call` guard above believes
  it (12 h), a place in the call queue until it runs out. A call invitation
  nobody took is withdrawn with the end.
- **No grace.** The 60 seconds of the quiet close are its own. The visitor's next
  message, a second later or a week, starts a new conversation (gated and
  counted like any other). Only the team brings this one back: "Reopen", or an
  operator's reply, which clears the markers. An AI answer that was on its way is
  dropped (`conversation_closed`).
- **What the team sees.** The lists move as for a close by an operator, with
  nobody as the actor; the thread and the timeline say the visitor ended it.
  `updated_at` moves (a person did it), unlike for the timer. A conversation the
  AI alone held keeps that hold: it is in the web panel's Closed box and in no
  working list. Nobody is mailed a transcript for it.
- **An operator who presses something at that moment.** `PATCH
  /api/conversations/:id` writes a new status only while the conversation has not
  ended since the request read it; its other fields (labels, priority, the
  assignee) are written either way. One its visitor ended takes only `open`:
  "Resolve" from a list that is behind (the phones offer it on a closed
  conversation) would put it back among the live ones, to be ended, and rated, a
  second time.
- **Reports.** `conversations_closed_by_visitor` in the operators' report is its
  own number, and the weekly e-mail leaves such a conversation out of
  "Resolved": it is nobody's resolve. One an operator had resolved before the
  visitor ended it stays that operator's (`endedAfterResolve`,
  `shared/inactivityClose.ts`). The rating is the same card and the same scale.
- **Before 465** the switch cannot be saved (409
  `chat_controls_migration_required`), nobody is offered it and the route answers
  that it is off (403). To stop it: the workspace's switch, or the plan's key; a
  widget that is open learns it from its next config, and the route refuses at
  once.

## Rollout checklist

WebYar's database is migrated by hand (CLAUDE.md, "Migrations"); RESPOK's
migrator applies the same files on every push to `main`. Do WebYar first,
before merging the code.

1. **Pre-checks**, on both databases:
   - what is already applied:
     `SELECT filename, applied_at FROM public._schema_migrations WHERE filename >= '278' ORDER BY 1;`
   - no invalid index left by an earlier attempt:
     `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;`
   - 279: `SELECT tgname, tgenabled FROM pg_trigger WHERE tgname = 'widget_settings_validate_offline_mode';`
   - 279b: `SELECT primary_color, count(*) FROM public.widget_settings GROUP BY 1;`
     (and confirm RESPOK's `/data/respok/migrator/overlay.sql` does not write
     `widget_settings.primary_color`). 279b converts CSS names, rgb()/hsl()
     and #RRGGBBAA to #RRGGBB, and keeps every value it changes in
     `widget_primary_color_backup_279b`; its header has the restore
     statement.
2. **Build the indexes CONCURRENTLY first** (WebYar, outside a transaction,
   one statement at a time; the files then find them and build nothing).
   From the 278 header:
   ```sql
   CREATE INDEX CONCURRENTLY IF NOT EXISTS conversations_open_assignee_idx
     ON public.conversations (workspace_id, assigned_to)
     WHERE assigned_to IS NOT NULL AND status IN ('open', 'pending') AND is_spam = false;
   CREATE INDEX CONCURRENTLY IF NOT EXISTS conversations_contact_recent_idx
     ON public.conversations (workspace_id, contact_id, updated_at DESC)
     WHERE contact_id IS NOT NULL;
   ```
   From the 281 header:
   ```sql
   CREATE INDEX CONCURRENTLY IF NOT EXISTS widget_smart_events_ws_created_idx
     ON public.widget_smart_events (workspace_id, created_at);
   ```
   An interrupted build leaves an invalid index: `DROP INDEX CONCURRENTLY` it
   and build it again (the files stop with a message if they find one).
3. **Dry-run** the files of step 4 (and 283 of step 8), in that order, inside one
   `BEGIN … ROLLBACK` (each later file needs the earlier ones: 278b uses
   278's tables, 280b replaces 276's queue functions).
4. **Apply in this order** (the order `migrate-database.sh` uses, `LC_ALL=C`):
   `278_chat_routing_distribution.sql`, `278b_chat_routing_member_release.sql`,
   `279_widget_offline_mode_values.sql`, `279b_widget_primary_color_brand.sql`,
   `280_widget_visitor_forms.sql`, `280a_widget_kb_search_fold.sql`,
   `280b_widget_queue_per_department.sql`, `281_widget_visitor_privacy.sql`,
   `282_operator_manual_away.sql`, `282b_operator_presence_sources.sql`,
   with the CLAUDE.md procedure: the folder with `scripts/` and
   `database/migrations/`, `docker cp` into the database container,
   `migrate-database.sh` as `postgres` with
   `PGOPTIONS='-c lock_timeout=5s'`. Each file also sets `lock_timeout` itself;
   a statement stopped by it is simply run again. **Leave
   `283_offline_message_template_phone.sql` out of this folder**: it is
   step 8.
5. **Check**: a second run applies nothing; `chat_route_claim`,
   `chat_routing_due` and `chat_routing_release_member` exist and are
   executable by `service_role` only (`\df+` or `has_function_privilege`);
   `chat_queue_status` keeps its grants; the five visitor retention policies
   of 281 are there and **disabled**, and
   `visitor_data_retention_delete_batch` is fenced like 171's
   `data_retention_delete_batch` (`retention_cleanup_not_ready`): even an
   enabled policy deletes nothing until the owner lifts migration 171's
   fence in a reviewed migration of its own.
6. **Ledger**: add each file with its UTC time to the migrations list in
   CLAUDE.md, and take it off the pending list there.
7. Merge. After the backend deploys, a new chat with the AI off is assigned
   at its first message, and the visitor reads "X joined" when X first
   writes.
8. **After the backend of this release is live**, apply
   `283_offline_message_template_phone.sql` the same way (a folder with it
   alone; `migrate-database.sh` skips what the ledger has). It adds
   `{contact_phone}` to the owners' "new offline message" mail, which only
   the new backend fills: applied earlier, the old backend's mails would read
   "Phone: {contact_phone}". Ledger it in CLAUDE.md as the others. (RESPOK's
   migrator applies it on push with the rest: a few minutes of the raw
   placeholder at worst, in an internal mail.)

On RESPOK the migrator builds the same indexes without CONCURRENTLY (its
tables are small) and applies the files on push; run the pre-checks there
too before merging.

### Rollout of 284 (the inactivity close)

WebYar by hand before the merge; RESPOK by its migrator on push. The order
matters: 284 sets the switch off on a database with live conversations, the
backlog is closed by hand after the owner's go, and its commit turns the
switch on.

0. **Measure** (read only, the owner's go), on both databases: live widget
   conversations by quiet age and by verdict, and the monthly returns after
   more than 24 h (the extra conversations to expect: a return after a close
   is a new counted conversation). Counts only.
1. **Pre-checks**, on both databases:
   - the ledger has 283;
   - no `conversations_live_updated_idx`, or a valid one:
     `SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indexrelid = to_regclass('public.conversations_live_updated_idx');`
   - `/data/respok/migrator/overlay.sql` writes neither
     `widget_platform_settings.inactivity_*`,
     `widget_settings.inactivity_close_hours` nor `conversation_ratings.subject`
     (grep it; dry-run it with `ROLLBACK` after 284).
2. **WebYar dumps** into `/root/webyar-migrate-284/`: `widget_settings`,
   `widget_platform_settings` and `conversation_ratings`, plus a schema dump.
3. **WebYar: the index CONCURRENTLY first** (outside a transaction), then
   check `indisvalid`:
   ```sql
   CREATE INDEX CONCURRENTLY IF NOT EXISTS conversations_live_updated_idx
     ON public.conversations (updated_at)
     WHERE status IN ('open', 'pending', 'resolved') AND is_spam = false;
   ```
4. **WebYar: 284.** Dry-run it inside `BEGIN … ROLLBACK`; apply it with the
   CLAUDE.md procedure (the folder `/root/webyar-migrate-284/` with
   `scripts/`, `database/migrations/` holding 284 alone and
   `database/backfill/`; `docker exec … mkdir -p /tmp/m284`, then `docker cp`
   its `scripts` and `database` folders, never the dumps, into `/tmp/m284/`;
   `migrate-database.sh` as `postgres` with `PGOPTIONS='-c lock_timeout=5s'`;
   then remove `/tmp/m284`). Check: the switch reads `false`; the five
   functions (and `conversation_inbox_counters`) are executable by
   `service_role` only; the ledger row is there.
5. **WebYar backlog dry run** (the script header's steps 0 and 1, with
   WebYar's `C`, `D` and `H`): dump the live widget conversations,
   `conversation_events` and `chat_routing_state` into the same folder; copy
   only its `database/` into the container (`mkdir -p /tmp/m284`, then
   `docker cp /root/webyar-migrate-284/database oqzy9q4ovntam9jgf7nxzqun:/tmp/m284/`);
   run the script without commit, with `-v out=/tmp/m284/backlog.csv`;
   `docker cp` the CSV out to `/root/webyar-migrate-284/backlog.csv`; remove
   `/tmp/m284`; write the Persian summary for the owner's knowledge base
   (counts per workspace and verdict, owed rows by reason; no text, no ids).
   The owner reviews it.
6. Open or refresh the PR with the 284 ledger entry in CLAUDE.md; CI green.
7. **Merge.** WebYar's 24/25 deploy; RESPOK's 32/33/40 deploy and migrator 40
   applies 284 (its index built in the file; the switch goes off). About 15
   minutes in all (check `application_deployment_queues` before assuming a
   failure). The backend logs show `[idle-close] pass off`.
8. **RESPOK**, from its own folder `/root/respok-migrate-284/` (the repo's
   `database/`, its dumps and its CSV; never WebYar's folder, so neither CSV
   overwrites the other) against `k6pnithcamskd4trrpo6jabv`: dumps, the
   backlog dry run as in step 5 (the header's steps 0 and 1 with RESPOK's
   `C`, `D` and `H`, then remove `/tmp/m284`) and its Persian summary (2
   conversations expected).
9. **Smoke test** on an owner-authorized test workspace of each brand: set
   its window to 1 h (its own value) with the switch still off, and check
   `conversation_idle_check` says `due` for a test chat after an hour.
10. **After the owner's go**, per brand, from its own folder (the script
    header's step 2): copy the script and that brand's reviewed `backlog.csv`
    alone into `/tmp/m284` (`mkdir -p` first; never the folder, which holds
    the dumps), run the backlog commit (`-v commit=1
    -v ids=/tmp/m284/backlog.csv`), then remove `/tmp/m284`. It closes
    exactly the reviewed ids, silently, and turns the switch on. A missing or
    empty file stops it before anything changes (psql itself would read a
    missing file as no id and carry on), and so does an id that database
    does not hold (the other brand's CSV) or a list that would close nothing
    and still turn the switch on. When the dry run found nothing due there is
    nothing to commit: turn the switch on in the Super Admin's "Quiet
    conversations" instead. Note the time and the counts.
11. **Watch**: the `[idle-close] pass` lines; in each template (default, t1,
    t2; intl, t1-intl, t2-intl on RESPOK) on the test workspace a live close
    shows «گفتگو به پایان رسید» and the card, a rating reaches the timeline,
    and the Inbox timeline reads «بسته شد · خودکار، پس از … ساعت بی‌پیامی»;
    a kill-switch drill (off, the next pass logs `off`, on again); then set
    the test workspace back to the platform default.
12. A docs-only follow-up PR records the backlog commits (times, counts) in
    the CLAUDE.md ledger.

Done (owner's go, 2026-10-26): WebYar's backlog commit at 11:21:24 UTC
closed the 33 reviewed conversations silently (17 AI-only unresolved, 13
greeting-only, 1 AI-only resolved, 2 a person had answered; 0 skipped, 0
visitor lines, one timeline event each) and turned the switch on; the 4 the
team owed stayed open. RESPOK's dry run found nothing due (its 2 live
conversations were owed), so its switch was turned on directly at 11:21:55
UTC (`/root/respok-migrate-284/pre-switch-on.dump` taken first). The first
live passes: `[idle-close] pass due=0 closed=0` (WebYar 11:24, RESPOK 11:26).

### Rollout of 285 (the App Review workspace)

WebYar by hand before the merge (CLAUDE.md's procedure, the folder
`/root/webyar-migrate-285/` with `scripts/` and `database/migrations/`
holding 285 alone); RESPOK by its migrator on push (it has no App Review
workspace, so nothing changes there). Before: a dump of the schema. Dry-run
it inside `BEGIN … ROLLBACK`, then apply it. Check: every live conversation
in `ws_appreview` reads `not_widget` (`exempt` since 286) (or `spam`) in
`conversation_idle_check`, `conversation_idle_due(500)` holds none of them,
the function is executable by `service_role` only, the ledger row is there.
285 reopens nothing, so before and after it also look for one the close
already took (the switch has been on since 11:21 UTC; the backlog's 33 held
none):

```sql
SELECT c.id, c.metadata->>'closed_source' AS source, c.metadata->>'closed_at' AS at
  FROM public.conversations c
  JOIN public.workspaces w ON w.id = c.workspace_id
 WHERE w.slug = 'ws_appreview' AND c.metadata->>'closed_reason' = 'inactivity';
```

A row there goes to the owner; with their go, Super Admin → Mobile App →
App Review → Seed rebuilds the demo's conversations. Nothing to roll back:
the switch stays as it is, and without 285 the workspace's seeded threads
are still left out.

**Rollback**: switch the close off (immediate: the SQL reads it), then
`ROLLBACK=1` through `/root/webyar-move/deploy.php` if needed. 284 stays: it
is harmless with the old code (nullable or constant-default columns, functions
nobody calls, the switch off).

### Rollout of 286 (every chat channel)

WebYar by hand AFTER the merge, once its new backend is live (CLAUDE.md's
procedure, the folder `/root/webyar-migrate-286/` with `scripts/` and
`database/migrations/` holding 286 alone): the backend does not need 286 (on
285 a channel or support conversation still reads `not_widget`, so its new
race and support paths find nothing to do), while 286 needs the new backend
for its first closes (the support presentation, `support_update`, the
channel race reopen), as 283 waited for PR #351's backend. RESPOK by its
migrator on push (it has no conversation outside the widget, so nothing
more closes there, whichever of 40 and 32 finishes first). There is no new gate: the
switch stays the only off, and it is already on in both databases, so the
timer starts closing channel and support conversations at its first pass
after 286 is applied. The owner saw the counts before deciding (2026-10-26, a
rolled-back dry run with the channel test removed): on WebYar 6 would newly
close (1 AI-held Telegram conversation quiet for 20 days, 5 resolved platform
support threads quiet for 24 to 26 days), the 1 support thread the team owes
stays open, and none had been untouched for 30 days then, so no backlog run
is needed unless the dry run (step 3) finds one past that bound. In the
commands below `C=oqzy9q4ovntam9jgf7nxzqun` (WebYar's database container).

1. **Pre-checks**: the ledger has 285
   (`SELECT filename, applied_at FROM public._schema_migrations WHERE filename >= '284' ORDER BY 1;`;
   286 itself stops with "286 needs 285" otherwise), and 286 has no
   transaction statement of its own outside its function bodies and `DO`
   blocks (the dry run below wraps it):
   `grep -nE '^[[:space:]]*(BEGIN|COMMIT|ROLLBACK)[[:space:]]*;' /root/webyar-migrate-286/database/migrations/286_inactivity_close_every_channel.sql`
   prints nothing, as it does for 285.
2. **WebYar: a schema dump** into the folder:
   `docker exec $C pg_dump -U postgres -s webyar > /root/webyar-migrate-286/pre-286-schema.sql`.
   286 writes no data (it replaces three functions and rewords five
   comments), so the schema is all it changes.
3. **WebYar: the dry run** inside `BEGIN … ROLLBACK`, listing what becomes
   due by channel. Copy only the folder's `database/` into the container
   (`docker exec $C mkdir -p /tmp/m286`, then
   `docker cp /root/webyar-migrate-286/database $C:/tmp/m286/`), run
   `docker exec -i $C psql -X -U postgres -d webyar -v ON_ERROR_STOP=1 < /root/webyar-migrate-286/dry-run.sql | tee /root/webyar-migrate-286/dry-run.log`
   with this `dry-run.sql`, then remove `/tmp/m286`:
   ```sql
   BEGIN;
   \i /tmp/m286/database/migrations/286_inactivity_close_every_channel.sql
   -- Every live conversation's verdict, by channel and status; due rows
   -- untouched for 30 days apart (the timer never takes those).
   SELECT coalesce(nullif(lower(btrim(c.metadata->>'channel')), ''), 'widget') AS channel,
          c.status, chk.verdict, count(*),
          count(*) FILTER (WHERE chk.verdict = 'due' AND c.updated_at < now() - interval '30 days') AS untouched_30d
     FROM public.conversations c
     CROSS JOIN LATERAL public.conversation_idle_check(c.id) chk
    WHERE c.status IN ('open', 'pending', 'resolved')
    GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
   -- What the timer's first passes take, by channel (expect the 6 above).
   SELECT coalesce(nullif(lower(btrim(c.metadata->>'channel')), ''), 'widget') AS channel,
          d.due_status, count(*), min(d.due_updated_at) AS oldest_touch
     FROM public.conversation_idle_due(500) d
     JOIN public.conversations c ON c.id = d.due_conversation_id
    GROUP BY 1, 2 ORDER BY 1, 2;
   ROLLBACK;
   ```
   Expect `telegram` due 1, `platform_support` due 5 (resolved) and
   `needs_reply` 1, the App Review rows `exempt`, and the widget's rows as
   before. Any other count goes to the owner before 286 is applied. A `due`
   row the second query leaves out is one of two kinds. Untouched for 30
   days (`untouched_30d`): the timer never closes it, so once 286 is
   applied the backlog script (`database/backfill/284_inactivity_backlog_close.sql`,
   channel-neutral since 286) lists it with its dry run and closes it with
   its commit after the owner has reviewed the list (its header's steps 0 to
   2, with the script in the folder's `database/backfill/`), as for 284's
   backlog. Touched within the last hour or its window (`updated_at` moved
   by an assignment, a reopen or another write that is no exchange): the
   timer takes it on a later pass, so it never goes to the backlog (a widget
   row closed there would miss its visitor line). The log holds counts only
   (no text, no ids).
4. **Merge.** WebYar's 24/25 and RESPOK's 32/33/40 deploy, and RESPOK's
   migrator 40 applies 286 (afterwards the dry run's two queries, without the
   `\i`, against `k6pnithcamskd4trrpo6jabv` and the database RESPOK's
   backend's `DATABASE_URL` names, list no channel or support row there). No
   channels app (WebYar's 19 and 20, RESPOK's) changes: channel ingest and
   the support service run in the backend.
5. **WebYar: apply 286 once app 25 runs the merge** (its deployment
   `finished` in `application_deployment_queues`, the new container healthy,
   `https://api.webyar.ai/api/health` 200), with the CLAUDE.md procedure
   (`docker exec $C mkdir -p /tmp/m286`, `docker cp` the folder's `scripts`
   and `database`, never the dump or the log, into `/tmp/m286/`;
   `migrate-database.sh` as `postgres` with `PGOPTIONS='-c lock_timeout=5s'`;
   then remove `/tmp/m286`). Applied before the new backend is live, the old
   one's timer would close the channel conversations without the channel
   race reopen and without `support_update`, and a resolved support thread
   would read `closed` in the support apps.
6. **Check**: a second run applies nothing; `conversation_message_turn`,
   `conversation_idle_check` and `conversation_idle_due` are executable by
   `service_role` only (`has_function_privilege`); the ledger row is there;
   the App Review account reads `exempt` (or `spam`) everywhere:
   ```sql
   SELECT chk.verdict, count(*)
     FROM public.conversations c
     CROSS JOIN LATERAL public.conversation_idle_check(c.id) chk
    WHERE c.status IN ('open', 'pending', 'resolved')
      AND (c.metadata->>'app_review_seed' = 'true'
           OR EXISTS (SELECT 1 FROM public.workspaces w
                       WHERE w.id = c.workspace_id AND w.slug = 'ws_appreview')
           OR EXISTS (SELECT 1 FROM public.platform_support_threads p
                        JOIN public.profiles u ON u.id = p.user_id
                       WHERE p.conversation_id = c.id AND lower(u.email) = 'apple@webyar.ai')
           OR EXISTS (SELECT 1 FROM public.platform_support_threads p
                        JOIN public.workspaces w2 ON w2.id = p.source_workspace_id
                       WHERE p.conversation_id = c.id AND w2.slug = 'ws_appreview'))
    GROUP BY 1;
   ```
7. **Ledger**: 286 with its UTC time in CLAUDE.md's migrations list, in a
   docs-only follow-up PR (the merge went before the apply, as for 283).
8. **Watch** on WebYar: the next `[idle-close] pass` lines close the 6; then
   by channel, every channel but the widget with no line written (psql with
   `-v since='<the time 286 was applied, UTC>'`):
   ```sql
   SELECT coalesce(nullif(lower(btrim(c.metadata->>'channel')), ''), 'widget') AS channel,
          c.metadata->>'closed_from' AS closed_from, count(*) AS closed,
          count(*) FILTER (WHERE c.metadata->>'closed_line_id' IS NOT NULL) AS with_line
     FROM public.conversations c
    WHERE c.status = 'closed' AND c.metadata->>'closed_reason' = 'inactivity'
      AND (c.metadata->>'closed_at')::timestamptz >= :'since'
    GROUP BY 1, 2 ORDER BY 1, 2;
   ```
   Nothing of the App Review account closed: step 6's query with
   `c.metadata->>'closed_reason' = 'inactivity'` in place of its status test
   answers no row. With an
   owner-authorized test bot on a test workspace (its window at 1 h): a quiet
   conversation closes with nothing sent, a message within 10 minutes brings
   it back (a `reopened` event, reason
   `customer_replied_after_inactivity_close`), a later one starts a new
   conversation; then set the window back to the platform default.
9. **Knowledge base**: the decision, the counts and the times, in Persian
   (CLAUDE.md), with «بی‌پیام».

Done (2026-10-26): the dry run (step 3) listed what was expected (telegram
due 1, platform_support due 5, all resolved, oldest quiet since 2026-09-30;
needs_reply 1; untouched_30d 0; every `exempt` row on email, WhatsApp and
Telegram the App Review account's), so no backlog run was needed. PR #362
merged at 23:21 UTC; once WebYar's backend ran it (healthy, health 200),
286 was applied at 23:23:36 UTC; a second run applied nothing, the three
functions are `service_role`'s only, and the App Review account read 12
`exempt` and 1 `spam`. The first pass, at 23:24, logged
`[idle-close] pass due=6 closed=6 skipped={}`: 5 platform support threads
closed from `resolved` and 1 Telegram conversation from `open`, no line and
no message written, nothing of the App Review account, nothing left due.
RESPOK's migrator applied 286 at 23:25:27 UTC; its 2 live conversations,
both widget, are owed an answer, so nothing is due there. The test-bot drill
in step 8 waits for an owner-authorized test workspace.

**Rollback of 286**: switch the close off (immediate, every channel at once).
To go back to the widget only, a reviewed migration of its own re-creates
285's `conversation_idle_check` and 284's `conversation_idle_due` and
`conversation_message_turn` (never edit 284, 285 or 286: they are applied).
The conversations 286 closed stay closed (a team reply or the Inbox's Reopen
brings one back). The backend needs no rollback: its channel and support
race reopen and the support presentation do nothing without such closes.

### Rollout of 287 (a pre-chat wait only while unassigned)

WebYar by hand BEFORE the merge (CLAUDE.md's procedure, the folder
`/root/webyar-migrate-287/` with `scripts/` and `database/migrations/`
holding 287 alone): the backend does not need 287 (the timer closes through
`conversation_idle_check` with either function) and 287 needs no new
backend. The merge's backend clears the flag when the wait ends with a
person taking the conversation (the first reply's claim, the visitor
outreach's, the Claim button, or a routing run that finds it assigned); an
assignment by hand, a transfer or a take-over leave it, which 287 makes
harmless for the close, and 287 is what lets the conversations flagged
before it close. RESPOK by its migrator on push, which waits for nobody, so
its counts are taken, read-only in effect, before the merge (step 4). No new
gate: the switch stays the only off. 287 writes no data. On WebYar it closes
nothing at once: when measured (2026-10-27) 2 open conversations carried
`routing_pending`, both assigned and both `needs_reply`; once their operator
answers, they close after the window like any other. In the commands below
`C=oqzy9q4ovntam9jgf7nxzqun` (WebYar's database container),
`R=k6pnithcamskd4trrpo6jabv` (RESPOK's) and `D` the database RESPOK's
backend's `DATABASE_URL` names.

1. **Pre-checks**: the ledger has 286
   (`SELECT filename, applied_at FROM public._schema_migrations WHERE filename >= '284' ORDER BY 1;`;
   287 itself stops with "287 needs 286" otherwise), and 287 has no
   transaction statement of its own (the dry run below wraps it):
   `grep -nE '^[[:space:]]*(BEGIN|COMMIT|ROLLBACK)[[:space:]]*;' /root/webyar-migrate-287/database/migrations/287_inactivity_close_prechat_wait_assigned.sql`
   prints nothing.
2. **WebYar: a schema dump** into the folder:
   `docker exec $C pg_dump -U postgres -s webyar > /root/webyar-migrate-287/pre-287-schema.sql`.
   287 replaces one function and its comment, so the schema is all it
   changes.
3. **WebYar: the dry run** inside `BEGIN … ROLLBACK`, listing the verdicts
   of the rows carrying `routing_pending` before and with 287. Copy only the
   folder's `database/` into the container (`docker exec $C mkdir -p /tmp/m287`,
   then `docker cp /root/webyar-migrate-287/database $C:/tmp/m287/`), run
   `docker exec -i $C psql -X -U postgres -d webyar -v ON_ERROR_STOP=1 < /root/webyar-migrate-287/dry-run.sql | tee /root/webyar-migrate-287/dry-run.log`
   with this `dry-run.sql`, then remove `/tmp/m287`:
   ```sql
   BEGIN;
   -- The live rows carrying the flag, by holder, status, verdict and whether
   -- chat_routing_state still records a wait, a pre-chat deadline or a
   -- first-response timeout for them; due rows untouched for 30 days apart
   -- (the timer never takes those). At 286 first.
   SELECT (c.assigned_to IS NOT NULL) AS held, c.status, chk.verdict,
          EXISTS (SELECT 1 FROM public.chat_routing_state s
                   WHERE s.conversation_id = c.id
                     AND (s.waiting_since IS NOT NULL OR s.prechat_deadline IS NOT NULL OR s.timeout_due_at IS NOT NULL)) AS routing_state,
          count(*),
          count(*) FILTER (WHERE chk.verdict = 'due' AND c.updated_at < now() - interval '30 days') AS untouched_30d
     FROM public.conversations c
     CROSS JOIN LATERAL public.conversation_idle_check(c.id) chk
    WHERE c.status IN ('open', 'pending', 'resolved')
      AND c.metadata->>'routing_pending' = 'true'
    GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4;
   SELECT count(*) AS due_before FROM public.conversation_idle_due(500);
   \i /tmp/m287/database/migrations/287_inactivity_close_prechat_wait_assigned.sql
   -- The same rows with 287.
   SELECT (c.assigned_to IS NOT NULL) AS held, c.status, chk.verdict,
          EXISTS (SELECT 1 FROM public.chat_routing_state s
                   WHERE s.conversation_id = c.id
                     AND (s.waiting_since IS NOT NULL OR s.prechat_deadline IS NOT NULL OR s.timeout_due_at IS NOT NULL)) AS routing_state,
          count(*),
          count(*) FILTER (WHERE chk.verdict = 'due' AND c.updated_at < now() - interval '30 days') AS untouched_30d
     FROM public.conversations c
     CROSS JOIN LATERAL public.conversation_idle_check(c.id) chk
    WHERE c.status IN ('open', 'pending', 'resolved')
      AND c.metadata->>'routing_pending' = 'true'
    GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4;
   SELECT count(*) AS due_after FROM public.conversation_idle_due(500);
   ROLLBACK;
   ```
   Expect the 2 held, open rows `needs_reply` on both sides and `due_after`
   equal to `due_before`: nothing newly due. A held row that moves to `due`
   (its operator answered since, and it has been quiet for the window) goes
   to the owner before 287 is applied: the timer would close it at its first
   pass after (on the widget with its line and rating). One untouched for 30
   days (`untouched_30d`) is the exception, and `due_after` does not count
   it: the timer never takes it, so once 287 is applied the backlog script
   (`database/backfill/284_inactivity_backlog_close.sql`) lists it with its
   dry run and closes it with its commit after the owner has reviewed the
   list, as in the Rollout of 286. The log holds counts only (no text, no
   ids).
4. **RESPOK: the same dry run, before the merge** (its migrator applies 287
   as the merge deploys, with no pause for a look). From its own folder
   `/root/respok-migrate-287/` (the repo's `database/` and the same
   `dry-run.sql`; never WebYar's folder, so neither log overwrites the
   other): `docker exec $R mkdir -p /tmp/m287`, then
   `docker cp /root/respok-migrate-287/database $R:/tmp/m287/`, run
   `docker exec -i $R psql -X -U postgres -d $D -v ON_ERROR_STOP=1 < /root/respok-migrate-287/dry-run.sql | tee /root/respok-migrate-287/dry-run.log`,
   then remove `/tmp/m287`. It ends in `ROLLBACK`, so RESPOK keeps 286's
   function until its migrator runs. A held row that moves to `due` goes to
   the owner before the merge, as on WebYar (one untouched for 30 days goes
   to RESPOK's backlog run after it); both brands' counts go into the PR.
5. **WebYar: apply 287** with the CLAUDE.md procedure
   (`docker exec $C mkdir -p /tmp/m287`, `docker cp` the folder's `scripts`
   and `database`, never the dump or the log, into `/tmp/m287/`;
   `migrate-database.sh` as `postgres` with `PGOPTIONS='-c lock_timeout=5s'`;
   then remove `/tmp/m287`).
6. **Check**: a second run applies nothing; `conversation_idle_check` is
   executable by `service_role` only (`has_function_privilege`) and its
   comment ends "Migrations 284, 285, 286, 287."; the ledger row is there;
   the dry run's last two queries, run without the transaction, answer as
   they did inside it.
7. **Ledger**: 287 with its UTC time in CLAUDE.md's migrations list, in the
   PR before it merges (applied before the merge, as 284 and 285 were).
8. **Merge.** WebYar's 24/25 and RESPOK's 32/33/40 deploy, and RESPOK's
   migrator 40 applies 287. Afterwards the dry run's first query, without the
   transaction and the `\i`, against `$R` and `$D` lists no held row reading
   `routing` for the flag alone: a held row may still read `routing` while
   `routing_state` is true (`chat_routing_state` still records a wait, a
   pre-chat deadline or a first-response timeout for it), never with it
   false.
9. **Knowledge base**: the decision, both brands' counts and the time, in
   Persian (CLAUDE.md).

**Rollback of 287**: switch the close off if needed (immediate, every
channel at once), then a reviewed migration of its own re-creates 286's
`conversation_idle_check` (never edit 286 or 287: they are applied). The
conversations 287 let close stay closed (a team reply or the Inbox's Reopen
brings one back). The backend needs no rollback: it clears the flag only on
a conversation somebody holds, which routing leaves with them anyway.
