# Demonstrations: recommended configurations and draft content

Two sets. Both are recommendations: no code, migration or deploy applies, seeds
or publishes anything of this folder, and nothing of it is a customer's
default. Every feature of this work stays off on every plan until the Super
Admin turns it on, with or without these files.

| Set | Files | For |
| --- | --- | --- |
| A sample store | `webyar.json` (Persian), `respok.json` (English) | A workspace made for a demonstration: everything of P1 to P7 at once (part 1) |
| The platform's own widget | `config.json`, `webyar-fa/`, `respok-en/` | The widget on webyar.ai and the one on respok.app (part 2) |

## 1. The sample stores

`webyar.json` and `respok.json` are one configuration each, in the brand's
language, with the same parts. The store, its articles, orders and codes are
invented: no person, address, phone number, price, link or picture, and no
consent question anywhere (owner decision 12).

### Entering one, by hand

Use a workspace made for the demonstration, never a customer's. A test
installation is best, because the templates, the visitor languages and the mail
switch of step 1 belong to the whole platform. (The languages and the mail reach
only plans that have their switches, so only the plan made here.) Keep the
order: each step needs the ones before it. A name like `{{flow.returns}}` in a
file stands for the thing made under that key in an earlier step.

| Step | In the file | Where, and what to know |
| --- | --- | --- |
| 1 | `super_admin.plan_switches` | Super Admin → **Plans** («پلن‌ها») → **Create plan** («ساخت پلن»). Turn on **Hidden from users** («پنهان از کاربران»), the twenty-four switches of **New widget and chat features** («امکانات جدید ویجت و گفتگو») that the section shows, and the nine they lean on: **Widget File Attachments**, **AI Assistant**, **Commerce Integrations**, **Commerce — Product Catalog**, **Voice & Video**, **Voice Calls**, **Video Calls**, **Call Center** and **Call Callbacks**. Leave **Max Concurrent Calls** and **Call Minutes / Month** other than zero. Then **Assign** («اختصاص پلن»): the demonstration workspace gets this plan. The file also names `widget_transcript_email` and `widget_rating_reminder`: the section does not show them while the platform sends visitors no mail, and until then they give nothing |
| | `super_admin.template` | Super Admin → **Widget Settings → Widget templates** («تنظیمات ویجت ← قالب‌های ویجت»): the template is **Enabled**. Leave the default as it is: every workspace that never chose wears it |
| | `super_admin.visitor_languages` | Same tab, **Visitor languages** («زبان‌های بازدیدکننده»): `enabled` is **Published**, `preview` is **Preview** (only the Super Admin sees it), `fallback` is **Language when nothing else decides**. On WebYar this publishes English beside Persian; for a Persian-only demonstration leave it out, and everything else works |
| | `super_admin.visitor_mail_languages` | Same tab, **Mail visitors in their widget's language** («ایمیل بازدیدکننده به زبان ویجت او باشد») |
| | nothing in the file | Super Admin → **Call Center → Features** («مرکز تماس ← قابلیت‌ها»): **Screen share** («اشتراک صفحه»). It is off until the Super Admin turns it on, and without it no call shows a screen, whatever the plan and the workspace say |
| 2 | `departments` | **Settings → Team & Departments → New department** («دپارتمان جدید»). Put somebody who receives chats in each: visitors are not shown an empty department, and a flow that names one cannot be published |
| 3 | `article_category`, `articles` | **Knowledge Base** («پایگاه دانش»): the category, then **New article** for each, with the file's slug, because cards and flows name it. `content` is what the editor saves, as HTML. Publish them, and choose no author if the demonstration should name nobody |
| | `ai_agent` | **AI Agent → Personality & behavior** («دستیار هوشمند ← شخصیت و رفتار»): **Answer until an operator joins** |
| 4 | `prechat`, `forms` | **Widget → Pre-chat** («ویجت ← فرم پیش از گفتگو»): name and email are asked but not required, **Only after handoff to an operator**; then **Add fields** for `prechat` and `offline`, and **New form** for the other two |
| 5 | `flows` | **Widget → Guided flows → New flow → Empty flow** («گفتگوی مرحله‌ای ← گفتگوی تازه ← گفتگوی خالی»), the steps in the file's order, then **Publish** |
| 6 | `settings` | **Widget → Appearance**, **Behavior**, **Availability**, **Shopping**, **Tickets** («تیکت») and **Chat tools** («ابزارهای گفتگو»). They save by themselves. `locale` with `widget_language: auto` means: choose the brand's language once under **Widget language**, then **Automatic** again. Otherwise a visitor whose browser asks for none of the published languages reads English |
| | `call_actions_enabled`, `call_screen_share_enabled` | **Widget → Behavior → Calls and screen sharing** («ویجت ← رفتار ← تماس و اشتراک صفحه»): both switches. The same card is in **Call Center → Settings** |
| 7 | `coupons` | **Widget → Shopping → New discount code** («کد تخفیف تازه»), in the file's order: the AI assistant shows the newest one |
| | `ai_answer_languages` | **AI Agent → Personality & behavior → Languages the assistant answers in** («زبان‌های پاسخ دستیار»): on, all published languages |

