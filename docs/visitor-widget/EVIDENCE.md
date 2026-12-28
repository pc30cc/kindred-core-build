# Evidence: what was built, how it was checked, what it weighs

P1 to P7 with the repairs of 2026-12-27 (§3.9), `main` up to `fa0beb5f` joined in, at `bc172601`, against `1608381a`, the commit the
work started from. The sizes of §2 were measured on that tree.

Nothing here is deployed, and no live system, real account, price or mail was touched for it. How to switch things on in
production, and back: `ROLLOUT.md`.

## 1. In short

- **A page view** costs 689 bytes more on WebYar and 701 on RESPOK, all of it the loader's. With the new options off, the
  answer of `/api/widget/config` is the same text as before.
- **The first open is 9 to 12 % larger with everything off**: 11.8 to 13.0 KB more. Most of it is the core runtime
  (`runtime-fa.js`: 68,002 → 78,916 bytes), which now has a limit of its own, 81,900 (§2.3).
- **What a workspace turns on, its visitors download**, 0 to 18.4 KB for one option; with everything on at once the first
  open is 44 to 51 % larger than before (§2.3).
- **Forms, flows, products, home cards, tickets, the chat tools, calls, screen sharing and the language list** have their own files,
  asked for only where they are on (§2.5).
- **The call widget** costs 615 bytes more per page on WebYar and 609 on RESPOK.
- **No size limit that existed was changed**; 33 were added, 32 for new files and one for the core runtime, which had none.
- **Twenty-six capabilities, each with its own plan switch, all off on every plan.** Twenty-two ran end to end on this machine;
  for six of those the AI or the store was a stand-in. The help search and the reply e-mail were checked in parts (§3).
- **Two of them cannot be turned on at all**: the transcript and the reminder to rate are e-mails to visitors, which the
  platform does not send. The plan editor shows the other twenty-four.
- **The cart is blocked in production** until the owner signs and publishes the two store plugins.
- **No open fault** is left of those the reads of the code found on 2026-12-27 (§3.9); each is repaired in this tree, with a test.
- **Seen by nobody yet**: a real AI model's answers, real Safari, any phone, Firefox, a screen reader, a real screen shared
  over a real network, and a native speaker's reading of the 17 machine-written languages (§3.7).

## 2. What a visitor's browser downloads

### 2.1 How it was measured

```sh
node payload.mjs   <root of 1608381a> <root of this tree> --write docs/visitor-widget/EVIDENCE.md
node moments.mjs   <root of 1608381a> <root of this tree>          # a browser, §2.11
```

`payload.mjs` and its half `payload-config.mjs` are kept with the work's evidence files, outside the repository, as are
`moments.mjs` (§2.11) and `help-search.mts` (§8); both trees need their `node_modules`. The script writes the tables between
the `payload:…` marks of this file and contacts nothing. It ends with an error when `/config` with everything off is not the
text of before, when a size limit that existed was changed, or when a file or a plan key is not in its lists yet.

- Sizes are bytes after gzip level 5 of each file as that brand's build ships it: the measure of the size gate,
  `src/test/widget/templateRules.test.ts`. nginx sends the hashed files from copies made at level 9, which are a little smaller.
- `before → after (difference)`. "same": the same number of bytes. "new": the file did not exist.
- A file with a hash in its name is downloaded once and kept for a year. `loader.js` is asked about on every page view and
  answered 304 while it is unchanged. So a visitor pays for a first open once, and again for what a release changed.
- The JSON of `/api/widget/config` arrives inside the answer of `POST /api/widget/boot`, on every page view. Our server
  sends it uncompressed; a proxy in front may compress it. Which of the two a visitor gets was not looked at (no live
  system was contacted), so both sizes are given.
- "Core's parts": the core runtime's side of one option (`runtime-part-….js`). `/config` names the ones a workspace needs, and the
  loader brings them together with the core runtime.
- Not counted: messages, articles, pictures a workspace uploaded, the call widget's own start answer, and the logo of the
  "powered by" line (612 bytes on WebYar, 3,023 on RESPOK; unchanged).

### 2.2 Every page view

The widget is on the page and nobody opened it. `/config` is counted gzipped here.

<!-- payload:page-view -->

| Brand | Template | `loader.js` | `/config`, new options off | Together | `/config`, everything on | Together |
| --- | --- | --- | --- | --- | --- | --- |
| WebYar | `default` | 19,577 → 20,266 (+689) | 1,600 → 1,599 (−1) | 21,177 → 21,865 (+688) | 6,896 | 27,162 |
| WebYar | `t1` | 19,577 → 20,266 (+689) | 1,709, same | 21,286 → 21,975 (+689) | 6,972 | 27,238 |
| WebYar | `t2` | 19,577 → 20,266 (+689) | 1,689 → 1,692 (+3) | 21,266 → 21,958 (+692) | 6,959 | 27,225 |
| RESPOK | `intl` | 19,012 → 19,713 (+701) | 1,531 → 1,530 (−1) | 20,543 → 21,243 (+700) | 6,081 | 25,794 |
| RESPOK | `t1-intl` | 19,012 → 19,713 (+701) | 1,650 → 1,652 (+2) | 20,662 → 21,365 (+703) | 6,164 | 25,877 |
| RESPOK | `t2-intl` | 19,012 → 19,713 (+701) | 1,633 → 1,634 (+1) | 20,645 → 21,347 (+702) | 6,152 | 25,865 |

<!-- /payload:page-view -->

A difference of 1 to 3 bytes in `/config` comes from the hashes in the file names it carries; the text is the same otherwise.

### 2.3 First open

The template's own files, the sum the size gate limits:

<!-- payload:first-open-template -->

| Brand | Template | Renderer | Stylesheet | Skin | Fonts sheet | Sum (at most 40,000) |
| --- | --- | --- | --- | --- | --- | --- |
| WebYar | `default` | 15,580 → 16,625 (+1,045) | 13,052 → 13,560 (+508) | none | 1,163 → 1,205 (+42) | 29,795 → 31,390 (+1,595) |
| WebYar | `t1` | 19,590 → 19,591 (+1) | 15,381 → 15,786 (+405) | none | 1,163 → 1,205 (+42) | 36,134 → 36,582 (+448) |
| WebYar | `t2` | 19,945 → 19,919 (−26) | 16,075 → 16,528 (+453) | none | 1,163 → 1,205 (+42) | 37,183 → 37,652 (+469) |
| RESPOK | `intl` | 15,580 → 16,625 (+1,045) | 13,052 → 13,560 (+508) | 1,136, same | 1,163 → 1,205 (+42) | 30,931 → 32,526 (+1,595) |
| RESPOK | `t1-intl` | 19,511 → 19,513 (+2) | 15,381 → 15,786 (+405) | 2,112 → 2,130 (+18) | 1,163 → 1,205 (+42) | 38,167 → 38,634 (+467) |
| RESPOK | `t2-intl` | 19,793 → 19,771 (−22) | 16,075 → 16,528 (+453) | 1,965 → 1,979 (+14) | 1,163 → 1,205 (+42) | 38,996 → 39,483 (+487) |

<!-- /payload:first-open-template -->

Everything a first open downloads, fonts apart (§2.7):

<!-- payload:first-open-all -->

| Brand | Template | Its own files | The runtime, one language (at most 81,900 in the largest) | `runtime-ext.js` | The other core files | First open, everything |
| --- | --- | --- | --- | --- | --- | --- |
| WebYar | `default` | 29,795 → 31,390 (+1,595) | 68,002 → 78,916 (+10,914) | none | 11,510 → 12,046 (+536) | 109,307 → 122,352 (+13,045, +12%) |
| WebYar | `t1` | 36,134 → 36,582 (+448) | 68,002 → 78,916 (+10,914) | 7,580 → 7,575 (−5) | 11,510 → 12,046 (+536) | 123,226 → 135,119 (+11,893, +10%) |
| WebYar | `t2` | 37,183 → 37,652 (+469) | 68,002 → 78,916 (+10,914) | 7,580 → 7,575 (−5) | 11,510 → 12,046 (+536) | 124,275 → 136,189 (+11,914, +10%) |
| RESPOK | `intl` | 30,931 → 32,526 (+1,595) | 66,791 → 77,555 (+10,764) | none | 11,494 → 12,030 (+536) | 109,216 → 122,111 (+12,895, +12%) |
| RESPOK | `t1-intl` | 38,167 → 38,634 (+467) | 66,791 → 77,555 (+10,764) | 7,580 → 7,575 (−5) | 11,494 → 12,030 (+536) | 124,032 → 135,794 (+11,762, +9%) |
| RESPOK | `t2-intl` | 38,996 → 39,483 (+487) | 66,791 → 77,555 (+10,764) | 7,580 → 7,575 (−5) | 11,494 → 12,030 (+536) | 124,861 → 136,643 (+11,782, +9%) |

<!-- /payload:first-open-all -->

The gate limits the first table and, since 2026-12-27, the core runtime too: `chat.core`, 81,900 bytes in the largest language
(Russian, 80,978). The other core files of a first open have no limit. What is left of the growth is what every visitor uses or
what is too small for a file of its own: twenty languages' policy and direction, the topics, the queue's place, the honest
answers, the repairs, and the hooks the parts hang on.

**With everything on.** Core's part of every option arrives with the first files; the open panel then asks for the files of what it
shows (home cards, the language list, the menu, the separate window, the row of calls):

<!-- payload:first-open-on -->

| Brand | Template | Before | Now, new options off | Core's parts, all | What the open panel asks for besides | Now, everything on |
| --- | --- | --- | --- | --- | --- | --- |
| WebYar | `default` | 109,307 | 122,352 | +25,686 | +17,055 | 165,093 (+55,786 against before, +51%) |
| WebYar | `t1` | 123,226 | 135,119 | +25,686 | +17,055 | 177,860 (+54,634 against before, +44%) |
| WebYar | `t2` | 124,275 | 136,189 | +25,686 | +17,055 | 178,930 (+54,655 against before, +44%) |
| RESPOK | `intl` | 109,216 | 122,111 | +25,686 | +17,055 | 164,852 (+55,636 against before, +51%) |
| RESPOK | `t1-intl` | 124,032 | 135,794 | +25,686 | +17,055 | 178,535 (+54,503 against before, +44%) |
| RESPOK | `t2-intl` | 124,861 | 136,643 | +25,686 | +17,055 | 179,384 (+54,523 against before, +44%) |

<!-- /payload:first-open-on -->

**One option at a time.** A part that two options share is downloaded once, so options together cost less than their sum:

<!-- payload:first-open-options -->

