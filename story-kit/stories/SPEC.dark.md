# WebYar Instagram stories: brief and rules

WebYar (وب‌یار, webyar.ai) is an Iranian SaaS: live chat and voice/video calls on a
business's website, an AI agent that answers visitors, one inbox for the site,
Telegram, WhatsApp, Instagram and Bale, and apps for iPhone, Android, Windows and
Mac. The owner wants a series of very professional, eye-catching ("خیلی خفن")
Instagram stories in Persian. Each story is one HTML page that the kit renders to
an MP4 (animated story) and a PNG (static story).

## Files

- Kit: `kit/kit.css` (fonts, tokens, backdrops, type scale, glass card, keyframes,
  typing dots, brand line) and `kit/render.cjs` (the renderer). Read kit.css first
  and build on it; do not edit kit files (other stories share them). Put
  story-specific CSS in the story's own `<style>`.
- Brand: `kit/brand/webyar-symbol-turquoise.svg` (the mark), `webyar-logo-fa-color.svg`
  (wordmark «وب‌یار» for light backgrounds), `webyar-logo-fa-on-dark.svg` (white
  wordmark for dark backgrounds). Inline their SVG markup (copy the `<path>`s) or
  use `<img src="../kit/brand/...">`. Never redraw or retype the logo as text.
- A working sample: `s0-sample/index.html` (shows the page skeleton).
- Your story: `sN-slug/index.html`, linking `../kit/kit.css`.

## Render and look at your work (do this, repeatedly)

    cd <stories dir> && node kit/render.cjs sN-slug/index.html out/sN-slug

This writes `out/sN-slug/sN-slug.png` (poster), `.mp4` and `-contact.png` (frames every
0.5 s) and prints JSON with `unsafe` (elements marked `data-safe` outside the safe
area), `overflow` and `errors`; all three must be empty. Open the PNGs with the Read
tool and judge them as a demanding art director would. Iterate until it is truly
polished. `--no-video` renders only the poster (fast) while you iterate on layout;
`--guides` shades the unsafe bands.

## Canvas and motion

- 1080×1920, `<html lang="fa" data-duration="8" data-poster="7.6">` (seconds; the
  poster is the fully built final state). 8 s per story (7-10 allowed).
- Motion with CSS animations/keyframes only, no JS timers, rAF, transitions or
  `<video>`: the renderer pauses every animation and seeks it frame by frame. Use
  `animation-delay` to choreograph and `both` fill. JS may only build static DOM.
- Choreography: the hook lands in the first second, everything is built by about
  4.5 s, then calm ambient life (a float, a glow pulse, typing dots, a ring) so the
  last seconds and the poster look complete and alive. No flashing, no strobe.
- Easing: `var(--ease-out)` for entrances, `var(--ease-spring)` for pops.

## Safe area (Instagram covers the edges)

- Top 250 px: profile bar. Bottom 340 px: reply bar and stickers. Every text and
  key element sits between y 250 and y 1580 (mark them `data-safe="label"`).
  Backgrounds and decoration may bleed. Side margin at least 72 px for text.
- The kit's `.brandline` (logo/domain line) already sits just above the bottom band.

## Brand and look

- Palette: turquoise `#16C7A8`, light turquoise `#2DDEBF`, green `#0B7D6C` / `#0B8A78`,
  ink `#12141F`, deep ink `#0A0C14`, white; on dark use `--mist` / `--muted` for
  secondary text. Brand gradient 135° `#2DDEBF` → `#0B8A78` (the app icon).
- The series is dark and premium (kit `.bg-dark .bg-grid .grain`): deep ink, soft
  turquoise/green glows, glass cards, crisp white type, turquoise gradient accents
  (`.accent`). Only the closing call-to-action story (s8) is on the brand gradient.
  Think Linear / Stripe / Apple product launch quality, not a template.
- Big, confident type: one strong headline (kit `.h1` 96 px or `.h2` 72 px), at most
  one supporting line, few words. Product visuals carry the story.
- Product visuals are stylised UI built in HTML/CSS/SVG (chat widget, call screen,
  inbox, phone): clean, believable, consistent with each other. Round corners
  (24-44 px), soft shadows, glass, subtle borders.
