# Deploying the Channels runtime (Telegram, Bale, WhatsApp, Instagram, X)

`no available server` when opening the webhook URL is **not** an application
error — it is the reverse proxy (Traefik / Coolify) saying that the domain in
`PUBLIC_CHANNELS_BASE_URL` has no running container behind it. The Channels
Gateway is a **separate deployable**; connecting a bot in the UI does not
start it.

## The three processes

| Process | Image | Public? | Needs DB? |
|---|---|---|---|
| Core API (`backend`) | `Dockerfile.server` | yes (api domain) | yes |
| Channels Gateway | `Dockerfile.channels` | **yes** (channels domain) | no |
| Channels Worker | `Dockerfile.worker` (`WORKER_KIND=channels`) | no | yes |

Without the Gateway, Telegram, Bale, WhatsApp and Instagram cannot reach you
at all (X does not call us: the Worker reads it).
Without the Worker, updates are accepted but never processed or delivered, and
no messenger can be connected, checked or repaired: the panel says that the
service is not answering.

## Shared secrets

Generate once, reuse across services (each value must be distinct):

```bash
openssl rand -hex 32   # PLUGIN_SECRETS_MASTER_KEY
openssl rand -hex 32   # CHANNELS_WEBHOOK_SIGNING_KEY
openssl rand -hex 32   # CORE_INTERNAL_SECRET
```

| Env var | Core | Gateway | Worker |
|---|---|---|---|
| `PLUGIN_SECRETS_MASTER_KEY` | yes | **never** | yes |
| `CHANNELS_WEBHOOK_SIGNING_KEY` | yes | yes | no |
| `CORE_INTERNAL_SECRET` | yes | yes | yes |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | **never** | yes |
| `PUBLIC_CHANNELS_BASE_URL` | yes | no | no |
| `CORE_INTERNAL_BASE_URL` | no | yes | yes |

The Gateway **exits on boot** if `SUPABASE_SERVICE_ROLE_KEY` or
`PLUGIN_SECRETS_MASTER_KEY` are present — do not copy the full `.env` into it.

## Coolify

1. New service → Dockerfile `Dockerfile.channels`, port **3011**, domain e.g.
   `https://channels.example.com` (Coolify issues the certificate).
2. Env: `CHANNELS_WEBHOOK_SIGNING_KEY`, `CORE_INTERNAL_SECRET`,
   `CORE_INTERNAL_BASE_URL=http://<core-service>:3001`.
3. New service → Dockerfile `Dockerfile.worker`, no domain, env
   `WORKER_KIND=channels`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
   `CORE_INTERNAL_BASE_URL`, `CORE_INTERNAL_SECRET`,
   `PLUGIN_SECRETS_MASTER_KEY`.
4. On the Core service set `PUBLIC_CHANNELS_BASE_URL=https://channels.example.com`
   (no trailing slash, no path) and redeploy.
5. In the panel, Plugins → Telegram (or Bale): **Check connection**, then
   **Repair**, so the address is registered again against the now-reachable URL.
   For WhatsApp and Instagram the owner enters the new address in their Meta
   app; the plugin's page shows it.

`CORE_INTERNAL_SECRET` is one shared value, not three independently generated
values. Copy the exact same value (with no quotes or trailing whitespace) into
Core, Gateway and Worker, then redeploy all three services.

A 401 on the internal boundary has **two different causes**, and the Worker now
names which one it hit instead of guessing:

- `CORE_INTERNAL_SECRET differs from the value configured on Core` — the values
  really are different. Copy Core's exact value and redeploy the Worker.
- `matches Core, but the proxy in front of Core strips BOTH credential headers`
  — the secret is correct and the reverse proxy is eating the credential.
  Callers send it twice (`Authorization: Bearer` and `X-Core-Internal-Secret`);
  allow at least one of those headers through the proxy, or point
  `CORE_INTERNAL_BASE_URL` at Core directly (e.g. `http://core-api:3001`)
  instead of routing through the public domain.

To inspect the boundary by hand — the endpoint is unauthenticated and returns
no secret, only booleans:

```bash
curl -s "https://api.example.com/internal/channels/auth-diagnostic"
# {"configured":true,"saw_authorization_header":false,...}
```

