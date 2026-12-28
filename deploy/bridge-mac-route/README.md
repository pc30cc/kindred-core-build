# Widget bridge: the Mac route

Since 2026-12-21 (owner) a workspace's widget bridge can send from the owner's
Mac. Goftino's firewall refused both host.respok.app and the Iran relay, and
Goftino said another address may be used; the Mac reaches it.

Since 2026-12-23 (owner: "everything from the Mac") the browser runs on the Mac
too. Until then the server's browser borrowed the Mac's connection for
Goftino's hosts, so every byte went Goftino → Mac → server: Goftino's chat
script took 11 s, its launcher showed and the chat never opened in time. Now
the worker (42) only drives the Mac's Chromium: sites open and messages leave
from the Mac, and the list, the messages, their results and every key stay on
the server. The Mac sits behind a home router, so it cannot be dialled: its
agent dials out to a hub on host.respok.app and keeps a few idle connections
waiting there.

```
worker ─TLS─▶ hub 10.0.1.1:8792 ─(Mac's idle connection)─▶ agent.mjs ─▶ browser.mjs ─▶ Chromium ─▶ site:443
              hub 0.0.0.0:8791 ◀─TLS── the agent dials out
```

Since 2026-12-28 (owner) RESPOK's worker (43) uses the same hub, agent and
browser: nothing of its own runs on the Mac. Each worker opens its own browser
context for a visit, so neither sees the other's pages; while both send, the
Mac has two sites open at once and both brands' messages leave from its one
address.

## Choosing the route

Panel → Widget bridge → "Send and live view" → "Send from": this server (the
default: direct, Iran as a fallback), the Iran server (every site through
Iran) or the Mac (the browser there; no fallback). It is
`widget_bridge_settings.egress_route`; saving it stops nothing, so a running
campaign goes on through the new route from its next site. Next to each forced
route the panel shows "Connected" when the worker saw it work in the last
minute (`widget_bridge_routes`, written by the worker every 10 s). For the Mac
that means its browser answers and it reaches one host (`macReachHost` in
`worker/widget-bridge/macBrowser.ts`): `www.goftino.com` for WebYar, whose
route exists for Goftino, and `respok.app` for RESPOK, which has nothing to do
with Goftino. So WebYar's can read "Not connected" while RESPOK's is
"Connected": the Mac is up and Goftino refuses it.

While the Mac is down (asleep, off, or its internet is), the worker hands out
none of that workspace's sites: they wait, nothing fails and no contact is
disabled. A visit that loses the Mac midway is released without an error and
its message goes back to the queue, unless it was already being sent
(`uncertain`). The Mac must stay awake with its lid open while a campaign runs, without a VPN (one reset every connection to the hub on 2026-12-23). It uses IPv4 only.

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
  whose every address is public (`guard.mjs`; never the Mac's own network), and
  the browser below under the name `browser.webyar.internal`.
- `browser.mjs` (the Mac, LaunchAgent `ai.webyar.bridge-mac-browser`, same
  folder): Playwright's Chromium and its control server on 127.0.0.1, whose
  random path is in `browser.json` (0600). Chromium's own connections pass the
  same public-hosts-only check. `playwright-core` must be the worker's version
  (`worker/widget-bridge/package.json`): bump them together.
- Worker 42's and 43's settings (Coolify, never committed; the same three
  values in both):
  `WIDGET_BRIDGE_MAC_RELAY_URL` = `https://10.0.1.1:8792`,
  `WIDGET_BRIDGE_MAC_RELAY_TOKEN` (the hub's `worker-token`),
  `WIDGET_BRIDGE_MAC_RELAY_SHA256` (the hub certificate's SHA-256). Without all
  three the Mac route never shows "Connected".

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
cp agent.mjs guard.mjs browser.mjs ~/.webyar-bridge-mac/
openssl rand -hex 32 > ~/.webyar-bridge-mac/token && chmod 600 ~/.webyar-bridge-mac/token
tr -d '\n' < ~/.webyar-bridge-mac/token | shasum -a 256 | cut -c1-64   # → the hub's agent.sha256
sed -e "s#__HOME__#$HOME#g" -e "s#__NODE__#$(command -v node)#" -e "s#__PIN__#<pin>#" \
  ai.webyar.bridge-mac-agent.plist > ~/Library/LaunchAgents/ai.webyar.bridge-mac-agent.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.webyar.bridge-mac-agent.plist
cd ~/.webyar-bridge-mac && npm install --no-save playwright-core@1.58.2 && npx playwright-core install chromium-headless-shell
sed -e "s#__HOME__#$HOME#g" -e "s#__NODE__#$(command -v node)#" \
  ai.webyar.bridge-mac-browser.plist > ~/Library/LaunchAgents/ai.webyar.bridge-mac-browser.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.webyar.bridge-mac-browser.plist
```

The Mac's token never leaves the Mac; only its hash goes to the hub.

## Turning it off

Pick "This server" in the panel. To remove it: on the Mac
`launchctl bootout gui/$(id -u)/ai.webyar.bridge-mac-agent` and the same for
`ai.webyar.bridge-mac-browser`; on the host
`systemctl disable --now webyar-bridge-mac-hub`; remove the three settings
from workers 42 and 43.
