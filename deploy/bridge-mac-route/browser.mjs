// WebYar widget bridge: the browser on the owner's Mac (owner, 2026-12-23).
//
// Runs on the Mac (LaunchAgent ai.webyar.bridge-mac-browser). It starts
// Playwright's Chromium and its control server on 127.0.0.1; the worker on
// host.respok.app drives it through the agent's tunnel (agent.mjs, the name
// browser.webyar.internal). So sites open and messages leave from the Mac's
// own connection, and no database access or key is ever on the Mac.
//
// - Chromium's connections go through the CONNECT proxy below, which opens
//   only port 443 of public hosts (guard.mjs), like the server's egress: a
//   site can never reach the Mac's own network.
// - The control server's path is random on every start and is handed out only
//   through BROWSER_STATE_FILE (0600), so nothing else on the Mac drives it.
// - playwright-core must be the worker's version (worker/widget-bridge/package.json).
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { dial } from './guard.mjs';

const stateFile = process.env.BROWSER_STATE_FILE;
if (!stateFile) throw new Error('BROWSER_STATE_FILE is missing');
const log = (...parts) => console.log(new Date().toISOString(), ...parts);

const proxy = createServer((_req, res) => { res.writeHead(403); res.end(); });
proxy.on('connect', async (req, client, head) => {
  client.on('error', () => {});
  client.setTimeout(90_000, () => client.destroy());
  const match = /^([^:\s]+):443$/.exec(req.url || '');
  let upstream;
  try { if (!match) throw new Error('target'); upstream = await dial(match[1].toLowerCase()); }
  catch { client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
  if (client.destroyed) { upstream.destroy(); return; }
  upstream.setTimeout(90_000, () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  upstream.on('close', () => client.destroy());
  client.on('close', () => upstream.destroy());
  client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  if (head.length) upstream.write(head);
  client.pipe(upstream); upstream.pipe(client);
});
await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve); });

const path = `/${randomBytes(24).toString('hex')}`;
const server = await chromium.launchServer({
  headless: true, chromiumSandbox: process.env.BROWSER_NO_SANDBOX !== '1', host: '127.0.0.1', port: 0, wsPath: path,
  executablePath: process.env.BROWSER_EXECUTABLE || undefined,
  proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: '<-loopback>' },
  args: ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
});
const { port } = new URL(server.wsEndpoint());
writeFileSync(`${stateFile}.tmp`, JSON.stringify({ port: Number(port), path }), { mode: 0o600 });
renameSync(`${stateFile}.tmp`, stateFile);
log('browser ready');

const stop = code => { rmSync(stateFile, { force: true }); process.exit(code); };
// launchd starts it again.
server.on('close', () => { log('browser closed'); stop(1); });
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void server.close().finally(() => stop(0)); });
