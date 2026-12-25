# Commerce Integration Platform — Architecture

Status: Phase 1 (read-only) implemented. WooCommerce is the first (indexed)
connector; OpenCart is the first **direct** connector (see
[OPENCART.md](./OPENCART.md)).

## Why this exists

Web Yar's AI Agent needs to answer real commerce questions ("is this in
stock?", "where's my order?") without becoming coupled to any single
e-commerce platform. This document describes the permanent architecture:
WooCommerce today, Shopify/PrestaShop/OpenCart/EDD/Sazito later, with zero
changes to the AI Agent core or the Widget.

## Trust boundaries (the invariant)

```
Visitor
   │  (widget session cookie — server/services/widget/visitorIdentity.ts)
   ▼
Web Yar Widget
   │
   ▼
Web Yar AI Agent (server/services/ai-agent/**)
   │  commerce.* tool calls only — never a provider-specific call
   ▼
Commerce Tool Registry (server/services/ai-agent/commerce-tools/**)
   │  Zod-validated input/output, permission + identity gates, bounded rounds
   ▼
Commerce Gateway (server/services/commerce/gateway.ts)
   │  tenant resolution, SSRF-guarded HTTP, timeouts/retries, error taxonomy
   ▼
CommerceConnector contract (shared/commerce/types.ts)
   │
   ├── WooCommerce connector (server/services/commerce/connectors/woocommerce.ts)
   ├── WHMCS connector (server/services/commerce/connectors/whmcs.ts) — billing, live-only, see WHMCS.md
   ├── Shopify        [future — same contract, new adapter]
   ├── PrestaShop      [future]
   ├── OpenCart connector (server/services/commerce/connectors/opencart.ts) — direct, no index
   ├── EDD             [future]
   └── Sazito          [future]
```

The AI Agent knows `commerce.search_products`, `commerce.get_product`,
`commerce.get_availability`, `commerce.get_store_info`,
`commerce.get_order_status`, `commerce.get_tracking`,
`commerce.get_customer_orders`. It never sees `wc_get_product`,
`/wp-json/wc/v3/...`, `woocommerce_order_id`, or any provider-shaped
payload. All of that lives behind the connector adapter, which normalizes
into `CommerceProduct` / `CommerceOrder` / `TrackingResult` before anything
reaches the tool layer.

## Two deliverables

1. **Web Yar Commerce Platform** (this repo): Commerce Gateway, canonical
   product index, connector contract + WooCommerce adapter, event
   ingestion, sync worker, AI tool registry, admin UX, entitlements.
2. **`webyar-woocommerce` WordPress plugin** (`plugins/webyar-woocommerce/`):
   a lightweight bridge. It has no LLM, no prompt construction, no
   embeddings, no analytics engine. It reads WooCommerce data through
   official CRUD APIs, signs/verifies HMAC requests, and pushes bounded
   events through Action Scheduler. See `docs/commerce/WOOCOMMERCE.md`.

## How this reuses existing canonical infrastructure

This is not a parallel stack. Concretely:

| Need | Reused from | Notes |
|---|---|---|
| Encrypted credential storage | `server/lib/pluginCrypto.ts` (AES-256-GCM) + `plugin_secrets` table | Installation secrets use the exact same envelope as the Telegram connector's token. A store has one key, made at pairing; nothing replaces it but pairing again (`server/services/commerce/credentials.ts`). |
| Pairing lifecycle shape | Telegram `setup.ts` connect flow | Same pattern: stage credential → external verification → DB-authoritative ownership claim → atomic promotion → rollback-safe failure. |
| SSRF protection | `shared/net/hostGuard.ts` (`checkOutboundUrl`, `isSafeOutboundUrl`) | Used unmodified by the Commerce Gateway before every live call to a merchant's plugin origin. |
| Tenant/workspace authorization | `server/lib/workspaceAuth.ts` (`authorizeWorkspaceAccess`, `is_workspace_member` RPC) | All commerce admin routes go through this; fails closed on error. |
| Guest order identity verification | `server/services/verification/` (Generic Verification Core v1) | A new purpose (`commerce_order_lookup`) is registered in `types.ts` — this is exactly the "future consumer" the module's own docs anticipate. No second OTP system was built. |
| Billing / entitlement gating | `server/services/billing/capabilityRegistry.ts` + `server/middleware/featureGating.ts` | New `commerce`, `commerce_woocommerce`, `commerce_orders`, `commerce_customer_history`, `commerce_max_connected_stores` capability entries. The plugin catalogue's install asks for `commerce`, the gateway for `commerce` and the feature before every read. A pairing does not ask: a shop's plugin also puts the chat on the shop's pages, which needs no commerce module. The number of connected stores is not counted against `commerce_max_connected_stores` yet. |
| Audit logging | `server/services/privacy/audit.ts` pattern (`audit_logs` table) | `server/services/commerce/audit.ts` mirrors it exactly: best-effort, workspace-scoped, never throws. |
| Widget visitor identity | `server/services/widget/visitorIdentity.ts` | The customer-identity bridge binds a verified WooCommerce customer to the existing signed `dvsid` visitor cookie; no new visitor-identity mechanism. |
| Background jobs | `worker/index.ts` table-polling convention | New `commerce-sync` worker kind, new `commerce_sync_jobs` table, same shape as `ai_source_sync_jobs`. |
| Money/PII minimization philosophy | N/A (new) | See SECURITY.md — no payment data, no full billing payload, no unbounded PII mirroring. |

## Indexed vs direct stores

A store-family provider either has a catalogue index in Web Yar
(`usesCatalogIndex: true`, WooCommerce) or is read live per question
(`false`, OpenCart: a **direct** store). `server/services/commerce/providers.ts`
derives the operating profile from the registry descriptor, and nothing
else decides it:

| | WooCommerce (indexed) | OpenCart (direct) |
|---|---|---|
| Product search | canonical index in Postgres (`commerce_products`): every match of the shop ranked by how many of the shopper's words it holds, folded on both sides (`commerce_search_products`, migration 378b), revalidated live | live, on the store, per question |
| Catalogue sync / events / reconcile | yes (`commerce-sync` worker) | **none**: the worker's reconcile only sweeps `catalogIndexedProviders()` |
| Periodic health | yes | **none**: recorded from real calls (transitions only), plus a manual check rate-limited across replicas |
| `catalog_ready` gate | yes | not applicable |
| Guest order OTP | yes | no, sign-in only (`guestOtp: false`) |
| AI stage | `runner.ts` | `directRunner.ts`, from the same `runner.ts` entry point |
| Connector contract | `CommerceConnector` | `DirectCommerceConnector` (extends it; `isDirectConnector()`) |

## Data ownership

- **Knowledge Base** stays about policies/FAQ/company knowledge. It never
  receives product data.
- **Commerce Catalog** (`commerce_products`, `commerce_product_variants`)
  owns product/price/variant/attribute/category data, refreshed by sync +
  events, always subject to live revalidation for volatile fields.
- **Live Commerce** (price/stock/orders/tracking) is queried live from the
  plugin through the Commerce Gateway when freshness matters; the catalog
  is a search index, not a source of truth for money or stock.
- **Direct providers (OpenCart)** have no Commerce Catalog rows at all. Web
  Yar stores connection metadata, identity links, the ids of the last
  listed products/orders in the conversation's metadata (for follow-ups)
  and tool audit rows. See OPENCART.md §7 for the full table.

## AI integration model (important architectural decision)

This repo's AI Agent does **not** use native provider tool-calling in a
multi-round agent loop (see `runInternal`'s `<ai_actions>` text-convention
plan in `server/services/ai-agent/actions/`). Commerce tools are therefore
integrated the same way Knowledge Base retrieval is: as a **new pipeline
stage** (`server/services/ai-agent/engine/commerceStage.ts`), run once,
before generation, alongside `runRetrievalStage`:

```
preflightStage → contextStage → automationStage → runtimeDecisionStage
   → retrievalStage (KB)
   → commerceStage (NEW: detect commerce intent → run bounded commerce.*
                     tools → structured, sanitized results become part of
                     the generation context, never raw HTML)
   → answerStage → generationStage → deliveryStage
```

