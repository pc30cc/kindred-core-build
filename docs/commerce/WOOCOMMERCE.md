# WooCommerce Connector

## Supported versions (audited baseline)

- PHP >= 7.4 (matches WooCommerce's own current minimum; the plugin avoids
  PHP 8-only syntax so it degrades gracefully rather than fatal-erroring on
  an older host).
- WordPress >= 6.0.
- WooCommerce >= 8.0 (first release cycle with stable HPOS +
  `WC_Order_Query` coverage the plugin depends on).
- The plugin checks all three at activation and on every admin load; if any
  is unmet it deactivates its active behavior (no REST routes registered,
  no Action Scheduler jobs, no widget loader) and shows a single admin
  notice. It never fatals wp-admin or the storefront.

## HPOS

All reads/writes go through `wc_get_order()`, `WC_Order`,
`WC_Order_Query`, `wc_get_product()`, `WC_Product` /
`WC_Product_Variation`, `WC_Customer` — never direct `wp_posts` /
`wp_postmeta` queries. This is what makes the plugin HPOS-compatible by
construction; `FeaturesUtil::declare_compatibility('custom_order_tables',
...)` is declared in the plugin bootstrap. Tested against both HPOS-enabled
and legacy-post-storage environments (`tests/` in the plugin — see below).

## Performance invariant

A normal storefront/product-page request does **zero** synchronous Web Yar
network calls. Reads that the AI needs are served from Web Yar's own
catalog index (kept warm by sync + events); the plugin's REST routes only
answer when Web Yar's Commerce Gateway calls them, which happens off the
customer's request path. Product/order mutations enqueue a bounded
Action-Scheduler job (`WebYar\WooCommerce\Events\EventQueue`) and return
immediately — delivery to Web Yar happens asynchronously, after the
request completes. A job names the product and no more (1.2.7+): Action
Scheduler has room for 8,000 characters a job, which a variable product
outgrows, so `EventDelivery` reads what the shop shows when it sends, and a
product that left the shop meanwhile is told by its own removal alone. A job
Action Scheduler refuses is logged and never stops the save or the checkout.
Checkout performs no Web Yar call, synchronous or
asynchronous, at all: cart/checkout/payment/order-creation are wired to
zero Web Yar hooks.

## Structure

See the plugin at `plugins/webyar-woocommerce/`. Namespace
`WebYar\WooCommerce`, PSR-4 autoloaded from `src/`. No Composer
dependencies beyond the autoloader — native PHP crypto
(`hash_hmac`, `sodium_crypto_secretbox` where available, `openssl`
fallback), WordPress APIs, WooCommerce CRUD, and Action Scheduler (already
a WooCommerce dependency, not a new one).

## Where the shop answers

Connecting sends the shop's address (`storeBaseUrl`, 1.2.7+) beside its
origin: the folder WordPress is installed in, and `/index.php` where the
shop's links carry it. Web Yar keeps it as the connection's `store_id`, asks
for every REST route there, and tells it as the shop's address. The folder
comes from the `home` option, never from `home_url()`, to which a multilingual
plugin adds its language. A shop connected by an older build is known by its
origin: one installed in a folder was never reachable, and works once it is
connected again with 1.2.7.

With the permalink structure "Plain" WordPress answers nothing at `/wp-json/`,
so the plugin does not start connecting and says what to change (Settings →
Permalinks).

## Which products leave the store

Only what the shop shows every visitor: published, listed in the catalogue
(catalogue visibility other than "Hidden") and open without a password; of a
variable product, the enabled variations. `ProductReader::is_public()` is the
one rule. The catalogue export, search, `products/resolve`, availability and
reviews leave everything else out or answer as for a missing product (1.2.7+).
The export and the search ask WooCommerce for such products only
(`ProductReader::PUBLIC_ONLY`), so a page of the export that promises more is
never empty.