Last, switch the widget on (**Active**, «فعال», at the top of the Widget page)
and put its code (**Widget → Install**) on a test page of the workspace's own
website. For the calls, the code of the call widget (**Call Center → Install**)
goes on the same page. On WebYar the owner's phone number has to be confirmed first.

### Reading the file

| In the file | On the screen |
| --- | --- |
| a topic's `kind: ai`, `flowId`, `booking` | **Asks the AI assistant**, **Starts a guided flow**, **Books a time**; `fallback` is the second label |
| a field's `state` and `editable` | **Must it be filled in?**; **The visitor may change this answer** |
| `short_text`, `long_text`, `radio`, `dropdown` | **Short text**, **Long text**, **One choice, all visible**, **One choice from a list** |
| `contact_preference`, `attachment`, `range` | **How to be reached**, **File**, **Which dates** |
| `help`, `placeholder` | **Help text**, **Hint inside the field** |
| a choice's `goto`, `open_article`, `handoff` | **A step of this flow**, **Open a help article**, **The team** |
| a step's `next`, `style: quick` or `buttons` | **Goes to**; **Chips that go once one is chosen** or **Buttons that stay** |
| `prechat_timing: after_handoff` | **Only after handoff to an operator** |
| `offline_mode: capture_message` | **Capture a message**, in **Availability** |
| `csat`, `queuePlace`, `askExamples` | **Rating after a chat**, **Place in the queue**, **Example questions** |
| `ticket_mode: both` | **Beside the chat** («کنار گفتگو»), in **Tickets** |
| `ticket_form`: `intro`, `done`, `fields` | **Text above the fields**, **Text after sending**, **What the form asks**; an empty `title` is the widget's own “Create a ticket” («ثبت تیکت») |
| `chat_menu_enabled`, `chat_window_enabled`, `end_chat_enabled`, `chat_export_enabled` | **Chat menu**, **Chat in a separate window**, **“End chat” button**, **Print or save as PDF**, in **Chat tools** |
| `rating_style: stars` | **Look of the rating**: **Stars** («ستاره»). The Simple template shows faces by itself, so the choice can be seen |
| `call_actions_enabled`, `call_screen_share_enabled` | **Calls from the chat**, **Screen sharing in calls**, in **Behavior** |
| the ids of steps, choices and fields | nothing: the panel makes its own |

### What a visitor does not see yet

- **Topics on the home screen while the widget is offline** (outside business
  hours, or with nobody available who receives chats). The Simple template, which
  both stores wear, hides them then, so keep one such member available while you
  show the demonstration.
- **Products and the cart.** They need a connected test store (WooCommerce or
  OpenCart) with invented products, and the plugin versions that
  `../P4.md` names. Without a store the rest works, and the discount codes too.
  A code has to exist in that store before it does anything there.
- **The reply time.** The switch is on and says nothing until the workspace has
  20 conversations of its own (owner decision 1).
- **A booking page.** No address is given, so the topic shows its second label
  and starts a conversation with the first department. The form for such a
  request is sent by an operator. With a test page in **Booking link**
  («لینک رزرو وقت») the topic shows its first label. It shows it too where the
  call widget on the page offers a callback, and then opens the callback form.
- **Translations.** The store's own texts are in one language. In another
  published language the widget's words change and these texts stay, until they
  are translated in **Widget → Translations**.
- **The welcome message.** While the AI assistant is on, visitors read the
  assistant's own welcome instead.
- **The search over the help list.** Its switch is for the Familiar template;
  the template used here always has its own.
- **What a chat tool cannot do at that moment.** The window of its own is not
  offered on a phone. **Print or save as PDF** needs a conversation with a
  message, and **End chat** one that the visitor wrote in. The language is in
  the menu while the visitor has more than one to choose from.
- **An answer of the AI assistant to a ticket.** A ticket goes to the team, so
  somebody has to answer it in the Inbox.
- **The transcript and the rating reminder by e-mail.** The platform sends
  visitors no such mail, and the panel shows neither switch.
- **Calls from the chat.** The chat uses the call widget of the same page, so
  without that widget nothing of a call is offered. While nobody in the team can
  take a call, only a callback is.
- **A shared screen.** It needs a call that is on and is not recorded, and a
  browser that can share a screen; most phones cannot.
- **Whatever `../EVIDENCE.md` §3.9 lists as open on the day.** Nothing on it
  today shows in a demonstration.

### The proof