This keeps the existing "no unbounded agent loop, no model-invented
authorization" invariant for free — the tool calls are deterministic
function calls driven by intent detection + structured filter extraction,
not model-issued HTTP requests. See `docs/commerce/CONNECTOR_PROTOCOL.md`
§AI Tool Architecture for the bounded-round/deadline model and how a
future native-tool-calling provider would still be constrained by the same
gates.

## Provider families and connection selection

A workspace may have one shop and one billing system connected at the same
time. Each provider is described once in
`server/services/commerce/connectors/registry.ts`:

| Field | WooCommerce | WHMCS | OpenCart |
|---|---|---|---|
| `family` | `store` | `billing` | `store` |
| `usesCatalogIndex` | true — sync worker, `commerce_products`, `catalog_ready` gate | false — queried live, nothing indexed, never swept by the worker | false — a direct store, read live per question (OPENCART.md) |
| `guestOtp` | true | false | false — sign in to the store |
| `pluginId` | `woocommerce` | `whmcs` | `opencart` |
| handshake | `/wp-json/webyar/v1/health` | `health` op on `api.php` | `health` op on the extension's signed route (plus the clone guard, in `pairing.ts`) |

Which connection a turn is about is decided by
`server/services/commerce/connectionSelection.ts`, one rule for every
caller (AI stage, identity binding, link verification): a bound identity →
the page the visitor is on (origin + base path) → the only connection of
the requested family → otherwise none. There is no "newest connection"
fallback; ambiguity selects nothing. The workspace's connections are read
once per turn and shared by every stage. For the store stage
(`resolveConversationConnection` in `gateway.ts`) the page decides; the store
the visitor is signed in to is used only to break a tie that the page and
"the only one" left open (several stores, no page context).

A store that is switched off or was disconnected is never selected, but it
stays in that one read, because the chat is usually still on its pages: a
visitor there gets no store answer (`switched_off`) rather than one from the
workspace's other store. The billing family is not affected by a shop that is
gone. A store connected again at the same address has its pages back.

## Switched off, replaced, disconnected

| | What stops | What is kept | What goes |
|---|---|---|---|
| Switched off in Plugins (`workspace_plugin_installations.status = 'disabled'`) | selection, gateways, sync, checks, sign-ins; the store's events are acknowledged and dropped | the connection, its key, permissions and catalogue copy | the waiting sync, customer links (ended) |
| Switched on again | | the same | the sync cursor: a full sync is queued, since changes were dropped meanwhile |
| Another store connected (WooCommerce, WHMCS: one per workspace) | the first store | nothing of it | its installation, and by foreign key its connection row and everything about it |
| The same store connected again | | its row, permissions and catalogue copy; a full sync is queued | the waiting sync and the sync cursor, its old key and what was proven with it |
| Disconnected, from either side | everything | the row (`revoked_at`), its permissions, conversations, audit | its key, the waiting sync, the catalogue copy; customer links are ended |

The switch is read from the database with the connection
(`server/services/commerce/storeSwitch.ts`), never cached: the sync worker
hears no cache bus. A run in progress renews its lease before each write and
stops when its job was taken away. What a last write still leaves of a
disconnected store's products goes with the sync worker's next hourly clean-up
(`pruneLeftProducts` in `sync.ts`), or when the store is connected again. Code:
`lifecycle.ts`, `connectionData.ts`.

## Extending to a second connector (e.g. Shopify)

1. Implement `CommerceConnector` (`shared/commerce/types.ts`) for Shopify.
2. Declare its capability set in `server/services/commerce/capabilities.ts`.
3. Register a descriptor (family, `usesCatalogIndex`, plugin id, handshake)
   in `server/services/commerce/connectors/registry.ts`.
4. Add its own auth strategy (Shopify uses real OAuth2 — reuse the shape in
   `server/services/seo/gsc/oauthConfig.ts`, not WooCommerce's pairing flow).
5. Normalize Shopify's product/order shapes into `CommerceProduct` /
   `CommerceOrder` inside the adapter — never leak Shopify GraphQL shapes
   past the adapter boundary.
6. Run the connector contract tests in `src/test/commerce/connectorContract.test.ts`
   against the new adapter.

No AI prompt, tool schema, or generation-stage code changes are required.
