# Help articles for the new chat widget features (drafts)

Articles for the help center of each brand, about what a workspace owner can do
with phases P1 to P7. `webyar/` is Persian, `respok/` is English; the two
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
| `tickets.md` | `widget-tickets` | `widget_tickets` | P5 |
| `chat-menu.md` | `widget-chat-menu` | `widget_chat_menu` | P6 |
| `separate-window.md` | `widget-separate-window` | `widget_chat_window` | P6 |
| `end-chat.md` | `widget-end-chat` | `widget_end_chat` | P6 |
| `save-as-pdf.md` | `widget-save-as-pdf` | `widget_chat_export` | P6 |
| `rating-looks.md` | `widget-rating-looks` | `widget_rating_styles` | P6 |
| `transcript-by-email.md` | `widget-transcript-by-email` | `widget_transcript_email` | P6 |
| `rating-reminder.md` | `widget-rating-reminder` | `widget_rating_reminder` | P6 |
| `calls-from-chat.md` | `widget-calls-from-chat` | `widget_call_actions` | P7 |
| `screen-sharing.md` | `call-screen-sharing` | `call_screen_share` | P7 |
| `product-cards.md` | `chat-product-cards` | `widget_product_cards` | P4 |
| `cart.md` | `chat-add-to-cart` | `widget_cart` | P4 |
| `coupons.md` | `chat-discount-codes` | `widget_coupons` | P4 |
| `index.md` | `chat-widget-features` | the twenty-six above on one page | |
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
   - `transcript-by-email.md` and `rating-reminder.md`: the platform sends
     visitors such mail (`VISITOR_EMAIL_FEATURES_ENABLED` in
     `shared/visitorEmail.ts`, off today). Until then their switches are not
     shown anywhere. Take the links to `transcript-by-email.md` out of
     `save-as-pdf.md` too, and the two lines out of the Super Admin's article
     that say they are not in the list, once they are.
   - The list of open faults (`../EVIDENCE.md` §3.9) says what is not repaired
     yet. None of them touches an article today.
3. In the platform's own workspace open **Knowledge Base → New article**. Copy
   the title, the slug, the excerpt and the text, choose the category, and
   publish.
4. Publish `index.md` last, with the articles that are not out yet taken off
   its list. Its links are files here: replace each with the article's address,
   `/help/<language>/a/<slug>`.
5. `tickets.md` is for both sides: what visitors do, and what the team does
   with a ticket in the Inbox.
6. Keep `super-admin-plan-switches.md` for the people who run the platform.