| What is turned on, alone | Core's parts, with the first files | What the open panel asks for besides | `default`, `intl` | t1, t2 and their `-intl` |
| --- | --- | --- | --- | --- |
| Home cards (four) | `home` | `home` | 1,391 + 1,834 = +3,225 | 1,391 + 1,834 = +3,225 |
| Quick topics (four) with a booking link | none | none | 0 | 0 |
| Search in the help list | none | none | 0 | 0 |
| Measured reply time | none | none | 0 | 0 |
| Place in the queue | none | none | 0 | 0 |
| Forms (pre-chat, leave a message, one for the chat) | `forms` | none | 4,379 + 0 = +4,379 | 4,379 + 0 = +4,379 |
| Guided flows (two live) | `flows` | none | 4,127 + 0 = +4,127 | 4,127 + 0 = +4,127 |
| Product cards, cart and coupons | `shop` | none | 2,816 + 0 = +2,816 | 2,816 + 0 = +2,816 |
| Tickets | `controls`, `forms`, `tickets` | `menu`; t1, t2: none | 11,549 + 6,811 = +18,360 | 11,549 + 0 = +11,549 |
| Chat tools: menu, End chat, printout | `controls` | `menu` | 3,144 + 6,811 = +9,955 | 3,144 + 6,811 = +9,955 |
| Chat tools: separate window | `controls` | `menu`, `window` | 3,144 + 10,198 = +13,342 | 3,144 + 10,198 = +13,342 |
| The rating as numbers | `controls` | `menu` | 3,144 + 6,811 = +9,955 | 3,144 + 6,811 = +9,955 |
| Voice call, video call and callback from the chat | `calls`; t1, t2: `calls`, `controls` | `calls` | 2,433 + 2,874 = +5,307 | 5,577 + 2,874 = +8,451 |
| Screen sharing in a call | `calls`; t1, t2: `calls`, `controls` | none | 2,433 + 0 = +2,433 | 5,577 + 0 = +5,577 |
| Visitor languages (all 20 offered) | `lang` | `lang` | 3,370 + 2,149 = +5,519 | 3,370 + 2,149 = +5,519 |

<!-- /payload:first-open-options -->

What the core runtime weighed after each step:

<!-- payload:runtime-growth -->

| Commit | WebYar, `runtime-fa.js` | RESPOK, `runtime-en.js` |
| --- | --- | --- |
| before (1608381a) | 68,002 | 66,791 |
| 5134a137 Visitor widget P1: home cards, help, reply estimate, queue place | 72,102 (+4,100) | 70,815 (+4,024) |
| 650de452 Visitor widget P2A: twenty visitor languages, their policy and a selector | 75,490 (+3,388) | 74,167 (+3,352) |
| a5572470 Visitor widget P2C: the owner's decisions on replies, booking and languages | 76,216 (+726) | 74,892 (+725) |
| 48eff8fc Visitor widget P2D: the workspace's own content in several languages | 76,566 (+350) | 75,242 (+350) |
| 7564cdae Visitor widget P3A: forms, and a plan switch for every new capability | 81,495 (+4,929) | 80,173 (+4,931) |
| 9fca1d83 Visitor widget P3B: guided conversation flows | 85,760 (+4,265) | 84,438 (+4,265) |
| 96f71f35 Visitor widget P4: products, the cart and discount codes inside the chat | 88,349 (+2,589) | 87,018 (+2,580) |
| 2f7d9f70 Visitor widget P5: visitor tickets and their follow-up | 92,282 (+3,933) | 90,911 (+3,893) |
| e30fd2b4 Visitor widget P6: chat menu, window, End chat, printout and rating looks | 95,538 (+3,256) | 94,163 (+3,252) |
| 6d7f5602 Visitor widget P8: repairs of what two reviews of P1 to P4 found | 95,708 (+170) | 94,310 (+147) |
| fe59f7bb Visitor widget P7: calls and callback from the chat, screen sharing | 97,990 (+2,282) | 96,633 (+2,323) |
| f764c39e Visitor widget P8: each optional feature's side of Core in a file of its own | 78,860 (−19,130) | 77,502 (−19,131) |
| bc172601 Visitor widget P8: what the last review of the whole tree found | 78,916 (+56) | 77,555 (+53) |

<!-- /payload:runtime-growth -->

Steps that did not change the file are left out.

### 2.4 After the first paint

<!-- payload:after-first-paint -->

| Brand | Template | Always | With home cards | With languages to choose from |
| --- | --- | --- | --- | --- |
| WebYar | `default` | nothing | new: 1,834 | new: 2,149 |
| WebYar | `t1` | 16,149 → 17,892 (+1,743) | new: 1,834 | new: 2,149 |
| WebYar | `t2` | 16,159 → 17,926 (+1,767) | new: 1,834 | new: 2,149 |
| RESPOK | `intl` | nothing | new: 1,834 | new: 2,149 |
| RESPOK | `t1-intl` | 16,149 → 17,892 (+1,743) | new: 1,834 | new: 2,149 |
| RESPOK | `t2-intl` | 16,159 → 17,926 (+1,767) | new: 1,834 | new: 2,149 |

<!-- /payload:after-first-paint -->

### 2.5 Every other file, and when it is asked for

<!-- payload:modules -->

| File | Asked for | By whom | WebYar | RESPOK | At most |
| --- | --- | --- | --- | --- | --- |
| `loader.js` | every page view | every site | 19,577 → 20,266 (+689) | 19,012 → 19,713 (+701) | 24,000 |
| `runtime-fab.css` | page view | a workspace whose launcher wears a style | 1,221, same | the same | 2,000 |
| `smart-engine.js` | page view, once tracking is allowed | a workspace with a live smart rule or the AI nudge | 11,900 → 11,965 (+65) | the same | no budget |
| `presentation-registry.js` | first open | everyone who opens | 431, same | 415, same | no budget |
| `runtime.css` | first open | everyone who opens | 1,388 → 1,813 (+425) | the same | no budget |
| `runtime-ext.js` | first open | t1, t2, t1-intl, t2-intl | 7,580 → 7,575 (−5) | the same | 8,000 |
| `runtime-call.js` | first open, after the runtime | everyone who opens | 5,218 → 5,298 (+80) | the same | no budget |
| `runtime-rt-resolver.js` | first open, with the connection | everyone who opens | 210, same | the same | no budget |
| `runtime-rt-centrifugo.js` | first open, once the server names this driver | the platform realtime of both brands | 3,412, same | the same | no budget |
| `runtime-rt-supabase.js` | first open, once the server names this driver | not in use on either brand | 2,346, same | the same | no budget |
| `runtime-chat.js` | the first history, message or poll | who has a conversation or starts one | 3,091 → 3,168 (+77) | the same | no budget |
| `runtime-kb.js` | the help center's first list (home, or Help) | a widget with the help center on | 851 → 882 (+31) | the same | no budget |
| `runtime-late.js` | after the first paint: at once in the chat, else when the browser is idle | t1, t2, t1-intl, t2-intl | 9,754 → 10,968 (+1,214) | the same | 12,000 |
| `presentation-t1-x.js` | with `runtime-late.js` | t1, t1-intl | 6,395 → 6,924 (+529) | the same | 12,000 |
| `presentation-t2-x.js` | with `runtime-late.js` | t2, t2-intl | 6,405 → 6,958 (+553) | the same | 12,000 |
| `runtime-emoji.js` | the first search among the emoji | t1, t2, t1-intl, t2-intl | 3,800, same | the same | 4,000 |
| `runtime-home.js` | home drawn in an open panel | a workspace with home cards | new: 1,023 | the same | 2,000 |
| `runtime-home.css` | with `runtime-home.js` | a workspace with home cards | new: 811 | the same | 1,500 |
| `runtime-lang.js` | home drawn in an open panel | a visitor with two or more languages to choose from | new: 1,389 | the same | 2,000 |
| `runtime-lang.css` | with `runtime-lang.js` | the same | new: 760 | the same | 1,200 |
| `runtime-queue.js` | a thread that says "you are in the queue" | default and intl, with "Place in the queue" on | new: 638 | the same | 1,500 |
| `runtime-form.js` | a form is about to be asked (pre-chat, leave a message, in the thread, in a flow) | a workspace with a form | new: 5,020 | the same | 7,000 |
| `runtime-form.css` | with `runtime-form.js` | the same | new: 1,161 | the same | 2,000 |
| `runtime-flow.js` | a visitor starts a guided flow, or comes back to one | a workspace with a live flow | new: 2,244 | the same | 7,000 |
| `runtime-flow.css` | with `runtime-flow.js` | the same | new: 833 | the same | 2,000 |
| `runtime-shop.js` | a message with a product or a coupon is in view, and what it names was read | a workspace with shopping on | new: 5,536 | the same | 9,000 |
| `runtime-shop.css` | with `runtime-shop.js` | the same | new: 1,176 | the same | 2,000 |
| `runtime-ticket.js` | the visitor opens the ticket form or "My tickets", or a ticket's thread | a workspace with tickets on | new: 3,684 | the same | 7,000 |
| `runtime-ticket.css` | with `runtime-ticket.js` | the same | new: 1,115 | the same | 2,000 |
| `runtime-menu.js` | the panel opens, after the first open's own files | a workspace with a chat tool on, or (default and intl) with tickets on | new: 5,060 | the same | 6,000 |
| `runtime-menu.css` | with `runtime-menu.js` | the same | new: 1,751 | the same | 1,800 |
| `runtime-window.js` | the panel opens, or a reply or a call to tell the visitor's other tabs of | a workspace with the separate window on | new: 3,387 | the same | 5,000 |
| `runtime-print.js` | the visitor asks to print their chat | a workspace with the printout on | new: 1,931 | the same | 4,200 |
| `runtime-print.css` | the printed document itself | the same | new: 572 | the same | 800 |
| `runtime-calls.js` | the panel opens, after the first open's own files | a workspace with calls from the chat on | new: 2,274 | the same | 2,500 |
| `runtime-calls.css` | with `runtime-calls.js` | the same | new: 600 | the same | 850 |
| `runtime-share.js` | an operator's call invitation is in the thread (call widget: a call of its own begins) | a workspace with screen sharing on, both widgets | new: 4,836 | the same | 5,000 |
| `runtime-share.css` | with `runtime-share.js` | the same | new: 1,395 | the same | 1,400 |
| `runtime-part-forms.js` | first open, with the first files | a workspace with a form, or with tickets on | new: 4,379 | the same | 5,000 |
| `runtime-part-flows.js` | first open, with the first files | a workspace with a live flow | new: 4,127 | the same | 4,700 |
| `runtime-part-tickets.js` | first open, with the first files | a workspace with tickets on | new: 4,026 | the same | 4,600 |
| `runtime-part-shop.js` | first open, with the first files | a workspace with shopping on | new: 2,816 | the same | 3,300 |
| `runtime-part-controls.js` | first open, with the first files | a workspace with a chat tool, a look of the rating or tickets on; t1 and t2 (and `-intl`) with calls or screen sharing on too | new: 3,144 | the same | 3,700 |
| `runtime-part-lang.js` | first open, with the first files | a visitor with two or more languages to choose from | new: 3,370 | the same | 3,900 |
| `runtime-part-home.js` | first open, with the first files | a workspace with home cards | new: 1,391 | the same | 1,800 |
| `runtime-part-calls.js` | first open, with the first files | a workspace with calls from the chat or screen sharing on | new: 2,433 | the same | 2,900 |
| `vendor/livekit-client…js` | the visitor joins a call | who joins one | 132,815, same | the same | no budget |

<!-- /payload:modules -->

### 2.6 Languages

A page in one language downloads one runtime, with that language inside. A visitor who picks another one in the open widget
downloads the language alone, and a new `/config` in it.

<!-- payload:languages -->

