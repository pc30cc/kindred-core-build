# Connector Protocol — `webyar-commerce/1`

## Capability handshake

The plugin never assumes Web Yar wants a capability, and Web Yar never
assumes the plugin has one. `GET /wp-json/webyar/v1/health` (signed)
returns:

```json
{
  "protocol_version": "webyar-commerce/1",
  "connector_version": "1.2.6",
  "woocommerce_version": "9.4.1",
  "wordpress_version": "6.7.1",
  "hpos_enabled": true,
  "capabilities": [
    "store.read", "products.read", "catalog.export", "availability.read",
    "orders.read", "tracking.read", "customer_context", "events.push",
    "widget.bootstrap"
  ],
  "catalog_ready": true
}
```

Web Yar stores this on the `commerce_connections` row
(`connector_version`, `protocol_version`, `capabilities`, `last_seen_at`,
plus platform versions). Every gateway call checks the capability is
present before calling the corresponding route; an absent capability
produces `commerce_permission_denied` (or, if genuinely unsupported by
the installed connector version, `connector_outdated`), never a raw 404
surfaced to the AI.

What a handshake finds is written to the connection and answered to whoever
asked for the check (`runCapabilityHandshake`); a check that works clears the
last error, and an answer to a key that the store no longer has is not written
(`connectionState.ts`). The panel's words for each code:
`shared/plugins/errorCodes.ts`.

| The store's answer | `health` | code |
|---|---|---|
| as expected | `connected` | none |
| 401/403 of our plugin, or no key on file | `authentication_error` | `commerce_permission_denied` |
| 404: the site is there, the plugin is not active | `offline` | `store_plugin_inactive` |
| OpenCart: `not_connected`, `store_mismatch`, `extension_disabled`, `extension_not_installed` | `offline` | `commerce_not_connected` |
| no such name, no connection, 5xx | `offline` | `commerce_live_unavailable` |
| something else in the plugin's place: a page, a redirect, a firewall's refusal, also in JSON; or our answer with something printed in front of it | `offline` | `commerce_invalid_response` |
| too slow | `offline` | `commerce_timeout` |
| an unknown protocol | `protocol_mismatch` | `protocol_mismatch` |
| WHMCS tables the addon cannot read | `degraded` | `schema_unsupported` |
| OpenCart: another base URL or store id | `stale_origin` | `store_stale_origin` |

A refusal is our plugin's only in our plugin's own shape
(`StoreAnswerError.said`): WooCommerce one of the codes of its key check
(`KEY_REFUSALS`), WHMCS `ok: false`, OpenCart a `_meta` (only
`extension_not_installed` comes without). Whatever else says 401 or 403 did not
look at our key, so connecting again would change nothing. An OpenCart whose
answer cannot be read is asked at the other major version's route too; when the
shop has no such address, the first answer is the one that counts.

`POST …/connections/:id/test` answers 200 with `health`, or 424 with the code,
`health` and `checkedAt` (not 502: Cloudflare replaces that body); 429
`check_rate_limited`; 409 `not_connected` once the store is disconnected, and
`plugin_paused` while it is switched off. The
store's own signed `POST /api/commerce/connection/test` answers WHMCS and
OpenCart the same way; WooCommerce gets 200 once its request is accepted,
since it shows any other status as a refused request.

A store that nobody checks on a schedule also says how it is by what it answers
when the assistant reads it (`storeAnswer.ts`: which answers are about the
connection, and which only about the question). What something else answers in
its place may be about the visitor's words alone, which a firewall reads too.
It is not held against the store: the store is asked itself, by the check
above, which carries none of them (`recheckStore`: three tries, at most once in
ten minutes). OpenCart: OPENCART.md §9; WHMCS: WHMCS.md §8.

## Plugin REST surface (narrow, schema-defined — no generic proxy)

```
GET  /wp-json/webyar/v1/health
POST /wp-json/webyar/v1/products/search
POST /wp-json/webyar/v1/products/resolve
POST /wp-json/webyar/v1/products/availability
POST /wp-json/webyar/v1/orders/lookup
POST /wp-json/webyar/v1/orders/tracking
POST /wp-json/webyar/v1/orders/verify-contact
GET  /wp-json/webyar/v1/catalog/export
```

