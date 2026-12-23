# Widget bridge: the Mac route

Since 2026-12-21 (owner) a workspace's widget bridge can send from the owner's
Mac. Goftino's firewall refused both host.respok.app and the Iran relay, and
Goftino said another address may be used; the Mac reaches it.

The browser stays the server's (the same Chromium, the same worker 42): only
its connections leave from the Mac. The Mac sits behind a home router, so it
cannot be dialled: its agent dials out to a hub on host.respok.app and keeps a
few idle connections waiting there.

```
Chromium ─▶ worker egress ─TLS─▶ hub 10.0.1.1:8792 ─(Mac's idle connection)─▶ Mac agent ─TCP─▶ site:443
                                  hub 0.0.0.0:8791 ◀─TLS── Mac agent dials out
```

## Choosing the route

Panel → Widget bridge → "Send and live view" → "Send from": this server (the
default: direct, Iran as a fallback, as before), the Iran server (every site
through Iran) or the Mac. The Mac route sends only the hosts that refuse the
servers through the Mac (`MAC_ROUTE_HOSTS` in `worker/widget-bridge/egress.ts`:
`goftino.com` and `www.goftino.com`, not Goftino's script and socket hosts, which
answer the servers); the sites themselves and everything else go
as with "this server" (direct, Iran as a fallback), so pages load at the
server's speed and a site that does not answer the Mac still opens. It is
`widget_bridge_settings.egress_route`; saving it stops nothing, so a running
campaign goes on through the new route from its next site. Next to each forced
route the panel shows "Connected" when the worker saw it work in the last
minute (`widget_bridge_routes`, written by the worker every 10 s).

While the chosen route is down (the Mac asleep or off), the worker hands out
none of that workspace's sites: they wait, nothing fails and no contact is
disabled. A site whose visit loses the Mac midway is released without an
error and tried again once the Mac is back.

## Pieces

- `hub.mjs` (host.respok.app, systemd `webyar-bridge-mac-hub`, files in
  `/opt/webyar-bridge-mac-hub/` and `/etc/webyar-bridge-mac-hub/`: `key.pem`,
  `cert.pem`, `worker-token`, `agent.sha256`, root 0600, handed to the
  service by `LoadCredential`). The worker side answers only the
  coolify network, with the worker's token; the Mac side is public, TLS with
  the same certificate, and takes only the agent's token, of which the hub
  keeps only the SHA-256.
- `agent.mjs` (the Mac, LaunchAgent `ai.webyar.bridge-mac-agent`, files in
  `~/.webyar-bridge-mac/`). It pins the hub's certificate, sends its token
  only after the pin matched, and opens only port 443 of public host names
  whose every address is public (never the Mac's own network).
- Worker 42's settings (Coolify, never committed):
  `WIDGET_BRIDGE_MAC_RELAY_URL` = `https://10.0.1.1:8792`,
  `WIDGET_BRIDGE_MAC_RELAY_TOKEN` (the hub's `worker-token`),
  `WIDGET_BRIDGE_MAC_RELAY_SHA256` (the hub certificate's SHA-256). Without all
  three the Mac route never shows "Connected".

The page's TLS runs end to end inside the tunnel: neither the hub nor the Mac
sees more than the host name.

## Setting it up

On host.respok.app:

```sh
install -d -m 0755 /opt/webyar-bridge-mac-hub
install -m 0644 hub.mjs /opt/webyar-bridge-mac-hub/hub.mjs
install -d -m 0700 /etc/webyar-bridge-mac-hub
cd /etc/webyar-bridge-mac-hub
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout key.pem -out cert.pem -days 3650 -subj /CN=webyar-bridge-mac-hub
openssl rand -hex 32 > worker-token
# agent.sha256: the SHA-256 of the Mac's token, computed on the Mac (below)
chmod 0600 key.pem cert.pem worker-token agent.sha256   # root only; systemd passes them as credentials
install -m 0644 webyar-bridge-mac-hub.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now webyar-bridge-mac-hub
openssl x509 -in cert.pem -noout -fingerprint -sha256   # → the pin, for the Mac and the worker
```

On the Mac (Node 18 or later):

```sh
mkdir -p ~/.webyar-bridge-mac && chmod 700 ~/.webyar-bridge-mac
cp agent.mjs ~/.webyar-bridge-mac/
openssl rand -hex 32 > ~/.webyar-bridge-mac/token && chmod 600 ~/.webyar-bridge-mac/token
tr -d '\n' < ~/.webyar-bridge-mac/token | shasum -a 256 | cut -c1-64   # → the hub's agent.sha256
sed -e "s#__HOME__#$HOME#g" -e "s#__NODE__#$(command -v node)#" -e "s#__PIN__#<pin>#" \
  ai.webyar.bridge-mac-agent.plist > ~/Library/LaunchAgents/ai.webyar.bridge-mac-agent.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.webyar.bridge-mac-agent.plist
```

The Mac's token never leaves the Mac; only its hash goes to the hub.

## Turning it off

Pick "This server" in the panel. To remove it: on the Mac
`launchctl bootout gui/$(id -u)/ai.webyar.bridge-mac-agent`; on the host
`systemctl disable --now webyar-bridge-mac-hub`; remove the three settings
from worker 42.
