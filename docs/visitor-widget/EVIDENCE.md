# Evidence: what was built, how it was checked, what it weighs

P1 to P6 with the repairs of 2026-12-27 (§3.9), at `6d7f5602`, against `1608381a`, the commit the work started from. The sizes of §2
were measured on that tree before the merge and are measured once more after it. P7 (calls, callback, screen sharing) is not in this
tree; its rows say **to be filled after the merge**, and §7 says how.

Nothing here is deployed, and no live system, real account, price or mail was touched for it. How to switch things on in
production, and back: `ROLLOUT.md`.

## 1. In short

- **A page view** costs 624 bytes more on WebYar and 634 on RESPOK, all of it the loader's. With the new options off, the
  answer of `/api/widget/config` is the same text as before.
- **The first open is 23 to 27 % larger**: 28.4 to 29.8 KB more in every template, also with everything off. Nearly all of
  it is the core runtime (`runtime-fa.js`: 68,002 → 95,708 bytes), which no size limit watches (§2.3). This is the largest
  cost of the work, and an open point.
- **Forms, flows, products, home cards, tickets, the chat tools and the language list** have their own files, asked for only where they are used (§2.5).
- **The call widget** costs 228 bytes more per page on WebYar and 220 on RESPOK.
- **No size limit that existed was changed**; 20 were added, all for new files.
- **Twenty-four capabilities, each with its own plan switch, all off on every plan.** Twenty ran end to end on this machine;
  for six of those the AI or the store was a stand-in. The help search and the reply e-mail were checked in parts (§3).
- **Two of them cannot be turned on at all**: the transcript and the reminder to rate are e-mails to visitors, which the
  platform does not send. The plan editor shows the other twenty-two.
- **The cart is blocked in production** until the owner signs and publishes the two store plugins.
- **One open fault** of those the reads of the code found on 2026-12-27: the core runtime has no size limit (§3.9). The others
  are repaired in this tree, each with a test.
- **Seen by nobody yet**: a real AI model's answers, real Safari, any phone, Firefox, a screen reader, and a native
  speaker's reading of the 17 machine-written languages (§3.7).

## 2. What a visitor's browser downloads

### 2.1 How it was measured

```sh
node payload.mjs <root of 1608381a> <root of this tree> --write docs/visitor-widget/EVIDENCE.md
```

`payload.mjs` and its half `payload-config.mjs` are kept with the work's evidence files, outside the repository, as are
`moments.mjs` (§2.11) and `help-search.mts` (§8); both trees need their `node_modules`. The script writes the tables between
the `payload:…` marks of this file and contacts nothing. It ends with an error when `/config` with everything off is not the
text of before, or when a size limit that existed was changed.

- Sizes are bytes after gzip level 5 of each file as that brand's build ships it: the measure of the size gate,
  `src/test/widget/templateRules.test.ts`. nginx sends the hashed files from copies made at level 9, which are a little smaller.
- `before → after (difference)`. "same": the same number of bytes. "new": the file did not exist.
- A file with a hash in its name is downloaded once and kept for a year. `loader.js` is asked about on every page view and
  answered 304 while it is unchanged. So a visitor pays for a first open once, and again for what a release changed.
- The JSON of `/api/widget/config` arrives inside the answer of `POST /api/widget/boot`, on every page view. Our server
  sends it uncompressed; a proxy in front may compress it. Which of the two a visitor gets was not looked at (no live
  system was contacted), so both sizes are given.
- Not counted: messages, articles, pictures a workspace uploaded, the call widget's own start answer, and the logo of the
  "powered by" line (612 bytes on WebYar, 3,023 on RESPOK; unchanged).

### 2.2 Every page view

The widget is on the page and nobody opened it. `/config` is counted gzipped here.

<!-- payload:page-view -->

| Brand | Template | `loader.js` | `/config`, new options off | Together | `/config`, everything on | Together |
| --- | --- | --- | --- | --- | --- | --- |
| WebYar | `default` | 19,577 → 20,201 (+624) | 1,600 → 1,598 (−2) | 21,177 → 21,799 (+622) | 6,223 | 26,424 |
| WebYar | `t1` | 19,577 → 20,201 (+624) | 1,709 → 1,707 (−2) | 21,286 → 21,908 (+622) | 6,298 | 26,499 |
| WebYar | `t2` | 19,577 → 20,201 (+624) | 1,689 → 1,690 (+1) | 21,266 → 21,891 (+625) | 6,285 | 26,486 |
| RESPOK | `intl` | 19,012 → 19,646 (+634) | 1,531 → 1,532 (+1) | 20,543 → 21,178 (+635) | 5,473 | 25,119 |
| RESPOK | `t1-intl` | 19,012 → 19,646 (+634) | 1,650 → 1,652 (+2) | 20,662 → 21,298 (+636) | 5,556 | 25,202 |
| RESPOK | `t2-intl` | 19,012 → 19,646 (+634) | 1,633, same | 20,645 → 21,279 (+634) | 5,542 | 25,188 |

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

| Brand | Template | Its own files | The runtime, one language | `runtime-ext.js` | The other core files | First open, everything |
| --- | --- | --- | --- | --- | --- | --- |
| WebYar | `default` | 29,795 → 31,390 (+1,595) | 68,002 → 95,708 (+27,706) | none | 11,510 → 11,966 (+456) | 109,307 → 139,064 (+29,757, +27%) |
| WebYar | `t1` | 36,134 → 36,582 (+448) | 68,002 → 95,708 (+27,706) | 7,580 → 7,575 (−5) | 11,510 → 11,966 (+456) | 123,226 → 151,831 (+28,605, +23%) |
| WebYar | `t2` | 37,183 → 37,652 (+469) | 68,002 → 95,708 (+27,706) | 7,580 → 7,575 (−5) | 11,510 → 11,966 (+456) | 124,275 → 152,901 (+28,626, +23%) |
| RESPOK | `intl` | 30,931 → 32,526 (+1,595) | 66,791 → 94,310 (+27,519) | none | 11,494 → 11,950 (+456) | 109,216 → 138,786 (+29,570, +27%) |
| RESPOK | `t1-intl` | 38,167 → 38,634 (+467) | 66,791 → 94,310 (+27,519) | 7,580 → 7,575 (−5) | 11,494 → 11,950 (+456) | 124,032 → 152,469 (+28,437, +23%) |
| RESPOK | `t2-intl` | 38,996 → 39,483 (+487) | 66,791 → 94,310 (+27,519) | 7,580 → 7,575 (−5) | 11,494 → 11,950 (+456) | 124,861 → 153,318 (+28,457, +23%) |

<!-- /payload:first-open-all -->