A price the shop hides from visitors ("Log in to see prices") leaves it on no
way since 1.3.0: products, variations, events, availability and price-range
searches are read as a guest, whoever's request they run in, and carry
`priceHidden: true` and no amount (`ProductReader::is_price_hidden`; a rule of
another plugin that fails counts as hidden). A product a plugin keeps to
members (`woocommerce_product_is_visible`) is not public. A shop with such a
price filter sends every product once more after the update. Older versions
cannot tell, so the chat shows no price of theirs on a product card.

A product that stops being public (draft, private, pending, scheduled, hidden,
password) is reported as `product.deleted` when it is saved, and comes back
with its next save as a public one. A product is also reported when only its
post status changes (the cron that publishes a scheduled product, `wp post
update`, other plugins): once, at the end of that request, with that moment as
its version. Rows an older build of the plugin left in the index for such
products go with the next full sync ("Sync products").

## Which price is told

The one the product page shows (1.2.7+): regular, sale and effective prices,
in the export, the events and the availability answer, go through
WooCommerce's own `wc_get_price_to_display()`, so they carry tax or not by the
shop's "Display prices in the shop" setting. The tax is that of a visitor from
the shop's own country; the shopper whose request an event is sent from does
not change it. A product without tax is sent exactly as its price is stored.

Changing the tax settings, a tax rate or the currency changes every price and
no product's modified date. The plugin keeps the moment
(`webyar_wc_prices_since`): the next periodic sync (every 15 minutes), and at
most the one after it, then gets the whole catalogue, with that moment as the
products' version. A shop with taxes gets the same after updating from an
older build.

The settings are noticed when they are saved, the tax rates at the start of
each export: what a round price is shown as, per tax class, is compared with
the last time (`webyar_wc_taxes_shown`). A rate that changes nothing the
shop's own country is shown changes no product, so a tax service that stores a
rate per shopper's address during the checkout (TaxJar, WooCommerce Tax) costs
neither the checkout nor the sync anything.

## Order numbers

A plugin may number the orders itself, so an order has two names (1.2.7+):
`external_id`, WooCommerce's id, which every later call uses, and `number`,
what `get_order_number()` shows the customer, which the assistant and the
order card tell. A signed-in customer who asks for an order by its number is
answered from their own latest 50 orders: the exact number first (with or
without `#`), then a number that ends in the digits asked for (1042 for
WC-1042), then the id. A guest's order is named, and their contact checked, by
its id. A build that sends no `number` is told by id, as before.

## What the owner allows

