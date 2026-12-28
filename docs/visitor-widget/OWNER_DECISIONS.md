# Owner decisions of 2026-12-25 (after the P1 and P2A reports)

Binding, for both brands. Where this file and the brief differ, this file
wins. The runs that build it: P2B (point 10), P2C (1 to 5, 7, 9), P2D (6),
P2E (8), then P3 to P8.

1. **Response time.** Without enough history, show no reply-time promise;
   show the real availability instead. A workspace's own reply-time text is
   kept. Configurable per workspace.
2. **Home cards.** A configurable capability meant for every paid plan of both
   brands; the Super Admin controls it per plan. Production plan assignments
   stay as they are: prepare the configuration and local fixtures only.
3. **Demo booking.** No hardcoded address. A booking destination per brand and
   per workspace. Without one: a meaningful conversation with sales or
   support, and an internal callback request where available.
4. **Topics t1 workspaces had saved.** An existing widget never changes its
   look by itself. Showing them on the home is an explicit workspace setting.
5. **Visitor languages.** All 20 complete and professional. Managed per brand
   in Super Admin, each language Disabled, Preview/Beta or Published; preview
   lets the Super Admin check a language before the public sees it. WebYar
   stays Persian only by default; RESPOK is configured on its own. Automated
   checks: missing translations, untranslated fallback strings, broken
   placeholders, pluralization, direction, text overflow.
6. **The workspace's own content in several languages** (essential): welcome
   messages, home cards, suggested questions, topics, buttons, pre-chat forms,
   offline messages, consent messages, custom placeholders, automated
   messages, help center content where supported. Manual editing and an
   optional AI Translate button. The original is always kept. A generated
   translation is editable and reviewed before it is published. No AI credit
   without an explicit action of the workspace. Translations are stored, and
   made again only when the source changed or the owner asks.
7. **Turkish and responsive layout.** Fix the three Turkish overflows without
   hiding text or hurting readability. Every language on phone, tablet and
   desktop. Prefer flexible layout and wrapping.
8. **Multilingual AI.** The agent understands and answers in every supported
   visitor language when enabled, with retrieval across languages (a German
   visitor gets a German answer from an English article). Facts, prices, URLs,
   identifiers and order details stay exact. Region language policy, routing,
   billing, model choice and permissions hold. Three independent capabilities:
   interface language, AI answers, human translation. Visitor e-mail templates
   in more languages with a safe fallback and today's e-mail privacy limits.
9. **Quality.** Investigate t2's black corners on desktop, real online and
   offline presence, the queue place that came late once; test WebKit/Safari
   where available, the call widget's camera screens, the call center's
   language settings, every language-list validation path, compatibility of
   existing widgets, sizes and budgets. Then the complete suite on a tree that
   does not change; a rerun of one failed test is not a passing suite.
10. **Human translation.** Automatic detection, original and translation both
    visible, control per conversation, the operator's language preference,
    preview before sending, manual correction, recovery from failure, no
    duplicate AI charge, history kept, several operators at once handled,
    today's phone and desktop apps keep working. Existing AI billing; no new
    price, no change of plan allowances.
11. **Then P3 to P8.** Separate local commits. No push, merge, deploy,
    production database change, live price or publication without the owner's
    approval. Reports in Persian.

## Owner's message of 2026-12-26 (wins over the brief and over the decisions above)

12. **No consent question.** "That consent is not needed at all." The widget
    never asks a visitor for permission by itself: no banner, no settings card,
    no region rule, no consent record or text table. Brief P3 item 5 is dropped
    except for what existed before (`__gs('consent')`, Global Privacy Control,
    `tracking_requires_consent`, the pre-chat privacy line) and what a browser
    or a call itself requires (the browser's own screen picker, today's call
    recording notice). Do not bring it back in a later phase.
13. **Everything is switched per plan.** Every capability built in this work,
    past and coming, has its own on/off switch in the Super Admin's plan
    editor. Off by default, on no plan. Off means off for real: the server
    refuses it, the visitor does not see it, the panel shows it as not in the
    plan, saved settings are kept. No capability is switched only by code, by
    another feature's key or by a hidden flag.