The gate limits the first table and not the second. Forms, flows, shopping, tickets, the chat tools, home cards and languages draw themselves with
files of their own, but the part that keeps their state, sends, and speaks the widget's language is in the core runtime,
which every visitor who opens a widget downloads, whether the workspace has the option or not:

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

<!-- /payload:runtime-growth -->

Phases that did not change the file are left out. Open point: give the runtime a limit of its own, and see what of forms,
flows, shopping, tickets and the chat tools can move into their files.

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
| `loader.js` | every page view | every site | 19,577 → 20,201 (+624) | 19,012 → 19,646 (+634) | 24,000 |
| `runtime-fab.css` | page view | a workspace whose launcher wears a style | 1,221, same | the same | 2,000 |
| `smart-engine.js` | page view, once tracking is allowed | a workspace with a live smart rule or the AI nudge | 11,900 → 11,965 (+65) | the same | no budget |
| `presentation-registry.js` | first open | everyone who opens | 431, same | 415, same | no budget |
| `runtime.css` | first open | everyone who opens | 1,388 → 1,813 (+425) | the same | no budget |
| `runtime-ext.js` | first open | t1, t2, t1-intl, t2-intl | 7,580 → 7,575 (−5) | the same | 8,000 |
| `runtime-call.js` | first open, after the runtime | everyone who opens | 5,218, same | the same | no budget |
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
| `vendor/livekit-client…js` | the visitor joins a call | who joins one | 132,815, same | the same | no budget |

<!-- /payload:modules -->

### 2.6 Languages

A page in one language downloads one runtime, with that language inside. A visitor who picks another one in the open widget
downloads the language alone, and a new `/config` in it.

<!-- payload:languages -->

| Language | Chat: the runtime in it (first open), WebYar | RESPOK | Chat: the language alone (a switch in the page) | Call widget: the language alone |
| --- | --- | --- | --- | --- |
| English (`en`) | 66,791 → 94,310 (+27,519) | 66,791 → 94,310 (+27,519) | new: 4,014 | 2,746 → 2,738 (−8) |
| Persian (`fa`) | 68,002 → 95,708 (+27,706) | 68,002 → 95,708 (+27,706) | new: 5,001 | 3,470 → 3,463 (−7) |
| Turkish (`tr`) | 67,336 → 94,860 (+27,524) | 67,336 → 94,860 (+27,524) | new: 4,395 | 3,109 → 3,099 (−10) |
| Arabic (`ar`) | new: 97,273 | new: 97,273 | new: 6,817 | new: 3,399 |
| German (`de`) | new: 96,743 | new: 96,743 | new: 6,436 | new: 3,232 |
| French (`fr`) | new: 96,778 | new: 96,778 | new: 6,469 | new: 3,175 |
| Spanish (`es`) | new: 96,592 | new: 96,592 | new: 6,284 | new: 3,099 |
| Italian (`it`) | new: 96,395 | new: 96,395 | new: 6,125 | new: 3,043 |
| Portuguese (Brazil) (`pt-BR`) | new: 96,458 | new: 96,458 | new: 6,167 | new: 3,070 |
| Dutch (`nl`) | new: 96,454 | new: 96,454 | new: 6,159 | new: 3,074 |
| Russian (`ru`) | new: 97,728 | new: 97,728 | new: 7,269 | new: 3,661 |
| Ukrainian (`uk`) | new: 97,700 | new: 97,700 | new: 7,236 | new: 3,701 |
| Polish (`pl`) | new: 96,763 | new: 96,763 | new: 6,404 | new: 3,222 |
| Hindi (`hi`) | new: 97,572 | new: 97,572 | new: 7,129 | new: 3,580 |
| Chinese (Simplified) (`zh-Hans`) | new: 97,028 | new: 97,028 | new: 6,376 | new: 3,222 |
| Japanese (`ja`) | new: 97,293 | new: 97,293 | new: 6,715 | new: 3,523 |
| Korean (`ko`) | new: 97,060 | new: 97,060 | new: 6,511 | new: 3,357 |
| Hebrew (`he`) | new: 96,794 | new: 96,794 | new: 6,360 | new: 3,173 |
| Indonesian (`id`) | new: 96,228 | new: 96,228 | new: 5,960 | new: 2,894 |
| Urdu (`ur`) | new: 97,251 | new: 97,251 | new: 6,821 | new: 3,431 |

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
tickets, and the chat tools with the rating as numbers.

<!-- payload:config -->

| Brand | Template | Before | After, new options off | After, everything on | Everything on, in the language that makes it largest |
| --- | --- | --- | --- | --- | --- |
| WebYar | `default` | 3,883 / 1,600 | 3,883 / 1,598, the same text | 20,463 / 6,223 | 21,784 / 6,869 (`uk`) |
| WebYar | `t1` | 4,219 / 1,709 | 4,219 / 1,707, the same text | 20,704 / 6,298 | 22,025 / 6,944 (`uk`) |
| WebYar | `t2` | 4,180 / 1,689 | 4,180 / 1,690, the same text | 20,665 / 6,285 | 21,986 / 6,930 (`uk`) |
| RESPOK | `intl` | 3,939 / 1,531 | 3,939 / 1,532, the same text | 16,466 / 5,473 | 21,671 / 6,727 (`uk`) |
| RESPOK | `t1-intl` | 4,315 / 1,650 | 4,315 / 1,652, the same text | 16,746 / 5,556 | 21,951 / 6,812 (`uk`) |
| RESPOK | `t2-intl` | 4,276 / 1,633 | 4,276 / 1,633, the same text | 16,707 / 5,542 | 21,912 / 6,796 (`uk`) |

<!-- /payload:config -->

What each part adds on its own, bytes as JSON / gzipped. Tickets bring the words of their form, and in a template without a menu the
menu's too:

<!-- payload:config-parts -->

