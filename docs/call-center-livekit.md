# Call Center — LiveKit Deployment & Connectivity Guide

This guide covers the LiveKit-based media path used by the standalone
Call Center widget. It does NOT cover the legacy in-conversation chat
call (which uses the same LiveKit server but a different code path).

## 1. Server image / version compatibility

The standalone Call Center widget loads a self-hosted LiveKit JS SDK from:

```
/call-widget/vendor/livekit-client.umd.min.js
```

Modern LiveKit clients call `/rtc/v1/validate` on connect. A server
without that path answers **404** and the browser reports:

> Initial connection failed: v1 RTC path not found. Consider upgrading
> your LiveKit server version

The client then retries on the old `/rtc` path and connects, so the call
works. What it costs is a dead WebSocket, a dead request and a retry on
every single call — setup latency, and a console full of red on a call
that succeeded.

**`v1.8.4`, the default, does not have the path.** Probed against the
containers directly, bypassing every proxy:

| tag | `/rtc/v1/validate` | `/rtc/validate` |
|---|---|---|
| `v1.8.4` | `404` — no such path | `401` |
| `v1.13.7` | `401` | `401` |

`401` means the path exists and wants a token. Pin a newer tag via
`LIVEKIT_IMAGE_TAG` to clear the error; that is a media-server upgrade
across several minor versions, so test it before rolling it out.
If you must pin an older server, you must also pin a compatible client
SDK. Upgrading the server is preferred.

## 2. Network ports

Open on the LiveKit host firewall:

| Port            | Proto | Purpose                                |
|-----------------|-------|----------------------------------------|
| 7880            | TCP   | Signaling (HTTP / WebSocket Upgrade)   |
| 7881            | TCP   | ICE/TCP fallback for restrictive nets  |
| 50000-50100     | UDP   | WebRTC media — direct to host          |

UDP **does not** traverse Coolify's HTTP proxy. The UDP range MUST be
allowed all the way through the cloud provider firewall to the host.

## 3. Reverse proxy / Cloudflare

- The LiveKit subdomain (e.g. `livekit.example.com`) should be
  **DNS-only / grey cloud** in Cloudflare. Orange-cloud may pass the
  WebSocket upgrade but UDP media is never proxied.
- Coolify / Traefik must:
  - proxy WebSocket Upgrade headers
  - **not** rewrite `/rtc` or `/rtc/v1`
  - pass `/rtc/v1/validate` through unchanged

## 4. Public URL stored in admin

In Super Admin → Providers → Calls → LiveKit, set the public URL to the
**origin only**:

```
wss://livekit.example.com
```

Do NOT include a path. The bundled SDK appends `/rtc` and `/rtc/v1`
itself; including them in the configured URL produces broken paths like
`wss://livekit.example.com/rtc/rtc`.

## 5. Verifying connectivity

From any machine on the public internet:

```
curl -i https://livekit.example.com/rtc/v1/validate
```

Expected: anything **except** 404. A 400/401 (no token / invalid
token) is the normal response and confirms the path is routed.

If you get **404**, either the server tag is too old (upgrade) or the
reverse proxy strips `/rtc/v1` (fix proxy rules).

## 6. Built-in diagnostics

The Call Center exposes a safe, secrets-free diagnostics endpoint:

```
GET /api/call-center/diagnostics/livekit?workspaceId=...
```

Restricted to workspace `owner / admin / team_lead`. Returns the
normalized client URL, presence flags for each credential, and the HTTP
probe status for `/rtc/validate` and `/rtc/v1/validate`. Surfaced in
the Super Admin Call Center page under "LiveKit Connectivity".

Common warnings:

- `livekit_url_missing` — no `ws_url`/`rtc_url` configured
- `livekit_v1_rtc_path_not_supported` — server returns 404 on `/rtc/v1/validate`
- `livekit_server_unreachable` — neither path responded
- `recording_storage_credentials_missing` — egress storage incomplete