- Icons: simple inline SVG line icons (stroke 2-2.5, round caps). No emoji (they
  render differently on the Mac), no stock photos, no third-party logos (name
  channels in text chips instead, a coloured dot is fine).
- People/avatars: never letters or initials. Use the person silhouette (24×24
  path below) in a circle, or the shop mark for a business.
    PERSON: M12 3a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zm0 10.75c-4.6 0-8 2.3-8 5.25 0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2 0-2.95-3.4-5.25-8-5.25z
    SHOP:   M6.6 3h10.8q.9 0 1.38.83L21.5 8.5A2.375 2.375 0 0 1 20.25 10.59v8.16A2.25 2.25 0 0 1 18 21H6a2.25 2.25 0 0 1-2.25-2.25v-8.16A2.375 2.375 0 0 1 2.5 8.5l2.72-4.67Q5.7 3 6.6 3zm-.85 7.71v8.04q0 .25.25.25h4v-2.75a2 2 0 0 1 4 0V19h4q.25 0 .25-.25v-8.04A2.375 2.375 0 0 1 16.75 8.5a2.375 2.375 0 0 1-4.75 0 2.375 2.375 0 0 1-4.75 0 2.375 2.375 0 0 1-1.5 2.21z

## Persian text

- Use the copy given below exactly (you may drop a line, never add claims, prices,
  numbers or features). Persian digits (۰-۹), «» quotes, the Persian comma «،»,
  ZWNJ (U+200C) where the copy has it (همه‌ی، پیام‌ها، می‌دهد), no Arabic ي/ك.
- Latin only for `webyar.ai` and code (class `.latin`, Figtree).
- RTL layout: the page is `direction: rtl`; in chat UIs the visitor's bubbles sit on
  one side and the team's on the other, consistently across stories (visitor left
  in light grey glass, team/AI right in turquoise).
- Check every line for clean wrapping: no orphan single word on the last line of a
  headline, no line touching the margins.

## The series (story id, slug, copy, visual idea)

Every story except s8 ends with the kit `.brandline`: the white wordmark (height
about 44 px) · dot · `webyar.ai`.

s1 `s1-brand` (owner, 2026-12-16; it replaces the earlier `s1-intro`, which is
superseded: review `s1-brand` as story 1 and ignore `s1-intro`): the logo, a short
animated introduction of WebYar, and the apps it is available on. 12 s
(`data-duration="12"`, poster at 11.6). Three beats, each easy to read on a phone:
  - Beat 1 (0-3 s), the logo: the turquoise mark builds in with a glow and a soft
    light sweep, then the white wordmark «وب‌یار»; under it the line
    «پشتیبانی آنلاین مشتریان، همه در یک پنل».
  - Beat 2 (3-7 s), what it is: the logo settles smaller towards the top and four
    feature rows arrive one by one (line icon + text):
    «چت زنده روی سایت»، «تماس صوتی و تصویری»، «ایجنت هوش مصنوعی ۲۴ ساعته»،
    «پیام‌های تلگرام، واتس‌اپ، اینستاگرام و بله در یک صندوق».
  - Beat 3 (7-12 s), the apps: the title «وب‌یار روی همه‌ی دستگاه‌های شما» and four
    app tiles popping in (a simple line device glyph each, no Apple/Android/Windows
    logos): «آیفون»، «اندروید»، «ویندوز»، «مک»; under them «و پنل تحت وب در webyar.ai».
  - The final frame (the poster) must work alone as a static story: logo at the top,
    the one-line description, the four feature rows (compact) or a short summary of
    them, and the apps row. Choose whether beat 2 stays or folds away so the final
    frame is clean and legible.
  - End with the kit `.brandline` like the others.

s2 `s2-live-chat`: live chat on the website.
  - Kicker: «چت زنده»
  - Headline: «مشتری روی سایت شماست؛ همین حالا جوابش را بدهید»
  - Visual: a website card (browser bar with a lock and «فروشگاه شما») with the chat
    widget open on it; messages arrive one by one:
    visitor «سلام، این مدل موجود است؟» → team typing dots → team «سلام! بله، موجود است و امروز ارسال می‌شود.» → visitor «عالی، ممنون!»
    The team header shows a silhouette avatar, «پشتیبانی فروشگاه» and a green «آنلاین» dot.
  - Line: «پاسخ سریع، یعنی فروش بیشتر»