| What is turned on | Plan keys | WebYar, `default` | RESPOK, `intl` |
| --- | --- | --- | --- |
| Home cards (four) | `widget_home_cards` | +931 / +412 | +793 / +303 |
| Quick topics (four) with a booking link | `widget_quick_topics`, `widget_booking_page` | +234 / +109 | +211 / +85 |
| Search in the help list | `widget_help_search` | +18 / +10 | +18 / +7 |
| Measured reply time | `widget_reply_estimate` | +30 / +15 | +30 / +15 |
| Place in the queue | `widget_queue_place` | +83 / +25 | +84 / +24 |
| Forms (pre-chat, leave a message, one for the chat) | `advanced_forms` | +3,247 / +1,218 | +2,428 / +932 |
| Guided flows (two live) | `visitor_flows` | +1,153 / +503 | +827 / +376 |
| Product cards, cart and coupons | `widget_product_cards`, `widget_cart`, `widget_coupons` | +2,424 / +998 | +1,720 / +721 |
| Tickets | `widget_tickets` | +7,037 / +2,338 | +4,988 / +1,866 |
| Chat tools: menu, separate window, End chat, printout | `widget_chat_menu`, `widget_chat_window`, `widget_end_chat`, `widget_chat_export` | +2,764 / +1,038 | +1,988 / +789 |
| The rating as numbers | `widget_rating_styles` | +2,581 / +1,003 | +1,802 / +755 |
| Visitor languages (all 20 offered) | `widget_visitor_languages` | +1,174 / +455 | +1,175 / +479 |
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
| WebYar | page load | The loader `l.js` | 2,568 → 2,585 (+17) | 2,600 |
| WebYar | page load | Registry | 337, same |  |
| WebYar | page load | Engine, with one language (`runtime-i18n-fa.js`, the largest built-in) | 16,630 → 16,546 (−84) | 21,100 |
| WebYar | page load | Launcher (core presentation) | 9,798 → 9,981 (+183) | 10,500 |
| WebYar | page load | `runtime.css` | 4,795 → 4,804 (+9) | 4,900 |
| WebYar | page load | Skin | 322 → 383 (+61) | 2,200 |
| WebYar | page load | Fonts sheet (the chat widget's) | 1,163 → 1,205 (+42) |  |
| WebYar | **page load** | **sum, `default`** | **35,613 → 35,841 (+228)** | 42,200 |
| WebYar | first intent | Panel script | 17,825 → 17,785 (−40) | 18,500 |
| WebYar | first intent | Panel stylesheet | 10,390 → 10,507 (+117) | 10,800 |
| WebYar | **first intent** | **sum, `default`** | **28,215 → 28,292 (+77)** | 29,300 |
| RESPOK | page load | The loader `l.js` | 2,568 → 2,587 (+19) | 2,600 |
| RESPOK | page load | Registry | 337, same |  |
| RESPOK | page load | Engine, with one language (`runtime-i18n-fa.js`, the largest built-in) | 16,533 → 16,438 (−95) | 21,100 |
| RESPOK | page load | Launcher (core presentation) | 9,798 → 9,981 (+183) | 10,500 |
| RESPOK | page load | `runtime.css` | 4,795 → 4,804 (+9) | 4,900 |
| RESPOK | page load | Skin | 1,884 → 1,946 (+62) | 2,200 |
| RESPOK | page load | Fonts sheet (the chat widget's) | 1,163 → 1,205 (+42) |  |
| RESPOK | **page load** | **sum, `intl`** | **37,078 → 37,298 (+220)** | 42,200 |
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
| `vendor/livekit-client…js` (the chat widget's file) | the visitor starts a call | 132,815, same | 132,815, same | no budget |

<!-- /payload:call-other -->

### 2.10 The size limits

<!-- payload:budgets -->

24 budgets before, 44 after. None of the old ones changed.
New, for new files: `chat.home` 2,000, `chat.homeCss` 1,500, `chat.queue` 1,500, `chat.lang` 2,000, `chat.langCss` 1,200, `chat.form` 7,000, `chat.formCss` 2,000, `chat.flow` 7,000, `chat.flowCss` 2,000, `chat.shop` 9,000, `chat.shopCss` 2,000, `chat.ticket` 7,000, `chat.ticketCss` 2,000, `chat.menu` 6,000, `chat.menuCss` 1,800, `chat.window` 5,000, `chat.print` 4,200, `chat.printCss` 800, `chat.languagePack` 9,000, `call.content` 1,000.

<!-- /payload:budgets -->

Least room left: `l.js` 13 bytes (RESPOK), the chat menu's sheet 49, the t2 renderer 81 (WebYar), the call widget's
`runtime.css` 96.
`node scripts/widget-budget-report.mjs` lists all of them.

### 2.11 Checked in a browser

`moments.mjs`, beside `payload.mjs`, opens each of the six chat templates in Chromium three times (before; after with the new
options off; after with everything on), with the API answered by the script, and compares the files asked for at each step
with the lists behind the tables above. The steps: page view, open, Help, a new conversation with a form, a guided flow, a
thread with a product and a queue line, another language. All eighteen agreed. With the new options off, each template asked
for the same files as before at every step. That run was before P5 and P6 came in; the moments of their seven files in §2.5 are read
from `runtime.js`, and `moments.mjs` has no step for them yet (§7).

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
- **Off is off**: `src/test/plans/visitorWidgetPlanKeys.test.ts` takes the twenty-four keys away one at a time, in both editions, and asks the
  server for the setting, the widget's answer or the save each one guards. Six more refusals, each on a plan with every other key, are in
  `widgetFormsRoutes.pg` (a form in the chat, a new submission), `widgetFlowsRoutes.pg` (a form inside a flow), `kbContentTranslation.pg` (a translated
  help article) and `src/test/callWidget/callVisitorLanguages.test.ts` (the call center's languages, shown and saved).
  `e2e/planSwitchesFullStack.spec.ts` turns home cards, topics, languages, flows and the shop on and off in the real plan editor
  of both brands and looks at the widget and the workspace's page; what was saved stays, and with no plan on sale that has them nothing is offered.
- Test files without a folder are in `src/test/widget/`; `*.pg` files are in `src/test/integration/`.

### 3.2 Home, waiting and help (P1, P2C)

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Home cards: an article, a picture, a video, a contact card | yes | yes | all six | none: the list is empty until somebody fills it | `widget_home_cards` | Widget → Appearance → Home screen cards | An article opens in the widget; the contact card starts a chat, or takes a message outside the hours; seeing cards sends nothing; an article taken back is gone at the next visit; without the key nothing shows and the list is kept. `e2e/widgetFirstImpression.spec.ts`, `homeCardsCore`, `widgetHomeCardsRoute`, `homeImageRoute` | 4 cards, a picture of up to 2 MB; two saves at the same moment are put in order inside one server process only | end to end |
| Quick topics: plain, open a page, ask the AI, start a flow | yes | yes | all six; `t1` and `t2` had plain topics before. On the home of `t1` and `t1-intl` only when the workspace asks for it | none: empty until filled | `widget_quick_topics` | Widget → Appearance → the template card → Quick topics; Topics on the home screen | One press is one message; with the contact form on, its words wait in the composer; a topic with a page opens it and sends nothing; saved topics never appear on t1's home by themselves. `e2e/widgetFirstImpression.spec.ts`, `topicsCore` | 4 topics; "Fill with examples" is for the platform's own workspace | end to end |
| "Book a time" button | yes | yes | all six | the address: empty until filled | `widget_booking_page`, with `widget_quick_topics` | Widget → Appearance → the template card → Booking link; the brand's own: Super Admin → Widget Settings → Widget templates → Booking link | Opens the workspace's page; without one, it sends one message to the department it names; the brand's address never reaches a customer's widget. `e2e/widgetFirstImpression.spec.ts`, `e2e/widgetLanguagesFullStack.spec.ts`, `bookingCore`, `bookingConfig` | the callback request without an address waits for P7 | end to end |
| Search in the help list | yes | yes | `default`, `intl`; the other four had it | none | `widget_help_search` | none: it shows above more than 6 articles | "No answer" and "it failed" are told apart; the words and the focus stay: `helpStates`. In Chromium, in twenty languages at five widths: there with seven articles and not with three, one result, none, and a failure each say so, no word cut off, no file asked for: `help-search.mts` (§8) | no browser test of the suite draws it (their help has three articles), and it was not opened against the real server | mocked |
| Measured reply time | yes | yes | all six | "Show the reply time measured from your own chats", off | `widget_reply_estimate` | Widget → Appearance | The minutes said are the ones the database gives; with too little history no time is said, only whether the team is there. `e2e/widgetFirstImpression.spec.ts`, `widgetReplyEstimate448.pg` | from 20 conversations in 28 days | end to end |
| Place in the queue | yes | yes | `default`, `intl`, `t2`, `t2-intl`; `t1` and `t1-intl` always said it | "Place in the queue", off | `widget_queue_place` | Widget → Appearance → the template card | The server's own place in every template; it stops when an operator joins; a hidden page asks nothing. `e2e/widgetFirstImpression.spec.ts`, `queuePlaceCore`, `queuePlace` | refreshed every 30 seconds | end to end |
| Corrections for everyone: help that failed or is empty says so, no reply speed nobody measured (the Telegram bot's lines too), "online" checked every minute, Turkish lines, keyboard and screen reader repairs | yes | yes | all six; both call widgets | none | none, on purpose (`PLAN_SWITCHES.md` §2) | none | `e2e/widgetHonestAnswers.spec.ts`, `helpStates`, `availabilityUnreadConfig`, `noUnmeasuredPromise` | what an AI model writes is not checked for promises | end to end for the reply line and "online", mocked for the rest |

### 3.3 Languages (P2A, P2B, P2D, P2E)

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| The widget in twenty visitor languages, with a selector | Persian only until the Super Admin publishes more | English and Turkish until then | all six; both call widgets | each language Off, Preview or Published by the Super Admin (all off); for the call widget also in the platform's own list; the workspace may take fewer | `widget_visitor_languages` | Super Admin → Widget Settings → Widget templates → Visitor languages; for the call widget also Super Admin → Call Center → Languages; Widget → Appearance → Widget language; Call Center → Settings → Languages | A change of language keeps the draft, a message on its way and a file being sent, each once; a language in preview changes no public answer; taken back, the next page speaks as before; no word cut off at five widths. `e2e/widgetLanguagesFullStack.spec.ts`, `e2e/widgetLanguages.spec.ts`, `e2e/callWidgetLanguages.spec.ts`, `widgetVisitorLanguages449.pg` | 17 packs are machine-written and unread by a native speaker; no Traditional Chinese | chat: end to end; call widget: mocked |
| Two-way translation of a chat | yes | yes | all six | per conversation, by the operator, off | `ai_message_translation`, with AI Assistant | Inbox → a website conversation → Translate → Turn on | Each side reads its own language, and the operator sees both texts of a message, their own language first and the other under it (one at a time for who chooses so); a reply is seen before it goes; a correction asks no model again; when no model answers, or the credit is used up, only the operator's own click sends the original; one bill each. `e2e/messageTranslationFullStack.spec.ts`, `translationBilling.pg`, `sendTranslated.pg` | website conversations only; not in the iPhone and Android apps | end to end, the AI a stand-in |
| The workspace's own texts and articles in several languages | yes | yes | all six; both call widgets | none: visitors read a translation once it is published | `content_translation`; with `widget_visitor_languages` for more than the region's languages; AI Translate needs AI Assistant | Widget → Translations; Knowledge Base → an article → Translations | By hand and with AI Translate, which first says how much it will ask and then waits for the press; drafts stay inside until reviewed; after a change only what changed is asked and charged; without the key the originals are back and everything is kept. `e2e/contentTranslationFullStack.spec.ts`, `e2e/widgetContentLanguages.spec.ts`, `contentTranslation*.pg`; the call widget's: `e2e/callWidgetBehaviour.spec.ts` | the help center's own web pages stay in the original; after a change of the original's words the published translation goes on, marked for the owner, and after a change of a number, price, date, link or code in it visitors read the original until the translation is published again (`P2D.md` §5.1) | chat: end to end, the AI a stand-in; call widget: mocked |
| The AI answers in the visitor's language | yes | yes | all six | "Languages the assistant answers in", off | `ai_multilingual_answers`, with AI Assistant; languages Published | AI Agent → Personality & behavior → Languages the assistant answers in | A German question answered from an article in the workspace's language, price and link exact; greeting, answer and hand-over in Arabic or German in each of the six; asking for a person works even when the reading of the message fails. `e2e/multilingualAnswersFullStack.spec.ts`, `multilingualAi449e.pg`, `understandingBilling.pg`, `src/test/ai-agent/multilingual/` | how well a real model writes and finds across languages is not known | end to end, the AI a stand-in |
| The reply e-mail in the visitor's language | yes | yes | an e-mail | "Mail visitors in their widget's language", per brand, off | `visitor_mail_languages`; languages Published | Super Admin → Widget Settings → Widget templates → Visitor languages; the texts: Super Admin → Branding → Email templates | Queued, sent, tried again and unsubscribed from in one language, with nothing the visitor typed. `visitorMailLanguage449e.pg`; the switch and the texts in a browser: `e2e/multilingualAnswersFullStack.spec.ts` | no mail has left this machine; machine-written texts | built locally, the mail provider a stand-in |

### 3.4 Forms and guided flows (P3)

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| The workspace's own forms: before a chat, in a left message, inside a chat | yes | yes | all six | none: a form is asked once it is saved and on | `advanced_forms` | Widget → Pre-chat → Your own forms; Inbox → Send a form; the answers: Form answers, beside the chat and on the contact's page | Built and filled in by the keyboard alone; every kind of field, Persian dates included; a cut upload and a lost answer end in one submission; without the key the widget asks for no file of it. `e2e/formsFullStack.spec.ts`, `widgetFormsRoutes.pg`, `widgetForms450.pg`, `src/test/widget/forms/` | 15 fields, 20 options, 20 forms for the chat; a pre-chat form cannot ask for a file; the phone apps show a form's text and cannot send one; answers are kept until the retention row is turned on | end to end |
| Guided flows: choices, cards, forms, departments, the AI, a ticket, a person | yes | yes | all six | none: a flow runs once it is published and something starts it | `visitor_flows`; `advanced_forms` for a form step, AI Assistant for an AI step | Widget → Guided flows; what starts one: Quick topics, the contact card, Smart actions → Start a guided flow, a question of Knowledge Base → Q&A | Returns to a person, technical support to a left message; browsing writes nothing; two taps, a lost answer and a second tab are one move; published anew while somebody is inside, they finish what they began; another visitor's run is refused. `e2e/flowsFullStack.spec.ts`, `widgetFlowsRoutes.pg`, `widgetFlows450b.pg`, `flowModule` | 20 flows of 60 steps; an AI step was not run with an answering AI in a browser | end to end |
| A consent question in the widget | withdrawn | withdrawn | none | – | – | – | – | withdrawn by the owner on 2026-12-26 (`OWNER_DECISIONS.md`, 12); nothing of it is in the tree | not attempted |

### 3.5 Shopping in the chat (P4)

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Product cards | yes; run with WooCommerce | yes; run with OpenCart | all six | "Product cards", off | `widget_product_cards`, with `commerce`, `commerce_catalog` and AI Assistant | Widget → Shopping → Shopping in the chat → Product cards | A price that changed is read and confirmed again; sold out says so; a price the owner hides leaves the server nowhere; another visitor reads nothing of it. `e2e/shopFullStack.spec.ts`, `widgetShopRoutes.pg`, `shopConfig` | WooCommerce cards show no price until plugin 1.3.0 is published, which Widget → Shopping and the store's guide say; in a store of several languages the name is in the visitor's: OpenCart today, WooCommerce from 1.3.0 with a multilingual plugin that answers WPML's hook (tried with a stand-in of it only) | end to end, the store and the AI stand-ins |
| Add to cart, in the store's own cart | yes | yes | all six | "Add to cart", off; and the store plugin's own setting, off | `widget_cart`, with `widget_product_cards` | Widget → Shopping → Shopping in the chat → Add to cart; the plugin's settings page in the store | In real WooCommerce 9.4.0 and OpenCart 4.1.0.4, 4.1.0.0 and 3.0.5.1: two clicks are one line, a lost answer and a page left in the middle never add twice, and the store's own page shows it. `e2e/shopRealStore.spec.ts`, `e2e/shopFullStack.spec.ts`, both plugins' `tests/integration/run.sh` | no run had the store, our server and the AI real at the same time; the real-store runs are by hand; both plugins' own suites, with a cart kept in memory, run in CI (`store-plugins.yml`, not yet run on GitHub) | end to end in parts; **blocked** in production until WooCommerce 1.3.0 and OpenCart 1.2.0 are signed and published |
| Discount codes | yes | yes | all six | "Discount codes", off; each code has a switch of its own | `widget_coupons`; AI Assistant for the AI's part | Widget → Shopping → Your discount codes; Inbox → Send a discount code | The AI answers a discount question with the real code, and one the model makes up is not said; a code that ended is not shown any more; where the browser refuses the copy it can be selected. `e2e/shopFullStack.spec.ts`, `widgetShop451.pg`, `src/test/widget/shop/` | 50 codes; what stops the AI from inventing one is a list of words | end to end, the AI a stand-in |

### 3.6 Tickets (P5), and what a visitor can do with their chat (P6)

Every row here is set in Widget → Tickets or in Widget → Chat tools.

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A ticket with a subject and a reference, from the chat, home, the visitor's list, a guided flow or while the team is away | yes | yes | all six | "How visitors open a ticket": Off (the default), Beside the chat, or Tickets first while the team is away | `widget_tickets`, with the chat module; `visitor_flows` for the flow step | Widget → Tickets | A lost answer, a page loaded in the middle and two tabs end in one ticket; a chat becomes the ticket where it stands; resolved, it opens again by a reply; closed, it offers a follow-up; no row of the platform's support, no call to WHMCS and no mail comes of it. `e2e/ticketsFullStack.spec.ts`, `visitorTickets452.pg`, `visitorTicketRoutes.pg`, `tickets/`, `ticketsConfig` | one open ticket per visitor and one file per form; it counts as one conversation, none when a chat becomes it; the AI does not answer it; no mail to the team or to the visitor; it closes for quiet as every chat does; the phone apps show it as an ordinary chat | end to end |
| "My tickets" in the widget | yes | yes | all six | the same | the same | the same | The visitor reads the state and answers in the ticket's own thread; not another visitor's by its reference, its conversation or the same address, here or at another customer. The same files | the visitor is known by the widget's own session, so another browser does not list it; that the list follows at once over the realtime connection was not seen (the test stack has none, the widget asks) | end to end |
| The chat menu | yes | yes | `default`, `intl`; `t1` and `t2` and their `-intl` have one of their own, and the key adds the language to it | "Chat menu", off | `widget_chat_menu`; `widget_visitor_languages` for the language | Widget → Chat tools | By the keyboard, and on a phone; what the plan or the workspace turns off is not in it. `e2e/chatControlsFullStack.spec.ts`, `e2e/widgetChatMenu.spec.ts`, `controls/` | – | end to end |
| The chat in a separate window | yes | yes | all six | "Chat in a separate window", off | `widget_chat_window` | Widget → Chat tools | The same visitor's same chat with what was typed in it; refused by the browser, it is said and the chat stays; a strict content policy; a reload; one ring for one message in however many tabs. `e2e/chatControlsFullStack.spec.ts`, `e2e/widgetChatWindow.spec.ts`, `e2e/webkitChatWindow.spec.ts` (WebKitGTK) | not on phones; not while a call is live; a file or a voice note waiting in the composer cannot go along | end to end |
| "End chat", by the visitor | yes | yes | all six | "“End chat” button", off | `widget_end_chat` | Widget → Chat tools | A question first; two tabs end it once; closing, minimising, Escape and a reload end nothing; an answer after the end brings the chat back; the team reads who ended it. `e2e/chatControlsFullStack.spec.ts`, `chatControls453.pg`, `chatControlsRoutes.pg` | refused during a call | end to end |
| The conversation printed, or saved as PDF | yes | yes | all six | "Print or save as PDF", off | `widget_chat_export` | Widget → Chat tools | Every message the visitor reads, over several pages, as text that can be selected; no note of the team, id or address in it. `e2e/chatControlsFullStack.spec.ts`, `e2e/widgetChatPrint.spec.ts` | through the browser's own print window, which makes the PDF; the newest 500 messages; pictures and files by name | end to end |
| The rating as stars, faces or numbers | yes | yes | all six | "Look of the rating": Your template's own until another is chosen | `widget_rating_styles` | Widget → Chat tools | Each look in each template, rated once from two tabs. `e2e/chatControlsFullStack.spec.ts`, `controlsConfig` | the same 1 to 5 is stored whatever the look | end to end |
| The conversation by e-mail | off | off | all six | the platform's visitor mail, then the workspace's switch | `widget_transcript_email`, not in the plan editor | none: the switch is not shown | With the platform's switch turned on inside the tests only: `visitorTranscriptMail` | `VISITOR_EMAIL_FEATURES_ENABLED` in `shared/visitorEmail.ts` is false and stays so until the owner says otherwise | built locally; off by policy |
| One reminder to rate, by e-mail a day later | off | off | an e-mail | as above | `widget_rating_reminder`, with AI Assistant; not in the plan editor | none: the switch is not shown | The same way: `ratingReminder.pg` | the same; only a chat the AI solved | built locally; off by policy |

**P7, to be filled after its merge**

| Capability | WebYar | RESPOK | Templates | Flag or own switch | Plan key | Panel path | Verified | Limit | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P7: a voice or video call from the chat | to be filled after the merge | | | | | | | | |
| P7: a callback request from the chat | to be filled after the merge | | | | | | | | |
| P7: the visitor shares their screen | to be filled after the merge | | | | | | | | |
| P7: the operator shares their screen | to be filled after the merge | | | | | | | | |

### 3.7 Not looked at by anyone

- A real AI model: every translation and every answer in the tests comes from a stand-in (`e2e/harness/fakeAiRuntime.ts`).
- Safari, an iPhone, an Android phone. `e2e/webkitWidgets.spec.ts` runs WebKitGTK on a desktop, which shares Safari's engine
  and is not Safari; the separate window ran there too (`e2e/webkitChatWindow.spec.ts`). Firefox was not run at all.
- A screen reader. Names, roles, live texts and the way of the focus are checked by tests only.
- The words of 17 languages, by somebody who speaks them: Arabic, German, French, Spanish, Italian, Portuguese, Dutch,
  Russian, Ukrainian, Polish, Hindi, Chinese, Japanese, Korean, Hebrew, Indonesian, Urdu.
- The drawn widget for English left over in Arabic's, Cyrillic's and the other scripts is looked for by a test
  (`e2e/harness/leftoverWords.ts`); in the seven languages written in Latin letters nothing looks for it on the screen.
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
| Discount codes | owner, admin; "Send a discount code": Inbox roles | `/api/widget-coupons/:workspaceId`, `…/sendable`; `send-message` with `coupon_id` | `POST /shop/coupon` |

### 3.9 Open faults

Two independent reads of the code on 2026-12-27 found some thirty, and a third confirmed each in the code. One of those this
work can repair is open; it waits for the owner's number (`ROLLOUT.md`, decision ۱۴). Smaller limits are in the phase documents.

| What a person sees | Where |
| --- | --- |
| The core runtime grew by 27.7 KB and no limit watches it (§2.3) | `BUDGETS.chat` in `templateRules.test.ts` |

Repaired on the same day, each held by a test that fails without the repair:

| What was wrong | What holds it now |
| --- | --- |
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
| A Q&A question could not start a guided flow | `flows/questionFlow`, `panel/widgetFlows/questionFlow`, `qnaQuestionFlow450c.pg` |
| Product names came in the store's default language; nobody was told that WooCommerce cards have no price yet | `shop/shopCards`, `widgetShopRoutes.pg`, `ProductLanguageTest`, `shopSection`, `pluginGuides` |
| 22 of 31 breakages of the shop side's cart were noticed by no unit test | `StoreCartTest`, `cart-shop.php`: all 31 are noticed |

## 4. Change list by area

`git diff --shortstat 1608381a..6d7f5602`: 1,134 files, +162,267 / −9,316. No file was deleted.

| Area | New | Changed |
| --- | --- | --- |
| Chat widget, `public/widget/` | `runtime-{home,lang,form,flow,shop,ticket,menu,print}.{js,css}`, `runtime-{queue,window}.js` | `loader.js`, `runtime.js`, `runtime-{chat,ext,kb,late}.js`, `runtime.css`, `smart-engine.js`, every `presentation-*` renderer, sheet and skin |
| Call widget, `public/call-widget/` | `runtime-i18n-content.js` | `l.js`, `runtime.js`, `runtime.css`, `presentation-default.{js,css}`, `presentation-default-panel.{js,css}`, `presentation-intl.css` |
| Rules both sides share, `shared/` | `widget{HomeCards,Booking,StarterPresets,Forms,Flows,Shop}.ts` and their words, `replyEstimate.ts`, `visitorLanguages.ts`, `visitorLanguagePack.ts`, `visitorPacks/*.json` (17), `visitorLanguageReview.{ts,json}`, `messageTranslation.ts`, `translation{Language,Protect}.ts`, `content{Translation,Units}.ts`, `answer{Facts,Language,LanguageRequest}.ts`, `ai{AnswerLanguages,FixedLines,HumanRequestPhrases}.ts`, `visitorMailWords.ts`, `visitorWidgetPlanKeys.ts`, `publicLink.ts`, `asciiDigits.ts`, `visitorTickets.ts`, `widgetTicketWords.ts`, `widgetControls{,Words}.ts`, `ratingMailWords.ts` | `chatTemplateCatalog.ts`, `widgetTeam.ts`, `adminTrail.ts`, `ai/types.ts`, `commerce/types.ts` |
| Server, the widget: `server/services/widget/` | `flows/`, `forms/`, `shop/`, `tickets/`, `controls/`, `homeCardImages.ts`, `replyEstimate.ts`, `booking.ts`, `visitorLanguages.ts`, `visitorWords.ts`, `contentTexts.ts`, `visitorContentTexts.ts`, `answerLanguage.ts`, `openConversation.ts`, `visitorMessage.ts`, `chatGate.ts`, `visitorReplies.ts`, `visitorContactDetails.ts` | `configSnapshot.ts`, `entitlements.ts`, `availability.ts`, `customerAvailability.ts`, `identityMerge.ts`, `manifest.ts`, `security.ts`, `smartEngagement.ts`, `smartOpening.ts`, `trackingPrivacy.ts` |
| Server, translation | `server/services/translation/` (messages), `server/services/contentTranslation/` (own texts, with a `kinds/` file per kind), `server/services/knowledge-base/contentOverlay.ts`, `server/services/callCenter/widgetContent.ts` | `server/services/knowledge-base/widget{Search,Suggest}.ts`, `server/services/callCenter/settings.ts` |
| Server, the AI: `server/services/ai-agent/` | `answerLanguages.ts`, `answerCheck.ts`, `understand.ts`, `knowledgeLanguages.ts`, `messageLanguage.ts`, `fixedLines.ts`, `ownerText.ts`, `visitorAiLocale.ts`, `engine/understandingStep.ts`, `actions/personPromiseLanguages.ts`, `commerce-tools/{shopCards,couponIntent}.ts`, `runtime/automationTexts.ts` | 63 files: the stages in `engine/`, `retrieval*.ts`, `prompt*.ts`, `intro.ts`, `handoffPolicy.ts`, `humanRequest.ts`, `replyLanguage.ts`, `responder.ts`, `runtime/`, `commerce-tools/{runner,directRunner,intent}.ts` and more |
| Server, mail | `server/services/visitorMailLanguage.ts`, `server/services/email/{visitorMail,deliveryChecks}.ts`, `server/services/visitorRatingReminder.ts` (off by policy) | `server/services/visitorReplyEmail.ts`, `server/services/email/{index,layout,templateAdmin,templateCatalog}.ts` |
| Server, stores | `server/services/commerce/cartAuthorization.ts` | `server/services/commerce/connectors/{woocommerce,opencart}.ts`, `server/services/commerce/productIndex.ts` |
| Server, the rest | `server/lib/turns.ts` | `chatRouting.ts`, `chatRoutingPrechat.ts`, `privacy/{anonymizer,exporter,subject}.ts`, `storage/keys.ts`, `realtime/publish.ts`, `channels/clientMessageMetadata.ts`, `channels/telegram/settings.ts`, `ai/index.ts` (all in `server/services/`), `server/index.ts`, `worker/index.ts` |
| Routes, `server/routes/` | `widgetForms.ts`, `widgetVisitorForms.ts`, `widgetFlows.ts`, `widgetVisitorFlows.ts`, `widgetShop.ts`, `widgetCoupons.ts`, `contentTranslations.ts`, `adminVisitorLanguages.ts`, `adminWidgetBooking.ts`, `widgetTickets.ts`, `widgetControls.ts`, `ai-agent/{translation,answerLanguages}.ts` | `widget.ts`, `widgetSettings.ts`, `callWidget.ts`, `callCenter.ts`, `conversations.ts`, `contacts.ts`, `kb.ts`, `adminWidgetCatalog.ts` and more |
| Plan switches | `shared/visitorWidgetPlanKeys.ts` | `server/services/billing/capabilityRegistry.ts`, `src/lib/capability-i18n.ts`, `src/pages/admin/PlansPage.tsx`, `src/pages/app/billing/account/PlanFeatures.tsx` |
| Panel | `src/features/{widgetForms,widgetFlows,widgetShop,contentTranslation,widgetTickets,chatControls}/`, `src/pages/app/TranslationsPage.tsx`, `src/pages/app/ai-agent/persona/AnswerLanguagesSection.tsx`, `src/components/app/widget/{HomeCardsEditor,BookingLinkSetting,ReplyEstimateSetting,WidgetLanguageSetting,LockedWidgetFeatures}.tsx`, `src/components/inbox/translation/`, the new hooks in `src/hooks/`, the API clients in `src/lib/` | `src/App.tsx`, `src/pages/app/{WidgetPage,InboxPage,KnowledgeBasePage}.tsx`, `src/pages/app/knowledge/ArticleEditorPage.tsx`, `src/pages/app/call-center/SettingsPage.tsx`, `src/mobile/MobileConversationPage.tsx`, `src/components/app/widget/{TemplateChoiceCard,TemplateOptionsFields,WidgetLivePreview,AvailabilitySection}.tsx`, `src/lib/widget/smart*`, `src/integrations/supabase/types.ts`, `src/features/plugins/` |
| Super Admin | `src/components/admin/widget/{VisitorLanguagesSection,VisitorLanguageChecks,VisitorLanguagePreview,VisitorMailSwitch,BrandBookingSection}.tsx` | `src/pages/admin/{WidgetSettingsPage,PlansPage,BrandingPage,CallCenterPage}.tsx`, `src/components/admin/EmailTemplatesTab.tsx` |
| Panel words | `src/i18n/{widgetHome,visitorLanguages,messageTranslation,contentTranslation,contentTranslationHelp,aiAnswerLanguages,widgetForms,widgetFlows,widgetShop,widgetTickets,chatControls}.ts` | `src/i18n/locales/{en,fa,tr}.ts`, `src/i18n/widgetCatalog.ts`, `src/i18n/plugins/` |
| Store plugins, not published | WooCommerce 1.3.0: `plugins/webyar-woocommerce/src/Cart/`; OpenCart 1.2.0: `plugins/webyar-opencart/core/Cart{,Authorization,Ledger,Probe}.php` | their settings pages, product readers, widget loaders and translations |
| Database | `database/migrations/448` to `453` (§5) | – |
| Build and tools, `scripts/` | `build/widget{Locales,LayoutPrint}.mjs`, `widget-packs.mjs`, `visitor-language-review.mjs`, `widget-budget-report.mjs`, `widget-demo-content.mjs`, `build-plugin-test-packages.mjs`, `plan-home-cards.mts` | `widget-hash.js`, `call-widget-hash.js`, `build/runtimeLocales.mjs`, the two plugin zip scripts, `plugin-release-signature.mjs`, `vite.config.ts` |
| CI | `.github/workflows/{widget-language-matrix,store-plugins}.yml` | `.github/workflows/ci.yml` |
| Tests | 379 files changed or added in `src/test/`, 43 in `e2e/` | |
| Documents | `docs/visitor-widget/`, `docs/operations/visitor-widget-progress.md` | `docs/operations/WIDGET_{CONFIG_CACHE,TEMPLATE_RULES}.md`, `docs/WIDGET_PUBLIC_API.md`, `docs/DATA_RETENTION_AND_SEO_STORAGE.md`, `docs/commerce/{WOOCOMMERCE,OPENCART}.md`, `docs/call-widget-handoff/IMPLEMENTATION_NOTES.md` |

## 5. Migrations

None has been applied to a live database. All are additive and can run twice; the order, the dry runs and the checks are in
`ROLLOUT.md`.

| File in `database/migrations/` | Adds | Writes rows |
| --- | --- | --- |
| `448_widget_first_impression.sql` | `widget_settings.home_cards`, `.reply_time_estimate_enabled`; the function `widget_reply_estimate()` | no |
| `449_widget_visitor_languages.sql` | `widget_edition_settings.visitor_languages`, `widget_settings.widget_languages`; the tables no longer hold the call widget's default language to English, Persian and Turkish | no |
| `449b_message_translation.sql` | the tables `conversation_translation_settings` and `message_translations`, `profiles.chat_reading_language`, their functions and triggers | no |
| `449c_widget_booking_language_preview.sql` | `booking_url` on `widget_settings` and on `widget_edition_settings`; a language may be in preview | no |
| `449d_content_translations.sql` | the tables `workspace_content_translations` and `content_translation_units`, their functions; triggers that drop the translations of a deleted text | no |
| `449e_multilingual_ai_and_visitor_mail.sql` | `ai_agent_settings.multilingual_answers`, `.answer_languages`; `widget_edition_settings.visitor_mail_languages` | 34 e-mail templates (17 languages, both editions), where missing |
| `450_widget_forms.sql` | the tables `widget_forms` and `widget_form_submissions` | one retention rule, off (730 days) |
| `450b_widget_flows.sql` | the tables `widget_flows`, `widget_flow_revisions` and `widget_flow_runs`, their functions and triggers | one retention rule, off (180 days) |
| `450c_qna_question_starts_a_flow.sql` | `ai_agent_qna.flow_id` | no |
| `451_widget_shop.sql` | `widget_settings.shop_cards_enabled`, `.shop_cart_enabled`, `.shop_coupons_enabled`; the table `workspace_coupons` | no |
| `452_visitor_tickets.sql` | `widget_settings.ticket_mode`, `.ticket_form`; the table `visitor_tickets`; the functions `visitor_live_conversation` and `visitor_ticket_create`; `ensure_active_conversation`, which every new conversation goes through, also finds a visitor's open ticket; a flow may end in a ticket | no |
| `453_visitor_chat_controls.sql` | seven columns of `widget_settings`; the table `visitor_rating_reminders`; the functions of a visitor's end, the transcript and the reminder | 6 e-mail templates (`visitor_rating_reminder`, three languages, both editions), where missing |
| `454` (P7) | to be filled after the merge | |

## 6. New settings

No new environment variable, and no feature flag. Every setting starts off or empty.

| Who | Where | In the Persian panel | Kept in |
| --- | --- | --- | --- |
| Super Admin | Plans → the plan → New widget and chat features (22 switches; the two e-mails of P6 are not listed) | پلن‌ها ← پلن ← امکانات جدید ویجت و گفتگو | `billing_plans.entitlements` |
| Super Admin | Widget Settings → Widget templates → Visitor languages | تنظیمات ویجت ← قالب‌های ویجت ← زبان‌های بازدیدکننده | `widget_edition_settings.visitor_languages` |
| Super Admin | the same card → Mail visitors in their widget's language | ایمیل بازدیدکننده به زبان ویجت او باشد | `widget_edition_settings.visitor_mail_languages` |
| Super Admin | Widget Settings → Widget templates → Booking link (the brand's own) | لینک رزرو وقت | `widget_edition_settings.booking_url` |
| Super Admin | Branding → Email templates: the visitor's reply notice in 17 more languages | برندینگ ← قالب‌های ایمیل | `email_templates` |
| Super Admin | Call Center → Languages: the default and the ones workspaces may take (now up to twenty) | مرکز تماس ← زبان‌ها | `platform_call_center_settings.widget_default_locale`, `.widget_available_locales` |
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
| Owner, admin | Widget → Translations; an article → Translations | ترجمه‌ها | `workspace_content_translations` |
| Owner, admin | AI Agent → Personality & behavior → Languages the assistant answers in | دستیار هوشمند ← شخصیت و رفتار ← زبان‌های پاسخ دستیار | `ai_agent_settings.multilingual_answers`, `.answer_languages` |
| Operator | Inbox → a website conversation → Translate; You read | صندوق ورودی ← ترجمه؛ شما می‌خوانید | `conversation_translation_settings`, `profiles.chat_reading_language` |
| The store's admin | the plugin's settings: Let visitors add products to their cart from the chat | مشتری بتواند از داخل گفتگو محصول را به سبد خریدش اضافه کند | the store |

## 7. After the merge of P7

1. Run the command of §2.1 again on the merged tree. It fills every table; a file it does not know is listed with "moment not
   written down yet": write its moment into `MOMENTS` in `payload.mjs`, from the code that asks for it.
2. Add P7's options to "everything on" in `payload-config.mjs`, and to `moments.mjs` a step for each new file, those of P5 and P6
   included (§2.11), and run both.
3. Fill in the four rows of P7 in §3.6, the last row of §5, the new rows of §3.8, §4 and §6, and the figures written by hand: §1, the
   least room in §2.10 and the counts in §2.11 and §4. The twenty-four keys become twenty-six; the two of the e-mails stay out of the
   plan editor while `VISITOR_EMAIL_FEATURES_ENABLED` is false.
4. Run the twenty-language check of both widgets on the merged tree. `shared/visitorLanguageReview.json` is out of date in this tree
   already (`node scripts/visitor-language-review.mjs --check` says so): P6 and the repairs were measured apart. Until it is made anew,
   three of its tests fail.
5. Measure the first open again after anything that moves code out of the core runtime (§3.9).

## 8. Test runs

Run for this document on 2026-12-27. Rows 2 to 4 are from before P5 and P6 came in, the others of this tree:

| Run | Result |
| --- | --- |
| `payload.mjs` on both trees | no error: `/config` with everything off is the text of before, and no size limit that existed was changed |
| `moments.mjs`, Chromium, six templates, three times each | every step as listed (§2.11) |
| `help-search.mts`, Chromium, `default` and `intl`, twenty languages, five widths (320 to 1440 px), four states of the search | fine, 800 screens |
| `npx vitest run src/test/widget/templateRules.test.ts src/test/widget/configBaseline.test.ts` | 120 passed |
| `node scripts/widget-budget-report.mjs` | the figures of the tables above; nothing over its limit |
| `ROLLOUT.md` §5 on an empty PostgreSQL 16 with the 412 files before 448: the dry run, the run, a second run, the checks of 5.5 and the queries of §9 and §12 | 12 files applied, then none; 40 e-mail templates and 2 retention rules more, 12 tables, 424 in the ledger; every query runs |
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

The complete suites on the merged tree are the lead's last step and are not in this file yet. Two more complete runs on 2026-12-27, by the lead of this work, not repeated here:

| Run | Result |
| --- | --- |
| Every database suite on the tree after P4 | 204 files, 2,381 passed; `aiKbTailMigrationCompatibility.pg.test.ts` needs a database nothing ran on before, and passed on one (6) |
| The tree after P4 with `main` of 2026-12-26 (16 commits), merged on this machine only | no conflict, both typechecks clean; 31,052 unit tests passed and 1 failed: `shopCart`, because the widget takes the focus back 200 and 300 ms after it opens (`runtime.js`, a fault older than this work, repaired since: §3.9) |

The figures are the ones the test runner printed; the exit code was not written down for every run.