## 7. TURN

Off by default. Media then reaches LiveKit over UDP 50000-50100, or TCP
7881 when UDP is blocked, which covers home and mobile networks. It does
not cover a network that allows nothing outbound but 80 and 443 — most
corporate, hotel and guest wifi. Those visitors negotiate signalling
fine and then pass no media at all.

The compose file provisions it. Set `LIVEKIT_TURN_DOMAIN` to a hostname
that resolves to the LiveKit host and the container renders LiveKit's own
`turn:` block at startup; the ports are already published. Behind
Cloudflare the record must be DNS-only (grey cloud) — the proxy carries
HTTP and WebSocket, never TURN.

The port that earns its keep is the TLS one, because 443 is what those
networks allow. `docker-compose.livekit.yml` carries a Traefik TCP router
that shares the proxy's own 443, matching the TURN hostname by SNI — it
reads that hostname from `LIVEKIT_TURN_DOMAIN`, so nothing is written into
the file. Set `LIVEKIT_TURN_CERTRESOLVER` to the proxy's resolver
(`letsencrypt` on Coolify) and `LIVEKIT_TURN_TLS_PORT=443`, which is both
what LiveKit advertises and where the router forwards.

`LIVEKIT_TURN_EXTERNAL_TLS` must say truthfully whether something in front
terminates TLS. Get it wrong and the port answers with the wrong protocol,
which fails only on the networks TURN exists for — the worst place to find
out. The quick check is `openssl s_client -connect <host>:<port>`: a
certificate means LiveKit is terminating, "no peer certificate available"
means it is expecting a proxy to.

What it relays to is the LiveKit version's rule, not a setting: only this
node's own media address should be accepted. Check it before turning it on and
after every change of `LIVEKIT_IMAGE_TAG` (`deploy/livekit/README.md` §5.4).

LiveKit mints a TURN credential per participant and delivers it over the
signalling connection. **LiveKit's own TURN never goes in the admin RTC
endpoint settings** — a `turn:` URL pasted there has no credentials, which
is a broken ICE server rather than a spare route, and any URL there
replaces LiveKit's ICE servers for the callers it is given to (below).
Enter the hostname at Super Admin -> Providers -> Calls -> LiveKit -> TURN
domain instead; that is what tells the backend a relay exists and stops
`turn_missing` being reported about a deployment that has one.

An external TURN service (Cloudflare, Twilio, coturn elsewhere) is the
other way, and that one does go in the RTC endpoint settings (Super Admin
-> Voice & Video -> Channels and recording -> RTC and TURN endpoints).
`mintTurnCreds` implements coturn's `use-auth-secret` scheme: put the same
string in coturn's `static-auth-secret` and in that page's Shared secret,
and the backend gives each token its own time-limited credential (a random
username, valid for the page's credential lifetime, 6 h by default). Since
2026-11-04 the page saves the secret encrypted under
`PLUGIN_SECRETS_MASTER_KEY` (`turn.shared_secret_enc`) and shows only
whether one is set and its fingerprint. Never write it into the config row
by hand: it would sit there in clear, and in every backup. An older row's
plain `turn.shared_secret` is still read, and the next save from the page
encrypts it (when the key is set).

A client handed TURN URLs uses them instead of the ICE servers LiveKit
offers, its own TURN among them, so the page's relay countries decide who
gets them (by the country Cloudflare saw; empty is everyone), and everyone
else keeps LiveKit's own TURN. The call centre's two answers (the call
widget's join token and the operator's accept), which carried no TURN
before the list existed, carry it only while the list names countries (not
empty, not `*`): their callers are anywhere, and a relay for all of them
would take LiveKit's own TURN from every one. The web console reads it; the
Mac and Windows desks do not yet. WebYar's coturn inside Iran is set up
this way, for callers in Iran only: `deploy/iran-relay/README.md`.