A route is requested at the shop's recorded address
(`commerce_connections.store_id`, `server/services/commerce/storeAddress.ts`),
which may name a folder (`https://example.com/shop/wp-json/…`). The signed
path is always the one above: the plugin signs its route and never sees the
folder.

Every route: `permission_callback` requires a valid signed request (never
`__return_true`), Zod-equivalent PHP schema validation on input, a fixed
response shape (never a raw WooCommerce object dump), and per-route rate
limiting. `products/resolve` and `products/availability` accept **arrays**
of ids so a 5-product live-revalidation batch is one HTTP round trip, not
five. `products/resolve` also takes an optional `language` (`de`, `pt-BR`;
1.3.0): in a shop with a multilingual plugin the titles and the product pages
come back in it, everything else as without it.

## Direct connectors (OpenCart)

A store-family provider without a catalogue index (`usesCatalogIndex:
false` in `server/services/commerce/connectors/registry.ts`, which
`isDirectProvider()` in `providers.ts` reads) has no catalogue export, no
events and no sync. Its extension exposes ONE signed route and a whitelist
of operations. The signature is the same `webyar-commerce/1` HMAC, over the
canonical path `/opencart/v1/<op>`:

```
POST {storeUrl}index.php?route=extension/webyar/module/webyar.api&op=<op>&store_id=<id>   OpenCart 4.1.x
POST {storeUrl}index.php?route=extension/module/webyar/api&op=<op>&store_id=<id>          OpenCart 3.0.5.x

health · products/search · products/get · products/reviews · catalog/categories
orders/list · orders/get · orders/tracking · orders/returns
```

Differences from the indexed (WooCommerce) surface:

- **Capabilities** add `reviews.read`, `returns.read` and `search.direct`.
  They do not include `catalog.export` or `events.push`. There is no
  `catalog_ready`.
- **Store scope**: the body carries `store_id`. The extension refuses a body
  whose store differs from the one OpenCart resolved for the request (one
  installation per OpenCart store; multi-store is several connections).
- **Private operations** carry `customer: { id, session_ref }` in the signed
  body. `session_ref` is opaque: it is encrypted under a key that never
  leaves the store. The extension decrypts it, re-reads that OpenCart
  session (read-only) and checks that the same customer is still signed in,
  active and in scope, on every call. A Web Yar-side link alone grants nothing.
- **Pagination**: `page` / `page_size`, at most 10. Summaries first, details
  for at most 10 ids in one call.
- **Every response** carries `_meta.db` (queries, reads, writes, ms) so the
  store-side cost is observable.
- **Money**: the store returns `{ amount, currency, formatted, tax_included }`
  in the context it actually used: language, currency, customer group and
  tax address. The formatted string is passed through untouched.
- **Errors** map to the same taxonomy below. Identity failures are
  `identity_required` / `identity_expired` / `order_access_denied`. An auth
  or identity error never falls back to cached private data.

Per-turn bounds for direct providers: at most `MAX_COMMERCE_CALLS_PER_TURN`
(3) store calls in one `COMMERCE_TOOL_DEADLINE_MS` (6 s) budget, each call
given only the time left. At most one retry, only for a transient transport
error or a 5xx (re-signed with a new nonce). Evidence given to the model is
capped at 7,000 bytes. See OPENCART.md §4, §6 and §9.

## WHMCS addon surface

WHMCS is addressed through one endpoint,
`<SystemURL>/modules/addons/webyar/api.php`, `POST` with a JSON body
`{ op, params, grant }`. It uses the same `webyar-commerce/1` signature
scheme as the WordPress plugin, computed over the fixed logical path
`/webyar/whmcs/v1` (the physical path depends on where WHMCS is installed).
Operations are a closed list: `health`, `catalog.search`, `catalog.browse`,
`session.check`, and `list` / `get` for `services`, `domains`, `invoices`,
`orders` and `tickets`. There is no write operation. Lists return at most 10
items and `has_more`. Details, grant rules and limits are in
[WHMCS.md](WHMCS.md).

