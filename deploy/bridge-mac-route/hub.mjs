// WebYar widget bridge: the Mac route, hub side (owner, 2026-12-21).
//
// Some providers refuse the bridge's servers (Goftino's firewall, 2026-12-21:
// both host.respok.app and the Iran relay; Goftino said another address may be
// used). The owner's Mac reaches them, but it sits behind a home router, so it
// cannot be dialled. Instead the Mac's agent (agent.mjs) dials OUT to this hub
// on host.respok.app and keeps a few idle connections open; the worker asks
// the hub for a tunnel exactly as it asks the Iran relay, and the hub hands
// the request to one of the Mac's idle connections.
//
//   Chromium ─▶ worker egress ─TLS─▶ hub :8792 (coolify network only)
//                                     │ idle connection, opened by the Mac
//                                     ▼
//                                   Mac agent ─TCP─▶ site:443
//
// - Worker side (HUB_WORKER_HOST:HUB_WORKER_PORT): TLS, certificate pinned by
//   the worker, `Proxy-Authorization: Bearer <token>`, only from
//   HUB_WORKER_NETWORK. `CONNECT host:443` opens a tunnel; `GET /status` says
//   how many Mac connections wait (the worker sends nothing to the Mac route
//   while there are none).
// - Mac side (HUB_AGENT_PORT, public): TLS with the same certificate, pinned by
//   the agent. The agent's first line is `AGENT <token>`; the hub keeps only
//   the token's SHA-256 (agent.sha256), so the Mac's token never left the Mac.
//   Then the hub sends `PING` every 20 s and, for a tunnel, `CONNECT <host>`;
//   the agent answers `OK` (then raw bytes) or `ERR <code>`. A connection that
//   answers no `PING` for 50 s is dropped.
// - The host is checked by the agent too (a public name, port 443, public
//   addresses only), so the Mac's own network is never reachable.
//
// No dependency beyond Node. Logs counts and refusals, never a token.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer as createHttps } from 'node:https';
import tls from 'node:tls';
import net from 'node:net';

const env = process.env;
// systemd hands the files over as credentials (LoadCredential); HUB_DIR for tests.
const dir = env.HUB_DIR || env.CREDENTIALS_DIRECTORY || '/etc/webyar-bridge-mac-hub';
const workerHost = env.HUB_WORKER_HOST || '10.0.1.1';
const workerPort = Number(env.HUB_WORKER_PORT || 8792);
const agentPort = Number(env.HUB_AGENT_PORT || 8791);
const [netAddress, netPrefix] = (env.HUB_WORKER_NETWORK || '10.0.1.0/24').split('/');
const maxTunnels = Number(env.HUB_MAX_TUNNELS || 64);
const maxIdle = Number(env.HUB_MAX_IDLE || 32);
const key = readFileSync(`${dir}/key.pem`);
const cert = readFileSync(`${dir}/cert.pem`);
const workerToken = readFileSync(`${dir}/worker-token`, 'utf8').trim();
const agentHash = Buffer.from(readFileSync(`${dir}/agent.sha256`, 'utf8').trim(), 'hex');
if (workerToken.length < 32) throw new Error('worker token too short');
if (agentHash.length !== 32) throw new Error('agent.sha256 must be a SHA-256 in hex');
const workerHash = createHash('sha256').update(workerToken).digest();
const sha = value => createHash('sha256').update(value).digest();
const workers = new net.BlockList();
workers.addSubnet(netAddress, Number(netPrefix), 'ipv4');
const peer = socket => (socket.remoteAddress || '').replace(/^::ffff:/, '');
const log = (...parts) => console.log(new Date().toISOString(), ...parts);
const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

/** Idle connections the Mac opened. */
const idle = [];
let open = 0;
const waiters = [];
const offer = conn => {
  const waiter = waiters.shift();
  if (waiter) return waiter(conn);
  if (idle.length >= maxIdle) { conn.end(); return; }
  idle.push(conn);
  conn.socket.on('data', conn.heard);
  conn.socket.resume();
};
const drop = conn => { const i = idle.indexOf(conn); if (i >= 0) idle.splice(i, 1); };
/** An idle Mac connection, waiting up to `ms` for one. */
const takeAgent = ms => new Promise(resolve => {
  // The newest: after the Mac's line dropped, older ones may be dead.
  const conn = idle.pop();
  if (conn) { conn.socket.off('data', conn.heard); return resolve(conn); }
  const timer = setTimeout(() => { const i = waiters.indexOf(waiter); if (i >= 0) waiters.splice(i, 1); resolve(null); }, ms);
  const waiter = c => { clearTimeout(timer); resolve(c); };
  waiters.push(waiter);
});