| Language | Chat: the runtime in it (first open), WebYar | RESPOK | Chat: the language alone (a switch in the page) | Call widget: the language alone |
| --- | --- | --- | --- | --- |
| English (`en`) | 66,791 → 77,555 (+10,764) | 66,791 → 77,555 (+10,764) | new: 4,014 | 2,746 → 2,738 (−8) |
| Persian (`fa`) | 68,002 → 78,916 (+10,914) | 68,002 → 78,916 (+10,914) | new: 5,001 | 3,470 → 3,463 (−7) |
| Turkish (`tr`) | 67,336 → 78,078 (+10,742) | 67,336 → 78,078 (+10,742) | new: 4,395 | 3,109 → 3,099 (−10) |
| Arabic (`ar`) | new: 80,522 | new: 80,522 | new: 6,817 | new: 3,399 |
| German (`de`) | new: 80,003 | new: 80,003 | new: 6,436 | new: 3,232 |
| French (`fr`) | new: 80,051 | new: 80,051 | new: 6,469 | new: 3,175 |
| Spanish (`es`) | new: 79,875 | new: 79,875 | new: 6,284 | new: 3,099 |
| Italian (`it`) | new: 79,688 | new: 79,688 | new: 6,125 | new: 3,043 |
| Portuguese (Brazil) (`pt-BR`) | new: 79,730 | new: 79,730 | new: 6,167 | new: 3,070 |
| Dutch (`nl`) | new: 79,709 | new: 79,709 | new: 6,159 | new: 3,074 |
| Russian (`ru`) | new: 80,978 | new: 80,978 | new: 7,269 | new: 3,661 |
| Ukrainian (`uk`) | new: 80,956 | new: 80,956 | new: 7,236 | new: 3,701 |
| Polish (`pl`) | new: 80,028 | new: 80,028 | new: 6,404 | new: 3,222 |
| Hindi (`hi`) | new: 80,834 | new: 80,834 | new: 7,129 | new: 3,580 |
| Chinese (Simplified) (`zh-Hans`) | new: 80,264 | new: 80,264 | new: 6,376 | new: 3,222 |
| Japanese (`ja`) | new: 80,557 | new: 80,557 | new: 6,715 | new: 3,523 |
| Korean (`ko`) | new: 80,317 | new: 80,317 | new: 6,511 | new: 3,357 |
| Hebrew (`he`) | new: 80,046 | new: 80,046 | new: 6,360 | new: 3,173 |
| Indonesian (`id`) | new: 79,504 | new: 79,504 | new: 5,960 | new: 2,894 |
| Urdu (`ur`) | new: 80,521 | new: 80,521 | new: 6,821 | new: 3,431 |

<!-- /payload:languages -->

### 2.7 Fonts of the first paint

