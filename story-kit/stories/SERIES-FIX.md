# Feature stories f1–f5: series fix round (one spec for all five)

The five feature stories (f1-ai, f2-voice-call, f3-video-call, f4-photo,
f5-voice-note) were built, reviewed and fixed once. A series critic then compared
them with each other and with s1-widget, which the owner approved. This file is
the one spec every story must follow in this round. SPEC.md still holds
everything else: white stage, brand colours only, no people or faces, hermetic
capture, real widget, safe areas, and the encode settings.

## 1. The lockup and the title line: identical in all five, intro and final hold

The lockup sits exactly where s1-widget puts it, with s1's sizes:
- `.logo`: top 690px, width 600px, centred.
- `.desc` (the tagline «پشتیبانی آنلاین مشتریان، <b class="accent">همه در یک پنل</b>»):
  top 968px, 46px, weight 500, #2A3140, line-height 1.5. Every story has the tagline
  (f3 lacks it now: add it).
- The title line, under the tagline, built the same way in every story:
  - One centred row: a glyph disc and then the text. In RTL the disc is at the
    start, which is the right-hand side.
  - Its top edge is at 1062px (tagline box bottom 1037 + 25).
  - No pill, box, border or background behind it.
  - Text: 46px, weight 700, #12141F, line-height 66px, white-space nowrap.
  - The pattern «X، Y». Y is wrapped in `<b class="accent">` (the kit's brand
    text gradient, the same as the tagline's accent).
  - Glyph disc: 56px circle, `linear-gradient(140deg, #14B395, #0B8A78 60%, #0B7D6C)`,
    with a white 28px line icon inside. Shadow `0 8px 18px rgba(11,125,108,.28)`.
    Gap to the text: 16px.
  - Icons: f1 the four-point AI sparkle (filled white), f2 a phone handset, f3 a
    video camera, f4 an image (frame and hill), f5 a microphone. Draw them as
    inline SVG on the stage; no icon fonts or emoji.
  - The disc may do one small entrance gesture of its own (a wiggle, a pulse or a
    sparkle twist), no more.
  - f5's waveform bars may stay as decoration elsewhere, but not in the title
    slot. The slot holds the disc.
- Titles (final copy):
  - f1: «دستیار هوش مصنوعی، <b class="accent">۲۴ ساعته پاسخ می‌دهد</b>»
  - f2: «تماس صوتی، <b class="accent">همین‌جا داخل ویجت</b>»
  - f3: «تماس تصویری، <b class="accent">بدون نصب هیچ برنامه‌ای</b>»
  - f4: «ارسال عکس و فایل، <b class="accent">وسط گفتگو</b>»
  - f5: «پیام صوتی، <b class="accent">به‌جای تایپ</b>»
- Entrance timing in the intro: as s1 builds wordmark and then tagline, the title
  rises in after the tagline (from 60px below, .85s ease-out). In the outro it
  rises 0.25s after the tagline. Each story keeps its own intro timing otherwise.
- Measure the f1 title at 46px. If it is wider than 936px (the 72px side
  margins), drop the size to 44px in all five, not in f1 alone. The five must
  match.
- Every lockup element (the logo, the tagline and the title) is fully gone
  before the website starts to rise. s1 and the fixed f2 do this: f2 fades the
  lockup out at 3.47s and the site rises at 3.78s. No story may show lockup text
  over site content in any frame.

## 2. The final hold

Lockup plus title, still (a soft halo breath is fine), for 2.0 to 2.5s after the
last element has settled. s1 holds 2.3s.

## 3. Each story's own frame device stays its own

- f3 keeps the turquoise L-corner viewfinder and the REC dot. It is the camera
  story.
- f4 must NOT use L-corners or a viewfinder anywhere. Its device is the polaroid:
  a white print border, a shutter flash, and the image "developing" from pale to
  full colour.
- f1 (clock chip and stars), f2 (sound rings) and f5 (sound bars and captions)
  keep theirs.

## 4. The site chrome

The URL pills read «… شما» in every story: «پوشاک آنلاین شما», «کلینیک زیبایی شما»,
«خانه و دکور شما», «فروشگاه کتانی شما», «آژانس مسافرتی شما».

## 5. Voice of the team and the AI

Team and AI replies use one register across the series, polite and written, as
in s1 («می‌رسند», «است», «می‌شود», «می‌دهم»). Visitors may stay colloquial. No emoji in
any mock message.

## 6. White means white

No tint, wash or overlay that turns the page or the browser bar off-white
(lavender, blue-grey, grey). A dark element is allowed only where the real widget
draws it: f1's offline launcher, and f2's and f3's call surfaces.

## 7. Checks before you report

- Render the full story with its capture.cjs, keeping the output paths
  `out/<id>/<id>.mp4`, `.png` (poster) and `-contact.png`.
- Extract stills at full size at the moments your fixes touch, and look at them.
- Extract the final hold frame. Put it side by side with s1-widget's final frame
  (`out/s1-widget/s1-widget.mp4` at 27.0s): the lockup must sit at the same
  place.
- Run the A-B-A flicker scan the first round used.
- Run ffprobe: 1080x1920, H.264 High, yuv420p, 30fps, no metadata beyond
  ffmpeg's own.
- Run `git -C /home/user/kindred-core-build status --porcelain`: it must print
  nothing, because the repository is never touched.
