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
request completes. Checkout performs no Web Yar call, synchronous or
asynchronous, at all: cart/checkout/payment/order-creation are wired to
zero Web Yar hooks.

## Structure

See the plugin at `plugins/webyar-woocommerce/`. Namespace
`WebYar\WooCommerce`, PSR-4 autoloaded from `src/`. No Composer
dependencies beyond the autoloader — native PHP crypto
(`hash_hmac`, `sodium_crypto_secretbox` where available, `openssl`
fallback), WordPress APIs, WooCommerce CRUD, and Action Scheduler (already
a WooCommerce dependency, not a new one).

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

A single settings toggle injects the existing Web Yar loader snippet
(the same one from `src/pages/app/settings/IntegrationsPage.tsx`'s
copy-snippet flow) with this workspace's website id — it does not bundle
a second widget runtime. If a loader script for the same website id is
already present (detected via a DOM/script-tag scan hook the plugin
exposes at `wp_footer` priority 5), the plugin skips injection to avoid a
double-loaded widget.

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

Web Yar only ever calls the origin approved at pairing
(`commerce_connections.approved_origin`), so a cloned or staging site is never
read. The WooCommerce plugin does not report its own address, so a copy that
still holds the key can send events; clear the plugin's settings on a staging
copy. Only OpenCart is checked for a changed address (`stale_origin`).

## Updates and who may change the Web Yar URL (1.2.5+)

- **Signed releases.** The plugin offers and installs an update only when
  `/downloads/webyar-woocommerce.json.sig` is an Ed25519 signature (base64)
  over the exact manifest bytes that verifies against
  `Updater::UPDATE_PUBLIC_KEY` (the same release key as OpenCart and WHMCS).
  On download (`upgrader_pre_download`) the manifest is fetched and verified
  again and the zip must match its signed `sha256` and `size`; otherwise
  WordPress gets a `WP_Error`, the installed version is kept, and the refusal
  is logged, shown under Technical details and, to users who can update
  plugins, as an admin notice. A staging site may define
  `WEBYAR_UPDATE_PUBLIC_KEY` in `wp-config.php`. Fetches are https-only via
  `wp_safe_remote_get`.
- **Releasing.** `node scripts/build-woocommerce-plugin-zip.mjs` builds a
  reproducible zip and manifest; sign on the release host with
  `openssl pkeyutl -sign -rawin -inkey <key> -in webyar-woocommerce.json | base64 -w0 > webyar-woocommerce.json.sig`
  and commit the `.sig`. A signed version is frozen on rebuild. Stores on
  1.2.0–1.2.4 (unsigned-era updater) take 1.2.5 once; after that only signed
  releases install.
- **Capabilities.** `manage_woocommerce` (shop managers) sees the screen,
  tests the connection, syncs and toggles the widget. Setting the Web Yar /
  API URL, connecting, the pairing callback and disconnecting require
  `manage_options`: the URL decides where every storefront page loads a
  script from. URLs must be https (no credentials, query or fragment);
  pairing uses `wp_safe_remote_post`, so a Web Yar on localhost or a private
  IP needs WordPress's `http_request_host_is_external` filter in development.
