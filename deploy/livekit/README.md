# Deploying LiveKit on Coolify

This guide covers deploying the **self-hosted LiveKit voice/video provider** for this project on Coolify.

LiveKit runs as a **standalone Coolify service**, separate from the backend and frontend, and is consumed by the existing provider-based call architecture (`server/services/calls/providers/livekitProvider.ts`).

> **Deployment strategy: env-driven + startup-generated config.** At container startup, a tiny shell wrapper writes a real YAML config to `/tmp/livekit.yaml` using the environment variables you set in Coolify, then execs `livekit-server --config /tmp/livekit.yaml`. There is **no bind-mounted `livekit.yaml`** and **no inline `LIVEKIT_CONFIG` YAML blob**. This avoids two classes of failures we hit earlier:
>
> 1. **Bind-mount fragility** — Coolify's build pack staging occasionally turned `deploy/livekit/livekit.yaml` into a directory inside the container, producing `read /etc/livekit/livekit.yaml: is a directory` and a restart loop.
> 2. **Inline YAML interpolation problems** — embedding the full config in a `LIVEKIT_CONFIG` env var caused YAML parse errors, especially around `keys:` (LiveKit expects a real YAML map, not a single interpolated string).
>
> Generating the file fresh on every start, from typed env vars, sidesteps both.

---

## 1. Files in this repository

| Path | Purpose |
|---|---|
| `docker-compose.livekit.yml` | Coolify-deployable compose file. Renders `/tmp/livekit.yaml` from env vars at startup and execs `livekit-server`. |
| `.env.livekit.example` | Reference env vars for the Coolify LiveKit service. |
| `deploy/livekit/README.md` | This guide. |

> The previous `deploy/livekit/livekit.yaml` file has been **removed**. Config is rendered at runtime from env vars; nothing is bind-mounted.

The backend integration is unchanged and already wired in:

| Path | Purpose |
|---|---|
| `server/services/calls/providers/livekitProvider.ts` | LiveKit `CallProvider` implementation |
| `server/services/calls/livekitTwirp.ts` | Twirp REST + JWT signing |
| `server/services/calls/livekitConfig.ts` | DB-backed config + `toPublicView()` |
| `server/services/calls/providerResolver.ts` | Picks LiveKit per workspace |
| `server/services/calls/rtcResolver.ts` | Resolves `rtc_url` / `ws_url` |
| `server/routes/calls.ts` | `/api/calls/*` endpoints |
| `server/routes/livekitWebhook.ts` | Verifies LiveKit's signed webhooks |
| `src/hooks/useLiveKitCall.ts` | Frontend hook around `livekit-client` |

You do **not** need to deploy any additional backend code for LiveKit.

---

## 2. Coolify setup

### 2.1 Create the service
1. In Coolify → your project → **+ New Resource** → **Docker Compose**.
2. Connect this repository as the source.
3. Configure these fields **exactly**:

   | Field | Value |
   |---|---|
   | **Build Pack** | `Docker Compose` |
   | **Docker Compose Location** | `docker-compose.livekit.yml`  *(no leading slash, no `./`)* |
   | **Custom Build Command** | *(empty)* |
   | **Custom Start Command** | *(empty)* |
   | **Base Directory** | `/` |

