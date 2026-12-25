# The two demo widgets: draft content and a recommended configuration

For the platform's own widgets only (the one on webyar.ai and the one on
respok.app). Nothing here is applied, seeded or published by any code,
migration or deploy, and nothing of it is a customer's default. Every article
is a draft (`status: draft`) until the owner has read it.

| Folder | Brand | Language |
| --- | --- | --- |
| `webyar-fa/` | WebYar | Persian |
| `respok-en/` | RESPOK | English |

Each has four articles: `setup`, `ai-usage`, `support`, `integrations`.

## Prices and limits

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

## Recommended configuration (`config.json`)

A recommendation, not an approved production setting.

| Setting | Both brands | Why |
| --- | --- | --- |
| Template | WebYar `t2`, RESPOK `t2-intl` | The only ones with the question field on the home screen, so the example questions show |
| Quick topics and example questions | "Fill with examples" in Widget → Appearance, then Save | Written per brand and language in `shared/widgetStarterPresets.ts`; not repeated here |
| Home screen cards | Setup, AI usage, then a contact card | Three short rows; no picture or video, so nothing is loaded from elsewhere |
| While offline | Take a message | No visitor meets a closed door |
| Measured reply time | Off | It says nothing under 20 conversations in 28 days; turn it on when the panel shows a figure |

Two of the example topics depend on something:

- **Try AI Assistant** (`آزمایش دستیار هوشمند`) keeps its label only while the
  AI answers visitors. Otherwise it reads "Talk to support"
  (`گفتگو با پشتیبانی`) and starts a conversation with the team.
- **Book a Demo** (`درخواست مشاوره`) needs the address of a booking page. Until
  one is given it reads "Ask about a demo" (`گفتگو برای مشاوره`) and starts a
  conversation.

Quick topics, the queue place, the cards and the measured reply time work in
all six templates. Only `t2` has the question field with its examples, the
reactions and the order row, and only `t1` asks its pre-chat form step by step:
those are kept apart on purpose.

## Applying it, by hand

1. Fill the articles, read them, and publish them in the platform's own
   workspace with the slugs `setup`, `ai-usage`, `support` and `integrations`.
2. In Widget → Appearance choose the template, press "Fill with examples"
   («پر کردن با نمونه»), give
   the booking page if there is one, check the preview and press Save.
3. Add the cards. The home cards need the plan feature `widget_home_cards`,
   which no plan has until the Super Admin turns it on.

## For the owner to decide

- Is there a booking page for a demo, one per brand?
- Which plans get `widget_home_cards`?
- Should the usual "replies in a few minutes" stay where there is no measured
  figure? It stays for now.

The proof with the real snippet, a visitor's first visit and both
configurations is `e2e/widgetDemo.spec.ts` (local fixtures only).