`configured:false` means Core itself has no secret set. `saw_authorization_header:false`
on a request that sent one proves the proxy is stripping it.


## Docker Compose (single host)

`docker-compose.yml` now contains `channels-gateway` and `channels-worker`.
Set the secrets in `.env`, put `PUBLIC_CHANNELS_BASE_URL` to the HTTPS origin
your proxy maps to port 3011, then `docker compose up -d --build`.

## Verify

```bash
curl -s https://channels.example.com/health   # {"ok":true,"service":"channels-gateway"}
curl -s https://channels.example.com/ready    # {"ready":true,"core":"reachable"}
```

- `no available server` / 502 → gateway container not running or wrong port.
- `{"ready":false,"reason":"core_unreachable"}` → fix `CORE_INTERNAL_BASE_URL`.
- `{"ready":false,"reason":"core_status_401"}` → `CORE_INTERNAL_SECRET` differs
  between Core and Gateway.
- Worker `paused before claiming jobs: CORE_INTERNAL_SECRET does not match Core`
  → copy Core's exact value to the Worker and redeploy it. Jobs already marked
  `failed` need to be requeued after authentication is repaired; merely
  restarting the Worker only resumes pending/retrying jobs.
- A chat reply (Telegram, Bale, WhatsApp, Instagram, X) is sent once: the job
  records the send on its own row before reporting to Core, so a report Core
  does not take is retried without sending again, and a media reply resumes
  at the file that failed. A text longer than one message of its provider
  (`textLimit` in `shared/channels/botProviders.ts`) goes out in parts, and a
  retry goes on with the first part that has not gone out. A 404 naming a row
  (`unknown_message`, `unknown_operation`) ends the job; only a missing route
  (`Not found`), 401 and 503 requeue it without spending a retry. Calls to
  Core time out after 30 s (`CHANNELS_CORE_CALL_TIMEOUT_MS`; uploads 90 s,
  `CHANNELS_CORE_UPLOAD_TIMEOUT_MS`).
- A provider operation (connect, disconnect, repair, profile, file fetch)
  always ends: one of a kind may be open per integration, so the Worker
  reports a job that failed for good, and Core closes the operation. If that
  report is lost too, the next request of the kind closes it
  (`operation_abandoned`) once its job has been over for a minute. A
  `409 operation_in_flight` that stays means its job still waits for a Worker.
- A disconnect marks the channel disconnected at once, then the Worker removes
  the webhook with the credential and Core destroys the credential. A provider
  that cannot be reached is asked up to three times; after that the credential
  goes anyway and the channel shows `webhook_delete_failed` (the provider keeps
  posting to a channel that refuses it, until that bot is connected again). A
  connect asked for meanwhile finishes the open disconnect first, whichever job
  the Worker takes first. A reconnect that fails leaves the channel
  disconnected.
- A customer's file whose fetch meets a rate limit, a timeout, a Core that is
  being replaced or a storage that fails for a moment is fetched again by the
  next attempts of the same job; files already stored are not. Only a file that
  cannot be had or is refused (its type, its size, the plan's storage), or one
  that still fails on the last attempt, is shown as failed. Core stores a file
  once however often it is sent: its `conversation_attachments` id is derived
  from the message and the provider's file id.
- On SIGTERM (every deploy) the Worker finishes the job it is on, hands the
  rest of its batch back at once without spending an attempt, and exits, within
  `SHUTDOWN_TIMEOUT_MS` (25 s).
- Uninstalling a plugin disconnects what it connected: a bot as above, a Gmail
  or Yahoo mailbox, every store of a commerce plugin.
- A Gmail or Yahoo mailbox whose grant was taken back shows as disconnected
  (`gmail_token_revoked`, `yahoo_token_revoked`) until a member connects it
  again; the Worker stops polling that Yahoo mailbox.
- Every number or account of a Meta app posts to the app's one callback URL.
  What is addressed to another one than the connected is left out, with one
  log line in Core per integration.
- A WhatsApp receipt (sent, delivered, read, failed) finds its message by the
  provider's id, through `conversation_messages_channel_message_id_idx`
  (migration 382, applied before the code). One the database did not take is
  answered with an error, and Meta sends the body again.
- Opening the webhook path in a browser returns `404`/`401` — that is correct;
  it only accepts `POST` with Telegram's secret header.