Bytes of the woff2 files that the template asks for before it shows itself (the gate's measure). Nothing changed.

<!-- payload:fonts -->

| Brand | Template | Persian (at most 120,000) | English (at most 50,000) | Turkish |
| --- | --- | --- | --- | --- |
| WebYar | `default` | 88,264, same in 3 files | 20,908, same in 1 file | 20,908, same in 1 file |
| WebYar | `t1` | 88,264, same in 3 files | 20,908, same in 1 file | 20,908, same in 1 file |
| WebYar | `t2` | 88,264, same in 3 files | 20,908, same in 1 file | 20,908, same in 1 file |
| RESPOK | `intl` | 109,172, same in 4 files | 20,908, same in 1 file | 20,908, same in 1 file |
| RESPOK | `t1-intl` | 88,264, same in 3 files | 18,540, same in 1 file | 20,852, same in 2 files |
| RESPOK | `t2-intl` | 88,264, same in 3 files | 18,540, same in 1 file | 20,852, same in 2 files |

<!-- /payload:fonts -->

**Found on the way, and older than this work.** In `t1-intl` and `t2-intl`, in a left-to-right language, the browser also
downloads `fonts/iransans-400.woff2` (31,564 bytes) on the first open, before and after alike, although no letter is drawn in
it. The gate does not see it: it counts what the template asks for, and here the browser asks. Chromium loads the first face
named for the frame around the panel and the launcher, and that is the Persian one (`--gs-presentation-font` in
`presentation-default-fonts.css`; the `.shell` rule of `presentation-t2-intl.css`). In a test copy that names the Latin face
first, the Persian file was not asked for. `intl` names the Latin face first and does not have the problem. Left as it is,
because this step only measures.

### 2.8 The answer of `/api/widget/config`

Bytes as JSON / gzipped, for the workspace of `src/test/widget/configBaseline.test.ts`, through the server's own builder.
"Everything on": four home cards with a flow to start from one, four topics with a booking link, the queue place, t1's topics
on its home, a measured reply time, three forms, two live flows, all twenty languages, the three parts of the shop,
tickets, the chat tools with the rating as numbers, and the call center's calls and screen sharing.

<!-- payload:config -->

| Brand | Template | Before | After, new options off | After, everything on | Everything on, in the language that makes it largest |
| --- | --- | --- | --- | --- | --- |
| WebYar | `default` | 3,883 / 1,600 | 3,883 / 1,599, the same text | 23,190 / 6,896 | 24,472 / 7,584 (`uk`) |
| WebYar | `t1` | 4,219 / 1,709 | 4,219 / 1,709, the same text | 23,431 / 6,972 | 24,713 / 7,658 (`uk`) |
| WebYar | `t2` | 4,180 / 1,689 | 4,180 / 1,692, the same text | 23,392 / 6,959 | 24,674 / 7,645 (`uk`) |
| RESPOK | `intl` | 3,939 / 1,531 | 3,939 / 1,530, the same text | 18,518 / 6,081 | 24,371 / 7,439 (`uk`) |
| RESPOK | `t1-intl` | 4,315 / 1,650 | 4,315 / 1,652, the same text | 18,798 / 6,164 | 24,651 / 7,523 (`uk`) |
| RESPOK | `t2-intl` | 4,276 / 1,633 | 4,276 / 1,634, the same text | 18,759 / 6,152 | 24,612 / 7,508 (`uk`) |

<!-- /payload:config -->

What each part adds on its own, bytes as JSON / gzipped. An option brings the names of Core's parts it needs. Tickets bring the words of their form, and in a template without a menu the
menu's too:

<!-- payload:config-parts -->

| What is turned on | Plan keys | WebYar, `default` | RESPOK, `intl` |
| --- | --- | --- | --- |
| Home cards (four) | `widget_home_cards` | +1,004 / +429 | +867 / +321 |
| Quick topics (four) with a booking link | `widget_quick_topics`, `widget_booking_page` | +234 / +109 | +211 / +83 |
| Search in the help list | `widget_help_search` | +18 / +10 | +18 / +8 |
| Measured reply time | `widget_reply_estimate` | +30 / +15 | +30 / +17 |
| Place in the queue | `widget_queue_place` | +83 / +25 | +84 / +23 |
| Forms (pre-chat, leave a message, one for the chat) | `advanced_forms` | +3,322 / +1,235 | +2,504 / +952 |
| Guided flows (two live) | `visitor_flows` | +1,228 / +521 | +903 / +396 |
| Product cards, cart and coupons | `widget_product_cards`, `widget_cart`, `widget_coupons` | +2,497 / +1,016 | +1,794 / +740 |
| Tickets | `widget_tickets` | +7,272 / +2,389 | +5,226 / +1,919 |
| Chat tools: menu, End chat, printout | `widget_chat_menu`, `widget_end_chat`, `widget_chat_export` | +2,779 / +1,040 | +2,003 / +794 |
| Chat tools: separate window | `widget_chat_window` | +2,709 / +1,027 | +1,932 / +783 |
| The rating as numbers | `widget_rating_styles` | +2,662 / +1,022 | +1,884 / +777 |
| Voice call, video call and callback from the chat | `widget_call_actions` | +2,081 / +757 | +1,397 / +559 |
| Screen sharing in a call | `call_screen_share` | +2,081 / +760 | +1,397 / +560 |
| Visitor languages (all 20 offered) | `widget_visitor_languages` | +1,247 / +472 | +1,249 / +497 |
| nothing in this answer | `content_translation` | 0 | 0 |
| nothing in this answer | `ai_message_translation` | 0 | 0 |
| nothing in this answer | `ai_multilingual_answers` | 0 | 0 |
| nothing in this answer | `visitor_mail_languages` | 0 | 0 |
| nothing in this answer | `widget_transcript_email` | 0 | 0 |
| nothing in this answer | `widget_rating_reminder` | 0 | 0 |

<!-- /payload:config-parts -->

### 2.9 The call widget

<!-- payload:call -->

| Brand | Asked for | File | Bytes | At most |
| --- | --- | --- | --- | --- |
| WebYar | page load | The loader `l.js` | 2,568 → 2,586 (+18) | 2,600 |
| WebYar | page load | Registry | 337, same |  |
| WebYar | page load | Engine, with one language (`runtime-i18n-fa.js`, the largest built-in) | 16,630 → 16,597 (−33) | 21,100 |
| WebYar | page load | Launcher (core presentation) | 9,798 → 10,316 (+518) | 10,500 |
| WebYar | page load | `runtime.css` | 4,795 → 4,804 (+9) | 4,900 |
| WebYar | page load | Skin | 322 → 383 (+61) | 2,200 |
| WebYar | page load | Fonts sheet (the chat widget's) | 1,163 → 1,205 (+42) |  |
| WebYar | **page load** | **sum, `default`** | **35,613 → 36,228 (+615)** | 42,200 |
| WebYar | first intent | Panel script | 17,825 → 17,785 (−40) | 18,500 |
| WebYar | first intent | Panel stylesheet | 10,390 → 10,507 (+117) | 10,800 |
| WebYar | **first intent** | **sum, `default`** | **28,215 → 28,292 (+77)** | 29,300 |
| RESPOK | page load | The loader `l.js` | 2,568 → 2,590 (+22) | 2,600 |
| RESPOK | page load | Registry | 337, same |  |
| RESPOK | page load | Engine, with one language (`runtime-i18n-fa.js`, the largest built-in) | 16,533 → 16,489 (−44) | 21,100 |
| RESPOK | page load | Launcher (core presentation) | 9,798 → 10,316 (+518) | 10,500 |
| RESPOK | page load | `runtime.css` | 4,795 → 4,804 (+9) | 4,900 |
| RESPOK | page load | Skin | 1,884 → 1,946 (+62) | 2,200 |
| RESPOK | page load | Fonts sheet (the chat widget's) | 1,163 → 1,205 (+42) |  |
| RESPOK | **page load** | **sum, `intl`** | **37,078 → 37,687 (+609)** | 42,200 |
| RESPOK | first intent | Panel script | 18,248 → 18,212 (−36) | 18,500 |
| RESPOK | first intent | Panel stylesheet | 10,390 → 10,507 (+117) | 10,800 |
| RESPOK | **first intent** | **sum, `intl`** | **28,638 → 28,719 (+81)** | 29,300 |

<!-- /payload:call -->

"First intent" is the pointer, the focus or a tap on the launcher. A touch screen gives none before the tap, so there the two
files come once the page is idle.

<!-- payload:call-other -->

| File | Asked for | WebYar | RESPOK | At most |
| --- | --- | --- | --- | --- |
| `runtime-i18n-content.js` | with the page, only where the workspace's call texts are published in another language | new: 429 | new: 429 | 1,000 |
| `runtime-share.js`, `runtime-share.css` (the chat widget's files) | a call of its own begins or comes back after a reload, only where calls may show a screen | new: 6,231 | new: 6,231 | 5,000 + 1,400 |
| `vendor/livekit-client…js` (the chat widget's file) | the visitor starts a call | 132,815, same | 132,815, same | no budget |

<!-- /payload:call-other -->

### 2.10 The size limits

<!-- payload:budgets -->

24 budgets before, 57 after. None of the old ones changed.
New, one for the core runtime (chat.core) and the rest for new files: `chat.home` 2,000, `chat.homeCss` 1,500, `chat.queue` 1,500, `chat.lang` 2,000, `chat.langCss` 1,200, `chat.form` 7,000, `chat.formCss` 2,000, `chat.flow` 7,000, `chat.flowCss` 2,000, `chat.shop` 9,000, `chat.shopCss` 2,000, `chat.ticket` 7,000, `chat.ticketCss` 2,000, `chat.menu` 6,000, `chat.menuCss` 1,800, `chat.window` 5,000, `chat.print` 4,200, `chat.printCss` 800, `chat.core` 81,900, `chat.partForms` 5,000, `chat.partFlows` 4,700, `chat.partTickets` 4,600, `chat.partShop` 3,300, `chat.partControls` 3,700, `chat.partLang` 3,900, `chat.partHome` 1,800, `chat.partCalls` 2,900, `chat.languagePack` 9,000, `chat.calls` 2,500, `chat.callsCss` 850, `chat.share` 5,000, `chat.shareCss` 1,400, `call.content` 1,000.

<!-- /payload:budgets -->

Least room left: the shared screen's sheet 5 bytes, `l.js` 10 (RESPOK; 14 on WebYar), the chat menu's sheet 49, the call widget's
engine file 57 (WebYar), the t2 renderer 81 (WebYar), the call widget's `runtime.css` 96. The core runtime has 922.
`node scripts/widget-budget-report.mjs` lists all of them.

### 2.11 Checked in a browser

`moments.mjs`, beside `payload.mjs`, opens each of the six chat templates in Chromium, with the API answered by the script, and
compares the files asked for at each step with the lists behind the tables above:

- **three times through every step**: before; after with the new options off; after with everything on. The steps: page view, open,
  Help, a new conversation with a form, a guided flow, a thread with a product and a queue line, the chat menu, the chat printed, a
  window of its own, "My tickets", the call center's calls in the chat, an operator's call in the thread, the visitor joining it,
  another language;
- **once for each of fifteen options alone**: the page view and the open, against the table "one option at a time".

All of it agreed, in the six templates and the ninety first opens with one option. With the new options off, each template asked for the
same files as before at every step; with them on, Core's parts came with the first files. The run began on the tree just before
`bc172601` and went on over it; `default` and `t1` were then run again on `84a7239d`, with the same result.

## 3. Capabilities

### 3.1 How to read the tables

- **No capability has a feature flag.** Its plan key is the platform's only switch, off on every plan (Super Admin → Plans →
  the plan → New widget and chat features; not the two e-mails of P6, which it does not list). "Flag or own switch" is what somebody has to turn on as well.
- **Panel path**: the names of the English panel; §6 has the Persian ones.
- **State**, one or more of:
  - *built locally*: in this tree, checked by unit tests and, where it writes data, on a real PostgreSQL;
  - *mocked*: a real browser with the shipped files, and the other side played by the test;
  - *end to end*: a real browser, the shipped widget and panel, the real server and a real PostgreSQL built from the
    migrations. The visitor's own site is always the test's; any other stand-in is named;
  - *off by policy*, *blocked*, *not attempted*.
- **Off is off**: `src/test/plans/visitorWidgetPlanKeys.test.ts` takes the twenty-six keys away one at a time, in both editions, and asks the
  server for the setting, the widget's answer or the save each one guards. Six more refusals, each on a plan with every other key, are in
  `widgetFormsRoutes.pg` (a form in the chat, a new submission), `widgetFlowsRoutes.pg` (a form inside a flow), `kbContentTranslation.pg` (a translated
  help article) and `src/test/callWidget/callVisitorLanguages.test.ts` (the call center's languages, shown and saved).
  `e2e/planSwitchesFullStack.spec.ts` turns home cards, topics, languages, flows, the chat tools, the shop, tickets, calls and screen
  sharing on and off in the real plan editor of both brands and looks at the widget and the workspace's page; what was saved stays,
  and with no plan on sale that has them nothing is offered.
- Test files without a folder are in `src/test/widget/`; `*.pg` files are in `src/test/integration/`.

### 3.2 Home, waiting and help (P1, P2C)

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Home cards: an article, a picture, a video, a contact card | yes | yes | all six | none: the list is empty until somebody fills it | `widget_home_cards` | Widget → Appearance → Home screen cards | An article opens in the widget; the contact card starts a chat, or takes a message outside the hours; seeing cards sends nothing; an article taken back is gone at the next visit; without the key nothing shows and the list is kept. `e2e/widgetFirstImpression.spec.ts`, `homeCardsCore`, `widgetHomeCardsRoute`, `homeImageRoute` | 4 cards, a picture of up to 2 MB; two saves at the same moment are put in order inside one server process only | end to end |
| Quick topics: plain, open a page, ask the AI, start a flow | yes | yes | all six; `t1` and `t2` had plain topics before. On the home of `t1` and `t1-intl` only when the workspace asks for it | none: empty until filled | `widget_quick_topics` | Widget → Appearance → the template card → Quick topics; Topics on the home screen | One press is one message; with the contact form on, its words wait in the composer; a topic with a page opens it and sends nothing; saved topics never appear on t1's home by themselves. `e2e/widgetFirstImpression.spec.ts`, `topicsCore` | 4 topics; "Fill with examples" is for the platform's own workspace | end to end |
| "Book a time" button | yes | yes | all six | the address: empty until filled | `widget_booking_page`, with `widget_quick_topics` | Widget → Appearance → the template card → Booking link; the brand's own: Super Admin → Widget Settings → Widget templates → Booking link | Opens the workspace's page; without one, it sends one message to the department it names; the brand's address never reaches a customer's widget. `e2e/widgetFirstImpression.spec.ts`, `e2e/widgetLanguagesFullStack.spec.ts`, `bookingCore`, `bookingConfig` | without an address it asks for a callback only where calls from the chat are on (§3.6) | end to end |
| Search in the help list | yes | yes | `default`, `intl`; the other four had it | none | `widget_help_search` | none: it shows above more than 6 articles | "No answer" and "it failed" are told apart; the words and the focus stay: `helpStates`. In Chromium, in twenty languages at five widths: there with seven articles and not with three, one result, none, and a failure each say so, no word cut off, no file asked for: `help-search.mts` (§8) | no browser test of the suite draws it (their help has three articles), and it was not opened against the real server | mocked |
| Measured reply time | yes | yes | all six | "Show the reply time measured from your own chats", off | `widget_reply_estimate` | Widget → Appearance | The minutes said are the ones the database gives; with too little history no time is said, only whether the team is there. `e2e/widgetFirstImpression.spec.ts`, `widgetReplyEstimate460.pg` | from 20 conversations in 28 days | end to end |
| Place in the queue | yes | yes | `default`, `intl`, `t2`, `t2-intl`; `t1` and `t1-intl` always said it | "Place in the queue", off | `widget_queue_place` | Widget → Appearance → the template card | The server's own place in every template; it stops when an operator joins; a hidden page asks nothing. `e2e/widgetFirstImpression.spec.ts`, `queuePlaceCore`, `queuePlace` | refreshed every 30 seconds | end to end |
| Corrections for everyone: help that failed or is empty says so, no reply speed nobody measured (the Telegram bot's lines too), "online" checked every minute, Turkish lines, keyboard and screen reader repairs | yes | yes | all six; both call widgets | none | none, on purpose (`PLAN_SWITCHES.md` §2) | none | `e2e/widgetHonestAnswers.spec.ts`, `helpStates`, `availabilityUnreadConfig`, `noUnmeasuredPromise` | what an AI model writes is not checked for promises | end to end for the reply line and "online", mocked for the rest |

### 3.3 Languages (P2A, P2B, P2D, P2E)

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| The widget in twenty visitor languages, with a selector | Persian only until the Super Admin publishes more | English and Turkish until then | all six; both call widgets | each language Off, Preview or Published by the Super Admin (all off); for the call widget also in the platform's own list; the workspace may take fewer | `widget_visitor_languages` | Super Admin → Widget Settings → Widget templates → Visitor languages; for the call widget also Super Admin → Call Center → Languages; Widget → Appearance → Widget language; Call Center → Settings → Languages | A change of language keeps the draft, a message on its way and a file being sent, each once; a language in preview changes no public answer; taken back, the next page speaks as before; no word cut off at five widths. `e2e/widgetLanguagesFullStack.spec.ts`, `e2e/widgetLanguages.spec.ts`, `e2e/callWidgetLanguages.spec.ts`, `widgetVisitorLanguages461.pg` | 17 packs are machine-written and unread by a native speaker; no Traditional Chinese | chat: end to end; call widget: mocked |
| Two-way translation of a chat | yes | yes | all six | per conversation, by the operator, off | `ai_message_translation`, with AI Assistant | Inbox → a website conversation → Translate → Turn on | Each side reads its own language, and the operator sees both texts of a message, their own language first and the other under it (one at a time for who chooses so); a reply is seen before it goes; a correction asks no model again; when no model answers, or the credit is used up, only the operator's own click sends the original; one bill each. `e2e/messageTranslationFullStack.spec.ts`, `translationBilling.pg`, `sendTranslated.pg` | website conversations only; not in the iPhone and Android apps | end to end, the AI a stand-in |
| The workspace's own texts and articles in several languages | yes | yes | all six; both call widgets | none: visitors read a translation once it is published | `content_translation`; with `widget_visitor_languages` for more than the region's languages; AI Translate needs AI Assistant | Widget → Translations; Knowledge Base → an article → Translations | By hand and with AI Translate, which first says how much it will ask and then waits for the press; drafts stay inside until reviewed; after a change only what changed is asked and charged; without the key the originals are back and everything is kept. `e2e/contentTranslationFullStack.spec.ts`, `e2e/widgetContentLanguages.spec.ts`, `contentTranslation*.pg`; the call widget's: `e2e/callWidgetBehaviour.spec.ts` | the help center's own web pages stay in the original; after a change of the original's words the published translation goes on, marked for the owner, and after a change of a number, price, date, link or code in it visitors read the original until the translation is published again (`P2D.md` §5.1) | chat: end to end, the AI a stand-in; call widget: mocked |
| The AI answers in the visitor's language | yes | yes | all six | "Languages the assistant answers in", off | `ai_multilingual_answers`, with AI Assistant; languages Published | AI Agent → Personality & behavior → Languages the assistant answers in | A German question answered from an article in the workspace's language, price and link exact; greeting, answer and hand-over in Arabic or German in each of the six; asking for a person works even when the reading of the message fails. `e2e/multilingualAnswersFullStack.spec.ts`, `multilingualAi461e.pg`, `understandingBilling.pg`, `src/test/ai-agent/multilingual/` | how well a real model writes and finds across languages is not known | end to end, the AI a stand-in |
| The reply e-mail in the visitor's language | yes | yes | an e-mail | "Mail visitors in their widget's language", per brand, off | `visitor_mail_languages`; languages Published | Super Admin → Widget Settings → Widget templates → Visitor languages; the texts: Super Admin → Branding → Email templates | Queued, sent, tried again and unsubscribed from in one language, with nothing the visitor typed. `visitorMailLanguage461e.pg`; the switch and the texts in a browser: `e2e/multilingualAnswersFullStack.spec.ts` | no mail has left this machine; machine-written texts | built locally, the mail provider a stand-in |

### 3.4 Forms and guided flows (P3)

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| The workspace's own forms: before a chat, in a left message, inside a chat | yes | yes | all six | none: a form is asked once it is saved and on | `advanced_forms` | Widget → Pre-chat → Your own forms; Inbox → Send a form; the answers: Form answers, beside the chat and on the contact's page | Built and filled in by the keyboard alone; every kind of field, Persian dates included; a cut upload and a lost answer end in one submission; without the key the widget asks for no file of it. `e2e/formsFullStack.spec.ts`, `widgetFormsRoutes.pg`, `widgetForms462.pg`, `src/test/widget/forms/` | 15 fields, 20 options, 20 forms for the chat; a pre-chat form cannot ask for a file; the phone apps show a form's text and cannot send one; answers are kept until the retention row is turned on | end to end |
| Guided flows: choices, cards, forms, departments, the AI, a ticket, a person | yes | yes | all six | none: a flow runs once it is published and something starts it | `visitor_flows`; `advanced_forms` for a form step, AI Assistant for an AI step | Widget → Guided flows; what starts one: Quick topics, the contact card, Smart actions → Start a guided flow, a question of Knowledge Base → Q&A | Returns to a person, technical support to a left message; browsing writes nothing; two taps, a lost answer and a second tab are one move; published anew while somebody is inside, they finish what they began; another visitor's run is refused. `e2e/flowsFullStack.spec.ts`, `widgetFlowsRoutes.pg`, `widgetFlows462b.pg`, `flowModule` | 20 flows of 60 steps; an AI step was not run with an answering AI in a browser | end to end |
| A consent question in the widget | withdrawn | withdrawn | none | – | – | – | – | withdrawn by the owner on 2026-12-26 (`OWNER_DECISIONS.md`, 12); nothing of it is in the tree | not attempted |

### 3.5 Shopping in the chat (P4)

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Product cards | yes; run with WooCommerce | yes; run with OpenCart | all six | "Product cards", off | `widget_product_cards`, with `commerce`, `commerce_catalog` and AI Assistant | Widget → Shopping → Shopping in the chat → Product cards | A price that changed is read and confirmed again; sold out says so; a price the owner hides leaves the server nowhere; another visitor reads nothing of it. `e2e/shopFullStack.spec.ts`, `widgetShopRoutes.pg`, `shopConfig` | WooCommerce cards show no price until plugin 1.3.0 is published, which Widget → Shopping and the store's guide say; in a store of several languages the name is in the visitor's: OpenCart today, WooCommerce from 1.3.0 with a multilingual plugin that answers WPML's hook (tried with a stand-in of it only) | end to end, the store and the AI stand-ins |
| Add to cart, in the store's own cart | yes | yes | all six | "Add to cart", off; and the store plugin's own setting, off | `widget_cart`, with `widget_product_cards` | Widget → Shopping → Shopping in the chat → Add to cart; the plugin's settings page in the store | In real WooCommerce 9.4.0 and OpenCart 4.1.0.4, 4.1.0.0 and 3.0.5.1: two clicks are one line, a lost answer and a page left in the middle never add twice, and the store's own page shows it. `e2e/shopRealStore.spec.ts`, `e2e/shopFullStack.spec.ts`, both plugins' `tests/integration/run.sh` | no run had the store, our server and the AI real at the same time; the real-store runs are by hand; both plugins' own suites, with a cart kept in memory, run in CI (`store-plugins.yml`, not yet run on GitHub) | end to end in parts; **blocked** in production until WooCommerce 1.3.0 and OpenCart 1.2.0 are signed and published |
| Discount codes | yes | yes | all six | "Discount codes", off; each code has a switch of its own | `widget_coupons`; AI Assistant for the AI's part | Widget → Shopping → Your discount codes; Inbox → Send a discount code | The AI answers a discount question with the real code, and one the model makes up is not said; a code that ended is not shown any more; where the browser refuses the copy it can be selected. `e2e/shopFullStack.spec.ts`, `widgetShop463.pg`, `src/test/widget/shop/` | 50 codes; what stops the AI from inventing one is a list of words | end to end, the AI a stand-in |

### 3.6 Tickets (P5), and what a visitor can do with their chat (P6)

Every row here is set in Widget → Tickets or in Widget → Chat tools.

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A ticket with a subject and a reference, from the chat, home, the visitor's list, a guided flow or while the team is away | yes | yes | all six | "How visitors open a ticket": Off (the default), Beside the chat, or Tickets first while the team is away | `widget_tickets`, with the chat module; `visitor_flows` for the flow step | Widget → Tickets | A lost answer, a page loaded in the middle and two tabs end in one ticket; a chat becomes the ticket where it stands; resolved, it opens again by a reply; closed, it offers a follow-up; no row of the platform's support, no call to WHMCS and no mail comes of it. `e2e/ticketsFullStack.spec.ts`, `visitorTickets464.pg`, `visitorTicketRoutes.pg`, `tickets/`, `ticketsConfig` | one open ticket per visitor and one file per form; it counts as one conversation, none when a chat becomes it; the AI does not answer it; no mail to the team or to the visitor; it closes for quiet as every chat does; the phone apps show it as an ordinary chat | end to end |
| "My tickets" in the widget | yes | yes | all six | the same | the same | the same | The visitor reads the state and answers in the ticket's own thread; not another visitor's by its reference, its conversation or the same address, here or at another customer. The same files | the visitor is known by the widget's own session, so another browser does not list it; that the list follows at once over the realtime connection was not seen (the test stack has none, the widget asks) | end to end |
| The chat menu | yes | yes | `default`, `intl`; `t1` and `t2` and their `-intl` have one of their own, and the key adds the language to it | "Chat menu", off | `widget_chat_menu`; `widget_visitor_languages` for the language | Widget → Chat tools | By the keyboard, and on a phone; what the plan or the workspace turns off is not in it. `e2e/chatControlsFullStack.spec.ts`, `e2e/widgetChatMenu.spec.ts`, `controls/` | – | end to end |
| The chat in a separate window | yes | yes | all six | "Chat in a separate window", off | `widget_chat_window` | Widget → Chat tools | The same visitor's same chat with what was typed in it; refused by the browser, it is said and the chat stays; a strict content policy; a reload; one ring for one message in however many tabs. `e2e/chatControlsFullStack.spec.ts`, `e2e/widgetChatWindow.spec.ts`, `e2e/webkitChatWindow.spec.ts` (WebKitGTK) | not on phones; not while a call is live; a file or a voice note waiting in the composer cannot go along | end to end |
| "End chat", by the visitor | yes | yes | all six | "“End chat” button", off | `widget_end_chat` | Widget → Chat tools | A question first; two tabs end it once; closing, minimising, Escape and a reload end nothing; an answer after the end brings the chat back; the team reads who ended it. `e2e/chatControlsFullStack.spec.ts`, `chatControls465.pg`, `chatControlsRoutes.pg` | refused during a call | end to end |
| The conversation printed, or saved as PDF | yes | yes | all six | "Print or save as PDF", off | `widget_chat_export` | Widget → Chat tools | Every message the visitor reads, over several pages, as text that can be selected; no note of the team, id or address in it. `e2e/chatControlsFullStack.spec.ts`, `e2e/widgetChatPrint.spec.ts` | through the browser's own print window, which makes the PDF; the newest 500 messages; pictures and files by name | end to end |
| The rating as stars, faces or numbers | yes | yes | all six | "Look of the rating": Your template's own until another is chosen | `widget_rating_styles` | Widget → Chat tools | Each look in each template, rated once from two tabs. `e2e/chatControlsFullStack.spec.ts`, `controlsConfig` | the same 1 to 5 is stored whatever the look | end to end |
| The conversation by e-mail | off | off | all six | the platform's visitor mail, then the workspace's switch | `widget_transcript_email`, not in the plan editor | none: the switch is not shown | With the platform's switch turned on inside the tests only: `visitorTranscriptMail` | `VISITOR_EMAIL_FEATURES_ENABLED` in `shared/visitorEmail.ts` is false and stays so until the owner says otherwise | built locally; off by policy |
| One reminder to rate, by e-mail a day later | off | off | an e-mail | as above | `widget_rating_reminder`, with AI Assistant; not in the plan editor | none: the switch is not shown | The same way: `ratingReminder.pg` | the same; only a chat the AI solved | built locally; off by policy |

**Calls from the chat, and a screen shown in a call (P7).** All four are set in Widget → Behavior → Calls and screen sharing; the same card
stands in Call Center → Settings.

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A voice or video call from the chat | yes | yes | all six | "Calls from the chat", off | `widget_call_actions`, with the call center | Widget → Behavior → Calls and screen sharing | The call is the call center's own, asked for by its widget on the same page: its server decides the plan, the hours, the owner's switch and the site. One call for all of the visitor's tabs; "Back to the call" while one runs; no call widget on the page, or one that may not run there, and nothing is offered. `e2e/callActionsFullStack.spec.ts`, `e2e/widgetCalls.spec.ts`, `src/test/widget/calls/`, `callsConfig` | only on a page that has the call widget of the same workspace; one call at a time in both widgets | end to end |
| A callback request from the chat | yes | yes | all six | the same | the same | the same | With nobody to answer, or after a missed call, the chat says so and opens the call center's own form, whose times name their zone; a topic "Book a time" without an address asks for a callback. The same files | as above; only while the call center itself takes callbacks | end to end |
| The visitor shows their screen | yes | yes | all six, and both call widgets | "Screen sharing in calls", off; and the platform's own: Super Admin → Call Center → Features → Screen share, off | `call_screen_share`, with Voice & Video | the same card | Only after the visitor's own click, also when the operator asked; said over the page with one click to stop; ends with the browser's own button, a lost connection, a transfer, another tab or a recording, and never comes back by itself; no token carries the right without a claim. `e2e/callActionsFullStack.spec.ts` with a real LiveKit 1.8.4 (`LIVEKIT_REAL=1`, by hand), `e2e/screenShareRoom.spec.ts` (a made-up room, in CI), `e2e/callWidgetShare.spec.ts`, `src/test/widget/share/`, `src/test/calls/screenShare*`, `screenShareRace.pg`, `callScreenShare466.pg` | not from a phone's browser; not while the call is recorded; not while an operator is on a phone or desktop app, which is said; no sound of the computer; up to 1.5 Mbit/s for each who watches | end to end; in the real room the screen, camera and microphone were Chromium's test pictures and no recorder ran |
| The operator shows their screen | yes | yes | all six, and both call widgets | the same three | the same | the same card; in a call: Share your screen | One screen at a time; the visitor sees it whole, at both sizes of the call, on a phone too; taken out of the team or handed over, their screen ends. The same files, and `operatorScreenShare*` | from the web panel only; never in a colleague call | the same |

### 3.7 Not looked at by anyone

- A real AI model: every translation and every answer in the tests comes from a stand-in (`e2e/harness/fakeAiRuntime.ts`).
- Safari, an iPhone, an Android phone. `e2e/webkitWidgets.spec.ts` runs WebKitGTK on a desktop, which shares Safari's engine
  and is not Safari; the separate window ran there too (`e2e/webkitChatWindow.spec.ts`). Firefox was not run at all.
- A screen reader. Names, roles, live texts and the way of the focus are checked by tests only.
- The words of 17 languages, by somebody who speaks them: Arabic, German, French, Spanish, Italian, Portuguese, Dutch,
  Russian, Ukrainian, Polish, Hindi, Chinese, Japanese, Korean, Hebrew, Indonesian, Urdu.
- The drawn widget for English left over in Arabic's, Cyrillic's and the other scripts is looked for by a test
  (`e2e/harness/leftoverWords.ts`); in the seven languages written in Latin letters nothing looks for it on the screen.
- A screen shared between two real computers, a system's real window picker, and what a shared screen does to the relay in Iran.
- Production: its data, its proxy, its real stores, its speed.

### 3.8 Which route, and for whom

Every panel route checks the membership on the server, and what changes something also the role and then the plan; a platform
admin passes the role check.
"Inbox roles" are the owner, admins and the team roles (`INBOX_ROLES`, `shared/chatRoles.ts`). The visitor's routes below ask for
the widget's signed token and an allowed site, except the public help articles under `/kb`. What the widget may show arrives with
`POST /api/widget/boot`, which gives the token, and `GET /api/widget/config`.

| Capability | Set by | Route in the panel | The visitor's own route, under `/api/widget` |
| --- | --- | --- | --- |
| Home cards, quick topics, booking link, reply time, queue place, the widget's language, the three shop switches | owner, admin | `PATCH /api/widget-settings/:workspaceId`; pictures `POST` and `DELETE …/home-image`; the measured time `GET …/reply-estimate` | `GET /queue` for the place; the rest in `/config` |
| The brand's booking link | platform admin | `GET`, `PUT /api/admin/widget-booking` | – |
| Visitor languages; the mail switch | platform admin | `GET`, `PUT /api/admin/visitor-languages`; `PUT …/mail` | `GET /config` in the language picked |
| The call widget's languages | platform admin; then owner, admin | `PUT /api/call-center/admin/platform`; `PUT /api/call-center/settings` | the call widget's bootstrap |
| Translation of a chat | Inbox roles | `/api/ai-agent/translation/…`; the reply `POST /api/conversations/send-message` with `translation` | the thread's usual routes |
| Own texts in several languages | owner, admin; the help center's texts: who may manage the knowledge base, and to publish them also who may publish | `/api/content-translations/:workspaceId/…` | `/config`, `/kb/…` |
| The AI's answer languages | owner, admin | `PUT /api/ai-agent/answer-languages` | `POST /message` |
| Forms | owner, admin; the answers and "Send a form": Inbox roles | `/api/widget-forms/:workspaceId`, `…/submissions`; `send-message` with `form_id` | `/forms/…`, `POST /identity/prechat`, `POST /offline-messages` |
| Guided flows | owner, admin; what a visitor chose: Inbox roles | `/api/widget-flows/:workspaceId/…`, `…/runs` | `POST /flows/start`, `POST /flows/runs/:id/act`, `GET /flows/current` |
| Product cards, cart | owner, admin | the first row's route | `POST /shop/products`, `POST /shop/cart/authorize`; the cart itself is written by the store's plugin |
| Tickets | owner, admin | the first row's route (`ticket_mode`, `ticket_form`) | `GET`, `POST /tickets`; the thread's usual routes |
| Chat tools: menu, window, End chat, printout, rating's look | owner, admin | the first row's route | `POST /conversations/:id/close`, `GET …/export`, `GET …/csat`, `POST …/transcript` (refused while visitor mail is off); the rest in `/config` |
| Calls and callback from the chat; screen sharing | owner, admin | the first row's route (`call_actions_enabled`, `call_screen_share_enabled`) | the calls have no route of their own: the call widget on the page asks its own, `/api/call-widget/…` |
| Screen sharing, for the platform | platform admin | `PUT /api/call-center/admin/platform` (`screen_share_enabled`) | – |
| A screen shown in a call | who may operate the call, in it | `GET`, `POST /api/calls/:id/screen-share`, `POST …/stop` | `GET`, `POST /call-invitations/:id/screen-share`, `POST …/stop`; in the call widget the same under `/api/call-widget/calls/:id/` |
| Discount codes | owner, admin; "Send a discount code": Inbox roles | `/api/widget-coupons/:workspaceId`, `…/sendable`; `send-message` with `coupon_id` | `POST /shop/coupon` |

### 3.9 Open faults

Two independent reads of the code on 2026-12-27 found some thirty, and a third confirmed each in the code; a last review of the
whole tree with P5 to P7 found more. None of those this work can repair is open. Smaller limits are in the phase documents.

Repaired on the same day, each held by a test that fails without the repair:

| What was wrong | What holds it now |
| --- | --- |
| The core runtime had grown by 30 KB, for every visitor and with everything off, and no limit watched it | each option's side of it in a file of its own, and `BUDGETS.chat.core`: `runtimeParts`, `templateRules`, `e2e/widgetCoreParts.spec.ts` |
| A workspace could not be purged when its flow tables came in another order | `widgetFlows462b.pg` |
| "End chat" left the guided flow standing; a step taken after the end was written into the closed chat | `flows/coreFlows`, `widgetFlowsRoutes.pg` |
| A ticket opened from the menu in the middle of a flow lost the flow's department and path | `tickets/flowTickets` |
| "Always the workspace's language" did not hold in Say now, the operator's draft, the Playground and the greeting | `multilingual/assistAndPlayground`, `multilingual/turnReview`, `answerLanguageRoutes` |
| Join did not wait for what the browser can share, and the menu could miss the calls, when a part of Core came late | `calls/callShare`, `calls/callActions` |
| The widget page's tabs and the billing page named what is not on sale | `widgetPageTools`, `chatControlsPlanFeatures`, `widgetPageAppearance` |
| The assistant's triggers, workflows and suggested questions had no translation, and some were dropped without a word | `automationTranslations`, `automationTurn`, `suggestedQuestionWords`, `automationTranslations.pg`; the dry run: `assistAndPlayground` |
| An old price stayed in a published translation; two swapped prices or a short code did after the first repair | `factsChanged`, `contentConfig`, `contentTranslationRead.pg`, `kbContentTranslation.pg` |
| That comparison read an article of unclosed tags for minutes, in the process every visitor shares (never released) | `factsChanged`, `translation/contentUnits` |
| Paths, file names and lower-case codes were not protected; digits of Japanese, Chinese and Hindi keyboards were not read | `messageTranslationShared`, `keyboardDigits` (two files), `kbSuggest`, `widgetKbFold280a.pg`, `productSearch` |
| An operator never saw both texts of a message; a phone had no form answers and could not send a form | `translatedBubble`, `outgoingTranslation`, `mobileTranslation`, `phoneForms`, `e2e/messageTranslationFullStack.spec.ts`, `e2e/formsFullStack.spec.ts` |
| At 320 px: a long draft in one line; the account button, t1's message buttons and the Save of the Q&A's form past the edge | `useAutoGrow`, `e2e/messageTranslationFullStack.spec.ts`, `e2e/widgetChatThread.spec.ts`, `e2e/contentTranslationFullStack.spec.ts` |
| The panel offered an upgrade for what no plan sells; a form could not be turned off without the plan | `translateLink`, `translationsPage`, `formsSection`, `flowsSection`, `shopSection`, `answerLanguagesCard`, `pluginDetail`, `widgetFormsRoutes.pg`, `e2e/planSwitchesFullStack.spec.ts` |
| Six refusals without the plan, and other visitors' pre-chat answers, had no test | `widgetFormsRoutes.pg`, `widgetFlowsRoutes.pg`, `kbContentTranslation.pg`, `callVisitorLanguages` |
| An English title over the leave-a-message form in 17 languages; no test looked for English on the screen | `ownerWords`, `e2e/widgetLanguages.spec.ts`, `e2e/callWidgetLanguages.spec.ts` |
| Enter and Escape of a Japanese, Chinese or Korean input method sent the form or closed the widget | `inputMethodKeys`, `moduleForm`, `panelLoading`, `e2e/widgetInputMethod.spec.ts` |
| The widget took the focus back 200 and 300 ms after it opened | `lateFocus`, `coreFeaturesDefaultInert` |
| A Q&A question could not start a guided flow | `flows/questionFlow`, `panel/widgetFlows/questionFlow`, `qnaQuestionFlow462c.pg` |
| Product names came in the store's default language; nobody was told that WooCommerce cards have no price yet | `shop/shopCards`, `widgetShopRoutes.pg`, `ProductLanguageTest`, `shopSection`, `pluginGuides` |
| 22 of 31 breakages of the shop side's cart were noticed by no unit test | `StoreCartTest`, `cart-shop.php`: all 31 are noticed |

## 4. Change list by area

`git diff --shortstat fa0beb5f..bc172601`, which leaves out what `main` brought meanwhile: 1,255 files, +178,238 / −3,825. No file was
deleted. (Against `1608381a`, with those changes of `main`: 1,470 files.)

| Area | New | Changed |
| --- | --- | --- |
| Chat widget, `public/widget/` | `runtime-{home,lang,form,flow,shop,ticket,menu,print,calls,share}.{js,css}`, `runtime-{queue,window}.js`, `runtime-part-{home,lang,forms,flows,shop,tickets,controls,calls}.js` | `loader.js`, `runtime.js`, `runtime-{call,chat,ext,kb,late}.js`, `runtime.css`, `smart-engine.js`, every `presentation-*` renderer, sheet and skin |
| Call widget, `public/call-widget/` | `runtime-i18n-content.js` | `l.js`, `runtime.js`, `runtime.css`, `presentation-default.{js,css}`, `presentation-default-panel.{js,css}`, `presentation-intl.css` |
| Rules both sides share, `shared/` | `widget{HomeCards,Booking,StarterPresets,Forms,Flows,Shop}.ts` and their words, `replyEstimate.ts`, `visitorLanguages.ts`, `visitorLanguagePack.ts`, `visitorPacks/*.json` (17), `visitorLanguageReview.{ts,json}`, `messageTranslation.ts`, `translation{Language,Protect}.ts`, `content{Translation,Units}.ts`, `answer{Facts,Language,LanguageRequest}.ts`, `ai{AnswerLanguages,FixedLines,HumanRequestPhrases}.ts`, `visitorMailWords.ts`, `visitorWidgetPlanKeys.ts`, `publicLink.ts`, `asciiDigits.ts`, `visitorTickets.ts`, `widgetTicketWords.ts`, `widgetControls{,Words}.ts`, `ratingMailWords.ts`, `callScreenShare.ts`, `widgetCallWords.ts` | `chatTemplateCatalog.ts`, `widgetTeam.ts`, `adminTrail.ts`, `ai/types.ts`, `commerce/types.ts` |
| Server, the widget: `server/services/widget/` | `flows/`, `forms/`, `shop/`, `tickets/`, `controls/`, `calls/`, `homeCardImages.ts`, `replyEstimate.ts`, `booking.ts`, `visitorLanguages.ts`, `visitorWords.ts`, `contentTexts.ts`, `visitorContentTexts.ts`, `answerLanguage.ts`, `openConversation.ts`, `visitorMessage.ts`, `chatGate.ts`, `visitorReplies.ts`, `visitorContactDetails.ts` | `configSnapshot.ts`, `entitlements.ts`, `availability.ts`, `customerAvailability.ts`, `identityMerge.ts`, `manifest.ts`, `security.ts`, `smartEngagement.ts`, `smartOpening.ts`, `trackingPrivacy.ts` |
| Server, translation | `server/services/translation/` (messages), `server/services/contentTranslation/` (own texts, with a `kinds/` file per kind), `server/services/knowledge-base/contentOverlay.ts`, `server/services/callCenter/widgetContent.ts` | `server/services/knowledge-base/widget{Search,Suggest}.ts`, `server/services/callCenter/settings.ts` |
| Server, the AI: `server/services/ai-agent/` | `answerLanguages.ts`, `answerCheck.ts`, `understand.ts`, `knowledgeLanguages.ts`, `messageLanguage.ts`, `fixedLines.ts`, `ownerText.ts`, `visitorAiLocale.ts`, `engine/understandingStep.ts`, `actions/personPromiseLanguages.ts`, `commerce-tools/{shopCards,couponIntent}.ts`, `runtime/automationTexts.ts` | 63 files: the stages in `engine/`, `retrieval*.ts`, `prompt*.ts`, `intro.ts`, `handoffPolicy.ts`, `humanRequest.ts`, `replyLanguage.ts`, `responder.ts`, `runtime/`, `commerce-tools/{runner,directRunner,intent}.ts` and more |
| Server, mail | `server/services/visitorMailLanguage.ts`, `server/services/email/{visitorMail,deliveryChecks}.ts`, `server/services/visitorRatingReminder.ts` (off by policy) | `server/services/visitorReplyEmail.ts`, `server/services/email/{index,layout,templateAdmin,templateCatalog}.ts` |
| Server, stores | `server/services/commerce/cartAuthorization.ts` | `server/services/commerce/connectors/{woocommerce,opencart}.ts`, `server/services/commerce/productIndex.ts` |
| Server, calls | `server/services/calls/{screenShare,screenShareGate,screenShareRoom,callRowView}.ts`, `server/services/callCenter/autoRecording.ts` | `server/services/calls/{participantToken,livekitTwirp,memberCalls,recordingStart}.ts` and `providers/`, `server/services/callCenter/{callLog,handOvers,recordingControl,routing}.ts` |
| Server, the rest | `server/lib/turns.ts` | `chatRouting.ts`, `chatRoutingPrechat.ts`, `privacy/{anonymizer,exporter,subject}.ts`, `storage/keys.ts`, `realtime/publish.ts`, `channels/clientMessageMetadata.ts`, `channels/telegram/settings.ts`, `ai/index.ts` (all in `server/services/`), `server/index.ts`, `worker/index.ts` |
| Routes, `server/routes/` | `widgetForms.ts`, `widgetVisitorForms.ts`, `widgetFlows.ts`, `widgetVisitorFlows.ts`, `widgetShop.ts`, `widgetCoupons.ts`, `contentTranslations.ts`, `adminVisitorLanguages.ts`, `adminWidgetBooking.ts`, `widgetTickets.ts`, `widgetControls.ts`, `callScreenShare.ts`, `ai-agent/{translation,answerLanguages}.ts` | `widget.ts`, `widgetSettings.ts`, `callWidget.ts`, `callCenter.ts`, `calls.ts`, `livekitWebhook.ts`, `widgetCallInvitations.ts`, `conversations.ts`, `contacts.ts`, `kb.ts`, `adminWidgetCatalog.ts` and more |
| Plan switches | `shared/visitorWidgetPlanKeys.ts` | `server/services/billing/capabilityRegistry.ts`, `src/lib/capability-i18n.ts`, `src/pages/admin/PlansPage.tsx`, `src/pages/app/billing/account/PlanFeatures.tsx` |
| Panel | `src/features/{widgetForms,widgetFlows,widgetShop,contentTranslation,widgetTickets,chatControls,widgetCalls}/`, `src/features/calls/{ScreenShareParts.tsx,screenShareSession.ts,trackSources.ts,useScreenShare.ts}`, `src/pages/app/TranslationsPage.tsx`, `src/pages/app/ai-agent/persona/AnswerLanguagesSection.tsx`, `src/components/app/widget/{HomeCardsEditor,BookingLinkSetting,ReplyEstimateSetting,WidgetLanguageSetting,LockedWidgetFeatures}.tsx`, `src/components/inbox/translation/`, the new hooks in `src/hooks/`, the API clients in `src/lib/` | `src/App.tsx`, `src/pages/app/{WidgetPage,InboxPage,KnowledgeBasePage}.tsx`, `src/pages/app/knowledge/ArticleEditorPage.tsx`, `src/pages/app/call-center/SettingsPage.tsx`, `src/mobile/MobileConversationPage.tsx`, `src/components/app/widget/{TemplateChoiceCard,TemplateOptionsFields,WidgetLivePreview,AvailabilitySection}.tsx`, `src/lib/widget/smart*`, `src/integrations/supabase/types.ts`, `src/features/plugins/`, `src/features/calls/`, `src/components/call-center/OperatorMediaConsole.tsx`, `src/hooks/useLiveKitCall.ts` |
| Super Admin | `src/components/admin/widget/{VisitorLanguagesSection,VisitorLanguageChecks,VisitorLanguagePreview,VisitorMailSwitch,BrandBookingSection}.tsx` | `src/pages/admin/{WidgetSettingsPage,PlansPage,BrandingPage,CallCenterPage}.tsx`, `src/components/admin/EmailTemplatesTab.tsx` |
| Panel words | `src/i18n/{widgetHome,visitorLanguages,messageTranslation,contentTranslation,contentTranslationHelp,aiAnswerLanguages,widgetForms,widgetFlows,widgetShop,widgetTickets,chatControls,callScreenShare}.ts` | `src/i18n/locales/{en,fa,tr}.ts`, `src/i18n/widgetCatalog.ts`, `src/i18n/plugins/` |
| Store plugins, not published | WooCommerce 1.3.0: `plugins/webyar-woocommerce/src/Cart/`; OpenCart 1.2.0: `plugins/webyar-opencart/core/Cart{,Authorization,Ledger,Probe}.php` | their settings pages, product readers, widget loaders and translations |
| Database | `database/migrations/460` to `466` (§5), 13 files | – |
| Build and tools, `scripts/` | `build/widget{Locales,LayoutPrint}.mjs`, `widget-packs.mjs`, `visitor-language-review.mjs`, `widget-budget-report.mjs`, `widget-demo-content.mjs`, `build-plugin-test-packages.mjs`, `plan-home-cards.mts` | `widget-hash.js`, `call-widget-hash.js`, `build/runtimeLocales.mjs`, the two plugin zip scripts, `plugin-release-signature.mjs`, `vite.config.ts` |
| CI | `.github/workflows/{widget-language-matrix,store-plugins}.yml` | `.github/workflows/ci.yml` |
| Tests | 414 files changed or added in `src/test/`, 52 in `e2e/` | |
| Documents | `docs/visitor-widget/`, `docs/operations/visitor-widget-progress.md` | `docs/operations/WIDGET_{CONFIG_CACHE,TEMPLATE_RULES}.md`, `docs/WIDGET_PUBLIC_API.md`, `docs/DATA_RETENTION_AND_SEO_STORAGE.md`, `docs/commerce/{WOOCOMMERCE,OPENCART}.md`, `docs/call-widget-handoff/IMPLEMENTATION_NOTES.md` |

## 5. Migrations

None has been applied to a live database. All are additive and can run twice; the order, the dry runs and the checks are in
`ROLLOUT.md`.

| File in `database/migrations/` | Adds | Writes rows |
| --- | --- | --- |
| `460_widget_first_impression.sql` | `widget_settings.home_cards`, `.reply_time_estimate_enabled`; the function `widget_reply_estimate()` | no |
| `461_widget_visitor_languages.sql` | `widget_edition_settings.visitor_languages`, `widget_settings.widget_languages`; the tables no longer hold the call widget's default language to English, Persian and Turkish | no |
| `461b_message_translation.sql` | the tables `conversation_translation_settings` and `message_translations`, `profiles.chat_reading_language`, their functions and triggers | no |
| `461c_widget_booking_language_preview.sql` | `booking_url` on `widget_settings` and on `widget_edition_settings`; a language may be in preview | no |
| `461d_content_translations.sql` | the tables `workspace_content_translations` and `content_translation_units`, their functions; triggers that drop the translations of a deleted text | no |
| `461e_multilingual_ai_and_visitor_mail.sql` | `ai_agent_settings.multilingual_answers`, `.answer_languages`; `widget_edition_settings.visitor_mail_languages` | 34 e-mail templates (17 languages, both editions), where missing |
| `462_widget_forms.sql` | the tables `widget_forms` and `widget_form_submissions` | one retention rule, off (730 days) |
| `462b_widget_flows.sql` | the tables `widget_flows`, `widget_flow_revisions` and `widget_flow_runs`, their functions and triggers | one retention rule, off (180 days) |
| `462c_qna_question_starts_a_flow.sql` | `ai_agent_qna.flow_id` | no |
| `463_widget_shop.sql` | `widget_settings.shop_cards_enabled`, `.shop_cart_enabled`, `.shop_coupons_enabled`; the table `workspace_coupons` | no |
| `464_visitor_tickets.sql` | `widget_settings.ticket_mode`, `.ticket_form`; the table `visitor_tickets`; the functions `visitor_live_conversation` and `visitor_ticket_create`; `ensure_active_conversation`, which every new conversation goes through, also finds a visitor's open ticket; a flow may end in a ticket | no |
| `465_visitor_chat_controls.sql` | seven columns of `widget_settings`; the table `visitor_rating_reminders`; the functions of a visitor's end, the transcript and the reminder | 6 e-mail templates (`visitor_rating_reminder`, three languages, both editions), where missing |
| `466_call_screen_share.sql` | `widget_settings.call_actions_enabled`, `.call_screen_share_enabled`; `call_sessions.screen_share`, and a trigger that empties it when the call ends | no |

## 6. New settings

No new environment variable, and no feature flag. Every setting starts off or empty.

| Who | Where | In the Persian panel | Kept in |
| --- | --- | --- | --- |
| Super Admin | Plans → the plan → New widget and chat features (24 switches; the two e-mails of P6 are not listed) | پلن‌ها ← پلن ← امکانات جدید ویجت و گفتگو | `billing_plans.entitlements` |
| Super Admin | Widget Settings → Widget templates → Visitor languages | تنظیمات ویجت ← قالب‌های ویجت ← زبان‌های بازدیدکننده | `widget_edition_settings.visitor_languages` |
| Super Admin | the same card → Mail visitors in their widget's language | ایمیل بازدیدکننده به زبان ویجت او باشد | `widget_edition_settings.visitor_mail_languages` |
| Super Admin | Widget Settings → Widget templates → Booking link (the brand's own) | لینک رزرو وقت | `widget_edition_settings.booking_url` |
| Super Admin | Branding → Email templates: the visitor's reply notice in 17 more languages | برندینگ ← قالب‌های ایمیل | `email_templates` |
| Super Admin | Call Center → Languages: the default and the ones workspaces may take (now up to twenty) | مرکز تماس ← زبان‌ها | `platform_call_center_settings.widget_default_locale`, `.widget_available_locales` |
| Super Admin | Call Center → Features → Screen share | مرکز تماس ← قابلیت‌ها ← اشتراک صفحه | `platform_call_center_settings.screen_share_enabled` |
| Super Admin | Data Retention: form answers, flow runs | نگهداشت داده‌ها | `data_retention_policies` |
| Owner, admin | Widget → Appearance → Home screen cards | ویجت ← ظاهر ← کارت‌های صفحه خانه | `widget_settings.home_cards` |
| Owner, admin | Widget → Appearance → the template card → Quick topics; Topics on the home screen; Place in the queue | موضوع‌های سریع؛ موضوع‌ها در صفحهٔ اول ویجت؛ جایگاه در صف | `widget_settings.widget_template_options` |
| Owner, admin | Widget → Appearance → the template card → Booking link | لینک رزرو وقت | `widget_settings.booking_url` |
| Owner, admin | Widget → Appearance → Show the reply time measured from your own chats | نمایش زمان پاسخ بر اساس گفتگوهای خودتان | `widget_settings.reply_time_estimate_enabled` |
| Owner, admin | Widget → Appearance → Widget language (the visitor languages it offers) | زبان ویجت | `widget_settings.widget_languages`, `.widget_language` |
| Owner, admin | Call Center → Settings → Languages (now up to twenty) | مرکز تماس ← تنظیمات ← زبان‌ها | `call_center_settings.widget_default_locale`, `.widget_enabled_locales` |
| Owner, admin | Widget → Pre-chat → Extra fields in the pre-chat form; Extra fields in the leave-a-message form; Forms for the chat | ویجت ← فرم پیش از گفتگو ← فرم‌های خودتان | `widget_forms` |
| Owner, admin | Widget → Guided flows | ویجت ← گفتگوی مرحله‌ای | `widget_flows` |
| Owner, admin | Widget → Smart actions: the action Start a guided flow | ویجت ← هوشمندسازی: شروع گفتگوی مرحله‌ای | the smart rule |
| Owner, admin | Widget → Shopping: Product cards, Add to cart, Discount codes | ویجت ← خرید: کارت محصول، افزودن به سبد خرید، کد تخفیف | `widget_settings.shop_*_enabled`, `workspace_coupons` |
| Owner, admin | Widget → Tickets: How visitors open a ticket; What the form asks; Your own texts | ویجت ← تیکت | `widget_settings.ticket_mode`, `.ticket_form` |
| Owner, admin | Widget → Chat tools: Chat menu, Chat in a separate window, “End chat” button, Print or save as PDF, Look of the rating | ویجت ← ابزارهای گفتگو | `widget_settings.chat_menu_enabled`, `.chat_window_enabled`, `.end_chat_enabled`, `.chat_export_enabled`, `.rating_style` |
| Owner, admin | Widget → Behavior → Calls and screen sharing (also in Call Center → Settings): Calls from the chat; Screen sharing in calls | ویجت ← رفتار ← تماس و اشتراک صفحه: تماس از داخل گفتگو؛ اشتراک صفحه در تماس | `widget_settings.call_actions_enabled`, `.call_screen_share_enabled` |
| Owner, admin | Widget → Translations; an article → Translations | ترجمه‌ها | `workspace_content_translations` |
| Owner, admin | AI Agent → Personality & behavior → Languages the assistant answers in | دستیار هوشمند ← شخصیت و رفتار ← زبان‌های پاسخ دستیار | `ai_agent_settings.multilingual_answers`, `.answer_languages` |
| Operator | Inbox → a website conversation → Translate; You read | صندوق ورودی ← ترجمه؛ شما می‌خوانید | `conversation_translation_settings`, `profiles.chat_reading_language` |
| The store's admin | the plugin's settings: Let visitors add products to their cart from the chat | مشتری بتواند از داخل گفتگو محصول را به سبد خریدش اضافه کند | the store |

## 7. What remains

1. After any later change of a widget file: the two commands of §2.1 again, and the figures written by hand in §1, §2.3 and §2.10. The
   script stops at a file it does not know; its moment goes into `MOMENTS` in `payload.mjs`, from the code that asks for it.
2. What nobody has looked at: §3.7. What waits for the owner: `ROLLOUT.md` §2.

## 8. Test runs

Run for this document on 2026-12-27. Rows 1, 2 and 5 are of `bc172601` (row 2: §2.11), rows 3 and 4 from before P5 and P6 came in, the others of
`6d7f5602`, before P7 and the parts of Core:

| Run | Result |
| --- | --- |
| `payload.mjs` on both trees | no error: `/config` with everything off is the text of before, and no size limit that existed was changed |
| `moments.mjs`, Chromium, six templates: every step three times, and fifteen options one at a time | every step as listed, no error (§2.11) |
| `help-search.mts`, Chromium, `default` and `intl`, twenty languages, five widths (320 to 1440 px), four states of the search | fine, 800 screens |
| `npx vitest run src/test/widget/templateRules.test.ts src/test/widget/configBaseline.test.ts` | 120 passed |
| `node scripts/widget-budget-report.mjs` | the figures of the tables above; nothing over its limit |
| `ROLLOUT.md` §5 on an empty PostgreSQL 16 before 466 and `main` came in: the dry run, the run, a second run, the checks of 5.5 and the queries of §9 and §12 | 12 files applied, then none; 40 e-mail templates and 2 retention rules more, 12 tables; every query runs |
| The same run on `84a7239d`, after the 414 files before 460 | 13 files applied, then none; 427 in the ledger; the 13 hashes of `ROLLOUT.md` §4 are the files' |
| `widgetDemoConfig`, `widgetDemoContent`, `visitorWidgetPlanKeys`; `widgetDemoShops.pg` | 186 passed; 8 passed |

On record from the phases, not repeated here (`docs/operations/visitor-widget-progress.md`, the complete run after P4 on a
tree that did not change):

| Run | Result |
| --- | --- |
| Both typechecks | clean |
| The whole unit suite | 31,021 passed, 0 failed, 2,400 not run (they need a database) |
| 88 database files, on a real PostgreSQL | 1,020 passed |
| Browser specs of both widgets, the API mocked | 244 passed, 44 not run |
| Every end-to-end spec, both brands | 98 passed, none skipped |
| Twenty languages at five widths, both widgets | 10 passed |
| Real WooCommerce 9.4.0; OpenCart 4.1.0.4, 4.1.0.0, 3.0.5.1 | 95; 104, 103, 102 checks passed, and 2 browser tests in each |
| Red then, outside the gate: `src/test/commerce/opencartLive.e2e.test.ts`, "a workspace with ONE store" | the test was wrong, not the code: on the commit the work started from it was red too. It pins today's reads and writes since 2026-12-27 and passes on real 4.1.0.4, 4.1.0.0 and 3.0.5.1 |

After the repairs of §3.9, on the repaired tree:

| Run | Result |
| --- | --- |
| Three typechecks (app, server, node); eslint on every touched and new file | clean (3 warnings, none new in kind) |
| Unit suites of the touched areas, 1,299 files | 21,313 passed, 22 not run (17 want a real OpenCart); one was red over a scratch file of the run itself and passed once that was gone |
| 58 database files on a real PostgreSQL | 750 passed |
| The plugins' own suites | WooCommerce 248 tests, OpenCart 319 checks |
| Browser specs of both widgets, the API mocked | 480 passed, 58 not run (43 run in the full stack, 15 are the call screens' matrix, run on demand) |
| Every end-to-end spec of the area, both brands | 132 passed; the content spec again after its new check, 12 passed |
| Twenty languages at five widths, both widgets | 10 passed, no word cut off, nothing left in English |

P5 and P6 with those repairs (`docs/operations/visitor-widget-progress.md` for P5; P6's are its own record), before the merge:

| Run | Result |
| --- | --- |
| P5 alone: both typechecks; the whole unit suite | clean; 31,261 passed, none failed, 2,461 not run there (they need a database) |
| P5 alone: 24 database files; browser specs, the API mocked | 317 passed; 250 passed, 44 not run (they need the full stack) |
| P5 alone: every end-to-end spec | 124 passed, 1 failed, 1 not run after it; the failure was the test's own (it read a message before it was written), and that spec then passed 8 of 8 |
| `e2e/ticketsFullStack.spec.ts`, both brands, six templates | 22 passed |
| P6: types, eslint | clean, 0 errors |
| P6: unit suites of 16 areas | 14,937 passed, 4 failed on pinned values; corrected, those 42 files ran again: 993 passed |
| P6: 37 database files | 608 passed |
| P6: menu, window and printout in Chromium; the chat tools and the plan switches on the real stack | 48 passed; 38 passed |
| P6: twenty languages at five widths, both widgets | 10 passed |

The complete suites on the final tree, 2026-12-27. The product code is that of `bc172601`; the two commits after it change tests, the
language review and these documents:

| Run | Result |
| --- | --- |
| Typechecks, eslint | clean, 0 errors |
| The whole unit suite, on `84a7239d` | 33,376 passed, 0 failed; 2,633 not run there (they need a database: next row). The run before it had 3 failures, all expectations older than P6 and P7; they were corrected and the whole suite ran again |
| Every database suite, on a real PostgreSQL 16 | 216 files, 2,615 passed, 0 failed |
| Browser specs of both widgets, the API mocked | 669 passed, 58 not run (43 need the full stack, 15 are the matrix run on demand), 1 failed: another run in the same folder had deleted its pictures. That spec ran again alone: 11 passed, 0 failed |
| Every end-to-end spec on the full local stack, both brands | 214 passed, 10 not run (they want a real media server or seeded data), 2 failed: `e2e/invitations.spec.ts`, "configured site default", in Persian and Turkish. The two fail the same way on `main` (`fa0beb5f`) without this work, and CI does not run that spec |
| Calls from the chat and screen sharing with a real LiveKit 1.8.4 | 18 passed; Chromium's test pictures, no recorder |
| WebKitGTK (not Safari), both widgets and the separate window | 19 passed |
| Twenty languages at five widths, both widgets | 12 passed, no word cut off, nothing left in English |
| The store plugins' own suites | WooCommerce 248 tests, OpenCart 319 checks, 0 failed |
| The build of each brand | both made; no Iran brand in a file of RESPOK's |

Two more complete runs on 2026-12-27, by the lead of this work, not repeated here:

| Run | Result |
| --- | --- |
| Every database suite on the tree after P4 | 204 files, 2,381 passed; `aiKbTailMigrationCompatibility.pg.test.ts` needs a database nothing ran on before, and passed on one (6) |
| The tree after P4 with `main` of 2026-12-26 (16 commits), merged on this machine only | no conflict, both typechecks clean; 31,052 unit tests passed and 1 failed: `shopCart`, because the widget takes the focus back 200 and 300 ms after it opens (`runtime.js`, a fault older than this work, repaired since: §3.9) |

The figures are the ones the test runner printed; the exit code was not written down for every run.