// Mac side.
const agents = tls.createServer({ key, cert, minVersion: 'TLSv1.2' }, socket => {
  socket.on('error', () => {});
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 15_000);
  let buffer = '';
  const helloTimer = setTimeout(() => socket.destroy(), 10_000);
  const onHello = chunk => {
    buffer += chunk.toString('latin1');
    if (buffer.length > 512) return socket.destroy();
    const end = buffer.indexOf('\n');
    if (end < 0) return;
    socket.off('data', onHello);
    clearTimeout(helloTimer);
    const match = /^AGENT (\S+)\r?$/.exec(buffer.slice(0, end));
    if (!match || !timingSafeEqual(sha(match[1]), agentHash)) { log('refused agent', peer(socket)); return socket.destroy(); }
    socket.write('READY\n');
    // A Mac whose line dropped leaves its connections open here for minutes:
    // one that answered no PING for 50 s is dead, not waiting.
    let heardAt = Date.now();
    const ping = setInterval(() => {
      if (Date.now() - heardAt > 50_000) return socket.destroy();
      socket.write('PING\n');
    }, 20_000);
    const conn = { socket, ping, heard: () => { heardAt = Date.now(); }, end: () => { clearInterval(ping); socket.destroy(); } };
    socket.once('close', () => { clearInterval(ping); drop(conn); });
    offer(conn);
  };
  socket.on('data', onHello);
});
agents.on('tlsClientError', () => {});
agents.listen(agentPort, () => log('agents on', agentPort));

/** Ask the Mac for host:443 over an idle connection; resolves with its socket, ready for bytes. */
const viaMac = (conn, host) => new Promise((resolve, reject) => {
  const { socket } = conn;
  clearInterval(conn.ping);
  let buffer = Buffer.alloc(0);
  let settled = false;
  const timer = setTimeout(() => fail('mac_timeout'), 15_000);
  const fail = code => { if (settled) return; settled = true; clearTimeout(timer); socket.off('data', onData); socket.destroy(); reject(new Error(code)); };
  const onData = chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    let end;
    // Skip any PONG lines; the first other line is the answer.
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.subarray(0, end).toString('latin1').replace(/\r$/, '');
      buffer = buffer.subarray(end + 1);
      if (line === 'PONG') continue;
      clearTimeout(timer);
      socket.off('data', onData);
      if (line !== 'OK') return fail(line.startsWith('ERR ') ? line.slice(4, 40) : 'mac_refused');
      settled = true;
      // Paused until it is piped: bytes put back on a flowing socket are lost.
      socket.pause();
      if (buffer.length) socket.unshift(buffer);
      return resolve(socket);
    }
    if (buffer.length > 1024) fail('mac_refused');
  };
  socket.on('data', onData);
  socket.resume();
  socket.once('close', () => fail('mac_closed'));
  socket.write(`CONNECT ${host}\n`);
});

// Worker side.
const workerServer = createHttps({ key, cert, minVersion: 'TLSv1.2' }, (req, res) => {
  const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!timingSafeEqual(sha(auth), workerHash)) { res.writeHead(401); return res.end(); }
  if (req.method !== 'GET' || req.url !== '/status') { res.writeHead(404); return res.end(); }
  const body = JSON.stringify({ agents: idle.length, tunnels: open });
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' });
  res.end(body);
});
workerServer.on('connection', socket => { if (!workers.check(peer(socket), 'ipv4')) socket.destroy(); });
workerServer.on('tlsClientError', () => {});
workerServer.on('connect', async (req, client, head) => {
  const deny = (code, why) => { log('refused', why); client.end(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`); };
  client.on('error', () => {});
  const auth = String(req.headers['proxy-authorization'] || '').replace(/^Bearer\s+/i, '');
  if (!timingSafeEqual(sha(auth), workerHash)) return deny('407 Proxy Authentication Required', 'token');
  const match = /^([^:\s]+):(\d+)$/.exec(req.url || '');
  const host = match?.[1].toLowerCase();
  if (!match || match[2] !== '443' || !host || !hostPattern.test(host)) return deny('403 Forbidden', 'target');
  if (open >= maxTunnels) return deny('503 Service Unavailable', 'busy');
  const conn = await takeAgent(10_000);
  if (!conn) return deny('503 Service Unavailable', 'no Mac connection');
  if (client.destroyed) return offer(conn);
  let upstream;
  try { upstream = await viaMac(conn, host); }
  catch (err) { return deny('502 Bad Gateway', `${host} ${err.message}`); }
  open++;
  let closed = false;
  const done = () => { if (!closed) { closed = true; open--; } };
  upstream.setTimeout(90_000, () => upstream.destroy());
  client.setTimeout(90_000, () => client.destroy());
  upstream.on('error', () => client.destroy());
  upstream.on('close', () => { done(); client.destroy(); });
  client.on('close', () => { done(); upstream.destroy(); });
  client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  if (head.length) upstream.write(head);
  client.pipe(upstream); upstream.pipe(client);
});
workerServer.listen(workerPort, workerHost, () => log('worker side on', `${workerHost}:${workerPort}`));
setInterval(() => log('idle Mac connections', idle.length, 'tunnels', open), 300_000).unref();