Products, prices, stock, orders (with their status and the customer's history)
and shipment tracking are switches on the store's page in Plugins. A price or a
stock level that is switched off is left out of what the assistant receives,
from the index and live, and a stated budget then no longer filters the list.
Coupons are not offered: nothing reads them.

## Tracking abstraction

`TrackingResolver` checks known common tracking meta keys first (the
WooCommerce Shipment Tracking plugin's convention,
`_wc_shipment_tracking_items`), then exposes:

```php
$tracking = apply_filters( 'webyar_commerce_tracking_payload', $tracking, $order );
```

so any Iranian shipping/tracking plugin can add its own tracking numbers
without a Web Yar core change or a plugin fork.

## Auto widget install

A single settings toggle, on for a shop that connects for the first time,
injects the existing Web Yar loader snippet
(the same one from `src/pages/app/settings/IntegrationsPage.tsx`'s
copy-snippet flow) with this workspace's website id — it does not bundle
a second widget runtime. If a loader script for the same website id is
already present (detected via a DOM/script-tag scan hook the plugin
exposes at `wp_footer` priority 5), the plugin skips injection to avoid a
double-loaded widget.

## The cart in the chat (1.3.0)

A visitor picks a product's options in the chat and puts it in their own
WooCommerce cart. Off until the owner ticks **Let visitors add products to
their cart from the chat**, and only while the store is connected. Web Yar
learns of it at the next connection test (`cart.v1` in the health answer). The
protocol both stores speak is `docs/visitor-widget/P4.md` §5, its answers
`shared/widgetShop.ts`.

- **Where.** `src/Cart/CartEndpoint.php` on `?wc-ajax=webyar_cart`: JSON, POST,
  same origin only, never cached. The loader carries that address while the
  switch is on, and on a product's page the product's id.
- **Who.** An authorization Web Yar signs with the store's own secret for one
  product and two minutes (`CartAuthorization`), and a WordPress nonce bound
  to the session. A login, a logout or another customer ends it
  (`session_changed`).
- **The product and its price** are WooCommerce's own objects, read for this
  visitor through their own filters (`StoreCart`), so a role's or a sale's
  price is the one of the page. A price that a plugin raises only inside the
  cart cannot be told before: the line is taken back and the visitor is sent
  to the product's page. Where the page shows no price, the answer is
  `price_hidden`, without the price. A quote holds 10 minutes and is asked
  again at `add`; another price adds nothing (`price_changed`).
- **What is sold.** Simple and variable products, "any" attributes included.
  Grouped, external and other types, and products whose own page needs more
  than their attributes, are `unsupported_product`. Every combination is a real
  variation with its own stock; none is inferred. `WC()->cart->add_to_cart()`
  and `woocommerce_add_to_cart_validation` run as from the shop's own form.
- **Once.** The key of an `add` is an option row `webyar_cart_<hash>`
  (`CartLedger`: hashes only, not autoloaded, a day), claimed by the unique
  option name; the write runs under `GET_LOCK` for the session, on the session
  as the database has it, and counts as done when it reads back. A failure in
  between answers `busy` and leaves the key taken: `state` says `pending`,
  after a minute `unknown`, and the visitor is shown the cart. A key that
  `state` is asked about before any `add` came with it is withdrawn: `none`
  is final, and an `add` that arrives late with it is refused.
- **Never.** No order, coupon, other line or address is touched.

A card in the chat is named in the visitor's language where a multilingual
plugin says which product is the translation (`ProductReader::in_language`,
WPML's public hook `wpml_object_id`): its title and its page. The price and
the stock stay those of the product the assistant named.

These rules are unit-tested on a shop in memory (`tests/unit/StoreCartTest.php`,
`CartEndpointTest.php`, `ProductLanguageTest.php`: `composer install &&
vendor/bin/phpunit`), on PHP 7.4 and 8.3 with every push that touches the
plugin (`.github/workflows/store-plugins.yml`).

Tested as well on a real WordPress and WooCommerce on loopback, with either
edition's package (`EDITION=respok` before the command is RESPOK's); what was
added is read back from WooCommerce's own cart in a request of its own:

```
plugins/webyar-woocommerce/tests/integration/run.sh up     # MariaDB + WordPress + WooCommerce, built package
plugins/webyar-woocommerce/tests/integration/run.sh test   # cart_checks.py (96 checks)
plugins/webyar-woocommerce/tests/integration/run.sh browser  # the shipped widget in the shop's pages (e2e/shopRealStore.spec.ts)
plugins/webyar-woocommerce/tests/integration/run.sh down   # stop everything, delete its folder
```

## Uninstall / disconnect

`uninstall.php` removes plugin-owned options (`autoload=no` group),
scheduled Action Scheduler jobs, transients (including the replay-guard
cache), and the locally stored encrypted installation credential. It never
touches WooCommerce's own product/order data. If the uninstall request
cannot reach Web Yar to revoke server-side (network down during
uninstall), local secret deletion still happens — the next check marks the
connection `offline` (`store_plugin_inactive`), and the owner disconnects it
in Plugins.

Disconnecting, from either side, destroys the key and deletes Web Yar's copy
of the catalogue at once; conversations stay. Connecting the same store again
keeps what the assistant was allowed; connecting another one replaces the
first (one WooCommerce store per workspace). Switching the store off in
Plugins keeps the connection and the copy (ARCHITECTURE.md, "Switched off,
replaced, disconnected").

## Staging / clone protection

A connection belongs to the address the store was connected at. The plugin
keeps that address with the credential (`approved_origin`) and compares it
with the site's own (`home`, or `WP_HOME`) every time it is about to use the
credential (1.2.7+, `CredentialStore::get()`). Host and path have to match;
http or https, a leading `www.` and a language folder in the recorded address
do not matter. Staging tools and `wp search-replace` write a copy's address
over the store's in every option, so the plugin compares with a second,
base64 record of it (`address_b64`), which they leave as it is. A store that
was connected before 1.2.7 gets that record the first time 1.2.7 uses its
connection.

On a site at another address (a staging copy made from the live database, or
a store that moved) the plugin acts as not connected: it queues and sends no
events, answers no signed request, issues no customer assertion, and asks for
no sync. Administrators see both addresses, in a notice and on the plugin's
page:

- **a copy**: "Disconnect" removes the credential from that site only. Web Yar
  is not told, and the live store stays connected. To test the connection
  itself, connect the copy to a workspace of its own: a workspace has one
  WooCommerce store, and connecting another replaces it;
- **a store that moved**: connect it again from the same page.

The chat bubble itself stays in both cases. It carries the public workspace
id alone, so a store that changed its domain keeps its chat while it waits;
disconnect on a copy that should not show it.

A store that answers at several addresses of its own can say so with the
filter `webyar_commerce_is_connected_site` (`$here, $connected, $current`).
Web Yar does not compare addresses for WooCommerce itself (the clone guard in
`pairing.ts` is for direct stores), so a copy running an older build of the
plugin, or one made with such a tool before the store had 1.2.7, is not
recognised.

## Updates and who may change the Web Yar URL (1.2.5+)

- **Signed releases.** The plugin offers and installs an update only when
  `/downloads/webyar-woocommerce.json.sig` is an Ed25519 signature (base64)
  over the exact manifest bytes that verifies against
  `Updater::UPDATE_PUBLIC_KEY` (the same release key as OpenCart and WHMCS).
  On download (`upgrader_pre_download`) the manifest is fetched and verified
  again, its version may not be older than the installed one (1.2.7+) and the
  zip must match its signed `sha256` and `size`; otherwise
  WordPress gets a `WP_Error`, the installed version is kept, and the refusal
  is logged, shown under Technical details and, to users who can update
  plugins, as an admin notice. A staging site may define
  `WEBYAR_UPDATE_PUBLIC_KEY` in `wp-config.php`. Fetches are https-only via
  `wp_safe_remote_get`.
- **Releasing.** The source may be ahead of what is published. An ordinary
  build (`node scripts/build-woocommerce-plugin-zip.mjs`, every image build)
  then keeps the signed zip and manifest of `public/downloads` byte for byte
  and says that the new version waits. On the release host
  `WEBYAR_WOOCOMMERCE_REBUILD=1` builds the new one,
  `scripts/sign-plugin-releases.mjs` signs it, and the registry's version is
  raised in the same commit: the exact steps are in
  `docs/visitor-widget/P4.md` §5.6. Unsigned packages for a test store:
  `node scripts/build-plugin-test-packages.mjs` (`.plugin-packages/`, not in
  git). Stores on
  1.2.0–1.2.4 (unsigned-era updater) take 1.2.5 once; after that only signed
  releases install.
- **1.2.7** is the published version, signed for both editions; the source is
  **1.3.0** (the cart in the chat), which waits for its release. On 1.2.7 a
  store presses "Sync products" once after taking it, which removes the
  products a visitor cannot find in the shop that older builds had sent.
- **Capabilities.** `manage_woocommerce` (shop managers) sees the screen,
  tests the connection, syncs and toggles the widget. Setting the Web Yar /
  API URL, connecting, the pairing callback and disconnecting require
  `manage_options`: the URL decides where every storefront page loads a
  script from. URLs must be https (no credentials, query or fragment);
  pairing uses `wp_safe_remote_post`, so a Web Yar on localhost or a private
  IP needs WordPress's `http_request_host_is_external` filter in development.