- `src/test/widget/widgetDemoConfig.test.ts`: every part passes the rules the
  server saves with, unchanged, and every way through each flow ends somewhere.
- `src/test/integration/widgetDemoShops.pg.test.ts`: both files entered in the
  order above, through the Super Admin's and the panel's own routes, on a
  database of the whole migration chain; then what a visitor gets, in each
  published language, and the flows walked. It needs `TEST_DATABASE_URL`.

Neither opens a browser or calls an AI service, so read the texts once in the
panel's **Live preview** before showing them to anybody.

## 2. The platform's own widget

For the widget on webyar.ai and the one on respok.app only. Every article is a
draft (`status: draft`) until the owner has read it.

| Folder | Brand | Language |
| --- | --- | --- |
| `webyar-fa/` | WebYar | Persian |
| `respok-en/` | RESPOK | English |

Each has four articles: `setup`, `ai-usage`, `support`, `integrations`.

### Prices and limits

An article never carries a typed price or limit. It says
`{{plan.<slug>.<path>}}`, and `scripts/widget-demo-content.mjs` fills it from a
file of the shape `GET /api/plans` answers:

```sh
node scripts/widget-demo-content.mjs --plans plans.json --out /tmp/demo-articles
```

It writes nothing when a placeholder has no value, or when it finds a price or
a limit typed by hand. `src/test/widget/fixtures/demoPlans.json` is an invented
answer for tests: its numbers are nobody's prices. The filled text says what
the plans were at that moment, so fill it again after a change of plans.

### Recommended configuration (`config.json`)

A recommendation, not an approved production setting.

| Setting | Both brands | Why |
| --- | --- | --- |
| Template | WebYar `t2`, RESPOK `t2-intl` | The only ones with the question field on the home screen, so the example questions show |
| Quick topics and example questions | **Fill with examples** («پر کردن با نمونه») in Widget → Appearance, offered in the platform's own workspace only | Written per brand and language in `shared/widgetStarterPresets.ts`; not repeated here |
| Home screen cards | Setup, AI usage, then a contact card | Three short rows; no picture or video, so nothing is loaded from elsewhere |
| While offline | **Capture a message** | No visitor meets a closed door |
| Measured reply time | Off | It says nothing under 20 conversations in 28 days, and nothing else is promised in its place (owner decision 1). Turn it on when the panel shows a figure |

Two of the example topics depend on something:

- **Try AI Assistant** (`آزمایش دستیار هوشمند`) keeps its label only while the
  AI answers visitors. Otherwise it reads "Talk to support"
  (`گفتگو با پشتیبانی`) and starts a conversation with the team.
- **Book a Demo** (`درخواست مشاوره`) needs the address of a booking page: the
  brand's own (Super Admin → Widget Settings → Widget templates → **Booking
  link**, used in the platform's own widget only) or the workspace's (Widget →
  Appearance → **Booking link**), and the plan's `widget_booking_page`. Until
  then it reads "Ask about a demo" (`گفتگو برای مشاوره`) and starts a
  conversation.

While the widget is offline, `t2` and `t2-intl` show no topics on the home
screen, these two included. The Familiar template keeps them there, but it has
no question field.

Quick topics, the queue place, the cards and the measured reply time work in
all six templates. Only `t2` has the question field with its examples, the
reactions and the order row, and only `t1` asks its pre-chat form step by step.
The three designs came like that; whether the others should get them is for the
owner to say (part 3).

### Applying it, by hand

1. Give the plan of the platform's own workspace the switches this needs:
   `widget_home_cards`, `widget_quick_topics` and, with a booking page,
   `widget_booking_page` (Super Admin → Plans → New widget and chat features).
   They are off on every plan. If customers are on that plan too, make a hidden
   one as in part 1.
2. Fill the articles, read them, and publish them in that workspace with the
   slugs `setup`, `ai-usage`, `support` and `integrations`.
3. In Widget → Appearance choose the template, press **Fill with examples** and
   check the preview. Changes save by themselves.
4. Add the cards under **Home screen cards** («کارت‌های صفحه خانه»).

The proof with the real snippet, a visitor's first visit and both
configurations is `e2e/widgetDemo.spec.ts` (local fixtures only);
`src/test/widget/widgetDemoContent.test.ts` holds the drafts and the values.

## 3. For the owner to decide

- Should the Simple template keep its topics on the home screen while nobody is
  available? A booking page and the AI assistant work then too, and today both
  buttons are gone.
- Should the reactions, the order row and the question field of the Simple
  template also come to the Classic one?
- Is there a booking page for a demo, one per brand?
- Which plan does the platform's own workspace get, and which plans on sale get
  which switches? The list, with what each needs, is `../PLAN_SWITCHES.md`.
- Where does the sample store run: on a test installation, or in a workspace of
  the platform? WebYar stays Persian only by default, so English there is
  published for the demonstration only if you say so.
