# Help articles for the new chat widget features (drafts)

Articles for the help center of each brand, about what a workspace owner can do
with phases P1 to P4. `webyar/` is Persian, `respok/` is English; the two
folders have the same files with the same slugs. Every article is a draft
(`status: draft`). No code, migration or deploy reads, seeds or publishes this
folder.

## The articles

| File | Slug | Plan switch | Phase |
| --- | --- | --- | --- |
| `home-cards.md` | `widget-home-cards` | `widget_home_cards` | P1 |
| `quick-topics.md` | `widget-quick-topics` | `widget_quick_topics` | P1, P2C |
| `booking-page.md` | `widget-booking-page` | `widget_booking_page` | P2C |
| `help-search.md` | `widget-help-search` | `widget_help_search` | P1 |
| `reply-time.md` | `widget-reply-time` | `widget_reply_estimate` | P1 |
| `queue-place.md` | `widget-queue-place` | `widget_queue_place` | P1 |
| `visitor-languages.md` | `widget-visitor-languages` | `widget_visitor_languages` | P2A |
| `content-translation.md` | `translate-widget-content` | `content_translation` | P2D |
| `message-translation.md` | `translate-conversations` | `ai_message_translation` | P2B |
| `ai-languages.md` | `ai-answer-languages` | `ai_multilingual_answers` | P2E |
| `visitor-mail-languages.md` | `reply-email-language` | `visitor_mail_languages` | P2E |
| `forms.md` | `widget-forms` | `advanced_forms` | P3A |
| `guided-flows.md` | `widget-guided-flows` | `visitor_flows` | P3B |
| `product-cards.md` | `chat-product-cards` | `widget_product_cards` | P4 |
| `cart.md` | `chat-add-to-cart` | `widget_cart` | P4 |
| `coupons.md` | `chat-discount-codes` | `widget_coupons` | P4 |
| `index.md` | `chat-widget-features` | the sixteen above on one page | |
| `super-admin-plan-switches.md` | `plan-widget-features` | for the Super Admin; never in the public help center | |

## The form

An article is what the Knowledge Base editor holds: a title, a slug, an
excerpt, a category and a text with headings, bold, lists and links (the editor
has no tables and no pictures). The front matter is the one of the demo's
articles (`scripts/widget-demo-content.mjs`), with `slug` and `excerpt` added.

- A name in **bold** is a name on the screen, spelled as the screen spells it.
  `src/test/widget/widgetHelpArticles.test.ts` looks each one up in the panel's
  texts of that language, so a renamed button fails there. Change the article
  together with the screen.
- What a visitor reads in the widget is in quotation marks, and so is the title
  of another article.
- No price, plan limit, model name, person, e-mail address or phone number.
  What a plan gives belongs to the pricing page.

## Publishing, by hand, after the owner has read them

1. Wait until at least one plan on sale has the article's switch: until then it
   describes something nobody can turn on.
2. Some articles wait for more than the switch:
   - `product-cards.md` and `cart.md`: the store plugins that show prices and
     fill the cart (WooCommerce 1.3.0, OpenCart 1.2.0) are released.
   - `visitor-languages.md`, `content-translation.md`, `ai-languages.md` and
     `visitor-mail-languages.md`: the Super Admin has published more languages
     than the platform's own. WebYar is Persian only by default, so its four
     articles wait until the owner publishes a second language.
   - The list of open faults (`../EVIDENCE.md` §3.9) says what is not repaired
     yet. Two of them touch an article. No. 6: automatic messages are not
     translated; `ai-languages.md` and `content-translation.md` say so under
     their limits, and that line goes when it is repaired. No. 8: the names on
     an OpenCart store's cards are in the store's default language; no article
     says it, so add it to `product-cards.md` if it is still so.
3. In the platform's own workspace open **Knowledge Base → New article**. Copy
   the title, the slug, the excerpt and the text, choose the category, and
   publish.
4. Publish `index.md` last, with the articles that are not out yet taken off
   its list. Its links are files here: replace each with the article's address,
   `/help/<language>/a/<slug>`.
5. Keep `super-admin-plan-switches.md` for the people who run the platform.

## Still to write: P5 to P7

Their screens are not merged yet, so nothing is written about them. File names
are proposals; what each article says follows the merged code, not this list.

| Phase | Article | What it answers |
| --- | --- | --- |
| P5 | `tickets.md` | Letting visitors open a ticket from the chat, from a guided flow and while the team is away; a ticket or a left message, or both |
| P5 | `my-requests.md` | What visitors see of their requests: the state, replies, files, opening one again, and why the reference alone opens nothing |
| P5 | `ticket-inbox.md` | Answering, assigning and closing tickets in the Inbox; internal notes |
| P6 | `chat-menu.md` | The menu of a chat: sound, language, earlier chats, ending the chat; closing the widget does not end it |
| P6 | `separate-window.md` | The chat in a window of its own |
| P6 | `save-as-pdf.md` | Saving a conversation as a PDF, and what is not in it |
| P6 | `transcript-by-email.md` | Only if the owner turns it on: visitor mail other than the reply notice is off today (`shared/visitorEmail.ts`) |
| P6 | `ratings.md` | Stars, faces or numbers, and the reminder for an unrated chat (off by default) |
| P7 | `calls-from-chat.md` | Voice and video from the chat, for workspaces with the call center |
| P7 | `callback.md` | Asking to be called back, and answering such a request |
| P7 | `screen-sharing.md` | Sharing a screen in a call, both ways, and how it stops |

Articles above that change with them:

- `index.md` and `super-admin-plan-switches.md`: the new switches (the second
  one says how many there are).
- `booking-page.md`: a callback request where there is no booking page (P7).
- `guided-flows.md` and `forms.md`: a ticket where today there is only the
  leave-a-message form (P5).
- `quick-topics.md`: a topic that opens a ticket or a call, if one is added.