### 2.2 Add a public domain (signaling)
1. Open the new resource → **Domains**.
2. Add a domain, e.g. `livekit.your-domain.tld`.
3. Set the **target port** to `7880`.
4. Enable **HTTPS** (Coolify issues a Let's Encrypt cert).
5. Confirm **WebSocket support** is on (default).

> If the public domain returns **`503 no available server`**, that is a **Coolify/Traefik routing problem**, not a LiveKit API/auth problem. In practice this means Coolify cannot see a healthy upstream for the domain yet — most often because the domain target port is not `7880`, the container is unhealthy, or the proxy did not get the correct internal service port.

After this, signaling must be reachable at `wss://livekit.your-domain.tld/`.

### 2.3 Open media ports on the host firewall

> ⚠️ **Don't skip this.** Coolify's reverse proxy only handles HTTP/HTTPS. WebRTC media goes directly to the host.

| Port | Protocol | Purpose | Required? |
|---|---|---|---|
| `443` | TCP | Signaling (Coolify proxy → 7880) | ✅ always |
| `7881` | TCP | ICE/TCP fallback | ✅ always |
| `50000-50100` | UDP | WebRTC media (RTC port range) | ✅ always |

The compose file publishes these ports from the container — you only need to make sure your **cloud firewall** lets them through.

### 2.4 Set environment variables

| Variable | Required | Example | Notes |
|---|---|---|---|
| `LIVEKIT_API_KEY` | ✅ | `APIabc123` | LiveKit API key (identifier). Generate with `openssl rand -hex 16`. **Must match** the API Key in Super Admin → Providers → Calls → LiveKit. |
| `LIVEKIT_API_SECRET` | ✅ | `secretvalue...` | LiveKit API secret (signing secret). Generate with `openssl rand -hex 32`. **Must match** the API Secret in Super Admin → Providers → Calls → LiveKit. |
| `LIVEKIT_LOG_LEVEL` | ❌ | `info` | `debug` / `info` / `warn` / `error` |
| `LIVEKIT_WEBHOOK_API_KEY` | ❌ | `APIabc123` | Same value as `LIVEKIT_API_KEY`. Only if you enable webhooks (§2.5). |
| `LIVEKIT_REDIS_ADDRESS` | ❌ | `redis:6379` | Multi-node only. |
| `LIVEKIT_TURN_DOMAIN` | ❌ | `turn.your-domain.tld` | Reserved for a future TURN/TLS rollout. |
| `LIVEKIT_NODE_IP` | ❌ | `auto` | The public IPv4 put in ICE candidates. `auto` (default, also when empty) finds it on every start (§3), so a server move needs only the LiveKit domain's DNS changed. An IP pins it. **A wrong address means calls connect but no audio/video flows.** |

See `.env.livekit.example` for the canonical list. The startup wrapper hard-fails fast if any required var is missing, so a misconfigured deploy surfaces the missing variable name in the container logs instead of looping silently.

### 2.5 Webhooks (optional)

Off until `LIVEKIT_WEBHOOK_URL` is set. Set it to the backend's `https://<api host>/api/calls/livekit/webhook` and redeploy: the startup wrapper adds a `webhook:` block, signed with `LIVEKIT_WEBHOOK_API_KEY` (default `LIVEKIT_API_KEY`). The backend verifies each event with the LiveKit secret in Super Admin → Providers → Calls and learns from `participant_joined` when the visitor really joins a call (the start of its duration and billable minutes).

---

## 3. How the startup command works

The compose service overrides the image entrypoint with a small shell wrapper. On every container start it:

1. Asserts that `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` are set (fails fast otherwise).
2. Finds the host's public IPv4 when `LIVEKIT_NODE_IP` is `auto` or empty: it asks Cloudflare (`http://1.1.1.1/cdn-cgi/trace`, plain HTTP to an IP, so DNS and TLS need not work), then `https://api.ipify.org`, then OpenDNS (`myip.opendns.com`), and keeps the first answer that is a public IPv4. If none answers, it leaves the address out and turns on LiveKit's own STUN discovery (`use_external_ip: true`). It never uses the container's own address, which is a Docker one. A pinned IP is used as given, with a warning in the log when the host is seen as another address. `src/test/calls/livekitNodeIp.test.ts` runs this block with stubbed sources.
3. Writes `/tmp/livekit.yaml` from a heredoc, interpolating the env vars into a real YAML map — so `keys:` is always a proper `key: secret` mapping, never a string.
4. `exec`s `/livekit-server --config /tmp/livekit.yaml` so the LiveKit process replaces the shell at PID 1 and receives Coolify's redeploy signals cleanly.

The exact command lives in `docker-compose.livekit.yml` — no extra entrypoint scripts to maintain in the repo.

---

## 4. Configure the main app to use this LiveKit

After the LiveKit service is up:

1. Open the main app → **Super Admin → Providers → Calls → LiveKit**.
2. Enter:
   - **API Key** — the value of `LIVEKIT_API_KEY`
   - **API Secret** — the value of `LIVEKIT_API_SECRET`
   - **RTC URL** — `wss://livekit.your-domain.tld`
   - **WS URL** — same as RTC URL
3. Toggle **Enabled** on and **Save**.
4. In **Super Admin → Providers → Calls** set the active provider to `livekit`.

The backend caches this for 30s (`livekitConfig.ts → CACHE_TTL_MS`).

### 4.1 Signalling through Cloudflare (WebYar, since 2026-11-03)

The two URLs are not the same on WebYar, on purpose:

- **RTC URL** (`rtc_url`, what the backend uses to talk to LiveKit):
  `wss://livekit.webyar.ai`, straight to the server.
- **WS URL** (`ws_url`, what every app and the widget connect to for
  signalling): `wss://rt.webyar.ai`, which is behind Cloudflare.

Why: phones on Iranian mobile networks lose a direct WebSocket+TLS connection
to this server after its first ~6-8 KB from server to phone. The server keeps
retransmitting and nothing is acknowledged. It is a filter, not packet size:
with `tcp_mtu_probing` on, 1024- and then 512-byte segments were dropped too.
The phone then never receives the offer that carries the other side's audio
or video. LiveKit drops it after 15 s (`NEGOTIATE_FAILED`, or
`SIGNAL_SOURCE_CLOSE` when the other side's camera was on before it joined),
and the call ends. The API and realtime already went through Cloudflare;
LiveKit's signalling was the only direct connection. Media is not affected:
UDP, TCP 7881 and TURN still go straight to the server (callers in Iran,
whose mobile data passes no media to it at all, go through WebYar's relay
there since 2026-11-04: `deploy/iran-relay/README.md`).

How it is wired:

- **Traefik:** a hand-written file in the proxy's watched folder,
  `/data/coolify/proxy/dynamic/livekit-signal-cf.yaml`. It sends
  `Host(rt.webyar.ai) && PathPrefix(/rtc)` (the SDKs' `/rtc` and
  `/rtc/validate`) to `livekit@docker`, the service this compose file names
  itself (`traefik.http.services.livekit`). That name is stable across
  deploys, unlike the names Coolify generates. The rest of `rt.webyar.ai`
  stays Centrifugo (`/connection/websocket`).
- **Setting:** `ws_url = wss://rt.webyar.ai` in both `app_runtime_config`
  rows, `call_livekit_config` and `call_rtc_endpoints`. `rtc_url` is
  unchanged. The client URL is reduced to its origin
  (`normalizeClientWsUrl`), so a path prefix cannot be used; a hostname of
  its own is the way.

Check it:
`curl -s https://rt.webyar.ai/rtc/validate` must answer LiveKit's 401
("no permissions to access the room"), not Centrifugo's.

Way back: set `ws_url` back to `wss://livekit.webyar.ai` in both rows and
delete the file. A dedicated proxied hostname (for example `lk.webyar.ai`,
proxied in Cloudflare) would replace the shared one, with the same file
pointing at it.

---

## 5. Verify the deployment

### 5.1 Signaling reachability
```bash
curl -i https://livekit.your-domain.tld/
# Expect: HTTP/2 200 with body "OK"
```

### 5.2 Container logs
In Coolify → LiveKit service → **Logs**, look for:
```
[livekit-bootstrap] generated /tmp/livekit.yaml (log_level=info, node_ip=203.0.113.10 (auto, cloudflare), ...)
starting LiveKit server   {"version": "1.7.x"}
listening on              {"port": 7880}
```
If you see `LIVEKIT_API_KEY is required` (or similar), the wrapper aborted because an env var is missing — set it in Coolify and redeploy. The bracket after `node_ip` says where the address came from: `auto, cloudflare` (or `ipify`, `opendns`), `pinned`, or `stun` when no source answered and LiveKit looked for itself. If you see `failed to determine external IP`, the STUN fallback failed too: the host has no way out, so pin `LIVEKIT_NODE_IP`. A `WARNING: LIVEKIT_NODE_IP is pinned to ...` line means the pinned address is not this host's: set it back to `auto`.

### 5.3 End-to-end smoke test
Open two operator UI tabs, start a call between them, and confirm bidirectional audio. Signaling is visible in DevTools → Network → WS. Media frames go peer↔server over UDP 50000–50100 and are NOT visible in WS frames.

If signaling works but no media:
- `LIVEKIT_NODE_IP` pinned to an address that is not this host's (look for the bootstrap WARNING line)
- UDP `50000-50100` blocked on the cloud firewall
- Both clients on networks blocking UDP **and** TCP 7881 → enable TURN/TLS later

### 5.4 What LiveKit's own TURN relays to

LiveKit's own TURN (§6) exists to reach LiveKit, so it should relay to this node's media address and to nothing else, as WebYar's relay in Iran does (its `denied-peer-ip` rules). The LiveKit version decides that; no setting of the `turn:` block does. Check it before `LIVEKIT_TURN_DOMAIN` is set and after every change of `LIVEKIT_IMAGE_TAG`:

1. Join a call and take the TURN `username` and `credential` from `getConfiguration().iceServers` of the page's `RTCPeerConnection`. Put the credential in a file of its own (`chmod 600`).
2. Run the relay probe with them, naming the node's public IPv4 as the peer to reach and, as peers to refuse, a public address, the loopback and the gateway of the container's Docker network:

   ```sh
   TURN_USERNAME='<username>' TURN_PASSWORD_FILE=./credential PEER_IP=<node ip> \
   DENIED_PEER=1.1.1.1,127.0.0.1,<gateway ip> \
   python3 deploy/iran-relay/turn_probe.py <LIVEKIT_TURN_DOMAIN> 3478 udp
   ```

Every denied peer must read `REFUSED` (exit status 0). If one reads `ACCEPTED`, move `LIVEKIT_IMAGE_TAG` to a version that refuses it (a restart drops the calls in progress), or keep LiveKit's TURN off until then.

---

## 6. Operational notes

- **No persistent volume needed** for single-node setups. `/tmp/livekit.yaml` is regenerated on every start from current env vars — there is no stale-config risk after rotating secrets.
- **Healthcheck**: a local-only probe runs `wget -qO- http://127.0.0.1:7880/ | grep -q OK` every 30s with a 20s `start_period`. It uses BusyBox `wget` (already in the alpine-based image), targets loopback only, and never depends on Coolify's reverse proxy or the public domain — so an external outage cannot flip the container to `unhealthy`. Startup failures still surface as restart loops because the entrypoint's `set -eu` + `${VAR:?}` checks abort before the healthcheck ever runs.
- **`LIVEKIT_LOG_LEVEL`** defaults to `info` if unset. The bootstrap log line echoes the resolved value (e.g. `log_level=info`) so a misconfigured env var is obvious from container logs.
- **Egress / recording** is a separate LiveKit service. Add later when needed.
- **Scaling**: set `LIVEKIT_REDIS_ADDRESS`, add a Redis service, replicate this compose service.
- **TURN**: LiveKit's own is on when `LIVEKIT_TURN_DOMAIN` is set: the startup wrapper renders the `turn:` block (UDP `LIVEKIT_TURN_UDP_PORT`, 3478; TLS `LIVEKIT_TURN_TLS_PORT`) and LiveKit hands each participant its credentials over signalling (`docs/call-center-livekit.md` §7). Check first what it relays to (§5.4). It never goes in Super Admin's RTC endpoints; a TURN server elsewhere does, like WebYar's relay in Iran (`deploy/iran-relay/README.md`).
- **Restart semantics**: a LiveKit restart drops in-flight rooms. The backend treats `CallProviderNotReadyError` as "fall through", so a brief outage during deploy surfaces as an error to clients but does not poison subsequent calls.

---

## 7. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `wss://...` returns 502 | Container down, or Coolify domain points to wrong port | Confirm `expose: ["7880"]` and Coolify domain target = 7880 |
| Signaling connects, no audio/video | `LIVEKIT_NODE_IP` pinned to another host's address, or UDP `50000-50100` blocked | Set it to `auto` (or the right IP) and redeploy; open the range on the cloud firewall |
| `unauthorized` on token mint | `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` don't match Super Admin → Providers → Calls → LiveKit | Re-enter both sides so they match exactly |
| Container exits immediately with `LIVEKIT_API_KEY is required` (or similar) | Required env var not set in Coolify | Add it in the LiveKit service's env panel and redeploy |
| Container restart loop with `cannot unmarshal !!str ... into map[string]string` | You are on an older revision that injected `LIVEKIT_KEYS` as a string. | Pull latest; the new compose renders `keys:` as a real YAML map from `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET`. |
| `read /etc/livekit/livekit.yaml: is a directory` | You are on an older revision that bind-mounted the config | Pull latest; the new compose generates `/tmp/livekit.yaml` at startup, no bind mount. |
| Calls work locally but break for some users | Their network blocks UDP and TCP 7881 fallback | Plan a TURN/TLS rollout |
