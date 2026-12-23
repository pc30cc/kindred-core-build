// WebYar widget bridge: the Mac route, agent side (owner, 2026-12-21).
//
// Runs on the owner's Mac (LaunchAgent ai.webyar.bridge-mac-agent). It dials
// OUT to the hub on host.respok.app (hub.mjs) and keeps AGENT_IDLE
// connections waiting there; for each `CONNECT <host>` it opens host:443 from
// the Mac and passes bytes both ways. The page's TLS runs end to end: the Mac
// sees only the host name.
//
// - The hub's certificate is pinned (AGENT_HUB_SHA256); the token is written
//   only after the pin matched.
// - Port 443 and a public host name only; the name is resolved HERE and every
//   address must be public unicast (never the Mac's network, loopback,
//   link-local, CGNAT or reserved ranges).
// - The one exception is `browser.webyar.internal`: the bridge's own browser on
//   this Mac (browser.mjs), which the worker drives.
// - At most AGENT_MAX_TUNNELS tunnels, 10 s to connect, 90 s idle.
//
// No dependency beyond Node. Never logs the token.
import { readFileSync } from 'node:fs';
import tls from 'node:tls';
import { connectTo, dial } from './guard.mjs';

const env = process.env;
const hub = new URL(env.AGENT_HUB_URL || 'https://5.39.70.213:8791');
const pin = (env.AGENT_HUB_SHA256 || '').replace(/:/g, '').toLowerCase();
const token = readFileSync(env.AGENT_TOKEN_FILE, 'utf8').trim();
const idleTarget = Number(env.AGENT_IDLE || 12);
const maxTunnels = Number(env.AGENT_MAX_TUNNELS || 64);
if (!/^[0-9a-f]{64}$/.test(pin)) throw new Error('AGENT_HUB_SHA256 is not a SHA-256');
if (token.length < 32) throw new Error('token too short');
const log = (...parts) => console.log(new Date().toISOString(), ...parts);

let idle = 0;
let open = 0;
let failures = 0; // rounds in a row, not connections: one short drop ends all of them at once
let failed = false;

/**
 * The browser on this Mac (browser.mjs), under a name no site can have. The
 * tunnel's first line is `WS <path>`, the control server's path of this start.
 */
const BROWSER_HOST = 'browser.webyar.internal';
async function openTarget(host) {
  if (host !== BROWSER_HOST) return { upstream: await dial(host), prelude: '' };
  let state;
  try { state = JSON.parse(readFileSync(env.AGENT_BROWSER_STATE_FILE, 'utf8')); } catch { throw new Error('no_browser'); }
  return { upstream: await connectTo({ host: '127.0.0.1', port: state.port }), prelude: `WS ${state.path}\n` };
}

/** One idle connection to the hub, until it carries a tunnel or dies. */
function connect() {
  idle++;
  let used = false;
  let lastPing = Date.now();
  let ready = false;
  const socket = tls.connect({ host: hub.hostname, port: Number(hub.port || 443), rejectUnauthorized: false });
  const release = () => { if (!used) { used = true; idle--; refill(); } };
  // The hub pings every 20 s; one that is not READY within 10 s is given up.
  const watchdog = setInterval(() => { if (Date.now() - lastPing > (ready ? 50_000 : 10_000)) socket.destroy(); }, 5_000);
  socket.setKeepAlive(true, 15_000);
  socket.on('error', () => {});
  socket.once('close', () => { clearInterval(watchdog); if (!used) { failed = true; release(); } });
  socket.once('secureConnect', () => {
    const seen = socket.getPeerCertificate().fingerprint256?.replace(/:/g, '').toLowerCase();
    if (seen !== pin) { log('hub certificate does not match; not sending the token'); return socket.destroy(); }
    socket.write(`AGENT ${token}\n`);
  });
  let buffer = '';
  const onData = async chunk => {
    buffer += chunk.toString('latin1');
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
      if (line === 'READY') { ready = true; failed = false; failures = 0; lastPing = Date.now(); continue; }
      if (line === 'PING') { lastPing = Date.now(); socket.write('PONG\n'); continue; }
      const match = /^CONNECT (\S{1,253})$/.exec(line);
      if (!match) return socket.destroy();
      socket.off('data', onData);
      clearInterval(watchdog);
      release();
      if (open >= maxTunnels) { socket.end('ERR busy\n'); return; }
      let upstream, prelude;
      try { ({ upstream, prelude } = await openTarget(match[1].toLowerCase())); }
      catch (err) { socket.end(`ERR ${err.message}\n`); return; }
      open++;
      let closed = false;
      const done = () => { if (!closed) { closed = true; open--; } };
      socket.write(`OK\n${prelude}`);
      if (buffer.length) upstream.write(Buffer.from(buffer, 'latin1'));
      upstream.setTimeout(90_000, () => upstream.destroy());
      socket.setTimeout(90_000, () => socket.destroy());
      upstream.on('error', () => socket.destroy());
      upstream.on('close', () => { done(); socket.destroy(); });
      socket.on('close', () => { done(); upstream.destroy(); });
      socket.pipe(upstream); upstream.pipe(socket);
      return;
    }
  };
  socket.on('data', onData);
}

/** Keep idleTarget connections waiting; back off while the hub cannot be reached. */
let refillTimer = null;
function refill() {
  if (refillTimer) return;
  if (failed) { failures++; failed = false; }
  const delay = failures ? Math.min(10_000, 1000 * 2 ** Math.min(failures - 1, 4)) : 0;
  refillTimer = setTimeout(() => {
    refillTimer = null;
    while (idle < idleTarget) connect();
  }, delay);
}

{
  log('Mac route agent: hub', hub.host, 'idle', idleTarget);
  refill();
  setInterval(() => log('idle', idle, 'tunnels', open), 600_000);
}
