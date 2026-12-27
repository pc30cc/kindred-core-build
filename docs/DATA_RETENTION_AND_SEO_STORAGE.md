# Data retention & SEO storage model

Two independent subsystems, introduced by `database/migrations/169_data_retention.sql`
and `database/migrations/170_seo_url_observation_model.sql`. Neither deletes any
existing data on install: every seeded deleting policy ships `enabled = false`
(the visitor tracking policies of migration 281, below, included).

## 1. Central data retention

### Source of truth
`public.data_retention_policies` — one canonical row per (table, lifecycle).
The DB, not the app, enforces coherence via the `data_retention_mode_shape`
CHECK constraint:

- `permanent` — no retention window may be set at all.
- `rolling` — requires a positive `hot_retention_days`.
- `latest_n_runs` — requires a positive `keep_last_n`.
- `archive_then_delete` — requires `archive_enabled` and a positive `archive_after_days`.

`public.data_retention_runs` records every execution: `running | completed |
partial | failed | skipped`, plus `rows_matched / rows_archived / rows_deleted /
bytes_archived / batches / error / metadata`.

### What is permanent (never deletable here)
Billing ledger, invoices and invoice lines, payments and payment allocations,
wallet ledger, AI run settlements, subscription periods, workspaces, profiles,
conversations, conversation messages, contacts, knowledge base articles.

These are seeded `retention_mode = 'permanent'`, category `financial` or `core`.
Three layers block deletion:
1. the CHECK constraint (a permanent policy cannot hold a deletion window),
2. `data_retention_delete_batch()` refuses permanent / disabled policies,
3. `retentionService.runPolicy()` short-circuits to `skipped` for
   `PROTECTED_CATEGORIES` (`financial`, `core`).

Product-level retention for conversations, messages, contacts, users,
workspaces and KB source content is explicitly **out of scope** until a
product retention behaviour is defined.

### Execution model
`server/services/retention/retentionService.ts`:
- bounded batches only (`batch_size`, hard cap `MAX_BATCHES_PER_RUN = 200`),
  with a short pause between batches — no long transactions, no table locks,
  no blind `DELETE`;
- idempotent: re-running after a failure simply continues from the remaining
  expired rows; a crashed run leaves a `running` row that the next pass closes;
- `dryRun` counts via `data_retention_count_expired()`, for a policy that is off
  too, and deletes nothing;
- `archive_then_delete` without a registered archive adapter finishes `partial`
  with `archive_adapter_unavailable` and deletes nothing.

Archiving goes through `server/services/retention/archive.ts` — a registry, not
a storage implementation. The intended production adapter is Parquet + ZSTD to
S3-compatible object storage; JSON/HTML are exports, not archive formats.

### Scheduling
`worker/retention/index.ts` (worker kind `retention`), controlled by
`RETENTION_INTERVAL_MS` and `RETENTION_DRY_RUN`.

### Visitor tracking data (migration 281)
`281_widget_visitor_privacy.sql` seeds five `rolling`, `workspace_overridable`
policies for the chat widget's visitor tracking tables — `visitor_sessions`
(by `last_seen_at`), `visitor_page_views` (`viewed_at`), `web_analytics_events`,
`widget_smart_events` and `widget_ai_nudges` (`created_at`) — at 395 days
(13 months), so visitor data need not be kept forever (GDPR / ePrivacy,
finding P-01). Like every other deleting policy they ship **disabled**, and
a Super Admin turns each one on in Super Admin → Data Retention (preview
first: the count of what the first run would delete). Re-running 281 never
touches a policy that is already there, so an enabled or tuned policy stays
as the Super Admin left it.