s3 `s3-video-call`: voice and video calls from the site.
  - Kicker: «تماس صوتی و تصویری»
  - Headline: «با یک کلیک، رو در رو با مشتری»
  - Visual: an incoming call card with pulsing rings («تماس تصویری از سایت»، accept/decline),
    which becomes a live video call: two large tiles with silhouettes, a «۰۰:۴۲» timer
    chip with a live dot, mic / camera / end-call buttons.
  - Line: «از داخل سایت، بدون نصب هیچ برنامه‌ای»

s4 `s4-ai-agent`: the AI agent.
  - Kicker: «ایجنت هوش مصنوعی»
  - Headline: «۲۴ ساعته جواب می‌دهد، حتی وقتی شما خوابید»
  - Visual: a night mood (a small moon and a «۰۳:۱۲» clock chip), a chat where the
    visitor asks «سفارشم کی می‌رسد؟» and the AI (a sparkle icon badge «هوش مصنوعی»)
    types and answers «سفارش شما امروز ارسال شده و تا دو روز کاری دیگر به دستتان می‌رسد.»
  - Line: «با محتوای سایت و پایگاه دانش شما آموزش می‌بیند»

s5 `s5-inbox`: one inbox for every channel.
  - Kicker: «صندوق پیام یکپارچه»
  - Headline: «سایت، تلگرام، واتس‌اپ، اینستاگرام و بله؛ همه در یک صندوق»
  - Visual: five channel chips (coloured dot + name: سایت، تلگرام، واتس‌اپ، اینستاگرام، بله)
    flow into one inbox panel: a list of 4-5 conversations, each with a silhouette, a
    short Persian preview and a channel tag, one unread badge, a new one sliding in on top.
  - Line: «دیگر بین اپ‌ها جابه‌جا نشوید»

s6 `s6-setup`: install in five minutes.
  - Kicker: «راه‌اندازی سریع»
  - Headline: «در کمتر از ۵ دقیقه، روی سایت شما»
  - Visual: three steps that light up in turn: «ثبت‌نام رایگان»، «کپی یک خط کد»،
    «شروع گفتگو با مشتری»; a code card (LTR, Figtree/monospace) that types
    `<script async src="https://app.webyar.ai/widget/loader.js"></script>` (stylised; the real snippet is a few lines, so call it «یک تکه کد» if you show it differently) with a caret, then a «کپی شد» check.
  - Line: «بدون نیاز به برنامه‌نویس · افزونه‌ی ووکامرس، اپن‌کارت و WHMCS»

s7 `s7-apps`: the apps.
  - Kicker: «همیشه همراه شما»
  - Headline: «هر جا هستید، هیچ پیامی از دستتان نمی‌رود»
  - Visual: a phone (iPhone-like frame) whose lock screen receives stacked notifications
    from «وب‌یار» («پیام جدید از سایت: سلام، می‌خواستم بپرسم…»، «تماس تصویری ورودی»،
    «پیام جدید از تلگرام»), the app icon (the mark on the brand gradient), and platform
    chips «آیفون»، «اندروید»، «ویندوز»، «مک».
  - Line: none needed.

s8 `s8-cta`: call to action, on the brand gradient.
  - Visual: the white mark and wordmark, big headline, a white pill button «webyar.ai»
    with a gentle shine sweep, an arrow pointing down to an empty zone (y ≈ 1250-1450)
    where the owner places Instagram's link sticker, labelled «روی لینک بزنید».
  - Headline: «همین امروز، رایگان شروع کنید»
  - Line: «نصب در ۵ دقیقه · بدون نیاز به برنامه‌نویس»

s9 `s9-highlights`: five highlight covers (static PNGs, no video). One HTML page that
  renders one cover per `?c=1..5` query (or five pages): 1080×1920, the icon centred in
  the middle circle (Instagram crops a centred circle about 820 px across from the
  middle of the story), dark ink background with a turquoise line icon inside a soft
  ring; the label is NOT drawn (Instagram shows the highlight name under the circle).
  Covers: امکانات (sparkle/grid), قیمت‌ها (tag), آموزش نصب (code/play), نظر مشتریان
  (speech bubble with a star), پشتیبانی (headset). Render each with
  `--no-video --name s9-highlight-N` to `out/s9-highlights`.
