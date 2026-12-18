# Widget bridge: the Iran route

Since 2026-12-18 (owner) the widget bridge worker (WebYar's app 42 on
host.respok.app) can reach Iranian sites that do not answer outside Iran
through a relay on WebYar's server in Iran (`185.213.167.216`, Desktop
Commander device `webyar`, which also runs the TURN relay of
`deploy/iran-relay/` and the owner's other services: leave them alone).
RESPOK's worker (43) has no Iran route.

```
Chromium ─▶ worker egress (127.0.0.1) ─┬─ direct ─────────────────────────▶ site:443
                                        └─ TLS ─▶ relay (Iran, :8790) ─TCP─▶ site:443
```

## How the worker chooses

`worker/widget-bridge/egress.ts`: every destination is checked as before
(`publicDestination`: port 443, a public name and address). The worker first
connects directly; when that does not connect within 10 s (or fails), it opens
the same connection through the relay and keeps that host on the Iran route
until the worker restarts (the log says `<host> goes through the Iran route`).
Sites that answer directly never touch the relay, so Iran's bandwidth is used
only where it is needed. The page's TLS runs end to end inside the tunnel: the
relay sees only the host name.

Settings (app 42's environment, Coolify; none of them is ever committed):

- `WIDGET_BRIDGE_IRAN_RELAY_URL` = `https://185.213.167.216:8790`
- `WIDGET_BRIDGE_IRAN_RELAY_TOKEN`: the relay's token (48+ characters)
- `WIDGET_BRIDGE_IRAN_RELAY_SHA256`: SHA-256 of the relay's certificate

Without all three the worker has no Iran route and behaves as before.

## The relay

`relay.mjs` (Node, no dependencies) under systemd
(`webyar-bridge-relay.service`, a transient user `webyar-bridge-relay-run` in the group `webyar-bridge-relay`, 256 MB, half a CPU):

- accepts only `RELAY_ALLOWED_IPS` (`5.39.70.213`); anyone else is dropped
  before TLS;
- TLS with its own self-signed certificate, pinned by the worker;
- every CONNECT needs `Proxy-Authorization: Bearer <token>` (compared in
  constant time);
- port 443 and a public host name only; the name is resolved on the relay and
  every address must be public (never the server itself, private, loopback,
  link-local, CGNAT or reserved), so the relay can never reach the server's
  own services;
- at most 64 tunnels, 10 s to connect, 90 s idle.

Files on the server: `/opt/webyar-bridge-relay/relay.mjs`;
`/etc/webyar-bridge-relay/` (root, 0750, group `webyar-bridge-relay`) holds
`key.pem`, `cert.pem` and `token` (0640). The token was made on
host.respok.app and sent to the relay encrypted to a one-time RSA key made on
the relay (as the TURN secret was), so it was never shown in clear; the
one-time key was deleted. Logs: `journalctl -u webyar-bridge-relay` (refused
or failed tunnels, never the token).

### Setting it up again

```sh
groupadd -f webyar-bridge-relay
install -d -m 0755 /opt/webyar-bridge-relay
install -m 0644 relay.mjs /opt/webyar-bridge-relay/relay.mjs
install -d -m 0750 -g webyar-bridge-relay /etc/webyar-bridge-relay
cd /etc/webyar-bridge-relay
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout key.pem -out cert.pem -days 3650 -subj /CN=webyar-bridge-relay
# token: 48 random characters, delivered encrypted (see above)
chgrp webyar-bridge-relay key.pem cert.pem token && chmod 0640 key.pem cert.pem token
install -m 0644 webyar-bridge-relay.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now webyar-bridge-relay
openssl x509 -in cert.pem -noout -fingerprint -sha256   # → WIDGET_BRIDGE_IRAN_RELAY_SHA256
```

### Turning it off

Remove the three settings from app 42 and redeploy it (everything goes direct
again), or `systemctl disable --now webyar-bridge-relay` on the relay (the
worker then fails those sites as before).