**Migration 171's fence holds for them too.** `visitor_data_retention_delete_batch`
refuses to delete (`retention_cleanup_not_ready`), exactly as
`data_retention_delete_batch` has since 171: an enabled visitor policy
previews (its count works, per workspace), but its runs, the six-hourly
sweep's and "Run" alike, end `failed` with that error and delete nothing.
The fence stays until the owner lifts it in a reviewed migration of its
own, which replaces the function with the bounded per-workspace delete
(the statement is in 281's header, section 4).

A workspace may choose its own period (30–1095 days,
`widget_settings.visitor_data_retention_days`, Settings → Privacy requests →
Visitor privacy), which replaces the 395 days for its own rows once the
policy is enabled and the fence lifted; while it is disabled, that card says
nothing is deleted yet. `runTimeBased` sends such a policy to
`runPerWorkspace`, which counts and (once the fence is lifted) deletes
workspace by workspace with each one's period
(`visitor_data_retention_count_expired` / `_delete_batch`). The backend runs
the five every six hours itself (`server/services/privacy/visitorRetention.ts`,
first sweep 10 minutes after boot), whether or not the `retention` worker is
deployed; a disabled policy is skipped there (no run is opened, no row is
read for deletion, and `_delete_batch` itself refuses a disabled policy).
Once the fence is lifted, deleting a session deletes its page views and
presence (ON DELETE CASCADE) and unlinks its analytics events, calls and
article votes; conversations and their messages stay.

### The widget's form answers (migration 450)
One more `rolling` policy, seeded **disabled**: `widget_form_submissions` (730
days after the answer). It is platform-wide (`workspace_overridable` off), so
the workspace's own period above and its six-hourly sweep do not touch it: once
enabled it runs like every other generic policy, from Super Admin → Data
Retention or the `retention` worker, and 171's fence holds its delete too.
Nothing is deleted until then. Erasing a person deletes their form answers at
once, whatever the policy (`services/privacy/anonymizer.ts`), and an export has
them (`form_submissions.json`).

### The widget's guided flows (migration 450b)
Likewise seeded **disabled**, `rolling` and platform-wide: `widget_flow_runs`
(180 days after a visitor's last step). The conversation keeps the readable
line of what was chosen. Erasing a person deletes their runs at once, and an
export has them (`flow_runs.json`). The flows and their published revisions are
settings and have no period.

### Visitors' tickets (migration 452)
No policy of their own: a ticket (`visitor_tickets`) is a subject and a
reference beside its conversation, and is deleted with it. Erasing a person
clears the subject and who sent it at once and leaves the reference, and an
export has them (`tickets.json`).

### The raw visitor IP (migration 327)
Not one of the policies above: it removes an address, never a row. A
workspace may keep its visitors' raw IP (`widget_settings.store_raw_ip`, off
by default); how long is the platform's setting, Super Admin → Map & Geo →
"Raw IP retention (days)" (`geo.raw_ip_retention_days`, 0–365, 7 unless
changed). The backend clears what is older every six hours, first 15 minutes
after boot (`server/services/geo/rawIpRetention.ts`, one replica at a time,
through `visitor_raw_ip_clear_expired()`):

- `visitor_sessions.ip_raw` of a session last seen before the period,
- `contacts.metadata.first_ip` of a contact created before it (no longer
  written, and left out of every contact the panel reads),
- `identity_merges.metadata.ip` of a merge made before it.

The `ip_hash` (keyed by `PLATFORM_SIGNING_SECRET`, never sent to a client), the
resolved country and city and the rows themselves stay. `0` keeps none past
the next pass. A pass that cannot read the setting, or finds no whole number
of days in range there, removes nothing. An address removed cannot be brought
back, so raise the period before it runs out, not after.

The same rounds remove the rows of the two geo caches past their `expires_at`
(`geo_ip_cache`, and `visitor_geo_cache`, which nothing writes any more): the
place of an address is kept there for "Cache TTL (seconds)" (`geo.cache_ttl_seconds`, 30
days unless changed), by the address's `ip_hash`. Super Admin → Map & Geo →
"Purge expired cache rows" does it at once.

### Admin surface
Super Admin → Data Retention (`/admin/retention`), served by
`server/routes/adminRetention.ts` behind `requirePlatformAdmin`. Permanent and
protected policies render read-only — no Edit / Run controls at all — and the
server rejects such requests independently of the UI.

## 2. SEO URL / observation model

`seo_pages` stored one full row per page per crawl, so an unchanged 50k-page
site cost 50k rows on every crawl. The new model separates identity from
observation:

- `seo_urls` — canonical URL per (workspace, site), stored once, never deleted
  by retention;
- `seo_crawl_url_membership` — which URLs were seen in which crawl (tiny row),
  with what that crawl measured: how the URL was found, its depth, its response
  time and the links to it (migration 399);
- `seo_crawl_observations` — a full observation row written **only** when the
  content hash of the comparison-relevant fields changes
  (`new | changed | unchanged | removed | restored`).

`server/services/seo/urlRepository.ts` owns hashing (`hashUrl`,
`computeObservationHash` — fixed field order, never `JSON.stringify` over an
arbitrarily ordered object), upserts, `finalizeCrawlUrlModel` (marks URLs
absent from this crawl as `removed`), `compareCrawlUrlSets` and
`getSeoStorageMetrics`.

Writes are wired into `crawlSite.ts` inside a `try/catch`: the new model must
never break an in-flight crawl. Reports still read the legacy tables — the new
model is additive until cutover.

`seo_retention_prune_crawl_details()` keeps the latest N **successful** crawls
per site, pruning page/link detail in bounded batches while keeping membership
rows, so historical trends survive.

### Backfill
`POST /api/admin/retention/seo-storage/backfill` (or the button on the SEO
storage tab) converts existing crawls incrementally, 25 crawls per pass: the
ended ones that only the older tables hold. A crawl that stored itself in the
canonical tables, and any summary already there, is left as it is.

## Rollout order
1. Apply migrations 169 and 170.
2. Run the SEO backfill to convergence.
3. Review policies in Super Admin; dry-run each one before enabling.
4. Enable the `retention` worker.

## Exporting and erasing one person (privacy jobs)

`server/services/privacy/`: a workspace owner or admin asks for a contact's
export or deletion (`POST /api/privacy/jobs`), the worker does it.

- What is the person's is decided in one place, `subject.ts`, for both: their
  contact, visitor ids, e-mails, and the sessions, conversations, calls and
  callbacks that carry them. A row that names another contact is that
  contact's, also on a browser both used. What carries only the visitor id of
  such a browser (a visit or chat with no contact, a nudge) is left alone while
  another contact has that id, and the job's summary counts those ids
  (`shared_visitor_ids_kept`). A job for a visitor id with more than one contact
  fails: ask for the contact.
- Every list is read to its end. A visitor id or address goes into a filter
  only through `server/lib/filterValues.ts`.
- An erasure clears their messages, the copies in the timeline, call and
  callback details, what the AI kept (a run stays for the counts and its cost,
  without its texts) and their files: uploads from the widget and every
  channel, the profile photo, call recordings. A callback still open is
  cancelled. Kept: a recording on legal hold (counted in the job's summary; the
  retention sweep deletes it once the hold is lifted), the calls themselves
  (times, minutes), operators' messages and notes without addresses and
  numbers, billing records.
- A file goes before its row. When storage does not delete one, the job fails
  with every link in place; ask for the deletion again once storage works.
- Once an erasure is done, the identity on its job and on earlier jobs about
  the same person is emptied (`subject_email_hash` stays), and the audit log
  only has counts (migration 404 for older rows).
- An export is for the person: team notes are in it only when asked for, lines
  only the team sees never, operator ids are pseudonyms. Files go in up to
  100 MB in all (the archive is built in the API process's memory); the rest is
  listed in `attachments_index.json` with `exported_as: null`.
- A job whose process went away (a deploy) is marked failed within about 15
  minutes.