| Addon answer | Web Yar error |
|---|---|
| 401 (signature, replay, clock) | `commerce_permission_denied` (health → `authentication_error`) |
| something else in the addon's place: a page, a redirect, a firewall | `commerce_invalid_response`; in JSON the error of its status below (health: only by the check that follows) |
| 403 `grant_invalid` | `identity_expired` → binding revoked, visitor asked to sign in |
| 403 `permission_denied` (WHMCS user permission) | `account_permission_denied` |
| 403 `feature_disabled` (section off in the addon) | `commerce_permission_denied` (about the question: the connection works) |
| 404 | `resource_not_found` (another client's id looks the same) |
| 409 `schema_unsupported` | `connector_outdated` |
| 429 | `rate_limited` |
| 5xx / network | `commerce_live_unavailable` (one retry when time allows) |

## Money

```ts
type Money = { amountMinor: string; currency: string };
```

`amountMinor` is a **string-encoded integer** in the currency's minor unit
(e.g. IRR has no minor unit in WooCommerce's usual configuration — the
adapter stores the exact value WooCommerce reports and never invents a
cents-based conversion). No floating-point money anywhere in the pipeline.
A WooCommerce product's price is the one its page shows, with or without tax
([WOOCOMMERCE.md](WOOCOMMERCE.md), "Which price is told").

## Canonical product / variant contracts

See `shared/commerce/types.ts` for the authoritative TypeScript types
(`CommerceProduct`, `CommerceVariant`, `CommerceTaxonomy`,
`CommerceAttribute`, `StockState`, `Money`). The plugin's PHP
`ProductReader` produces the equivalent JSON shape server-side so Web Yar
never has to guess field names per WooCommerce version.

The index counts stock in whole units, rounded down (2.5 metres is 2; less
than one is an unknown quantity, with its stock state). A product the index
refuses for what it says is logged and passed over; the ones after it are read.

## Events

```ts
type CommerceEvent = {
  event_id: string;          // UUID, plugin-generated, idempotency key
  installation_id: string;
  type: 'product.created' | 'product.updated' | 'product.deleted'
      | 'variation.created' | 'variation.updated' | 'variation.deleted'
      | 'stock.changed'
      | 'order.created' | 'order.updated' | 'order.status_changed';
  entity_id: string;
  entity_version: string;    // WooCommerce updated_at, or the later moment every price changed (ISO 8601 UTC) — used for out-of-order protection
  occurred_at: string;       // ISO 8601 UTC
  protocol_version: 'webyar-commerce/1';
  payload: Record<string, unknown>; // bounded, normalized, never raw postmeta
};
```

Ingestion (`server/routes/commerce/events.ts`) is idempotent on
`(installation_id, event_id)` via a unique constraint on
`commerce_event_receipts` — a duplicate delivery inserts nothing and
returns the original outcome. The plugin sends `product.deleted` for a
product taken off the shop as well (draft, private, hidden, …), not only for a
deleted one. Product/stock upserts additionally compare
`entity_version` against the stored row's `entity_version`: an event whose
version is older than what's stored is accepted (for idempotency) but
produces **no state change** — this is what makes out-of-order delivery
(an older event arriving after a newer one, e.g. after the initial sync
races a live update) safe. The version counts whole seconds, and a store
moves stock without touching it, so a write carrying the **same** version is
applied when it says something else and leaves the row untouched when it
does not (migration 378).

Refusals: 401 for any signature that does not verify, and for a store that was
disconnected (its key is gone); the plugin then tells its admin that the key is
refused, and drops the event for good. A signature that could not be checked
(our database did not answer) is no refusal: 503, which the plugin sends again.
A store switched off in Plugins gets
`{ ok: true, status: 'ignored' }`: the event is dropped, and the full sync of
switching it on makes up for it.

## Sync

- **Initial sync**: paginated (`per_page=50`, bounded), resumable via
  `commerce_sync_cursors` (stores last-seen `after` cursor + page), and
  version-aware on upsert (never overwrites a newer row with an older
  page's stale data — same `entity_version` comparison as events). A store
  that is connected again starts from the first page.
- **Heavy pages**: the export has limits of its own, 4 MB and 30 s a page
  (`bulk` in `httpClient.ts`; every other call keeps 512 KB and 8 s). A page
  the store cannot deliver in one answer (too big, too slow, a 5xx other than
  503) is read as five of `per_page=10`, and so are the pages after it in that
  run. The cursor counts pages of 50 either way.
- **Turns**: the worker reads one shop at a time, at most 20 pages or about
  two minutes a run; a job with pages left goes behind the shops waiting
  (migration 378c), so one large catalogue never holds up the others.
- **An end to every walk**: a page without products that promises more is a
  failed attempt (`commerce_invalid_response`), and a shop may bring 200,000
  products at most: past that its job ends as `catalog_too_large` and only a
  sync somebody asks for starts the walk over.
- **Incremental sync / reconciliation**: bounded query by
  `modified_after=<last_cursor>`, not a full catalog re-read. The store
  answers with its whole catalogue once after its tax settings, tax rates or
  currency changed: every price did, and no modified date. The 15-minute pass handshakes
  every indexed store that is not switched off or disconnected (also one whose
  first handshake never finished, or that refused our key or protocol), and
  queues a sync only for one that can be read.
- **Removal by a full sync**: a full sync ("Sync now", or a first sync)
  removes the products the store no longer lists, for a deletion whose event
  never arrived; an incremental one never does. The export is paged by number,
  so a product leaving an already read page moves the later ones up and one can
  go unlisted: when an indexed product was not met, the catalogue is walked a
  second time (page 1 again, the cursor keeps `sweep_epoch` and names the job
  in `after_cursor`; another job starts over), and only what neither walk met
  is removed. A page whose products could not be stamped as seen is read again;
  an answer without a `products` list is an error, never an empty catalogue; a
  product first indexed while the sync ran is left alone
  (`commerce_sweep_absent_products`, migration 312).
- **A deletion is not final**: a listed product whose deletion was recorded
  (`commerce_deleted_entities`) before its page was asked for is taken back at
  the version the store sends, in every kind of sync. Events keep the version
  rule: only a strictly newer one brings a deleted product back.
- **Concurrency**: a Postgres advisory-lock-style lease row
  (`commerce_sync_jobs.leased_until`) prevents two sync runs for the same
  connection from running simultaneously; a crashed worker's lease expires
  and is reclaimed rather than blocking forever. A run confirms its lease
  before each write: a job deleted by a switch, a disconnect or a new pairing
  writes nothing more.
- Before `catalog_ready = true`, `commerce.search_products` returns a
  deterministic `catalog_syncing` result — never an empty-looking "no
  products" answer.

## AI tool registry

Tools: `commerce.search_products`, `commerce.get_product`,
`commerce.get_availability`, `commerce.get_store_info`,
`commerce.get_order_status`, `commerce.get_tracking`,
`commerce.get_customer_orders`. Each has a strict Zod input schema, a
result schema, a timeout, a required billing capability, an identity
requirement (`none` / `verified_customer` / `verified_order`), and bounded
output (result count + serialized byte cap).

Per-turn hard bounds (`server/services/ai-agent/commerce-tools/limits.ts`):
`MAX_COMMERCE_CALLS_PER_TURN = 3`, `MAX_RESULTS_PER_TOOL = 8`,
`MAX_SERIALIZED_BYTES_PER_TOOL = 12_000`, `COMMERCE_TOOL_DEADLINE_MS = 6_000`
(overall budget across every commerce tool call in one turn). These mirror
the existing `MAX_ACTIONS_PER_TURN` bounding philosophy in
`server/services/ai-agent/actions/planner.ts`.

## Error taxonomy

`commerce_not_connected`, `commerce_permission_denied`,
`commerce_live_unavailable`, `commerce_timeout`,
`commerce_invalid_response`, `product_not_found`,
`variation_not_available`, `identity_required`, `identity_expired`,
`order_not_found`, `order_access_denied`, `connector_outdated`,
`protocol_mismatch`, `catalog_syncing` (indexed providers only), and for WHMCS
`resource_not_found`, `account_permission_denied`, `rate_limited`. These are the only strings the AI
tool layer ever sees for a failure; underlying exceptions/stack traces are
logged server-side only, never forwarded.

## Version compatibility

Web Yar defines `minimum_plugin_version` and the current
`protocol_version`. A plugin below the minimum gets `connector_outdated`
on every gated tool call and a health-screen warning; a protocol mismatch
(major version bump) is rejected before any live call is attempted. Within
the `webyar-commerce/1` window, additive-only response fields are the
compatibility rule — no field is ever removed or repurposed without a
protocol version bump.

## Two dialects: Iran and International packages

The plugins are packaged twice from the same sources
(`scripts/build/pluginEdition.mjs`): the Iran region's packages, exactly as
installed shops run them, and the International (RESPOK) packages, renamed
by a deterministic rewrite. The protocol is the same; only names differ
(`server/services/commerce/pluginDialect.ts`):

| | Iran (legacy) | International (neutral) |
|---|---|---|
| Headers | `X-WebYar-Installation/Timestamp/Nonce/Signature/Protocol/Correlation` | `X-Platform-…` (same suffixes) |
| Protocol (first line of the string-to-sign) | `webyar-commerce/1` | `platform-commerce/1` |
| Identity assertion audience | `webyar-widget` | `platform-widget` |
| WHMCS signed path | `/webyar/whmcs/v1` | `/platform/whmcs/v1` |
| Module code | `webyar`: `/wp-json/webyar/v1`, `modules/addons/webyar/api.php`, OpenCart `extension/webyar/module/webyar.api` | `respok`: `/wp-json/respok/v1`, `modules/addons/respok/api.php`, `extension/respok/module/respok.api` |
| Packages | `webyar-woocommerce.zip`, `webyar-whmcs.zip`, `opencart/4.1/webyar.ocmod.zip`, `opencart/3.0/webyar-oc3.ocmod.zip`, `opencart/manifest.json` | `respok-woocommerce.zip`, `respok-whmcs.zip`, `opencart/4.1/respok.ocmod.zip`, `opencart/3.0/respok-oc3.ocmod.zip`, `opencart/respok-manifest.json` |

Every deployment accepts both. Inbound, the headers are read in the
dialect whose `*-Protocol`/`*-Installation` header is present (never mixed)
and the protocol must be that dialect's. Outbound, a store is called in the
dialect its connection recorded (`commerce_connections.protocol_version`):
set at pairing from the module code in the plugin's callback URL, then from
the protocol the store reports in its handshake. An unknown value is the
legacy dialect. Each build of the web app offers only its brand's packages.

### Signing a release (both editions)

Installed plugins only take an update whose manifest carries an Ed25519
signature from the one release key they trust (`UPDATE_PUBLIC_KEY`, the same
for every plugin and both editions). The key lives on the release host, never
in this repository. After a build has produced new packages and manifests:

```sh
node scripts/sign-plugin-releases.mjs --key /path/to/release-key.pem --edition respok --dry-run   # what would be signed
node scripts/sign-plugin-releases.mjs --key /path/to/release-key.pem --edition respok             # or: iran | all
git add public/downloads/*.json.sig public/downloads/opencart/*.json.sig && git commit
```

The script refuses a key whose public half is not `UPDATE_PUBLIC_KEY`, skips a
manifest whose `.sig` already verifies, and refuses a manifest whose archive
no longer matches its sha256/size (rebuild first). Once signed, a version is
frozen: rebuilds keep its archive byte for byte.

### A store on the previous build

A store that paired with the Iran-named build keeps working on either
deployment (both dialects are accepted), but the International deployment
does not serve that build's update feed. Its connections API marks such a
connection `plugin_edition: 'previous'` (and shows its protocol as
`commerce/1`), and the RESPOK panel asks the owner to install the RESPOK
plugin, pair it, then remove the old one (`PreviousPluginNotice`).
