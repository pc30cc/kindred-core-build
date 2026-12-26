# The chat widget for WordPress

`plugins/webyar-live-chat` puts the chat widget on a WordPress site: paste the
workspace ID (or the whole install code), choose the pages, done. It is not the
WooCommerce connector (`plugins/webyar-woocommerce`), which also gives the AI
the store's products and orders; when that one already shows the chat, this one
adds no second widget and says so.

One source, two editions (`scripts/build/pluginEdition.mjs`):

| | WebYar | RESPOK |
| --- | --- | --- |
| Name | WebYar | RESPOK |
| Slug, folder, text domain, WordPress.org address | `webyar` | `respok` |
| Download | `/downloads/webyar-live-chat.zip` | `/downloads/respok-live-chat.zip` |
| Addresses, mark, colours | `src/Brand.php`, `assets/brand.css` | the same files in `plugins/editions/respok/live-chat/` |
| Directory art | `plugins/webyar-live-chat/.wordpress-org/` | `plugins/editions/respok/live-chat-wordpress-org/` |

The name is the brand alone (owner, 2026-12-26). Its version is
`1` (owner). The first package (1.0.0) was `webyar-live-chat`
(`respok-live-chat`), another folder: WordPress installs this one beside it, and the
old one runs until it is deactivated. Deleting it deletes the shared settings, so
connect again after that. The source folder, the option, the block and the
download keep the old name.

Customers download it from Settings → Setup & Integrations → WordPress.

## How it works

- The loader comes from the brand's own `app.*` address; only the ID is read
  from a pasted code, never an address.
- "Is it working?" is the server asking `POST /api/widget/bootstrap` with the
  site's own `Origin`: live, off in the panel, ID not found, live chat off, or the site is not
  on the allowed domains. The last answer is kept in a transient.
- A link to `#webyar-chat` (`#respok-chat`), the block and the shortcode
  `[webyar_chat_button]` (`[respok_chat_button]`) open the chat.
- "Fill in the name and email" is off by default: a cache that stores pages of
  signed-in users would show one person's name to another.
- It has no updater of its own: WordPress.org forbids one and updates its
  plugins itself. Until it is listed there, a new version is installed by
  uploading the new zip over the old one; the settings stay.

## A new version

1. Raise the version in the main file's header, its constant and the readme's
   `Stable tag` (the build refuses a mismatch), and add the changelog line.
2. New text: add it to the `fa_IR` and `tr_TR` `.po`, and rebuild the `.mo`
   (`compileMo` in `pluginEdition.mjs`); the test names what is missing.
3. `npm run build:live-chat-plugin-zip`, and commit both zips.
4. `npx vitest run src/test/commerce/liveChatPlugin.test.ts`, and WordPress's
   Plugin Check on both packages.

Banners and icons are drawn by `node scripts/build-live-chat-plugin-art.mjs`.

## Try it

A throwaway WordPress in the browser (WordPress Playground), with the plugin
installed and connected to the brand's own workspace, so a message sent there
reaches the real inbox. Sign-in is automatic (`admin` / `password`); nothing
is kept. The steps are `plugins/webyar-live-chat/demo.json` and
`plugins/editions/respok/live-chat-demo.json`:

- https://playground.wordpress.net/?blueprint-url=https://raw.githubusercontent.com/pc30cc/kindred-core-build/main/plugins/webyar-live-chat/demo.json
- https://playground.wordpress.net/?blueprint-url=https://raw.githubusercontent.com/pc30cc/kindred-core-build/main/plugins/editions/respok/live-chat-demo.json

## The settings page's font

Persian and Arabic text is Vazirmatn (SIL OFL 1.1), Google Fonts' own Arabic
file, shipped in `assets/fonts/`: nothing loads from Google. IRANSans, the
widget's font, is not free, so it cannot go in a WordPress.org plugin.

## WordPress.org

Each brand is submitted on its own, from that brand's WordPress.org account
(the account's address should be on the brand's domain): upload the zip at
wordpress.org/plugins/developers/add. After the approval, the zip's content
goes to the SVN `trunk/` and `tags/<version>/`, and the art folder's files to
`assets/`.

The directory page is made from `readme.txt`, which must be in English since
July 2025; the Persian page comes from translate.wordpress.org after approval.
Keep the readme short, but "External services" is required.

The readme's `Contributors` must be the submitting account's username. WebYar's
is `webyarai` (in `readme.txt`); RESPOK's is `RESPOK_CONTRIBUTOR` in
`scripts/build-live-chat-plugin-zip.mjs`: `respok` until its account exists,
so set it to the real username before that brand is submitted.
