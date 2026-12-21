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
// - At most AGENT_MAX_TUNNELS tunnels, 10 s to connect, 90 s idle.
//
// No dependency beyond Node. Never logs the token.
import { readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import tls from 'node:tls';
import net from 'node:net';

const env = process.env;
const hub = new URL(env.AGENT_HUB_URL || 'https://5.39.70.213:8791');
const pin = (env.AGENT_HUB_SHA256 || '').replace(/:/g, '').toLowerCase();
const token = readFileSync(env.AGENT_TOKEN_FILE, 'utf8').trim();
const idleTarget = Number(env.AGENT_IDLE || 12);
const maxTunnels = Number(env.AGENT_MAX_TUNNELS || 64);
if (!/^[0-9a-f]{64}$/.test(pin)) throw new Error('AGENT_HUB_SHA256 is not a SHA-256');
if (token.length < 32) throw new Error('token too short');
const log = (...parts) => console.log(new Date().toISOString(), ...parts);

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(address, prefix, 'ipv4');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const v6Reserved = new net.BlockList();
for (const [address, prefix] of [['2001:db8::', 32], ['2002::', 16], ['2001::', 32]]) v6Reserved.addSubnet(address, prefix, 'ipv6');
const isPublic = (address, family) => family === 4
  ? !blocked.check(address, 'ipv4')
  : publicV6.check(address, 'ipv6') && !v6Reserved.check(address, 'ipv6');
const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

let idle = 0;
let open = 0;
let failures = 0;

/** host:443 from this Mac, after the name and every address were checked. */
async function dial(host) {
  if (!hostPattern.test(host)) throw new Error('target');
  const answers = await lookup(host, { all: true }).catch(() => { throw new Error('dns'); });
  if (!answers.length || answers.some(a => !isPublic(a.address, a.family))) throw new Error('address');
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: answers[0].address, family: answers[0].family, port: 443 });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('timeout')); }, 10_000);
    socket.once('error', () => { clearTimeout(timer); socket.destroy(); reject(new Error('connect')); });
    socket.once('connect', () => { clearTimeout(timer); socket.removeAllListeners('error'); resolve(socket); });
  });
}

/** One idle connection to the hub, until it carries a tunnel or dies. */
function connect() {
  idle++;
  let used = false;
  let lastPing = Date.now();
  const socket = tls.connect({ host: hub.hostname, port: Number(hub.port || 443), rejectUnauthorized: false });
  const release = () => { if (!used) { used = true; idle--; refill(); } };
  const watchdog = setInterval(() => { if (Date.now() - lastPing > 75_000) socket.destroy(); }, 15_000);
  socket.setKeepAlive(true, 15_000);
  socket.on('error', () => {});
  socket.once('close', () => { clearInterval(watchdog); if (!used) { failures++; release(); } });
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
      if (line === 'READY') { failures = 0; lastPing = Date.now(); continue; }
      if (line === 'PING') { lastPing = Date.now(); socket.write('PONG\n'); continue; }
      const match = /^CONNECT (\S{1,253})$/.exec(line);
      if (!match) return socket.destroy();
      socket.off('data', onData);
      clearInterval(watchdog);
      release();
      if (open >= maxTunnels) { socket.end('ERR busy\n'); return; }
      let upstream;
      try { upstream = await dial(match[1].toLowerCase()); }
      catch (err) { socket.end(`ERR ${err.message}\n`); return; }
      open++;
      let closed = false;
      const done = () => { if (!closed) { closed = true; open--; } };
      socket.write('OK\n');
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
  const delay = failures ? Math.min(60_000, 1000 * 2 ** Math.min(failures, 6)) : 0;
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
